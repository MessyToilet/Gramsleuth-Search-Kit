use crate::{shell::Diagnostics, Service};
use eframe::egui;
use search_kit::{
    api::{Pending, Reply},
    local::{Launch, Local},
};
use tokio::runtime::Runtime;

pub struct Desktop {
    local: Option<Local>,
    starting: Option<Pending<Local>>,
    stopping: Option<Pending<()>>,
    runtime: Runtime,
    diagnostics: Diagnostics,
    path: String,
    message: String,
}

impl Desktop {
    pub fn new() -> std::io::Result<Self> {
        Ok(Self {
            local: None,
            starting: None,
            stopping: None,
            runtime: Runtime::new()?,
            diagnostics: Diagnostics::default(),
            path: String::new(),
            message: String::new(),
        })
    }
}

impl Service for Desktop {
    fn poll(&mut self, ctx: &egui::Context) {
        if let Some(result) = self.starting.as_mut().and_then(Pending::try_take) {
            self.starting = None;
            match result {
                Ok(reply) => {
                    self.diagnostics = Diagnostics {
                        provider: Some("SQLite".into()),
                        request_id: Some(reply.request_id),
                    };
                    self.local = Some(reply.data);
                    self.message.clear();
                }
                Err(e) => {
                    self.message = format!(
                        "Could not start SQLite. Check the backend build and database path. {e}"
                    )
                }
            }
        }
        if let Some(result) = self.stopping.as_mut().and_then(Pending::try_take) {
            self.stopping = None;
            self.message = result.err().map(|e| e.to_string()).unwrap_or_default();
        }
        if let Some(local) = &mut self.local {
            if !local.running() {
                self.local = None;
                self.diagnostics = Diagnostics::default();
                self.message = "Local service exited. Reconnect to reopen the database.".into();
            } else {
                ctx.request_repaint_after(std::time::Duration::from_secs(1));
            }
        }
    }

    fn diagnostics(&self) -> Diagnostics {
        self.diagnostics.clone()
    }

    fn settings(&mut self, ui: &mut egui::Ui) {
        let ctx = ui.ctx().clone();
        let idle = self.starting.is_none() && self.stopping.is_none() && self.local.is_none();
        ui.label("Local SQLite file (absolute path)");
        ui.add_enabled(
            idle,
            egui::TextEdit::singleline(&mut self.path).desired_width(480.),
        );
        if self.local.is_some() {
            if ui.button("Disconnect").clicked() {
                let local = self.local.take().unwrap();
                self.diagnostics = Diagnostics::default();
                self.message = "Stopping…".into();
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
        } else if ui
            .add_enabled(
                idle && !self.path.is_empty(),
                egui::Button::new("Connect SQLite"),
            )
            .clicked()
        {
            self.message = "Starting…".into();
            self.starting = Some(Pending::spawn(
                self.runtime.handle(),
                Launch::development(self.path.clone().into()).start(),
                move || ctx.request_repaint(),
            ));
        }
        ui.label(&self.message);
    }
}

impl Drop for Desktop {
    fn drop(&mut self) {
        if let Some(local) = self.local.take() {
            let _ = self.runtime.block_on(local.stop());
        }
    }
}
