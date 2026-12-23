use super::{egui, watch, Vec2};
use std::time::{Duration, Instant};

type Edge = (usize, usize);
const EXACT: usize = 180;

// Equal areas per node keep the initial layout filled, even before the first frame.
pub(super) fn seed(p: &mut Vec<Vec2>, n: usize) {
    for i in p.len()..n {
        p.push(Vec2::angled(i as f32 * 2.3999631) * (22. * (i as f32).sqrt()));
    }
}

// Barnes-Hut regions. Bound subdivision for coincident positions.
struct Region {
    center: Vec2,
    mass: f32,
    width: f32,
    children: Vec<Region>,
}
impl Region {
    fn build(p: &[Vec2], ids: Vec<usize>, depth: u8) -> Self {
        let mut bounds = egui::Rect::NOTHING;
        let mut total = 0.;
        let mut center = Vec2::ZERO;
        for &i in &ids {
            bounds.extend_with(p[i].to_pos2());
            center += p[i];
            total += 1.;
        }
        let width = bounds.size().max_elem();
        let mut children = vec![];
        if ids.len() > 1 && width > 0.0001 && depth < 32 {
            let mid = bounds.center();
            let mut parts: [Vec<usize>; 4] = Default::default();
            for i in ids {
                parts[(p[i].x > mid.x) as usize + 2 * (p[i].y > mid.y) as usize].push(i);
            }
            for part in parts {
                if !part.is_empty() {
                    children.push(Self::build(p, part, depth + 1));
                }
            }
        }
        Self {
            center: center / total,
            mass: total,
            width,
            children,
        }
    }
    fn repel(&self, point: Vec2, theta: f32) -> Vec2 {
        let d = point - self.center;
        let sq = d.length_sq();
        if self.children.is_empty() || 4. * self.width * self.width < theta * theta * sq {
            if sq < 1e-8 {
                return Vec2::ZERO;
            }
            return d * (self.mass / sq);
        }
        self.children
            .iter()
            .fold(Vec2::ZERO, |f, c| f + c.repel(point, theta))
    }
}

use super::{clusters::Clusters, GraphStyle};
use std::sync::Arc;
// In Separated mode, keep each exclusive branch in the exterior half-plane
// of its pin and between the two angular bisectors to adjacent pins.
// Both constraints are convex, so the entire straight spoke stays outside
// the central disk, not just its endpoint.
#[derive(Clone, Copy)]
struct Sector {
    axis: Vec2,
    radius: f32,
    slope: f32,
}
impl Sector {
    fn project(self, point: Vec2) -> Vec2 {
        let x = point.dot(self.axis).max(self.radius + 10.);
        let limit = (x * self.slope - 8.).max(1.);
        let y = point.dot(self.axis.rot90()).clamp(-limit, limit);
        self.axis * x + self.axis.rot90() * y
    }
    fn push(self, point: Vec2) -> Vec2 {
        let x = point.dot(self.axis);
        let y = point.dot(self.axis.rot90());
        // Quadratic pressure acts before the hard limit. The sideways force
        // also pushes outward along the normal of the angular boundary.
        let outward = (self.radius + 82. - x).max(0.).powi(2) * 0.019;
        let sideways = (y.abs() + 75. - x * self.slope).max(0.).powi(2) * 0.021;
        self.axis * (outward + sideways * self.slope) - self.axis.rot90() * (y.signum() * sideways)
    }
}
struct Layout {
    sectors: Vec<Option<Sector>>,
    inner_radius: f32,
    constrained: bool,
    groups: Vec<Vec<usize>>,
    style: GraphStyle,
    clusters: Arc<Clusters>,
    anchors: Vec<Option<Vec2>>,
    shared: Vec<Option<Vec2>>,
    links: Vec<Edge>,
    degree: Vec<f32>,
}
impl Layout {
    #[cfg(test)]
    fn new(n: usize, edges: &[Edge], pins: &[usize]) -> Self {
        Self::with_clusters(
            n,
            edges,
            pins,
            Arc::new(Clusters::new(n, edges.iter().copied())),
        )
    }
    fn with_clusters(n: usize, edges: &[Edge], pins: &[usize], clusters: Arc<Clusters>) -> Self {
        let mut anchors = vec![None; n];
        let radius = (10. * (n as f32).sqrt()).max(55.);
        for (k, &i) in pins.iter().enumerate() {
            anchors[i] = Some(if pins.len() == 1 {
                Vec2::ZERO
            } else {
                Vec2::angled(
                    std::f32::consts::PI + std::f32::consts::TAU * k as f32 / pins.len() as f32,
                ) * radius
            });
        }
        // One physical link per pair, even when both users follow each other.
        let mut links: Vec<_> = edges.iter().map(|&(a, b)| (a.min(b), a.max(b))).collect();
        links.sort_unstable();
        links.dedup();
        let mut degree = vec![0f32; n];
        let mut sums = vec![Vec2::ZERO; n];
        let mut counts = vec![0; n];
        let mut owner = vec![0; n];
        for &(a, b) in &links {
            for (i, j) in [(a, b), (b, a)] {
                degree[i] += 1.;
                if let Some(pos) = anchors[j] {
                    sums[i] += pos;
                    counts[i] += 1;
                    owner[i] = j;
                }
            }
        }
        // A shared neighbor is a bridge, so it does not exert a group-specific force.
        let mut groups = vec![Vec::new(); pins.len()];
        if pins.len() >= 2 {
            let mut index = vec![0; n];
            for (k, &id) in pins.iter().enumerate() {
                index[id] = k;
            }
            for i in 0..n {
                if counts[i] == 1 && anchors[i].is_none() {
                    groups[index[owner[i]]].push(i);
                }
            }
        }
        groups.retain(|g| !g.is_empty());
        let slope = (std::f32::consts::PI / pins.len().max(3) as f32).tan();
        let sectors = sums
            .iter()
            .enumerate()
            .map(|(i, &sum)| {
                (pins.len() >= 3 && counts[i] == 1 && anchors[i].is_none()).then(|| Sector {
                    axis: sum.normalized(),
                    radius,
                    slope,
                })
            })
            .collect();
        let shared = sums
            .into_iter()
            .zip(counts)
            .map(|(sum, count)| (count >= 2).then(|| sum / count as f32))
            .collect();
        Self {
            style: GraphStyle::Avoidant,
            groups,
            sectors,
            inner_radius: radius * 0.9,
            constrained: pins.len() >= 3,
            clusters,
            anchors,
            shared,
            links,
            degree,
        }
    }

