use super::{identity, Display, Results};
use eframe::egui::{self, Ui};
use search_kit::api::{
    Client, Direction, FollowerChanges, GraphPage, GraphQuery, Operation, Pagination, Pending, User,
};
use tokio::runtime::Handle;

// Same limit as the SQLite and PostgreSQL graph repositories.
const MAX_PINS: usize = 20;

#[derive(Default)]
pub(super) struct Scope {
    input: String,
    pub(super) at: Option<u64>,
    pub(super) roots: Vec<User>,
    incoming: bool,
    pub(super) comparison: Option<Operation>,
    pending: Option<Pending<GraphPage>>,
    rows: Results,
    pub(super) changes: Changes,
}

#[derive(Default)]
pub(super) struct Changes {
    pending: Option<Pending<FollowerChanges>>,
    result: Option<Result<FollowerChanges, String>>,
}

impl Changes {
    pub(super) fn load(
        &mut self,
        ctx: &egui::Context,
        runtime: &Handle,
        client: Client,
        id: String,
    ) {
        let ctx = ctx.clone();
        self.result = None;
        self.pending = Some(Pending::spawn(
            runtime,
            async move { client.changes(&id).await },
            move || ctx.request_repaint(),
        ));
    }

    pub(super) fn show(&mut self, ui: &mut Ui) -> Option<User> {
        if let Some(reply) = self.pending.as_mut().and_then(Pending::try_take) {
            self.pending = None;
            self.result = Some(reply.map(|r| r.data).map_err(|e| e.to_string()));
        }
        if self.pending.is_some() {
            ui.spinner();
        }
        let data = match self.result.as_ref()? {
            Ok(data) => data,
            Err(msg) => {
                ui.colored_label(ui.visuals().error_fg_color, msg);
                return None;
            }
        };
        let mut choice = None;
        match (data.previous_snapshot_at, data.current_snapshot_at) {
            (Some(from), Some(to)) => {
                ui.small(format!("Latest snapshots {from} to {to} (Unix ms)"));
            }
            _ => {
                ui.weak("Fewer than two snapshots available.");
            }
        }
        egui::ScrollArea::vertical()
            .id_salt("changes")
            .show(ui, |ui| {
                for (label, users) in [("Gained", &data.followed_by), ("Lost", &data.unfollowed_by)]
                {
                    ui.strong(format!("{label} ({})", users.len()));
                    for user in users {
                        if ui
                            .link(format!("{}  {}", identity(user), user.id))
                            .clicked()
                        {
                            choice = Some(user.clone());
                        }
                    }
                }
            });
        choice
    }
}

fn timestamp(input: &str) -> Option<u64> {
    input
        .trim()
        .parse()
        .ok()
        .filter(|n| *n <= 9_007_199_254_740_991)
}

impl Scope {
    fn can_pin(&self, user: &User) -> bool {
        self.roots.len() < MAX_PINS && !self.roots.iter().any(|root| root.id == user.id)
    }

    pub(super) fn export_scope(&self) -> Option<String> {
        if self.pending.is_some() || self.changes.pending.is_some() {
            return None;
        }
        if let Some(op) = self.comparison {
            let offset = self.rows.page.as_ref()?.offset;
            let direction = if self.incoming {
                "incoming"
            } else {
                "outgoing"
            };
            let subjects = self
                .roots
                .iter()
                .map(|u| u.id.as_str())
                .collect::<Vec<_>>()
                .join(", ");
            return Some(format!("{op:?} {direction} [{subjects}] offset {offset}"));
        }
        Some(match self.at {
            Some(at) => format!("Exploration as of {at} ms"),
            None => "Current exploration".into(),
        })
    }

    fn query(&self, offset: u64) -> Option<GraphQuery> {
        Some(GraphQuery {
            subject_ids: self.roots.iter().map(|u| u.id.clone()).collect(),
            direction: if self.incoming {
                Direction::Incoming
            } else {
                Direction::Outgoing
            },
            operation: self.comparison?,
            page: Pagination { limit: 25, offset },
        })
    }
}

impl Display {
    pub(super) fn explore(&mut self, at: Option<u64>) {
        self.scope.at = at;
        self.scope.comparison = None;
        self.scope.pending = None;
        self.scope.rows = Results::default();
        self.scope.changes = Changes::default();
        self.graph = self.graph.empty_view();
        self.direction = None;
        self.related = Default::default();
        if let Some(user) = &self.selected {
            self.graph.add(user, None);
        }
    }

