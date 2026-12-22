//! Built-in scraper. Keep one instance per UI session for idempotent replay.
use crate::{
    ingestion::MAX_BYTES,
    provider::{Capabilities, Error, Job, Provider, Reply, State, Status},
};
use std::{collections::HashMap, path::PathBuf, process::Stdio, sync::Mutex, time::Duration};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    process::Command,
    sync::{oneshot, watch},
};

pub struct Builtin {
    python: PathBuf,
    script: PathBuf,
    cookie: String,
    agent: String,
    recovery: Option<std::sync::Arc<tempfile::TempDir>>,
    jobs: Mutex<HashMap<String, Entry>>,
}

struct Entry {
    subject: String,
    state: watch::Receiver<State>,
    cancel: Option<oneshot::Sender<()>>,
}

impl Builtin {
    /// Supply a trusted interpreter and absolute bot/search_kit.py path.
    pub fn new(python: PathBuf, script: PathBuf, cookie: String) -> Self {
        Self {
            python,
            script,
            cookie,
            agent: String::new(),
            recovery: tempfile::tempdir().ok().map(std::sync::Arc::new),
            jobs: Mutex::default(),
        }
    }

    pub fn with_agent(mut self, agent: String) -> Self {
        self.agent = agent;
        self
    }
    fn start(&self, job: Job) -> Result<Entry, Error> {
        let dir = tempfile::tempdir().map_err(|_| Error::Unavailable)?;
        let mut command = Command::new(&self.python);
        command.env_clear();
        let recovery = self.recovery.clone().ok_or(Error::Unavailable)?;
        command.env("SEARCH_KIT_RECOVERY", recovery.path());
        #[cfg(windows)]
        {
            command.creation_flags(0x08000000); // CREATE_NO_WINDOW
            if let Some(root) = std::env::var_os("SystemRoot") {
                command.env("SystemRoot", root);
            }
        }
        let mut child = command
            .args(["-I", "-B"])
            .arg(&self.script)
            .current_dir(dir.path())
            .kill_on_drop(true)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| Error::Unavailable)?;
        let mut stdin = child.stdin.take().ok_or(Error::Unavailable)?;
        let stdout = child.stdout.take().ok_or(Error::Unavailable)?;
        let request = serde_json::to_vec(&serde_json::json!({
            "subjectId": job.subject_id, "cookie": self.cookie,"userAgent":self.agent
        }))
        .map_err(|_| Error::InvalidRequest)?;
        let (cancel, stop) = oneshot::channel();
        let (tx, state) = watch::channel(State::Running {});
        let subject = job.subject_id.clone();
        tokio::spawn(async move {
            let collect = async {
                stdin
                    .write_all(&request)
                    .await
                    .map_err(|_| Error::Unavailable)?;
                drop(stdin);
                let mut bytes = Vec::new();
                let limit = MAX_BYTES + 65536;
                stdout
                    .take(limit as u64 + 1)
                    .read_to_end(&mut bytes)
                    .await
                    .map_err(|_| Error::CollectionFailed)?;
                if bytes.len() > limit {
                    return Err(Error::InvalidResult);
                }
                let exit = child.wait().await.map_err(|_| Error::CollectionFailed)?;
                if exit.code() == Some(2) {
                    return Err(Error::Unavailable);
                }
                if !exit.success() {
                    return Err(Error::CollectionFailed);
                }
                let state = serde_json::from_slice(&bytes).map_err(|_| Error::InvalidResult)?;
                if !matches!(state, State::Succeeded { .. } | State::Failed { .. }) {
                    return Err(Error::InvalidResult);
                }
                Ok(Status {
                    job_id: job.job_id.clone(),
                    state,
                }
                .checked(&job)?
                .state)
            };
            let terminal = tokio::select! {
                _ = stop => State::Cancelled {},
                _ = tokio::time::sleep(Duration::from_secs(3600)) => State::Failed {code: Error::Timeout},
                result = collect => result.unwrap_or_else(|code| State::Failed {code}),
            };
            // Reap before reporting cancellation or releasing the scratch directory.
            let _ = child.kill().await;
            drop(dir);
            drop(recovery);
            tx.send_replace(terminal);
        });
        Ok(Entry {
            subject,
            state,
            cancel: Some(cancel),
        })
    }

    async fn lookup(&self, job: Job, submit: bool, cancel: bool) -> Result<Status, Error> {
        job.validate()?;
        let mut state = {
            let mut jobs = self.jobs.lock().map_err(|_| Error::Unavailable)?;
            if submit && !jobs.contains_key(&job.job_id) {
                jobs.insert(job.job_id.clone(), self.start(job.clone())?);
            }
            let entry = jobs.get_mut(&job.job_id).ok_or(Error::NotFound)?;
            if entry.subject != job.subject_id {
                return Err(Error::Conflict);
            }
            if cancel {
                if let Some(sender) = entry.cancel.take() {
                    let _ = sender.send(());
                }
            }
            entry.state.clone()
        };
        if cancel {
            state
                .wait_for(|s| !matches!(s, State::Running {}))
                .await
                .map_err(|_| Error::Unavailable)?;
        }
        let state = state.borrow().clone();
        Ok(Status {
            job_id: job.job_id,
            state,
        })
    }
}

impl Provider for Builtin {
    fn capabilities(&self) -> Reply<'_, Capabilities> {
        Box::pin(async {
            Ok(Capabilities {
                protocol_version: 1,
                complete_snapshot_v1: true,
                cancellation: true,
            })
        })
    }
    fn submit(&self, job: Job) -> Reply<'_, Status> {
        Box::pin(self.lookup(job, true, false))
    }
    fn status(&self, job: Job) -> Reply<'_, Status> {
        Box::pin(self.lookup(job, false, false))
    }
    fn cancel(&self, job: Job) -> Reply<'_, Status> {
        Box::pin(self.lookup(job, false, true))
    }
}
