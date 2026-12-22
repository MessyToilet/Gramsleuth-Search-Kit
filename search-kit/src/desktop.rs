use crate::{shell::Diagnostics, Service};
use eframe::egui;
use search_kit::{
    api::{Client, Pending, Reply, Response},
    ingestion::Queue,
    local::{Launch, Local},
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
            Self::Local(_) => "SQLite".into(),
            Self::External { endpoint, .. } => format!("PostgreSQL Ã‚Â· {endpoint}"),
        }
    }

    fn client(&self) -> &Client {
        match self {
            Self::Local(local) => &local.client,
            Self::External { client, .. } => client,
        }
    }
}

#[derive(Default)]
struct Form {
    external: bool,
    path: String,
    endpoint: String,
    key: String,
    remember: bool,
    saved: Vec<String>,
}

impl Form {
    fn select(&mut self, endpoint: String) {
        self.key.clear();
        self.remember = false;
        self.endpoint = endpoint;
    }

    fn show(&mut self, ui: &mut egui::Ui) -> bool {
        ui.horizontal(|ui| {
            ui.selectable_value(&mut self.external, false, "Local SQLite");
            ui.selectable_value(&mut self.external, true, "External PostgreSQL");
        });
        if !self.external {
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
        ui.label("API key Ã‚Â· leave blank to use a saved key");
        ui.add(egui::TextEdit::singleline(&mut self.key).password(true));
        ui.checkbox(
            &mut self.remember,
            "Save profile and key in OS credential store",
        );
        let valid = profile::origin(&self.endpoint)
            .is_ok_and(|name| !self.key.is_empty() || self.saved.contains(&name));
        ui.add_enabled(valid, egui::Button::new("Connect PostgreSQL"))
            .clicked()
    }

    fn start(&mut self) -> impl std::future::Future<Output = Response<Session>> + 'static {
        let remote = self.external;
        let path = self.path.clone();
        let endpoint = self.endpoint.clone();
        let key = std::mem::take(&mut self.key);
        let save = self.remember;
        async move {
            if remote {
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
                let reply = Launch::desktop(path.into())?.start().await?;
                Ok(Reply {
                    request_id: reply.request_id,
                    data: Session::Local(Box::new(reply.data)),
                })
            }
        }
    }
}

pub struct Desktop {
    display: std::collections::HashMap<u64, crate::display::Display>,
    controls: crate::controls::Controls,
    scraper: crate::scraper::Scraper,
    uploads: crate::uploads::Uploads,
    imports: Option<Queue>,
    active: Option<Reply<Session>>,
    starting: Option<Pending<Session>>,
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
            controls: Default::default(),
            scraper: Default::default(),
            uploads: Default::default(),
            imports: None,
            active: None,
            starting: None,
            stopping: None,
            runtime: Runtime::new()?,
            form,
            message,
        })
    }

    fn client(&self) -> Option<&Client> {
        self.active.as_ref().map(|r| r.data.client())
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
        if self.imports.as_mut().is_some_and(Queue::poll) {
            ctx.request_repaint_after(std::time::Duration::from_millis(50));
        }
        if let Some(queue) = &mut self.imports {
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
                    self.message.clear();
                }
                Err(e) => {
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
                provider: Some(r.data.label()),
                request_id: Some(r.request_id.clone()),
            })
            .unwrap_or_default()
    }

    fn retain_searches(&mut self, ids: &[u64]) {
        self.display.retain(|id, _| ids.contains(id));
    }
    fn display(&mut self, id: u64, ui: &mut egui::Ui) {
        if let Some(client) = self.client().cloned() {
            self.display
                .entry(id)
                .or_default()
                .show(ui, &client, self.runtime.handle());
        }
    }

    fn scraper(&mut self, ui: &mut egui::Ui) {
        egui::ScrollArea::vertical().show(ui, |ui| {
            if self.controls.show(ui, self.runtime.handle()) {
                return;
            }

            if let (Some(queue), Some(active)) = (&mut self.imports, &self.active) {
                let target = match &active.data {
                    Session::Local(_) => format!("SQLite   {}", self.form.path),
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
                Session::Local(_) => format!("SQLite   {}", self.form.path),
                external => external.label(),
            };
            self.uploads.show(ui, queue, self.runtime.handle(), target);
        }
    }

    fn settings(&mut self, ui: &mut egui::Ui) {
        let ctx = ui.ctx().clone();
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
        } else if self.starting.is_none() && self.stopping.is_none() && self.form.show(ui) {
            self.message = "Connecting.".into();
            self.starting = Some(Pending::spawn(
                self.runtime.handle(),
                self.form.start(),
                move || ctx.request_repaint(),
            ));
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