    // A new pin can put a whole group on the wrong side of a boundary.
    // Seed those nodes across the available area instead of stacking them on the wall.
    fn arrange(&self, p: &mut [Vec2]) {
        if self.style != GraphStyle::Separated || !self.constrained {
            return;
        }
        let mut ranks = std::collections::HashMap::new();
        for (i, q) in p.iter_mut().enumerate() {
            if let Some(anchor) = self.anchors[i] {
                *q = anchor;
            } else if let Some(s) = self.sectors[i] {
                let rank = ranks
                    .entry((s.axis.x.to_bits(), s.axis.y.to_bits()))
                    .or_insert(0usize);
                *rank += 1;
                if (s.project(*q) - *q).length_sq() > 1. {
                    let angle = (*rank as f32 * 2.3999631).sin();
                    let depth = 26. + 19. * (*rank as f32).sqrt();
                    let x = s.radius + depth;
                    let width = (x * s.slope - 18.).max(0.).min(depth * 1.35);
                    *q = s.axis * x + s.axis.rot90() * (angle * width);
                }
            } else if self.shared[i].is_some() && q.length() > self.inner_radius {
                *q = self.shared[i].unwrap() * 0.78
                    + Vec2::angled(i as f32 * 2.4) * self.inner_radius * 0.15;
            }
        }
    }

    fn repel_groups(&self, p: &[Vec2], force: &mut [Vec2]) {
        if self.groups.len() < 2 {
            return;
        }
        // Use a separate spatial tree for each source group. Only other groups
        // receive the extra inverse-distance force. Cap it for asymmetric hubs.
        for (source, ids) in self.groups.iter().enumerate() {
            let tree = Region::build(p, ids.clone(), 0);
            for (target, members) in self.groups.iter().enumerate() {
                if source == target {
                    continue;
                }
                for &i in members {
                    let extra = tree.repel(p[i], 0.85) * 17.4;
                    force[i] += extra * (9. / extra.length().max(9.));
                }
            }
        }
    }

