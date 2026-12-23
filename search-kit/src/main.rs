mod controls;
mod desktop;
mod display;
mod fonts;
mod scraper;
mod shell;
mod startup;
mod uploads;

use eframe::egui;
use shell::{Diagnostics, Shell};

/// Return only cached, sanitized metadata. All I/O belongs outside the frame loop.
trait Service {
    fn diagnostics(&self) -> Diagnostics;
    fn poll(&mut self, _ctx: &egui::Context) {}
    fn selected_view(&mut self, _source: u64, _target: u64) -> Result<(), String> {
        Ok(())
    }
    fn copy_views(&mut self, _sources: &[u64], _target: u64) -> Result<(), String> {
        Ok(())
    }
    fn remove_node(&mut self, _id: u64) {}
    fn retain_searches(&mut self, _ids: &[u64]) {}
    fn graph_footer(&mut self, _id: u64, _ui: &mut egui::Ui) {}
    fn exports(&mut self, _id: u64, _ui: &mut egui::Ui) {}
    fn display(&mut self, _id: u64, _ui: &mut egui::Ui) {}
    fn scraper(&mut self, _ui: &mut egui::Ui) {}
    fn datasets(&mut self, _ui: &mut egui::Ui) {}
    fn settings(&mut self, _ui: &mut egui::Ui) {}
}

#[derive(Default)]
struct App<S> {
    shell: Shell,
    service: S,
}

impl<S: Service> App<S> {
    fn render(&mut self, ctx: &egui::Context) {
        self.service.poll(ctx);
        self.shell.show(ctx, &mut self.service);
        self.service.retain_searches(&self.shell.searches);
    }
}

impl<S: Service> eframe::App for App<S> {
    fn update(&mut self, ctx: &egui::Context, _: &mut eframe::Frame) {
        self.render(ctx);
    }
}

fn main() -> eframe::Result {
    #[cfg(feature = "bundled")]
    if let Some(mode) = std::env::args_os().nth(1) {
        if mode == "--check-local" || mode == "--check-external" {
            let result = tokio::runtime::Runtime::new()
                .expect("runtime")
                .block_on(check_install(mode == "--check-local"));
            if let Err(error) = result {
                eprintln!("Installation check failed: {error}");
                std::process::exit(1);
            }
            return Ok(());
        }
    }
    let options = eframe::NativeOptions {
        viewport: egui::ViewportBuilder::default()
            .with_min_inner_size([960., 640.])
            .with_inner_size([1200., 780.]),
        ..Default::default()
    };
    eframe::run_native(
        "Gramsleuth Search Kit",
        options,
        Box::new(|cc| {
            fonts::install(&cc.egui_ctx);
            shell::apply_theme(&cc.egui_ctx);
            Ok(Box::new(App {
                service: desktop::Desktop::new()?,
                shell: Shell::default(),
            }))
        }),
    )
}

/// Headless release check. Accept only a temporary local database or a
/// loopback test server with a fixed synthetic key. Never access saved profiles.
#[cfg(feature = "bundled")]
async fn check_install(local: bool) -> Result<(), Box<dyn std::error::Error>> {
    use search_kit::{
        api::Client,
        ingestion::{Queue, Status},
        local::Launch,
        preview::Preview,
    };
    use std::time::Duration;
    let arg = std::env::args_os().nth(2).ok_or("missing check argument")?;
    if !local {
        let port = arg.to_str().ok_or("port")?.parse::<u16>()?;
        let client = Client::new(
            &format!("http://127.0.0.1:{port}"),
            Some("package-check"),
            Duration::from_secs(5),
        )?;
        search_kit::profile::verify(client).await?;
        return Ok(());
    }
    let temp = tempfile::tempdir()?;
    let service = Launch::desktop(temp.path().join("smoke.db"))?
        .start()
        .await?
        .data;
    let batch = Preview::read(vec![arg.into()]).snapshots;
    let id = batch.first().ok_or("invalid file")?.subject.id.clone();
    let mut queue = Queue::new(service.client.clone());
    if !queue.start(&tokio::runtime::Handle::current(), batch) {
        return Err("queue rejected upload".into());
    }
    tokio::time::timeout(Duration::from_secs(35), async {
        while queue.busy() && !queue.needs_retry() {
            tokio::time::sleep(Duration::from_millis(10)).await;
            queue.poll();
        }
    })
    .await?;
    if !matches!(queue.rows()[0].status, Status::Done(_))
        || service.client.user(&id).await?.data.id != id
    {
        return Err("upload mismatch".into());
    }
    service.stop().await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use egui::{Event, Key, Modifiers, RawInput};
    use shell::Page;

    #[derive(Default)]
    struct MockService(Diagnostics);

    impl Service for MockService {
        fn diagnostics(&self) -> Diagnostics {
            self.0.clone()
        }
    }

    #[test]
    fn navigation_survives_disconnect() {
        let ctx = egui::Context::default();
        shell::apply_theme(&ctx);
        let mut app = App::<MockService>::default();
        assert_eq!(app.service.diagnostics().provider, None);
        assert_eq!(app.shell.page, Page::Display);
        for (key, page, provider) in [
            (Key::Num2, Page::Scraper, None),
            (Key::Num4, Page::Datasets, None),
            (Key::Num3, Page::Settings, Some("SQLite")),
            (Key::Num1, Page::Display, None),
        ] {
            app.service.0.provider = provider.map(String::from);
            let input = RawInput {
                modifiers: Modifiers::CTRL,
                events: vec![Event::Key {
                    key,
                    physical_key: None,
                    pressed: true,
                    repeat: false,
                    modifiers: Modifiers::CTRL,
                }],
                ..Default::default()
            };
            let output = ctx.run(input, |ctx| app.render(ctx));
            assert!(!output.shapes.is_empty());
            assert_eq!(app.shell.page, page);
            assert_eq!(
                app.shell.diagnostics.label(),
                provider.unwrap_or("Disconnected")
            );
        }
    }
}
