use search_kit::{
    api::{Client, Error, ImportStatus, Pagination, Snapshot},
    ingestion::{Queue, Status, MAX_BYTES},
    local::Launch,
};
use std::{
    io::{BufRead, BufReader, Read, Write},
    net::TcpListener,
    thread,
    time::Duration,
};
use tokio::runtime::Handle;

fn initial() -> Snapshot {
    serde_json::from_str(include_str!(
        "../../backend/examples/compatibility/initial.json"
    ))
    .unwrap()
}

async fn settle(q: &mut Queue) {
    tokio::time::timeout(Duration::from_secs(10), async {
        while q.poll() {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    })
    .await
    .unwrap()
}

#[tokio::test]
async fn preflight_and_cancel_never_need_a_service() {
    let mut q =
        Queue::new(Client::new("http://localhost:1", None, Duration::from_secs(1)).unwrap());
    let mut large = initial();
    large.subject.name = Some("x".repeat(MAX_BYTES));
    let mut partial = initial();
    partial.following.complete = false;
    assert!(q.start(&Handle::current(), vec![large, partial]));
    settle(&mut q).await;
    assert!(matches!(q.rows()[0].status, Status::Oversized));
    assert!(matches!(q.rows()[1].status, Status::Incomplete));
    assert!(q.start(&Handle::current(), vec![initial()]));
    q.cancel();
    settle(&mut q).await;
    assert!(matches!(q.rows()[0].status, Status::Cancelled));
}

#[tokio::test]
async fn timeout_rechecks_state_and_replays_original_payload() {
    replay(false).await;
}

#[tokio::test]
async fn unresolved_write_blocks_switch_and_cancellation_skips_only_later_items() {
    replay(true).await;
}

async fn replay(lose_retry: bool) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let client = Client::new(
        &format!("http://{}", listener.local_addr().unwrap()),
        None,
        Duration::from_millis(500),
    )
    .unwrap();
    let server = thread::spawn(move || {
        let mut held = Vec::new();
        let mut posts = vec![];
        for turn in 0..if lose_retry { 6 } else { 4 } {
            let (mut socket, _) = listener.accept().unwrap();
            let mut reader = BufReader::new(&mut socket);
            let mut path = String::new();
            reader.read_line(&mut path).unwrap();
            let mut id = String::new();
            let mut len = 0;
            for line in reader.by_ref().lines() {
                let line = line.unwrap();
                if line.is_empty() {
                    break;
                }
                let (name, value) = line.split_once(": ").unwrap();
                match name.to_ascii_lowercase().as_str() {
                    "x-request-id" => id = value.into(),
                    "content-length" => len = value.parse().unwrap(),
                    _ => {}
                }
            }
            let mut body = vec![0; len];
            reader.read_exact(&mut body).unwrap();
            let reply = if turn % 2 == 0 {
                assert!(path.starts_with("GET /api/v1/import-state "));
                if turn == 0 {
                    r#"{"lastSnapshotAt":null}"#
                } else {
                    r#"{"lastSnapshotAt":100}"#
                }
            } else {
                assert!(path.starts_with("POST /api/v1/snapshots "));
                posts.push(body);
                if turn == 1 || (lose_retry && turn == 3) {
                    // Leave socket open without acknowledging the committed POST.
                    held.push(socket);
                    continue;
                }
                r#"{"status":"replayed","importId":"first","payloadHash":"hash","usersUpserted":0,"edgesRefreshed":0,"periodsStarted":0,"periodsEnded":0}"#
            };
            write!(socket,"HTTP/1.1 200 OK\r\nX-Request-Id: {id}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{reply}",reply.len()).unwrap();
        }
        assert!(posts.iter().all(|post| post == &posts[0]));
        assert_eq!(posts[0], serde_json::to_vec(&initial()).unwrap());
    });
    let mut q = Queue::new(client);
    let mut batch = vec![initial()];
    if lose_retry {
        batch.push(initial());
    }
    assert!(q.start(&Handle::current(), batch));
    assert!(!q.start(&Handle::current(), vec![initial()]));
    settle(&mut q).await;
    if lose_retry {
        assert!(q.busy() && q.needs_retry());
        assert!(!q.start(&Handle::current(), vec![initial()]));
        q.cancel();
        q.retry(&Handle::current());
        settle(&mut q).await;
        assert!(matches!(q.rows()[1].status, Status::Cancelled));
    }
    assert!(!q.busy());
    assert!(
        matches!(&q.rows()[0].status,Status::Done(result) if result.status==ImportStatus::Replayed)
    );
    server.join().unwrap();
}

#[tokio::test]
#[ignore = "requires built Node backend"]
async fn sqlite_partial_batch_preserves_history() {
    let tmp = tempfile::tempdir().unwrap();
    let service = Launch::development(tmp.path().join("queue.sqlite"))
        .start()
        .await
        .unwrap()
        .data;
    let mut q = Queue::new(service.client.clone());
    let first = initial();
    let mut same_time = first.clone();
    same_time.import_id = "zzz".into();
    same_time.following.users.clear();
    let mut invalid = same_time.clone();
    invalid.snapshot_at = 101;
    invalid.import_id = "invalid".into();
    invalid.subject.id = "invalid".into();
    let mut next = first.clone();
    next.snapshot_at = 102;
    next.import_id = "next".into();
    assert!(q.start(
        &Handle::current(),
        vec![next, same_time, invalid, first.clone()]
    ));
    settle(&mut q).await;
    assert!(matches!(q.rows()[0].status, Status::Done(_)));
    assert!(matches!(
        q.rows()[1].status,
        Status::Failed(Error::Http { status: 409, .. })
    ));
    assert!(matches!(
        q.rows()[2].status,
        Status::Failed(Error::Http { status: 400, .. })
    ));
    assert!(matches!(q.rows()[3].status, Status::Done(_)));
    let history = || {
        service.client.history(
            &first.subject.id,
            &first.following.users[0].id,
            Pagination {
                limit: 10,
                offset: 0,
            },
        )
    };
    let before = serde_json::to_value(history().await.unwrap().data).unwrap();
    assert_eq!(before["items"].as_array().unwrap().len(), 1);
    let mut older = first.clone();
    older.import_id = "stale".into();
    older.snapshot_at = 99;
    older.following.users.clear();
    assert!(q.start(&Handle::current(), vec![older, first.clone()]));
    settle(&mut q).await;
    assert!(matches!(
        q.rows()[0].status,
        Status::Failed(Error::Http { status: 409, .. })
    ));
    assert!(
        matches!(&q.rows()[1].status,Status::Done(result) if result.status==ImportStatus::Replayed)
    );
    assert_eq!(
        before,
        serde_json::to_value(history().await.unwrap().data).unwrap()
    );
    assert_eq!(
        service
            .client
            .import_state()
            .await
            .unwrap()
            .data
            .last_snapshot_at,
        Some(102)
    );
    service.stop().await.unwrap();
}
