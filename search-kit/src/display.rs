//! Session-local Display. Each read owns its reply channel, so replacing a
//! request also discards completed replies that the frame loop hasn't read.
mod graph;
mod scope;
use eframe::egui::{self, Key, Modifiers, Ui};
use search_kit::api::{Client, Direction, Page, Pagination, Pending, Response, User};
use std::time::Duration;
use tokio::runtime::Handle;

#[derive(Default)]
struct Results {
    pending: Option<Pending<Page<User>>>,
    page: Option<Page<User>>,
    error: Option<String>,
    cursor: usize,
}

impl Results {
    fn read(
        &mut self,
        ctx: &egui::Context,
        runtime: &Handle,
        request: impl std::future::Future<Output = Response<Page<User>>> + Send + 'static,
    ) {
        let ctx = ctx.clone();
        *self = Self {
            pending: Some(Pending::spawn(runtime, request, move || {
                ctx.request_repaint()
            })),
            ..Default::default()
        };
    }

    fn poll(&mut self) {
        if let Some(reply) = self.pending.as_mut().and_then(Pending::try_take) {
            self.pending = None;
            match reply {
                Ok(reply) => self.page = Some(reply.data),
                Err(e) => self.error = Some(e.to_string()),
            }
        }
    }

    fn key(&mut self, key: Key) -> Option<User> {
        let items = &self.page.as_ref()?.items;
        if items.is_empty() {
            return None;
        }
        match key {
            Key::ArrowDown => self.cursor = (self.cursor + 1) % items.len(),
            Key::ArrowUp => self.cursor = (self.cursor + items.len() - 1) % items.len(),
            Key::Enter => return items.get(self.cursor).cloned(),
            _ => {}
        }
        None
    }

    fn show(&mut self, ui: &mut Ui, scroll: bool) -> (Option<User>, Option<u64>) {
        let mut selected = None;
        let mut offset = None;
        if self.pending.is_some() {
            ui.spinner();
        }
        if let Some(error) = &self.error {
            ui.colored_label(ui.visuals().error_fg_color, error);
        }
        if let Some(page) = &self.page {
            ui.horizontal(|ui| {
                let step = u64::from(page.limit);
                if ui
                    .add_enabled(page.offset > 0, egui::Button::new("Previous"))
                    .clicked()
                {
                    offset = Some(page.offset.saturating_sub(step));
                }
                if page.items.is_empty() {
                    ui.weak("No results");
                } else {
                    ui.label(format!(
                        "{}–{}",
                        page.offset.saturating_add(1),
                        page.offset.saturating_add(page.items.len() as u64)
                    ));
                }
                if ui
                    .add_enabled(page.has_more, egui::Button::new("Next"))
                    .clicked()
                {
                    offset = Some(page.offset.saturating_add(step));
                }
            });
            egui::ScrollArea::vertical()
                .id_salt(("rows", page.offset))
                .show(ui, |ui| {
                    for (i, user) in page.items.iter().enumerate() {
                        let row = ui.selectable_label(
                            i == self.cursor,
                            format!("{}\n{}", identity(user), user.id),
                        );
                        if i == self.cursor && scroll {
                            row.scroll_to_me(None);
                        }
                        if row.clicked() {
                            self.cursor = i;
                            selected = Some(user.clone());
                        }
                    }
                });
        }
        (selected, offset)
    }
}

fn identity(user: &User) -> String {
    let mut label = match (&user.username, &user.name) {
        (Some(handle), Some(name)) => format!("@{handle}  ·  {name}"),
        (Some(handle), None) => format!("@{handle}"),
        (None, Some(name)) => name.clone(),
        (None, None) => "Unknown name".into(),
    };
    // egui renders outlines without emoji presentation selectors.
    label.retain(|c| !matches!(c, '\u{fe0e}' | '\u{fe0f}'));
    label
}

#[derive(Default)]
pub struct Display {
    query: String,
    keep_focus: bool,
    hits: Results,
    selected: Option<User>,
    direction: Option<Direction>,
    related: Results,
    graph: graph::Graph,
    exports: graph::Exports,
    scope: scope::Scope,
}

impl Display {
    fn search(
        &mut self,
        ctx: &egui::Context,
        client: &Client,
        runtime: &Handle,
        offset: u64,
        debounce: bool,
    ) {
        self.scope.changes = Default::default();
        self.selected = None;
        self.related = Results::default();
        self.direction = None;
        let query = self.query.trim().to_owned();
        if query.is_empty() || query == "@" {
            self.hits = Results::default();
            return;
        }
        let client = client.clone();
        self.hits.read(ctx, runtime, async move {
            if debounce {
                tokio::time::sleep(Duration::from_millis(180)).await;
            }
            client
                .search(&query, Pagination { limit: 12, offset })
                .await
        });
    }

