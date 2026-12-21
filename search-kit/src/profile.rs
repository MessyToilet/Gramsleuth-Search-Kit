//! External profiles point at authenticated PostgreSQL-backed services only.
use crate::api::{Client, Error, Provider, Reply, Response};
use std::{
    path::{Path, PathBuf},
    time::Duration,
};

pub fn origin(input: &str) -> Result<String, Error> {
    let url = reqwest::Url::parse(input).map_err(|_| Error::Configuration)?;
    if url.scheme() != "https"
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
        || url.path() != "/"
    {
        return Err(Error::Configuration);
    }
    Ok(url.origin().ascii_serialization())
}

fn file() -> Result<PathBuf, Error> {
    Ok(dirs::config_local_dir()
        .ok_or(Error::Credentials)?
        .join("Gramsleuth")
        .join("profiles.json"))
}

fn load(path: &Path) -> Result<Vec<String>, Error> {
    let bytes = match std::fs::read(path) {
        Ok(bytes) => bytes,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(_) => return Err(Error::Credentials),
    };
    let items: Vec<String> = serde_json::from_slice(&bytes).map_err(|_| Error::Credentials)?;
    items.iter().map(|item| origin(item)).collect()
}

pub fn saved() -> Result<Vec<String>, Error> {
    load(&file()?)
}

fn remember(path: &Path, endpoint: &str) -> Result<(), Error> {
    let mut items = load(path)?;
    let endpoint = origin(endpoint)?;
    if !items.contains(&endpoint) {
        items.push(endpoint);
        let parent = path.parent().ok_or(Error::Credentials)?;
        std::fs::create_dir_all(parent).map_err(|_| Error::Credentials)?;
        let mut temp = tempfile::NamedTempFile::new_in(parent).map_err(|_| Error::Credentials)?;
        serde_json::to_writer(&mut temp, &items).map_err(|_| Error::Credentials)?;
        temp.persist(path).map_err(|_| Error::Credentials)?;
    }
    Ok(())
}

// The canonical origin is the credential reference. A changed host or port can
// never resolve the previous origin's key, even if the JSON file was edited.
#[cfg(any(windows, target_os = "linux"))]
fn credential(endpoint: &str, value: Option<String>) -> Result<String, Error> {
    let entry =
        keyring::Entry::new("Gramsleuth.SearchKit", endpoint).map_err(|_| Error::Credentials)?;
    if let Some(key) = value {
        entry.set_password(&key).map_err(|_| Error::Credentials)?;
        Ok(key)
    } else {
        entry.get_password().map_err(|_| Error::Credentials)
    }
}

#[cfg(not(any(windows, target_os = "linux")))]
fn credential(_: &str, _: Option<String>) -> Result<String, Error> {
    Err(Error::Credentials)
}

pub async fn verify(client: Client) -> Response<Client> {
    if client.ready().await?.data.provider != Provider::Postgresql {
        return Err(Error::Configuration);
    }
    let request_id = client.import_state().await?.request_id;
    Ok(Reply {
        request_id,
        data: client,
    })
}

