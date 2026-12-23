use super::{identity, Display, Results};
use eframe::egui::{self, Ui};
use search_kit::api::{
    Client, Direction, FollowerChanges, GraphPage, GraphQuery, Operation, Pagination, Pending, User,
};
use tokio::runtime::Handle;

// Same limit as the SQLite and PostgreSQL graph repositories.
pub(super) const MAX_PINS: usize = 20;

#[derive(Clone, Copy, Default, PartialEq, Eq, Debug)]
pub(super) enum Relationship {
    #[default]
    All,
    Followers,
    Following,
    Mutuals,
}

#[derive(Default)]
pub(super) struct Scope {
    pub(super) input: String,
    pub(super) at: Option<u64>,
    pub(super) roots: Vec<User>,
    pub(super) relationship: Relationship,
    pub(super) comparison: Option<Operation>,
    operators: std::collections::HashMap<String, Operation>,
    pub(super) pending: Option<Pending<GraphPage>>,
    pub(super) rows: Results,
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

fn symbol(op: Option<Operation>) -> &'static str {
    match op {
        None => "Set",
        Some(Operation::Union) => "\u{222a} Union",
        Some(Operation::Intersection) => "\u{2229} Intersect",
        Some(Operation::Difference) => "− Difference",
    }
}
fn evaluate(mask: u32, ops: &[Operation]) -> bool {
    ops.iter().enumerate().fold(mask & 1 != 0, |left, (i, op)| {
        let right = mask & (2u32 << i) != 0;
        match op {
            Operation::Union => left || right,
            Operation::Intersection => left && right,
            Operation::Difference => left && !right,
        }
    })
}
impl Scope {
    fn expression(&self, base: Operation) -> Vec<Operation> {
        self.roots
            .iter()
            .skip(1)
            .map(|u| self.operators.get(&u.id).copied().unwrap_or(base))
            .collect()
    }

    #[cfg(test)]
    fn can_pin(&self, user: &User) -> bool {
        self.roots.len() < MAX_PINS && !self.roots.iter().any(|root| root.id == user.id)
    }

    pub(super) fn export_scope(&self) -> Option<String> {
        if self.pending.is_some() || self.changes.pending.is_some() {
            return None;
        }
        if let Some(op) = self.comparison {
            let offset = self.rows.page.as_ref()?.offset;
            let direction = match self.relationship {
                Relationship::Followers => "incoming",
                Relationship::Following => "outgoing",
                Relationship::Mutuals => "mutuals",
                Relationship::All => "all",
            };
            let subjects = self
                .roots
                .iter()
                .map(|u| u.id.as_str())
                .collect::<Vec<_>>()
                .join(", ");
            return Some(format!(
                "{:?} {direction} [{subjects}] offset {offset}",
                self.expression(op)
            ));
        }
        Some(match self.at {
            Some(at) => format!("Exploration as of {at} ms"),
            None => "Current exploration".into(),
        })
    }

    fn query(&self, offset: u64) -> Option<GraphQuery> {
        Some(GraphQuery {
            subject_ids: self.roots.iter().map(|u| u.id.clone()).collect(),
            direction: if self.relationship == Relationship::Followers {
                Direction::Incoming
            } else {
                Direction::Outgoing
            },
            operation: self.comparison?,
            page: Pagination { limit: 25, offset },
        })
    }
}

