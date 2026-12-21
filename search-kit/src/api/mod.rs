//! Typed client for backend/src/http/api-server.ts. Invoke on a Tokio worker.
mod types;
pub use types::*;

use reqwest::{
    header::{HeaderValue, AUTHORIZATION},
    RequestBuilder, Url,
};
use serde::de::DeserializeOwned;
use std::{
    future::Future,
    sync::atomic::{AtomicU64, Ordering},
    time::Duration,
};
use tokio::{runtime::Handle, sync::oneshot, task::JoinHandle};

#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum Error {
    #[error("Invalid service configuration")]
    Configuration,
    #[error("Could not access saved profile or OS credential store")]
    Credentials,
    #[error("Invalid request")]
    InvalidRequest,
    #[error("Service returned HTTP {status} ({request_id})")]
    Http { status: u16, request_id: String },
    #[error("Request timed out ({0})")]
    Timeout(String),
    #[error("Service unavailable ({0})")]
    Transport(String),
    #[error("Unexpected service response ({0})")]
    InvalidResponse(String),
    #[error("Request worker stopped")]
    WorkerStopped,
}

#[derive(Debug)]
pub struct Reply<T> {
    pub request_id: String,
    pub data: T,
}
pub type Response<T> = Result<Reply<T>, Error>;

/// The active operation for one view. Replacing it drops both the worker and
/// its private reply channel, including any already-buffered stale result.
pub struct Pending<T> {
    rx: oneshot::Receiver<Response<T>>,
    worker: JoinHandle<()>,
}

impl<T: Send + 'static> Pending<T> {
    pub fn spawn(
        handle: &Handle,
        request: impl Future<Output = Response<T>> + Send + 'static,
        repaint: impl FnOnce() + Send + 'static,
    ) -> Self {
        let (tx, rx) = oneshot::channel();
        let worker = handle.spawn(async move {
            if tx.send(request.await).is_ok() {
                repaint();
            }
        });
        Self { rx, worker }
    }

    /// Nonblocking. Remove this pending operation after receiving Some.
    pub fn try_take(&mut self) -> Option<Response<T>> {
        match self.rx.try_recv() {
            Ok(result) => Some(result),
            Err(oneshot::error::TryRecvError::Empty) => None,
            Err(oneshot::error::TryRecvError::Closed) => Some(Err(Error::WorkerStopped)),
        }
    }

    pub fn cancel(self) {
        drop(self);
    }
}

impl<T> Drop for Pending<T> {
    fn drop(&mut self) {
        self.worker.abort();
    }
}

#[derive(Clone)]
pub struct Client {
    http: reqwest::Client,
    base: Url,
    authorization: Option<HeaderValue>,
}

impl Client {
    /// Plain HTTP is restricted to loopback. Never follow redirects with a key.
    pub fn new(base: &str, token: Option<&str>, timeout: Duration) -> Result<Self, Error> {
        let base = Url::parse(base).map_err(|_| Error::Configuration)?;
        let local = matches!(base.host_str(), Some("127.0.0.1" | "[::1]" | "localhost"));
        if !(base.scheme() == "https" || (local && base.scheme() == "http"))
            || !base.username().is_empty()
            || base.password().is_some()
            || base.query().is_some()
            || base.fragment().is_some()
            || base.path() != "/"
            || timeout.is_zero()
            || timeout > Duration::from_secs(300)
        {
            return Err(Error::Configuration);
        }
        let authorization = match token {
            None => None,
            Some(key) if key.trim().is_empty() => return Err(Error::Configuration),
            Some(key) => {
                let mut value = HeaderValue::from_str(&format!("Bearer {key}"))
                    .map_err(|_| Error::Configuration)?;
                value.set_sensitive(true);
                Some(value)
            }
        };
        let http = reqwest::Client::builder()
            .timeout(timeout)
            .connect_timeout(timeout.min(Duration::from_secs(10)))
            .redirect(reqwest::redirect::Policy::none())
            .retry(reqwest::retry::never())
            .no_proxy()
            .build()
            .map_err(|_| Error::Configuration)?;
        Ok(Self {
            http,
            base,
            authorization,
        })
    }

    fn url(&self, path: &[&str]) -> Result<Url, Error> {
        if path.iter().any(|s| matches!(*s, "" | "." | "..")) {
            return Err(Error::InvalidRequest);
        }
        let mut url = self.base.clone();
        url.path_segments_mut()
            .map_err(|_| Error::Configuration)?
            .extend(["api", "v1"])
            .extend(path);
        Ok(url)
    }

