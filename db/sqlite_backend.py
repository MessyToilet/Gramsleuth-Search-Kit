import sqlite3
from db.storage import Storage
from scraper.models import User, Relationship

CREATE_USERS = """
CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    username TEXT
);
"""

CREATE_RELATIONSHIPS = """
CREATE TABLE IF NOT EXISTS relationships (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    src TEXT,
    dst TEXT,
    type TEXT,
    timestamp DATETIME DEFAULT CURRENT_TIMESTAMP
);
"""

class SQLiteBackend(Storage):
    def __init__(self, db_path: str = "data/gramsleuth.db"):
        # `check_same_thread=False` allows use across multiple functions
        self.conn = sqlite3.connect(db_path, check_same_thread=False)
        self.init_db()

    def init_db(self):
        cur = self.conn.cursor()
        cur.execute(CREATE_USERS)
        cur.execute(CREATE_RELATIONSHIPS)
        self.conn.commit()

    def insert_user(self, user: User):
        """Insert a user if they don't already exist."""
        self.conn.execute(
            "INSERT OR IGNORE INTO users (id, username) VALUES (?, ?)",
            (user.id, user.username),
        )
        self.conn.commit()

    def insert_relationship(self, rel: Relationship):
        """Insert a follow/followed_by relationship."""
        self.conn.execute(
            "INSERT INTO relationships (src, dst, type) VALUES (?, ?, ?)",
            (rel.src, rel.dst, rel.type),
        )
        self.conn.commit()

    def close(self):
        self.conn.close()