    fn inspect(&mut self, user: User) {
        self.scope.changes = Default::default();
        if self.scope.comparison.is_none() {
            self.graph.add(&user, None);
        }
        self.selected = Some(user);
        self.related = Results::default();
        self.direction = None;
    }

    fn inspector(&mut self, ui: &mut Ui, client: &Client, runtime: &Handle) {
        let Some(user) = &self.selected else {
            ui.weak("Choose a user to inspect.");
            return;
        };
        ui.heading(identity(user));
        ui.monospace(&user.id);
        ui.small(format!(
            "First seen {}  ·  Last seen {}",
            user.first_seen_at, user.last_seen_at
        ));
        if self.scope.comparison.is_some() {
            ui.weak("Choose Explore to browse relationships for this account.");
            return;
        }
        let mut load = None;
        ui.horizontal(|ui| {
            for (label, direction) in [
                ("Followers", Direction::Incoming),
                ("Following", Direction::Outgoing),
            ] {
                if ui
                    .selectable_label(self.direction == Some(direction), label)
                    .clicked()
                {
                    load = Some((direction, 0));
                }
            }
        });
        if ui.button("Latest follower changes").clicked() {
            self.direction = None;
            self.related = Results::default();
            self.scope
                .changes
                .load(ui.ctx(), runtime, client.clone(), user.id.clone());
        }
        if load.is_some() {
            self.scope.changes = Default::default();
        } else if let Some(choice) = self.scope.changes.show(ui) {
            self.inspect(choice);
            return;
        }
        let reading = self.related.pending.is_some();
        self.related.poll();
        if reading {
            if let (Some(direction), Some(page)) = (self.direction, &self.related.page) {
                self.graph.expand(user, direction, &page.items);
                ui.ctx().request_repaint();
            }
        }
        let (choice, offset) = self.related.show(ui, false);
        if let Some(choice) = choice {
            self.inspect(choice);
            return;
        }
        if let Some((direction, offset)) = load.or(self.direction.zip(offset)) {
            self.direction = Some(direction);
            let id = user.id.clone();
            let client = client.clone();
            let at = self.scope.at;
            self.related.read(ui.ctx(), runtime, async move {
                client
                    .relationships(&id, direction, at, Pagination { limit: 25, offset })
                    .await
            });
        }
    }

    pub fn show(&mut self, ui: &mut Ui, client: &Client, runtime: &Handle) {
        ui.add_space(8.);
        self.scope_controls(ui, client, runtime);
        let comparing = self.scope.comparison.is_some();
        ui.add_enabled_ui(!comparing, |ui| self.search_bar(ui, client, runtime));
        ui.separator();
        let scope = self
            .scope
            .export_scope()
            .filter(|_| self.related.pending.is_none() && self.hits.pending.is_none());
        if let Some(choice) = self.graph.show(
            ui,
            runtime,
            self.selected.as_ref(),
            &mut self.exports,
            scope,
        ) {
            self.inspect(choice);
        }
        ui.columns(2, |cols| {
            if comparing {
                self.comparison_rows(&mut cols[0], client, runtime);
            } else {
                cols[0].strong("Matches");
                let (choice, offset) = self.hits.show(&mut cols[0], self.keep_focus);
                if let Some(user) = choice {
                    self.inspect(user);
                }
                if let Some(offset) = offset {
                    self.search(cols[0].ctx(), client, runtime, offset, false);
                }
            }
            self.inspector(&mut cols[1], client, runtime);
        });
    }

