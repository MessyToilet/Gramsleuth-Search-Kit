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
                        assert_eq!(body, r#"{"jobId":"abc","subjectId":"123"}"#);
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