pub async fn connect(input: String, key: String, save: bool) -> Response<Client> {
    let endpoint = origin(&input)?;
    let key = if key.is_empty() {
        let name = endpoint.clone();
        tokio::task::spawn_blocking(move || credential(&name, None))
            .await
            .map_err(|_| Error::WorkerStopped)??
    } else {
        key
    };
    let timeout = Duration::from_secs(15);
    // Do not disclose a key to a service that permits anonymous data access.
    match Client::new(&endpoint, None, timeout)?.import_state().await {
        Err(Error::Http { status: 401, .. }) => (),
        Err(error) => return Err(error),
        Ok(_) => return Err(Error::Configuration),
    }
    let reply = verify(Client::new(&endpoint, Some(&key), timeout)?).await?;
    if save {
        tokio::task::spawn_blocking(move || {
            let path = file()?;
            credential(&endpoint, Some(key))?;
            remember(&path, &endpoint)?;
            Ok::<_, Error>(())
        })
        .await
        .map_err(|_| Error::WorkerStopped)??;
    }
    Ok(reply)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        io::{Read, Write},
        net::TcpListener,
        thread,
    };

    #[test]
    fn restart_restores_only_distinct_https_origins() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("profiles.json");
        for url in [
            "http://localhost",
            "https://name:secret@example.org",
            "https://example.org/?secret",
            "postgres://example.org",
        ] {
            assert!(remember(&path, url).is_err());
        }
        remember(&path, "https://EXAMPLE.org:443/").unwrap();
        remember(&path, "https://example.org").unwrap();
        remember(&path, "https://example.org:8443").unwrap();
        assert_eq!(
            load(&path).unwrap(),
            ["https://example.org", "https://example.org:8443"]
        );
        std::fs::write(&path, "broken").unwrap();
        assert_eq!(load(&path), Err(Error::Credentials));
    }

    #[tokio::test]
    async fn bad_tls_never_sends_key_or_retries_plaintext() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let endpoint = format!("https://{}", listener.local_addr().unwrap());
        let server = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut input = [0; 4096];
            let len = stream.read(&mut input).unwrap();
            assert_eq!(input[0], 0x16);
            assert!(!String::from_utf8_lossy(&input[..len]).contains("secret"));
            let _ = stream.write_all(b"HTTP/1.1 200 OK\r\n\r\n");
        });
        let err = connect(endpoint, "secret".into(), false)
            .await
            .err()
            .unwrap();
        assert!(matches!(err, Error::Transport(_)));
        assert!(!err.to_string().contains("secret"));
        server.join().unwrap();
    }

    #[tokio::test]
    async fn invalid_credentials_or_wrong_provider_never_publish_a_session() {
        for (status, body) in [
            (401, "secret"),
            (200, r#"{"status":"ready","provider":"sqlite"}"#),
        ] {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let endpoint = format!("http://{}", listener.local_addr().unwrap());
            let server = thread::spawn(move || {
                use std::io::{BufRead, BufReader};
                let (mut stream, _) = listener.accept().unwrap();
                let id = BufReader::new(&mut stream)
                    .lines()
                    .map(Result::unwrap)
                    .find_map(|line| line.strip_prefix("x-request-id: ").map(str::to_owned))
                    .unwrap();
                write!(stream,"HTTP/1.1 {status} Mock\r\nX-Request-Id: {id}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",body.len()).unwrap();
            });
            let err =
                verify(Client::new(&endpoint, Some("secret"), Duration::from_secs(2)).unwrap())
                    .await
                    .err()
                    .unwrap();
            server.join().unwrap();
            assert!(matches!(
                (status, &err),
                (401, Error::Http { status: 401, .. }) | (200, Error::Configuration)
            ));
            assert!(!err.to_string().contains("secret"));
        }
    }

    #[tokio::test]
    #[ignore = "requires a disposable authenticated loopback PostgreSQL backend"]
    async fn live_postgres_profile() {
        let port = std::env::var("GRAMSLEUTH_HTTP_PORT")
            .unwrap()
            .parse::<u16>()
            .unwrap();
        let key = std::env::var("GRAMSLEUTH_API_KEY").unwrap();
        let client = |key| {
            Client::new(
                &format!("http://127.0.0.1:{port}"),
                key,
                Duration::from_secs(5),
            )
            .unwrap()
        };
        for token in [None, Some("invalid")] {
            assert!(matches!(
                verify(client(token)).await,
                Err(Error::Http { status: 401, .. })
            ));
        }
        assert!(verify(client(Some(&key))).await.is_ok());
    }
    #[cfg(any(windows, target_os = "linux"))]
    #[test]
    #[ignore = "requires an unlocked OS credential store"]
    fn os_key_roundtrip() {
        let endpoint = format!("https://sk-test-{}.invalid", getrandom::u64().unwrap());
        let key = "synthetic-test";
        credential(&endpoint, Some(key.into())).unwrap();
        let read = credential(&endpoint, None);
        keyring::Entry::new("Gramsleuth.SearchKit", &endpoint)
            .unwrap()
            .delete_credential()
            .unwrap();
        assert!(read.is_ok_and(|v| v == key));
        assert_eq!(credential(&endpoint, None), Err(Error::Credentials));
    }
}
