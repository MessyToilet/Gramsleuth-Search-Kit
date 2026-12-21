use search_kit::api::*;
use std::{
    io::{BufRead, BufReader, Read, Write},
    net::TcpListener,
    thread,
    time::Duration,
};
use tokio::{runtime::Handle, sync::oneshot};

const KEY: &str = "test-secret";
const READY: &str = r#"{"status":"ready","provider":"sqlite"}"#;

struct Exchange {
    path: String,
    body: String,
    id: String,
}

fn mock(
    status: u16,
    body: &str,
    before_reply: impl FnOnce() + Send + 'static,
    timeout: Duration,
) -> (Client, thread::JoinHandle<Exchange>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let client = Client::new(
        &format!("http://{}", listener.local_addr().unwrap()),
        Some(KEY),
        timeout,
    )
    .unwrap();
    let body = body.to_owned();
    let server = thread::spawn(move || {
        let (mut socket, _) = listener.accept().unwrap();
        socket
            .set_read_timeout(Some(Duration::from_secs(3)))
            .unwrap();
        let mut reader = BufReader::new(&mut socket);
        let mut path = String::new();
        reader.read_line(&mut path).unwrap();
        let mut headers = std::collections::HashMap::new();
        for line in reader.by_ref().lines() {
            let line = line.unwrap();
            if line.is_empty() {
                break;
            }
            let (name, value) = line.split_once(": ").unwrap();
            headers.insert(name.to_lowercase(), value.to_owned());
        }
        assert!(headers["authorization"] == format!("Bearer {KEY}"));
        let id = headers.remove("x-request-id").unwrap();
        let mut input = vec![
            0;
            headers
                .get("content-length")
                .map_or(0, |v| v.parse().unwrap())
        ];
        reader.read_exact(&mut input).unwrap();
        before_reply();
        let _ = write!(socket, "HTTP/1.1 {status} Mock\r\nX-Request-Id: {id}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",body.len());
        Exchange {
            path,
            body: String::from_utf8(input).unwrap(),
            id,
        }
    });
    (client, server)
}

fn endpoint(body: &str) -> (Client, thread::JoinHandle<Exchange>) {
    mock(200, body, || {}, Duration::from_secs(3))
}

#[tokio::test]
async fn readiness_and_compatibility_fixtures() {
    let (api, server) = endpoint(READY);
    let reply = api.ready().await.unwrap();
    assert_eq!(reply.data.provider, Provider::Sqlite);
    let exchange = server.join().unwrap();
    assert_eq!(exchange.id, reply.request_id);
    assert_eq!(exchange.path, "GET /health/ready HTTP/1.1\r\n");

    let cases: serde_json::Value = serde_json::from_str(include_str!(
        "../../backend/examples/compatibility/scenario.json"
    ))
    .unwrap();
    let (api, server) = endpoint(&cases[4]["expected"].to_string());
    let page = api
        .search(
            "person",
            Pagination {
                limit: 2,
                offset: 0,
            },
        )
        .await
        .unwrap();
    assert_ne!(page.request_id, reply.request_id);
    assert_eq!(
        serde_json::to_value(page.data).unwrap(),
        cases[4]["expected"]
    );
    assert_eq!(
        server.join().unwrap().path,
        "GET /api/v1/users/search?q=person&limit=2&offset=0 HTTP/1.1\r\n"
    );

    let initial = include_str!("../../backend/examples/compatibility/initial.json");
    let (api, server) = endpoint(&cases[0]["expected"].to_string());
    let imported = api
        .import_snapshot(&serde_json::from_str(initial).unwrap())
        .await
        .unwrap();
    assert_eq!(imported.data.status, ImportStatus::Imported);
    let exchange = server.join().unwrap();
    assert_eq!(exchange.path, "POST /api/v1/snapshots HTTP/1.1\r\n");
    assert_eq!(
        serde_json::from_str::<serde_json::Value>(&exchange.body).unwrap(),
        serde_json::from_str::<serde_json::Value>(initial).unwrap()
    );

    for case in cases
        .as_array()
        .unwrap()
        .iter()
        .filter(|v| v["status"] == 200)
    {
        let expected = case["expected"].clone();
        fn roundtrip<T: serde::de::DeserializeOwned + serde::Serialize>(
            expected: serde_json::Value,
        ) {
            let parsed: T = serde_json::from_value(expected.clone()).unwrap();
            assert_eq!(serde_json::to_value(parsed).unwrap(), expected);
        }
        match case["path"].as_str().unwrap() {
            "/graph/all" => roundtrip::<GraphSnapshot>(expected),
            "/graph/view" => roundtrip::<GraphPage>(expected),
            "/snapshots" => roundtrip::<ImportResult>(expected),
            "/import-state" => roundtrip::<ImportState>(expected),
            path if path.contains("/changes") => roundtrip::<FollowerChanges>(expected),
            path if path.contains("/history") => roundtrip::<Page<FollowPeriod>>(expected),
            _ => roundtrip::<Page<User>>(expected),
        }
    }
}