    fn get(&self, path: &[&str]) -> Result<RequestBuilder, Error> {
        Ok(self.http.get(self.url(path)?))
    }

    async fn send<T: DeserializeOwned>(&self, request: RequestBuilder) -> Response<T> {
        static NEXT: AtomicU64 = AtomicU64::new(1);
        let id = format!(
            "sk-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        );
        let mut request = request.header("X-Request-Id", &id);
        if let Some(value) = &self.authorization {
            request = request.header(AUTHORIZATION, value);
        }
        // Keep remote error bodies, URLs and bearer credentials out of diagnostics.
        let transport = |err: reqwest::Error| {
            if err.is_timeout() {
                Error::Timeout(id.clone())
            } else {
                Error::Transport(id.clone())
            }
        };
        let response = request.send().await.map_err(transport)?;
        if !response.status().is_success() {
            return Err(Error::Http {
                status: response.status().as_u16(),
                request_id: id,
            });
        }
        if response
            .headers()
            .get("X-Request-Id")
            .is_none_or(|v| v != id.as_str())
        {
            return Err(Error::InvalidResponse(id));
        }
        let bytes = response.bytes().await.map_err(transport)?;
        let data =
            serde_json::from_slice(&bytes).map_err(|_| Error::InvalidResponse(id.clone()))?;
        Ok(Reply {
            request_id: id,
            data,
        })
    }

    pub async fn live(&self) -> Response<Live> {
        self.send(
            self.http.get(
                self.base
                    .join("health/live")
                    .map_err(|_| Error::Configuration)?,
            ),
        )
        .await
    }

    pub async fn ready(&self) -> Response<Ready> {
        self.send(
            self.http.get(
                self.base
                    .join("health/ready")
                    .map_err(|_| Error::Configuration)?,
            ),
        )
        .await
    }

    pub async fn search(&self, query: &str, page: Pagination) -> Response<Page<User>> {
        self.send(
            self.get(&["users", "search"])?
                .query(&[("q", query)])
                .query(&page),
        )
        .await
    }

    pub async fn name_prefix(&self, prefix: &str, page: Pagination) -> Response<Page<User>> {
        self.send(
            self.get(&["users"])?
                .query(&[("namePrefix", prefix)])
                .query(&page),
        )
        .await
    }

    pub async fn user(&self, id: &str) -> Response<User> {
        self.send(self.get(&["users", id])?).await
    }

    pub async fn by_username(&self, name: &str) -> Response<User> {
        self.send(self.get(&["users", "by-username", name])?).await
    }

    pub async fn relationships(
        &self,
        id: &str,
        direction: Direction,
        at: Option<u64>,
        page: Pagination,
    ) -> Response<Page<User>> {
        let segment = match direction {
            Direction::Incoming => "followers",
            Direction::Outgoing => "following",
        };
        let mut request = self.get(&["users", id, segment])?.query(&page);
        if let Some(timestamp) = at {
            request = request.query(&[("at", timestamp)]);
        }
        self.send(request).await
    }

    pub async fn changes(&self, id: &str) -> Response<FollowerChanges> {
        self.send(self.get(&["users", id, "changes"])?).await
    }

    pub async fn history(
        &self,
        follower: &str,
        followed: &str,
        page: Pagination,
    ) -> Response<Page<FollowPeriod>> {
        self.send(
            self.get(&["relationships", "history"])?
                .query(&[("followerId", follower), ("followedId", followed)])
                .query(&page),
        )
        .await
    }

    pub async fn graph_all(&self) -> Response<GraphSnapshot> {
        self.send(self.get(&["graph", "all"])?).await
    }

    pub async fn graph_view(&self, query: &GraphQuery) -> Response<GraphPage> {
        self.send(self.http.post(self.url(&["graph", "view"])?).json(query))
            .await
    }

    pub async fn graph_combine(&self, query: &GraphQuery) -> Response<Page<User>> {
        self.send(self.http.post(self.url(&["graph", "combine"])?).json(query))
            .await
    }

    pub async fn import_state(&self) -> Response<ImportState> {
        self.send(self.get(&["import-state"])?).await
    }

    pub async fn import_snapshot(&self, snapshot: &Snapshot) -> Response<ImportResult> {
        self.send(self.http.post(self.url(&["snapshots"])?).json(snapshot))
            .await
    }
}
