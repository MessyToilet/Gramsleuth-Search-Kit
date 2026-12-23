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

fn matches_relationship(user: &User, query: &str) -> bool {
    user.id.contains(query)
        || [&user.username, &user.name]
            .into_iter()
            .filter_map(|v| v.as_deref())
            .any(|v| v.to_lowercase().contains(query))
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
struct Relationships {
    filter: String,
    one_way: bool,
    followers_only: Vec<User>,
    following_only: Vec<User>,
    pending: Option<Pending<(Vec<User>, Vec<User>)>>,
    lists: Option<(Vec<User>, Vec<User>)>,
    error: Option<String>,
}

fn difference(items: &[User], other: &[User]) -> Vec<User> {
    let ids: std::collections::HashSet<_> = other.iter().map(|u| &u.id).collect();
    items
        .iter()
        .filter(|u| !ids.contains(&u.id))
        .cloned()
        .collect()
}
async fn all_neighbors(
    client: &Client,
    id: &str,
    direction: Direction,
    at: Option<u64>,
) -> Response<Vec<User>> {
    use search_kit::api::{Error, Reply};
    let mut users = Vec::new();
    let mut seen = std::collections::HashSet::new();
    loop {
        let offset = users.len() as u64;
        let reply = client
            .relationships(id, direction, at, Pagination { limit: 200, offset })
            .await?;
        let page = reply.data;
        if page.offset != offset
            || (page.has_more && page.items.is_empty())
            || page.items.iter().any(|u| !seen.insert(u.id.clone()))
        {
            return Err(Error::InvalidResponse(reply.request_id));
        }
        users.extend(page.items);
        if !page.has_more {
            return Ok(Reply {
                data: users,
                request_id: reply.request_id,
            });
        }
    }
}

#[derive(Default, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Sidebar {
    Left,
    #[default]
    Right,
    Hidden,
}

#[derive(Default)]
pub struct Display {
    pub(crate) hide_arrows: bool,
    pub(crate) auto_group: bool,
    depth: Option<usize>,
    inspect_only: bool,
    pub(crate) sidebar: Sidebar,
    query: String,
    keep_focus: bool,
    focus_after_clear: bool,
    hits: Results,
    selected: Option<User>,
    additional: Vec<User>,
    batch: Option<Pending<Vec<Neighborhood>>>,
    replace_batch: bool,
    batch_error: Option<String>,
    direction: Option<Direction>,
    related: Relationships,
    screenshot: bool,
    graph: graph::Graph,
    exports: graph::Exports,
    scope: scope::Scope,
}

type Neighborhood = (User, Vec<User>, Vec<User>);

// Index the current snapshot once, then traverse both directions breadth-first.
fn directions<'a>(
    incoming: &'a [User],
    outgoing: &'a [User],
    kind: scope::Relationship,
) -> (&'a [User], &'a [User]) {
    match kind {
        scope::Relationship::Followers => (incoming, &[]),
        scope::Relationship::Following => (&[], outgoing),
        _ => (incoming, outgoing),
    }
}
fn advance_frontier(
    next: &mut Vec<User>,
    seen: &mut std::collections::HashSet<String>,
    incoming: &[User],
    outgoing: &[User],
    kind: scope::Relationship,
) {
    let (a, b) = directions(incoming, outgoing, kind);
    if kind == scope::Relationship::Mutuals {
        let ids: std::collections::HashSet<_> = b.iter().map(|u| &u.id).collect();
        next.extend(
            a.iter()
                .filter(|u| ids.contains(&u.id) && seen.insert(u.id.clone()))
                .cloned(),
        );
    } else {
        next.extend(
            a.iter()
                .chain(b)
                .filter(|u| seen.insert(u.id.clone()))
                .cloned(),
        );
    }
}
fn neighborhoods(
    snapshot: search_kit::api::GraphSnapshot,
    mut frontier: Vec<User>,
    depth: usize,
    kind: scope::Relationship,
) -> Vec<Neighborhood> {
    use std::collections::{HashMap, HashSet};
    let users: HashMap<_, _> = snapshot
        .users
        .into_iter()
        .map(|u| (u.id.clone(), u))
        .collect();
    let mut links: HashMap<String, (Vec<&User>, Vec<&User>)> = HashMap::new();
    for edge in snapshot.edges {
        if let (Some(a), Some(b)) = (users.get(&edge.follower_id), users.get(&edge.followed_id)) {
            links.entry(edge.follower_id).or_default().1.push(b);
            links.entry(edge.followed_id).or_default().0.push(a);
        }
    }
    let mut seen: HashSet<_> = frontier.iter().map(|u| u.id.clone()).collect();
    let mut rows = vec![];
    for hop in 0..depth {
        if frontier.is_empty() {
            break;
        }
        for user in std::mem::take(&mut frontier) {
            let (incoming, outgoing) = links.remove(&user.id).unwrap_or_default();
            let incoming: Vec<_> = incoming.into_iter().cloned().collect();
            let outgoing: Vec<_> = outgoing.into_iter().cloned().collect();
            if hop + 1 < depth {
                advance_frontier(&mut frontier, &mut seen, &incoming, &outgoing, kind);
            }
            rows.push((user, incoming, outgoing));
        }
    }
    rows
}

