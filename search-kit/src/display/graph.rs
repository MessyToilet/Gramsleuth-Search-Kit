mod export;
mod physics;
use super::identity;
use eframe::egui::{self, Color32, Pos2, Rect, Sense, Ui, Vec2};
pub(super) use export::Exports;
use search_kit::api::{Direction, User};
use std::collections::{HashMap, HashSet};
use tokio::{runtime::Handle, sync::watch};

struct Camera {
    pan: Vec2,
    zoom: f32,
}
impl Default for Camera {
    fn default() -> Self {
        Self {
            pan: Vec2::ZERO,
            zoom: 1.,
        }
    }
}
impl Camera {
    fn scale(&mut self, factor: f32, anchor: Vec2) {
        let zoom = (self.zoom * factor).clamp(0.02, 8.);
        self.pan = anchor + (self.pan - anchor) * (zoom / self.zoom);
        self.zoom = zoom;
    }
    fn fit(&mut self, cells: &[Vec2], size: Vec2) {
        if cells.is_empty() {
            return;
        }
        let mut bounds = Rect::NOTHING;
        for &cell in cells {
            bounds.extend_with(Pos2::ZERO + cell);
        }
        let ratio = (size - Vec2::splat(32.)) / bounds.size().max(Vec2::splat(1.));
        self.zoom = ratio.min_elem().clamp(0.02, 1.);
        self.pan = -bounds.center().to_vec2() * self.zoom;
    }
}

#[derive(Clone, Copy, Default, PartialEq, Eq)]
enum NodeLabel {
    #[default]
    None,
    Username,
    InstagramId,
}

impl NodeLabel {
    fn text(self, user: &User) -> Option<String> {
        match self {
            Self::None => None,
            Self::Username => user
                .username
                .as_deref()
                .filter(|s| !s.is_empty())
                .map(|s| format!("@{s}")),
            Self::InstagramId => Some(user.id.clone()),
        }
    }
}

#[derive(Default)]
pub(super) struct Graph {
    label: NodeLabel,
    ids: HashMap<String, usize>,
    users: Vec<User>,
    edges: HashSet<(usize, usize)>,
    dirty: bool,
    pins: Vec<usize>,
    cells: Vec<Vec2>,
    pending: Option<watch::Receiver<(Vec<Vec2>, bool)>>,
    camera: Camera,
    fit: bool,
    auto_fit: bool,
    viewport: Option<Rect>,
}
impl Graph {
    pub(super) fn empty_view(&self) -> Self {
        Self {
            label: self.label,
            ..Self::default()
        }
    }

    pub(super) fn add(&mut self, user: &User, _parent: Option<usize>) -> usize {
        if let Some(&i) = self.ids.get(&user.id) {
            if self.users[i].updated_at <= user.updated_at {
                self.users[i] = user.clone();
            }
            return i;
        }
        let i = self.users.len();
        self.ids.insert(user.id.clone(), i);
        self.users.push(user.clone());
        self.dirty = true;
        self.fit = true;
        i
    }

    // Replace only the selected account's edges after both complete lists arrive.
    pub(super) fn clear_relationships(&mut self, id: &str) {
        if let Some(&root) = self.ids.get(id) {
            let old = self.edges.len();
            self.edges.retain(|&(from, to)| from != root && to != root);
            self.dirty |= old != self.edges.len();
        }
    }

    pub(super) fn expand(&mut self, root: &User, direction: Direction, items: &[User]) {
        let source = self.add(root, None);
        for item in items {
            let neighbor = self.add(item, Some(source));
            if source != neighbor {
                self.dirty |= self.edges.insert(match direction {
                    Direction::Outgoing => (source, neighbor),
                    Direction::Incoming => (neighbor, source),
                });
            }
        }
    }

    pub(super) fn set_page(&mut self, roots: &[User], page: &search_kit::api::GraphPage) {
        *self = self.empty_view();
        for user in roots.iter().chain(&page.page.items) {
            self.add(user, None);
        }
        for edge in &page.edges {
            if let (Some(&a), Some(&b)) = (
                self.ids.get(&edge.follower_id),
                self.ids.get(&edge.followed_id),
            ) {
                if a != b {
                    self.edges.insert((a, b));
                }
            }
        }
    }

