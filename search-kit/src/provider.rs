//! Storage-independent scraper protocol. See docs/api/scraper-provider.md.
use crate::{api::Snapshot, ingestion::MAX_BYTES};
use serde::{Deserialize, Serialize};
use std::{future::Future, pin::Pin};

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, thiserror::Error)]
#[serde(rename_all = "snake_case")]
pub enum Error {
    #[error("Unsupported scraper capability or version")]
    Unsupported,
    #[error("Invalid job or subject ID")]
    InvalidRequest,
    #[error("Job ID already used for another subject")]
    Conflict,
    #[error("Provider authentication failed")]
    Unauthorized,
    #[error("Provider rate limit reached")]
    RateLimited,
    #[error("Provider unavailable")]
    Unavailable,
    #[error("Provider request timed out")]
    Timeout,
    #[error("Unknown job")]
    NotFound,
    #[error("Collection failed")]
    CollectionFailed,
    #[error("Invalid or incomplete provider result")]
    InvalidResult,
}

#[derive(Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Capabilities {
    pub protocol_version: u32,
    pub complete_snapshot_v1: bool,
    pub cancellation: bool,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Job {
    pub job_id: String,
    pub subject_id: String,
}

fn digits(value: &str) -> bool {
    !value.is_empty() && value.bytes().all(|c| c.is_ascii_digit())
}

impl Job {
    pub fn validate(&self) -> Result<(), Error> {
        if !(1..=64).contains(&self.job_id.len())
            || !self
                .job_id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
            || !digits(&self.subject_id)
        {
            return Err(Error::InvalidRequest);
        }
        Ok(())
    }
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(tag = "state", rename_all = "snake_case", deny_unknown_fields)]
pub enum State {
    Queued {},
    Running {},
    Cancelled {},
    Failed { code: Error },
    Succeeded { snapshot: Box<Snapshot> },
}

#[derive(Serialize, Deserialize)]
pub struct Status {
    #[serde(rename = "jobId")]
    pub job_id: String,
    #[serde(flatten)]
    pub state: State,
}

impl Status {
    /// Bind all replies to the request before displaying them or handing off data.
    pub fn checked(self, job: &Job) -> Result<Self, Error> {
        job.validate()?;
        if self.job_id != job.job_id {
            return Err(Error::InvalidResult);
        }
        if let State::Succeeded { snapshot: s } = &self.state {
            if s.schema_version != 1
                || s.snapshot_at > 9_007_199_254_740_991
                || s.import_id.trim().is_empty()
                || s.subject.id != job.subject_id
                || !s.following.complete
                || !s.followers.complete
                || s.following
                    .users
                    .iter()
                    .chain(&s.followers.users)
                    .any(|u| !digits(&u.id))
                || serde_json::to_vec(s)
                    .map_err(|_| Error::InvalidResult)?
                    .len()
                    > MAX_BYTES
            {
                return Err(Error::InvalidResult);
            }
        }
        Ok(self)
    }
}

pub type Reply<'a, T> = Pin<Box<dyn Future<Output = Result<T, Error>> + Send + 'a>>;

/// Implementations own only provider-specific configuration. Public callers use
/// Session so that capability checks and reply validation apply to every adapter.
pub trait Provider: Send + Sync {
    fn capabilities(&self) -> Reply<'_, Capabilities>;
    fn submit(&self, job: Job) -> Reply<'_, Status>;
    fn status(&self, job: Job) -> Reply<'_, Status>;
    fn cancel(&self, job: Job) -> Reply<'_, Status>;
}

pub struct Session(std::sync::Arc<dyn Provider>);

impl Session {
    pub async fn connect(provider: std::sync::Arc<dyn Provider>) -> Result<Self, Error> {
        let caps = provider.capabilities().await?;
        if caps.protocol_version != 1 || !caps.complete_snapshot_v1 || !caps.cancellation {
            return Err(Error::Unsupported);
        }
        Ok(Self(provider))
    }
    pub async fn submit(&self, job: &Job) -> Result<Status, Error> {
        job.validate()?;
        self.0.submit(job.clone()).await?.checked(job)
    }
    pub async fn status(&self, job: &Job) -> Result<Status, Error> {
        job.validate()?;
        self.0.status(job.clone()).await?.checked(job)
    }
    pub async fn cancel(&self, job: &Job) -> Result<Status, Error> {
        job.validate()?;
        self.0.cancel(job.clone()).await?.checked(job)
    }
}
