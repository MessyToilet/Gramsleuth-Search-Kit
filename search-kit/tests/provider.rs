use search_kit::provider::*;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};

struct Fake {
    caps: Capabilities,
    cancelled: AtomicBool,
}

fn fake() -> Fake {
    Fake {
        caps: Capabilities {
            protocol_version: 1,
            complete_snapshot_v1: true,
            cancellation: true,
        },
        cancelled: AtomicBool::default(),
    }
}

fn job() -> Job {
    Job {
        job_id: "test-01".into(),
        subject_id: "12345678901234567890".into(),
    }
}

fn success() -> Status {
    Status {
        job_id: job().job_id,
        state: State::Succeeded {
            snapshot: serde_json::from_str(include_str!(
                "../../backend/examples/snapshot.example.json"
            ))
            .unwrap(),
        },
    }
}

impl Provider for Fake {
    fn capabilities(&self) -> Reply<'_, Capabilities> {
        Box::pin(async { Ok(self.caps) })
    }
    fn submit(&self, j: Job) -> Reply<'_, Status> {
        Box::pin(async move {
            Ok(Status {
                job_id: j.job_id,
                state: State::Queued {},
            })
        })
    }
    fn status(&self, j: Job) -> Reply<'_, Status> {
        Box::pin(async move {
            if self.cancelled.load(Ordering::SeqCst) {
                Ok(Status {
                    job_id: j.job_id,
                    state: State::Cancelled {},
                })
            } else if j.job_id == "fail" {
                Ok(Status {
                    job_id: j.job_id,
                    state: State::Failed {
                        code: Error::CollectionFailed,
                    },
                })
            } else {
                Ok(success())
            }
        })
    }
    fn cancel(&self, j: Job) -> Reply<'_, Status> {
        self.cancelled.store(true, Ordering::SeqCst);
        self.status(j)
    }
}

#[tokio::test]
async fn lifecycle() {
    let provider = Session::connect(Arc::new(fake())).await.unwrap();
    assert!(matches!(
        provider.submit(&job()).await.unwrap().state,
        State::Queued {}
    ));
    assert!(matches!(
        provider.status(&job()).await.unwrap().state,
        State::Succeeded { .. }
    ));
    let failed = Job {
        job_id: "fail".into(),
        ..job()
    };
    provider.submit(&failed).await.unwrap();
    assert!(matches!(
        provider.status(&failed).await.unwrap().state,
        State::Failed {
            code: Error::CollectionFailed
        }
    ));
    let pending = Job {
        job_id: "pending".into(),
        ..job()
    };
    provider.submit(&pending).await.unwrap();
    assert!(matches!(
        provider.cancel(&pending).await.unwrap().state,
        State::Cancelled {}
    ));
    assert!(matches!(
        provider.status(&pending).await.unwrap().state,
        State::Cancelled {}
    ));
}

#[tokio::test]
async fn unsupported_capabilities() {
    let caps = fake().caps;
    for bad in [
        Capabilities {
            protocol_version: 2,
            ..caps
        },
        Capabilities {
            complete_snapshot_v1: false,
            ..caps
        },
        Capabilities {
            cancellation: false,
            ..caps
        },
    ] {
        assert!(matches!(
            Session::connect(Arc::new(Fake {
                caps: bad,
                ..fake()
            }))
            .await,
            Err(Error::Unsupported)
        ));
    }
}

#[test]
fn only_job_and_subject_cross_boundary() {
    assert_eq!(
        serde_json::to_value(job()).unwrap(),
        serde_json::json!({"jobId":"test-01","subjectId":"12345678901234567890"})
    );
    assert!(
        serde_json::from_str::<Job>(r#"{"jobId":"a","subjectId":"1","database":"forbidden"}"#)
            .is_err()
    );
    assert!(Job {
        job_id: "../auth".into(),
        ..job()
    }
    .validate()
    .is_err());
}

#[test]
fn reject_mismatched_and_partial_results() {
    let raw = serde_json::to_value(success()).unwrap();
    for (key, value) in [
        ("/jobId", serde_json::json!("other")),
        ("/snapshot/subject/id", serde_json::json!("1")),
        ("/snapshot/following/complete", serde_json::json!(false)),
        ("/snapshot/followers/complete", serde_json::json!(false)),
        ("/snapshot/schemaVersion", serde_json::json!(2)),
    ] {
        let mut input = raw.clone();
        *input.pointer_mut(key).unwrap() = value;
        assert!(matches!(
            serde_json::from_value::<Status>(input)
                .unwrap()
                .checked(&job()),
            Err(Error::InvalidResult)
        ));
    }
    assert!(
        serde_json::from_str::<Status>(r#"{"jobId":"a","state":"cancelled","snapshot":{}}"#)
            .is_err()
    );
}

#[test]
fn documented_wire_examples() {
    let mut examples = include_str!("../../docs/api/scraper-provider.md")
        .lines()
        .filter(|l| l.starts_with('{'));
    let caps: Capabilities = serde_json::from_str(examples.next().unwrap()).unwrap();
    assert_eq!(caps.protocol_version, 1);
    let request: Job = serde_json::from_str(examples.next().unwrap()).unwrap();
    for example in examples.by_ref().take(5) {
        serde_json::from_str::<Status>(example)
            .unwrap()
            .checked(&request)
            .unwrap();
    }
    let error: serde_json::Value = serde_json::from_str(examples.next().unwrap()).unwrap();
    assert_eq!(
        serde_json::from_value::<Error>(error["code"].clone()).unwrap(),
        Error::RateLimited
    );
    assert!(examples.next().is_none());
}
