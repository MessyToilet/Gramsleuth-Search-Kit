//! A session owns one queue. Only its worker can submit writes.
use crate::api::{Client, Error, ImportResult, Snapshot};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    mpsc::{self, Receiver, TryRecvError},
    Arc,
};
use tokio::runtime::Handle;

pub const MAX_BYTES: usize = 5 * 1024 * 1024;

#[derive(Debug)]
pub enum Status {
    Waiting,
    Checking,
    Posting,
    Done(ImportResult),
    Oversized,
    Incomplete,
    Failed(Error),
    Cancelled,
    Unconfirmed(Error),
}

#[derive(Debug)]
pub struct Row {
    pub import_id: String,
    pub status: Status,
}

struct Update {
    index: usize,
    status: Status,
}

pub struct Queue {
    pub(crate) identity: Arc<()>,
    client: Client,
    rows: Vec<Row>,
    pending: Option<Receiver<Update>>,
    cancel: Arc<AtomicBool>,
    items: Vec<Option<Arc<Snapshot>>>,
}

impl Queue {
    pub fn new(client: Client) -> Self {
        Self {
            identity: Arc::new(()),
            client,
            rows: vec![],
            items: vec![],
            pending: None,
            cancel: Arc::default(),
        }
    }

    /// Results stay in input order for stable source/file association.
    pub fn rows(&self) -> &[Row] {
        &self.rows
    }

    pub fn busy(&self) -> bool {
        self.pending.is_some() || self.needs_retry()
    }

    pub fn needs_retry(&self) -> bool {
        self.pending.is_none()
            && self
                .rows
                .iter()
                .any(|r| matches!(r.status, Status::Unconfirmed(_)))
    }

    /// Refuse a second batch until the first has settled.
    pub fn start(&mut self, handle: &Handle, batch: Vec<Snapshot>) -> bool {
        if self.busy() || batch.is_empty() {
            return false;
        }
        self.rows = batch
            .iter()
            .map(|s| Row {
                import_id: s.import_id.clone(),
                status: Status::Waiting,
            })
            .collect();
        self.items = batch.into_iter().map(|s| Some(Arc::new(s))).collect();
        self.cancel = Arc::default();
        self.run(handle, false);
        true
    }

    /// Resolve a lost acknowledgement, even if later items have been cancelled.
    pub fn retry(&mut self, handle: &Handle) {
        if self.needs_retry() {
            self.run(handle, true);
        }
    }

    pub fn cancel(&self) {
        self.cancel.store(true, Ordering::Release);
    }

    /// Call each frame. Returns true while the worker needs polling.
    pub fn poll(&mut self) -> bool {
        let Some(rx) = &self.pending else {
            return false;
        };
        loop {
            match rx.try_recv() {
                Ok(Update { index, status }) => {
                    if !matches!(
                        status,
                        Status::Checking | Status::Posting | Status::Unconfirmed(_)
                    ) {
                        self.items[index] = None;
                    }
                    self.rows[index].status = status;
                }
                Err(TryRecvError::Empty) => return true,
                Err(TryRecvError::Disconnected) => {
                    self.pending = None;
                    // A panic or runtime shutdown must not silently unlock an unacknowledged write.
                    for row in &mut self.rows {
                        if matches!(row.status, Status::Posting | Status::Checking) {
                            row.status = Status::Unconfirmed(Error::WorkerStopped);
                        }
                    }
                    return false;
                }
            }
        }
    }

    fn run(&mut self, handle: &Handle, retry: bool) {
        let mut items: Vec<_> = self
            .items
            .iter()
            .enumerate()
            .filter_map(|(i, s)| Some((i, s.clone()?)))
            .collect();
        items.sort_by(|(_, a), (_, b)| {
            (a.snapshot_at, &a.import_id).cmp(&(b.snapshot_at, &b.import_id))
        });
        let client = self.client.clone();
        let cancel = self.cancel.clone();
        let (tx, rx) = mpsc::channel();
        self.pending = Some(rx);
        handle.spawn(async move {
            for (position, (index, snapshot)) in items.into_iter().enumerate() {
                let report = |status| tx.send(Update { index, status }).is_ok();
                if !report(Status::Checking) {
                    break;
                }
                let status =
                    submit(&client, &snapshot, &cancel, retry && position == 0, &report).await;
                let stop = matches!(status, Status::Unconfirmed(_));
                if !report(status) || stop {
                    break;
                }
            }
        });
    }
}

impl Drop for Queue {
    fn drop(&mut self) {
        self.cancel();
    }
}

async fn submit(
    client: &Client,
    snapshot: &Snapshot,
    cancel: &AtomicBool,
    mut uncertain: bool,
    report: &impl Fn(Status) -> bool,
) -> Status {
    if !snapshot.following.complete || !snapshot.followers.complete {
        return Status::Incomplete;
    }
    if !serde_json::to_vec(snapshot).is_ok_and(|bytes| bytes.len() <= MAX_BYTES) {
        return Status::Oversized;
    }
    for attempt in 0..2 {
        if !uncertain && cancel.load(Ordering::Acquire) {
            return Status::Cancelled;
        }
        let state = match client.import_state().await {
            Ok(reply) => reply.data,
            Err(e) if uncertain => return Status::Unconfirmed(e),
            Err(e) => return Status::Failed(e),
        };
        // Even behind the watermark, the backend can recognize an exact replay.
        let behind = state
            .last_snapshot_at
            .is_some_and(|at| snapshot.snapshot_at <= at);
        if !uncertain && cancel.load(Ordering::Acquire) {
            return Status::Cancelled;
        }
        if !report(Status::Posting) {
            return Status::Cancelled;
        }
        let error = match client.import_snapshot(snapshot).await {
            Ok(reply)
                if reply.data.import_id == snapshot.import_id
                    && (!behind || reply.data.status == crate::api::ImportStatus::Replayed) =>
            {
                return Status::Done(reply.data)
            }
            Ok(reply) => Error::InvalidResponse(reply.request_id),
            Err(
                e @ Error::Http {
                    status: 400 | 409 | 413,
                    ..
                },
            ) => return Status::Failed(e),
            Err(
                e @ Error::Http {
                    status: 401 | 403 | 404 | 429,
                    ..
                },
            ) if !uncertain => return Status::Failed(e),
            Err(e) => e,
        };
        if attempt == 1 {
            return Status::Unconfirmed(error);
        }
        uncertain = true;
    }
    unreachable!()
}