    fn step(&self, p: &mut [Vec2], v: &mut [Vec2], force: &mut [Vec2]) {
        let n = p.len();
        for (i, anchor) in self.anchors.iter().enumerate() {
            if let Some(pos) = anchor {
                p[i] = *pos;
            }
        }
        // Inverse-distance repulsion balanced by linear attraction yields a filled disk.
        if n > EXACT {
            let tree = Region::build(p, (0..n).collect(), 0);
            for i in 0..n {
                force[i] = tree.repel(p[i], 0.85) * 24.;
            }
        } else {
            force.fill(Vec2::ZERO);
            for i in 0..n {
                for j in i + 1..n {
                    let d = p[i] - p[j];
                    let f = if d.length_sq() < 1e-8 {
                        Vec2::angled(j as f32 * 2.4) * 12.
                    } else {
                        d * (24. / d.length_sq().max(1.))
                    };
                    force[i] += f;
                    force[j] -= f;
                }
            }
        }
        if self.style.direct() {
            for f in force.iter_mut() {
                *f *= 1.45;
            }
        }
        let separated = self.style == GraphStyle::Separated;
        if separated {
            self.repel_groups(p, force);
        }
        self.clusters.repel(p, force);
        self.local_forces(p, force);
        for i in 0..n {
            if self.anchors[i].is_some() {
                continue;
            }
            force[i] -= p[i] * 0.018;
            if let Some(center) = self.shared[i] {
                force[i] += (center - p[i]) * 0.12;
            }
            if self.style == GraphStyle::Separated && self.constrained {
                if let Some(sector) = self.sectors[i] {
                    force[i] += sector.push(p[i]) + sector.axis * sector.radius * 0.018;
                } else if self.shared[i].is_some() {
                    let len = p[i].length();
                    force[i] -= p[i].normalized() * (len - self.inner_radius * 0.8).max(0.) * 0.4;
                }
            }
            let next = (v[i] + force[i]) * 0.65;
            v[i] = next * (24. / next.length().max(24.));
            let mut point = p[i] + v[i];
            if self.style == GraphStyle::Separated && self.constrained {
                if let Some(sector) = self.sectors[i] {
                    point = sector.project(point);
                } else if self.shared[i].is_some()
                    && point.length_sq() > self.inner_radius * self.inner_radius
                {
                    point = point.normalized() * self.inner_radius;
                }
                v[i] = point - p[i];
            }
            p[i] = point;
        }
    }
}

