use super::*;
use std::collections::BTreeSet as Set;
type Pair = (usize, usize);
const PALETTE: [u32; 8] = [
    0x4d9dff, 0xb47cff, 0xff6f91, 0x37cdb5, 0xff9f43, 0x8bcf4d, 0x5f7cff, 0xd8c34d,
];

#[derive(Clone)]
struct Style {
    name: String,
    color: Color32,
    invisible: bool,
    plain: bool,
    outline: bool,
}
#[derive(Default)]
pub(super) struct Groups {
    allow_outliers: bool,
    tolerance: Option<usize>,
    filter: String,
    menu_height: Option<f32>,
    invisible: bool,
    // Member id -> number of missing mutual relationships to the strict core.
    outliers: HashMap<Vec<String>, HashMap<String, usize>>,
    minimum: Option<usize>,
    styles: HashMap<Vec<String>, Style>,
    members: Vec<(Vec<String>, Vec<usize>)>,
    pub(super) colors: HashMap<Pair, Color32>,
    pub(super) nodes: HashMap<usize, Color32>,
    pub(super) hidden: HashSet<Pair>,
    truncated: bool,
}

// Pivoted Bron–Kerbosch. Each branch reports only maximal mutual cliques.
fn visit(
    adj: &[Set<usize>],
    min: usize,
    path: &mut Vec<usize>,
    mut candidates: Set<usize>,
    mut excluded: Set<usize>,
    out: &mut Vec<Vec<usize>>,
    budget: &mut usize,
) {
    if path.len() + candidates.len() < min || *budget == 0 {
        return;
    }
    *budget -= 1;
    if candidates.is_empty() && excluded.is_empty() {
        out.push(path.clone());
        return;
    }
    let pivot = *candidates
        .union(&excluded)
        .max_by_key(|&&i| adj[i].len())
        .unwrap();
    let branches: Vec<_> = candidates.difference(&adj[pivot]).copied().collect();
    for i in branches {
        if *budget == 0 {
            break;
        }
        path.push(i);
        visit(
            adj,
            min,
            path,
            candidates.intersection(&adj[i]).copied().collect(),
            excluded.intersection(&adj[i]).copied().collect(),
            out,
            budget,
        );
        path.pop();
        candidates.remove(&i);
        excluded.insert(i);
    }
}
impl Groups {
    pub(super) fn preferences(&self) -> Self {
        Self {
            minimum: self.minimum,
            menu_height: self.menu_height,
            allow_outliers: self.allow_outliers,
            tolerance: self.tolerance,
            invisible: self.invisible,
            styles: self.styles.clone(),
            ..Default::default()
        }
    }
    fn paint(&mut self) {
        self.colors.clear();
        self.nodes.clear();
        self.hidden.clear();
        if self.invisible {
            return;
        }
        let mut visible = HashSet::new();
        for (key, m) in &self.members {
            let style = &self.styles[key];
            if style.invisible {
                continue;
            }
            let extras = self.outliers.get(key);
            let core: Vec<_> = m
                .iter()
                .enumerate()
                .filter_map(|(i, &a)| {
                    if extras.is_some_and(|e| e.contains_key(&key[i])) {
                        if !style.plain {
                            self.nodes.insert(a, Color32::from_rgb(235, 148, 33));
                        }
                        None
                    } else {
                        Some(a)
                    }
                })
                .collect();
            let m = &core;
            for (i, &a) in m.iter().enumerate() {
                if !style.plain {
                    self.nodes.entry(a).or_insert(style.color);
                }
                for (j, &b) in m.iter().enumerate() {
                    if i == j {
                        continue;
                    }
                    if style.outline && i.abs_diff(j) != 1 && i.abs_diff(j) != m.len() - 1 {
                        self.hidden.insert((a, b));
                        continue;
                    }
                    visible.insert((a, b));
                    if !style.plain {
                        self.colors.entry((a, b)).or_insert(style.color);
                    }
                }
            }
        }
        self.hidden.retain(|p| !visible.contains(p));
    }
}
fn eye(ui: &mut Ui, hidden: &mut bool) -> bool {
    let response = ui.add(egui::Button::new("").min_size(egui::vec2(26., 22.)));
    let clicked = response.clicked();
    if clicked {
        *hidden = !*hidden;
    }
    let c = response.rect.center();
    let stroke = egui::Stroke::new(1.5_f32, ui.visuals().text_color());
    let p = ui.painter();
    for sign in [-1., 1.] {
        p.add(egui::Shape::line(
            (-9..=9)
                .map(|x| {
                    let x = x as f32;
                    c + egui::vec2(x, sign * 5. * (1. - (x / 9.).powi(2)))
                })
                .collect(),
            stroke,
        ));
    }
    p.circle_filled(c, 2.4, stroke.color);
    if *hidden {
        p.line_segment([c - egui::vec2(9., 8.), c + egui::vec2(9., 8.)], stroke);
    }
    response.on_hover_text(if *hidden {
        "Show group on graph"
    } else {
        "Hide group on graph"
    });
    clicked
}
fn matches_members(users: &[User], members: &[usize], filter: &str) -> bool {
    filter
        .split(|c: char| c == ',' || c.is_whitespace())
        .map(|s| s.trim_start_matches('@'))
        .filter(|s| !s.is_empty())
        .all(|term| {
            let term = term.to_lowercase();
            members.iter().any(|&i| {
                let u = &users[i];
                u.id.to_lowercase().contains(&term) || identity(u).to_lowercase().contains(&term)
            })
        })
}
impl Graph {
    pub(in crate::display) fn selection_title(&self, mut ids: Vec<String>) -> String {
        ids.sort();
        if let Ok(index) = self
            .groups
            .members
            .binary_search_by(|(key, _)| key.cmp(&ids))
        {
            let name = self.groups.styles[&ids].name.trim();
            let title = if name.is_empty() {
                format!("Group {}", index + 1)
            } else {
                name.to_owned()
            };
            return format!("{title} ({} users)", ids.len());
        }
        format!("{} users selected", ids.len())
    }
    pub(in crate::display) fn selected_outliers(
        &self,
        mut key: Vec<String>,
    ) -> Option<&HashMap<String, usize>> {
        key.sort();
        self.groups.outliers.get(&key)
    }

