use eframe::egui;
use std::{io::Write, path::PathBuf, time::Duration};
use tokio::runtime::Handle;

#[derive(Default)]
pub struct Controls {
    pub python: String,
    pub cookie: String,
    pub agent: String,
    file: Option<(PathBuf, String)>,
    notice: String,
    crawler: bool,
    seeds: String,
    depth: u8,
    run: String,
    redis: String,
    prefix: String,
    confirm_cancel: Option<String>,
    pending: Option<std::sync::mpsc::Receiver<Option<serde_json::Value>>>,
    status: String,
}

fn field(line: &str) -> Option<(&str, &str)> {
    let (k, v) = line
        .trim()
        .strip_prefix("export ")
        .unwrap_or(line)
        .split_once('=')?;
    let v = v.trim();
    let value = if v.starts_with(['\'', '"']) {
        let q = v.chars().next()?;
        v[1..].split_once(q)?.0
    } else {
        v.split_once(" #").map_or(v, |x| x.0).trim()
    };
    Some((k.trim(), value))
}

impl Controls {
    fn load(&mut self, path: PathBuf) -> Result<(), ()> {
        let text = std::fs::read_to_string(&path).map_err(|_| ())?;
        let mut cookie = "";
        let mut agent = "";
        for (k, v) in text.lines().filter_map(field) {
            match k {
                "INSTAGRAM_COOKIES" => cookie = v,
                "USER_AGENT" => agent = v,
                _ => {}
            }
        }
        if cookie.is_empty() && agent.is_empty() {
            return Err(());
        }
        self.cookie = cookie.into();
        self.agent = agent.into();
        self.file = Some((path, text));
        Ok(())
    }
    fn save(&mut self, path: PathBuf) -> Result<(), ()> {
        let old = self
            .file
            .as_ref()
            .filter(|(p, _)| p == &path)
            .map(|x| x.1.as_str());
        let mut text = String::new();
        for line in old.unwrap_or("").lines() {
            if !matches!(field(line), Some(("INSTAGRAM_COOKIES" | "USER_AGENT", _))) {
                text.push_str(line);
                text.push('\n');
            }
        }
        for (key, v) in [
            ("INSTAGRAM_COOKIES", &self.cookie),
            ("USER_AGENT", &self.agent),
        ] {
            if v.contains(['\r', '\n', '\'', '\\']) {
                return Err(());
            }
            if !v.is_empty() {
                text.push_str(&format!("{key}='{v}'\n"));
            }
        }
        let mut temp = tempfile::NamedTempFile::new_in(path.parent().ok_or(())?).map_err(|_| ())?;
        temp.write_all(text.as_bytes()).map_err(|_| ())?;
        if let Some(original) = old {
            if std::fs::read_to_string(&path).map_err(|_| ())? != original {
                return Err(());
            }
            temp.persist(&path).map_err(|_| ())?;
        } else {
            temp.persist_noclobber(&path).map_err(|_| ())?;
        }
        self.file = Some((path, text));
        Ok(())
    }
    pub fn credentials(&mut self, ui: &mut egui::Ui) {
        ui.horizontal(|ui| {
            if ui.button("Load .env").clicked() {
                if let Some(p) = rfd::FileDialog::new().pick_file() {
                    self.notice = if self.load(p).is_ok() {
                        "Loaded"
                    } else {
                        "Cannot read scraper fields"
                    }
                    .into();
                }
            }
            if ui
                .add_enabled(!self.cookie.is_empty(), egui::Button::new("Save .env"))
                .clicked()
            {
                if let Some(p) = self
                    .file
                    .as_ref()
                    .map(|f| f.0.clone())
                    .or_else(|| rfd::FileDialog::new().set_file_name(".env").save_file())
                {
                    self.notice = if self.save(p).is_ok() {
                        "Saved"
                    } else {
                        "Save failed. Check file changes, quotes or permissions."
                    }
                    .into();
                }
            }
            if ui.button("Clear").clicked() {
                self.cookie.clear();
                self.agent.clear();
                self.file = None;
                self.notice.clear();
            }
            ui.label(&self.notice);
        });
        if let Some((p, _)) = &self.file {
            ui.weak(p.display().to_string());
        }
        ui.label("INSTAGRAM_COOKIES");
        ui.add(
            egui::TextEdit::singleline(&mut self.cookie)
                .password(true)
                .desired_width(f32::INFINITY),
        );
        ui.label("USER_AGENT (optional)");
        ui.add(egui::TextEdit::singleline(&mut self.agent).desired_width(f32::INFINITY));
        ui.weak("Save writes plaintext credentials. Unsaved edits apply on connection.");
    }
    pub fn show(&mut self, ui: &mut egui::Ui, h: &Handle) -> bool {
        ui.horizontal(|ui| {
            ui.selectable_value(&mut self.crawler, false, "Snapshot");
            ui.selectable_value(&mut self.crawler, true, "Crawler");
        });
        ui.horizontal(|ui| {
            ui.label("Trusted Python executable");
            ui.text_edit_singleline(&mut self.python);
            if ui.button("Browse...").clicked() {
                if let Some(p) = rfd::FileDialog::new().pick_file() {
                    self.python = p.display().to_string();
                }
            }
        });
        if !self.crawler {
            return false;
        }
        ui.weak("Manage the Redis queue. Workers and importer run separately with their own credentials and destination.");
        if let Some(rx) = &self.pending {
            match rx.try_recv() {
                Err(std::sync::mpsc::TryRecvError::Empty) => {
                    ui.spinner();
                    ui.ctx().request_repaint_after(Duration::from_millis(100));
                    return true;
                }
                result => {
                    self.pending = None;
                    self.status =
                        "Command failed. Check Python, crawler dependencies, Redis and run ID."
                            .into();
                    if let Ok(Some(data)) = result {
                        if let Some(id) = data["run_id"].as_str() {
                            self.run = id.to_owned();
                        }
                        self.status = format!(
                            "State   {}     Targets   {}\n{}",
                            data["state"], data["targetCount"], data["counts"]
                        );
                    }
                }
            }
        }
        ui.label("Redis URL (default localhost)");
        ui.add(egui::TextEdit::singleline(&mut self.redis).password(true));
        ui.label("Queue key prefix (optional)");
        ui.text_edit_singleline(&mut self.prefix);
        ui.label("Seed IDs, comma or space separated");
        ui.text_edit_singleline(&mut self.seeds);
        ui.horizontal(|ui| {
            ui.label("Max depth");
            ui.add(egui::DragValue::new(&mut self.depth));
            let seeds: Vec<_> = self
                .seeds
                .split(|c: char| c == ',' || c.is_whitespace())
                .filter(|v| !v.is_empty())
                .collect();
            if ui
                .add_enabled(
                    !seeds.is_empty()
                        && seeds.iter().all(|s| s.bytes().all(|b| b.is_ascii_digit())),
                    egui::Button::new("Queue crawl"),
                )
                .clicked()
            {
                let mut args = vec!["create".into(), "--depth".into(), self.depth.to_string()];
                for s in seeds {
                    args.extend(["--seed".into(), s.into()]);
                }
                self.command(h, args);
            }
        });
        ui.label("Run ID");
        ui.text_edit_singleline(&mut self.run);
        ui.horizontal(|ui| {
            for action in ["Status", "Pause", "Resume"] {
                if ui
                    .add_enabled(!self.run.trim().is_empty(), egui::Button::new(action))
                    .clicked()
                {
                    self.command(h, vec![action.to_lowercase(), self.run.trim().into()]);
                }
            }
        });
        if !self.run.trim().is_empty() {
            let id = self.run.trim().to_owned();
            if self.confirm_cancel.as_ref() == Some(&id) {
                ui.horizontal(|ui| {
                    if ui.button(format!("Confirm cancellation of {id}")).clicked() {
                        self.command(h, vec!["cancel".into(), id, "--yes".into()]);
                    }
                    if ui.button("Keep run").clicked() {
                        self.confirm_cancel = None;
                    }
                });
            } else if ui.button("Cancel crawl...").clicked() {
                self.confirm_cancel = Some(id);
            }
        }
        ui.label(&self.status);
        true
    }
    fn command(&mut self, h: &Handle, args: Vec<String>) {
        self.confirm_cancel = None;
        let python = PathBuf::from(&self.python);
        if !python.is_absolute() {
            self.status = "Select an absolute Python path.".into();
            return;
        }
        #[cfg(not(feature = "bundled"))]
        let root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..");
        #[cfg(feature = "bundled")]
        let root = std::env::current_exe()
            .unwrap_or_default()
            .with_file_name("resources");
        if !root.join("bot/crawler/cli.py").is_file() {
            self.status = "Crawler module missing from installation".into();
            return;
        }
        let mut cmd = tokio::process::Command::new(python);
        cmd.env_clear().env("SEARCH_KIT_ISOLATED","1").kill_on_drop(true).current_dir(root)
 .args(["-I","-B","-c","import sys,os;sys.path.insert(0,os.getcwd());from bot.crawler.cli import main;sys.exit(main())","--json","run"]).args(args);
        #[cfg(windows)]
        {
            cmd.creation_flags(0x08000000);
            if let Some(v) = std::env::var_os("SystemRoot") {
                cmd.env("SystemRoot", v);
            }
        }
        for (key, val) in [
            ("CRAWLER_REDIS_URL", &self.redis),
            ("CRAWLER_KEY_PREFIX", &self.prefix),
        ] {
            if !val.is_empty() {
                cmd.env(key, val);
            }
        }
        let (tx, rx) = std::sync::mpsc::channel();
        self.pending = Some(rx);
        h.spawn(async move {
            let out = tokio::time::timeout(Duration::from_secs(20), cmd.output())
                .await
                .ok()
                .and_then(Result::ok)
                .filter(|o| o.status.success())
                .and_then(|o| serde_json::from_slice(&o.stdout).ok());
            let _ = tx.send(out);
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn edit_preserves_other_keys_and_detects_conflicts() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(".env");
        std::fs::write(
            &path,
            "# sample\nOTHER=keep\nINSTAGRAM_COOKIES='a=b; c=d'\nUSER_AGENT=browser\n",
        )
        .unwrap();
        let mut c = Controls::default();
        c.load(path.clone()).unwrap();
        assert_eq!(c.cookie, "a=b; c=d");
        assert_eq!(c.agent, "browser");
        c.agent = "updated".into();
        c.save(path.clone()).unwrap();
        let text = std::fs::read_to_string(&path).unwrap();
        assert!(text.contains("# sample\nOTHER=keep\n"));
        assert!(text.contains("USER_AGENT='updated'"));
        std::fs::write(&path, "changed").unwrap();
        assert!(c.save(path.clone()).is_err());
        assert_eq!(std::fs::read_to_string(path).unwrap(), "changed");
    }
}
