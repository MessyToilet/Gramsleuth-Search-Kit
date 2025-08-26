from .sqlite_backend import SQLiteBackend
#python -c "from db import init_db; init_db('data/gramsleuth.db')"


__all__ = ["SQLiteBackend"]


def init_db(db_path: str):
    """
    Initialize the SQLite database with required tables.
    This can be called manually to set up the DB before scraping.
    """
    db = SQLiteBackend(db_path)
    db.close()
    print(f"[+] Initialized database at {db_path}")