    pub(super) fn rebuild_groups(&mut self) {
        let edges = self.group_edges();
        let mut adj = vec![Set::new(); self.users.len()];
        for &(a, b) in edges {
            if a != b
                && !self.hidden.contains(&a)
                && !self.hidden.contains(&b)
                && edges.contains(&(b, a))
            {
                adj[a].insert(b);
            }
        }
        let min = self.groups.minimum.unwrap_or(3);
        let mut found = vec![];
        let candidates = (0..adj.len())
            .filter(|&i| adj[i].len() >= min - 1)
            .collect();
        let mut budget = 50000;
        visit(
            &adj,
            min,
            &mut vec![],
            candidates,
            Set::new(),
            &mut found,
            &mut budget,
        );
        self.groups.truncated = budget == 0;
        self.groups.members = found
            .into_iter()
            .map(|mut m| {
                m.sort_by_key(|&i| &self.users[i].id);
                (m.iter().map(|&i| self.users[i].id.clone()).collect(), m)
            })
            .collect();
        self.groups.outliers.clear();
        if self.groups.allow_outliers {
            let tolerance = self.groups.tolerance.unwrap_or(1);
            // Largest core wins ties, then stable user IDs. Never chain additions.
            self.groups
                .members
                .sort_by(|a, b| b.1.len().cmp(&a.1.len()).then(a.0.cmp(&b.0)));
            let mut seen = HashSet::new();
            let mut merged = vec![];
            for (original, mut members) in std::mem::take(&mut self.groups.members) {
                let core: HashSet<_> = members.iter().copied().collect();
                let mut counts = HashMap::new();
                for &i in &members {
                    for &j in &adj[i] {
                        if !core.contains(&j) {
                            *counts.entry(j).or_insert(0usize) += 1;
                        }
                    }
                }
                let mut extras = HashMap::new();
                for (j, count) in counts {
                    let missing = core.len() - count;
                    if missing <= tolerance {
                        members.push(j);
                        extras.insert(self.users[j].id.clone(), missing);
                    }
                }
                members.sort_by_key(|&i| &self.users[i].id);
                let key: Vec<_> = members.iter().map(|&i| self.users[i].id.clone()).collect();
                if !seen.insert(key.clone()) {
                    continue;
                }
                if !extras.is_empty() {
                    if let Some(style) = self.groups.styles.get(&original).cloned() {
                        self.groups.styles.entry(key.clone()).or_insert(style);
                    }
                    self.groups.outliers.insert(key.clone(), extras);
                }
                merged.push((key, members));
            }
            self.groups.members = merged;
        }
        self.groups.members.sort_unstable();
        self.groups.members.dedup_by(|a, b| a.0 == b.0);
        for (i, (key, _)) in self.groups.members.iter().enumerate() {
            let rgb = PALETTE[i % 8].to_be_bytes();
            self.groups
                .styles
                .entry(key.clone())
                .or_insert_with(|| Style {
                    name: String::new(),
                    color: Color32::from_rgb(rgb[1], rgb[2], rgb[3]),
                    invisible: false,
                    plain: false,
                    outline: false,
                });
        }
        self.groups.paint();
    }
    pub(in crate::display) fn groups_ui(
        &mut self,
        ui: &mut Ui,
        active: Option<&User>,
        additional: &[User],
    ) -> Option<Vec<User>> {
        let mut selected = None;
        ui.label("Strength");
        let value = self.groups.minimum.get_or_insert(3);
        let old = *value;
        if ui
            .add_enabled(old > 3, egui::Button::new("↓"))
            .on_hover_text("Decrease strength")
            .clicked()
        {
            *value -= 1;
        }
        ui.add(egui::DragValue::new(value).range(3..=usize::MAX).speed(0.1))
            .on_hover_text("Minimum size of a fully reciprocal group");
        if ui.button("↑").on_hover_text("Increase strength").clicked() {
            *value = value.saturating_add(1);
        }
        if *value != old {
            self.rebuild_groups();
        }
        let g = &mut self.groups;
        let mut changed = false;
        let mut rebuild = false;
        ui.menu_button(format!("Reciprocal groups ({})", g.members.len()), |ui| {
            ui.set_min_width(360.);
            ui.horizontal(|ui| {
                changed |= eye(ui, &mut g.invisible);
                ui.label("All groups");
                ui.menu_button("Outlier options", |ui| {
                    rebuild |= ui
                        .checkbox(&mut g.allow_outliers, "Allow outliers")
                        .changed();
                    ui.add_enabled_ui(g.allow_outliers, |ui| {
                        ui.horizontal(|ui| {
                            ui.label("Missing mutuals");
                            rebuild |= ui
                                .add(
                                    egui::DragValue::new(g.tolerance.get_or_insert(1))
                                        .range(1..=usize::MAX)
                                        .speed(0.1),
                                )
                                .changed();
                        });
                    });
                    ui.weak("Each outlier must have at least one mutual link to the core.");
                });
            });
            ui.horizontal(|ui| {
                ui.add(
                    egui::TextEdit::singleline(&mut g.filter)
                        .desired_width(275.)
                        .hint_text("Members: @handle, name or ID"),
                );
                if ui.small_button("Clear").clicked() {
                    g.filter.clear();
                }
            });
            ui.weak("Separate members with commas. All terms must match.");
            let mut shown = 0;
            ui.weak("Select a group, then R to rotate or + for a pinned tab.");
            if g.truncated {
                ui.label("Partial results — group search limit reached.");
            }
            if g.members.is_empty() {
                ui.label("No reciprocal groups at this strength.");
            }
            let limit = (ui.ctx().screen_rect().bottom() - ui.cursor().top() - 50.).max(90.);
            let height = g.menu_height.unwrap_or(560.).clamp(90., limit);
            let list = egui::ScrollArea::vertical()
                .auto_shrink([false, g.menu_height.is_none()])
                .max_height(height)
                .show(ui, |ui| {
                    for (index, (key, m)) in g.members.iter().enumerate() {
                        if !matches_members(&self.users, m, &g.filter) {
                            continue;
                        }
                        shown += 1;
                        let extras = g.outliers.get(key);
                        ui.push_id(key, |ui| {
                            let style = g.styles.get_mut(key).unwrap();
                            let current = key.len() == additional.len() + 1
                                && active.is_some_and(|u| key.contains(&u.id))
                                && additional.iter().all(|u| key.contains(&u.id));
                            ui.horizontal(|ui| {
                                changed |= eye(ui, &mut style.invisible);
                                changed |= ui.color_edit_button_srgba(&mut style.color).changed();
                                ui.add(
                                    egui::TextEdit::singleline(&mut style.name)
                                        .desired_width(130.)
                                        .hint_text(format!("Group {}", index + 1)),
                                );
                                if ui
                                    .selectable_label(current, format!("Select {} users", m.len()))
                                    .on_hover_text(
                                        m.iter()
                                            .map(|&i| {
                                                let user = &self.users[i];
                                                let label = identity(user);
                                                if extras.is_some_and(|e| e.contains_key(&user.id))
                                                {
                                                    format!("{label} (outlier)")
                                                } else {
                                                    label
                                                }
                                            })
                                            .collect::<Vec<_>>()
                                            .join("\n"),
                                    )
                                    .clicked()
                                {
                                    selected =
                                        Some(m.iter().map(|&i| self.users[i].clone()).collect());
                                    ui.close_menu();
                                }
                            });
                            ui.horizontal(|ui| {
                                if let Some(extras) = extras {
                                    ui.label(format!("Outliers: {}", extras.len()));
                                }
                                changed |= ui.checkbox(&mut style.plain, "Plain").changed();
                                changed |= ui.checkbox(&mut style.outline, "Outline").changed();
                            });
                            ui.separator();
                        });
                    }
                });
            let (rect, drag) =
                ui.allocate_exact_size(egui::vec2(ui.available_width(), 16.), Sense::drag());
            let drag = drag
                .on_hover_cursor(egui::CursorIcon::ResizeVertical)
                .on_hover_text("Drag to resize groups");
            ui.painter().rect_filled(
                Rect::from_center_size(rect.center(), egui::vec2(52., 5.)),
                3.,
                ui.style().interact(&drag).fg_stroke.color,
            );
            if drag.dragged() {
                g.menu_height =
                    Some((list.inner_rect.height() + drag.drag_delta().y).clamp(90., limit));
                ui.ctx().request_repaint();
            }
            if shown == 0 && !g.members.is_empty() {
                ui.weak("No groups match these members.");
            }
        });
        if rebuild {
            self.rebuild_groups();
        } else if changed {
            g.paint();
        }
        selected
    }
}

