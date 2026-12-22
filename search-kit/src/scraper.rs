use eframe::egui;
use search_kit::{
    builtin::Builtin,
    collection::Collection,
    external::HttpProvider,
    ingestion::Queue,
    provider::{Error, Job, Session},
};
use std::{
    path::PathBuf,
    sync::{
        mpsc::{self, Receiver, TryRecvError},
        Arc,
    },
    time::Duration,
};
use tokio::{process::Command, runtime::Handle};

#[derive(Default)]
pub struct Scraper {
    external: bool,
    endpoint: String,

    secret: String,
    subject: String,
    connecting: Option<Receiver<Result<Session, Error>>>,
    session: Option<Arc<Session>>,
    message: String,
    run: Option<Collection>,
}

async fn builtin(python: PathBuf, cookie: String, agent: String) -> Result<Session, Error> {
    #[cfg(feature = "bundled")]
    let script = std::env::current_exe()
        .map_err(|_| Error::Unavailable)?
        .parent()
        .ok_or(Error::Unavailable)?
        .join("resources/bot/search_kit.py");
    #[cfg(not(feature = "bundled"))]
    let script = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../bot/search_kit.py");
    if !python.is_absolute() || !script.is_file() {
        return Err(Error::Unavailable);
    }
    let mut probe = Command::new(&python);
    probe.env_clear().kill_on_drop(true);
    #[cfg(windows)]
    {
        probe.creation_flags(0x08000000);
        if let Some(root) = std::env::var_os("SystemRoot") {
            probe.env("SystemRoot", root);
        }
    }
    let out = tokio::time::timeout(
        Duration::from_secs(10),
        probe.args(["-I", "-B", "-c", "import requests"]).output(),
    )
    .await
    .map_err(|_| Error::Timeout)?
    .map_err(|_| Error::Unavailable)?;
    if !out.status.success() {
        return Err(Error::Unavailable);
    }
    Session::connect(Arc::new(
        Builtin::new(python, script, cookie).with_agent(agent),
    ))
    .await
}

impl Scraper {
    pub fn disconnect(&mut self, handle: &Handle) {
        if let Some(run) = &mut self.run {
            run.cancel(handle);
        }
        *self = Self::default();
    }

    fn connect(&mut self, handle: &Handle, c: &crate::controls::Controls) {
        let (tx, rx) = mpsc::channel();
        self.connecting = Some(rx);
        self.message = "Testing provider".into();
        let secret = if self.external {
            std::mem::take(&mut self.secret)
        } else {
            c.cookie.clone()
        };
        let agent = c.agent.clone();
        let endpoint = self.endpoint.clone();
        let external = self.external;
        let python = c.python.clone();
        handle.spawn(async move {
            let result = if external {
                match HttpProvider::new(&endpoint, |_| Ok(secret)) {
                    Ok(provider) => Session::connect(Arc::new(provider)).await,
                    Err(e) => Err(e),
                }
            } else {
                builtin(python.into(), secret, agent).await
            };
            let _ = tx.send(result);
        });
    }

    pub fn poll(&mut self, queue: &mut Queue, handle: &Handle) -> bool {
        if let Some(rx) = &self.connecting {
            match rx.try_recv() {
                Ok(Ok(session)) => {
                    self.session = Some(Arc::new(session));
                    self.message = "Provider ready".into();
                }
                Ok(Err(err)) => self.message = format!("Test failed. {err}"),
                Err(TryRecvError::Disconnected) => self.message = "Test interrupted".into(),
                Err(TryRecvError::Empty) => return true,
            }
            self.connecting = None;
        }
        self.run.as_mut().is_some_and(|run| run.poll(handle, queue))
    }

    pub fn show(
        &mut self,
        ui: &mut egui::Ui,
        queue: &mut Queue,
        handle: &Handle,
        target: String,
        c: &mut crate::controls::Controls,
    ) {
        ui.label(format!("Destination   {target}"));
        ui.separator();
        if self.session.is_none() {
            ui.add_enabled_ui(self.connecting.is_none(), |ui| {
                let old = self.external;
                ui.horizontal(|ui| {
                    ui.selectable_value(&mut self.external, false, "Built-in Python");
                    ui.selectable_value(&mut self.external, true, "External API");
                });
                if old != self.external {
                    self.secret.clear();
                    self.message.clear();
                }
                if self.external {
                    ui.label("Provider HTTPS base URL");
                    if ui.text_edit_singleline(&mut self.endpoint).changed() {
                        self.secret.clear();
                    }
                    ui.label("Provider bearer token");
                    ui.add(egui::TextEdit::singleline(&mut self.secret).password(true));
                } else {
                    c.credentials(ui);
                }
                if ui
                    .add_enabled(
                        if self.external {
                            !self.secret.is_empty()
                        } else {
                            !c.cookie.is_empty()
                        },
                        egui::Button::new("Test connection"),
                    )
                    .clicked()
                {
                    self.connect(handle, c);
                    ui.ctx().request_repaint();
                }
                if !self.external {
                    ui.weak(
                        "Checks the interpreter and dependencies without contacting Instagram.",
                    );
                }
            });
            ui.label(&self.message);
            return;
        }
        ui.strong(if self.external {
            self.endpoint.as_str()
        } else {
            "Built-in Python"
        });
        if let Some(run) = &mut self.run {
            ui.monospace(run.id());
            ui.label(run.message());
            if !run.finished() {
                if run.cancellable() && ui.button("Cancel collection").clicked() {
                    run.cancel(handle);
                    ui.ctx().request_repaint();
                }
                if let Some(label) = run.retry_label(queue) {
                    if ui.button(label).clicked() {
                        run.retry(handle, queue);
                        ui.ctx().request_repaint();
                    }
                    if !queue.busy()
                        && ui
                            .button("Discard result and disconnect provider")
                            .clicked()
                    {
                        run.cancel(handle);
                        ui.ctx().request_repaint();
                        *self = Self::default();
                    }
                }
                return;
            }
        }
        ui.label(&self.message);
        ui.label("Subject ID");
        ui.text_edit_singleline(&mut self.subject);
        ui.weak("A complete result imports automatically into the destination shown above.");
        if ui.button("Collect and import").clicked() {
            let mut id = [0; 16];
            if getrandom::fill(&mut id).is_err() {
                self.message = "Could not generate job ID".into();
                return;
            }
            let job = Job {
                job_id: format!("{:032x}", u128::from_le_bytes(id)),
                subject_id: self.subject.trim().into(),
            };
            match Collection::start(handle, queue, self.session.clone().unwrap(), job) {
                Ok(run) => {
                    self.run = Some(run);
                    ui.ctx().request_repaint();
                    self.message.clear();
                }
                Err(e) => self.message = e.to_string(),
            }
        }
        if ui.button("Disconnect provider").clicked() {
            *self = Self::default();
        }
    }
}