    fn search_bar(&mut self, ui: &mut Ui, client: &Client, runtime: &Handle) {
        if !ui.is_enabled() {
            ui.weak("Choose Explore to return to search.");
            return;
        }
        let field = ui.make_persistent_id("user search");
        // egui can move focus to a row before the text field has locked
        // vertical arrows on its first focused frame.
        if self.keep_focus
            && !ui.input(|i| {
                i.pointer.any_pressed() || i.key_pressed(Key::Tab) || i.key_pressed(Key::Escape)
            })
        {
            ui.memory_mut(|m| m.request_focus(field));
        }
        let focused = ui.memory(|m| m.has_focus(field));
        let available = !ui.ctx().wants_keyboard_input();
        let key = ui.input_mut(|i| {
            if !focused && available && i.consume_key(Modifiers::NONE, Key::Space) {
                return Some(Key::Space);
            }
            [Key::ArrowUp, Key::ArrowDown, Key::Enter]
                .into_iter()
                .find(|k| focused && i.consume_key(Modifiers::NONE, *k))
        });
        self.keep_focus = matches!(key, Some(Key::ArrowUp | Key::ArrowDown));
        let mut refresh = false;
        let mut changed = false;
        ui.horizontal(|ui| {
            let input = ui.add(
                egui::TextEdit::singleline(&mut self.query)
                    .id(field)
                    .desired_width((ui.available_width() - 150.).max(120.))
                    .hint_text("@username, permanent ID or name prefix"),
            );
            if key == Some(Key::Space) {
                input.request_focus();
            }
            changed = input.changed();
            if ui.button("Search").clicked() {
                refresh = true;
            }
            if ui.button("Clear").clicked() {
                *self = Self::default();
                input.request_focus();
            }
        });
        ui.weak("Space to search    ↑ ↓ to navigate    Enter to inspect");
        if changed || refresh {
            self.search(ui.ctx(), client, runtime, 0, !refresh);
        }
        self.hits.poll();
        if let Some(user) = key.and_then(|k| self.hits.key(k)) {
            self.inspect(user);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use search_kit::{
        api::{Reply, Snapshot},
        local::Launch,
    };
    pub(super) fn page(ids: &[&str]) -> Page<User> {
        Page {
            items: ids
                .iter()
                .map(|id| User {
                    id: id.to_string(),
                    username: None,
                    name: Some("Sam".into()),
                    metadata: None,
                    first_seen_at: 1,
                    last_seen_at: 2,
                    updated_at: 2,
                })
                .collect(),
            offset: 0,
            limit: 12,
            has_more: false,
        }
    }
    #[tokio::test]
    async fn keyboard_distinguishes_same_name_and_handles_empty_results() {
        let ctx = egui::Context::default();
        let mut display = Display::default();
        display.hits.page = Some(page(&["123", "456"]));
        let client = Client::new("http://127.0.0.1:1", None, Duration::from_secs(1)).unwrap();
        for key in [Key::Space, Key::ArrowDown, Key::Enter] {
            let input = egui::RawInput {
                events: vec![egui::Event::Key {
                    key,
                    physical_key: None,
                    pressed: true,
                    repeat: false,
                    modifiers: Modifiers::NONE,
                }],
                ..Default::default()
            };
            let _ = ctx.run(input, |ctx| {
                egui::CentralPanel::default()
                    .show(ctx, |ui| display.show(ui, &client, &Handle::current()));
            });
        }
        assert_eq!(display.selected.unwrap().id, "456");
        display.hits.page = Some(page(&[]));
        assert!(display.hits.key(Key::ArrowUp).is_none());
        assert!(display.hits.key(Key::Enter).is_none());
    }

    #[tokio::test]
    async fn new_read_discards_already_buffered_page() {
        let mut hits = Results::default();
        let ctx = egui::Context::default();
        for id in ["1", "2"] {
            hits.read(&ctx, &Handle::current(), async move {
                Ok(Reply {
                    request_id: id.into(),
                    data: page(&[id]),
                })
            });
            tokio::task::yield_now().await;
        }
        hits.poll();
        assert_eq!(hits.key(Key::Enter).unwrap().id, "2");
    }

    #[tokio::test]
    #[ignore = "requires Node and built backend"]
    async fn live_ranked_search_and_relationships() {
        let dir = tempfile::tempdir().unwrap();
        let local = Launch::development(dir.path().join("search.sqlite"))
            .start()
            .await
            .unwrap()
            .data;
        let client = &local.client;
        let snapshot: Snapshot = serde_json::from_str(include_str!(
            "../../backend/examples/compatibility/initial.json"
        ))
        .unwrap();
        client.import_snapshot(&snapshot).await.unwrap();
        let ctx = egui::Context::default();
        let mut display = Display::default();
        for (query, count) in [
            ("Person", 2),
            ("@person_b", 1),
            ("12345678901234567890", 1),
            ("missing", 0),
        ] {
            display.query = "superseded".into();
            display.search(&ctx, client, &Handle::current(), 0, true);
            display.query = query.into();
            display.search(&ctx, client, &Handle::current(), 0, false);
            tokio::time::timeout(Duration::from_secs(5), async {
                while display.hits.pending.is_some() {
                    display.hits.poll();
                    tokio::time::sleep(Duration::from_millis(5)).await;
                }
            })
            .await
            .unwrap();
            assert_eq!(display.hits.page.as_ref().unwrap().items.len(), count);
        }
        for (direction, offset, id, more) in [
            (Direction::Outgoing, 0, "22222222222222222222", true),
            (Direction::Outgoing, 1, "33333333333333333333", false),
            (Direction::Incoming, 0, "33333333333333333333", false),
        ] {
            let data = client
                .relationships(
                    &snapshot.subject.id,
                    direction,
                    None,
                    Pagination { limit: 1, offset },
                )
                .await
                .unwrap()
                .data;
            assert_eq!(data.items[0].id, id);
            assert_eq!(data.has_more, more);
        }
        local.stop().await.unwrap();
    }
}
