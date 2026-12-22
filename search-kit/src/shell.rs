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
            Self::Display => "Search",
            Self::Scraper => "Scraper",
            Self::Settings => "Settings",
            Self::Datasets => "Datasets",
        }
    }
}

#[derive(Default)]
pub struct Shell {
    pub page: Page,
    pub searches: Vec<u64>,
    active: u64,
    next: u64,
    pub diagnostics: Diagnostics,
}

impl Shell {
    fn new_search(&mut self) {
        self.next += 1;
        self.active = self.next;
        self.searches.push(self.active);
        self.page = Page::Display;
    }

    pub fn show(
        &mut self,
        ctx: &egui::Context,
        diagnostics: Diagnostics,
        content: impl FnOnce(Page, u64, &mut egui::Ui),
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
        if self.searches.is_empty() {
            self.searches.push(0);
        }
        if ctx.input_mut(|i| i.consume_key(Modifiers::CTRL, Key::T)) {
            self.new_search();
        }
        egui::TopBottomPanel::top("tabs").show(ctx, |ui| {
            ui.add_space(6.);
            ui.horizontal_wrapped(|ui| {
                ui.label(RichText::new("GRAMSLEUTH").strong().color(AMBER));
                ui.separator();
                for id in self.searches.clone() {
                    if ui
                        .selectable_label(
                            self.page == Page::Display && self.active == id,
                            format!("Search {}", id + 1),
                        )
                        .clicked()
                    {
                        self.active = id;
                        self.page = Page::Display;
                    }
                    if self.searches.len() > 1
                        && ui.small_button("x").on_hover_text("Close search").clicked()
                    {
                        self.searches.retain(|n| *n != id);
                        if self.active == id {
                            self.active = *self.searches.last().unwrap();
                        }
                    }
                }
                if ui
                    .button("+ Search")
                    .on_hover_text("New search (Ctrl+T)")
                    .clicked()
                {
                    self.new_search();
                }
                ui.separator();
                for (page, key) in Page::ALL.into_iter().skip(1) {
                    ui.selectable_value(&mut self.page, page, page.title())
                        .on_hover_text(format!("Ctrl+{}", key.name()));
                }
            });
            ui.add_space(6.);
        });
        egui::TopBottomPanel::bottom("status").show(ctx, |ui| {
            ui.horizontal(|ui| {
                ui.colored_label(
                    if self.diagnostics.provider.is_some() {
                        GREEN
                    } else {
                        AMBER
                    },
                    self.diagnostics.label(),
                );
                if let Some(id) = &self.diagnostics.request_id {
                    ui.separator();
                    ui.monospace(id);
                }
            })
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
            ui.push_id(
                (
                    self.page.title(),
                    if self.page == Page::Display {
                        self.active
                    } else {
                        0
                    },
                ),
                |ui| content(self.page, self.active, ui),
            );
            if self.page != Page::Settings && self.diagnostics.provider.is_none() {
                ui.add_space(12.);
                if ui.button("View connection settings").clicked() {
                    self.page = Page::Settings;
                }
            }
        });
    }
}

#[test]
fn new_search_retains_prior_tab_and_gets_unique_id() {
    let mut shell = Shell::default();
    shell.searches.push(0);
    shell.page = Page::Settings;
    shell.new_search();
    assert_eq!(shell.page, Page::Display);
    assert_eq!(shell.active, 1);
    shell.searches.remove(0);
    shell.new_search();
    assert_eq!(shell.searches, vec![1, 2]);
}