#[test]
fn complete_network_is_one_group() {
    for n in [11, 12] {
        let mut g = Graph::default();
        for i in 0..n {
            g.add(
                &crate::display::tests::page(&[&i.to_string()]).items[0],
                None,
            );
        }
        for a in 0..n {
            for b in 0..n {
                if a != b {
                    g.edges.insert((a, b));
                }
            }
        }
        for min in [3, n, n + 1, 3] {
            g.groups.minimum = Some(min);
            g.rebuild_groups();
            assert_eq!(g.groups.members.len(), usize::from(min <= n));
            if min <= n {
                assert_eq!(g.groups.members[0].1.len(), n);
            }
        }
    }
}
#[test]
fn overlapping_groups_keep_shared_chords_and_styles() {
    let mut g = Graph::default();
    let users = crate::display::tests::page(&["a", "b", "c", "d", "e"]).items;
    for u in &users {
        g.add(u, None);
    }
    for m in [&[0, 1, 2, 3][..], &[0, 2, 4][..]] {
        for &a in m {
            for &b in m {
                if a != b {
                    g.edges.insert((a, b));
                }
            }
        }
    }
    g.edges.insert((1, 4));
    g.rebuild_groups();
    assert_eq!(g.groups.members.len(), 2);
    let key = g.groups.members[0].0.clone();
    let style = g.groups.styles.get_mut(&key).unwrap();
    style.name = "Team".into();
    style.color = Color32::GREEN;
    style.outline = true;
    g.groups.paint();
    assert_eq!(g.selection_title(key.clone()), "Team (4 users)");
    assert!(g.groups.hidden.contains(&(1, 3)));
    assert!(!g.groups.hidden.contains(&(0, 2)));
    assert_eq!(g.groups.colors[&(0, 1)], Color32::GREEN);
    g.groups.minimum = Some(4);
    g.rebuild_groups();
    assert_eq!(g.groups.members.len(), 1);
    assert!(g.groups.hidden.contains(&(0, 2)));
    let mut tab = g.selected_view(&users[..4]);
    tab.rebuild_groups();
    assert_eq!(tab.groups.styles[&key].name, "Team");
    assert_eq!(tab.pins.len(), 4);
}