// Combine directions per root before applying the set operator. A follower
// of A who follows back B must not be counted as a mutual of either.
async fn combined(
    client: &Client,
    q: &GraphQuery,
    kind: Relationship,
    ops: &[Operation],
) -> search_kit::api::Response<GraphPage> {
    use search_kit::api::{Edge, Page, Reply};
    use std::collections::{HashMap, HashSet};
    let mut candidates: HashMap<String, (User, u32, Vec<Edge>)> = HashMap::new();
    let mut request_id = String::new();
    for (i, root) in q.subject_ids.iter().enumerate() {
        let (incoming, outgoing) = tokio::try_join!(
            super::all_neighbors(client, root, Direction::Incoming, None),
            super::all_neighbors(client, root, Direction::Outgoing, None)
        )?;
        request_id = outgoing.request_id;
        let mut neighbors = HashMap::new();
        for (bit, list) in [(1, incoming.data), (2, outgoing.data)] {
            for u in list {
                neighbors.entry(u.id.clone()).or_insert((u, 0)).1 |= bit;
            }
        }
        for (id, (user, bits)) in neighbors {
            if match kind {
                Relationship::Mutuals => bits != 3,
                Relationship::Followers => bits & 1 == 0,
                Relationship::Following => bits & 2 == 0,
                Relationship::All => false,
            } {
                continue;
            }
            let (_, mask, edges) = candidates
                .entry(id.clone())
                .or_insert((user, 0, Vec::new()));
            *mask |= 1 << i;
            if bits & 1 != 0 && kind != Relationship::Following {
                edges.push(Edge {
                    follower_id: id.clone(),
                    followed_id: root.clone(),
                });
            }
            if bits & 2 != 0 && kind != Relationship::Followers {
                edges.push(Edge {
                    follower_id: root.clone(),
                    followed_id: id,
                });
            }
        }
    }
    let mut rows: Vec<_> = candidates
        .into_values()
        .filter(|(_, mask, _)| evaluate(*mask, ops))
        .collect();
    rows.sort_by_cached_key(|(u, ..)| {
        (
            u.username.is_none(),
            u.username.as_ref().map(|x| x.to_lowercase()),
            u.id.clone(),
        )
    });
    let Pagination { limit, offset } = q.page;
    let has_more = rows.len() as u64 > offset + u64::from(limit);
    let mut items = Vec::new();
    let mut unique = HashSet::new();
    for (u, _, edges) in rows.into_iter().skip(offset as usize).take(limit as usize) {
        items.push(u);
        unique.extend(edges);
    }
    Ok(Reply {
        request_id,
        data: GraphPage {
            page: Page {
                items,
                limit,
                offset,
                has_more,
            },
            edges: unique.into_iter().collect(),
        },
    })
}

