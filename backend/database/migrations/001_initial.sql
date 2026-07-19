PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS schema_migrations (
    version TEXT PRIMARY KEY
        CHECK (version <> ''),
    checksum TEXT NOT NULL
        CHECK (
            length(checksum) = 64
            AND checksum NOT GLOB '*[^0-9a-f]*'
        ),
    applied_at INTEGER NOT NULL
        CHECK (applied_at >= 0)
) STRICT;

CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY
        CHECK (id <> '' AND id NOT GLOB '*[^0-9]*'),
    username TEXT COLLATE NOCASE,
    name TEXT,
    metadata TEXT
        CHECK (metadata IS NULL OR json_valid(metadata)),
    first_seen_at INTEGER NOT NULL
        CHECK (first_seen_at >= 0),
    last_seen_at INTEGER NOT NULL
        CHECK (last_seen_at >= first_seen_at),
    updated_at INTEGER NOT NULL
        CHECK (updated_at >= 0)
) STRICT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username
    ON users(username COLLATE NOCASE)
    WHERE username IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_users_name
    ON users(name COLLATE NOCASE);

CREATE TABLE IF NOT EXISTS snapshot_imports (
    import_id TEXT PRIMARY KEY
        CHECK (import_id <> ''),
    payload_hash TEXT NOT NULL
        CHECK (
            length(payload_hash) = 64
            AND payload_hash NOT GLOB '*[^0-9a-f]*'
        ),
    subject_id TEXT NOT NULL,
    direction TEXT NOT NULL
        CHECK (direction IN ('followers', 'following', 'both')),
    snapshot_at INTEGER NOT NULL
        CHECK (snapshot_at >= 0),
    imported_at INTEGER NOT NULL
        CHECK (imported_at >= 0),
    FOREIGN KEY (subject_id)
        REFERENCES users(id)
        ON DELETE RESTRICT
) STRICT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_snapshot_imports_timestamp
    ON snapshot_imports(snapshot_at);

CREATE TABLE IF NOT EXISTS import_state (
    singleton INTEGER PRIMARY KEY
        CHECK (singleton = 1),
    last_snapshot_at INTEGER NOT NULL
        CHECK (last_snapshot_at >= 0)
) STRICT;

CREATE TABLE IF NOT EXISTS follow_periods (
    period_id INTEGER PRIMARY KEY,
    follower_id TEXT NOT NULL,
    followed_id TEXT NOT NULL,
    first_seen_at INTEGER NOT NULL
        CHECK (first_seen_at >= 0),
    last_seen_at INTEGER NOT NULL
        CHECK (last_seen_at >= first_seen_at),
    ended_at INTEGER,
    FOREIGN KEY (follower_id)
        REFERENCES users(id)
        ON DELETE CASCADE,
    FOREIGN KEY (followed_id)
        REFERENCES users(id)
        ON DELETE CASCADE,
    CHECK (follower_id <> followed_id),
    CHECK (ended_at IS NULL OR ended_at >= first_seen_at),
    CHECK (ended_at IS NULL OR last_seen_at <= ended_at)
) STRICT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_follow_periods_active_edge
    ON follow_periods(follower_id, followed_id)
    WHERE ended_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_follow_periods_current_incoming
    ON follow_periods(followed_id, follower_id)
    WHERE ended_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_follow_periods_outgoing_history
    ON follow_periods(follower_id, followed_id, first_seen_at);

CREATE INDEX IF NOT EXISTS idx_follow_periods_incoming_history
    ON follow_periods(followed_id, follower_id, first_seen_at);
