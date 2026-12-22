//! One authenticated SQLite backend per local desktop session.
use crate::api::{Client, Error, Provider, Reply, Response};
use std::{path::PathBuf, process::Stdio, time::Duration};
use tokio::{
    io::{AsyncBufReadExt, BufReader},
    process::{Child, Command},
    time::timeout,
};

pub struct Launch {
    pub node: PathBuf,
    pub script: PathBuf,
    pub database: PathBuf,
    pub port: Option<u16>,
}

pub enum Connection {
    File,
    Temporary,
    Postgres(String),
    Convex(String, String),
}

impl Launch {
    /// A distributed app must never run a PATH or build-machine fallback.
    pub fn desktop(database: PathBuf) -> Result<Self, Error> {
        #[cfg(feature = "bundled")]
        {
            let root = std::env::current_exe()
                .map_err(|_| Error::Configuration)?
                .parent()
                .ok_or(Error::Configuration)?
                .join("resources");
            Ok(Self {
                node: root.join(if cfg!(windows) { "node.exe" } else { "node" }),
                script: root.join("backend/dist/http/desktop.js"),
                database,
                port: None,
            })
        }
        #[cfg(not(feature = "bundled"))]
        Ok(Self::development(database))
    }

    pub fn development(database: PathBuf) -> Self {
        Self {
            node: "node".into(),
            script: PathBuf::from(env!("CARGO_MANIFEST_DIR"))
                .join("../backend/dist/http/desktop.js"),
            database,
            port: None,
        }
    }

    pub async fn start(self) -> Response<Local> {
        self.connect(Connection::File).await
    }

    pub async fn connect(self, connection: Connection) -> Response<Local> {
        let database = match connection {
            Connection::File if self.database.is_absolute() => self.database,
            Connection::File => return Err(Error::Configuration),
            _ => PathBuf::from(":memory:"),
        };
        let mut provider = Provider::Sqlite;
        let mut startup_seconds = 15;
        let mut cmd = Command::new(&self.node);
        cmd.env_clear();
        let label = match connection {
            Connection::File => format!("SQLite   {}", database.display()),
            Connection::Temporary => "Temporary SQLite".into(),
            Connection::Postgres(uri) => {
                provider = Provider::Postgresql;
                cmd.env("DATABASE_URL", uri);
                "PostgreSQL / Supabase".into()
            }
            Connection::Convex(site, token) => {
                startup_seconds = 180;
                cmd.env("CONVEX_SITE", &site).env("CONVEX_TOKEN", token);
                format!("Convex   {site}")
            }
        };
        if self.port == Some(0) {
            return Err(Error::Configuration);
        }
        let mut bytes = [0u8; 32];
        getrandom::fill(&mut bytes).map_err(|_| Error::Configuration)?;
        let token = bytes.iter().fold(String::with_capacity(64), |mut out, b| {
            use std::fmt::Write;
            write!(out, "{b:02x}").unwrap();
            out
        });

        cmd.arg(self.script)
            .env("GRAMSLEUTH_DATABASE_PATH", database)
            .env("GRAMSLEUTH_API_KEY", &token)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true);
        for name in ["PATH", "SystemRoot", "TEMP", "TMP", "TMPDIR", "HOME"] {
            if let Some(value) = std::env::var_os(name) {
                cmd.env(name, value);
            }
        }
        #[cfg(windows)]
        cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
        if let Some(port) = self.port {
            cmd.env("GRAMSLEUTH_HTTP_PORT", port.to_string());
        }
        let mut child = cmd.spawn().map_err(|_| Error::Configuration)?;
        let startup = async {
            let output = child.stdout.take().ok_or(Error::WorkerStopped)?;
            let line = BufReader::new(output)
                .lines()
                .next_line()
                .await
                .map_err(|_| Error::WorkerStopped)?
                .ok_or(Error::WorkerStopped)?;
            let port = line.parse::<u16>().map_err(|_| Error::Configuration)?;
            if port == 0 || self.port.is_some_and(|p| port != p) {
                return Err(Error::Configuration);
            }
            let origin = format!("http://127.0.0.1:{port}");
            let client = Client::new(
                &origin,
                Some(&token),
                Duration::from_secs(startup_seconds.max(30)),
            )?;
            if client.ready().await?.data.provider != provider {
                return Err(Error::Configuration);
            }
            let request_id = client.import_state().await?.request_id;
            Ok((client, request_id))
        };
        let result = timeout(Duration::from_secs(startup_seconds), startup)
            .await
            .unwrap_or_else(|_| Err(Error::Timeout("local startup".into())));
        match result {
            Ok((client, request_id)) => Ok(Reply {
                request_id,
                data: Local {
                    child,
                    client,
                    label,
                },
            }),
            Err(error) => {
                let _ = child.kill().await;
                Err(error)
            }
        }
    }
}

