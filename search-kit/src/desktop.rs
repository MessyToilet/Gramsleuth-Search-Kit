use crate::startup::{self, Action, Destination, Outcome};
use crate::{shell::Diagnostics, Service};
use eframe::egui;
use search_kit::{
    api::{Client, Pending, Reply, Response},
    ingestion::Queue,
    local::{Connection, Launch, Local},
    profile,
};
use tokio::runtime::Runtime;

enum Session {
    Local(Box<Local>),
    External { client: Client, endpoint: String },
}

impl Session {
    fn label(&self) -> String {
        match self {
            Self::Local(local) if local.label.starts_with("SQLite   ") => "SQLite".into(),
            Self::Local(local) => local.label.clone(),
            Self::External { endpoint, .. } => format!("PostgreSQL · {endpoint}"),
        }
    }

    fn client(&self) -> &Client {
        match self {
            Self::Local(local) => &local.client,
            Self::External { client, .. } => client,
        }
    }
}

#[derive(Clone, Copy, Default, PartialEq)]
enum Mode {
    #[default]
    File,
    Temporary,
    Postgres,
    Convex,
    Service,
}

#[derive(Default)]
struct Form {
    mode: Mode,
    path: String,
    endpoint: String,
    key: String,
    remember: bool,
    session_only: bool,
    saved: Vec<String>,
}

impl Form {
    fn connection_label(&self) -> String {
        let target = match self.mode {
            Mode::File => std::path::Path::new(&self.path)
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or("SQLite")
                .to_owned(),
            Mode::Temporary => "temporary SQLite database".into(),
            Mode::Service | Mode::Convex => profile::origin(&self.endpoint).unwrap_or_else(|_| {
                if self.mode == Mode::Convex {
                    "Convex".into()
                } else {
                    "data service".into()
                }
            }),
            Mode::Postgres => reqwest::Url::parse(self.key.trim())
                .ok()
                .filter(|url| matches!(url.scheme(), "postgres" | "postgresql"))
                .and_then(|url| {
                    let host = url.host_str()?;
                    let port = url.port().map(|p| format!(":{p}")).unwrap_or_default();
                    let db = url.path().trim_matches('/');
                    if db.contains('/') || db.contains('@') {
                        return None;
                    }
                    Some(
                        format!("{host}{port}/{}", db)
                            .trim_end_matches('/')
                            .to_owned(),
                    )
                })
                .unwrap_or_else(|| "PostgreSQL".into()),
        };
        format!("Connecting to {target}")
    }

    fn destination(&self) -> Option<Destination> {
        if self.session_only {
            return None;
        }
        Some(match self.mode {
            Mode::Temporary => return None,
            Mode::File => Destination::File(self.path.clone()),
            Mode::Postgres => Destination::Postgres(self.key.clone()),
            Mode::Convex => Destination::Convex {
                origin: profile::origin(&self.endpoint).ok()?,
                token: self.key.clone(),
            },
            Mode::Service => Destination::Service {
                origin: profile::origin(&self.endpoint).ok()?,
                key: self.key.clone(),
            },
        })
    }

    fn restore(&mut self, dest: Destination) -> Result<(), search_kit::api::Error> {
        use search_kit::api::Error;
        self.select(String::new());
        self.mode = match dest {
            Destination::File(path) => {
                self.path = path;
                Mode::File
            }
            Destination::Postgres(uri) => {
                self.key = uri;
                Mode::Postgres
            }
            Destination::Convex { origin, token } => {
                let site = profile::origin(&origin)?;
                if !site.ends_with(".convex.site") || token.is_empty() || token.contains('|') {
                    return Err(Error::Configuration);
                }
                self.endpoint = site;
                self.key = token;
                Mode::Convex
            }
            Destination::Service { origin, key } => {
                self.endpoint = profile::origin(&origin)?;
                self.key = key;
                Mode::Service
            }
        };
        Ok(())
    }

    fn select(&mut self, endpoint: String) {
        self.key.clear();
        self.remember = false;
        self.endpoint = endpoint;
    }

