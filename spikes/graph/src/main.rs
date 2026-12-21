use egui::{Color32, Context, Key, Vec2};

const N: usize = 1000;

struct Graph {
    nodes: Vec<Vec2>,
    focus: usize,
    pan: Vec2,
    zoom: f32,
}

impl Graph {
    fn new() -> Self {
        Self {
            nodes: (0..N)
                .map(|i| {
                    let angle = i as f32 * 2.4;
                    Vec2::angled(angle) * (i as f32).sqrt() * 10.
                })
                .collect(),
            focus: 0,
            pan: Vec2::ZERO,
            zoom: 1.,
        }
    }

    fn paint(&mut self, ctx: &Context) {
        egui::CentralPanel::default().show(ctx, |ui| {
            ui.label(format!(
                "Node {} / {N}    Left/right select    WASD or drag pans    Up/down or wheel zooms",
                self.focus + 1
            ));
            let (r, painter) = ui.allocate_painter(ui.available_size(), egui::Sense::drag());
            ui.input(|input| {
                let key = |k| input.key_pressed(k) as i32;
                self.focus = (self.focus as i32 + key(Key::ArrowRight) - key(Key::ArrowLeft))
                    .rem_euclid(N as i32) as usize;
                self.pan += r.drag_delta()
                    + 15.
                        * Vec2::new(
                            (key(Key::D) - key(Key::A)) as f32,
                            (key(Key::S) - key(Key::W)) as f32,
                        );
                let wheel = if r.hovered() {
                    input.smooth_scroll_delta.y
                } else {
                    0.
                };
                self.zoom = (self.zoom
                    * 1.2f32.powf((key(Key::ArrowUp) - key(Key::ArrowDown)) as f32 + wheel / 80.))
                .clamp(0.2, 8.);
            });
            let pos = |i: usize| r.rect.center() + self.pan + self.nodes[i] * self.zoom;
            for i in 1..N {
                painter.line_segment([pos((i - 1) / 2), pos(i)], (1., Color32::from_gray(58)));
            }
            for i in 0..N {
                painter.circle_filled(pos(i), 3., Color32::LIGHT_BLUE);
            }
            painter.circle_filled(pos(self.focus), 7., Color32::GOLD);
        });
    }
}

#[cfg(feature = "eframe")]
impl eframe::App for Graph {
    fn update(&mut self, ctx: &Context, _: &mut eframe::Frame) {
        self.paint(ctx);
    }
}

#[cfg(feature = "eframe")]
fn main() -> eframe::Result {
    eframe::run_native(
        "Graph spike",
        Default::default(),
        Box::new(|_| Ok(Box::new(Graph::new()))),
    )
}

#[cfg(any(test, not(feature = "eframe")))]
fn frame(ctx: &Context, graph: &mut Graph, keys: &[Key]) {
    let input = egui::RawInput {
        screen_rect: Some(egui::Rect::from_min_size(
            egui::Pos2::ZERO,
            Vec2::new(1280., 720.),
        )),
        events: keys
            .iter()
            .map(|&key| egui::Event::Key {
                key,
                physical_key: None,
                pressed: true,
                repeat: false,
                modifiers: Default::default(),
            })
            .collect(),
        ..Default::default()
    };
    let result = ctx.run(input, |ctx| graph.paint(ctx));
    let mesh = ctx.tessellate(result.shapes, result.pixels_per_point);
    assert!(!mesh.is_empty());
    std::hint::black_box(mesh);
}

#[cfg(not(feature = "eframe"))]
fn main() {
    let ctx = Context::default();
    let mut graph = Graph::new();
    for _ in 0..20 {
        frame(&ctx, &mut graph, &[]);
    }
    let mut times: Vec<_> = (0..300)
        .map(|i| {
            graph.pan.x = (i % 50) as f32;
            let now = std::time::Instant::now();
            frame(&ctx, &mut graph, &[]);
            now.elapsed()
        })
        .collect();
    times.sort();
    println!("p50 {:?}, p95 {:?}", times[149], times[284]);
}

#[test]
fn keyboard_camera_and_selection() {
    let mut g = Graph::new();
    let ctx = Context::default();
    frame(&ctx, &mut g, &[Key::ArrowLeft, Key::D, Key::ArrowUp]);
    assert_eq!(g.focus, N - 1);
    assert_eq!(g.pan.x, 15.);
    assert!(g.zoom > 1.);
    frame(&ctx, &mut g, &[Key::ArrowRight, Key::A, Key::ArrowDown]);
    assert_eq!(g.focus, 0);
    assert_eq!(g.pan, Vec2::ZERO);
    assert!((g.zoom - 1.).abs() < 0.001);
}