impl Display {
    fn selection(&self) -> impl Iterator<Item = &User> {
        self.additional.iter().chain(self.selected.iter())
    }
    fn reset_selection(&mut self) {
        self.additional.clear();
        self.selected = None;
        self.batch = None;
        self.batch_error = None;
    }
    fn click_node(&mut self, user: User, shift: bool) {
        if !shift {
            self.inspect_node(user);
            return;
        }
        if let Some(i) = self.additional.iter().position(|u| u.id == user.id) {
            self.additional.remove(i);
            self.batch = None;
            self.batch_error = None;
            return;
        }
        let mut others = std::mem::take(&mut self.additional);
        if self.selected.as_ref().is_some_and(|u| u.id == user.id) {
            if let Some(last) = others.pop() {
                self.inspect_node(last);
            } else {
                self.reset_selection();
                self.related = Default::default();
                self.direction = None;
            }
        } else {
            if let Some(last) = self.selected.take() {
                others.push(last);
            }
            self.inspect_node(user);
        }
        self.additional = others;
    }
    pub fn selected_view(&self) -> Result<Option<Self>, String> {
        let users: Vec<_> = self.selection().cloned().collect();
        if users.is_empty() {
            return Ok(None);
        }
        if users.len() > scope::MAX_PINS {
            return Err(format!(
                "Select at most {} accounts to pin in a new tab.",
                scope::MAX_PINS
            ));
        }
        let mut out = Self {
            sidebar: self.sidebar,
            graph: self.graph.selected_view(&users),
            ..Default::default()
        };
        out.scope.at = self.scope.at;
        out.scope.input = self.scope.input.clone();
        out.scope.roots = users;
        Ok(Some(out))
    }
    fn expand_selection(&mut self, ctx: &egui::Context, client: &Client, runtime: &Handle) {
        let depth = self.depth.unwrap_or(1);
        let mut users: Vec<_> = self.selection().cloned().collect();
        if users.is_empty() {
            users = self.scope.roots.clone();
        }
        let kind = self.scope.relationship;
        let at = self.scope.at;
        let client = client.clone();
        let ctx = ctx.clone();
        self.replace_batch = depth > 1 && !self.inspect_only;
        self.batch_error = None;
        self.batch = Some(Pending::spawn(
            runtime,
            async move {
                if depth > 1 && at.is_none() {
                    let snapshot = client.graph_all().await?;
                    return Ok(search_kit::api::Reply {
                        request_id: snapshot.request_id,
                        data: neighborhoods(snapshot.data, users, depth, kind),
                    });
                }
                let mut rows = Vec::new();
                let mut request_id = String::new();
                let mut seen: std::collections::HashSet<_> =
                    users.iter().map(|u| u.id.clone()).collect();
                for hop in 0..depth {
                    if users.is_empty() {
                        break;
                    }
                    for user in std::mem::take(&mut users) {
                        let (incoming, outgoing) = tokio::try_join!(
                            all_neighbors(&client, &user.id, Direction::Incoming, at),
                            all_neighbors(&client, &user.id, Direction::Outgoing, at)
                        )?;
                        if hop + 1 < depth {
                            advance_frontier(
                                &mut users,
                                &mut seen,
                                &incoming.data,
                                &outgoing.data,
                                kind,
                            );
                        }
                        request_id = outgoing.request_id;
                        rows.push((user, incoming.data, outgoing.data));
                    }
                }
                Ok(search_kit::api::Reply {
                    data: rows,
                    request_id,
                })
            },
            move || ctx.request_repaint(),
        ));
    }
    fn poll_selection(&mut self) {
        if let Some(reply) = self.batch.as_mut().and_then(Pending::try_take) {
            self.batch = None;
            match reply {
                Ok(reply) => {
                    if self.replace_batch {
                        self.graph = self.graph.empty_view();
                        for pin in &self.scope.roots {
                            self.graph.add(pin, None);
                        }
                    }
                    self.graph.clear_batch(&reply.data);
                    for (user, incoming, outgoing) in reply.data {
                        let (a, b) = if self.depth.unwrap_or(1) > 1 {
                            directions(&incoming, &outgoing, self.scope.relationship)
                        } else {
                            (&incoming[..], &outgoing[..])
                        };
                        self.graph.expand(&user, Direction::Incoming, a);
                        self.graph.expand(&user, Direction::Outgoing, b);
                        if self.selected.as_ref().is_some_and(|u| u.id == user.id) {
                            self.related = Relationships {
                                followers_only: difference(&incoming, &outgoing),
                                following_only: difference(&outgoing, &incoming),
                                lists: Some((incoming, outgoing)),
                                ..Default::default()
                            };
                            self.direction.get_or_insert(Direction::Incoming);
                            self.inspect_only = false;
                        }
                    }
                }
                Err(e) => self.batch_error = Some(e.to_string()),
            }
        }
    }