    fn show(&mut self, ui: &mut egui::Ui) -> bool {
        let old = self.mode;
        ui.horizontal_wrapped(|ui| {
            for (mode, label) in [
                (Mode::File, "SQLite"),
                (Mode::Temporary, "Quick scan"),
                (Mode::Postgres, "Supabase / PostgreSQL"),
                (Mode::Convex, "Convex"),
                (Mode::Service, "Data service"),
            ] {
                ui.selectable_value(&mut self.mode, mode, label);
            }
        });
        if old != self.mode {
            self.select(String::new());
        }
        if self.mode == Mode::Temporary {
            ui.label("Import files in Datasets. Disconnecting discards this in-memory database.");
            return ui.button("Start quick scan").clicked();
        }
        let mut auto = !self.session_only;
        ui.checkbox(
            &mut auto,
            "Save in OS credential store and connect on startup",
        );
        self.session_only = !auto;
        if self.mode == Mode::Postgres {
            ui.label(
                "Database URI (direct or session pooler). Connecting runs Gramsleuth migrations.",
            );
            ui.add(
                egui::TextEdit::singleline(&mut self.key)
                    .password(true)
                    .hint_text("postgresql://user:password@host:5432/database?sslmode=verify-full")
                    .desired_width(480.),
            );
            return ui
                .add_enabled(!self.key.is_empty(), egui::Button::new("Connect database"))
                .clicked();
        }
        if self.mode == Mode::Convex {
            ui.label(
                "HTTP actions origin - complete snapshots load into memory. Reconnect to refresh.",
            );
            if ui
                .add(
                    egui::TextEdit::singleline(&mut self.endpoint)
                        .hint_text("https://deployment.convex.site")
                        .desired_width(480.),
                )
                .changed()
            {
                self.key.clear();
            }
            ui.label("GRAMSLEUTH_CONVEX_TOKEN (application token only)");
            ui.add(egui::TextEdit::singleline(&mut self.key).password(true));
            let valid = profile::origin(&self.endpoint)
                .is_ok_and(|url| url.ends_with(".convex.site"))
                && !self.key.is_empty()
                && !self.key.contains('|');
            return ui
                .add_enabled(valid, egui::Button::new("Connect Convex"))
                .clicked();
        }
        if self.mode == Mode::File {
            ui.horizontal(|ui| {
                if ui.button("Open file").clicked() {
                    if let Some(path) = rfd::FileDialog::new().pick_file() {
                        self.path = path.display().to_string();
                    }
                }
                if ui.button("New database").clicked() {
                    if let Some(path) = rfd::FileDialog::new()
                        .set_file_name("search.sqlite")
                        .save_file()
                    {
                        self.path = path.display().to_string();
                    }
                }
            });
            self.key.clear();
            ui.label("Local SQLite file (absolute path)");
            ui.add(egui::TextEdit::singleline(&mut self.path).desired_width(480.));
            return ui
                .add_enabled(!self.path.is_empty(), egui::Button::new("Connect SQLite"))
                .clicked();
        }
        for endpoint in self.saved.clone() {
            if ui
                .selectable_label(self.endpoint == endpoint, &endpoint)
                .clicked()
            {
                self.select(endpoint);
            }
        }
        ui.label("Data service HTTPS origin");
        if ui
            .add(
                egui::TextEdit::singleline(&mut self.endpoint)
                    .hint_text("https://api.example.org")
                    .desired_width(480.),
            )
            .changed()
        {
            self.key.clear();
            self.remember = false;
        }
        ui.label("API key · leave blank to use a saved key");
        ui.add(egui::TextEdit::singleline(&mut self.key).password(true));
        ui.checkbox(
            &mut self.remember,
            "Also keep a separate reusable data service profile",
        );
        let valid = profile::origin(&self.endpoint)
            .is_ok_and(|name| !self.key.is_empty() || self.saved.contains(&name));
        ui.add_enabled(valid, egui::Button::new("Connect PostgreSQL"))
            .clicked()
    }