    pub(super) fn sync_pins(&mut self, roots: &[User]) {
        let pins: Vec<_> = roots
            .iter()
            .filter_map(|u| self.ids.get(&u.id).copied())
            .collect();
        if self.pins != pins {
            self.pins = pins;
            self.dirty = true;
        }
    }

    fn advance(&mut self, ctx: &egui::Context, runtime: &Handle) {
        if std::mem::take(&mut self.dirty) {
            // Dropping the previous receiver cancels stale simulations.
            self.pending = None;
            let mut edges: Vec<_> = self.edges.iter().copied().collect();
            edges.sort_unstable();
            physics::seed(&mut self.cells, self.users.len());
            if self.cells.len() > 1 {
                let (tx, rx) = watch::channel((Vec::new(), false));
                self.pending = Some(rx);
                let ctx = ctx.clone();
                let points = self.cells.clone();
                let pins = self.pins.clone();
                runtime.spawn_blocking(move || physics::run(points, edges, pins, tx, ctx));
                return;
            }
        }
        if let Some(rx) = &mut self.pending {
            let done = match rx.has_changed() {
                Ok(false) => return,
                status => {
                    let frame = rx.borrow_and_update();
                    if !frame.0.is_empty() {
                        self.cells.clone_from(&frame.0);
                        self.fit |= self.auto_fit;
                    }
                    frame.1 || status.is_err()
                }
            };
            if done {
                self.pending = None;
            }
        }
    }

    pub(super) fn show(
        &mut self,
        ui: &mut Ui,
        runtime: &Handle,
        selected: Option<&User>,
        exports: &mut Exports,
        screenshot: bool,
    ) -> Option<User> {
        self.advance(ui.ctx(), runtime);

        ui.horizontal_wrapped(|ui| {
            ui.strong(format!(
                "{} users   {} follows",
                self.users.len(),
                self.edges.len()
            ));
            if ui.button("Fit").clicked() {
                self.fit = true;
            }
            for (label, factor) in [("−", 0.8), ("+", 1.25)] {
                if ui.button(label).clicked() {
                    self.auto_fit = false;
                    self.camera.scale(factor, Vec2::ZERO);
                }
            }
            if self.pending.is_some() {
                ui.spinner();
            }
            ui.separator();
            let old_label = self.label;
            ui.label("Labels");
            ui.selectable_value(&mut self.label, NodeLabel::Username, "Username");
            ui.selectable_value(&mut self.label, NodeLabel::InstagramId, "IG ID");
            ui.selectable_value(&mut self.label, NodeLabel::None, "None");
            if old_label != self.label && self.auto_fit {
                self.fit = true;
            }
            exports.status(ui);
            ui.weak("Drag to pan · Scroll to zoom · Select a node to inspect");
        });
        let size = ui.available_size().max(Vec2::splat(1.));
        let choice = self.canvas(ui, selected, size);
        if screenshot {
            exports.capture(ui.ctx(), self.viewport.unwrap());
        }
        choice
    }

