use search_kit::{
    ingestion::{Queue, Status, MAX_BYTES},
    local::Launch,
    preview::Preview,
};
use std::fs;
const VALID: &str = include_str!("../../backend/examples/snapshot.example.json");

#[test]
fn mixed_batch_keeps_order_and_skips_invalid_paths() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path();
    let good = dir.join("valid.json");
    fs::write(&good, VALID).unwrap();
    let mut files = vec![
        dir.join("missing.json"),
        good.clone(),
        dir.join(".").join("valid.json"),
        dir.into(),
    ];
    for (name, text) in [
        ("empty", "".to_string()),
        ("malformed", "{".to_string()),
        (
            "future",
            VALID.replace("\"schemaVersion\": 1", "\"schemaVersion\": 2"),
        ),
        (
            "following",
            VALID.replacen("\"complete\": true", "\"complete\": false", 1),
        ),
        (
            "followers",
            VALID
                .rsplit_once("true")
                .map(|(before, after)| format!("{before}false{after}"))
                .unwrap(),
        ),
        ("large", " ".repeat(MAX_BYTES + 1)),
        ("another", VALID.replace("instagram-", "next-")),
    ] {
        let path = dir.join(name);
        fs::write(&path, text).unwrap();
        files.push(path);
    }
    let p = Preview::read(files);
    assert_eq!(
        p.entries
            .iter()
            .map(|e| e.status.as_str())
            .collect::<Vec<_>>(),
        [
            "Missing or unreadable file",
            "Ready",
            "Duplicate path",
            "Expected a regular file",
            "Empty file",
            "Invalid snapshot JSON",
            "Unsupported schema version",
            "Incomplete relationship lists",
            "Incomplete relationship lists",
            "Exceeds 5 MiB",
            "Ready"
        ]
    );
    assert_eq!(p.snapshots.len(), 2);
    assert_eq!(p.entries[1].index, Some(0));
    assert_eq!(p.entries[10].index, Some(1));
    assert_eq!(fs::read_to_string(good).unwrap(), VALID);
}

#[tokio::test]
#[ignore = "requires built Node backend"]
async fn sqlite_writes_only_after_confirmation() {
    let tmp = tempfile::tempdir().unwrap();
    let service = Launch::development(tmp.path().join("preview.sqlite"))
        .start()
        .await
        .unwrap()
        .data;
    let path = tmp.path().join("snapshot.json");
    fs::write(&path, VALID).unwrap();
    let p = Preview::read(vec![tmp.path().join("missing"), path.clone(), path.clone()]);
    assert_eq!(
        service
            .client
            .import_state()
            .await
            .unwrap()
            .data
            .last_snapshot_at,
        None
    );
    fs::write(path, "changed after preview").unwrap();
    let expected = p.snapshots[0].snapshot_at;
    let mut q = Queue::new(service.client.clone());
    assert!(q.start(&tokio::runtime::Handle::current(), p.snapshots));
    while q.poll() {
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
    }
    assert_eq!(q.rows().len(), 1);
    assert!(matches!(
        q.rows()[p.entries[1].index.unwrap()].status,
        Status::Done(_)
    ));
    assert_eq!(
        service
            .client
            .import_state()
            .await
            .unwrap()
            .data
            .last_snapshot_at,
        Some(expected)
    );
    service.stop().await.unwrap();
}