    fn start(
        &mut self,
        restoring: bool,
    ) -> impl std::future::Future<Output = Response<Session>> + 'static {
        let mode = self.mode;
        let path = self.path.clone();
        let endpoint = self.endpoint.clone();
        let key = std::mem::take(&mut self.key);
        let save = self.remember;
        async move {
            if restoring && mode == Mode::File {
                let file = path.clone();
                if !tokio::task::spawn_blocking(move || std::path::Path::new(&file).is_file())
                    .await
                    .map_err(|_| search_kit::api::Error::WorkerStopped)?
                {
                    return Err(search_kit::api::Error::Configuration);
                }
            }
            if mode == Mode::Service {
                let endpoint = profile::origin(&endpoint)?;
                let reply = profile::connect(endpoint.clone(), key, save).await?;
                Ok(Reply {
                    request_id: reply.request_id,
                    data: Session::External {
                        client: reply.data,
                        endpoint,
                    },
                })
            } else {
                let connection = match mode {
                    Mode::File => Connection::File,
                    Mode::Temporary => Connection::Temporary,
                    Mode::Convex => Connection::Convex(profile::origin(&endpoint)?, key),
                    Mode::Postgres => Connection::Postgres(key),
                    Mode::Service => unreachable!(),
                };
                let db = if mode == Mode::File {
                    path
                } else {
                    ":memory:".into()
                };
                let reply = Launch::desktop(db.into())?.connect(connection).await?;
                Ok(Reply {
                    request_id: reply.request_id,
                    data: Session::Local(Box::new(reply.data)),
                })
            }
        }
    }
}

pub struct Desktop {
    sidebar: crate::display::Sidebar,
    hide_arrows: bool,
    auto_group: bool,
    display: std::collections::HashMap<u64, crate::display::Display>,
    controls: crate::controls::Controls,
    scraper: crate::scraper::Scraper,
    uploads: crate::uploads::Uploads,
    imports: Option<Queue>,
    active: Option<Reply<Session>>,
    starting: Option<Pending<Session>>,
    startup: Option<Pending<Outcome>>,
    save_after_connect: Option<Destination>,
    first_poll: bool,
    has_saved: bool,
    stopping: Option<Pending<()>>,
    runtime: Runtime,
    form: Form,
    message: String,
}

impl Desktop {
    pub fn new() -> std::io::Result<Self> {
        let mut form = Form::default();
        let mut message = String::new();
        match profile::saved() {
            Ok(items) => form.saved = items,
            Err(e) => message = e.to_string(),
        }
        Ok(Self {
            display: Default::default(),
            sidebar: Default::default(),
            hide_arrows: false,
            auto_group: false,
            controls: Default::default(),
            scraper: Default::default(),
            uploads: Default::default(),
            imports: None,
            active: None,
            starting: None,
            startup: None,
            save_after_connect: None,
            first_poll: true,
            has_saved: false,
            stopping: None,
            runtime: Runtime::new()?,
            form,
            message,
        })
    }

    fn client(&self) -> Option<&Client> {
        self.active.as_ref().map(|r| r.data.client())
    }

    fn store(&mut self, ctx: egui::Context, action: Action) {
        self.startup = Some(Pending::spawn(
            self.runtime.handle(),
            startup::run(action),
            move || ctx.request_repaint(),
        ));
    }

    fn connect(&mut self, ctx: egui::Context, restoring: bool) {
        self.save_after_connect = if restoring {
            None
        } else {
            self.form.destination()
        };
        self.message = self.form.connection_label();
        self.starting = Some(Pending::spawn(
            self.runtime.handle(),
            self.form.start(restoring),
            move || ctx.request_repaint(),
        ));
    }

    fn disconnect(&mut self, ctx: egui::Context) {
        if self.imports.as_ref().is_some_and(Queue::busy) {
            return;
        }
        self.scraper.disconnect(self.runtime.handle());
        self.display = Default::default();
        self.uploads = Default::default();
        self.imports = None;
        self.message.clear();
        if let Some(Reply {
            data: Session::Local(local),
            ..
        }) = self.active.take()
        {
            self.message = "Stopping.".into();
            self.stopping = Some(Pending::spawn(
                self.runtime.handle(),
                async move {
                    local
                        .stop()
                        .await
                        .map_err(|_| search_kit::api::Error::WorkerStopped)?;
                    Ok(Reply {
                        request_id: String::new(),
                        data: (),
                    })
                },
                move || ctx.request_repaint(),
            ));
        }
    }
}