    fn canvas(&mut self, ui: &mut Ui, selected: Option<&User>, size: Vec2) -> Option<User> {
        if self
            .viewport
            .is_some_and(|old| (old.size() - size).length() > 1.)
            && self.auto_fit
        {
            self.fit = true;
        }
        let (r, p) = ui.allocate_painter(size, Sense::click_and_drag());
        self.viewport = Some(r.rect.intersect(p.clip_rect()));
        let center = r.rect.center();
        p.rect_filled(r.rect, 4., Color32::from_rgb(15, 23, 34));
        if self.fit {
            let extra = match self.label {
                NodeLabel::None => Vec2::ZERO,
                NodeLabel::Username => egui::vec2(200., 32.),
                NodeLabel::InstagramId => egui::vec2(130., 32.),
            };
            self.camera.fit(&self.cells, size - extra.min(size * 0.4));
            self.fit = false;
            self.auto_fit = true;
        }
        if r.dragged() {
            self.auto_fit = false;
        }
        self.camera.pan += r.drag_delta();
        let pointer = r.hover_pos();
        if let Some(at) = pointer {
            let scroll = ui.input(|i| i.smooth_scroll_delta.y);
            if scroll != 0. {
                self.auto_fit = false;
                self.camera.scale((scroll / 300.).exp(), at - center);
            }
        }
        let pos = |cell| center + self.camera.pan + cell * self.camera.zoom;
        let active = selected.and_then(|u| self.ids.get(&u.id)).copied();
        let radius = (self.camera.zoom * 6.).clamp(2., 8.);
        let hovered = pointer.and_then(|at| {
            self.cells
                .iter()
                .enumerate()
                .map(|(i, &c)| (i, pos(c).distance(at)))
                .filter(|(_, d)| *d <= radius + 4.)
                .min_by(|a, b| a.1.total_cmp(&b.1))
                .map(|(i, _)| i)
        });
        for &(a, b) in &self.edges {
            let (Some(&a_cell), Some(&b_cell)) = (self.cells.get(a), self.cells.get(b)) else {
                continue;
            };
            let (start, end) = (pos(a_cell), pos(b_cell));
            if !r.rect.intersects(Rect::from_two_pos(start, end).expand(5.)) {
                continue;
            }
            let delta = end - start;
            let dir = delta.normalized();
            // Reversing direction also reverses the perpendicular lane.
            let shift = if self.edges.contains(&(b, a)) {
                dir.rot90() * radius * 0.48
            } else {
                Vec2::ZERO
            };
            let color = if active == Some(a) || active == Some(b) {
                Color32::LIGHT_BLUE
            } else {
                Color32::from_white_alpha(if self.edges.len() > 500 { 22 } else { 90 })
            };
            let inset = radius.min(delta.length() * 0.25);
            let tip = end + shift - dir * inset;
            p.line_segment([start + shift + dir * inset, tip], (1., color));
            let wing = dir * (delta.length() * 0.22).min(7.);
            for side in [-0.48, 0.48] {
                p.line_segment([tip, tip - wing + wing.rot90() * side], (1.3, color));
            }
        }
        for (i, &cell) in self.cells.iter().enumerate() {
            let at = pos(cell);
            if !r.rect.expand(radius).contains(at) {
                continue;
            }
            let color = if active == Some(i) {
                Color32::GOLD
            } else if self.pins.contains(&i) {
                Color32::LIGHT_BLUE
            } else if hovered == Some(i) {
                Color32::WHITE
            } else {
                Color32::from_rgb(69, 195, 172)
            };
            p.circle_filled(at, radius, color);
        }
        if self.label != NodeLabel::None {
            // Lay out priority labels first. A small screen-space grid keeps
            // overlap checks local even with thousands of accounts.
            let mut occupied = HashSet::new();
            let priority = [hovered, active].into_iter().flatten();
            let others = (0..self.cells.len()).filter(|&i| Some(i) != hovered && Some(i) != active);
            for i in priority.chain(others) {
                let Some(&cell) = self.cells.get(i) else {
                    continue;
                };
                let at = pos(cell);
                if !r.rect.contains(at) {
                    continue;
                }
                let anchor = at - Vec2::new(0., radius + 4.);
                let tile = |v: f32| (v / 8.).floor() as i32;
                if occupied.contains(&(tile(anchor.x), tile(anchor.y - 6.))) {
                    continue;
                }
                let Some(text) = self.label.text(&self.users[i]) else {
                    continue;
                };
                let color = if active == Some(i) {
                    Color32::GOLD
                } else {
                    Color32::WHITE
                };
                let galley = p.layout_no_wrap(text, egui::FontId::proportional(12.), color);
                let rect = egui::Align2::CENTER_BOTTOM
                    .anchor_size(anchor, galley.size())
                    .expand2(egui::vec2(3., 1.));
                let tiles = (tile(rect.left())..=tile(rect.right()))
                    .flat_map(|x| (tile(rect.top())..=tile(rect.bottom())).map(move |y| (x, y)));
                if tiles.clone().any(|key| occupied.contains(&key)) {
                    continue;
                }
                occupied.extend(tiles);
                p.rect_filled(rect, 3., Color32::from_black_alpha(210));
                p.galley(rect.min + egui::vec2(3., 1.), galley, color);
            }
        }
        if let Some(i) = hovered {
            let user = &self.users[i];
            if r.clicked() {
                return Some(user.clone());
            }
            r.on_hover_text(format!("{}\n{}", identity(user), user.id));
        }
        None
    }
}

#[cfg(test)]
mod tests {
    use super::super::Display;
    use super::*;
    use egui::{CentralPanel, Context, Event, PointerButton, RawInput};