#[tokio::test]
async fn malformed_json_unauthorized_and_timeout_are_sanitized() {
    let (api, server) = endpoint(KEY);
    let err = api.ready().await.unwrap_err();
    assert!(matches!(err, Error::InvalidResponse(_)));
    assert!(!format!("{err:?} {err}").contains(KEY));
    server.join().unwrap();
    let (api, server) = mock(401, KEY, || {}, Duration::from_secs(3));
    let err = api.import_state().await.unwrap_err();
    assert!(matches!(err, Error::Http { status: 401, .. }));
    assert!(!format!("{err:?} {err}").contains(KEY));
    server.join().unwrap();
    let (api, server) = mock(
        200,
        READY,
        || thread::sleep(Duration::from_millis(450)),
        Duration::from_millis(200),
    );
    assert!(matches!(api.ready().await, Err(Error::Timeout(_))));
    server.join().unwrap();
}

#[tokio::test]
async fn replacing_a_pending_read_discards_late_results() {
    let (accepted, wait_for_request) = oneshot::channel();
    let (release, wait_for_cancel) = std::sync::mpsc::channel();
    let (old, server) = mock(
        200,
        READY,
        move || {
            accepted.send(()).unwrap();
            wait_for_cancel
                .recv_timeout(Duration::from_secs(5))
                .unwrap();
        },
        Duration::from_secs(3),
    );
    let (tx, rx) = oneshot::channel();
    let pending = Pending::spawn(
        &Handle::current(),
        async move { old.ready().await },
        move || {
            let _ = tx.send(());
        },
    );
    // Wait for the server to accept before cancelling the read.
    tokio::time::timeout(Duration::from_secs(3), wait_for_request)
        .await
        .unwrap()
        .unwrap();
    pending.cancel();
    assert!(rx.await.is_err());
    let (new, new_server) = endpoint(&READY.replace("sqlite", "postgresql"));
    let (tx, rx) = oneshot::channel();
    let mut pending = Pending::spawn(
        &Handle::current(),
        async move { new.ready().await },
        move || {
            let _ = tx.send(());
        },
    );
    rx.await.unwrap();
    new_server.join().unwrap();
    release.send(()).unwrap();
    server.join().unwrap();
    assert_eq!(
        pending.try_take().unwrap().unwrap().data.provider,
        Provider::Postgresql
    );
}

#[test]
fn reject_insecure_or_ambiguous_configuration() {
    for url in [
        "http://example.org",
        "https://user:secret@example.org",
        "https://example.org?token=secret",
    ] {
        assert!(Client::new(url, Some(KEY), Duration::from_secs(2)).is_err());
    }
    assert!(Client::new("https://example.org", Some(KEY), Duration::ZERO).is_err());
}
