//! Only the UI thread can deliver a collection to its original session queue.
use crate::{
    api::Snapshot,
    external::poll_terminal,
    ingestion::{Queue, Status},
    provider::{Error, Job, Session, State},
};
use std::sync::{
    mpsc::{self, Receiver, TryRecvError},
    Arc,
};
use tokio::{runtime::Handle, sync::oneshot};

enum Update {
    Progress(&'static str),
    Finished(Result<State, Error>),
}

#[derive(PartialEq, Eq)]
enum Phase {
    Collecting,
    Recover,
    Waiting,
    Importing,
    RetryImport,
    End,
}

pub struct Collection {
    destination: Arc<()>,
    session: Arc<Session>,
    job: Job,
    phase: Phase,
    updates: Receiver<Update>,
    stop: Option<oneshot::Sender<()>>,
    cancelled: bool,
    snapshot: Option<Box<Snapshot>>,
    message: String,
}

impl Collection {
    pub fn start(
        handle: &Handle,
        queue: &Queue,
        session: Arc<Session>,
        job: Job,
    ) -> Result<Self, Error> {
        job.validate()?;
        let mut run = Self {
            destination: queue.identity.clone(),
            session,
            job,
            phase: Phase::Collecting,
            updates: mpsc::channel().1,
            stop: None,
            cancelled: false,
            snapshot: None,
            message: String::new(),
        };
        run.watch(handle, true);
        Ok(run)
    }

    fn watch(&mut self, handle: &Handle, submit: bool) {
        let (tx, rx) = mpsc::channel();
        let (stop, mut signal) = oneshot::channel();
        self.updates = rx;
        self.stop = Some(stop);
        self.phase = Phase::Collecting;
        self.message = if submit {
            "Submitting"
        } else {
            "Recovering status"
        }
        .into();
        let session = self.session.clone();
        let job = self.job.clone();
        let cancelling = self.cancelled;
        handle.spawn(async move {
            let report = |state: &State| {
                let label = if matches!(state, State::Queued {}) {
                    "Queued"
                } else {
                    "Running"
                };
                let _ = tx.send(Update::Progress(label));
            };
            let follow = async |state: State| {
                if matches!(state, State::Queued {} | State::Running {}) {
                    report(&state);
                    Ok(poll_terminal(&session, &job, report).await?.state)
                } else {
                    Ok(state)
                }
            };
            // Await the original POST before cancelling. A terminal response
            // already settles the job, so skip DELETE and suppress delivery locally.
            let first = if submit {
                match session.submit(&job).await {
                    Ok(status) if !matches!(status.state, State::Queued {} | State::Running {}) => {
                        let _ = tx.send(Update::Finished(Ok(status.state)));
                        return;
                    }
                    response => Some(response),
                }
            } else {
                None
            };
            let cancel = async { follow(session.cancel(&job).await?.state).await };
            let result = if cancelling {
                cancel.await
            } else {
                tokio::select! {
                    biased;
                    _ = &mut signal => cancel.await,
                    result = async {
                        let reply = match first {
                            Some(value) => value?,
                            None => session.status(&job).await?,
                        };
                        follow(reply.state).await
                    } => result,
                }
            };
            let _ = tx.send(Update::Finished(result));
        });
    }

    pub fn id(&self) -> &str {
        &self.job.job_id
    }
    pub fn message(&self) -> &str {
        &self.message
    }
    pub fn finished(&self) -> bool {
        self.phase == Phase::End
    }
    pub fn cancellable(&self) -> bool {
        !self.cancelled
            && matches!(
                self.phase,
                Phase::Collecting | Phase::Recover | Phase::Waiting
            )
    }
    pub fn cancel(&mut self, handle: &Handle) {
        if !self.cancellable() {
            return;
        }
        self.cancelled = true;
        match self.phase {
            Phase::Waiting => self.finish("Cancelled before import".into()),
            Phase::Recover => self.watch(handle, false),
            _ => {
                if let Some(stop) = self.stop.take() {
                    let _ = stop.send(());
                }
                self.message = "Cancelling".into();
            }
        }
    }
    pub fn retry_label(&self, queue: &Queue) -> Option<&'static str> {
        if !Arc::ptr_eq(&self.destination, &queue.identity) {
            return None;
        }
        match self.phase {
            Phase::Recover if self.cancelled => Some("Retry cancellation"),
            Phase::Recover => Some("Retry status"),
            Phase::RetryImport => Some("Retry import"),
            Phase::Importing if queue.needs_retry() => Some("Resolve unconfirmed import"),
            _ => None,
        }
    }
    pub fn retry(&mut self, handle: &Handle, queue: &mut Queue) {
        if self.retry_label(queue).is_none() {
            return;
        }
        match self.phase {
            Phase::Recover => self.watch(handle, false),
            Phase::RetryImport => self.phase = Phase::Waiting,
            Phase::Importing => queue.retry(handle),
            _ => {}
        }
    }
    fn finish(&mut self, message: String) {
        self.message = message;
        self.phase = Phase::End;
        self.snapshot = None;
    }
    pub fn poll(&mut self, handle: &Handle, queue: &mut Queue) -> bool {
        if !Arc::ptr_eq(&self.destination, &queue.identity) {
            self.cancel(handle);
            self.finish("Destination changed. Result discarded.".into());
            return false;
        }
        while self.phase == Phase::Collecting {
            match self.updates.try_recv() {
                Ok(Update::Progress(text)) => {
                    if !self.cancelled {
                        self.message = text.into();
                    }
                }
                Err(TryRecvError::Empty) => return true,
                update => {
                    self.stop = None;
                    let result = match update {
                        Ok(Update::Finished(value)) => value,
                        _ => Err(Error::Unavailable),
                    };
                    match result {
                        Err(e) => {
                            self.message = format!("{e}. Job outcome unknown.");
                            self.phase = Phase::Recover;
                        }
                        Ok(State::Cancelled {}) => self.finish("Cancelled".into()),
                        Ok(_) if self.cancelled => {
                            self.finish("Cancelled locally. No import.".into())
                        }
                        Ok(State::Succeeded { snapshot }) => {
                            self.snapshot = Some(snapshot);
                            self.phase = Phase::Waiting;
                        }
                        Ok(State::Failed { code }) => {
                            self.finish(format!("Collection failed. {code}"))
                        }
                        _ => self.finish("Invalid final state".into()),
                    }
                }
            }
        }
        if self.phase == Phase::Waiting {
            self.message = "Waiting for import queue".into();
            if !queue.busy() && queue.start(handle, vec![*self.snapshot.clone().unwrap()]) {
                self.phase = Phase::Importing;
            }
        }
        if self.phase == Phase::Importing {
            match &queue.rows()[0].status {
                Status::Done(result) => self.finish(format!("Import {:?}", result.status)),
                Status::Failed(e) => {
                    self.message = format!("Import failed. {e}");
                    self.phase = Phase::RetryImport;
                }
                Status::Unconfirmed(_) => self.message = "Import outcome unknown".into(),
                status if queue.busy() => self.message = format!("Import {status:?}"),
                status => self.finish(format!("Import {status:?}")),
            }
        }
        self.phase == Phase::Waiting || self.phase == Phase::Importing && !queue.needs_retry()
    }
}