pub struct Local {
    pub label: String,
    child: Child,
    pub client: Client,
}

impl Local {
    pub fn running(&mut self) -> bool {
        matches!(self.child.try_wait(), Ok(None))
    }

    pub async fn stop(mut self) -> std::io::Result<()> {
        drop(self.child.stdin.take());
        match timeout(Duration::from_secs(5), self.child.wait()).await {
            Ok(result) => result.map(|_| ()),
            Err(_) => self.child.kill().await,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::api::Snapshot;
    use std::net::TcpListener;

    #[tokio::test]
    #[ignore = "requires Node and built backend"]
    async fn local_lifecycle() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("private dir").join("test.sqlite");
        let launch = || Launch::development(path.clone());
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let mut occupied = launch();
        occupied.port = Some(port);
        assert!(occupied.start().await.is_err());
        std::net::TcpStream::connect(listener.local_addr().unwrap()).unwrap();
        let mut failed = launch();
        failed.database = temp.path().into();
        assert!(failed.start().await.is_err());
        drop(listener);

        let mut fixed = launch();
        fixed.port = Some(port);
        let local = fixed.start().await.unwrap().data;
        let unauthorized = Client::new(
            &format!("http://127.0.0.1:{port}"),
            None,
            Duration::from_secs(2),
        )
        .unwrap();
        assert!(matches!(
            unauthorized.import_state().await,
            Err(Error::Http { status: 401, .. })
        ));
        let snapshot: Snapshot =
            serde_json::from_str(include_str!("../../backend/examples/snapshot.example.json"))
                .unwrap();
        local.client.import_snapshot(&snapshot).await.unwrap();
        let old = local.client.clone();
        local.stop().await.unwrap();
        assert!(path.is_file());

        let mut fixed = launch();
        fixed.port = Some(port);
        let mut reopened = fixed.start().await.unwrap().data;
        assert!(matches!(
            old.import_state().await,
            Err(Error::Http { status: 401, .. })
        ));
        assert_eq!(
            reopened
                .client
                .import_state()
                .await
                .unwrap()
                .data
                .last_snapshot_at,
            Some(snapshot.snapshot_at)
        );
        reopened.child.kill().await.unwrap();
        assert!(!reopened.running());
        let recovered = launch().start().await.unwrap().data;
        assert_eq!(
            recovered
                .client
                .user(&snapshot.subject.id)
                .await
                .unwrap()
                .data
                .id,
            snapshot.subject.id
        );
        recovered.stop().await.unwrap();
    }

    #[tokio::test]
    #[ignore = "requires Node and built backend"]
    async fn temporary_isolation() {
        let start = || Launch::development(":memory:".into()).connect(Connection::Temporary);
        let first = start().await.unwrap().data;
        let snapshot: Snapshot =
            serde_json::from_str(include_str!("../../backend/examples/snapshot.example.json"))
                .unwrap();
        first.client.import_snapshot(&snapshot).await.unwrap();
        assert_eq!(
            first
                .client
                .user(&snapshot.subject.id)
                .await
                .unwrap()
                .data
                .id,
            snapshot.subject.id
        );
        first.stop().await.unwrap();
        let next = start().await.unwrap().data;
        assert_eq!(
            next.client
                .import_state()
                .await
                .unwrap()
                .data
                .last_snapshot_at,
            None
        );
        next.stop().await.unwrap();
    }
}
