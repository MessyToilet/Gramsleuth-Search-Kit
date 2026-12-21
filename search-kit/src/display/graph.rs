mod export;
use super::identity;
use eframe::egui::{self, Color32, Pos2, Rect, Sense, Ui, Vec2};
pub(super) use export::Exports;
use search_kit::api::{Direction, User};
use std::{
    collections::{HashMap, HashSet},
    sync::mpsc::{self, Receiver},
};
use tokio::runtime::Handle;

type Cell = (i32, i32);
const STEP: f32 = 40.;
fn world((x, y): Cell) -> Vec2 {
    Vec2::new(x as f32, y as f32) * STEP
}

// Place only new users, nearest to the account they were expanded from.
// Existing indices and coordinates stay fixed even across reciprocal pages.
fn layout(placed: Vec<Cell>, parents: Vec<usize>) -> Vec<Cell> {
    let mut used: HashSet<_> = placed.iter().copied().collect();
    let mut positions = placed;
    let start = positions.len();
    let mut next = HashMap::<usize, usize>::new();
    for parent in parents {
        let (x, y) = positions.get(parent).copied().unwrap_or_default();
        let cursor = next.entry(parent).or_default();
        loop {
            let n = *cursor;
            *cursor += 1;
            let ring = ((n as f64).sqrt().floor() as i32 + 1) / 2;
            let cell = if ring == 0 {
                (x, y)
            } else {
                let side = 2 * ring;
                let off = n as i32 - (side - 1).pow(2);
                let t = off % side - ring;
                match off / side {
                    0 => (x + t, y - ring),
                    1 => (x + ring, y + t),
                    2 => (x - t, y + ring),
                    _ => (x - ring, y - t),
                }
            };
            if used.insert(cell) {
                positions.push(cell);
                break;
            }
        }
    }
    positions.split_off(start)
}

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
    fn fit(&mut self, cells: &[Cell], size: Vec2) {
        if cells.is_empty() {
            return;
        }
        let mut bounds = Rect::NOTHING;
        for &cell in cells {
            bounds.extend_with(Pos2::ZERO + world(cell));
        }
        let ratio = (size - Vec2::splat(32.)) / bounds.size().max(Vec2::splat(1.));
        self.zoom = ratio.min_elem().clamp(0.02, 1.);
        self.pan = -bounds.center().to_vec2() * self.zoom;
    }
}

#[derive(Default)]
pub(super) struct Graph {
    ids: HashMap<String, usize>,
    users: Vec<User>,
    edges: HashSet<(usize, usize)>,
    parents: Vec<usize>,
    cells: Vec<Cell>,
    pending: Option<Receiver<Vec<Cell>>>,
    camera: Camera,
    fit: bool,
    viewport: Option<Rect>,
}
impl Graph {
    pub(super) fn add(&mut self, user: &User, parent: Option<usize>) -> usize {
        if let Some(&i) = self.ids.get(&user.id) {
            if self.users[i].updated_at <= user.updated_at {
                self.users[i] = user.clone();
            }
            return i;
        }
        let i = self.users.len();
        self.ids.insert(user.id.clone(), i);
        self.users.push(user.clone());
        self.parents.push(parent.unwrap_or(0));
        self.fit = true;
        i
    }

    pub(super) fn expand(&mut self, root: &User, direction: Direction, items: &[User]) {
        let source = self.add(root, None);
        for item in items {
            let neighbor = self.add(item, Some(source));
            if source != neighbor {
                self.edges.insert(match direction {
                    Direction::Outgoing => (source, neighbor),
                    Direction::Incoming => (neighbor, source),
                });
            }
        }
    }