impl Service for Desktop {
    fn poll(&mut self, ctx: &egui::Context) {
        if self.first_poll {
            self.first_poll = false;
            self.store(ctx.clone(), Action::Load);
        }
        if let Some(result) = self.startup.as_mut().and_then(Pending::try_take) {
            self.startup = None;
            match result.map(|reply| reply.data) {
                Ok(Outcome::Loaded(Some(dest))) => {
                    self.has_saved = true;
                    match self.form.restore(dest) {
                        Ok(()) => self.connect(ctx.clone(), true),
                        Err(e) => self.message = e.to_string(),
                    }
                }
                Ok(Outcome::Loaded(None)) => (),
                Ok(Outcome::Saved) => self.has_saved = true,
                Ok(Outcome::Forgotten) => {
                    self.has_saved = false;
                    self.form.session_only = true;
                    self.message = "Startup connection removed.".into();
                }
                Err(e) => self.message = format!("Startup preferences unchanged. {e}"),
            }
        }
        if let Some(queue) = &mut self.imports {
            let running = queue.busy() && !queue.needs_retry();
            if queue.poll() {
                ctx.request_repaint_after(std::time::Duration::from_millis(50));
            } else if running
                && queue
                    .rows()
                    .iter()
                    .any(|row| matches!(row.status, search_kit::ingestion::Status::Done(_)))
            {
                for tab in self.display.values_mut() {
                    tab.refresh_relationships();
                }
                ctx.request_repaint();
            }
            self.uploads.poll(queue);
            if self.scraper.poll(queue, self.runtime.handle()) {
                ctx.request_repaint_after(std::time::Duration::from_millis(75));
            }
        }
        if let Some(result) = self.starting.as_mut().and_then(Pending::try_take) {
            self.starting = None;
            match result {
                Ok(reply) => {
                    if let Session::External { endpoint, .. } = &reply.data {
                        if self.form.remember && !self.form.saved.contains(endpoint) {
                            self.form.saved.push(endpoint.clone());
                        }
                    }
                    self.imports = Some(Queue::new(reply.data.client().clone()));
                    self.active = Some(reply);
                    if let Some(dest) = self.save_after_connect.take() {
                        self.store(ctx.clone(), Action::Save(dest));
                    }
                    self.message.clear();
                }
                Err(e) => {
                    self.save_after_connect = None;
                    self.message = format!("Connection failed. Check settings and retry. {e}")
                }
            }
        }
        if let Some(result) = self.stopping.as_mut().and_then(Pending::try_take) {
            self.stopping = None;
            self.message = result.err().map(|e| e.to_string()).unwrap_or_default();
        }
        if let Some(Reply {
            data: Session::Local(local),
            ..
        }) = &mut self.active
        {
            if !local.running() {
                self.scraper.disconnect(self.runtime.handle());
                self.display = Default::default();
                self.uploads = Default::default();
                self.imports = None;
                self.active = None;
                self.message = "Local service exited. Reconnect to reopen the database.".into();
            } else {
                ctx.request_repaint_after(std::time::Duration::from_secs(1));
            }
        }
    }

    fn diagnostics(&self) -> Diagnostics {
        self.active
            .as_ref()
            .map(|r| Diagnostics {
                connecting: None,
                provider: Some(r.data.label()),
                request_id: Some(r.request_id.clone()),
            })
            .unwrap_or_else(|| Diagnostics {
                connecting: if self.starting.is_some() {
                    Some(self.message.clone())
                } else if self.startup.is_some() && !self.has_saved {
                    Some("Loading saved connection".into())
                } else {
                    None
                },
                ..Default::default()
            })
    }

    fn selected_view(&mut self, source: u64, target: u64) -> Result<(), String> {
        if let Some(view) = self.display.get(&source) {
            if let Some(selected) = view.selected_view()? {
                self.display.insert(target, selected);
            }
        }
        Ok(())
    }
    fn copy_views(&mut self, sources: &[u64], target: u64) -> Result<(), String> {
        let views: Vec<_> = sources
            .iter()
            .filter_map(|id| self.display.get(id))
            .collect();
        let view = crate::display::Display::copy_views(&views)?;
        self.display.insert(target, view);
        Ok(())
    }
    fn remove_node(&mut self, id: u64) {
        if let Some(view) = self.display.get_mut(&id) {
            view.remove_node();
        }
    }
    fn retain_searches(&mut self, ids: &[u64]) {
        self.display.retain(|id, _| ids.contains(id));
    }
    fn graph_footer(&mut self, id: u64, ui: &mut egui::Ui) {
        if self.active.is_some() {
            self.display.entry(id).or_default().graph_footer(ui);
        }
    }
    fn exports(&mut self, id: u64, ui: &mut egui::Ui) {
        if self.active.is_some() {
            self.display.entry(id).or_default().export_buttons(ui);
        } else {
            ui.add_enabled(false, egui::Button::new("Explore"));
            ui.add_enabled(false, egui::Button::new("Clear"));
            ui.add_enabled(false, egui::Button::new("💾 ▾"));
            ui.add_enabled(false, egui::Button::new("▶"));
        }
    }

