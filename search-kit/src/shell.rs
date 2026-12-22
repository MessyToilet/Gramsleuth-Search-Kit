use eframe::egui::{self, Color32, Key, Modifiers};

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
    pub connecting: bool,
    pub provider: Option<String>,
    pub request_id: Option<String>,
}

impl Diagnostics {
    pub fn label(&self) -> &str {
        self.provider.as_deref().unwrap_or(if self.connecting {
            "Connecting"
        } else {
            "Disconnected"
        })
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

struct Rename {
    id: u64,
    text: String,
    focus: bool,
}

#[derive(Default)]
pub struct Shell {
    pub page: Page,
    pub searches: Vec<u64>,
    active: u64,
    next: u64,
    names: std::collections::HashMap<u64, String>,
    rename: Option<Rename>,
    pub diagnostics: Diagnostics,
}

impl Shell {
    fn new_search(&mut self) {
        self.next += 1;
        self.active = self.next;
        self.searches.push(self.active);
        self.page = Page::Display;
    }

    fn search_tab(&mut self, ui: &mut egui::Ui, id: u64) {
        if let Some(edit) = self.rename.as_mut().filter(|edit| edit.id == id) {
            let mut output = egui::TextEdit::singleline(&mut edit.text)
                .id_salt(("rename", id))
                .desired_width(150.)
                .char_limit(48)
                .show(ui);
            if edit.focus {
                use egui::text::{CCursor, CCursorRange};
                edit.focus = false;
                output.response.request_focus();
                output.state.cursor.set_char_range(Some(CCursorRange::two(
                    CCursor::new(0),
                    CCursor::new(edit.text.chars().count()),
                )));
                output.state.store(ui.ctx(), output.response.id);
                return;
            }
            let cancel = ui.input(|i| i.key_pressed(Key::Escape));
            if cancel || output.response.lost_focus() || ui.input(|i| i.key_pressed(Key::Enter)) {
                let name = edit.text.trim();
                if !cancel && !name.is_empty() {
                    self.names.insert(id, name.to_owned());
                }
                output.response.surrender_focus();
                self.rename = None;
                ui.ctx().request_repaint();
            }
            return;
        }
        let name = self
            .names
            .get(&id)
            .cloned()
            .unwrap_or_else(|| format!("Search {}", id + 1));
        let tab = ui
            .selectable_label(self.page == Page::Display && self.active == id, &name)
            .on_hover_text("Double-click or right-click to rename");
        if tab.clicked() {
            self.active = id;
            self.page = Page::Display;
        }
        if tab.double_clicked() || tab.secondary_clicked() {
            self.rename = Some(Rename {
                id,
                text: name,
                focus: true,
            });
            ui.ctx().request_repaint();
        }
    }

    pub fn show(&mut self, ctx: &egui::Context, service: &mut impl crate::Service) {
        self.diagnostics = service.diagnostics();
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
            ui.horizontal_top(|ui| {
                let width = (ui.available_width() - 300.).max(100.);
                ui.allocate_ui_with_layout(
                    egui::vec2(width, 22.),
                    egui::Layout::left_to_right(egui::Align::Center).with_main_wrap(true),
                    |ui| {
                        for id in self.searches.clone() {
                            ui.push_id(("search-tab", id), |ui| self.search_tab(ui, id));
                            if self.searches.len() > 1
                                && ui.small_button("x").on_hover_text("Close search").clicked()
                            {
                                self.searches.retain(|n| *n != id);
                                self.names.remove(&id);
                                if self.rename.as_ref().is_some_and(|r| r.id == id) {
                                    self.rename = None;
                                }
                                if self.active == id {
                                    self.active = *self.searches.last().unwrap();
                                }
                            }
                        }
                        if ui
                            .button("+")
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
                    },
                );
                if self.page == Page::Display {
                    // Inheriting the previous panel height here adds padding every frame.
                    ui.allocate_ui_with_layout(
                        egui::vec2(ui.available_width(), 22.),
                        egui::Layout::right_to_left(egui::Align::Center),
                        |ui| {
                            service.exports(self.active, ui);
                        },
                    );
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
            if self.page == Page::Datasets && self.diagnostics.provider.is_none() {
                ui.label("Connect a destination to preview snapshots.");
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
                |ui| match self.page {
                    Page::Settings => service.settings(ui),
                    Page::Scraper => service.scraper(ui),
                    Page::Datasets => service.datasets(ui),
                    Page::Display => service.display(self.active, ui),
                },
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

#[test]
fn export_buttons_stay_at_right_of_active_search() {
    #[derive(Default)]
    struct Probe {
        id: u64,
        buttons: Option<egui::Rect>,
        content: Option<egui::Rect>,
    }
    impl crate::Service for Probe {
        fn diagnostics(&self) -> Diagnostics {
            Diagnostics::default()
        }
        fn exports(&mut self, id: u64, ui: &mut egui::Ui) {
            self.id = id;
            let first = ui.button("Explore").rect;
            let _ = ui.button("Clear");
            let _ = ui.button("Save SQL");
            self.buttons = Some(first.union(ui.button("Save PNG").rect));
        }
        fn display(&mut self, id: u64, ui: &mut egui::Ui) {
            assert_eq!(id, self.id);
            self.content = Some(ui.available_rect_before_wrap());
        }
    }
    let ctx = egui::Context::default();
    let mut shell = Shell::default();
    let mut probe = Probe::default();
    for width in [960., 1440.] {
        for _ in 0..6 {
            shell.new_search();
        }
        let size = egui::vec2(width, 640.);
        let input = egui::RawInput {
            screen_rect: Some(egui::Rect::from_min_size(egui::Pos2::ZERO, size)),
            ..Default::default()
        };
        for _ in 0..120 {
            let _ = ctx.run(input.clone(), |ctx| shell.show(ctx, &mut probe));
        }
        let buttons = probe.buttons.unwrap();
        let content = probe.content.unwrap();
        assert!(
            buttons.right() <= width && buttons.right() >= width - 20.,
            "{buttons:?}"
        );
        assert!(
            buttons.bottom() < content.top() && content.height() > 450.,
            "{buttons:?} {content:?}"
        );
    }
}

#[test]
fn rename_search_by_double_click_or_right_click() {
    use egui::{Event, PointerButton, RawInput};
    struct Probe;
    impl crate::Service for Probe {
        fn diagnostics(&self) -> Diagnostics {
            Diagnostics::default()
        }
    }
    for (button, clicks) in [(PointerButton::Primary, 2), (PointerButton::Secondary, 1)] {
        let ctx = egui::Context::default();
        let mut shell = Shell::default();
        shell.searches.push(0);
        shell.new_search();
        let frame = |shell: &mut Shell, events| {
            let input = RawInput {
                events,
                screen_rect: Some(egui::Rect::from_min_size(
                    egui::Pos2::ZERO,
                    egui::vec2(960., 640.),
                )),
                ..Default::default()
            };
            let _ = ctx.run(input, |ctx| shell.show(ctx, &mut Probe));
        };
        let pos = egui::pos2(30., 18.);
        let press = |pressed| Event::PointerButton {
            pos,
            button,
            pressed,
            modifiers: Modifiers::NONE,
        };
        let key = |key| Event::Key {
            key,
            physical_key: None,
            pressed: true,
            repeat: false,
            modifiers: Modifiers::NONE,
        };
        frame(&mut shell, vec![]);
        for _ in 0..clicks {
            frame(&mut shell, vec![Event::PointerMoved(pos), press(true)]);
            frame(&mut shell, vec![press(false)]);
        }
        assert_eq!(shell.rename.as_ref().map(|r| r.id), Some(0), "{button:?}");
        frame(&mut shell, vec![]);
        frame(
            &mut shell,
            vec![Event::Text("Friends".into()), key(Key::Enter)],
        );
        assert_eq!(shell.names.get(&0).map(String::as_str), Some("Friends"));
        assert_eq!(shell.searches, vec![0, 1]);
        assert_eq!(shell.active, if clicks == 2 { 0 } else { 1 });
        frame(&mut shell, vec![]);
        frame(&mut shell, vec![press(true)]);
        frame(&mut shell, vec![press(false)]);
        if clicks == 2 {
            frame(&mut shell, vec![press(true)]);
            frame(&mut shell, vec![press(false)]);
        }
        frame(&mut shell, vec![]);
        frame(
            &mut shell,
            vec![Event::Text("Cancel".into()), key(Key::Escape)],
        );
        assert!(shell.rename.is_none());
        assert_eq!(shell.names[&0], "Friends");
    }
}
