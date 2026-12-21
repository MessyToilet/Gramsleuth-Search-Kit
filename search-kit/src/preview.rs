//! Read-only file preflight. Only the caller can submit the captured snapshots.
use crate::{api::Snapshot, ingestion::MAX_BYTES};
use std::{
    collections::HashSet,
    fs::File,
    io::Read,
    path::{Path, PathBuf},
};

pub struct Entry {
    pub path: PathBuf,
    pub summary: String,
    pub index: Option<usize>,
    pub status: String,
}

#[derive(Default)]
pub struct Preview {
    pub entries: Vec<Entry>,
    pub snapshots: Vec<Snapshot>,
}

impl Preview {
    pub fn read(paths: Vec<PathBuf>) -> Self {
        let mut preview = Self::default();
        let mut seen = HashSet::new();
        for path in paths {
            let mut entry = Entry {
                path,
                index: None,
                summary: String::new(),
                status: String::new(),
            };
            match inspect(&entry.path, &mut seen) {
                Ok(s) => {
                    entry.index = Some(preview.snapshots.len());
                    entry.summary = format!(
                        "ID {}   /   {} following   /   {} followers   /   {}",
                        s.subject.id,
                        s.following.users.len(),
                        s.followers.users.len(),
                        s.import_id
                    );
                    entry.status = "Ready".into();
                    preview.snapshots.push(s);
                }
                Err(reason) => entry.status = reason.into(),
            }
            preview.entries.push(entry);
        }
        preview
    }
}

fn inspect(path: &Path, seen: &mut HashSet<PathBuf>) -> Result<Snapshot, &'static str> {
    const UNREADABLE: &str = "Missing or unreadable file";
    const LARGE: &str = "Exceeds 5 MiB";
    let canonical = path.canonicalize().map_err(|_| UNREADABLE)?;
    if !seen.insert(canonical.clone()) {
        return Err("Duplicate path");
    }
    let metadata = canonical.metadata().map_err(|_| UNREADABLE)?;
    if !metadata.is_file() {
        return Err("Expected a regular file");
    }
    if metadata.len() > MAX_BYTES as u64 {
        return Err(LARGE);
    }
    let mut bytes = Vec::new();
    File::open(canonical)
        .map_err(|_| UNREADABLE)?
        .take(MAX_BYTES as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| UNREADABLE)?;
    if bytes.is_empty() {
        return Err("Empty file");
    }
    if bytes.len() > MAX_BYTES {
        return Err(LARGE);
    }
    let s: Snapshot = serde_json::from_slice(&bytes).map_err(|_| "Invalid snapshot JSON")?;
    if s.schema_version != 1 {
        return Err("Unsupported schema version");
    }
    if !s.followers.complete || !s.following.complete {
        return Err("Incomplete relationship lists");
    }
    Ok(s)
}
