-- Run this for every SQLite connection, not only during schema creation.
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
    -- Digit-only TEXT prevents JavaScript precision loss for large IDs.
    id TEXT PRIMARY KEY
        CHECK (id <> '' AND id NOT GLOB '*[^0-9]*'),

    -- May be NULL for an ID-only placeholder discovered through an edge.
    username TEXT COLLATE NOCASE,
    name TEXT,

    -- Store only infrequently queried or source-specific attributes here.
    -- Frequently searched attributes should receive dedicated columns.
    metadata TEXT
        CHECK (metadata IS NULL OR json_valid(metadata)),

    -- Unix timestamps in milliseconds.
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

-- Helps exact and prefix-oriented name searches. Add SQLite FTS5 later if
-- efficient substring or fuzzy name searching becomes necessary.
CREATE INDEX IF NOT EXISTS idx_users_name
    ON users(name COLLATE NOCASE);

-- Records accepted snapshots for auditability and idempotency. import_id is an
-- opaque, producer-assigned stable ID. payload_hash is a lowercase SHA-256 hex
-- digest of the normalized snapshot envelope and records.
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

-- The one-row global watermark prevents a late snapshot in either graph
-- direction from reversing newer evidence about the same edge.
CREATE TABLE IF NOT EXISTS import_state (
    singleton INTEGER PRIMARY KEY
        CHECK (singleton = 1),
    last_snapshot_at INTEGER NOT NULL
        CHECK (last_snapshot_at >= 0)
) STRICT;

-- One row represents one uninterrupted period in which follower_id followed
-- followed_id. ended_at IS NULL means the relationship currently exists.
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

-- Current outgoing lookup and protection against duplicate current edges.
CREATE UNIQUE INDEX IF NOT EXISTS idx_follow_periods_active_edge
    ON follow_periods(follower_id, followed_id)
    WHERE ended_at IS NULL;

-- Current incoming lookup. It indexes the same current edges in reverse order.
CREATE INDEX IF NOT EXISTS idx_follow_periods_current_incoming
    ON follow_periods(followed_id, follower_id)
    WHERE ended_at IS NULL;

-- Outgoing history and history for one specific directed pair.
CREATE INDEX IF NOT EXISTS idx_follow_periods_outgoing_history
    ON follow_periods(follower_id, followed_id, first_seen_at);

-- Incoming history.
CREATE INDEX IF NOT EXISTS idx_follow_periods_incoming_history
    ON follow_periods(followed_id, follower_id, first_seen_at);
