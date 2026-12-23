const PIN_RED: Color32 = Color32::from_rgb(255, 72, 72);
mod clusters;
mod export;
mod groups;
mod links;
mod physics;
use super::identity;
use eframe::egui::{self, Color32, Pos2, Rect, Sense, Ui, Vec2};
pub(super) use export::Exports;
use search_kit::api::{Direction, User};
use std::collections::{HashMap, HashSet};
use tokio::{runtime::Handle, sync::watch};

use egui::emath::Rot2;
#[derive(Clone)]
struct Camera {
    angle: f32,
    pan: Vec2,
    zoom: f32,
}
impl Default for Camera {
    fn default() -> Self {
        Self {
            pan: Vec2::ZERO,
            zoom: 1.,
            angle: 0.,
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
            bounds.extend_with(Pos2::ZERO + Rot2::from_angle(self.angle) * cell);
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

#[derive(Clone, Copy, Default, PartialEq, Eq)]
enum GraphStyle {
    #[default]
    Separated,
    Straight,
    Avoidant,
}
impl GraphStyle {
    fn direct(self) -> bool {
        matches!(self, Self::Separated | Self::Straight)
    }
}
#[derive(Default)]
pub(super) struct Graph {
    groups: groups::Groups,
    pub(super) hide_arrows: bool,
    pub(super) auto_group: bool,
    pub(super) group_click: Option<Vec<User>>,
    style: GraphStyle,
    relationship: super::scope::Relationship,
    hidden: HashSet<usize>,
    additional: HashSet<usize>,
    simulated: Vec<usize>,
    filtered: Option<HashSet<(usize, usize)>>,
    label: NodeLabel,
    links: links::Links,
    expanded: HashSet<usize>,
    label_order: Vec<usize>,
    clusters: std::sync::Arc<clusters::Clusters>,
    ids: HashMap<String, usize>,
    users: Vec<User>,
    edges: HashSet<(usize, usize)>,
    dirty: bool,
    layout_edges: HashSet<(usize, usize)>,
    start_playback: bool,
    playing: bool,
    pins: Vec<usize>,
    cells: Vec<Vec2>,
    pending: Option<watch::Receiver<(Vec<Vec2>, bool)>>,
    camera: Camera,
    fit: bool,
    auto_fit: bool,
    viewport: Option<Rect>,
}
pub(super) fn option_menu<T: Copy + Eq>(
    ui: &mut Ui,
    title: &str,
    key: egui::Key,
    value: &mut T,
    options: &[(T, &str, &str)],
) {
    use egui::{Key, Modifiers};
    let button = ui.button(title);
    let id = button.id.with("options");
    let current = options
        .iter()
        .position(|item| item.0 == *value)
        .unwrap_or(0);
    let shortcut = ui.is_enabled() && ui.input_mut(|i| i.consume_key(Modifiers::CTRL, key));
    if shortcut || button.clicked() {
        ui.memory_mut(|m| {
            if let Some(focus) = m.focused() {
                m.surrender_focus(focus);
            }
            m.toggle_popup(id);
        });
        ui.data_mut(|d| d.insert_temp(id, current));
    }
    let mut index = ui.data_mut(|d| d.get_temp::<usize>(id).unwrap_or(current));
    if ui.memory(|m| m.is_popup_open(id)) {
        let vim = crate::shell::vim(ui.ctx());
        let enter = ui.input_mut(|i| {
            let mut take = |k| i.consume_key(Modifiers::NONE, k);
            if take(Key::ArrowDown)
                || take(Key::ArrowRight)
                || vim && (take(Key::J) || take(Key::L))
            {
                index = (index + 1) % options.len();
            }
            if take(Key::ArrowUp) || take(Key::ArrowLeft) || vim && (take(Key::K) || take(Key::H)) {
                index = (index + options.len() - 1) % options.len();
            }
            take(Key::Enter)
        });
        ui.data_mut(|d| d.insert_temp(id, index));
        if enter {
            *value = options[index].0;
            ui.memory_mut(|m| m.close_popup());
        }
    }
    egui::popup_below_widget(
        ui,
        id,
        &button,
        egui::PopupCloseBehavior::CloseOnClick,
        |ui| {
            ui.set_min_width(145.);
            for (i, &(item, label, hint)) in options.iter().enumerate() {
                let text = if current == i {
                    format!("✓ {label}")
                } else {
                    label.to_owned()
                };
                if ui
                    .selectable_label(i == index, text)
                    .on_hover_text(hint)
                    .clicked()
                {
                    *value = item;
                }
            }
        },
    );
    button.on_hover_text(format!("{}  ·  Ctrl+{}", options[current].1, key.name()));
}
impl Graph {
    pub(super) fn select_additional(&mut self, users: &[User]) {
        self.additional.clear();
        self.additional
            .extend(users.iter().filter_map(|u| self.ids.get(&u.id).copied()));
    }
    pub(super) fn selected_view(&self, users: &[User]) -> Self {
        let mut out = self.empty_view();
        let mut map = HashMap::new();
        for user in users {
            let i = out.add(user, None);
            if let Some(&old) = self.ids.get(&user.id) {
                map.insert(old, i);
            }
        }
        for &(a, b) in self.edges.iter().chain(self.group_edges()) {
            if let (Some(&i), Some(&j)) = (map.get(&a), map.get(&b)) {
                out.edges.insert((i, j));
            }
        }
        out.sync_pins(users);
        out
    }
    fn selection_center(&self, active: Option<usize>) -> Option<Vec2> {
        let mut sum = Vec2::ZERO;
        let mut count = 0;
        for i in active.into_iter().chain(self.additional.iter().copied()) {
            if !self.hidden.contains(&i) {
                if let Some(&q) = self.cells.get(i) {
                    sum += q;
                    count += 1;
                }
            }
        }
        (count > 0).then(|| sum / count as f32)
    }
    pub(super) fn empty_view(&self) -> Self {
        Self {
            groups: self.groups.preferences(),
            label: self.label,
            style: self.style,
            links: self.links.empty(),
            ..Self::default()
        }
    }

    pub(super) fn append(&mut self, other: &Self, skip: Option<&HashSet<String>>) {
        let map: Vec<_> = other
            .users
            .iter()
            .map(|user| {
                (!skip.is_some_and(|ids| ids.contains(&user.id))).then(|| self.add(user, None))
            })
            .collect();
        for &(a, b) in &other.edges {
            if let (Some(i), Some(j)) = (map[a], map[b]) {
                self.edges.insert((i, j));
            }
        }
        self.expanded
            .extend(other.expanded.iter().filter_map(|&i| map[i]));
        self.dirty = true;
    }
    pub(super) fn snapshot(&self, skip: Option<&HashSet<String>>) -> Self {
        let mut next = self.empty_view();
        next.append(self, skip);
        next.camera = self.camera.clone();
        next.cells = self
            .cells
            .iter()
            .zip(&self.users)
            .filter_map(|(&cell, user)| {
                (!skip.is_some_and(|ids| ids.contains(&user.id))).then_some(cell)
            })
            .collect();
        next.fit = self.fit;
        next.auto_fit = self.auto_fit;
        next.playing = self.playing;
        next.layout_edges = next.edges.clone();
        next.start_playback = self.playing;
        if skip.is_none() {
            next.pins = self.pins.clone();
            next.dirty = self.dirty || self.pending.is_some() || self.playing;
            next.rank_labels();
        }
        next
    }
    // A visible neighbor is not necessarily a search root. Keep only the
    // stars of the pins and the incoming target, even when it is already visible.
    pub(super) fn retain_search(&mut self, pins: &[User], target: &User) {
        let roots: HashSet<_> = pins
            .iter()
            .chain(std::iter::once(target))
            .filter_map(|u| self.ids.get(&u.id).copied())
            .collect();
        let mut keep = vec![false; self.users.len()];
        for &i in &roots {
            keep[i] = true;
        }
        let mut prune = false;
        for &(a, b) in &self.edges {
            if roots.contains(&a) || roots.contains(&b) {
                keep[a] = true;
                keep[b] = true;
            } else {
                prune = true;
            }
        }
        if !prune
            && keep.iter().all(|&v| v)
            && self.expanded.is_subset(&roots)
            && pins.iter().all(|u| self.ids.contains_key(&u.id))
        {
            return;
        }
        let mut next = self.empty_view();
        next.playing = self.playing;
        next.start_playback = self.playing;
        next.camera = self.camera.clone();
        let mut map = vec![None; self.users.len()];
        for (old, user) in self.users.iter().enumerate() {
            if !keep[old] {
                continue;
            }
            let i = next.add(user, None);
            map[old] = Some(i);
            if let Some(&cell) = self.cells.get(old) {
                next.cells.push(cell);
            }
            if roots.contains(&old) && self.expanded.contains(&old) {
                next.expanded.insert(i);
            }
        }
        for &(a, b) in &self.edges {
            if roots.contains(&a) || roots.contains(&b) {
                next.edges.insert((map[a].unwrap(), map[b].unwrap()));
            }
        }
        next.layout_edges = next.edges.clone();
        next.fit = self.fit;
        next.auto_fit = self.auto_fit;
        for pin in pins {
            next.add(pin, None);
        }
        next.pins = self.pins.iter().filter_map(|&i| map[i]).collect();
        next.sync_pins(pins);
        *self = next;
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
        self.invalidate_links();
        self.dirty = true;
        self.fit = true;
        i
    }

    pub(super) fn clear_batch(&mut self, rows: &[super::Neighborhood]) {
        self.invalidate_links();
        let roots: HashSet<_> = rows
            .iter()
            .filter_map(|(u, _, _)| self.ids.get(&u.id).copied())
            .collect();
        self.edges
            .retain(|(a, b)| !roots.contains(a) && !roots.contains(b));
        self.dirty = true;
    }
    pub(super) fn update_relationships(
        &mut self,
        user: &User,
        incoming: &[User],
        outgoing: &[User],
    ) {
        if let Some(&root) = self.ids.get(&user.id) {
            let count = self
                .edges
                .iter()
                .filter(|&&(a, b)| a == root || b == root)
                .count();
            if self.expanded.contains(&root)
                && count == incoming.len() + outgoing.len()
                && incoming.iter().all(|u| {
                    self.ids
                        .get(&u.id)
                        .is_some_and(|&i| self.edges.contains(&(i, root)))
                })
                && outgoing.iter().all(|u| {
                    self.ids
                        .get(&u.id)
                        .is_some_and(|&i| self.edges.contains(&(root, i)))
                })
            {
                for item in incoming.iter().chain(outgoing) {
                    self.add(item, None);
                }
                return;
            }
        }
        self.clear_relationships(&user.id);
        self.expand(user, Direction::Incoming, incoming);
        self.expand(user, Direction::Outgoing, outgoing);
    }
    // Replace only the selected account's edges after both complete lists arrive.
    pub(super) fn clear_relationships(&mut self, id: &str) {
        if let Some(&root) = self.ids.get(id) {
            self.invalidate_links();
            let old = self.edges.len();
            self.edges.retain(|&(from, to)| from != root && to != root);
            self.dirty |= old != self.edges.len();
        }
    }

    pub(super) fn expand(&mut self, root: &User, direction: Direction, items: &[User]) {
        let source = self.add(root, None);
        self.dirty |= self.expanded.insert(source);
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
            // Changing the pin polygon changes the boundaries even when all edges already exist.
            if self.style == GraphStyle::Separated && (pins.len() >= 2 || self.pins.len() >= 2) {
                self.start_playback = true;
            }
            self.pins = pins;
            self.invalidate_links();
            self.dirty = true;
        }
    }

    pub(super) fn play_button(&mut self, ui: &mut Ui) {
        if ui
            .button(if self.playing { "⏸" } else { "▶" })
            .on_hover_text(if self.playing { "Pause" } else { "Play" })
            .clicked()
        {
            self.toggle_play();
        }
    }
    pub(super) fn toggle_play(&mut self) {
        self.playing = !self.playing;
        self.start_playback = self.playing;
        if self.playing {
            self.dirty = true;
        } else {
            self.pending = None;
        }
    }
    pub(super) fn footer(&mut self, ui: &mut Ui) {
        for (label, factor) in [("−", 0.8), ("+", 1.25)] {
            if ui.button(label).clicked() {
                self.auto_fit = false;
                self.camera.scale(factor, Vec2::ZERO);
            }
        }
        if ui.button("Fit").clicked() {
            self.fit = true;
        }
        ui.strong(format!(
            "{} users   {} follows",
            self.users.len() - self.hidden.len(),
            self.visible_edges().len()
        ));
        if self.pending.is_some() {
            ui.spinner();
        }
    }
    fn advance(&mut self, ctx: &egui::Context, runtime: &Handle) {
        if std::mem::take(&mut self.dirty) {
            self.refresh_filter();
            self.rank_labels();
            // Selection and unchanged refreshes leave a running layout intact.
            let added = self.cells.len() < self.users.len()
                || !self.visible_edges().is_subset(&self.layout_edges);
            let removed = self.visible_edges().len() < self.layout_edges.len();
            let play = std::mem::take(&mut self.start_playback);
            if added || removed {
                self.layout_edges = self.visible_edges().clone();
            }
            if added || play || (removed && self.playing) {
                self.pending = None;
                let mut edges: Vec<_> = self.visible_edges().iter().copied().collect();
                edges.sort_unstable();
                physics::seed(&mut self.cells, self.users.len());
                self.simulated = (0..self.cells.len())
                    .filter(|i| !self.hidden.contains(i))
                    .collect();
                if self.simulated.len() > 1 {
                    let (tx, rx) = watch::channel((Vec::new(), false));
                    self.pending = Some(rx);
                    let ctx = ctx.clone();
                    let mut map = vec![0; self.users.len()];
                    let points: Vec<_> = self
                        .simulated
                        .iter()
                        .enumerate()
                        .map(|(slot, &i)| {
                            map[i] = slot;
                            self.cells[i]
                        })
                        .collect();
                    let pins = self.pins.iter().map(|&i| map[i]).collect();
                    let playing = self.playing;
                    let clusters = if self.hidden.is_empty() {
                        self.clusters.clone()
                    } else {
                        for (a, b) in &mut edges {
                            *a = map[*a];
                            *b = map[*b];
                        }
                        std::sync::Arc::new(clusters::Clusters::new(
                            points.len(),
                            edges.iter().copied(),
                        ))
                    };
                    let style = self.style;
                    runtime.spawn_blocking(move || {
                        physics::run(points, edges, pins, tx, ctx, playing, clusters, style)
                    });
                    return;
                }
            } else if removed {
                self.pending = None;
            }
        }
        if let Some(rx) = &mut self.pending {
            let done = match rx.has_changed() {
                Ok(false) => return,
                status => {
                    let frame = rx.borrow_and_update();
                    if !frame.0.is_empty() {
                        for (&i, &point) in self.simulated.iter().zip(&frame.0) {
                            self.cells[i] = point;
                        }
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

    pub(super) fn status_ui(&self, ui: &mut Ui, exports: &mut Exports) {
        exports.status(ui);
    }
    pub(super) fn style_ui(&mut self, ui: &mut Ui) {
        let old = self.style;
        option_menu(
            ui,
            "Graph Style ▾",
            egui::Key::G,
            &mut self.style,
            &[
                (
                    GraphStyle::Separated,
                    "Separated",
                    "Push different pinned groups apart. With 3+ pins, reserve the middle for shared connections.",
                ),
                (
                    GraphStyle::Straight,
                    "Straight",
                    "Use straight links without group boundaries. Connections may cross.",
                ),
                (
                    GraphStyle::Avoidant,
                    "Avoidant",
                    "Original curved paths around dense groups",
                ),
            ],
        );
        if old != self.style {
            self.start_playback = true;
            self.dirty = true;
        }
    }
    pub(super) fn labels_ui(&mut self, ui: &mut Ui) {
        let old_label = self.label;
        option_menu(
            ui,
            "Labels ▾",
            egui::Key::L,
            &mut self.label,
            &[
                (NodeLabel::Username, "Username", "Show usernames"),
                (NodeLabel::InstagramId, "IG ID", "Show Instagram IDs"),
                (NodeLabel::None, "None", "Hide labels"),
            ],
        );
        if old_label != self.label && self.auto_fit {
            self.fit = true;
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

        let size = ui.available_size().max(Vec2::splat(1.));
        let choice = self.canvas(ui, selected, size);
        if screenshot {
            exports.capture(ui.ctx(), self.viewport.unwrap());
        }
        choice
    }

    fn keyboard(&mut self, ctx: &egui::Context, active: Option<usize>) {
        use egui::Key;
        if ctx.wants_keyboard_input() || ctx.memory(|m| m.any_popup_open()) {
            return;
        }
        let keys = if crate::shell::vim(ctx) {
            [Key::H, Key::J, Key::K, Key::L]
        } else {
            [
                Key::ArrowLeft,
                Key::ArrowDown,
                Key::ArrowUp,
                Key::ArrowRight,
            ]
        };
        ctx.input(|input| {
            for event in &input.events {
                let egui::Event::Key {
                    key,
                    physical_key,
                    pressed: true,
                    modifiers,
                    ..
                } = event
                else {
                    continue;
                };
                if *key == Key::F && (modifiers.ctrl || modifiers.command) && !modifiers.alt {
                    if let Some(center) = self.selection_center(active) {
                        if modifiers.shift {
                            self.camera.zoom = 1.;
                        }
                        self.camera.pan =
                            -(Rot2::from_angle(self.camera.angle) * center) * self.camera.zoom;
                        self.auto_fit = false;
                        self.fit = false;
                    }
                    continue;
                }
                if modifiers.ctrl || modifiers.command || modifiers.alt {
                    continue;
                }
                if *key == Key::R {
                    let delta = if modifiers.shift { -0.15 } else { 0.15 };
                    let pivot = self.selection_center(active).unwrap_or_else(|| {
                        if self.cells.is_empty() {
                            return Vec2::ZERO;
                        }
                        let mut bounds = Rect::NOTHING;
                        for (i, cell) in self.cells.iter().enumerate() {
                            if self.hidden.contains(&i) {
                                continue;
                            }
                            bounds.extend_with(cell.to_pos2());
                        }
                        bounds.center().to_vec2()
                    });
                    let relative = Rot2::from_angle(self.camera.angle) * pivot * self.camera.zoom;
                    self.camera.pan += relative - Rot2::from_angle(delta) * relative;
                    self.camera.angle += delta;
                } else if modifiers.shift
                    && (matches!(key, Key::Plus | Key::Equals)
                        || *physical_key == Some(Key::Equals))
                {
                    self.camera.scale(1.25, Vec2::ZERO);
                } else if modifiers.shift
                    && (matches!(key, Key::Minus) || *physical_key == Some(Key::Minus))
                {
                    self.camera.scale(0.8, Vec2::ZERO);
                } else if let Some(index) = keys.iter().position(|k| k == key && !modifiers.shift) {
                    self.camera.pan += [-Vec2::X, Vec2::Y, -Vec2::Y, Vec2::X][index] * 32.;
                } else {
                    continue;
                }
                self.auto_fit = false;
                self.fit = false;
            }
        });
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
        let dark = ui.visuals().dark_mode;
        let ink = if dark {
            Color32::WHITE
        } else {
            Color32::from_rgb(21, 39, 60)
        };
        let accent = if dark {
            Color32::GOLD
        } else {
            Color32::from_rgb(170, 87, 0)
        };
        let pin = if dark {
            PIN_RED
        } else {
            Color32::from_rgb(184, 32, 54)
        };
        let paper = if dark {
            Color32::from_black_alpha(210)
        } else {
            Color32::from_white_alpha(235)
        };
        p.rect_filled(
            r.rect,
            4.,
            if dark {
                Color32::from_rgb(15, 23, 34)
            } else {
                Color32::from_rgb(243, 247, 251)
            },
        );
        if self.fit {
            let extra = match self.label {
                NodeLabel::None => Vec2::ZERO,
                NodeLabel::Username => egui::vec2(200., 32.),
                NodeLabel::InstagramId => egui::vec2(130., 32.),
            };
            let visible: Vec<_> = self
                .cells
                .iter()
                .enumerate()
                .filter_map(|(i, &q)| (!self.hidden.contains(&i)).then_some(q))
                .collect();
            let extra = if self.pins.is_empty() {
                extra
            } else {
                extra.max(egui::vec2(250., 42.))
            };
            self.camera.fit(&visible, size - extra.min(size * 0.4));
            self.fit = false;
            self.auto_fit = true;
        }
        let active = selected
            .and_then(|u| self.ids.get(&u.id))
            .copied()
            .filter(|i| !self.hidden.contains(i));
        self.keyboard(ui.ctx(), active);
        let selected_node = |i| active == Some(i) || self.additional.contains(&i);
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
        let turn = Rot2::from_angle(self.camera.angle);
        let pos = |cell: Vec2| center + self.camera.pan + (turn * cell) * self.camera.zoom;

        let radius = (self.camera.zoom * 6.).clamp(2., 8.);
        let collapsed = if self.auto_group {
            self.groups.collapse(&self.cells, self.camera.zoom)
        } else {
            Default::default()
        };
        let badge_at = |i: &usize| collapsed.owner.get(i).map(|&j| &collapsed.badges[j]);
        let badge_hover = pointer.and_then(|at| {
            collapsed
                .badges
                .iter()
                .rev()
                .find(|b| pos(b.center).distance(at) <= 15.)
        });
        let hovered = pointer.filter(|_| badge_hover.is_none()).and_then(|at| {
            self.cells
                .iter()
                .enumerate()
                .filter(|(i, _)| !self.hidden.contains(i) && badge_at(i).is_none())
                .map(|(i, &c)| (i, pos(c).distance(at)))
                .filter(|(_, d)| *d <= radius + 4.)
                .min_by(|a, b| a.1.total_cmp(&b.1))
                .map(|(i, _)| i)
        });
        let edges = self.visible_edges();
        let disks: Vec<_> = self
            .clusters
            .hubs
            .iter()
            .filter_map(|&(hub, r)| {
                let center = *self.cells.get(hub)?;
                let radius = self
                    .clusters
                    .hubs
                    .iter()
                    .filter(|&&(other, _)| other != hub)
                    .filter_map(|&(other, _)| self.cells.get(other))
                    .fold(r, |size, q| size.min((center - *q).length() * 0.45));
                Some((hub, pos(center), radius * self.camera.zoom))
            })
            .collect();
        let mut path = Vec::with_capacity(16);
        let mut drawn = HashSet::new();
        for &(a, b) in edges {
            let (Some(&a_cell), Some(&b_cell)) = (self.cells.get(a), self.cells.get(b)) else {
                continue;
            };
            if self.groups.hidden.contains(&(a, b)) {
                continue;
            }
            let (from, to) = (badge_at(&a), badge_at(&b));
            if from.is_some() || to.is_some() {
                let pair = (
                    from.map_or(a, |g| g.members[0]),
                    to.map_or(b, |g| g.members[0]),
                );
                if pair.0 == pair.1 || !drawn.insert(pair) {
                    continue;
                }
            }
            let (start, end) = (
                pos(from.map_or(a_cell, |g| g.center)),
                pos(to.map_or(b_cell, |g| g.center)),
            );
            if !r.rect.intersects(Rect::from_two_pos(start, end).expand(5.)) {
                continue;
            }
            let delta = end - start;
            let dir = delta.normalized();
            // Reversing direction also reverses the perpendicular lane.
            let shift = if edges.contains(&(b, a)) {
                dir.rot90() * radius * 0.48
            } else {
                Vec2::ZERO
            };

            let color = if let Some(c) = self.groups.colors.get(&(a, b)) {
                *c
            } else if selected_node(a) || selected_node(b) {
                if dark {
                    Color32::LIGHT_BLUE
                } else {
                    Color32::from_rgb(18, 86, 170)
                }
            } else {
                ink.gamma_multiply(if edges.len() > 500 { 0.10 } else { 0.36 })
            };
            let inset = |group: bool| (if group { 15. } else { radius }).min(delta.length() * 0.4);
            if self.style.direct() {
                path.clear();
                path.extend([start + shift, end + shift]);
            } else {
                clusters::route(&mut path, start + shift, end + shift, &disks, a, b);
            }
            let last = path.len() - 1;
            let incoming = (path[last] - path[last - 1]).normalized();
            let outgoing = (path[1] - path[0]).normalized();
            path[0] += outgoing * inset(from.is_some());
            let tip = path[last] - incoming * inset(to.is_some());
            path[last] = tip;
            for segment in path.windows(2) {
                p.line_segment([segment[0], segment[1]], (1., color));
            }
            if self.hide_arrows {
                continue;
            }
            let wing = incoming * (delta.length() * 0.22).min(7.);
            for side in [-0.48, 0.48] {
                p.line_segment([tip, tip - wing + wing.rot90() * side], (1.3, color));
            }
        }
        for (i, &cell) in self.cells.iter().enumerate() {
            if self.hidden.contains(&i) || badge_at(&i).is_some() {
                continue;
            }
            let at = pos(cell);
            if !r.rect.expand(radius).contains(at) {
                continue;
            }
            let color = if self.pins.contains(&i) {
                if selected_node(i) {
                    p.circle_stroke(at, radius + 2., (1.5, accent));
                }
                pin
            } else if selected_node(i) {
                accent
            } else if hovered == Some(i) {
                ink
            } else {
                if dark {
                    Color32::from_rgb(69, 195, 172)
                } else {
                    Color32::from_rgb(0, 125, 112)
                }
            };
            p.circle_filled(at, radius, color);
            if let Some(c) = self.groups.nodes.get(&i) {
                p.circle_stroke(at, radius + 4., (2., *c));
            }
        }
        if self.label != NodeLabel::None || !self.pins.is_empty() {
            // Lay out priority labels first. A small screen-space grid keeps
            // overlap checks local even with thousands of accounts.
            let mut occupied = HashSet::new();
            let priority = [hovered, active].into_iter().flatten();
            let others = self
                .label_order
                .iter()
                .copied()
                .filter(|&i| Some(i) != hovered && Some(i) != active);
            for i in self
                .pins
                .iter()
                .copied()
                .chain(priority.chain(others).filter(|i| !self.pins.contains(i)))
            {
                if self.hidden.contains(&i) || badge_at(&i).is_some() {
                    continue;
                }
                let Some(&cell) = self.cells.get(i) else {
                    continue;
                };
                let at = pos(cell);
                if !r.rect.contains(at) {
                    continue;
                }
                let anchor = at - Vec2::new(0., radius + 4.);
                let tile = |v: f32| (v / 8.).floor() as i32;
                let pinned = self.pins.contains(&i);
                if !pinned && occupied.contains(&(tile(anchor.x), tile(anchor.y - 6.))) {
                    continue;
                }
                let account = &self.users[i];
                let text = if self.pins.contains(&i) {
                    NodeLabel::Username
                        .text(account)
                        .map(|handle| format!("{handle} · {}", account.id))
                        .unwrap_or_else(|| account.id.clone())
                } else if let Some(label) = self.label.text(account) {
                    label
                } else {
                    continue;
                };
                let color = if self.pins.contains(&i) {
                    pin
                } else if selected_node(i) {
                    accent
                } else {
                    ink
                };
                let galley = p.layout_no_wrap(text, egui::FontId::proportional(12.), color);
                let rect = egui::Align2::CENTER_BOTTOM
                    .anchor_size(anchor, galley.size())
                    .expand2(egui::vec2(3., 1.));
                let tiles = |rect: Rect| {
                    (tile(rect.left())..=tile(rect.right())).flat_map(move |x| {
                        (tile(rect.top())..=tile(rect.bottom())).map(move |y| (x, y))
                    })
                };
                let mut placed = None;
                for slot in 0..if pinned { 2 * self.pins.len() } else { 1 } {
                    let step = (slot / 2) as f32 * (rect.height() + 9.);
                    let dy = if slot % 2 == 0 {
                        -step
                    } else {
                        step + rect.height() + 2. * (radius + 4.)
                    };
                    let mut candidate = rect.translate(Vec2::new(0., dy));
                    if pinned {
                        if candidate.top() < r.rect.top() || candidate.bottom() > r.rect.bottom() {
                            continue;
                        }
                        let dx = (r.rect.left() - candidate.left()).max(0.)
                            + (r.rect.right() - candidate.right()).min(0.);
                        candidate = candidate.translate(Vec2::new(dx, 0.));
                    }
                    if !tiles(candidate).any(|key| occupied.contains(&key)) {
                        placed = Some(candidate);
                        break;
                    }
                }
                let Some(rect) = placed else {
                    continue;
                };
                if pinned && (rect.center().y - at.y).abs() > rect.height() + radius + 6. {
                    p.line_segment([at, rect.center()], (1., pin));
                }
                occupied.extend(tiles(rect));
                p.rect_filled(rect, 3., paper);
                p.galley(rect.min + egui::vec2(3., 1.), galley, color);
            }
        }
        for badge in &collapsed.badges {
            let at = pos(badge.center);
            p.circle_filled(at, 15., badge.color);
            if badge.members.iter().any(|&i| selected_node(i)) {
                p.circle_stroke(at, 17., (2., accent));
            }
            let fg = if egui::Rgba::from(badge.color).intensity() > 0.18 {
                Color32::BLACK
            } else {
                Color32::WHITE
            };
            p.text(
                at,
                egui::Align2::CENTER_CENTER,
                badge.members.len(),
                egui::FontId::proportional(12.),
                fg,
            );
            if !badge.name.is_empty() {
                p.text(
                    at - egui::vec2(0., 17.),
                    egui::Align2::CENTER_BOTTOM,
                    badge.name,
                    egui::FontId::proportional(12.),
                    ink,
                );
            }
        }
        if let Some(badge) = badge_hover {
            if r.clicked() {
                self.group_click = Some(
                    badge
                        .members
                        .iter()
                        .map(|&i| self.users[i].clone())
                        .collect(),
                );
            }
            r.on_hover_text(
                badge
                    .members
                    .iter()
                    .map(|&i| identity(&self.users[i]))
                    .collect::<Vec<_>>()
                    .join("\n"),
            );
            return None;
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
        assert_eq!(display.related.followers_only.len(), 300);
        assert_eq!(display.related.following_only.len(), 125);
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
        let root = display.graph.ids[&snapshot.subject.id];
        let one = display.graph.ids["1"];
        let ids = HashMap::from([(snapshot.subject.id.clone(), root), ("1".to_owned(), one)]);
        for at in [None, Some(snapshot.snapshot_at)] {
            let found = links::fetch(local.client.clone(), ids.clone(), at)
                .await
                .unwrap();
            assert_eq!(found.data, HashSet::from([(one, root)]));
        }
        let edges = display.graph.edges.clone();
        display.inspect_node(user(1));
        tokio::time::timeout(std::time::Duration::from_secs(5), async {
            while display.related.lists.is_none() {
                display.load_relationships(&ctx, &local.client, &runtime);
                assert!(display.related.error.is_none());
                tokio::time::sleep(std::time::Duration::from_millis(5)).await;
            }
        })
        .await
        .unwrap();
        assert_eq!(display.related.lists.as_ref().unwrap().1.len(), 1);
        assert_eq!(display.graph.edges, edges);
        display.click_node(user(2), true);
        display.expand_selection(&ctx, &local.client, &runtime);
        tokio::time::timeout(std::time::Duration::from_secs(5), async {
            while display.batch.is_some() {
                display.poll_selection();
                tokio::time::sleep(std::time::Duration::from_millis(5)).await;
            }
        })
        .await
        .unwrap();
        assert!(display.batch_error.is_none());
        for id in ["1", "2"] {
            assert!(display.graph.expanded.contains(&display.graph.ids[id]));
        }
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
    fn copy_merge_and_remove_are_isolated() {
        let mut a = Display::default();
        a.graph.expand(&user(1), Direction::Outgoing, &[user(2)]);
        a.scope.roots.push(user(1));
        a.inspect_node(user(1));
        let mut copy = Display::copy_views(&[&a]).unwrap();
        copy.remove_node();
        assert_eq!(copy.graph.users.len(), 1);
        assert!(copy.graph.edges.is_empty() && copy.scope.roots.is_empty());
        assert_eq!(a.graph.users.len(), 2);
        let mut b = Display::default();
        b.graph.expand(&user(3), Direction::Incoming, &[user(2)]);
        b.scope.roots.push(user(3));
        let mut merged = Display::copy_views(&[&a, &b]).unwrap();
        assert_eq!(merged.graph.users.len(), 3);
        assert_eq!(merged.graph.edges.len(), 2);
        assert_eq!(merged.scope.roots.len(), 2);
        merged.inspect_node(user(2));
        merged.remove_node();
        assert!(merged.graph.edges.is_empty());
        assert_eq!(merged.graph.pins.len(), 2);
        b.scope.at = Some(123);
        assert!(Display::copy_views(&[&a, &b]).is_err());
    }

    #[test]
    fn visible_search_target_drops_previous_unpinned_expansion() {
        let mut d = Display::default();
        d.select_search_result(user(1));
        d.graph
            .update_relationships(&user(1), &[user(2), user(4)], &[user(3)]);
        d.scope.roots.push(user(1));
        d.select_search_result(user(2));
        d.graph
            .update_relationships(&user(2), &[user(5)], &[user(1), user(4), user(3)]);
        d.select_search_result(user(3));
        assert!(!d.graph.ids.contains_key("5"));
        assert!(!d
            .graph
            .edges
            .contains(&(d.graph.ids["2"], d.graph.ids["4"])));
        d.graph
            .update_relationships(&user(3), &[user(1), user(2)], &[user(6)]);
        d.scope.roots.push(user(3));
        d.graph.sync_pins(&d.scope.roots);
        let g = &d.graph;
        let id = |i: usize| g.ids[&i.to_string()];
        assert_eq!(g.expanded, HashSet::from([id(1), id(3)]));
        assert_eq!(
            g.edges,
            HashSet::from([
                (id(2), id(1)),
                (id(4), id(1)),
                (id(1), id(3)),
                (id(2), id(3)),
                (id(3), id(6))
            ])
        );
        assert_eq!(g.users.len(), 5);
    }

    #[test]
    fn search_selection_keeps_only_pinned_neighborhoods() {
        let mut d = Display::default();
        d.graph.expand(&user(1), Direction::Incoming, &[user(2)]);
        d.graph.expand(&user(2), Direction::Outgoing, &[user(3)]);
        d.scope.roots.push(user(1));
        d.select_search_result(user(4));
        assert_eq!(d.graph.users.len(), 3);
        assert!(!d.graph.ids.contains_key("3"));
        assert_eq!(
            d.graph.edges,
            HashSet::from([(d.graph.ids["2"], d.graph.ids["1"])])
        );
        assert_eq!(d.selected.as_ref().unwrap().id, "4");
        d.scope.roots.clear();
        d.select_search_result(user(5));
        assert_eq!(d.graph.users.len(), 1);
        assert!(d.graph.edges.is_empty());
        assert!(d.graph.ids.contains_key("5"));
    }

    #[test]
    fn labels_prioritize_targets_then_degree() {
        let mut g = Graph::default();
        for i in 0..5 {
            g.add(&user(i), None);
        }
        g.edges.extend([(0, 1), (1, 2), (1, 3)]);
        g.expanded.insert(3);
        g.pins.push(4);
        g.rank_labels();
        assert_eq!(g.label_order, [3, 4, 1, 0, 2]);
    }

    #[test]
    fn relationship_filters_restore_full_graph() {
        use crate::display::scope::Relationship::*;
        let mut g = Graph::default();
        g.update_relationships(&user(1), &[user(2), user(3)], &[user(3), user(4)]);
        for (kind, visible, edges) in [
            (Followers, vec![1, 2, 3], 2),
            (Following, vec![1, 3, 4], 2),
            (Mutuals, vec![1, 3], 2),
            (All, vec![1, 2, 3, 4], 4),
        ] {
            g.filter_relationship(kind);
            g.refresh_filter();
            assert_eq!(g.visible_edges().len(), edges);
            for i in 1..=4 {
                assert_eq!(
                    !g.hidden.contains(&g.ids[&i.to_string()]),
                    visible.contains(&i)
                );
            }
        }
    }
    #[test]
    fn selected_label_is_drawn_above_node() {
        let ctx = Context::default();
        let mut g = Graph::default();
        let mut account = user(42);
        account.username = Some("test_user".into());
        g.add(&account, None);
        g.cells.push(Vec2::ZERO);
        g.pins.push(0);
        for mode in [NodeLabel::Username, NodeLabel::InstagramId, NodeLabel::None] {
            let expected = Some("@test_user · 42");
            g.label = mode;
            let output = ctx.run(RawInput::default(), |ctx| {
                CentralPanel::default().show(ctx, |ui| {
                    g.canvas(ui, Some(&account), egui::vec2(400., 300.));
                });
            });
            let label = output.shapes.iter().find_map(|shape| {
                if let egui::Shape::Text(t) = &shape.shape {
                    assert!(t.pos.y + t.galley.size().y < g.viewport.unwrap().center().y);
                    assert_eq!(t.galley.job.sections[0].format.color, PIN_RED);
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
    fn multi_selection_creates_independent_pinned_view_and_deletes_together() {
        let mut d = Display::default();
        d.graph
            .expand(&user(1), Direction::Outgoing, &[user(2), user(3), user(4)]);
        d.click_node(user(1), false);
        d.click_node(user(2), true);
        d.click_node(user(3), true);
        d.click_node(user(2), true);
        assert_eq!(
            d.selection().map(|u| u.id.as_str()).collect::<Vec<_>>(),
            ["1", "3"]
        );
        let copy = d.selected_view().unwrap().unwrap();
        assert_eq!(copy.graph.pins, [0, 1]);
        assert_eq!(copy.graph.users.len(), 2);
        assert_eq!(copy.graph.edges, HashSet::from([(0, 1)]));
        assert_eq!(copy.scope.roots.len(), 2);
        assert!(d.scope.roots.is_empty());
        d.remove_node();
        assert_eq!(d.graph.users.len(), 2);
        assert!(d.graph.ids.contains_key("2") && d.graph.ids.contains_key("4"));
        assert!(d.graph.edges.is_empty());
        assert!(d.selected_view().unwrap().is_none());
        d.click_node(user(2), false);
        d.click_node(user(4), true);
        d.click_node(user(4), true);
        assert_eq!(d.selected.as_ref().unwrap().id, "2");
        d.click_node(user(2), true);
        assert!(d.selected.is_none());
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
                        display.inspect_node(user);
                    }
                });
            });
        }
        assert_eq!(display.selected.as_ref().unwrap().id, "2");
        assert!(display.direction.is_none());
        assert!(display.inspect_only);
        assert_eq!(display.graph.users.len(), 2);
    }

    #[test]
    fn keyboard_menu_selects_only_on_enter() {
        use egui::{Key, Modifiers};
        for vim in [false, true] {
            let ctx = Context::default();
            ctx.data_mut(|d| d.insert_temp(egui::Id::new("vim movement"), vim));
            let mut g = Graph::default();
            let mut press = |key, modifiers| {
                let input = RawInput {
                    modifiers,
                    events: vec![Event::Key {
                        key,
                        physical_key: Some(key),
                        pressed: true,
                        repeat: false,
                        modifiers,
                    }],
                    ..Default::default()
                };
                let _ = ctx.run(input, |ctx| {
                    CentralPanel::default().show(ctx, |ui| g.labels_ui(ui));
                });
                g.label
            };
            assert!(press(Key::L, Modifiers::CTRL) == NodeLabel::None);
            assert!(ctx.memory(|m| m.any_popup_open()));
            assert!(
                press(if vim { Key::J } else { Key::ArrowDown }, Modifiers::NONE)
                    == NodeLabel::None
            );
            assert!(press(Key::Enter, Modifiers::NONE) == NodeLabel::Username);
            assert!(!ctx.memory(|m| m.any_popup_open()));
        }
    }

    #[tokio::test]
    async fn existing_search_and_refresh_preserve_layout() {
        let mut d = Display::default();
        let ctx = Context::default();
        let runtime = Handle::current();
        d.graph
            .expand(&user(1), Direction::Incoming, &[user(2), user(3)]);
        d.graph.advance(&ctx, &runtime);
        let worker = d.graph.pending.as_ref().unwrap().clone();
        let cells = d.graph.cells.clone();
        d.scope.roots.push(user(1));
        d.inspect_node(user(2));
        assert!(d.inspect_only && !d.graph.dirty);
        d.select_search_result(user(1));
        d.graph
            .update_relationships(&user(1), &[user(3), user(2)], &[]);
        assert!(!d.inspect_only && !d.graph.dirty);
        d.select_search_result(user(2));
        assert!(!d.inspect_only && !d.graph.dirty);
        assert_eq!(d.graph.cells, cells);
        d.graph.clear_relationships("1");
        d.graph
            .expand(&user(1), Direction::Incoming, &[user(3), user(2)]);
        d.graph.advance(&ctx, &runtime);
        assert!(worker.same_channel(d.graph.pending.as_ref().unwrap()));
        assert_eq!(d.graph.users.len(), 3);
        d.graph
            .update_relationships(&user(2), &[user(4)], &[user(1)]);
        assert_eq!(d.graph.users.len(), 4);
        assert!(d.graph.dirty);
        assert_eq!(d.graph.edges.len(), 3);
    }

    #[test]
    fn rotation_holds_pivot_after_pan_and_zoom() {
        let ctx = Context::default();
        for (active, multi) in [(Some(1), false), (None, false), (Some(1), true)] {
            let mut g = Graph::default();
            g.cells = vec![egui::vec2(20., 10.), egui::vec2(100., 70.)];
            g.camera.pan = egui::vec2(-38., 112.);
            g.camera.zoom = 2.5;
            g.camera.angle = 0.3;
            let pivot = if multi {
                g.cells
                    .extend([egui::vec2(30., 10.), egui::vec2(-400., -400.)]);
                g.additional.extend([0, 2]);
                egui::vec2(50., 30.)
            } else if active.is_some() {
                g.cells[1]
            } else {
                egui::vec2(60., 40.)
            };
            let project =
                |camera: &Camera| camera.pan + Rot2::from_angle(camera.angle) * pivot * camera.zoom;
            let before = project(&g.camera);
            let input = RawInput {
                events: vec![Event::Key {
                    key: egui::Key::R,
                    physical_key: None,
                    pressed: true,
                    repeat: false,
                    modifiers: Default::default(),
                }],
                ..Default::default()
            };
            let _ = ctx.run(input, |ctx| g.keyboard(ctx, active));
            assert!((before - project(&g.camera)).length() < 0.001);
        }
    }

    #[test]
    fn graph_keyboard_shortcuts() {
        use egui::{Key, Modifiers};
        let ctx = Context::default();
        let mut g = Graph::default();
        let press = |g: &mut Graph, key, modifiers| {
            let input = RawInput {
                modifiers,
                events: vec![Event::Key {
                    key,
                    physical_key: Some(key),
                    pressed: true,
                    repeat: false,
                    modifiers,
                }],
                ..Default::default()
            };
            let _ = ctx.run(input, |ctx| g.keyboard(ctx, None));
        };
        press(&mut g, Key::R, Modifiers::NONE);
        assert!(g.camera.angle > 0.);
        press(&mut g, Key::R, Modifiers::SHIFT);
        assert_eq!(g.camera.angle, 0.);
        press(&mut g, Key::Plus, Modifiers::SHIFT);
        assert_eq!(g.camera.zoom, 1.25);
        press(&mut g, Key::Minus, Modifiers::SHIFT);
        assert_eq!(g.camera.zoom, 1.);
        press(&mut g, Key::ArrowLeft, Modifiers::NONE);
        assert_eq!(g.camera.pan.x, -32.);
        ctx.data_mut(|d| d.insert_temp(egui::Id::new("vim movement"), true));
        press(&mut g, Key::ArrowLeft, Modifiers::NONE);
        press(&mut g, Key::L, Modifiers::NONE);
        assert_eq!(g.camera.pan, Vec2::ZERO);
        g.cells = vec![egui::vec2(8., 6.), egui::vec2(2., 4.)];
        g.additional.extend([0, 1]);
        g.camera.zoom = 0.5;
        press(&mut g, Key::F, Modifiers::CTRL);
        assert_eq!(g.camera.pan, egui::vec2(-2.5, -2.5));
        assert_eq!(g.camera.zoom, 0.5);
        press(&mut g, Key::F, Modifiers::CTRL | Modifiers::SHIFT);
        assert_eq!(g.camera.pan, egui::vec2(-5., -5.));
        assert_eq!(g.camera.zoom, 1.);
        g.camera.pan = Vec2::ZERO;
        press(&mut g, Key::R, Modifiers::CTRL);
        assert_eq!(g.camera.angle, 0.);
    }

    #[test]
    fn zoom_preserves_anchor() {
        let mut cam = Camera {
            pan: Vec2::new(80., 60.),
            zoom: 1.,
            angle: 0.,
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
