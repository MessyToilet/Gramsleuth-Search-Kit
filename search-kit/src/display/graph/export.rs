use super::{egui, Graph, Rect, Ui};
use egui::{ColorImage, Context, Event, UserData, ViewportCommand};
use image::{ImageFormat, RgbaImage};
use std::{
    io::{self, Write},
    path::PathBuf,
    sync::mpsc::{self, Receiver},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

#[derive(Default)]
pub(in crate::display) struct Exports {
    capture: Option<(UserData, Instant)>,
    saving: Option<Receiver<String>>,
    status: String,
}

struct Crop {
    rect: Rect,
    scale: f32,
    screen: [usize; 2],
}

impl Crop {
    fn apply(&self, frame: &ColorImage) -> io::Result<RgbaImage> {
        let min = self.rect.min * self.scale;
        let max = self.rect.max * self.scale;
        let (left, top) = (min.x.ceil() as usize, min.y.ceil() as usize);
        let (right, bottom) = (max.x.floor() as usize, max.y.floor() as usize);
        if frame.size != self.screen
            || left >= right
            || top >= bottom
            || right > frame.width()
            || bottom > frame.height()
        {
            return Err(io::Error::other("Canvas size changed. Retry export."));
        }
        Ok(RgbaImage::from_fn(
            (right - left) as u32,
            (bottom - top) as u32,
            |x, y| {
                image::Rgba(frame[(left + x as usize, top + y as usize)].to_srgba_unmultiplied())
            },
        ))
    }
}

impl Exports {
    pub(super) fn capture(&mut self, ctx: &Context, rect: Rect) {
        let scale = ctx.pixels_per_point();
        let screen = ctx.screen_rect().size() * scale;
        let data = UserData::new(Crop {
            rect,
            scale,
            screen: [screen.x.round() as usize, screen.y.round() as usize],
        });
        ctx.send_viewport_cmd(ViewportCommand::Screenshot(data.clone()));
        self.capture = Some((data, Instant::now()));
        self.status.clear();
        ctx.request_repaint_after(Duration::from_secs(3));
    }

    fn poll(&mut self, ctx: &Context) {
        if let Some(rx) = &self.saving {
            match rx.try_recv() {
                Ok(result) => self.status = result,
                Err(mpsc::TryRecvError::Empty) => return,
                Err(_) => self.status = "Export interrupted".into(),
            }
            self.saving = None;
        }
        let Some((token, start)) = &self.capture else {
            return;
        };
        let frame = ctx.input(|i| {
            i.events.iter().find_map(|event| match event {
                Event::Screenshot {
                    user_data, image, ..
                } if user_data == token => Some(image.clone()),
                _ => None,
            })
        });
        if let Some(frame) = frame {
            let crop = token.data.as_ref().unwrap().downcast_ref::<Crop>().unwrap();
            let pixels = crop.apply(&frame);
            self.capture = None;
            match pixels {
                Ok(pixels) => self.save(ctx, "png", move |file| {
                    pixels
                        .write_to(file, ImageFormat::Png)
                        .map_err(io::Error::other)
                }),
                Err(e) => self.status = e.to_string(),
            }
        } else if start.elapsed() >= Duration::from_secs(3) {
            self.capture = None;
            self.status = "Capture timed out. Retry export.".into();
        }
    }

    pub(in crate::display) fn controls(
        &mut self,
        ui: &mut Ui,
        graph: &Graph,
        scope: Option<String>,
    ) -> bool {
        self.poll(ui.ctx());
        let busy = self.saving.is_some() || self.capture.is_some();
        let ready = !busy
            && scope.is_some()
            && !graph.users.is_empty()
            && graph.pending.is_none()
            && graph.cells.len() == graph.users.len();
        let mut png = false;
        ui.add_enabled_ui(ready, |ui| {
            ui.menu_button("💾 ▾", |ui| {
                if ui.button("PNG").clicked() {
                    png = true;
                    ui.close_menu();
                }
                if ui.button("SQL").clicked() {
                    if let Some(scope) = scope {
                        let snapshot = Snapshot::new(graph, scope);
                        self.save(ui.ctx(), "sql", move |file| snapshot.write(file));
                    }
                    ui.close_menu();
                }
            })
            .response
            .on_hover_text("Save graph")
            .on_disabled_hover_text("Load a graph and pause the simulation to save");
        });
        png
    }

    pub(super) fn status(&self, ui: &mut Ui) {
        let busy = self.saving.is_some() || self.capture.is_some();
        if busy {
            ui.spinner();
        } else if !self.status.is_empty() {
            ui.small(&self.status);
        }
    }

    fn save(
        &mut self,
        ctx: &Context,
        extension: &'static str,
        encode: impl FnOnce(&mut std::fs::File) -> io::Result<()> + Send + 'static,
    ) {
        let (tx, rx) = mpsc::channel();
        self.saving = Some(rx);
        let ctx = ctx.clone();
        std::thread::spawn(move || {
            let path = rfd::FileDialog::new()
                .add_filter(extension, &[extension])
                .set_file_name(format!("gramsleuth.{extension}"))
                .save_file();
            let message = match persist(path, encode) {
                Ok(true) => "Export saved".into(),
                Ok(false) => "Save cancelled".into(),
                Err(e) => format!("Export failed ({})", e.kind()),
            };
            let _ = tx.send(message);
            ctx.request_repaint();
        });
    }
}

fn persist(
    path: Option<PathBuf>,
    encode: impl FnOnce(&mut std::fs::File) -> io::Result<()>,
) -> io::Result<bool> {
    let Some(path) = path else { return Ok(false) };
    let mut tmp =
        tempfile::NamedTempFile::new_in(path.parent().unwrap_or(std::path::Path::new(".")))?;
    encode(tmp.as_file_mut())?;
    tmp.as_file().sync_all()?;
    tmp.persist(path)?;
    Ok(true)
}

struct Snapshot {
    users: Vec<super::User>,
    edges: Vec<(usize, usize)>,
    description: String,
    exported_at: u128,
}

fn quote(s: &str) -> String {
    format!(
        "'{}'",
        s.replace(char::from(39), "''")
            .replace('\0', "' || char(0) || '")
    )
}

impl Snapshot {
    fn new(graph: &Graph, description: String) -> Self {
        let mut users = Vec::new();
        let mut map = vec![0; graph.users.len()];
        for (i, u) in graph.users.iter().enumerate() {
            if !graph.hidden.contains(&i) {
                map[i] = users.len();
                users.push(u.clone());
            }
        }
        Self {
            users,
            edges: graph
                .visible_edges()
                .iter()
                .map(|&(a, b)| (map[a], map[b]))
                .collect(),
            description,
            exported_at: SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_millis(),
        }
    }

    fn write(mut self, out: &mut impl Write) -> io::Result<()> {
        let mut out = io::BufWriter::new(out);
        writeln!(out,"-- Gramsleuth displayed-graph export
-- Bounded display subset. Import into a fresh SQLite database.
BEGIN TRANSACTION;
CREATE TABLE IF NOT EXISTS gramsleuth_export_metadata (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS gramsleuth_export_users (id TEXT PRIMARY KEY, username TEXT, name TEXT, first_seen_at INTEGER NOT NULL, last_seen_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS gramsleuth_export_edges (follower_id TEXT NOT NULL, followed_id TEXT NOT NULL, PRIMARY KEY (follower_id, followed_id));")?;
        for (key, value) in [
            ("schema_version", "1".into()),
            ("exported_at", self.exported_at.to_string()),
            ("description", self.description),
            ("node_count", self.users.len().to_string()),
            ("edge_count", self.edges.len().to_string()),
        ] {
            writeln!(out,"INSERT OR REPLACE INTO gramsleuth_export_metadata (key,value) VALUES ('{key}',{});",quote(&value))?;
        }
        let mut sorted = self.users.iter().collect::<Vec<_>>();
        sorted.sort_unstable_by_key(|u| &u.id);
        let optional = |s: &Option<String>| s.as_deref().map_or_else(|| "NULL".into(), quote);
        for u in sorted {
            writeln!(out,"INSERT OR REPLACE INTO gramsleuth_export_users (id,username,name,first_seen_at,last_seen_at,updated_at) VALUES ({},{},{},{},{},{});",
                quote(&u.id),optional(&u.username),optional(&u.name),u.first_seen_at,u.last_seen_at,u.updated_at)?;
        }
        self.edges
            .sort_unstable_by_key(|&(a, b)| (&self.users[a].id, &self.users[b].id));
        for (a, b) in self.edges {
            writeln!(out,"INSERT OR REPLACE INTO gramsleuth_export_edges (follower_id,followed_id) VALUES ({},{});",quote(&self.users[a].id),quote(&self.users[b].id))?;
        }
        writeln!(out, "COMMIT;")?;
        out.flush()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use egui::{pos2, Color32};
    use search_kit::api::{Direction, User};

    #[test]
    fn crop_matches_camera_pixels_and_rejects_resizes() {
        let mut frame = ColorImage::new([12, 10], Color32::RED);
        for y in 2..8 {
            for x in 4..10 {
                frame[(x, y)] = Color32::LIGHT_BLUE;
            }
        }
        frame[(9, 7)] = Color32::GOLD;
        let mut crop = Crop {
            screen: frame.size,
            scale: 2.,
            rect: Rect::from_min_max(pos2(2., 1.), pos2(5., 4.)),
        };
        let pixels = crop.apply(&frame).unwrap();
        let tmp = tempfile::tempdir().unwrap();
        let png = tmp.path().join("graph.png");
        persist(Some(png.clone()), |file| {
            pixels
                .write_to(file, ImageFormat::Png)
                .map_err(io::Error::other)
        })
        .unwrap();
        let read = image::open(png).unwrap().to_rgba8();
        assert_eq!(read.dimensions(), (6, 6));
        assert_eq!(read.get_pixel(5, 5).0, Color32::GOLD.to_array());
        assert!(read.pixels().all(|p| p.0 != Color32::RED.to_array()));
        crop.screen[0] += 1;
        assert!(crop.apply(&frame).is_err());
    }

    #[test]
    fn cancellation_and_failed_writes_leave_files_alone() {
        assert!(!persist(None, |_| panic!("cancelled before encoding")).unwrap());
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("graph.sql");
        std::fs::write(&path, b"old").unwrap();
        assert!(persist(Some(path.clone()), |file| {
            file.write_all(b"new")?;
            Err(io::Error::other("simulated failure"))
        })
        .is_err());
        assert_eq!(std::fs::read(path).unwrap(), b"old");
        assert_eq!(tmp.path().read_dir().unwrap().count(), 1);
    }

    #[test]
    fn sqlite_roundtrip_preserves_ids_names_and_directed_edges() {
        let mut graph = Graph::default();
        let user = User {
            id: "9007199254740993".into(),
            username: None,
            name: Some("O'Brien\n\u{674e}'); DROP TABLE gramsleuth_export_users; --".into()),
            metadata: None,
            first_seen_at: 1,
            last_seen_at: 2,
            updated_at: 3,
        };
        let other = User {
            id: "001".into(),
            name: None,
            username: Some("x'y".into()),
            ..user.clone()
        };
        graph.expand(&user, Direction::Incoming, &[other]);
        let mut sql = Vec::new();
        Snapshot::new(&graph, "Today's graph".into())
            .write(&mut sql)
            .unwrap();
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("export.sql");
        std::fs::write(&path, sql).unwrap();
        let result=std::process::Command::new(if cfg!(windows) {"python"} else {"python3"})
        .args(["-c",r#"
import sqlite3, sys
from pathlib import Path
db=sqlite3.connect(':memory:')
db.executescript(Path(sys.argv[1]).read_text(encoding='utf-8'))
users=db.execute('SELECT * FROM gramsleuth_export_users ORDER BY id').fetchall()
assert users == [('001', "x'y", None,1,2,3), ('9007199254740993',None,"O'Brien\n\u674e'); DROP TABLE gramsleuth_export_users; --",1,2,3)]
assert db.execute('SELECT * FROM gramsleuth_export_edges').fetchall()==[('001','9007199254740993')]
metadata=dict(db.execute('SELECT * FROM gramsleuth_export_metadata'))
assert metadata['exported_at'].isdigit()
assert metadata['description']=="Today's graph"
assert (metadata['schema_version'],metadata['node_count'],metadata['edge_count'])==('1','2','1')
"#]).arg(path).output().unwrap();
        assert!(
            result.status.success(),
            "{}",
            String::from_utf8_lossy(&result.stderr)
        );
    }
}
