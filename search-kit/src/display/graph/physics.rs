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

struct Layout {
    anchors: Vec<Option<Vec2>>,
    shared: Vec<Option<Vec2>>,
    links: Vec<Edge>,
    degree: Vec<f32>,
}
impl Layout {
    fn new(n: usize, edges: &[Edge], pins: &[usize]) -> Self {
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
        for &(a, b) in &links {
            for (i, j) in [(a, b), (b, a)] {
                degree[i] += 1.;
                if let Some(pos) = anchors[j] {
                    sums[i] += pos;
                    counts[i] += 1;
                }
            }
        }
        let shared = sums
            .into_iter()
            .zip(counts)
            .map(|(sum, count)| (count >= 2).then(|| sum / count as f32))
            .collect();
        Self {
            anchors,
            shared,
            links,
            degree,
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
        for &(a, b) in &self.links {
            let spring = (p[b] - p[a]) * 0.035;
            force[a] += spring / self.degree[a];
            force[b] -= spring / self.degree[b];
        }
        for i in 0..n {
            if self.anchors[i].is_some() {
                continue;
            }
            force[i] -= p[i] * 0.018;
            if let Some(center) = self.shared[i] {
                force[i] += (center - p[i]) * 0.12;
            }
            let next = (v[i] + force[i]) * 0.65;
            v[i] = next * (24. / next.length().max(24.));
            p[i] += v[i];
        }
    }
}

pub(super) fn run(
    mut p: Vec<Vec2>,
    edges: Vec<Edge>,
    pins: Vec<usize>,
    tx: watch::Sender<(Vec<Vec2>, bool)>,
    ctx: egui::Context,
) {
    let n = p.len();
    let layout = Layout::new(n, &edges, &pins);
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
        if sample.elapsed() >= Duration::from_millis(120) {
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
        let done = stable >= 6 || start.elapsed() >= Duration::from_secs(5);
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
