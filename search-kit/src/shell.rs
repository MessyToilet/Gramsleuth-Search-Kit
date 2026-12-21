use eframe::egui::{self, Color32, Key, Modifiers, RichText};

const AMBER: Color32 = Color32::from_rgb(193, 150, 58);
const GREEN: Color32 = Color32::from_rgb(47, 174, 142);

pub fn apply_theme(ctx: &egui::Context) {
    let mut visuals = egui::Visuals::dark();
    visuals.panel_fill = Color32::from_rgb(10, 14, 19);
    visuals.selection.bg_fill = Color32::from_rgb(31, 62, 99);
    ctx.set_visuals(visuals);
}

#[derive(Clone, Default)]
pub struct Diagnostics {
    pub provider: Option<String>,
    pub request_id: Option<String>,
}

impl Diagnostics {
    pub fn label(&self) -> &str {
        self.provider.as_deref().unwrap_or("Disconnected")
    }
}

#[derive(Default, Copy, Clone, Debug, PartialEq, Eq)]
pub enum Page {
    #[default]
    Display,
    Scraper,
    Settings,
    Datasets,
}

impl Page {
    const ALL: [(Self, Key); 4] = [
        (Self::Display, Key::Num1),
        (Self::Scraper, Key::Num2),
        (Self::Settings, Key::Num3),
        (Self::Datasets, Key::Num4),
    ];

    fn title(self) -> &'static str {
        match self {
            Self::Display => "Display",
            Self::Scraper => "Scraper",
            Self::Settings => "Settings",
            Self::Datasets => "Datasets",
        }
    }
}

#[derive(Default)]
pub struct Shell {
    pub page: Page,
    pub diagnostics: Diagnostics,
}

impl Shell {
    pub fn show(
        &mut self,
        ctx: &egui::Context,
        diagnostics: Diagnostics,
        content: impl FnOnce(Page, &mut egui::Ui),
    ) {
        self.diagnostics = diagnostics;
        let quit = ctx.input_mut(|input| {
            for (page, key) in Page::ALL {
                if input.consume_key(Modifiers::CTRL, key) {
                    self.page = page;
                }
            }
            input.consume_key(Modifiers::CTRL, Key::Q)
        });
        if quit {
            ctx.send_viewport_cmd(egui::ViewportCommand::Close);
        }
        egui::SidePanel::left("navigation")
            .exact_width(184.)
            .resizable(false)
            .frame(
                egui::Frame::new()
                    .fill(Color32::from_rgb(17, 22, 28))
                    .inner_margin(12),
            )
            .show(ctx, |ui| {
                ui.add_space(12.);
                ui.label(RichText::new("GRAMSLEUTH").strong().color(AMBER));
                ui.heading("Search Kit");
                ui.add_space(28.);
                for (i, (page, _)) in Page::ALL.iter().enumerate() {
                    let label = format!("{:<10} Ctrl+{}", page.title(), i + 1);
                    let button = egui::Button::new(RichText::new(label).monospace())
                        .selected(self.page == *page);
                    if ui.add_sized([ui.available_width(), 34.], button).clicked() {
                        self.page = *page;
                    }
                }
                ui.with_layout(egui::Layout::bottom_up(egui::Align::Min), |ui| {
                    if let Some(id) = &self.diagnostics.request_id {
                        ui.monospace(id);
                    }
                    let color = if self.diagnostics.provider.is_some() {
                        GREEN
                    } else {
                        AMBER
                    };
                    ui.colored_label(color, self.diagnostics.label());
                    ui.weak("DATA SERVICE");
                    ui.separator();
                });
            });
        egui::CentralPanel::default().show(ctx, |ui| {
            ui.add_space(16.);
            ui.heading(self.page.title());
            ui.add_space(8.);
            ui.separator();
            ui.add_space(16.);
            match self.page {
                Page::Display => {
                    ui.label("Search users and inspect their relationships.");
                }
                Page::Scraper => {
                    ui.label("Collect snapshots and monitor queued work.");
                }
                Page::Settings => {
                    ui.heading("Data service");
                    ui.label(self.diagnostics.label());
                }
                Page::Datasets => {
                    if self.diagnostics.provider.is_none() {
                        ui.label("Connect a destination to preview snapshots.");
                    }
                }
            }
            content(self.page, ui);
            if self.page != Page::Settings && self.diagnostics.provider.is_none() {
                ui.add_space(12.);
                if ui.button("View connection settings").clicked() {
                    self.page = Page::Settings;
                }
            }
        });
    }
}
