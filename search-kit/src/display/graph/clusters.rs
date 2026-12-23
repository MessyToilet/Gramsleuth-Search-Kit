use super::Vec2;

#[derive(Default)]
pub(super) struct Clusters {
    pub hubs: Vec<(usize, f32)>,
    membership: Vec<u32>,
}

impl Clusters {
    pub fn new(n: usize, edges: impl Iterator<Item = (usize, usize)>) -> Self {
        // Count reciprocal follows once. Bound work on dense imported graphs.
        let mut pairs: Vec<_> = edges.map(|(a, b)| (a.min(b), a.max(b))).collect();
        pairs.sort_unstable();
        pairs.dedup();
        let mut degree = vec![0usize; n];
        for &(a, b) in &pairs {
            degree[a] += 1;
            degree[b] += 1;
        }
        let mut ids: Vec<_> = (0..n).filter(|&i| degree[i] >= 12).collect();
        ids.sort_by_key(|&i| std::cmp::Reverse(degree[i]));
        ids.truncate(24);
        let mut bits = vec![0u32; n];
        for (k, &id) in ids.iter().enumerate() {
            bits[id] = 1 << k;
        }
        let mut membership = bits.clone();
        for (a, b) in pairs {
            membership[a] |= bits[b];
            membership[b] |= bits[a];
        }
        let mut sizes = vec![0.; ids.len()];
        for &mask in &membership {
            let mut left = mask;
            while left != 0 {
                sizes[left.trailing_zeros() as usize] += 1.0 / mask.count_ones() as f32;
                left &= left - 1;
            }
        }
        let hubs = ids
            .into_iter()
            .zip(sizes)
            .map(|(id, size)| (id, 19.0 * size.sqrt()))
            .collect();
        Self { hubs, membership }
    }

    pub fn repel(&self, p: &[Vec2], force: &mut [Vec2]) {
        let largest = self.hubs.iter().map(|h| h.1).fold(0., f32::max);
        for (k, &(hub, r)) in self.hubs.iter().enumerate() {
            let affinity = 0.15 * (1. - r / largest);
            for (i, &point) in p.iter().enumerate() {
                // A small pinned group needs enough attraction to resist the larger
                // group's pressure. Shared neighbors remain free to bridge hubs.
                if self.hubs.len() > 1 && self.membership[i] == 1 << k {
                    let delta = p[hub] - point;

                    force[i] += delta * affinity;
                }
                if self.membership[i] & (1 << k) != 0 {
                    continue;
                }
                let d = point - p[hub];
                if d.length_sq() >= r * r {
                    continue;
                }
                let len = d.length();
                let dir = if len < 0.001 {
                    Vec2::angled(i as f32 * 2.4)
                } else {
                    d / len
                };
                force[i] += dir * ((r - len) * 0.38);
            }
            for &(other, other_r) in &self.hubs[..k] {
                let d = p[hub] - p[other];
                let len = d.length();
                let gap = r + other_r + 18. - len;
                if gap > 0. {
                    let dir = if len < 0.001 {
                        Vec2::angled(k as f32 * 2.4)
                    } else {
                        d / len
                    };
                    let f = dir * (gap * 0.18);
                    force[hub] += f;
                    force[other] -= f;
                }
            }
        }
    }
}

use super::Pos2;

// Insert tangent points and a short arc only where a straight segment would
// enter a foreign hub. One scratch buffer is reused across the whole frame.
pub(super) fn route(
    path: &mut Vec<Pos2>,
    start: Pos2,
    end: Pos2,
    disks: &[(usize, Pos2, f32)],
    a: usize,
    b: usize,
) {
    path.clear();
    path.extend([start, end]);
    for &(hub, center, r) in disks {
        if hub == a || hub == b || r < 3. {
            continue;
        }
        for j in (1..path.len()).rev() {
            if path.len() > 96 {
                return;
            }
            let u = path[j - 1] - center;
            let v = path[j] - center;
            // Links entirely inside this group are local, not through traffic.
            if u.length_sq() < r * r && v.length_sq() < r * r {
                continue;
            }
            let d = v - u;
            let t = -u.dot(d);
            if t <= 0. || t >= d.length_sq() {
                continue;
            }
            let closest = u + d * (t / d.length_sq());
            if closest.length_sq() >= r * r {
                continue;
            }
            // A true endpoint inside a cluster must be allowed to reach it.
            let radius = (r * 1.025).min(u.length() * 0.995).min(v.length() * 0.995);
            if radius < 3. || closest.length_sq() >= radius * radius {
                continue;
            }
            let mut normal = d.normalized().rot90();
            if normal.dot(closest) < 0. {
                normal = -normal;
            }
            let tangent = |q: Vec2| {
                let angle = q.dot(normal.rot90()).atan2(q.dot(normal));
                angle.signum() * (angle.abs() - (radius / q.length()).clamp(0., 1.).acos()).max(0.)
            };
            let from = tangent(u);
            let to = tangent(v);
            let steps = ((to - from).abs() / 0.32).ceil().max(1.) as usize;
            path.splice(
                j..j,
                (0..=steps).map(|i| {
                    let angle = from + (to - from) * i as f32 / steps as f32;
                    center + (normal * angle.cos() + normal.rot90() * angle.sin()) * radius
                }),
            );
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn bypasses_foreign_hubs_and_keeps_incident_links_direct() {
        let mut path = vec![];
        let start = Pos2::new(-220., 0.);
        let end = Pos2::new(220., 0.);
        let disks = [
            (2, Pos2::new(-80., 8.), 45.),
            (3, Pos2::new(80., -12.), 50.),
        ];
        route(&mut path, start, end, &disks, 0, 1);
        for &(_, center, r) in &disks {
            for pair in path.windows(2) {
                let d = pair[1] - pair[0];
                let t = ((center - pair[0]).dot(d) / d.length_sq()).clamp(0., 1.);
                assert!((pair[0] + d * t).distance(center) >= r);
            }
        }
        route(&mut path, start, end, &disks, 2, 3);
        assert_eq!(path, [start, end]);
    }
}
