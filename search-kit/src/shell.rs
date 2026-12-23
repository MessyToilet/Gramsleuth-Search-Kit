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
    pub connecting: Option<String>,
    pub provider: Option<String>,
    pub request_id: Option<String>,
}

impl Diagnostics {
    pub fn label(&self) -> &str {
        self.provider
            .as_deref()
            .or(self.connecting.as_deref())
            .unwrap_or("Disconnected")
    }
}

#[derive(Default, Copy, Clone, Debug, PartialEq, Eq)]
pub enum Page {
    #[default]
    Display,
    Scraper,
    Settings,
    Datasets,
    Keybind,
}

impl Page {
    const ALL: [(Self, Key); 5] = [
        (Self::Display, Key::Num1),
        (Self::Scraper, Key::Num2),
        (Self::Settings, Key::Num3),
        (Self::Datasets, Key::Num4),
        (Self::Keybind, Key::Num5),
    ];

    fn title(self) -> &'static str {
        match self {
            Self::Display => "Search",
            Self::Scraper => "Scraper",
            Self::Settings => "Settings",
            Self::Datasets => "Datasets",
            Self::Keybind => "Keybind",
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
    marked: Vec<u64>,
    notice: Option<String>,
    cut_held: bool,
    pub diagnostics: Diagnostics,
}

impl Shell {
    fn open_search(&mut self, service: &mut impl crate::Service) {
        if self.page == Page::Display {
            if let Err(error) = service.selected_view(self.active, self.next + 1) {
                self.notice = Some(error);
                return;
            }
        }
        self.new_search();
    }
    fn new_search(&mut self) {
        self.marked.clear();
        self.next += 1;
        self.active = self.next;
        self.searches.push(self.active);
        self.page = Page::Display;
    }