    #[tokio::test]
    #[ignore = "requires Node and built backend"]
    async fn selected_target_loads_all_pages_and_resizes() {
        use search_kit::{
            api::{Snapshot, SnapshotUser},
            local::Launch,
        };
        let dir = tempfile::tempdir().unwrap();
        let local = Launch::development(dir.path().join("graph.db"))
            .start()
            .await
            .unwrap()
            .data;
        let mut snapshot: Snapshot = serde_json::from_str(include_str!(
            "../../../backend/examples/compatibility/initial.json"
        ))
        .unwrap();
        let profile = |id: usize| SnapshotUser {
            id: id.to_string(),
            username: None,
            name: None,
        };
        snapshot.followers.users = (1..=401).map(profile).collect();
        snapshot.following.users = (301..=526).map(profile).collect();
        local.client.import_snapshot(&snapshot).await.unwrap();
        let ctx = Context::default();
        let mut display = Display::default();
        let runtime = Handle::current();
        let selected = local.client.user(&snapshot.subject.id).await.unwrap().data;
        display.inspect(user(1));
        display.load_relationships(&ctx, &local.client, &runtime);
        display.inspect(selected);
        tokio::time::timeout(std::time::Duration::from_secs(8), async {
            loop {
                display.load_relationships(&ctx, &local.client, &runtime);
                assert!(
                    display.related.error.is_none(),
                    "{:?}",
                    display.related.error
                );
                if display.related.lists.is_some() {
                    break;
                }
                tokio::time::sleep(std::time::Duration::from_millis(5)).await;
            }
        })
        .await
        .unwrap();
        let (incoming, outgoing) = display.related.lists.as_ref().unwrap();
        assert_eq!((incoming.len(), outgoing.len()), (401, 226));
        let graph = &display.graph;
        assert_eq!((graph.users.len(), graph.edges.len()), (527, 627));
        let root = graph.ids[&snapshot.subject.id];
        for id in 1..=526 {
            let other = graph.ids[&id.to_string()];
            assert_eq!(graph.edges.contains(&(other, root)), id <= 401);
            assert_eq!(graph.edges.contains(&(root, other)), id >= 301);
        }
        display.hits.page = Some(super::super::tests::page(&["1", "2"]));
        let mut last = Vec2::ZERO;
        for size in [egui::vec2(960., 640.), egui::vec2(1400., 900.)] {
            let input = RawInput {
                screen_rect: Some(Rect::from_min_size(Pos2::ZERO, size)),
                ..Default::default()
            };
            let _ = ctx.run(input, |ctx| {
                CentralPanel::default().show(ctx, |ui| display.show(ui, &local.client, &runtime));
            });
            let canvas = display.graph.viewport.unwrap().size();
            assert!(
                canvas.x > last.x
                    && canvas.y > last.y
                    && canvas.x < size.x - 220.
                    && canvas.y > 200.,
                "{canvas:?}"
            );
            last = canvas;
        }
        let right = display.graph.viewport.unwrap();
        for location in [super::super::Sidebar::Left, super::super::Sidebar::Hidden] {
            display.sidebar = location;
            let input = RawInput {
                screen_rect: Some(Rect::from_min_size(Pos2::ZERO, egui::vec2(1400., 900.))),
                ..Default::default()
            };
            let _ = ctx.run(input, |ctx| {
                CentralPanel::default().show(ctx, |ui| display.show(ui, &local.client, &runtime));
            });
            let viewport = display.graph.viewport.unwrap();
            if location == super::super::Sidebar::Left {
                assert!(viewport.left() > right.left() + 220.);
            } else {
                assert!(viewport.width() > right.width() + 220.);
            }
        }
        snapshot.import_id = "updated".into();
        snapshot.snapshot_at += 1;
        snapshot.following.users.clear();
        snapshot.followers.users.truncate(3);
        local.client.import_snapshot(&snapshot).await.unwrap();
        display.refresh_relationships();
        tokio::time::timeout(std::time::Duration::from_secs(5), async {
            while display.related.lists.is_none() {
                display.load_relationships(&ctx, &local.client, &runtime);
                tokio::time::sleep(std::time::Duration::from_millis(5)).await;
            }
        })
        .await
        .unwrap();
        let (incoming, outgoing) = display.related.lists.as_ref().unwrap();
        assert_eq!((incoming.len(), outgoing.len()), (3, 0));
        assert_eq!(display.graph.edges.len(), 3);
        local.stop().await.unwrap();
    }