    fn compare(
        &mut self,
        ctx: &egui::Context,
        client: &Client,
        runtime: &Handle,
        operation: Operation,
        offset: u64,
    ) {
        self.selected = None;
        self.explore(None);
        self.hits = Results::default();
        self.keep_focus = false;
        self.scope.comparison = Some(operation);
        let query = self.scope.query(offset).unwrap();
        let client = client.clone();
        let ctx = ctx.clone();
        self.scope.pending = Some(Pending::spawn(
            runtime,
            async move { client.graph_view(&query).await },
            move || ctx.request_repaint(),
        ));
    }

    fn poll_comparison(&mut self) {
        if let Some(reply) = self.scope.pending.as_mut().and_then(Pending::try_take) {
            self.scope.pending = None;
            match reply {
                Ok(reply) => {
                    self.graph.set_page(&self.scope.roots, &reply.data);
                    self.scope.rows.page = Some(reply.data.page);
                }
                Err(e) => self.scope.rows.error = Some(e.to_string()),
            }
        }
    }

    pub(super) fn comparison_rows(&mut self, ui: &mut Ui, client: &Client, runtime: &Handle) {
        if let Some(op) = self.scope.comparison {
            ui.strong(format!("{op:?} · current page"));
            if self.scope.pending.is_some() {
                ui.spinner();
            }
            let (choice, offset) = self.scope.rows.show(ui, false);
            if let Some(choice) = choice {
                self.inspect(choice);
            }
            if let Some(offset) = offset {
                self.compare(ui.ctx(), client, runtime, op, offset);
            }
        }
    }

