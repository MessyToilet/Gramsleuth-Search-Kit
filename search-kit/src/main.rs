mod desktop;
mod display;
mod scraper;
mod shell;
mod uploads;

use eframe::egui;
use shell::{Diagnostics, Shell};

/// Return only cached, sanitized metadata. All I/O belongs outside the frame loop.
trait Service {
    fn diagnostics(&self) -> Diagnostics;
    fn poll(&mut self, _ctx: &egui::Context) {}
    fn display(&mut self, _ui: &mut egui::Ui) {}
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
        self.shell
            .show(ctx, self.service.diagnostics(), |page, ui| match page {
                shell::Page::Settings => self.service.settings(ui),
                shell::Page::Scraper => self.service.scraper(ui),
                shell::Page::Datasets => self.service.datasets(ui),
                shell::Page::Display => self.service.display(ui),
            });
    }
}

impl<S: Service> eframe::App for App<S> {
    fn update(&mut self, ctx: &egui::Context, _: &mut eframe::Frame) {
        self.render(ctx);
    }
}

fn main() -> eframe::Result {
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
            shell::apply_theme(&cc.egui_ctx);
            Ok(Box::new(App {
                service: desktop::Desktop::new()?,
                shell: Shell::default(),
            }))
        }),
    )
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