    #[test]
    fn labels_use_exact_ids_and_survive_exploration_resets() {
        let mut account = user(42);
        account.id = "12345678901234567890".into();
        assert_eq!(NodeLabel::Username.text(&account), None);
        account.username = Some("test_user".into());
        let mut graph = Graph::default();
        assert_eq!(graph.label.text(&account), None);
        graph.label = NodeLabel::Username;
        assert_eq!(
            graph.empty_view().label.text(&account).as_deref(),
            Some("@test_user")
        );
        graph.label = NodeLabel::InstagramId;
        assert_eq!(
            graph.label.text(&account).as_deref(),
            Some("12345678901234567890")
        );
        assert_eq!(Graph::default().label.text(&account), None);
    }

    #[test]
    fn selected_label_is_drawn_above_node() {
        let ctx = Context::default();
        let mut g = Graph::default();
        let mut account = user(42);
        account.username = Some("test_user".into());
        g.add(&account, None);
        g.cells.push(Vec2::ZERO);
        for (mode, expected) in [
            (NodeLabel::Username, Some("@test_user")),
            (NodeLabel::InstagramId, Some("42")),
            (NodeLabel::None, None),
        ] {
            g.label = mode;
            let output = ctx.run(RawInput::default(), |ctx| {
                CentralPanel::default().show(ctx, |ui| {
                    g.canvas(ui, Some(&account), egui::vec2(400., 300.));
                });
            });
            let label = output.shapes.iter().find_map(|shape| {
                if let egui::Shape::Text(t) = &shape.shape {
                    assert!(t.pos.y + t.galley.size().y < g.viewport.unwrap().center().y);
                    Some(t.galley.text())
                } else {
                    None
                }
            });
            assert_eq!(label, expected);
        }
    }

    #[test]
    fn set_pages_replace_edges_and_never_infer_a_cross_product() {
        let mut graph = Graph::default();
        let steps: Vec<serde_json::Value> = serde_json::from_str(include_str!(
            "../../../backend/examples/compatibility/scenario.json"
        ))
        .unwrap();
        let roots =
            super::super::tests::page(&["12345678901234567890", "33333333333333333333"]).items;
        for (step, expected) in [(16, 3), (17, 0), (18, 2)] {
            let page: search_kit::api::GraphPage =
                serde_json::from_value(steps[step]["expected"].clone()).unwrap();
            graph.set_page(&roots, &page);
            assert_eq!(graph.edges.len(), expected);
            for edge in page.edges {
                assert!(graph
                    .edges
                    .contains(&(graph.ids[&edge.follower_id], graph.ids[&edge.followed_id])));
            }
        }
    }

    fn user(id: usize) -> User {
        User {
            id: id.to_string(),
            username: None,
            name: Some("Same".into()),
            metadata: None,
            first_seen_at: 1,
            last_seen_at: 1,
            updated_at: 1,
        }
    }

    #[tokio::test]
    async fn reciprocal_expansion_preserves_positions_and_updates_names() {
        let mut g = Graph::default();
        let ctx = Context::default();
        let runtime = Handle::current();
        g.expand(&user(0), Direction::Outgoing, &[user(1), user(1), user(0)]);
        g.advance(&ctx, &runtime);
        let mut renamed = user(1);
        renamed.username = Some("new".into());
        renamed.updated_at = 2;
        g.expand(&user(0), Direction::Incoming, &[renamed, user(2)]);
        let previous = g.pending.as_ref().unwrap().clone();
        g.advance(&ctx, &runtime);
        assert!(!previous.same_channel(g.pending.as_ref().unwrap()));
        drop(previous);
        assert_eq!(g.edges, HashSet::from([(0, 1), (1, 0), (2, 0)]));
        assert_eq!(g.users.len(), 3);
        let prior = g.cells.clone();
        g.expand(&user(1), Direction::Outgoing, &[user(0), user(3)]);
        g.advance(&ctx, &runtime);
        assert!(g.pending.is_some());
        assert_eq!(g.cells.len(), 4);
        assert!(g
            .cells
            .iter()
            .zip(prior)
            .all(|(a, b)| (*a - b).length() <= 10.01));
        assert_eq!(g.users[1].username.as_deref(), Some("new"));
        g.clear_relationships("1");
        assert!(g.dirty);
        let old = g.pending.as_ref().unwrap().clone();
        let mut page: search_kit::api::GraphPage = search_kit::api::GraphPage {
            page: super::super::tests::page(&["1", "2"]),
            edges: vec![],
        };
        g.set_page(&[], &page);
        g.advance(&ctx, &runtime);
        assert_eq!(g.cells.len(), 2);
        assert!(!old.same_channel(g.pending.as_ref().unwrap()));
        page.page.items.pop();
        g.set_page(&[], &page);
        g.advance(&ctx, &runtime);
        assert_eq!(g.cells, [Vec2::ZERO]);
        assert!(g.pending.is_none());
    }

