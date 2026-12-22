//! The endpoint and its credential are a single OS-protected record.
use search_kit::api::{Error, Reply, Response};
use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize)]
pub enum Destination {
    File(String),
    Convex { origin: String, token: String },
    Postgres(String),
    Service { origin: String, key: String },
}

pub enum Action {
    Load,
    Save(Destination),
    Forget,
}

pub enum Outcome {
    Loaded(Option<Destination>),
    Saved,
    Forgotten,
}

#[cfg(all(not(test), any(windows, target_os = "linux")))]
fn access(action: Action) -> Result<Outcome, Error> {
    let entry = keyring::Entry::new("Gramsleuth.SearchKit.Startup", "default")
        .map_err(|_| Error::Credentials)?;
    match action {
        Action::Load => match entry.get_password() {
            Ok(value) => serde_json::from_str(&value)
                .map(|dest| Outcome::Loaded(Some(dest)))
                .map_err(|_| Error::Credentials),
            Err(keyring::Error::NoEntry) => Ok(Outcome::Loaded(None)),
            Err(_) => Err(Error::Credentials),
        },
        Action::Save(dest) => {
            let value = serde_json::to_string(&dest).map_err(|_| Error::Credentials)?;
            entry.set_password(&value).map_err(|_| Error::Credentials)?;
            Ok(Outcome::Saved)
        }
        Action::Forget => match entry.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(Outcome::Forgotten),
            Err(_) => Err(Error::Credentials),
        },
    }
}

#[cfg(all(not(test), not(any(windows, target_os = "linux"))))]
fn access(_: Action) -> Result<Outcome, Error> {
    Err(Error::Credentials)
}

pub async fn run(action: Action) -> Response<Outcome> {
    let data = tokio::task::spawn_blocking(move || access(action))
        .await
        .map_err(|_| Error::WorkerStopped)??;
    Ok(Reply {
        request_id: String::new(),
        data,
    })
}

#[cfg(test)]
fn access(action: Action) -> Result<Outcome, Error> {
    // Desktop tests must never read or replace the operator's real connection.
    static TEST_STORE: std::sync::Mutex<Option<String>> = std::sync::Mutex::new(None);
    let mut store = TEST_STORE.lock().unwrap();
    match action {
        Action::Load => Ok(Outcome::Loaded(
            store
                .as_deref()
                .map(serde_json::from_str)
                .transpose()
                .map_err(|_| Error::Credentials)?,
        )),
        Action::Save(dest) => {
            *store = Some(serde_json::to_string(&dest).map_err(|_| Error::Credentials)?);
            Ok(Outcome::Saved)
        }
        Action::Forget => {
            *store = None;
            Ok(Outcome::Forgotten)
        }
    }
}
