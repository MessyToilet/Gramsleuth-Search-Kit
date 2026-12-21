use super::*;
use std::sync::Arc;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpListener,
    task::JoinHandle,
};

const CAPS: &str = r#"{"protocolVersion":1,"completeSnapshotV1":true,"cancellation":true}"#;
const RUN: &str = r#"{"jobId":"abc","state":"running"}"#;
const STOP: &str = r#"{"jobId":"abc","state":"cancelled"}"#;
fn job() -> Job {
    Job {
        job_id: "abc".into(),
        subject_id: "123".into(),
    }
}

async fn mock(
    token: &'static str,
    responses: Vec<(u16, &str, &str)>,
    deadline: Duration,
) -> (Arc<HttpProvider>, JoinHandle<Vec<String>>) {
    mock_target(token, responses, deadline, "123").await
}

async fn mock_target(
    token: &'static str,
    responses: Vec<(u16, &str, &str)>,
    deadline: Duration,
    subject: &str,
) -> (Arc<HttpProvider>, JoinHandle<Vec<String>>) {
    let expected = format!(r#"{{"jobId":"abc","subjectId":"{subject}"}}"#);
    let server = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let endpoint = format!("http://{}/custom", server.local_addr().unwrap());
    let provider = HttpProvider::build(
        Url::parse(&endpoint).unwrap(),
        |key| {
            assert_eq!(key, format!("{endpoint}/"));
            Ok(token.into())
        },
        deadline,
    )
    .unwrap();
    let replies:Vec<_>=responses.into_iter().map(|(code,header,body)| (code,format!("HTTP/1.1 {code} Mock\r\n{header}Connection: close\r\nContent-Length: {}\r\n\r\n{body}",body.len()))).collect();
    let task = tokio::spawn(async move {
        let mut seen = Vec::new();
        for (code, reply) in replies {
            let (mut stream, _) = timeout(Duration::from_secs(6), server.accept())
                .await
                .unwrap()
                .unwrap();
            let mut data = Vec::new();
            loop {
                let n = stream.read_buf(&mut data).await.unwrap();
                assert_ne!(n, 0);
                let raw = String::from_utf8_lossy(&data);
                if let Some((head, body)) = raw.split_once("\r\n\r\n") {
                    let head = head.to_ascii_lowercase();
                    let length = head
                        .lines()
                        .find_map(|l| l.strip_prefix("content-length: "))
                        .map(|v| v.parse().unwrap())
                        .unwrap_or(0usize);
                    if body.len() < length {
                        continue;
                    }
                    assert!(
                        head.contains(&format!("authorization: bearer {token}\r\n"))
                            || head.ends_with(&format!("authorization: bearer {token}"))
                    );
                    if head.starts_with("post ") {
                        assert!(head.contains("idempotency-key: abc"));
                        assert_eq!(body, expected);
                    }
                    seen.push(raw.lines().next().unwrap().to_owned());
                    break;
                }
            }
            if code == 0 {
                tokio::spawn(async move {
                    sleep(Duration::from_secs(2)).await;
                    drop(stream);
                });
            } else {
                stream.write_all(reply.as_bytes()).await.unwrap();
            }
        }
        seen
    });
    (Arc::new(provider), task)
}

#[tokio::test]
async fn two_endpoints_isolate_tokens_and_bind_results() {
    let (a, seen) = mock(
        "first",
        vec![
            (200, "", CAPS),
            (202, "", RUN),
            (202, "", RUN),
            (200, "", STOP),
        ],
        REQUEST,
    )
    .await;
    let (b, other) = mock(
        "second",
        vec![(200, "", CAPS), (401, "", "secret")],
        REQUEST,
    )
    .await;
    let a = Session::connect(a).await.unwrap();
    let b = Session::connect(b).await.unwrap();
    assert!(matches!(
        a.submit(&job()).await.unwrap().state,
        State::Running {}
    ));
    assert!(matches!(b.submit(&job()).await, Err(Error::Unauthorized)));
    a.cancel(&job()).await.unwrap();
    assert!(matches!(
        poll_terminal(&a, &job(), |_| {}).await.unwrap().state,
        State::Cancelled {}
    ));
    assert_eq!(
        seen.await.unwrap(),
        [
            "GET /custom/v1/capabilities HTTP/1.1",
            "POST /custom/v1/jobs HTTP/1.1",
            "DELETE /custom/v1/jobs/abc HTTP/1.1",
            "GET /custom/v1/jobs/abc HTTP/1.1"
        ]
    );
    assert_eq!(other.await.unwrap().len(), 2);
}

#[tokio::test]
async fn timeout_looks_up_without_a_second_post() {
    let (client, seen) = mock(
        "token",
        vec![(0, "", ""), (200, "", RUN)],
        Duration::from_millis(400),
    )
    .await;
    client.submit(job()).await.unwrap();
    assert_eq!(
        seen.await.unwrap(),
        [
            "POST /custom/v1/jobs HTTP/1.1",
            "GET /custom/v1/jobs/abc HTTP/1.1"
        ]
    );
}

#[tokio::test]
async fn rate_limits_and_rejected_results() {
    let (client, seen) = mock(
        "token",
        vec![
            (429, "Retry-After: 0\r\n", ""),
            (200, "", RUN),
            (429, "Retry-After: 60\r\n", ""),
            (200, "", r#"{"jobId":"other","state":"queued"}"#),
            (200, "", "bad"),
            (200, "", &"a".repeat(CONTROL + 1)),
        ],
        REQUEST,
    )
    .await;
    client.status(job()).await.unwrap();
    assert!(matches!(
        client.status(job()).await,
        Err(Error::RateLimited)
    ));
    for _ in 0..2 {
        assert!(matches!(
            client.status(job()).await,
            Err(Error::InvalidResult)
        ));
    }
    assert!(matches!(
        client.capabilities().await,
        Err(Error::InvalidResult)
    ));
    assert_eq!(seen.await.unwrap().len(), 6);
}

#[tokio::test]
async fn reject_redirects_and_unsafe_configuration() {
    for bad in [
        "http://127.0.0.1",
        "https://user:pw@example.org",
        "https://example.org?a=b",
        "https://example.org#key",
    ] {
        assert!(matches!(
            HttpProvider::new(bad, |_| panic!()),
            Err(Error::InvalidRequest)
        ));
    }
    let trap = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let location = format!(
        "Location: http://localhost:{}/trap\r\n",
        trap.local_addr().unwrap().port()
    );
    let (client, seen) = mock("token", vec![(307, &location, "")], Duration::from_secs(1)).await;
    assert!(matches!(
        client.submit(job()).await,
        Err(Error::InvalidResult)
    ));
    assert!(timeout(Duration::from_millis(100), trap.accept())
        .await
        .is_err());
    assert_eq!(seen.await.unwrap().len(), 1);
}

const SUCCESS: &str = r#"{"jobId":"abc","state":"succeeded","snapshot":{"schemaVersion":1,"importId":"external-123","snapshotAt":1000,"subject":{"id":"123","username":"test","name":"Test"},"followers":{"complete":true,"users":[]},"following":{"complete":true,"users":[]}}}"#;

async fn drive(run: &mut crate::collection::Collection, queue: &mut crate::ingestion::Queue) {
    timeout(Duration::from_secs(15), async {
        loop {
            queue.poll();
            if !run.poll(&tokio::runtime::Handle::current(), queue) && !queue.busy() {
                break;
            }
            sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn losing_destination_or_cancelling_suppresses_late_success() {
    use crate::{api::Client, collection::Collection, ingestion::Queue};
    let h = tokio::runtime::Handle::current();
    let client = Client::new("http://127.0.0.1:55555", None, REQUEST).unwrap();
    let mut old = Queue::new(client.clone());
    let mut new = Queue::new(client);
    for switch in [true, false] {
        let (http, seen) = mock(
            "fixture",
            vec![(200, "", CAPS), (200, "", SUCCESS)],
            REQUEST,
        )
        .await;
        let session = Arc::new(Session::connect(http).await.unwrap());
        let mut run = Collection::start(&h, &old, session, job()).unwrap();
        seen.await.unwrap();
        if switch {
            run.poll(&h, &mut new);
        } else {
            run.cancel(&h);
        }
        drive(&mut run, &mut old).await;
        assert!(run.finished());
        assert!(old.rows().is_empty() && new.rows().is_empty());
    }
}

#[tokio::test]
#[ignore = "requires built Node backend and Python"]
async fn scraper_queue_both_adapters() {
    use crate::{
        builtin::Builtin,
        collection::Collection,
        ingestion::{Queue, Status},
        local::Launch,
    };
    let h = tokio::runtime::Handle::current();
    let tmp = tempfile::tempdir().unwrap();
    let service = Launch::development(tmp.path().join("jobs.sqlite"))
        .start()
        .await
        .unwrap()
        .data;
    // A finished reply can be waiting for the UI when the active profile changes.
    let other = Launch::development(tmp.path().join("other.sqlite"))
        .start()
        .await
        .unwrap()
        .data;
    let mut other_queue = Queue::new(other.client.clone());
    let mut queue = Queue::new(service.client.clone());
    let (late, seen) = mock(
        "fixture",
        vec![(200, "", CAPS), (200, "", SUCCESS)],
        REQUEST,
    )
    .await;
    let mut late_run = Collection::start(
        &h,
        &queue,
        Arc::new(Session::connect(late).await.unwrap()),
        job(),
    )
    .unwrap();
    seen.await.unwrap();
    drive(&mut late_run, &mut other_queue).await;
    assert!(late_run.finished());
    assert!(other_queue.rows().is_empty());
    assert!(other
        .client
        .import_state()
        .await
        .unwrap()
        .data
        .last_snapshot_at
        .is_none());
    other.stop().await.unwrap();

    let (http, seen) = mock(
        "fixture",
        vec![(200, "", CAPS), (202, "", RUN), (200, "", SUCCESS)],
        REQUEST,
    )
    .await;
    let mut run = Collection::start(
        &h,
        &queue,
        Arc::new(Session::connect(http).await.unwrap()),
        job(),
    )
    .unwrap();
    drive(&mut run, &mut queue).await;
    assert!(
        matches!(queue.rows()[0].status, Status::Done(_)),
        "{}",
        run.message()
    );
    assert_eq!(queue.rows()[0].import_id, "external-123");
    assert_eq!(seen.await.unwrap().len(), 3);

    let python = std::process::Command::new(if cfg!(windows) { "python" } else { "python3" })
        .args(["-I", "-c", "import sys;print(sys.executable)"])
        .output()
        .unwrap();
    let adapter = Builtin::new(
        String::from_utf8(python.stdout).unwrap().trim().into(),
        std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("tests/fixtures/fake_collector.py"),
        "secret-fixture".into(),
    );
    let session = Arc::new(Session::connect(Arc::new(adapter)).await.unwrap());
    let mut run = Collection::start(
        &h,
        &queue,
        session,
        Job {
            job_id: "second".into(),
            subject_id: "1".into(),
        },
    )
    .unwrap();
    drive(&mut run, &mut queue).await;
    assert!(
        matches!(queue.rows()[0].status, Status::Done(_)),
        "{}",
        run.message()
    );
    assert_ne!(queue.rows()[0].import_id, "external-123");
    assert!(
        service
            .client
            .import_state()
            .await
            .unwrap()
            .data
            .last_snapshot_at
            .unwrap()
            > 1000
    );
    service.stop().await.unwrap();
}

#[tokio::test]
async fn status_retry_reuses_the_original_job() {
    use crate::{api::Client, collection::Collection, ingestion::Queue};
    let h = tokio::runtime::Handle::current();
    let mut q = Queue::new(Client::new("http://127.0.0.1:55555", None, REQUEST).unwrap());
    let (http, seen) = mock(
        "fixture",
        vec![
            (200, "", CAPS),
            (202, "", RUN),
            (401, "", ""),
            (200, "", STOP),
        ],
        REQUEST,
    )
    .await;
    let session = Arc::new(Session::connect(http).await.unwrap());
    let mut run = Collection::start(&h, &q, session, job()).unwrap();
    drive(&mut run, &mut q).await;
    assert_eq!(run.retry_label(&q), Some("Retry status"));
    run.retry(&h, &mut q);
    drive(&mut run, &mut q).await;
    assert!(run.finished() && q.rows().is_empty());
    let requests = seen.await.unwrap();
    assert_eq!(
        requests.iter().filter(|r| r.starts_with("POST ")).count(),
        1
    );
    assert_eq!(requests[2], requests[3]);
}

#[tokio::test]
#[ignore = "run via backend/scripts/parity.mjs with fresh databases"]
async fn parity_step() {
    use crate::{
        api,
        builtin::Builtin,
        collection::Collection,
        ingestion::{Queue, Status as Import},
        preview::Preview,
    };
    use std::{env::var, path::PathBuf};
    let token = var("SK19_TOKEN").unwrap();
    let connect = |name: &str| {
        let port = var(name).unwrap().parse::<u16>().unwrap();
        api::Client::new(&format!("http://127.0.0.1:{port}"), Some(&token), REQUEST).unwrap()
    };
    let mut queue = Queue::new(connect("SK19_PORT"));
    let handle = tokio::runtime::Handle::current();
    let file = var("SK19_FILE").unwrap();
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let path = root.join("../backend/examples/compatibility").join(&file);
    let snapshot: serde_json::Value =
        serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
    let target = Job {
        job_id: "abc".into(),
        subject_id: snapshot["subject"]["id"].as_str().unwrap().into(),
    };
    let source = var("SK19_SOURCE").unwrap();
    if source == "upload" {
        let preview = Preview::read(vec![path]);
        assert!(queue.start(&handle, preview.snapshots));
        timeout(REQUEST, async {
            while queue.poll() {
                sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap();
    } else {
        let provider: Arc<dyn Provider> = match source.as_str() {
            "builtin" => Arc::new(Builtin::new(
                var("SK19_PYTHON").unwrap().into(),
                root.join("tests/fixtures/parity.py"),
                file.trim_end_matches(".json").into(),
            )),
            "external" => {
                let reply =
                    serde_json::json!({"jobId":"abc","state":"succeeded","snapshot":snapshot})
                        .to_string();
                mock_target(
                    "fixture",
                    vec![(200, "", CAPS), (200, "", &reply)],
                    REQUEST,
                    &target.subject_id,
                )
                .await
                .0
            }
            _ => unreachable!(),
        };
        let session = Arc::new(Session::connect(provider).await.unwrap());
        let mut run = Collection::start(&handle, &queue, session, target).unwrap();
        if var("SK19_SWITCH").is_ok() {
            let mut other = Queue::new(connect("SK19_OTHER"));
            drive(&mut run, &mut other).await;
            assert!(run.finished() && other.rows().is_empty() && queue.rows().is_empty());
            return;
        }
        drive(&mut run, &mut queue).await;
        assert_eq!(queue.rows().len(), 1, "{}", run.message());
    }
    match &queue.rows()[0].status {
        Import::Done(result) => println!("SK19_RESULT {}", serde_json::to_string(result).unwrap()),
        Import::Failed(api::Error::Http { status: 409, .. }) if file == "stale.json" => {
            println!("SK19_RESULT 409")
        }
        other => panic!("unexpected queue status {other:?}"),
    }
}
