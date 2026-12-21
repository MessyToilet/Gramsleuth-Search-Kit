use search_kit::{
    builtin::Builtin,
    provider::{Error, Job, Session, State},
};
use std::{path::PathBuf, sync::Arc, time::Duration};

fn job(id: &str) -> Job {
    Job {
        job_id: id.into(),
        subject_id: id.into(),
    }
}

fn python() -> PathBuf {
    let exe = if cfg!(windows) { "python" } else { "python3" };
    let out = std::process::Command::new(exe)
        .args(["-I", "-c", "import sys; print(sys.executable)"])
        .output()
        .unwrap();
    assert!(out.status.success());
    String::from_utf8(out.stdout).unwrap().trim().into()
}

async fn session(exe: PathBuf) -> Session {
    Session::connect(Arc::new(Builtin::new(
        exe,
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/fake_collector.py"),
        "secret-fixture".into(),
    )))
    .await
    .unwrap()
}

async fn finish(session: &Session, job: &Job) -> State {
    tokio::time::timeout(Duration::from_secs(15), async {
        loop {
            match session.status(job).await.unwrap().state {
                State::Running {} => tokio::time::sleep(Duration::from_millis(20)).await,
                terminal => return terminal,
            }
        }
    })
    .await
    .unwrap()
}

#[tokio::test]
async fn isolated_jobs_replay_and_reject_incomplete_results() {
    let session = session(python()).await;
    for id in ["1", "3", "4", "5"] {
        session.submit(&job(id)).await.unwrap();
    }
    for id in ["1", "5"] {
        let task = job(id);
        let result = finish(&session, &task).await;
        let reply = serde_json::to_string(&result).unwrap();
        assert!(!reply.contains("secret-fixture"));
        assert!(
            matches!(result, State::Succeeded {snapshot} if snapshot.subject.name.as_deref()==Some("José"))
        );
        assert_eq!(
            reply,
            serde_json::to_string(&session.submit(&task).await.unwrap().state).unwrap()
        );
        assert!(matches!(
            session.cancel(&task).await.unwrap().state,
            State::Succeeded { .. }
        ));
    }
    assert!(matches!(
        finish(&session, &job("3")).await,
        State::Failed {
            code: Error::CollectionFailed
        }
    ));
    assert!(matches!(
        finish(&session, &job("4")).await,
        State::Failed {
            code: Error::InvalidResult
        }
    ));
    let conflict = Job {
        subject_id: "9".into(),
        ..job("1")
    };
    assert!(matches!(
        session.submit(&conflict).await,
        Err(Error::Conflict)
    ));
}

#[tokio::test]
async fn missing_python_and_cancellation() {
    let missing = session("missing-search-kit-python".into()).await;
    assert!(matches!(
        missing.submit(&job("1")).await,
        Err(Error::Unavailable)
    ));
    let session = session(python()).await;
    let task = job("2");
    session.submit(&task).await.unwrap();
    tokio::time::sleep(Duration::from_millis(250)).await;
    for _ in 0..2 {
        let result = tokio::time::timeout(Duration::from_secs(5), session.cancel(&task))
            .await
            .unwrap()
            .unwrap();
        assert!(matches!(result.state, State::Cancelled {}));
    }
}

#[test]
fn collector_diagnostics_never_reach_either_stream() {
    use std::{
        io::Write,
        process::{Command, Stdio},
    };
    let dir = tempfile::tempdir().unwrap();
    let mut command = Command::new(python());
    command.env_clear();
    #[cfg(windows)]
    command.env("SystemRoot", std::env::var_os("SystemRoot").unwrap());
    let mut child = command
        .args(["-I", "-B"])
        .arg(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/fake_collector.py"))
        .current_dir(dir.path())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    child
        .stdin
        .take()
        .unwrap()
        .write_all(br#"{"subjectId":"3","cookie":"secret-fixture"}"#)
        .unwrap();
    let output = child.wait_with_output().unwrap();
    assert!(output.status.success());
    assert!(output.stderr.is_empty());
    assert!(!String::from_utf8_lossy(&output.stdout).contains("secret-fixture"));
    assert!(matches!(
        serde_json::from_slice::<State>(&output.stdout).unwrap(),
        State::Failed {
            code: Error::CollectionFailed
        }
    ));
}