pub(super) struct Badge<'a> {
    pub center: Vec2,
    pub members: &'a [usize],
    pub name: &'a str,
    pub color: Color32,
}
#[derive(Default)]
pub(super) struct Collapsed<'a> {
    pub badges: Vec<Badge<'a>>,
    pub owner: HashMap<usize, usize>,
}
impl Groups {
    pub(super) fn collapse(&self, cells: &[Vec2], zoom: f32) -> Collapsed<'_> {
        let mut out = Collapsed::default();
        if self.invisible {
            return out;
        }
        // Measure in screen points. Increase the permitted spread at lower zoom.
        let tolerance = 12.0 + 18.0 * (1.0 - zoom).clamp(0., 1.);
        let mut order: Vec<_> = self.members.iter().collect();
        order.sort_by_key(|(_, m)| std::cmp::Reverse(m.len()));
        for (key, m) in order {
            if self.styles[key].invisible {
                continue;
            }
            if m.iter()
                .any(|i| *i >= cells.len() || out.owner.contains_key(i))
            {
                continue;
            }
            let center = m.iter().fold(Vec2::ZERO, |sum, &i| sum + cells[i]) / m.len() as f32;
            if m.iter()
                .any(|&i| (cells[i] - center).length() * zoom > tolerance)
            {
                continue;
            }
            let style = &self.styles[key];
            for &i in m {
                out.owner.insert(i, out.badges.len());
            }
            out.badges.push(Badge {
                center,
                members: m,
                name: &style.name,
                color: if style.plain {
                    Color32::GRAY
                } else {
                    style.color
                },
            });
        }
        out
    }
}
#[test]
fn collapse_is_zoom_dependent_and_never_merges_unrelated_neighbors() {
    let mut g = Graph::default();
    for u in &crate::display::tests::page(&["a", "b", "c", "d"]).items {
        g.add(u, None);
    }
    g.edges
        .extend([(0, 1), (1, 0), (0, 2), (2, 0), (1, 2), (2, 1), (3, 0)]);
    g.rebuild_groups();
    let cells = [
        egui::vec2(-40., 0.),
        Vec2::ZERO,
        egui::vec2(40., 0.),
        Vec2::ZERO,
    ];
    assert!(g.groups.collapse(&cells, 1.).badges.is_empty());
    let c = g.groups.collapse(&cells, 0.5);
    assert_eq!(c.badges.len(), 1);
    assert_eq!(c.badges[0].center, Vec2::ZERO);
    assert!(!c.owner.contains_key(&3));
    assert!(g.groups.collapse(&cells[..2], 0.1).badges.is_empty());
}