    pub(super) fn set_page(&mut self, roots: &[User], page: &search_kit::api::GraphPage) {
        *self = Self::default();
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

    fn advance(&mut self, ctx: &egui::Context, runtime: &Handle) {
        if let Some(rx) = &self.pending {
            match rx.try_recv() {
                Ok(cells) => self.cells.extend(cells),
                Err(mpsc::TryRecvError::Empty) => return,
                Err(mpsc::TryRecvError::Disconnected) => {}
            }
            self.pending = None;
        }
        if self.cells.len() < self.users.len() {
            let placed = self.cells.clone();
            let parents = self.parents[placed.len()..].to_vec();
            let (tx, rx) = mpsc::channel();
            self.pending = Some(rx);
            let ctx = ctx.clone();
            runtime.spawn_blocking(move || {
                if tx.send(layout(placed, parents)).is_ok() {
                    ctx.request_repaint();
                }
            });
        }
    }

    pub(super) fn show(
        &mut self,
        ui: &mut Ui,
        runtime: &Handle,
        selected: Option<&User>,
        exports: &mut Exports,
        scope: Option<String>,
    ) -> Option<User> {
        self.advance(ui.ctx(), runtime);
        let mut screenshot = false;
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
                    self.camera.scale(factor, Vec2::ZERO);
                }
            }
            if self.pending.is_some() {
                ui.spinner();
            }
            screenshot = exports.controls(ui, self, scope);
            ui.weak("Drag to pan · Scroll to zoom · Select a node to inspect");
        });
        let size = Vec2::new(ui.available_width(), ui.available_height() * 0.45);
        let choice = self.canvas(ui, selected, size);
        if screenshot {
            exports.capture(ui.ctx(), self.viewport.unwrap());
        }
        choice
    }

    fn canvas(&mut self, ui: &mut Ui, selected: Option<&User>, size: Vec2) -> Option<User> {
        let (r, p) = ui.allocate_painter(size, Sense::click_and_drag());
        self.viewport = Some(r.rect.intersect(p.clip_rect()));
        let center = r.rect.center();
        p.rect_filled(r.rect, 4., Color32::from_rgb(15, 23, 34));
        if self.fit && self.pending.is_none() {
            self.camera.fit(&self.cells, size);
            self.fit = false;
        }
        self.camera.pan += r.drag_delta();
        let pointer = r.hover_pos();
        if let Some(at) = pointer {
            let scroll = ui.input(|i| i.smooth_scroll_delta.y);
            if scroll != 0. {
                self.camera.scale((scroll / 300.).exp(), at - center);
            }
        }
        let pos = |cell| center + self.camera.pan + world(cell) * self.camera.zoom;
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
                Color32::from_gray(130)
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
            } else if hovered == Some(i) {
                Color32::WHITE
            } else {
                Color32::from_rgb(69, 195, 172)
            };
            p.circle_filled(at, radius, color);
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
        tokio::time::timeout(std::time::Duration::from_secs(3), async {
            while g.pending.is_some() {
                g.advance(&ctx, &runtime);
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap();
        assert_eq!(g.edges, HashSet::from([(0, 1), (1, 0), (2, 0)]));
        assert_eq!(g.users.len(), 3);
        let prior = g.cells.clone();
        g.expand(&user(1), Direction::Outgoing, &[user(0), user(3)]);
        let new = layout(g.cells.clone(), g.parents[g.cells.len()..].to_vec());
        g.cells.extend(new);
        assert_eq!(&g.cells[..3], prior.as_slice());
        assert_eq!(g.cells.iter().collect::<HashSet<_>>().len(), 4);
        assert_eq!(g.users[1].username.as_deref(), Some("new"));
    }

    #[test]
    fn node_click_changes_inspector_and_drops_previous_relationships() {
        let mut display = Display::default();
        display.inspect(user(1));
        display.direction = Some(Direction::Outgoing);
        display
            .graph
            .expand(&user(1), Direction::Outgoing, &[user(2)]);
        display.graph.cells = vec![(0, 0), (1, 0)];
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
                    point = area.center() + Vec2::new(STEP * 0.5, 0.);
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
        g.cells = layout(
            vec![],
            (0..1000).map(|i: usize| i.saturating_sub(1) / 2).collect(),
        );
        let elapsed = start.elapsed();
        assert_eq!(g.cells.iter().collect::<HashSet<_>>().len(), 1000);
        // Match the SK-01 spiral, rounded at one screen point.
        g.cells = (0..1000)
            .map(|i| {
                let v = Vec2::angled(i as f32 * 2.4) * (i as f32).sqrt() * 10.;
                (v.x.round() as i32, v.y.round() as i32)
            })
            .collect();
        g.camera.zoom = 1. / STEP;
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