    pub fn copy_views(views: &[&Self]) -> Result<Self, String> {
        let Some(&first) = views.first() else {
            return Ok(Self::default());
        };
        let mut out = Self::default();
        out.scope.at = first.scope.at;
        out.scope.input = first.scope.input.clone();
        out.sidebar = first.sidebar;
        out.graph = first.graph.snapshot(None);
        for (i, view) in views.iter().enumerate() {
            if view.scope.at != out.scope.at {
                return Err("Choose views with the same relationship time.".into());
            }
            if view.scope.pending.is_some()
                || (!view.inspect_only
                    && view.selected.is_some()
                    && view.scope.comparison.is_none()
                    && view.related.lists.is_none()
                    && view.related.error.is_none()
                    && views.len() > 1)
            {
                return Err("Wait for relationships to finish loading.".into());
            }
            for root in &view.scope.roots {
                if !out.scope.roots.iter().any(|u| u.id == root.id) {
                    out.scope.roots.push(root.clone());
                }
            }
            if i > 0 {
                out.graph.append(&view.graph, None);
            }
        }
        if out.scope.roots.len() > scope::MAX_PINS {
            return Err("A merged view can have up to 20 pins.".into());
        }
        if views.len() == 1 {
            out.query = first.query.clone();
            out.hits.page = first.hits.page.clone();
            out.hits.cursor = first.hits.cursor;
            out.selected = first.selected.clone();
            out.additional = first.additional.clone();
            out.inspect_only = first.inspect_only;
            out.direction = first.direction;
            out.related.lists = first.related.lists.clone();
            out.related.followers_only = first.related.followers_only.clone();
            out.related.following_only = first.related.following_only.clone();
            out.related.one_way = first.related.one_way;
            out.related.filter = first.related.filter.clone();
            out.scope.comparison = first.scope.comparison;
            out.scope.relationship = first.scope.relationship;
            out.scope.rows.page = first.scope.rows.page.clone();
        }
        out.graph.sync_pins(&out.scope.roots);
        Ok(out)
    }
    pub fn remove_node(&mut self) {
        let ids: std::collections::HashSet<_> = self.selection().map(|u| u.id.clone()).collect();
        if ids.is_empty() {
            return;
        }
        self.reset_selection();
        self.scope.roots.retain(|root| !ids.contains(&root.id));
        self.scope.comparison = None;
        self.scope.pending = None;
        self.scope.rows = Default::default();
        self.scope.changes = Default::default();
        self.related = Default::default();
        self.direction = None;
        self.graph = self.graph.snapshot(Some(&ids));
        self.graph.sync_pins(&self.scope.roots);
    }

    pub fn refresh_relationships(&mut self) {
        self.graph.invalidate_links();
        if self.selected.is_some() && self.scope.comparison.is_none() {
            self.related = Default::default();
            self.scope.changes = Default::default();
        }
    }