    fn close_view(&mut self, id: u64, service: &mut impl crate::Service) {
        let Some(index) = self.searches.iter().position(|&v| v == id) else {
            return;
        };

        self.names.remove(&id);
        self.marked.retain(|&v| v != id);
        if self.rename.as_ref().is_some_and(|r| r.id == id) {
            self.rename = None;
        }
        if self.searches.len() == 1 {
            // Release the view and its workers, keeping only the tab identity.
            service.retain_searches(&[]);
            return;
        }
        self.searches.remove(index);
        if self.active == id {
            self.active = self.searches[index.min(self.searches.len() - 1)];
        }
    }
    fn copy_tabs(&mut self, service: &mut impl crate::Service, ids: Vec<u64>, name: String) {
        if let Err(error) = service.copy_views(&ids, self.next + 1) {
            self.notice = Some(error);
            return;
        }
        self.new_search();
        self.names.insert(self.active, name);
        if ids.len() > 1 {
            for id in ids {
                self.close_view(id, service);
            }
        }
    }
    fn search_tab(&mut self, ui: &mut egui::Ui, id: u64, service: &mut impl crate::Service) {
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
        let marked = self.marked.contains(&id);
        let tab = ui
            .selectable_label(
                self.page == Page::Display && self.active == id || marked,
                if marked {
                    format!("✓ {name}")
                } else {
                    name.clone()
                },
            )
            .on_hover_text(
                "Right-click for actions · Shift-click to select for merge · Middle-click to close",
            );
        let popup = tab.id.with("actions");
        if tab.middle_clicked() {
            self.close_view(id, service);
            ui.memory_mut(|m| m.close_popup());
            return;
        }
        if tab.clicked() && ui.input(|i| i.modifiers.shift) {
            if marked {
                self.marked.retain(|&v| v != id);
            } else {
                self.marked.push(id);
            }
            ui.memory_mut(|m| {
                if self.marked.len() > 1 && !marked {
                    m.open_popup(popup)
                } else {
                    m.close_popup()
                }
            });
        } else if tab.double_clicked() {
            ui.memory_mut(|m| m.close_popup());
            self.rename = Some(Rename {
                id,
                text: name.clone(),
                focus: true,
            });
            ui.ctx().request_repaint();
        } else if tab.clicked() {
            self.active = id;
            self.page = Page::Display;
            if !marked {
                self.marked.clear();
            }
            ui.memory_mut(|m| m.close_popup());
        } else if tab.secondary_clicked() {
            if !marked {
                self.marked.clear();
            }
            ui.memory_mut(|m| m.toggle_popup(popup));
        }
        egui::popup_below_widget(
            ui,
            popup,
            &tab,
            egui::PopupCloseBehavior::CloseOnClick,
            |ui| {
                ui.set_min_width(138.);
                if ui.button("Rename").clicked() {
                    self.rename = Some(Rename {
                        id,
                        text: name.clone(),
                        focus: true,
                    });
                }
                if ui.button("Duplicate").clicked() {
                    self.copy_tabs(service, vec![id], format!("{name} copy"));
                }
                if self.marked.len() > 1
                    && ui
                        .button(format!("Merge {} views", self.marked.len()))
                        .clicked()
                {
                    self.copy_tabs(service, self.marked.clone(), "Merged view".into());
                }
                if ui.button("Delete").clicked() {
                    self.close_view(id, service);
                }
            },
        );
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
        if ctx.input_mut(|i| {
            i.consume_key(Modifiers::CTRL, Key::T) || i.consume_key(Modifiers::CTRL, Key::N)
        }) {
            self.open_search(service);
        }
        // Windows translates both Ctrl+X chords into Cut before egui receives them.
        let cut = ctx.input(|i| {
            i.events.iter().find_map(|event| match event {
                egui::Event::Cut if i.modifiers.ctrl => Some(i.modifiers.shift),
                egui::Event::Key {
                    key: Key::X,
                    pressed: true,
                    repeat: false,
                    modifiers,
                    ..
                } if modifiers.ctrl => Some(modifiers.shift),
                _ => None,
            })
        });
        if ctx.input(|i| !i.modifiers.ctrl || i.key_released(Key::X)) {
            self.cut_held = false;
        }
        if let Some(view) = cut {
            if !self.cut_held
                && self.page == Page::Display
                && !ctx.wants_keyboard_input()
                && !ctx.memory(|m| m.any_popup_open())
            {
                if view {
                    self.close_view(self.active, service);
                } else {
                    service.remove_node(self.active);
                }
            }
            self.cut_held = true;
        }
        egui::TopBottomPanel::top("tabs").show(ctx, |ui| {
            ui.add_space(6.);
            ui.horizontal_top(|ui| {
                let reserved = if self.page == Page::Display {
                    560.
                } else {
                    320.
                };
                let width = (ui.available_width() - reserved).max(100.);
                ui.allocate_ui_with_layout(
                    egui::vec2(width, 22.),
                    egui::Layout::left_to_right(egui::Align::Center),
                    |ui| {
                        egui::ScrollArea::horizontal()
                            .id_salt("search tabs")
                            .stick_to_right(true)
                            .max_height(28.)
                            .show(ui, |ui| {
                                ui.horizontal(|ui| {
                                    for id in self.searches.clone() {
                                        ui.push_id(("search-tab", id), |ui| {
                                            self.search_tab(ui, id, service)
                                        });
                                        if self.searches.len() > 1
                                            && ui
                                                .small_button("x")
                                                .on_hover_text("Close search")
                                                .clicked()
                                        {
                                            self.close_view(id, service);
                                        }
                                    }
                                    if ui
                                        .button("+")
                                        .on_hover_text("New search (Ctrl+T)")
                                        .clicked()
                                    {
                                        self.open_search(service);
                                    }
                                });
                            });
                    },
                );
                {
                    // Inheriting the previous panel height here adds padding every frame.
                    ui.allocate_ui_with_layout(
                        egui::vec2(ui.available_width(), 22.),
                        egui::Layout::right_to_left(egui::Align::Center),
                        |ui| {
                            if self.page == Page::Display {
                                service.exports(self.active, ui);
                                ui.separator();
                            }
                            for (page, key) in Page::ALL.into_iter().skip(1).rev() {
                                ui.selectable_value(&mut self.page, page, page.title())
                                    .on_hover_text(format!("Ctrl+{}", key.name()));
                            }
                        },
                    );
                }
            });
            ui.add_space(6.);
        });
        if let Some(message) = self.notice.clone() {
            egui::Window::new("View actions")
                .collapsible(false)
                .resizable(false)
                .show(ctx, |ui| {
                    ui.label(message);
                    if ui.button("OK").clicked() {
                        self.notice = None;
                    }
                });
        }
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
                let graph = self.page == Page::Display && self.diagnostics.provider.is_some();
                if let Some(id) = &self.diagnostics.request_id {
                    ui.separator();
                    ui.monospace(id)
                        .on_hover_text("Connection request ID · sk-<process ID>-<request number>");
                }
                if graph {
                    ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                        service.graph_footer(self.active, ui)
                    });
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
                    Page::Keybind => keybinds(ui),
                    Page::Settings => service.settings(ui),
                    Page::Scraper => service.scraper(ui),
                    Page::Datasets => service.datasets(ui),
                    Page::Display => service.display(self.active, ui),
                },
            );
            if !matches!(self.page, Page::Settings | Page::Keybind)
                && self.diagnostics.provider.is_none()
            {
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
fn cut_shortcuts_and_tab_actions() {
    #[derive(Default)]
    struct Probe(Vec<u64>, bool);
    impl crate::Service for Probe {
        fn diagnostics(&self) -> Diagnostics {
            Diagnostics::default()
        }
        fn retain_searches(&mut self, ids: &[u64]) {
            self.1 = ids.is_empty();
        }
        fn remove_node(&mut self, id: u64) {
            self.0.push(id);
        }
    }
    let mut shell = Shell::default();
    let mut service = Probe::default();
    let ctx = egui::Context::default();
    let frame = |shell: &mut Shell, service: &mut Probe, modifiers, events| {
        let input = egui::RawInput {
            modifiers,
            events,
            ..Default::default()
        };
        let _ = ctx.run(input, |ctx| shell.show(ctx, service));
    };
    shell.new_search();
    shell.copy_tabs(&mut service, vec![1], "copy".into());
    assert_eq!(shell.searches, [1, 2]);
    frame(
        &mut shell,
        &mut service,
        Modifiers::CTRL,
        vec![egui::Event::Cut],
    );
    assert_eq!(service.0, [2]);
    frame(&mut shell, &mut service, Modifiers::NONE, vec![]);
    for _ in 0..2 {
        frame(
            &mut shell,
            &mut service,
            Modifiers::CTRL | Modifiers::SHIFT,
            vec![egui::Event::Cut],
        );
    }
    assert_eq!(shell.searches, [1]);
    shell.new_search();
    shell.copy_tabs(&mut service, vec![1, 3], "merged".into());
    assert_eq!(shell.searches, [4]);
    shell.close_view(4, &mut service);
    assert_eq!(shell.searches, [4]);
    assert_eq!(shell.next, 4);
    assert!(!shell.names.contains_key(&4));
    assert!(service.1);
    shell.rename = Some(Rename {
        id: 4,
        text: "Test".into(),
        focus: true,
    });
    frame(&mut shell, &mut service, Modifiers::NONE, vec![]);
    frame(
        &mut shell,
        &mut service,
        Modifiers::CTRL,
        vec![egui::Event::Cut],
    );
    assert_eq!(service.0, [2]);
}

#[test]
fn export_buttons_follow_admin_tabs() {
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
    for key in [Key::Num5, Key::N, Key::T] {
        let input = egui::RawInput {
            modifiers: Modifiers::CTRL,
            events: vec![egui::Event::Key {
                key,
                physical_key: Some(key),
                pressed: true,
                repeat: false,
                modifiers: Modifiers::CTRL,
            }],
            ..Default::default()
        };
        let _ = ctx.run(input, |ctx| shell.show(ctx, &mut probe));
        assert_eq!(
            shell.page,
            if key == Key::Num5 {
                Page::Keybind
            } else {
                Page::Display
            }
        );
    }
    assert_eq!(shell.searches.len(), 3);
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
fn double_click_renames_and_right_click_opens_actions() {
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
        if clicks == 1 {
            assert!(shell.rename.is_none());
            assert!(ctx.memory(|m| m.any_popup_open()));
            assert_eq!(shell.active, 1);
            continue;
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

pub(crate) fn vim(ctx: &egui::Context) -> bool {
    ctx.data_mut(|d| d.get_temp(egui::Id::new("vim movement")).unwrap_or(false))
}
fn keybinds(ui: &mut egui::Ui) {
    egui::ScrollArea::vertical().show(ui,|ui|{
 ui.heading("Keybind");
 let mut enabled=vim(ui.ctx());
 if ui.checkbox(&mut enabled,"Use Vim movement keys (H J K L) instead of arrows").changed(){
 ui.ctx().data_mut(|d|d.insert_temp(egui::Id::new("vim movement"),enabled));
 }
 ui.weak("Applies to all graph views for this session. Graph controls are inactive while typing.");
 let movement=if enabled{"H / J / K / L"}else{"← / ↓ / ↑ / →"};
 for (section,rows) in [
 ("Graph", &[ (movement,"Pan left, down, up, right"),("Ctrl+F","Center selection"),("Ctrl+Shift+F","Center selection at 100% zoom"),("R / Shift+R","Rotate around selection centroid or graph center"),("Ctrl+G","Open Graph Style"),("Ctrl+R / Ctrl+S","Open Relationship / Set Operations"),("Ctrl+L / Ctrl+I","Open Labels / Interconnection"),("↑ / ↓ or Vim K / J","Move through menu options"),("Enter / Escape","Apply selection / dismiss menu"),("Shift + + / Shift + -","Zoom in / out"),("Drag / Scroll","Pan / zoom at pointer")][..]),
 ("Search and tabs",&[("Space","Focus search"),("↑ / ↓","Navigate matches in search"),("Enter","Expand match or confirm tab name"),("Escape","Deselect targets, cancel rename or dismiss menu"),("Double-click","Rename a search tab"),("Ctrl+N / Ctrl+T","New graph with selected nodes pinned")][..]),
 ("Interactions",&[("Shift-click node","Add or remove a node from the selection"),("Click node","Select only this node"),("Shift+Space","Pause or resume simulation"),("Ctrl+P","Pin or unpin all selected accounts"),("Ctrl+X","Remove selected nodes from this view only"),("Ctrl+Shift+X","Close view or clear the last view"),("Middle-click tab","Close view"),("Left-click tab","Switch view"),("Right-click tab","Rename, Duplicate or Delete"),("Shift-click tabs","Select views, then choose Merge to replace them with one graph")][..]),
 ("Application",&[("Ctrl+1","Active search"),("Ctrl+2","Scraper"),("Ctrl+3","Settings"),("Ctrl+4","Datasets"),("Ctrl+5","Keybind"),("Ctrl+Q","Quit")][..])
 ]{
 ui.add_space(12.);
 ui.strong(section);
 ui.separator();
 egui::Grid::new(section).min_col_width(210.).spacing([20.,7.]).striped(true).show(ui,|ui|{
 for &(keys,action) in rows{ui.monospace(keys);ui.label(action);ui.end_row();}
 });
 }
 });
}