    fn display(&mut self, id: u64, ui: &mut egui::Ui) {
        if let Some(client) = self.client().cloned() {
            let view = self.display.entry(id).or_default();
            view.sidebar = self.sidebar;
            view.hide_arrows = self.hide_arrows;
            view.auto_group = self.auto_group;
            view.show(ui, &client, self.runtime.handle());
        }
    }

    fn scraper(&mut self, ui: &mut egui::Ui) {
        egui::ScrollArea::vertical().show(ui, |ui| {
            if self.controls.show(ui, self.runtime.handle()) {
                return;
            }

            if let (Some(queue), Some(active)) = (&mut self.imports, &self.active) {
                let target = match &active.data {
                    Session::Local(local) => local.label.clone(),
                    external => external.label(),
                };
                self.scraper
                    .show(ui, queue, self.runtime.handle(), target, &mut self.controls);
            } else {
                self.controls.credentials(ui);
                ui.label("Connect a destination in Settings before collecting.");
            }
        });
    }

    fn datasets(&mut self, ui: &mut egui::Ui) {
        if let (Some(queue), Some(active)) = (&mut self.imports, &self.active) {
            let target = match &active.data {
                Session::Local(local) => local.label.clone(),
                external => external.label(),
            };
            self.uploads.show(ui, queue, self.runtime.handle(), target);
        }
    }

    fn settings(&mut self, ui: &mut egui::Ui) {
        use crate::display::Sidebar;
        let mut light = !ui.ctx().style().visuals.dark_mode;
        if ui.checkbox(&mut light, "Light mode").changed() {
            if light {
                ui.ctx().set_visuals(egui::Visuals::light());
            } else {
                crate::shell::apply_theme(ui.ctx());
            }
        }
        ui.checkbox(&mut self.auto_group,"Auto-group crowded reciprocal nodes").on_hover_text("Zoom out to collapse nearby mutual groups. Click a group to select its members, or zoom in to separate them.");
        let mut arrows = !self.hide_arrows;
        ui.checkbox(&mut arrows, "Show relation direction arrows");
        self.hide_arrows = !arrows;
        ui.horizontal_wrapped(|ui| {
            ui.strong("Search sidebar");
            ui.selectable_value(&mut self.sidebar, Sidebar::Left, "Left");
            ui.selectable_value(&mut self.sidebar, Sidebar::Right, "Right");
            ui.selectable_value(&mut self.sidebar, Sidebar::Hidden, "Hidden");
        });
        ui.separator();
        let ctx = ui.ctx().clone();
        if self.startup.is_some() {
            ui.label("Accessing OS credential store...");
        } else if self.has_saved && self.starting.is_none() && self.stopping.is_none() {
            if ui.button("Forget startup connection").clicked() {
                self.store(ctx.clone(), Action::Forget);
                return;
            }
        }
        if self.client().is_some() {
            if let Some(queue) = self.imports.as_mut().filter(|q| q.busy()) {
                if queue.needs_retry() {
                    ui.label("Import outcome unknown. Retry the original snapshot to resolve it.");
                    if ui.button("Retry unconfirmed import").clicked() {
                        queue.retry(self.runtime.handle());
                    }
                } else {
                    ui.label("Waiting for imports to settle before disconnecting.");
                    if ui.button("Cancel remaining imports").clicked() {
                        queue.cancel();
                    }
                }
            } else if ui.button("Disconnect").clicked() {
                self.disconnect(ctx);
            }
        } else if self.startup.is_none()
            && self.starting.is_none()
            && self.stopping.is_none()
            && self.form.show(ui)
        {
            self.connect(ctx, false);
        }
        ui.label(&self.message);
    }
}