    fn search(
        &mut self,
        ctx: &egui::Context,
        client: &Client,
        runtime: &Handle,
        offset: u64,
        debounce: bool,
    ) {
        self.scope.changes = Default::default();
        self.reset_selection();
        self.related = Default::default();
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

    fn select_search_result(&mut self, user: User) {
        self.hits = Default::default();
        self.graph.retain_search(&self.scope.roots, &user);
        self.inspect(user);
    }

    fn inspect_node(&mut self, user: User) {
        self.inspect(user);
        self.inspect_only = true;
    }
    fn inspect(&mut self, user: User) {
        self.reset_selection();
        self.inspect_only = false;
        self.scope.changes = Default::default();
        if self.scope.comparison.is_none() {
            self.graph.add(&user, None);
        }
        self.selected = Some(user);
        self.related = Default::default();
        self.direction = None;
    }

    fn inspector(&mut self, ui: &mut Ui, client: &Client, runtime: &Handle) {
        if !self.additional.is_empty() {
            ui.strong(format!("Selected users ({})", self.additional.len() + 1));
            let mut focus = None;
            let outliers = self
                .graph
                .selected_outliers(self.selection().map(|u| u.id.clone()).collect());
            egui::ScrollArea::vertical()
                .id_salt("selected members")
                .max_height((ui.available_height() * 0.35).max(64.))
                .show(ui, |ui| {
                    for (i, user) in self.selection().enumerate() {
                        if ui
                            .selectable_label(
                                i == self.additional.len(),
                                if let Some(n) = outliers.and_then(|e| e.get(&user.id)) {
                                    format!(
                                        "{} · {}  (Outlier, {} missing)",
                                        identity(user),
                                        user.id,
                                        n
                                    )
                                } else {
                                    format!("{} · {}", identity(user), user.id)
                                },
                            )
                            .clicked()
                            && i < self.additional.len()
                        {
                            focus = Some(i);
                        }
                    }
                });
            if let Some(i) = focus {
                let mut members = std::mem::take(&mut self.additional);
                let user = members.remove(i);
                if let Some(old) = self.selected.take() {
                    members.push(old);
                }
                self.inspect_node(user);
                self.additional = members;
            }
            ui.separator();
        }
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
        let Some((incoming, outgoing)) = &self.related.lists else {
            if let Some(error) = &self.related.error {
                ui.colored_label(ui.visuals().error_fg_color, error);
                if ui.button("Retry relationships").clicked() {
                    self.related = Default::default();
                    ui.ctx().request_repaint();
                }
            } else {
                ui.horizontal(|ui| {
                    ui.spinner();
                    ui.label("Loading relationships...");
                });
            }
            return;
        };
        ui.horizontal_wrapped(|ui| {
            for (label, direction, count) in [
                ("Followers", Direction::Incoming, incoming.len()),
                ("Following", Direction::Outgoing, outgoing.len()),
            ] {
                if ui
                    .selectable_label(
                        self.direction == Some(direction),
                        format!("{label} ({count})"),
                    )
                    .clicked()
                {
                    self.direction = Some(direction);
                    self.related.one_way = false;
                    self.scope.changes = Default::default();
                }
            }
        });
        if ui.button("Latest follower changes").clicked() {
            self.direction = None;
            self.scope
                .changes
                .load(ui.ctx(), runtime, client.clone(), user.id.clone());
        }
        let Some(direction) = self.direction else {
            if let Some(choice) = self.scope.changes.show(ui) {
                self.inspect(choice);
            }
            return;
        };
        let (all, only, label, hint) = if direction == Direction::Incoming {
            (
                incoming,
                &self.related.followers_only,
                "Not following back",
                "Followers this account does not follow",
            )
        } else {
            (
                outgoing,
                &self.related.following_only,
                "Not followed back",
                "Accounts that do not follow this account back",
            )
        };
        ui.horizontal_wrapped(|ui| {
            ui.selectable_value(&mut self.related.one_way, false, "All");
            ui.selectable_value(
                &mut self.related.one_way,
                true,
                format!("{label} ({})", only.len()),
            )
            .on_hover_text(hint);
        });
        let items = if self.related.one_way { only } else { all };
        let field = ui.add(
            egui::TextEdit::singleline(&mut self.related.filter)
                .desired_width(f32::INFINITY)
                .hint_text("Search username, name or ID"),
        );
        let query = self
            .related
            .filter
            .trim()
            .trim_start_matches('@')
            .to_lowercase();
        let filtered: Vec<_> = if query.is_empty() {
            Vec::new()
        } else {
            items
                .iter()
                .filter(|u| matches_relationship(u, &query))
                .collect()
        };
        let count = if query.is_empty() {
            items.len()
        } else {
            filtered.len()
        };
        if !query.is_empty() {
            ui.small(format!("{count} of {}", items.len()));
        }
        if count == 0 {
            ui.weak("No results");
        }
        let mut choice = None;
        let height = ui.text_style_height(&egui::TextStyle::Body) * 2. + 6.;
        let mut scroll = egui::ScrollArea::vertical();
        if field.changed() {
            scroll = scroll.vertical_scroll_offset(0.);
        }
        scroll
            .id_salt((
                &user.id,
                direction == Direction::Incoming,
                self.scope.at,
                self.related.one_way,
            ))
            .auto_shrink([false, false])
            .show_rows(ui, height, count, |ui, range| {
                for i in range {
                    let item = if query.is_empty() {
                        &items[i]
                    } else {
                        filtered[i]
                    };
                    let text = format!("{}\n{}", identity(item), item.id);
                    if ui
                        .add(
                            egui::Button::new(&text)
                                .truncate()
                                .frame(false)
                                .min_size(egui::vec2(ui.available_width(), height)),
                        )
                        .on_hover_text(&text)
                        .clicked()
                    {
                        choice = Some(item.clone());
                    }
                }
            });
        if let Some(choice) = choice {
            self.inspect(choice);
        }
    }

    fn load_relationships(&mut self, ctx: &egui::Context, client: &Client, runtime: &Handle) {
        if self.batch.is_some() {
            return;
        }
        if (!self.additional.is_empty() || self.depth.unwrap_or(1) > 1 && self.selected.is_some())
            && !self.inspect_only
            && self.related.lists.is_none()
            && self.scope.comparison.is_none()
        {
            if self.batch_error.is_none() {
                self.expand_selection(ctx, client, runtime);
            }
            return;
        }
        let Some(user) = &self.selected else { return };
        if self.scope.comparison.is_some()
            || self.related.lists.is_some()
            || self.related.error.is_some()
        {
            return;
        }
        if let Some(pending) = &mut self.related.pending {
            if let Some(result) = pending.try_take() {
                self.related.pending = None;
                match result {
                    Ok(reply) => {
                        let (incoming, outgoing) = reply.data;
                        if !self.inspect_only {
                            self.graph.update_relationships(user, &incoming, &outgoing);
                        }
                        self.related.followers_only = difference(&incoming, &outgoing);
                        self.related.following_only = difference(&outgoing, &incoming);
                        self.related.lists = Some((incoming, outgoing));
                        self.direction.get_or_insert(Direction::Incoming);
                    }
                    Err(e) => self.related.error = Some(e.to_string()),
                }
            }
            return;
        }
        let (client, id, at, ctx) = (client.clone(), user.id.clone(), self.scope.at, ctx.clone());
        self.related.pending = Some(Pending::spawn(
            runtime,
            async move {
                let (incoming, outgoing) = tokio::try_join!(
                    all_neighbors(&client, &id, Direction::Incoming, at),
                    all_neighbors(&client, &id, Direction::Outgoing, at)
                )?;
                Ok(search_kit::api::Reply {
                    request_id: incoming.request_id,
                    data: (incoming.data, outgoing.data),
                })
            },
            move || ctx.request_repaint(),
        ));
    }

    pub fn export_buttons(&mut self, ui: &mut Ui) {
        if ui
            .button("Explore")
            .on_hover_text("Reset graph to current relationships")
            .clicked()
        {
            self.explore(None);
        }
        if ui
            .button("Clear")
            .on_hover_text("Clear this search")
            .clicked()
        {
            *self = Self {
                sidebar: self.sidebar,
                graph: self.graph.empty_view(),
                focus_after_clear: true,
                ..Default::default()
            };
        }
        let ready = self.selected.is_none()
            || self.scope.comparison.is_some()
            || self.related.lists.is_some();
        let scope = self
            .scope
            .export_scope()
            .filter(|_| ready && self.hits.pending.is_none() && self.batch.is_none());
        self.screenshot = self.exports.controls(ui, &self.graph, scope);
        self.graph.play_button(ui);
    }
    pub fn graph_footer(&mut self, ui: &mut Ui) {
        self.graph.footer(ui);
    }

    pub fn show(&mut self, ui: &mut Ui, client: &Client, runtime: &Handle) {
        if !ui.memory(|m| m.any_popup_open())
            && ui.input_mut(|i| i.consume_key(Modifiers::NONE, Key::Escape))
        {
            self.reset_selection();
            self.related = Default::default();
            self.direction = None;
            self.inspect_only = false;
        }
        self.poll_selection();
        self.scope_controls(ui, client, runtime);
        ui.horizontal_wrapped(|ui| {
            self.graph.labels_ui(ui);
            self.graph.links_ui(ui, client, runtime, self.scope.at);
            self.graph.style_ui(ui);

            if let Some(mut users) =
                self.graph
                    .groups_ui(ui, self.selected.as_ref(), &self.additional)
            {
                if let Some(last) = users.pop() {
                    self.hits = Default::default();
                    self.inspect_node(last);
                    self.additional = users;
                }
            }
            ui.label("Depth");
            if ui
                .add_enabled(
                    self.scope.comparison.is_none(),
                    egui::DragValue::new(self.depth.get_or_insert(1))
                        .range(1..=usize::MAX)
                        .speed(0.1),
                )
                .on_hover_text("Recursion depth in relationship hops")
                .changed()
                && (self.selected.is_some() || !self.scope.roots.is_empty())
            {
                self.related = Default::default();
                self.inspect_only = false;
                self.expand_selection(ui.ctx(), client, runtime);
                self.replace_batch = true;
            }
            if self.batch.is_some() {
                if ui.button("Cancel").clicked() {
                    self.batch = None;
                    self.inspect_only = true;
                }
            }
            if let Some(err) = &self.batch_error {
                if self.selected.is_none() {
                    ui.colored_label(egui::Color32::LIGHT_RED, err);
                }
                if ui.button("Retry").clicked() {
                    let replace = self.replace_batch;
                    self.expand_selection(ui.ctx(), client, runtime);
                    self.replace_batch = replace;
                }
            }

            let previous = self.scope.relationship;
            self.comparison_menus(ui, client, runtime);
            if previous != self.scope.relationship
                && self.depth.unwrap_or(1) > 1
                && self.scope.comparison.is_none()
                && self.selected.is_some()
            {
                self.expand_selection(ui.ctx(), client, runtime);
                self.replace_batch = true;
            }
            self.graph.status_ui(ui, &mut self.exports);
        });

        let comparing = self.scope.comparison.is_some();
        ui.add_enabled_ui(!comparing, |ui| self.search_bar(ui, client, runtime));
        ui.separator();
        let matches = !comparing
            && (self.hits.page.is_some()
                || self.hits.pending.is_some()
                || self.hits.error.is_some());
        if self.selected.is_some() {
            egui::TopBottomPanel::bottom(ui.make_persistent_id("profile actions")).show_inside(
                ui,
                |ui| {
                    ui.horizontal_wrapped(|ui| {
                        if let Some(user) = &self.selected {
                            if self.additional.is_empty() {
                                ui.strong(identity(user));
                                ui.monospace(format!("Instagram ID {}", user.id));
                            } else {
                                let ids = self.selection().map(|u| u.id.clone()).collect();
                                ui.strong(self.graph.selection_title(ids));
                            }
                        }
                        self.pin_control(ui, client, runtime);
                        if comparing {
                            return;
                        }
                        if self.batch.is_some() {
                            ui.spinner();
                        }
                        if let Some(err) = &self.batch_error {
                            ui.colored_label(ui.visuals().error_fg_color, err);
                        }
                        if self.additional.is_empty() {
                            if let Some((a, b)) = &self.related.lists {
                                ui.label(format!("{} followers · {} following", a.len(), b.len()));
                            }
                        }
                        if ui
                            .add_enabled(self.batch.is_none(), egui::Button::new("Expand"))
                            .on_hover_text("Expand selected accounts at the current depth")
                            .clicked()
                        {
                            self.expand_selection(ui.ctx(), client, runtime);
                        }
                        if ui
                            .button("Collapse")
                            .on_hover_text("Keep selected and pinned accounts only")
                            .clicked()
                        {
                            self.batch = None;
                            self.batch_error = None;
                            self.inspect_only = true;
                            let mut keep = self.scope.roots.clone();
                            for u in self.selection() {
                                if !keep.iter().any(|p| p.id == u.id) {
                                    keep.push(u.clone());
                                }
                            }
                            self.graph = self.graph.selected_view(&keep);
                            self.graph.sync_pins(&self.scope.roots);
                        }
                    });
                },
            );
        }
        self.load_relationships(ui.ctx(), client, runtime);
        if comparing && self.sidebar == Sidebar::Hidden {
            ui.weak("Comparison results are hidden. Choose Left or Right in Settings under Search sidebar.");
        }
        if matches || ((comparing || self.selected.is_some()) && self.sidebar != Sidebar::Hidden) {
            let id = ui.make_persistent_id("inspector");
            let panel = match self.sidebar {
                Sidebar::Left => egui::SidePanel::left(id),
                _ => egui::SidePanel::right(id),
            };
            let side = self.sidebar;
            let sidebar = panel
                .default_width(328.)
                .width_range(235. ..=(ui.available_width() * 0.65).max(235.))
                .resizable(true)
                .show_inside(ui, |ui| {
                    if matches {
                        ui.horizontal(|ui| {
                            ui.strong("Search results");
                            if ui.button("Close").clicked() {
                                self.hits = Results::default();
                            }
                        });
                        let (choice, offset) = self.hits.show(ui, self.keep_focus);
                        if let Some(user) = choice {
                            self.select_search_result(user);
                        }
                        if let Some(offset) = offset {
                            self.search(ui.ctx(), client, runtime, offset, false);
                        }
                        return;
                    }
                    if self.selected.is_some() {
                        self.inspector(ui, client, runtime);
                        if comparing {
                            ui.separator();
                        }
                    }
                    if comparing {
                        self.comparison_rows(ui, client, runtime);
                    }
                });
            let rect = sidebar.response.rect;
            let edge = if side == Sidebar::Left {
                rect.right()
            } else {
                rect.left()
            };
            let center = egui::pos2(edge, rect.center().y);
            let grip = egui::Rect::from_center_size(center, egui::vec2(6., 46.));
            ui.ctx().layer_painter(ui.layer_id()).rect_filled(
                grip,
                3.,
                ui.visuals().strong_text_color().gamma_multiply(0.55),
            );
        }
        self.graph.sync_pins(&self.scope.roots);
        self.graph.filter_relationship(if comparing {
            scope::Relationship::All
        } else {
            self.scope.relationship
        });
        self.graph.hide_arrows = self.hide_arrows;
        self.graph.auto_group = self.auto_group;
        self.graph.select_additional(&self.additional);
        if let Some(choice) = self.graph.show(
            ui,
            runtime,
            self.selected.as_ref(),
            &mut self.exports,
            std::mem::take(&mut self.screenshot),
        ) {
            self.click_node(choice, ui.input(|i| i.modifiers.shift));
            ui.ctx().request_repaint();
        }
        if let Some(mut members) = self.graph.group_click.take() {
            if let Some(last) = members.pop() {
                self.hits = Default::default();
                self.inspect_node(last);
                self.additional = members;
                ui.ctx().request_repaint();
            }
        }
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
                    .desired_width((ui.available_width() - 85.).max(120.))
                    .hint_text("@username, permanent ID or name prefix"),
            );
            if std::mem::take(&mut self.focus_after_clear) || key == Some(Key::Space) {
                input.request_focus();
            }
            changed = input.changed();
            if ui.button("Search").clicked() {
                refresh = true;
            }
        });

        if changed || refresh {
            self.search(ui.ctx(), client, runtime, 0, !refresh);
        }
        self.hits.poll();
        if let Some(user) = key.and_then(|k| self.hits.key(k)) {
            ui.memory_mut(|m| m.surrender_focus(field));
            self.select_search_result(user);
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
    #[test]
    fn depth_expands_both_directions_once_and_stops_at_boundary() {
        use search_kit::api::{Edge, GraphSnapshot};
        let users = page(&["1", "2", "3", "4", "5"]).items;
        let edges = [
            ("1", "2"),
            ("2", "1"),
            ("3", "1"),
            ("2", "4"),
            ("3", "4"),
            ("4", "5"),
        ]
        .into_iter()
        .map(|(a, b)| Edge {
            follower_id: a.into(),
            followed_id: b.into(),
        })
        .collect();
        let graph = GraphSnapshot {
            users: users.clone(),
            edges,
        };
        let run = |depth| {
            neighborhoods(
                graph.clone(),
                vec![users[0].clone()],
                depth,
                scope::Relationship::All,
            )
        };
        assert_eq!(run(1).len(), 1);
        let directed = neighborhoods(
            graph.clone(),
            vec![users[0].clone()],
            2,
            scope::Relationship::Following,
        );
        assert_eq!(
            directed.iter().map(|r| r.0.id.as_str()).collect::<Vec<_>>(),
            vec!["1", "2"]
        );
        assert_eq!(
            neighborhoods(
                graph.clone(),
                vec![users[0].clone()],
                5,
                scope::Relationship::Mutuals
            )
            .len(),
            2
        );
        let rows = run(2);
        assert_eq!(rows.len(), 3);
        assert!(rows
            .iter()
            .any(|(_, _, out)| out.iter().any(|u| u.id == "4")));
        assert!(!rows
            .iter()
            .any(|(_, _, out)| out.iter().any(|u| u.id == "5")));
        assert_eq!(run(3).len(), 4);
        assert_eq!(run(99).len(), 5);
    }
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
    #[test]
    fn relationship_filter_matches_handle_name_and_id() {
        let mut account = page(&["123456"]).items.remove(0);
        account.username = Some("ExampleHandle".into());
        for query in ["handle", "sam", "345"] {
            assert!(matches_relationship(&account, query));
        }
        assert!(!matches_relationship(&account, "missing"));
    }
    #[tokio::test]
    async fn bottom_bar_and_escape_preserve_pins() {
        let ctx = egui::Context::default();
        let client = Client::new("http://127.0.0.1:1", None, Duration::from_secs(1)).unwrap();
        let mut d = Display::default();
        d.inspect_node(page(&["789"]).items.remove(0));
        d.related.lists = Some((vec![], vec![]));
        for escape in [false, true] {
            let mut input = egui::RawInput {
                screen_rect: Some(egui::Rect::from_min_size(
                    egui::Pos2::ZERO,
                    egui::vec2(1300., 800.),
                )),
                ..Default::default()
            };
            if escape {
                d.additional = page(&["123", "456"]).items;
                d.toggle_pins();
                input.events.push(egui::Event::Key {
                    key: Key::Escape,
                    physical_key: None,
                    pressed: true,
                    repeat: false,
                    modifiers: Modifiers::NONE,
                });
            }
            let out = ctx.run(input, |ctx| {
                egui::CentralPanel::default()
                    .show(ctx, |ui| d.show(ui, &client, &Handle::current()));
            });
            if !escape {
                for label in ["Instagram ID 789", "Pin for comparison"] {
                    assert!(out.shapes.iter().any(|shape|matches!(&shape.shape,egui::Shape::Text(t) if t.pos.y>700. && t.galley.text()==label)),"{label}");
                }
            }
        }
        assert_eq!(d.selection().count(), 0);
        assert_eq!(d.scope.roots.len(), 3);
    }
    #[tokio::test]
    async fn sidebar_renders_matches_then_all_selected_members() {
        let ctx = egui::Context::default();
        let client = Client::new("http://127.0.0.1:1", None, Duration::from_secs(1)).unwrap();
        let mut d = Display::default();
        d.hits.page = Some(page(&["123", "456"]));
        for selected in [false, true] {
            if selected {
                d.hits = Results::default();
                d.inspect_node(page(&["789"]).items.remove(0));
                d.additional = page(&["123", "456"]).items;
                d.related.lists = Some((vec![], vec![]));
            }
            let output = ctx.run(
                egui::RawInput {
                    screen_rect: Some(egui::Rect::from_min_size(
                        egui::Pos2::ZERO,
                        egui::vec2(1300., 800.),
                    )),
                    ..Default::default()
                },
                |ctx| {
                    egui::CentralPanel::default()
                        .show(ctx, |ui| d.show(ui, &client, &Handle::current()));
                },
            );
            for label in if selected {
                vec!["Selected users (3)", "123", "456", "789"]
            } else {
                vec!["Search results", "123", "456"]
            } {
                assert!(output.shapes.iter().any(|shape|matches!(&shape.shape,egui::Shape::Text(t) if t.pos.x>850. && t.galley.text().contains(label))),"{label}");
            }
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
