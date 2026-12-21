use serde::{Deserialize, Deserializer, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Provider {
    Sqlite,
    Postgresql,
}

#[derive(Debug, Deserialize)]
pub struct Ready {
    pub status: ReadyStatus,
    pub provider: Provider,
}

#[derive(Debug, Deserialize)]
pub enum ReadyStatus {
    #[serde(rename = "ready")]
    Ready,
}

#[derive(Debug, Deserialize)]
pub struct Live {
    pub status: LiveStatus,
}

#[derive(Debug, Deserialize)]
pub enum LiveStatus {
    #[serde(rename = "ok")]
    Ok,
}

#[derive(Debug, Clone, Copy, Serialize)]
pub struct Pagination {
    pub limit: u32,
    pub offset: u64,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Page<T> {
    pub items: Vec<T>,
    pub limit: u32,
    pub offset: u64,
    pub has_more: bool,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct User {
    pub id: String,
    pub username: Option<String>,
    pub name: Option<String>,
    pub metadata: Option<serde_json::Map<String, serde_json::Value>>,
    pub first_seen_at: u64,
    pub last_seen_at: u64,
    pub updated_at: u64,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FollowPeriod {
    pub period_id: u64,
    pub follower_id: String,
    pub followed_id: String,
    pub first_seen_at: u64,
    pub last_seen_at: u64,
    pub ended_at: Option<u64>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FollowerChanges {
    pub previous_snapshot_at: Option<u64>,
    pub current_snapshot_at: Option<u64>,
    pub followed_by: Vec<User>,
    pub unfollowed_by: Vec<User>,
}

#[derive(Debug, Clone, PartialEq, Eq, Hash, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Edge {
    pub follower_id: String,
    pub followed_id: String,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct GraphSnapshot {
    pub users: Vec<User>,
    pub edges: Vec<Edge>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct GraphPage {
    #[serde(flatten)]
    pub page: Page<User>,
    pub edges: Vec<Edge>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Direction {
    Incoming,
    Outgoing,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Operation {
    Union,
    Intersection,
    Difference,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GraphQuery {
    pub subject_ids: Vec<String>,
    pub direction: Direction,
    pub operation: Operation,
    #[serde(flatten)]
    pub page: Pagination,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportState {
    #[serde(deserialize_with = "nullable")]
    pub last_snapshot_at: Option<u64>,
}

// Preserve required nullable keys. A missing snapshot key must never silently become null.
fn nullable<'de, D: Deserializer<'de>, T: Deserialize<'de>>(d: D) -> Result<Option<T>, D::Error> {
    Option::deserialize(d)
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct SnapshotUser {
    pub id: String,
    #[serde(deserialize_with = "nullable")]
    pub username: Option<String>,
    #[serde(deserialize_with = "nullable")]
    pub name: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct RelationshipList {
    pub complete: bool,
    pub users: Vec<SnapshotUser>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Snapshot {
    pub schema_version: u32,
    pub import_id: String,
    pub snapshot_at: u64,
    pub subject: SnapshotUser,
    pub following: RelationshipList,
    pub followers: RelationshipList,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ImportStatus {
    Imported,
    Replayed,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportResult {
    pub status: ImportStatus,
    pub import_id: String,
    pub payload_hash: String,
    pub users_upserted: u64,
    pub edges_refreshed: u64,
    pub periods_started: u64,
    pub periods_ended: u64,
}
