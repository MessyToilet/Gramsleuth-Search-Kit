//! HTTP scraper adapter. Never share the data-service client or credentials.
use crate::{ingestion::MAX_BYTES, provider::*};
use reqwest::{header::RETRY_AFTER, Client, Response, Url};
use std::time::{Duration, SystemTime};
use tokio::time::{sleep, timeout};

const CONTROL: usize = 64 * 1024;
const REQUEST: Duration = Duration::from_secs(15);
const READ: Duration = Duration::from_secs(45);

pub struct HttpProvider {
    base: Url,
    token: String,
    client: Client,
}

fn transport(error: reqwest::Error) -> Error {
    if error.is_timeout() {
        Error::Timeout
    } else {
        Error::Unavailable
    }
}

fn retry_after(reply: &Response) -> Result<Duration, Error> {
    let Some(header) = reply.headers().get(RETRY_AFTER) else {
        return Ok(Duration::ZERO);
    };
    let value = header.to_str().map_err(|_| Error::InvalidResult)?;
    if let Ok(seconds) = value.parse::<u64>() {
        return Ok(Duration::from_secs(seconds));
    }
    Ok(httpdate::parse_http_date(value)
        .map_err(|_| Error::InvalidResult)?
        .duration_since(SystemTime::now())
        .unwrap_or_default())
}

async fn decode<T: serde::de::DeserializeOwned>(
    mut reply: Response,
    limit: usize,
) -> Result<T, Error> {
    if reply
        .content_length()
        .is_some_and(|size| size > limit as u64)
    {
        return Err(Error::InvalidResult);
    }
    let mut data = Vec::new();
    while let Some(chunk) = reply.chunk().await.map_err(transport)? {
        if chunk.len() > limit - data.len() {
            return Err(Error::InvalidResult);
        }
        data.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&data).map_err(|_| Error::InvalidResult)
}

fn check(reply: &Response, accepted: bool) -> Result<(), Error> {
    Err(match reply.status().as_u16() {
        200 => return Ok(()),
        202 if accepted => return Ok(()),
        400 => Error::InvalidRequest,
        401 | 403 => Error::Unauthorized,
        404 => Error::NotFound,
        409 => Error::Conflict,
        422 => Error::Unsupported,
        429 => Error::RateLimited,
        502 | 503 => Error::Unavailable,
        504 | 408 => Error::Timeout,
        _ => Error::InvalidResult,
    })
}

impl HttpProvider {
    /// Resolve a dedicated bearer token by canonical base URL after validation.
    pub fn new(
        endpoint: &str,
        resolve: impl FnOnce(&str) -> Result<String, Error>,
    ) -> Result<Self, Error> {
        let base = Url::parse(endpoint).map_err(|_| Error::InvalidRequest)?;
        if base.scheme() != "https" {
            return Err(Error::InvalidRequest);
        }
        Self::build(base, resolve, REQUEST)
    }

    fn build(
        mut base: Url,
        resolve: impl FnOnce(&str) -> Result<String, Error>,
        deadline: Duration,
    ) -> Result<Self, Error> {
        if !base.username().is_empty()
            || base.password().is_some()
            || base.query().is_some()
            || base.fragment().is_some()
        {
            return Err(Error::InvalidRequest);
        }
        if !base.path().ends_with('/') {
            base.path_segments_mut()
                .map_err(|_| Error::InvalidRequest)?
                .push("");
        }
        let token = resolve(base.as_str())?;
        if token.is_empty() || !token.bytes().all(|b| b.is_ascii_graphic()) {
            return Err(Error::Unauthorized);
        }
        let client = Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .retry(reqwest::retry::never())
            .no_proxy()
            .timeout(deadline)
            .build()
            .map_err(transport)?;
        Ok(Self {
            base,
            token,
            client,
        })
    }

    fn url(&self, path: &str) -> Result<Url, Error> {
        self.base.join(path).map_err(|_| Error::InvalidRequest)
    }

    async fn read<T: serde::de::DeserializeOwned>(
        &self,
        path: &str,
        limit: usize,
    ) -> Result<T, Error> {
        timeout(READ, async {
            let url = self.url(path)?;
            for attempt in 0..=3 {
                let mut delay = Duration::from_millis(250 << attempt);
                let error = match self
                    .client
                    .get(url.clone())
                    .bearer_auth(&self.token)
                    .send()
                    .await
                {
                    Ok(reply) => match check(&reply, false) {
                        Ok(()) => return decode(reply, limit).await,
                        Err(err) => {
                            if matches!(
                                err,
                                Error::RateLimited | Error::Unavailable | Error::Timeout
                            ) {
                                delay = delay.max(retry_after(&reply)?);
                            }
                            err
                        }
                    },
                    Err(err) => transport(err),
                };
                if attempt == 3
                    || delay >= READ
                    || !matches!(
                        error,
                        Error::RateLimited | Error::Unavailable | Error::Timeout
                    )
                {
                    return Err(error);
                }
                sleep(delay).await;
            }
            unreachable!()
        })
        .await
        .map_err(|_| Error::Timeout)?
    }

    async fn lookup(&self, job: &Job) -> Result<Status, Error> {
        job.validate()?;
        self.read::<Status>(&format!("v1/jobs/{}", job.job_id), MAX_BYTES + CONTROL)
            .await?
            .checked(job)
    }

    async fn change(&self, job: &Job, cancel: bool) -> Result<Status, Error> {
        job.validate()?;
        let request = if cancel {
            self.client
                .delete(self.url(&format!("v1/jobs/{}", job.job_id))?)
        } else {
            self.client
                .post(self.url("v1/jobs")?)
                .header("Idempotency-Key", &job.job_id)
                .json(job)
        };
        let reply = request
            .bearer_auth(&self.token)
            .send()
            .await
            .map_err(transport)?;
        check(&reply, true)?;
        decode::<Status>(reply, MAX_BYTES + CONTROL)
            .await?
            .checked(job)
    }
}

impl Provider for HttpProvider {
    fn capabilities(&self) -> Reply<'_, Capabilities> {
        Box::pin(self.read("v1/capabilities", CONTROL))
    }
    fn submit(&self, job: Job) -> Reply<'_, Status> {
        Box::pin(async move {
            match self.change(&job, false).await {
                Err(Error::Timeout | Error::Unavailable) => self.lookup(&job).await,
                result => result,
            }
        })
    }
    fn status(&self, job: Job) -> Reply<'_, Status> {
        Box::pin(async move { self.lookup(&job).await })
    }
    fn cancel(&self, job: Job) -> Reply<'_, Status> {
        Box::pin(async move { self.change(&job, true).await })
    }
}

/// Poll after a pending reply. Dropping this future stops reads, not the job.
pub async fn poll_terminal(
    session: &Session,
    job: &Job,
    mut progress: impl FnMut(&State),
) -> Result<Status, Error> {
    timeout(Duration::from_secs(3600), async {
        loop {
            sleep(Duration::from_secs(2)).await;
            let reply = session.status(job).await?;
            match reply.state {
                State::Queued {} | State::Running {} => progress(&reply.state),
                _ => return Ok(reply),
            }
        }
    })
    .await
    .map_err(|_| Error::Timeout)?
}

#[cfg(test)]
mod tests;