impl Display {
    pub(super) fn explore(&mut self, at: Option<u64>) {
        self.batch = None;
        self.batch_error = None;
        self.scope.at = at;
        self.inspect_only = false;
        self.scope.comparison = None;
        self.scope.pending = None;
        self.scope.rows = Results::default();
        self.scope.changes = Changes::default();
        self.graph = self.graph.empty_view();
        self.direction = None;
        self.related = Default::default();
        for user in self.additional.iter().chain(self.selected.iter()) {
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
        self.reset_selection();
        self.explore(None);
        self.hits = Results::default();
        self.keep_focus = false;
        self.scope.comparison = Some(operation);
        let query = self.scope.query(offset).unwrap();
        let relationship = self.scope.relationship;
        let ops = self.scope.expression(operation);
        let client = client.clone();
        let ctx = ctx.clone();
        self.scope.pending = Some(Pending::spawn(
            runtime,
            async move {
                if matches!(relationship, Relationship::All | Relationship::Mutuals)
                    || ops.iter().any(|o| *o != operation)
                {
                    combined(&client, &query, relationship, &ops).await
                } else {
                    client.graph_view(&query).await
                }
            },
            move || ctx.request_repaint(),
        ));
    }

    pub(super) fn comparison_menus(&mut self, ui: &mut Ui, client: &Client, runtime: &Handle) {
        use super::graph::option_menu;
        use egui::Key;
        let old = self.scope.relationship;
        option_menu(
            ui,
            "Relationship ▾",
            Key::R,
            &mut self.scope.relationship,
            &[
                (
                    Relationship::All,
                    "All",
                    "Followers and following, counted once",
                ),
                (
                    Relationship::Followers,
                    "Followers",
                    "Accounts following a target",
                ),
                (
                    Relationship::Following,
                    "Following",
                    "Accounts followed by a target",
                ),
                (
                    Relationship::Mutuals,
                    "Mutuals",
                    "Accounts that follow and are followed by the same target",
                ),
            ],
        );
        let op = self.scope.comparison;
        if old != self.scope.relationship {
            if let Some(op) = op {
                self.compare(ui.ctx(), client, runtime, op, 0);
            } else if self.scope.comparison.is_some() {
                self.explore(None);
            }
            ui.ctx().request_repaint();
        }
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

    pub(super) fn toggle_pins(&mut self) -> bool {
        let users: Vec<_> = self.selection().cloned().collect();
        if users.is_empty() {
            return false;
        }
        let missing: Vec<_> = users
            .iter()
            .filter(|u| !self.scope.roots.iter().any(|r| r.id == u.id))
            .cloned()
            .collect();
        if missing.is_empty() {
            self.scope
                .roots
                .retain(|r| !users.iter().any(|u| u.id == r.id));
        } else if self.scope.roots.len() + missing.len() <= MAX_PINS {
            self.scope.roots.extend(missing);
        } else {
            return false;
        }
        true
    }
    pub(super) fn pin_control(&mut self, ui: &mut Ui, client: &Client, runtime: &Handle) {
        let count = self.additional.len() + 1;
        let missing = self
            .selection()
            .filter(|u| !self.scope.roots.iter().any(|r| r.id == u.id))
            .count();
        let enabled = self.scope.roots.len() + missing <= MAX_PINS;
        let label = match (missing == 0, count > 1) {
            (true, true) => "Unpin selected",
            (true, false) => "Unpin",
            (false, true) => "Pin selected",
            (false, false) => "Pin for comparison",
        };
        let clicked = ui
            .add_enabled(enabled, egui::Button::new(label))
            .on_hover_text("Ctrl+P")
            .clicked();
        if !enabled {
            ui.weak(format!("Limit {MAX_PINS} pins"));
        }
        let shortcut = !ui.ctx().wants_keyboard_input()
            && !ui.memory(|m| m.any_popup_open())
            && ui.input_mut(|i| i.consume_key(egui::Modifiers::CTRL, egui::Key::P));
        if enabled && (clicked || shortcut) && self.toggle_pins() {
            if let Some(op) = self.scope.comparison {
                if self.scope.roots.len() < 2 {
                    self.explore(None);
                } else {
                    self.compare(ui.ctx(), client, runtime, op, 0);
                }
            }
            ui.ctx().request_repaint();
        }
    }
    pub(super) fn scope_controls(&mut self, ui: &mut Ui, client: &Client, runtime: &Handle) {
        let mut pins_changed = false;
        let shortcuts = !ui.ctx().wants_keyboard_input() && !ui.memory(|m| m.any_popup_open());
        if shortcuts && ui.input_mut(|i| i.consume_key(egui::Modifiers::SHIFT, egui::Key::Space)) {
            self.graph.toggle_play();
        }
        ui.horizontal_wrapped(|ui| {
            if ui
                .add_enabled(
                    self.selected.is_some() && self.scope.comparison.is_none(),
                    egui::Button::new("Refresh relationships"),
                )
                .clicked()
            {
                if self.additional.is_empty(){self.refresh_relationships();}else{self.expand_selection(ui.ctx(),client,runtime);}
            }
            ui.add(
                egui::TextEdit::singleline(&mut self.scope.input)
                    .desired_width(130.)
                    .hint_text("Unix milliseconds"),
            ).on_hover_text("Milliseconds since January 1, 1970 UTC. Example: 1735689600000 is January 1, 2025 at midnight UTC.");
            let at = timestamp(&self.scope.input);
            if ui
                .add_enabled(at.is_some(), egui::Button::new("Apply time")).on_hover_text("Reload relationships as of this time. Choose Explore to return to current data.")
                .clicked()
            {
                self.explore(at);
            }
            if let Some(at) = self.scope.at {
                ui.label(format!("As of {at} ms"));
            } else {
                ui.label("Current relationships");
            }
        });
        if !self.scope.roots.is_empty() {
            let mut remove = None;
            let mut change = None;
            egui::ScrollArea::horizontal()
                .id_salt("comparison pins")
                .stick_to_right(true)
                .show(ui, |ui| {
                    ui.horizontal(|ui| {
                        ui.label(format!("Pinned {}/{MAX_PINS}", self.scope.roots.len())).on_hover_text("Set operations run left to right. The first choice fills all gaps. Change any operator to customize it.");
                        for (i, user) in self.scope.roots.iter().enumerate() {
                            if i > 0 {
                                let current = self.scope.comparison.map(|base| {
                                    self.scope.operators.get(&user.id).copied().unwrap_or(base)
                                });
                                let mut next = current;
                                super::graph::option_menu(
                                    ui,
                                    symbol(current),
                                    egui::Key::S,
                                    &mut next,
                                    &[
                                        (None, "Explore", "Clear the comparison"),
                                        (Some(Operation::Union), "∪ Union", "Include either list"),
                                        (
                                            Some(Operation::Intersection),
                                            "Intersection",
                                            "Keep shared users",
                                        ),
                                        (
                                            Some(Operation::Difference),
                                            "− Difference",
                                            "Subtract the next list",
                                        ),
                                    ],
                                );
                                if next != current {
                                    change = Some((user.id.clone(), next));
                                }
                            }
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
            if let Some((id, next)) = change {
                if let Some(op) = next {
                    if self.scope.comparison.is_none() {
                        self.scope.operators.clear();
                    }
                    self.scope.operators.insert(id, op);
                    self.compare(
                        ui.ctx(),
                        client,
                        runtime,
                        self.scope.comparison.unwrap_or(op),
                        0,
                    );
                } else {
                    self.explore(None);
                }
            }
            if let Some(i) = remove {
                let removed = self.scope.roots.remove(i);
                self.scope.operators.remove(&removed.id);
                pins_changed = true;
                if self.scope.roots.len() < 2 && self.scope.comparison.is_some() {
                    self.explore(None);
                }
            }
            if pins_changed && self.scope.roots.len() >= 2 {
                if let Some(op) = self.scope.comparison {
                    self.compare(ui.ctx(), client, runtime, op, 0);
                }
            }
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
    fn mixed_tokens_apply_in_order() {
        use Operation::*;
        assert!(evaluate(0b110, &[Union, Intersection]));
        assert!(!evaluate(0b001, &[Union, Intersection]));
        assert!(!evaluate(0b111, &[Intersection, Difference]));
        assert!(evaluate(0b011, &[Intersection, Difference]));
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
            scope.relationship = if incoming {
                Relationship::Followers
            } else {
                Relationship::Following
            };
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
        // 15 follows pin 1 and is followed by pins 2 and 3, but has no reciprocal pair.
        for id in ["1", "2", "3"] {
            snapshot.subject = profile(id);
            snapshot.import_id = format!("mixed-{id}");
            snapshot.snapshot_at += 1;
            snapshot.followers.users = vec![profile("10")];
            snapshot.following.users = vec![profile("10")];
            if id == "1" {
                snapshot
                    .followers
                    .users
                    .extend([profile("15"), profile("16")]);
                snapshot.following.users.push(profile("16"));
            } else {
                snapshot.following.users.push(profile("15"));
            }
            local.client.import_snapshot(&snapshot).await.unwrap();
        }
        for (kind, op, expected) in [
            (Relationship::All, Operation::Intersection, vec!["10", "15"]),
            (Relationship::Mutuals, Operation::Intersection, vec!["10"]),
            (Relationship::Mutuals, Operation::Union, vec!["10", "16"]),
            (Relationship::All, Operation::Difference, vec!["16"]),
            (Relationship::Mutuals, Operation::Difference, vec!["16"]),
        ] {
            scope.comparison = Some(op);
            let result = combined(
                &local.client,
                &scope.query(0).unwrap(),
                kind,
                &scope.expression(scope.comparison.unwrap()),
            )
            .await
            .unwrap()
            .data;
            assert_eq!(
                result
                    .page
                    .items
                    .iter()
                    .map(|u| u.id.as_str())
                    .collect::<Vec<_>>(),
                expected
            );
        }
        local.stop().await.unwrap();
    }

    #[test]
    fn group_pin_toggle_is_atomic() {
        let mut d = Display::default();
        let users = super::super::tests::page(&["1", "2", "3"]).items;
        d.scope.roots.push(users[0].clone());
        for u in &users {
            d.click_node(u.clone(), true);
        }
        assert!(d.toggle_pins());
        assert_eq!(d.scope.roots.len(), 3);
        assert!(d.toggle_pins());
        assert!(d.scope.roots.is_empty());
        d.scope.roots = (0..MAX_PINS - 1)
            .map(|i| {
                let mut u = users[0].clone();
                u.id = format!("pin-{i}");
                u
            })
            .collect();
        assert!(!d.toggle_pins());
        assert_eq!(d.scope.roots.len(), MAX_PINS - 1);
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
                scope.relationship = if incoming {
                    Relationship::Followers
                } else {
                    Relationship::Following
                };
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
        display.scope.relationship = Relationship::Following;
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