impl Drop for Desktop {
    fn drop(&mut self) {
        if let Some(Reply {
            data: Session::Local(local),
            ..
        }) = self.active.take()
        {
            let _ = self.runtime.block_on(local.stop());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn switching_profiles_clears_credentials_and_cached_diagnostics() {
        let mut app = Desktop::new().unwrap();
        app.form.key = "secret".into();
        app.form.remember = true;
        for endpoint in ["https://first.example", "https://second.example"] {
            app.form.select(endpoint.into());
            assert!(app.form.key.is_empty() && !app.form.remember);
            app.active = Some(Reply {
                request_id: "prior".into(),
                data: Session::External {
                    endpoint: endpoint.into(),
                    client: Client::new(
                        endpoint,
                        Some("secret"),
                        std::time::Duration::from_secs(1),
                    )
                    .unwrap(),
                },
            });
            assert!(app.diagnostics().label().contains(endpoint));
            app.disconnect(egui::Context::default());
            assert!(app.client().is_none());
            assert!(app.diagnostics().request_id.is_none());
            assert_eq!(app.diagnostics().label(), "Disconnected");
        }
    }
}

#[cfg(test)]
mod startup_tests {
    use super::*;

    #[test]
    fn connection_labels_exclude_credentials() {
        let mut form = Form {
            mode: Mode::Postgres,
            key: "postgresql://user:secret@example.org:5432/graph?password=private".into(),
            ..Default::default()
        };
        assert_eq!(
            form.connection_label(),
            "Connecting to example.org:5432/graph"
        );
        form.mode = Mode::Convex;
        form.endpoint = "https://sample.convex.site/".into();
        assert_eq!(
            form.connection_label(),
            "Connecting to https://sample.convex.site"
        );
        form.mode = Mode::Temporary;
        assert_eq!(
            form.connection_label(),
            "Connecting to temporary SQLite database"
        );
    }

    #[test]
    fn startup_roundtrip_excludes_scans_and_session_only_connections() {
        let mut form = Form {
            mode: Mode::Convex,
            endpoint: "https://sample.ca-central-1.convex.site/".into(),
            key: "test-token".into(),
            ..Default::default()
        };
        let value = serde_json::to_string(&form.destination().unwrap()).unwrap();
        let mut restored = Form::default();
        restored
            .restore(serde_json::from_str(&value).unwrap())
            .unwrap();
        assert!(restored.mode == Mode::Convex);
        assert_eq!(restored.endpoint, "https://sample.ca-central-1.convex.site");
        assert_eq!(restored.key, "test-token");
        form.session_only = true;
        assert!(form.destination().is_none());
        form.session_only = false;
        form.mode = Mode::Temporary;
        assert!(form.destination().is_none());
    }

    #[test]
    fn rejects_invalid_saved_destinations() {
        let mut form = Form::default();
        assert!(form
            .restore(Destination::Convex {
                origin: "https://bad.convex.site.example.org".into(),
                token: "example".into(),
            })
            .is_err());
        assert!(form.key.is_empty());
    }

    #[test]
    #[ignore = "requires Node and built backend"]
    fn startup_reopens_and_forgets_sqlite() {
        fn settle(app: &mut Desktop) {
            let ctx = egui::Context::default();
            for _ in 0..1000 {
                app.poll(&ctx);
                if app.startup.is_none() && app.starting.is_none() {
                    return;
                }
                std::thread::sleep(std::time::Duration::from_millis(20));
            }
            panic!("startup timed out");
        }
        let dir = tempfile::tempdir().unwrap();
        let mut app = Desktop::new().unwrap();
        settle(&mut app);
        assert!(app.client().is_none());
        app.form.path = dir.path().join("startup.sqlite").display().to_string();
        assert_eq!(app.diagnostics().label(), "Disconnected");
        app.connect(egui::Context::default(), false);
        assert_eq!(app.diagnostics().label(), "Connecting to startup.sqlite");
        assert!(app.diagnostics().provider.is_none());
        settle(&mut app);
        assert!(app.client().is_some() && app.has_saved);
        drop(app);
        let mut reopened = Desktop::new().unwrap();
        settle(&mut reopened);
        assert!(reopened.client().is_some() && reopened.has_saved);
        reopened.store(egui::Context::default(), Action::Forget);
        settle(&mut reopened);
        assert!(reopened.client().is_some() && !reopened.has_saved);
        drop(reopened);
        let mut last = Desktop::new().unwrap();
        settle(&mut last);
        assert!(last.client().is_none() && !last.has_saved);
    }
}