    pub(super) fn scope_controls(&mut self, ui: &mut Ui, client: &Client, runtime: &Handle) {
        let mut pins_changed = false;
        ui.horizontal_wrapped(|ui| {
            if ui
                .add_enabled(
                    self.selected.is_some() && self.scope.comparison.is_none(),
                    egui::Button::new("Refresh relationships"),
                )
                .clicked()
            {
                self.refresh_relationships();
            }
            ui.add(
                egui::TextEdit::singleline(&mut self.scope.input)
                    .desired_width(130.)
                    .hint_text("Unix milliseconds"),
            );
            let at = timestamp(&self.scope.input);
            if ui
                .add_enabled(at.is_some(), egui::Button::new("Apply time"))
                .clicked()
            {
                self.explore(at);
            }
            if let Some(at) = self.scope.at {
                ui.label(format!("As of {at} ms"));
            } else {
                ui.label("Current relationships");
            }
            if let Some(user) = &self.selected {
                if ui
                    .add_enabled(
                        self.scope.can_pin(user),
                        egui::Button::new("Pin for comparison"),
                    )
                    .clicked()
                {
                    self.scope.roots.push(user.clone());
                    pins_changed = true;
                }
            }
        });
        if !self.scope.roots.is_empty() {
            let mut remove = None;
            egui::ScrollArea::horizontal()
                .id_salt("comparison pins")
                .stick_to_right(true)
                .show(ui, |ui| {
                    ui.horizontal(|ui| {
                        for (i, user) in self.scope.roots.iter().enumerate() {
                            let name = user
                                .username
                                .as_ref()
                                .map(|s| format!("@{s}"))
                                .unwrap_or_else(|| user.id.clone());
                            if ui
                                .button(format!("{}. {name} ×", i + 1))
                                .on_hover_text(format!("Remove {} ({})", identity(user), user.id))
                                .clicked()
                            {
                                remove = Some(i);
                            }
                        }
                    });
                });
            if let Some(i) = remove {
                self.scope.roots.remove(i);
                pins_changed = true;
                if self.scope.roots.len() < 2 && self.scope.comparison.is_some() {
                    self.explore(None);
                }
            }
            ui.horizontal_wrapped(|ui| {
                ui.label(format!("Pinned {}/{MAX_PINS}", self.scope.roots.len()));
                if self.scope.roots.len() >= 2 {
                    let changed = ui
                        .selectable_value(&mut self.scope.incoming, true, "Followers")
                        .changed()
                        | ui.selectable_value(&mut self.scope.incoming, false, "Following")
                            .changed();
                    let mut next = if changed || pins_changed {
                        self.scope.comparison
                    } else {
                        None
                    };
                    for (op, label) in [
                        (Operation::Union, "Union"),
                        (Operation::Intersection, "Intersection"),
                        (Operation::Difference, "First minus rest"),
                    ] {
                        if ui
                            .selectable_label(self.scope.comparison == Some(op), label)
                            .clicked()
                        {
                            next = Some(op);
                        }
                    }
                    if let Some(op) = next {
                        self.compare(ui.ctx(), client, runtime, op, 0);
                    }
                } else {
                    ui.weak("Pin another account to compare current lists.");
                }
            });
        }
        self.poll_comparison();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use search_kit::{api::Snapshot, local::Launch};
    use serde_json::{to_value, Value};

    #[tokio::test]
    async fn comparison_results_follow_sidebar_before_and_after_selection() {
        use super::super::{tests::page, Sidebar};
        let client = Client::new(
            "http://127.0.0.1:1",
            None,
            std::time::Duration::from_secs(1),
        )
        .unwrap();
        let mut view = Display::default();
        view.scope.roots = page(&["1", "2"]).items;
        view.scope.comparison = Some(Operation::Intersection);
        view.scope.rows.page = Some(page(&["34567"]));
        let ctx = egui::Context::default();
        for selected in [false, true] {
            if selected {
                view.inspect(page(&["34567"]).items.remove(0));
            }
            for side in [Sidebar::Right, Sidebar::Left, Sidebar::Hidden] {
                view.sidebar = side;
                let input = egui::RawInput {
                    screen_rect: Some(egui::Rect::from_min_size(
                        egui::Pos2::ZERO,
                        egui::vec2(1200., 780.),
                    )),
                    ..Default::default()
                };
                let out = ctx.run(input, |ctx| {
                    egui::CentralPanel::default()
                        .show(ctx, |ui| view.show(ui, &client, &Handle::current()));
                });
                let row = out.shapes.iter().find_map(|shape| match &shape.shape {
                    egui::Shape::Text(t) if t.galley.text().contains("Sam\n34567") => Some(t.pos.x),
                    _ => None,
                });
                match side {
                    Sidebar::Left => assert!(row.unwrap() < 400.),
                    Sidebar::Right => assert!(row.unwrap() > 800.),
                    Sidebar::Hidden => assert!(row.is_none()),
                }
            }
        }
    }

    #[test]
    fn pin_limit_and_uniqueness() {
        let mut scope = Scope::default();
        for id in 1..=MAX_PINS {
            let user = super::super::tests::page(&[&id.to_string()])
                .items
                .remove(0);
            assert!(scope.can_pin(&user));
            scope.roots.push(user.clone());
            assert!(!scope.can_pin(&user));
        }
        assert!(!scope.can_pin(&super::super::tests::page(&["21"]).items[0]));
    }

    #[tokio::test]
    #[ignore = "requires Node and built backend"]
    async fn three_target_comparison_in_both_directions() {
        use search_kit::api::SnapshotUser;
        let dir = tempfile::tempdir().unwrap();
        let local = Launch::development(dir.path().join("pins.sqlite"))
            .start()
            .await
            .unwrap()
            .data;
        let mut snapshot: Snapshot = serde_json::from_str(include_str!(
            "../../../backend/examples/compatibility/initial.json"
        ))
        .unwrap();
        let profile = |id: &str| SnapshotUser {
            id: id.into(),
            username: None,
            name: None,
        };
        for (id, ids) in [
            ("1", vec!["10", "11", "12", "13"]),
            ("2", vec!["10", "11"]),
            ("3", vec!["10", "12", "14"]),
        ] {
            snapshot.subject = profile(id);
            snapshot.import_id = format!("pins-{id}");
            snapshot.snapshot_at += 1;
            snapshot.following.users = ids.into_iter().map(profile).collect();
            snapshot.followers.users = snapshot.following.users.clone();
            local.client.import_snapshot(&snapshot).await.unwrap();
        }
        let mut scope = Scope {
            roots: super::super::tests::page(&["1", "2", "3"]).items,
            ..Default::default()
        };
        for incoming in [true, false] {
            scope.incoming = incoming;
            for (op, expected) in [
                (Operation::Union, vec!["10", "11", "12", "13", "14"]),
                (Operation::Intersection, vec!["10"]),
                (Operation::Difference, vec!["13"]),
            ] {
                scope.comparison = Some(op);
                let result = local
                    .client
                    .graph_view(&scope.query(0).unwrap())
                    .await
                    .unwrap()
                    .data;
                let mut ids: Vec<_> = result.page.items.iter().map(|u| u.id.as_str()).collect();
                ids.sort_unstable();
                assert_eq!(ids, expected);
            }
        }
        local.stop().await.unwrap();
    }

    #[test]
    fn logical_operators_preserve_order_and_direction() {
        let mut scope = Scope {
            roots: super::super::tests::page(&["930", "1"]).items,
            ..Default::default()
        };
        for (op, label) in [
            (Operation::Union, "union"),
            (Operation::Intersection, "intersection"),
            (Operation::Difference, "difference"),
        ] {
            scope.comparison = Some(op);
            for incoming in [false, true] {
                scope.incoming = incoming;
                let q = to_value(scope.query(25).unwrap()).unwrap();
                assert_eq!(q["operation"], label);
                assert_eq!(
                    q["direction"],
                    if incoming { "incoming" } else { "outgoing" }
                );
                assert_eq!(q["subjectIds"], serde_json::json!(["930", "1"]));
                assert_eq!(q["offset"], 25);
            }
        }
        assert_eq!(timestamp("0"), Some(0));
        for invalid in ["-1", "9007199254740992", "x", ""] {
            assert_eq!(timestamp(invalid), None);
        }
    }

    #[tokio::test]
    #[ignore = "requires Node and built backend"]
    async fn live_scopes_and_logical_operators() {
        let dir = tempfile::tempdir().unwrap();
        let local = Launch::development(dir.path().join("scopes.sqlite"))
            .start()
            .await
            .unwrap()
            .data;
        let client = &local.client;
        let scenario: Vec<Value> = serde_json::from_str(include_str!(
            "../../../backend/examples/compatibility/scenario.json"
        ))
        .unwrap();
        let (a, b) = ("12345678901234567890", "33333333333333333333");
        let full = Pagination {
            limit: 50,
            offset: 0,
        };
        for (raw, check) in [
            (
                include_str!("../../../backend/examples/compatibility/initial.json"),
                None,
            ),
            (
                include_str!("../../../backend/examples/compatibility/removed.json"),
                Some(8),
            ),
            (
                include_str!("../../../backend/examples/compatibility/restored.json"),
                Some(11),
            ),
        ] {
            let snapshot: Snapshot = serde_json::from_str(raw).unwrap();
            client.import_snapshot(&snapshot).await.unwrap();
            if let Some(i) = check {
                assert_eq!(
                    to_value(client.changes(a).await.unwrap().data).unwrap(),
                    scenario[i]["expected"]
                );
            }
        }
        for (at, i) in [(199, 12), (200, 13)] {
            let page = client
                .relationships(a, Direction::Incoming, Some(at), full)
                .await
                .unwrap()
                .data;
            assert_eq!(to_value(page).unwrap(), scenario[i]["expected"]);
        }
        let page = client
            .relationships(
                a,
                Direction::Outgoing,
                Some(300),
                Pagination {
                    limit: 1,
                    offset: 1,
                },
            )
            .await
            .unwrap()
            .data;
        assert_eq!(to_value(page).unwrap(), scenario[14]["expected"]);
        assert_eq!(
            to_value(client.history(b, a, full).await.unwrap().data).unwrap(),
            scenario[15]["expected"]
        );
        let mut display = Display::default();
        display.scope.roots = super::super::tests::page(&[a, b]).items;
        let ctx = egui::Context::default();
        for (op, i) in [
            (Operation::Union, 16),
            (Operation::Intersection, 17),
            (Operation::Difference, 18),
        ] {
            display.compare(&ctx, client, &Handle::current(), op, 0);
            tokio::time::timeout(std::time::Duration::from_secs(5), async {
                while display.scope.pending.is_some() {
                    display.poll_comparison();
                    tokio::time::sleep(std::time::Duration::from_millis(5)).await;
                }
            })
            .await
            .unwrap();
            let page = display.scope.rows.page.as_ref().unwrap();
            assert_eq!(
                to_value(&page.items).unwrap(),
                scenario[i]["expected"]["items"]
            );
            let mut q = display.scope.query(0).unwrap();
            q.page = full;
            assert_eq!(
                to_value(client.graph_view(&q).await.unwrap().data).unwrap(),
                scenario[i]["expected"]
            );
        }
        display.scope.roots.reverse();
        let mut q = display.scope.query(0).unwrap();
        let diff = client.graph_view(&q).await.unwrap().data;
        assert_eq!(diff.page.items.len(), 1);
        assert_eq!(diff.page.items[0].id, a);
        q.operation = Operation::Union;
        q.direction = Direction::Incoming;
        for (offset, id, more) in [(0, a, true), (1, b, false)] {
            q.page = Pagination { limit: 1, offset };
            let result = client.graph_view(&q).await.unwrap().data;
            assert_eq!(result.page.items[0].id, id);
            assert_eq!(result.page.has_more, more);
            assert_eq!(result.edges.len(), 1);
            assert_eq!(result.edges[0].follower_id, id);
        }
        display.compare(&ctx, client, &Handle::current(), Operation::Union, 0);
        display.explore(Some(199));
        assert!(display.scope.pending.is_none() && display.scope.rows.page.is_none());
        local.stop().await.unwrap();
    }
}