    #[test]
    fn node_click_changes_inspector_and_drops_previous_relationships() {
        let mut display = Display::default();
        display.inspect(user(1));
        display.direction = Some(Direction::Outgoing);
        display
            .graph
            .expand(&user(1), Direction::Outgoing, &[user(2)]);
        display.graph.cells = vec![Vec2::ZERO, Vec2::new(40., 0.)];
        let ctx = Context::default();
        let mut point = Pos2::ZERO;
        for press in [None, Some(true), Some(false)] {
            let mut input = RawInput {
                screen_rect: Some(Rect::from_min_size(Pos2::ZERO, Vec2::new(800., 600.))),
                ..Default::default()
            };
            if let Some(pressed) = press {
                input.events = vec![
                    Event::PointerMoved(point),
                    Event::PointerButton {
                        pos: point,
                        button: PointerButton::Primary,
                        pressed,
                        modifiers: Default::default(),
                    },
                ];
            }
            let _ = ctx.run(input, |ctx| {
                CentralPanel::default().show(ctx, |ui| {
                    let area = ui.available_rect_before_wrap();
                    point = area.center() + Vec2::new(20., 0.);
                    if let Some(user) =
                        display
                            .graph
                            .canvas(ui, display.selected.as_ref(), area.size())
                    {
                        display.inspect(user);
                    }
                });
            });
        }
        assert_eq!(display.selected.as_ref().unwrap().id, "2");
        assert!(display.direction.is_none());
        assert_eq!(display.graph.users.len(), 2);
    }

    #[test]
    fn zoom_preserves_anchor() {
        let mut cam = Camera {
            pan: Vec2::new(80., 60.),
            zoom: 1.,
        };
        let anchor = Vec2::new(10., 30.);
        let original = (anchor - cam.pan) / cam.zoom;
        cam.scale(2., anchor);
        assert_eq!((anchor - cam.pan) / cam.zoom, original);
    }

    #[test]
    #[ignore = "run in release mode for the SK-01 timing comparison"]
    fn pan_benchmark() {
        let mut g = Graph::default();
        for i in 0..1000 {
            g.add(&user(i), None);
            if i > 0 {
                g.edges.insert(((i - 1) / 2, i));
            }
        }
        let start = std::time::Instant::now();
        physics::seed(&mut g.cells, g.users.len());
        let elapsed = start.elapsed();
        assert_eq!(g.cells.len(), 1000);
        // Match the SK-01 spiral, rounded at one screen point.
        g.cells = (0..1000)
            .map(|i| {
                let v = Vec2::angled(i as f32 * 2.4) * (i as f32).sqrt() * 10.;
                v.round()
            })
            .collect();
        g.camera.zoom = 1.;
        g.fit = false;
        let ctx = Context::default();
        let mut times = Vec::new();
        for i in 0..320 {
            g.camera.pan.x = (i % 50) as f32;
            let start = std::time::Instant::now();
            let input = RawInput {
                screen_rect: Some(Rect::from_min_size(Pos2::ZERO, Vec2::new(1280., 720.))),
                ..Default::default()
            };
            let result = ctx.run(input, |ctx| {
                CentralPanel::default().show(ctx, |ui| {
                    g.canvas(ui, Some(&user(0)), ui.available_size());
                });
            });
            let mesh = ctx.tessellate(result.shapes, result.pixels_per_point);
            assert!(!mesh.is_empty());
            std::hint::black_box(mesh);
            if i >= 20 {
                times.push(start.elapsed());
            }
        }
        times.sort();
        println!(
            "layout {elapsed:?}, median {:?}, p95 {:?}",
            times[149], times[284]
        );
    }
}