#[test]
fn tolerant_groups_merge_and_restore_without_changing_edges() {
    let mut g = Graph::default();
    let mut users = crate::display::tests::page(&["1", "2", "3", "4", "5", "6"]).items;
    users[0].username = Some("Alpha".into());
    users[3].name = Some("Delta".into());
    for u in &users {
        g.add(u, None);
    }
    for a in 0..4 {
        for b in 0..4 {
            if a != b && (a, b) != (3, 2) {
                g.edges.insert((a, b));
            }
        }
    }
    g.edges.extend([(4, 0), (0, 4), (5, 0)]);
    let edges = g.edges.clone();
    g.rebuild_groups();
    assert_eq!(g.groups.members.len(), 2);
    g.groups.allow_outliers = true;
    g.rebuild_groups();
    assert_eq!(g.groups.members.len(), 1);
    let (key, m) = g.groups.members[0].clone();
    assert_eq!(m, vec![0, 1, 2, 3]);
    assert_eq!(g.groups.outliers[&key]["4"], 1);
    assert!(matches_members(&users, &m, "@ALPHA, delta 2"));
    assert!(!matches_members(&users, &m, "alpha, 5"));
    assert_ne!(g.groups.nodes[&0], g.groups.nodes[&3]);
    g.groups.styles.get_mut(&key).unwrap().invisible = true;
    g.groups.paint();
    assert!(g.groups.nodes.is_empty() && g.groups.colors.is_empty());
    assert!(g.groups.collapse(&[Vec2::ZERO; 6], 0.1).badges.is_empty());
    g.groups.tolerance = Some(2);
    g.rebuild_groups();
    assert_eq!(g.groups.members[0].1, vec![0, 1, 2, 3, 4]);
    g.groups.invisible = true;
    g.groups.paint();
    assert!(g.groups.nodes.is_empty());
    g.groups.allow_outliers = false;
    g.rebuild_groups();
    assert_eq!(g.groups.members.len(), 2);
    assert_eq!(g.edges, edges);
}
