use super::Graph;
use eframe::egui;
use search_kit::api::{Client, Direction, Pending, Reply, Response};
use std::collections::{HashMap, HashSet};
use tokio::runtime::Handle;
type Edges = HashSet<(usize, usize)>;
#[derive(Default, Clone, Copy, PartialEq, Eq)]
enum Mode {
    #[default]
    Raw,
    All,
    Expanded,
}
#[derive(Default)]
pub(super) struct Links {
    mode: Mode,
    edges: Option<Edges>,
    pending: Option<Pending<Edges>>,
    error: Option<String>,
}
pub(super) async fn fetch(
    client: Client,
    ids: HashMap<String, usize>,
    at: Option<u64>,
) -> Response<Edges> {
    let mut data = Edges::new();
    let request_id = if at.is_none() {
        let reply = client.graph_all().await?;
        for edge in reply.data.edges {
            if let (Some(&a), Some(&b)) = (ids.get(&edge.follower_id), ids.get(&edge.followed_id)) {
                if a != b {
                    data.insert((a, b));
                }
            }
        }
        reply.request_id
    } else {
        let mut last = String::new();
        for (id, &a) in &ids {
            let reply = super::super::all_neighbors(&client, id, Direction::Outgoing, at).await?;
            last = reply.request_id;
            for user in reply.data {
                if let Some(&b) = ids.get(&user.id) {
                    if a != b {
                        data.insert((a, b));
                    }
                }
            }
        }
        last
    };
    Ok(Reply { data, request_id })
}
#[cfg(test)]
mod tests {
    use super::*;
    use eframe::egui::{Context, Event, Key, Modifiers, RawInput};
    #[test]
    fn unpinned_groups_are_independent_of_drawn_links() {
        let mut graph = Graph::default();
        let users = crate::display::tests::page(&["pin", "a", "b", "c"]).items;
        for u in &users {
            graph.add(u, None);
        }
        graph.sync_pins(&users[..1]);
        graph.edges.extend([(1, 0), (2, 0), (0, 3)]);
        let mut all = graph.edges.clone();
        all.extend([(1, 2), (2, 1), (2, 3), (3, 2), (1, 3), (3, 1)]);
        graph.links.edges = Some(all);
        for mode in [Mode::Raw, Mode::Expanded, Mode::All] {
            graph.links.mode = mode;
            graph.refresh_filter();
            graph.rebuild_groups();
            assert_eq!(
                graph.visible_edges().len(),
                match mode {
                    Mode::Raw => 3,
                    Mode::Expanded => 0,
                    Mode::All => 9,
                }
            );
            assert_eq!(graph.groups.nodes.len(), 3);
            assert!(!graph.groups.nodes.contains_key(&0));
            assert_eq!(graph.selected_view(&users[1..]).edges.len(), 6);
        }
        graph.relationship = crate::display::scope::Relationship::Followers;
        graph.refresh_filter();
        graph.rebuild_groups();
        assert!(graph.groups.nodes.is_empty());
    }
    #[tokio::test]
    async fn open_interconnections_from_search_and_select() {
        let ctx = Context::default();
        let mut display = crate::display::Display::default();
        let client = Client::new(
            "http://127.0.0.1:1",
            None,
            std::time::Duration::from_secs(1),
        )
        .unwrap();
        for (key, modifiers) in [
            (Key::Space, Modifiers::NONE),
            (Key::I, Modifiers::CTRL),
            (Key::ArrowDown, Modifiers::NONE),
            (Key::Enter, Modifiers::NONE),
        ] {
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
                egui::CentralPanel::default()
                    .show(ctx, |ui| display.show(ui, &client, &Handle::current()));
            });
        }
        assert!(display.graph.links.mode == Mode::All);
        assert!(!ctx.memory(|m| m.any_popup_open()));
    }
}
impl Links {
    pub(super) fn empty(&self) -> Self {
        Self {
            mode: self.mode,
            ..Default::default()
        }
    }
}
impl Graph {
    pub(in crate::display) fn invalidate_links(&mut self) {
        self.dirty |= self.links.edges.is_some();
        self.links = Links {
            mode: self.links.mode,
            ..Default::default()
        };
    }
    // Group membership uses the complete induced graph even when lines are suppressed.
    pub(super) fn group_edges(&self) -> &Edges {
        self.links.edges.as_ref().unwrap_or(&self.edges)
    }
    fn display_edges(&self) -> &Edges {
        if self.links.mode == Mode::Raw {
            &self.edges
        } else {
            self.group_edges()
        }
    }
    pub(super) fn visible_edges(&self) -> &Edges {
        self.filtered
            .as_ref()
            .unwrap_or_else(|| self.display_edges())
    }
    pub(in crate::display) fn filter_relationship(
        &mut self,
        kind: super::super::scope::Relationship,
    ) {
        if self.relationship != kind {
            self.relationship = kind;
            self.dirty = true;
            self.fit = true;
            self.start_playback = true;
        }
    }
    pub(super) fn refresh_filter(&mut self) {
        use super::super::scope::Relationship::*;
        self.hidden.clear();
        self.filtered = None;
        let targets = self.targets();
        let expanded = self.links.mode == Mode::Expanded;
        if self.relationship == All || targets.is_empty() {
            if expanded {
                self.filtered = Some(
                    self.group_edges()
                        .iter()
                        .copied()
                        .filter(|(a, b)| targets.contains(a) && targets.contains(b))
                        .collect(),
                );
            }
            return;
        }
        let matches = |&(a, b): &(usize, usize)| match self.relationship {
            Followers => targets.contains(&b),
            Following => targets.contains(&a),
            Mutuals => self.edges.contains(&(b, a)),
            All => true,
        };
        let mut show = targets.clone();
        for &(a, b) in self.edges.iter().filter(|e| matches(e)) {
            show.insert(a);
            show.insert(b);
        }
        self.hidden = (0..self.users.len())
            .filter(|i| !show.contains(i))
            .collect();
        let edges = self.display_edges();
        self.filtered = Some(
            edges
                .iter()
                .copied()
                .filter(|&(a, b)| {
                    show.contains(&a)
                        && show.contains(&b)
                        && (!expanded || targets.contains(&a) && targets.contains(&b))
                        && match self.relationship {
                            Mutuals => edges.contains(&(b, a)),
                            _ => {
                                matches(&(a, b)) || (!targets.contains(&a) && !targets.contains(&b))
                            }
                        }
                })
                .collect(),
        );
    }
    fn targets(&self) -> HashSet<usize> {
        self.expanded.iter().chain(&self.pins).copied().collect()
    }
    pub(super) fn rank_labels(&mut self) {
        self.rebuild_groups();
        self.clusters = std::sync::Arc::new(super::clusters::Clusters::new(
            self.users.len(),
            self.visible_edges().iter().copied(),
        ));
        let mut degree = vec![0usize; self.users.len()];
        for &(a, b) in self.visible_edges() {
            degree[a] += 1;
            degree[b] += 1;
        }
        let targets = self.targets();
        self.label_order = (0..degree.len()).collect();
        self.label_order
            .sort_by_key(|i| (!targets.contains(i), std::cmp::Reverse(degree[*i])));
    }
    pub(in crate::display) fn links_ui(
        &mut self,
        ui: &mut egui::Ui,
        client: &Client,
        runtime: &Handle,
        at: Option<u64>,
    ) {
        let old = self.links.mode;
        super::option_menu(
            ui,
            "Interconnection ▾",
            egui::Key::I,
            &mut self.links.mode,
            &[
                (
                    Mode::Raw,
                    "Raw",
                    "Show the original search and expansion links",
                ),
                (
                    Mode::All,
                    "All Interconnections",
                    "Show all known links between displayed accounts",
                ),
                (
                    Mode::Expanded,
                    "Expanded Interconnections",
                    "Only show links between expanded or pinned accounts",
                ),
            ],
        );
        if old != self.links.mode {
            self.dirty = true;
        }
        if (self.users.len() < 3 && self.links.mode == Mode::Raw) || self.users.len() < 2 {
            return;
        }
        if let Some(result) = self.links.pending.as_mut().and_then(Pending::try_take) {
            self.links.pending = None;
            match result {
                Ok(reply) => {
                    self.links.edges = Some(reply.data);
                    self.dirty = true;
                }
                Err(e) => self.links.error = Some(e.to_string()),
            }
        }
        if let Some(error) = &self.links.error {
            ui.label("Incomplete group data").on_hover_text(error);
            if ui.button("Retry").clicked() {
                self.links.error = None;
                ui.ctx().request_repaint();
            }
            return;
        }
        if self.links.edges.is_some() {
            return;
        }
        if self.links.pending.is_none() {
            let ids = self.ids.clone();
            let ctx = ui.ctx().clone();
            self.links.pending = Some(Pending::spawn(
                runtime,
                fetch(client.clone(), ids, at),
                move || ctx.request_repaint(),
            ));
        }
        ui.spinner();
        ui.weak("Loading group links…");
    }
}