pub(super) fn run(
    mut p: Vec<Vec2>,
    edges: Vec<Edge>,
    pins: Vec<usize>,
    tx: watch::Sender<(Vec<Vec2>, bool)>,
    ctx: egui::Context,
    continuous: bool,
    clusters: Arc<Clusters>,
    style: GraphStyle,
) {
    let n = p.len();
    let mut layout = Layout::with_clusters(n, &edges, &pins, clusters);
    layout.style = style;
    layout.arrange(&mut p);
    let mut v = vec![Vec2::ZERO; n];
    let mut force = v.clone();
    let start = Instant::now();
    let mut sample = start;
    let mut last = p.clone();
    let mut stable = 0;
    let (steps, ms) = match n {
        ..=180 => (1, 16),
        ..=500 => (1, 8),
        ..=1500 => (2, 16),
        ..=3500 => (4, 32),
        ..=8000 => (6, 50),
        _ => (8, 66),
    };
    loop {
        for _ in 0..steps {
            if tx.is_closed() {
                return;
            }
            layout.step(&mut p, &mut v, &mut force);
        }
        if !continuous && sample.elapsed() >= Duration::from_millis(120) {
            let movement = p
                .iter()
                .zip(&last)
                .map(|(a, b)| (*a - *b).length())
                .sum::<f32>()
                / n as f32;
            stable = if movement < 0.003 { stable + 1 } else { 0 };
            last.clone_from(&p);
            sample = Instant::now();
        }
        let done = !continuous && (stable >= 6 || start.elapsed() >= Duration::from_secs(5));
        if tx.send((p.clone(), done)).is_err() {
            return;
        }
        ctx.request_repaint();
        if done {
            return;
        }
        std::thread::sleep(Duration::from_millis(ms));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clear_links_contract_and_crowded_links_can_extend() {
        for style in [
            GraphStyle::Straight,
            GraphStyle::Separated,
            GraphStyle::Avoidant,
        ] {
            let mut layout = Layout::new(3, &[(0, 1), (0, 2)], &[0]);
            layout.style = style;
            let mut p = [Vec2::ZERO, Vec2::X * 160., Vec2::Y * 100.];
            let mut f = [Vec2::ZERO; 3];
            let mut v = f;
            layout.step(&mut p, &mut v, &mut f);
            assert!(p[1].x < 153., "open link failed to contract: {:?}", p[1]);
            p = [Vec2::ZERO, Vec2::X * 80., Vec2::X * 74.];
            v.fill(Vec2::ZERO);
            layout.step(&mut p, &mut v, &mut f);
            assert!(p[1].x > 80., "crowded link failed to extend: {:?}", p[1]);
            assert!((p[1] - p[2]).length() > 12.);
        }
    }
    #[test]
    fn group_pressure_only_affects_exclusive_neighbors_of_other_pins() {
        let model = Layout::new(6, &[(0, 2), (0, 3), (1, 4), (0, 5), (1, 5)], &[0, 1]);
        let p = [
            Vec2::ZERO,
            Vec2::ZERO,
            -Vec2::X * 10.,
            -Vec2::X * 20.,
            Vec2::X * 10.,
            Vec2::ZERO,
        ];
        let mut f = [Vec2::ZERO; 6];
        model.repel_groups(&p, &mut f);
        assert!(f[2].x < 0. && f[3].x < 0. && f[4].x > 0.);
        assert_eq!(f[5], Vec2::ZERO);
        assert!((f[2].x + 17.4 / 20.).abs() < 0.001);
    }
    #[test]
    fn four_pins_keep_exclusive_spokes_outside_shared_traffic() {
        // Aggregate counts by pin membership bit mask, with no account data.
        let counts = [0, 147, 1425, 12, 296, 2, 11, 7, 51, 2, 75, 8, 2, 0, 5, 25];
        let mut n = 4;
        let mut edges = Vec::new();
        for (mask, count) in counts.into_iter().enumerate() {
            for _ in 0..count {
                for hub in 0..4 {
                    if mask & (1 << hub) != 0 {
                        edges.push((hub, n));
                    }
                }
                n += 1;
            }
        }
        let mut layout = Layout::new(n, &edges, &[0, 1, 2, 3]);
        layout.style = GraphStyle::Separated;
        let mut p = Vec::new();
        seed(&mut p, n);
        layout.arrange(&mut p);
        let mut v = vec![Vec2::ZERO; n];
        let mut f = v.clone();
        for _ in 0..100 {
            layout.step(&mut p, &mut v, &mut f);
            for &(hub, i) in &edges {
                if let Some(s) = layout.sectors[i] {
                    assert!((p[i] - p[hub]).dot(s.axis) > 9.);
                    assert!(p[i].dot(s.axis.rot90()).abs() < p[i].dot(s.axis) * s.slope);
                } else {
                    assert!(p[i].length() <= layout.inner_radius + 0.01);
                }
            }
        }
        let walls = layout
            .sectors
            .iter()
            .zip(&p)
            .filter(|(s, q)| {
                s.is_some_and(|s| {
                    let x = q.dot(s.axis);
                    x - s.radius < 11. || x * s.slope - q.dot(s.axis.rot90()).abs() < 9.
                })
            })
            .count();
        // The soft force should prevent the hard constraint forming rows of nodes.
        assert!(
            walls < n / 50,
            "{walls} nodes piled up on sector boundaries"
        );
    }
    #[test]
    fn straight_style_reduces_node_edge_overlaps() {
        let n = 400;
        let edges: Vec<_> = (2..n).map(|i| (i, i % 2)).collect();
        let count = |straight| {
            let mut model = Layout::new(n, &edges, &[0, 1]);
            model.style = if straight {
                GraphStyle::Straight
            } else {
                GraphStyle::Avoidant
            };
            let mut p = vec![];
            seed(&mut p, n);
            let mut v = vec![Vec2::ZERO; n];
            let mut force = v.clone();
            for _ in 0..120 {
                model.step(&mut p, &mut v, &mut force);
            }
            let mut total = 0;
            for &(a, b) in &edges {
                let d = p[b] - p[a];
                for (i, &q) in p.iter().enumerate() {
                    if i == a || i == b {
                        continue;
                    }
                    let t = ((q - p[a]).dot(d) / d.length_sq()).clamp(0., 1.);
                    if (q - p[a] - d * t).length() < 6. {
                        total += 1;
                    }
                }
            }
            total
        };
        let baseline = count(false);
        let straight = count(true);
        println!(
            "Straight segments intersecting unrelated nodes: {baseline} before, {straight} after"
        );
        assert!(straight < baseline);
    }
    #[test]
    fn unequal_groups_keep_separate_cores() {
        let n = 1052;
        let mut edges: Vec<_> = (2..n).map(|i| (i, if i < 1002 { 0 } else { 1 })).collect();
        edges.push((0, 1));
        for pins in [&[][..], &[0][..], &[0, 1][..]] {
            let model = Layout::new(n, &edges, pins);
            let mut p = vec![];
            seed(&mut p, n);
            let mut v = vec![Vec2::ZERO; n];
            let mut force = v.clone();
            for _ in 0..100 {
                model.step(&mut p, &mut v, &mut force);
            }
            let distance = (p[0] - p[1]).length();
            let r = model.clusters.hubs[1].1;
            let intruders = p[2..1002]
                .iter()
                .filter(|&&q| (q - p[1]).length() < r * 0.8)
                .count();
            let members = p[1002..]
                .iter()
                .filter(|&&q| (q - p[1]).length() < r * 1.6)
                .count();
            assert!(
                distance > 500. && intruders < 5 && members >= 35,
                "{pins:?} distance {distance} intruders {intruders} members {members}"
            );
        }
    }

    #[test]
    fn one_large_hub_does_not_clear_the_center() {
        let n = 1500;
        let edges: Vec<_> = (1..n).map(|i| (i, 0)).collect();
        let model = Layout::new(n, &edges, &[]);
        let mut p = vec![];
        seed(&mut p, n);
        let mut v = vec![Vec2::ZERO; n];
        let mut force = v.clone();
        for _ in 0..80 {
            model.step(&mut p, &mut v, &mut force);
        }
        let radius = p.iter().map(|q| q.length()).fold(0., f32::max);
        let inside = p.iter().filter(|q| q.length() < radius * 0.5).count();
        assert!((n / 6..n / 3).contains(&inside), "{inside} of {n}");
    }

    #[test]
    fn hubs_fill_the_interior_and_shared_neighbors_stay_close() {
        for n in [80, 1000] {
            let mut p = vec![];
            seed(&mut p, n);
            let mut edges: Vec<_> = (2..n).map(|i| (i, i % 2)).collect();
            for i in 2..n / 10 {
                edges.push((1 - i % 2, i));
            }
            edges.push((0, n - 2));
            let model = Layout::new(n, &edges, &[0, 1]);
            assert!(model.shared[n - 2].is_none());
            let mut v = vec![Vec2::ZERO; n];
            let mut force = v.clone();
            for _ in 0..100 {
                model.step(&mut p, &mut v, &mut force);
            }
            let radius = p.iter().map(|q| q.length()).fold(0., f32::max);
            let inside = p.iter().filter(|q| q.length() < radius * 0.5).count();
            let mean = |points: &[Vec2]| {
                points.iter().map(|q| q.length()).sum::<f32>() / points.len() as f32
            };
            assert!(inside > n / 6 && inside < n / 2, "{inside} of {n}");
            assert!(mean(&p[2..n / 10]) < mean(&p[n / 10..]) * 0.45);
            assert!(p[2..n / 10].iter().all(|q| q.x > p[0].x && q.x < p[1].x));
        }
    }
}

impl Layout {
    // Use one spatial grid for spring clearance, local spacing and edge avoidance.
    fn local_forces(&self, p: &[Vec2], force: &mut [Vec2]) {
        const CLEAR: f32 = 12.;
        const CELL: f32 = 48.;
        let mut bounds = egui::Rect::NOTHING;
        for q in p {
            bounds.extend_with(q.to_pos2());
        }
        let size = CELL.max(bounds.size().max_elem() / 512.);
        let cell = |x: f32| (x / size).floor() as i32;
        let left = cell(bounds.left());
        let top = cell(bounds.top());
        let cols = cell(bounds.right()) - left + 1;
        let rows = cell(bounds.bottom()) - top + 1;
        let index = |x: i32, y: i32| ((y - top) * cols + x - left) as usize;
        let mut head = vec![usize::MAX; (cols * rows) as usize];
        let mut next = Vec::with_capacity(p.len());
        for (i, q) in p.iter().enumerate() {
            next.push(std::mem::replace(&mut head[index(cell(q.x), cell(q.y))], i));
        }
        // Shared nodes move toward the centroid of their neighbors. Probe
        // that direction locally so a dense hub does not lengthen every spoke.
        let mut pull = vec![Vec2::ZERO; p.len()];
        for &(a, b) in &self.links {
            let d = p[b] - p[a];
            pull[a] += d / self.degree[a];
            pull[b] -= d / self.degree[b];
        }
        const GAP: f32 = 27.;
        for (i, &point) in p.iter().enumerate() {
            if self.anchors[i].is_some() {
                continue;
            }
            let delta = pull[i];
            let length = delta.length();
            let toward = delta.normalized();
            let probe = point + toward * length.min(19.);
            let mut blocked = 0.0f32;
            let mut spacing = Vec2::ZERO;
            for x in (cell(point.x) - 1).max(left)..=(cell(point.x) + 1).min(left + cols - 1) {
                for y in (cell(point.y) - 1).max(top)..=(cell(point.y) + 1).min(top + rows - 1) {
                    let mut node = head[index(x, y)];
                    while node != usize::MAX {
                        let j = node;
                        node = next[j];
                        if i == j {
                            continue;
                        }
                        let diff = point - p[j];
                        if diff.length_sq() > 46. * 46. {
                            continue;
                        }
                        let dist = diff.length();
                        if dist < GAP {
                            let dir = if dist < 0.001 {
                                Vec2::angled(i as f32 * 2.4)
                            } else {
                                diff / dist
                            };
                            spacing += dir * (0.42 * (GAP - dist));
                        }
                        if diff.dot(toward) < 0. {
                            blocked = blocked.max((1. - (probe - p[j]).length() / GAP).max(0.));
                        }
                    }
                }
            }
            // A clear approach shortens long links. In a crowd the node can
            // give way to its neighbors instead of being pulled through them.
            let spring = if self.style == GraphStyle::Separated && self.sectors[i].is_some() {
                0.022
            } else {
                0.035
            };
            let slack = (length - 36.).max(0.);
            let tension =
                length * spring * (1. - 0.35 * blocked) + slack * 0.032 * (1. - blocked).powi(2);
            force[i] += toward * tension + spacing * (12. / spacing.length().max(12.));
        }
        if !self.style.direct() {
            return;
        }
        // PrEd-style node/edge repulsion is specific to straight segments.
        for &(a, b) in &self.links {
            let d = p[b] - p[a];
            let sq = d.length_sq();
            if sq < 4. * CLEAR * CLEAR {
                continue;
            }
            let normal = d.rot90() / sq.sqrt();
            let swap = d.y.abs() > d.x.abs();
            let (x, y, dx, dy) = if swap {
                (p[a].y, p[a].x, d.y, d.x)
            } else {
                (p[a].x, p[a].y, d.x, d.y)
            };
            let lo = x.min(x + dx);
            let hi = x.max(x + dx);
            for col in cell(lo - CLEAR)..=cell(hi + CLEAR) {
                let line = |t: f32| y + (t.clamp(lo, hi) - x) * dy / dx;
                let y0 = line(col as f32 * size);
                let y1 = line((col + 1) as f32 * size);
                for row in cell(y0.min(y1) - 2. * CLEAR)..=cell(y0.max(y1) + 2. * CLEAR) {
                    let (cx, cy) = if swap { (row, col) } else { (col, row) };
                    if cx < left || cy < top || cx >= left + cols || cy >= top + rows {
                        continue;
                    }
                    let mut node = head[index(cx, cy)];
                    while node != usize::MAX {
                        let i = node;
                        node = next[i];
                        if i == a || i == b {
                            continue;
                        }
                        let rel = p[i] - p[a];
                        let dist = rel.dot(normal);
                        if dist.abs() >= CLEAR {
                            continue;
                        }
                        let t = rel.dot(d) / sq;
                        if t <= 0. || t >= 1. {
                            continue;
                        }
                        let side = if dist.abs() < 0.001 {
                            if i % 2 == 0 {
                                1.
                            } else {
                                -1.
                            }
                        } else {
                            dist.signum()
                        };
                        let push = normal * (side * 0.5 * (CLEAR - dist.abs()));
                        force[i] += push;
                        force[a] -= push * ((1. - t) / self.degree[a]);
                        force[b] -= push * (t / self.degree[b]);
                    }
                }
            }
        }
    }
}
