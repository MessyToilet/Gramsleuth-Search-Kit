use eframe::egui;
use search_kit::{
    ingestion::{Queue, Status},
    preview::Preview,
};
use std::{
    path::PathBuf,
    sync::mpsc::{self, Receiver, TryRecvError},
};
use tokio::runtime::Handle;

#[derive(Default)]
pub struct Uploads {
    pending: Option<Receiver<Option<Preview>>>,
    preview: Preview,
    submitted: bool,
    error: String,
}

impl Uploads {
    fn select(&mut self, ctx: egui::Context, dropped: Option<Vec<PathBuf>>) {
        let (tx, rx) = mpsc::channel();
        self.pending = Some(rx);
        self.error.clear();
        std::thread::spawn(move || {
            let paths = dropped.or_else(|| {
                rfd::FileDialog::new()
                    .add_filter("JSON snapshots", &["json"])
                    .pick_files()
            });
            let _ = tx.send(paths.map(Preview::read));
            ctx.request_repaint();
        });
    }

    pub fn poll(&mut self, queue: &Queue) {
        if let Some(rx) = &self.pending {
            match rx.try_recv() {
                Ok(preview) => {
                    self.pending = None;
                    if let Some(preview) = preview {
                        self.preview = preview;
                    }
                }
                Err(TryRecvError::Disconnected) => {
                    self.pending = None;
                    self.error = "Preview failed. Choose files again.".into();
                }
                Err(TryRecvError::Empty) => {}
            }
        }
        if self.submitted && !queue.busy() {
            for entry in &mut self.preview.entries {
                if let Some(index) = entry.index {
                    entry.status = status(&queue.rows()[index].status);
                }
            }
            self.submitted = false;
        }
    }

    pub fn show(&mut self, ui: &mut egui::Ui, queue: &mut Queue, handle: &Handle, target: String) {
        ui.label(format!("Destination   {target}"));
        ui.separator();
        let idle = self.pending.is_none() && !queue.busy();
        let paths = ui.input(|i| {
            i.raw
                .dropped_files
                .iter()
                .filter_map(|file| file.path.clone())
                .collect::<Vec<_>>()
        });
        ui.horizontal_wrapped(|ui| {
            if idle && !paths.is_empty() {
                self.select(ui.ctx().clone(), Some(paths));
            } else if ui
                .add_enabled(idle, egui::Button::new("Choose filesâ€¦"))
                .clicked()
            {
                self.select(ui.ctx().clone(), None);
            }
            if self.pending.is_some() {
                ui.spinner();
                ui.label("Preparing previewâ€¦");
            } else if queue.busy() {
                ui.label("Imports in progress. Open Settings for cancellation or retry.");
            } else {
                ui.label("Or drop one or more v1 JSON snapshots here.");
            }
        });
        if !self.preview.entries.is_empty()
            && ui
                .add_enabled(
                    self.pending.is_none() && !queue.busy(),
                    egui::Button::new("Clear list"),
                )
                .clicked()
        {
            self.preview = Preview::default();
        }
        if !self.error.is_empty() {
            ui.colored_label(ui.visuals().error_fg_color, &self.error);
        }
        let count = self.preview.snapshots.len();
        if count > 0 {
            ui.label(
                "Only ready files will be sent. The service validates each snapshot before import.",
            );
            if ui
                .add_enabled(
                    self.pending.is_none() && !queue.busy(),
                    egui::Button::new(format!("Import ready files ({count})")),
                )
                .clicked()
            {
                self.submitted = queue.start(handle, std::mem::take(&mut self.preview.snapshots));
                ui.ctx().request_repaint();
            }
        }
        egui::ScrollArea::vertical().show(ui, |ui| {
            for entry in &self.preview.entries {
                ui.separator();
                ui.strong(entry.path.display().to_string());
                if !entry.summary.is_empty() {
                    ui.weak(&entry.summary);
                }
                if let Some(index) = entry.index.filter(|_| self.submitted) {
                    ui.label(status(&queue.rows()[index].status));
                } else {
                    ui.label(&entry.status);
                }
            }
        });
    }
}

fn status(state: &Status) -> String {
    match state {
        Status::Done(result) => format!("{:?}", result.status),
        Status::Failed(error) => format!("Failed â€” {error}"),
        Status::Unconfirmed(error) => format!("Unconfirmed â€” {error}. Retry in Settings."),
        other => format!("{other:?}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use search_kit::api::Client;
    use std::time::Duration;

    #[tokio::test]
    async fn drop_previews_without_starting_queue() {
        let mut view = Uploads::default();
        let mut queue = Queue::new(
            Client::new("http://127.0.0.1:55555", None, Duration::from_secs(1)).unwrap(),
        );
        let ctx = egui::Context::default();
        let input = egui::RawInput {
            dropped_files: vec![egui::DroppedFile {
                path: Some(
                    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
                        .join("../backend/examples/snapshot.example.json"),
                ),
                ..Default::default()
            }],
            ..Default::default()
        };
        let _ = ctx.run(input, |ctx| {
            egui::CentralPanel::default().show(ctx, |ui| {
                view.show(ui, &mut queue, &Handle::current(), "SQLite test".into());
            });
        });
        tokio::time::timeout(Duration::from_secs(5), async {
            while view.pending.is_some() {
                tokio::time::sleep(Duration::from_millis(10)).await;
                view.poll(&queue);
            }
        })
        .await
        .unwrap();
        assert_eq!(view.preview.snapshots.len(), 1);
        assert!(queue.rows().is_empty() && !queue.busy());
    }
}
