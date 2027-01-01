"""SQLite access layer: schema, migrations (PRAGMA user_version) and seeding.

One connection per request/task; WAL journal + busy_timeout so readers never
block writers. Writes go through `write_lock` + BEGIN IMMEDIATE transactions.
"""

from __future__ import annotations

import sqlite3
import threading
import time
import uuid
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Iterator

from .config import get_settings

SCHEMA_VERSION = 2

DEFAULT_GROUP_NAME = "我们的小家"
DEFAULT_GROUP_AVATAR = "🏡"

DEFAULT_EXPENSE_CATEGORIES: list[tuple[str, str]] = [
    ("买菜", "buy"),
    ("孩子", "child"),
    ("水电煤", "utilities"),
    ("打车", "taxi"),
    ("外卖", "takeout"),
    ("日用", "daily"),
    ("话费", "phone"),
    ("小吃", "snack"),
    ("零食", "treat"),
    ("停车费", "parking"),
    ("服饰", "clothing"),
    ("大餐", "feast"),
    ("汽车", "car"),
    ("人情", "gift"),
    ("医疗", "medical"),
    ("房贷", "mortgage"),
    ("娱乐", "entertainment"),
    ("美妆", "beauty"),
    ("网购", "shopping"),
]

DEFAULT_INCOME_CATEGORIES: list[tuple[str, str]] = [
    ("工资", "salary"),
    ("奖金", "bonus"),
    ("理财", "invest"),
    ("红包", "redpacket"),
    ("报销", "reimburse"),
    ("兼职", "parttime"),
    ("其他", "other"),
]

# Serialises write transactions inside this single-process deployment.
write_lock = threading.RLock()

SCHEMA: list[str] = [
    """
    CREATE TABLE IF NOT EXISTS groups(
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      avatar TEXT,
      seq INTEGER NOT NULL DEFAULT 0,
      profile_seq INTEGER NOT NULL DEFAULT 0,
      rev INTEGER NOT NULL DEFAULT 1,
      created_at INTEGER NOT NULL
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS users(
      id TEXT PRIMARY KEY,
      group_id TEXT NOT NULL REFERENCES groups(id),
      username TEXT NOT NULL UNIQUE,
      pw_hash TEXT NOT NULL,
      is_admin INTEGER NOT NULL DEFAULT 0,
      display_name TEXT NOT NULL,
      avatar TEXT,
      created_at INTEGER NOT NULL
    )
    """,
    "CREATE INDEX IF NOT EXISTS idx_users_group ON users(group_id)",
    """
    CREATE TABLE IF NOT EXISTS tokens(
      hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id),
      device TEXT,
      kind TEXT NOT NULL,
      session_id TEXT NOT NULL,
      used_at INTEGER,
      expires_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL
    )
    """,
    "CREATE INDEX IF NOT EXISTS idx_tokens_session ON tokens(session_id)",
    "CREATE INDEX IF NOT EXISTS idx_tokens_user ON tokens(user_id)",
    """
    CREATE TABLE IF NOT EXISTS ledgers(
      id TEXT PRIMARY KEY,
      group_id TEXT NOT NULL,
      owner_id TEXT NOT NULL,
      name TEXT NOT NULL,
      avatar TEXT,
      rev INTEGER NOT NULL,
      seq INTEGER NOT NULL,
      deleted INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
    )
    """,
    "CREATE INDEX IF NOT EXISTS idx_ledgers_group ON ledgers(group_id, seq)",
    "CREATE INDEX IF NOT EXISTS idx_ledgers_owner ON ledgers(owner_id)",
    """
    CREATE TABLE IF NOT EXISTS categories(
      id TEXT PRIMARY KEY,
      group_id TEXT NOT NULL,
      kind TEXT NOT NULL CHECK(kind IN ('expense','income')),
      name TEXT NOT NULL,
      icon TEXT NOT NULL DEFAULT 'other',
      sort INTEGER NOT NULL DEFAULT 0,
      is_split INTEGER NOT NULL DEFAULT 0,
      archived INTEGER NOT NULL DEFAULT 0,
      rev INTEGER NOT NULL,
      seq INTEGER NOT NULL,
      deleted INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
    )
    """,
    "CREATE INDEX IF NOT EXISTS idx_categories_group ON categories(group_id, seq)",
    """
    CREATE TABLE IF NOT EXISTS txns(
      id TEXT PRIMARY KEY,
      group_id TEXT NOT NULL,
      ledger_id TEXT NOT NULL,
      kind TEXT NOT NULL CHECK(kind IN ('expense','income')),
      amount_cents INTEGER NOT NULL CHECK(amount_cents > 0),
      category_id TEXT NOT NULL,
      note TEXT NOT NULL DEFAULT '',
      occurred_at INTEGER NOT NULL,
      day TEXT NOT NULL,
      source TEXT NOT NULL DEFAULT 'manual',
      split TEXT,
      rev INTEGER NOT NULL,
      seq INTEGER NOT NULL,
      deleted INTEGER NOT NULL DEFAULT 0
    )
    """,
    "CREATE INDEX IF NOT EXISTS idx_txn_seq ON txns(group_id, seq)",
    "CREATE INDEX IF NOT EXISTS idx_txn_day ON txns(ledger_id, day)",
    "CREATE INDEX IF NOT EXISTS idx_txn_cat ON txns(category_id, day)",
    """
    CREATE TABLE IF NOT EXISTS applied_ops(
      user_id TEXT NOT NULL,
      op_id TEXT NOT NULL,
      req_hash TEXT NOT NULL,
      result TEXT NOT NULL,
      at INTEGER NOT NULL,
      PRIMARY KEY(user_id, op_id)
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS invites(
      hash TEXT PRIMARY KEY,
      group_id TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      used_at INTEGER,
      created_at INTEGER NOT NULL,
      created_by TEXT
    )
    """,
    "CREATE INDEX IF NOT EXISTS idx_invites_group ON invites(group_id, created_at)",
    """
    CREATE TABLE IF NOT EXISTS audit_logs(
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT,
      action TEXT,
      entity TEXT,
      entity_id TEXT,
      before_json TEXT,
      after_json TEXT,
      at INTEGER NOT NULL
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS ai_cache(
      cache_key TEXT PRIMARY KEY,
      summary_hash TEXT NOT NULL,
      preset TEXT NOT NULL,
      content TEXT NOT NULL,
      model TEXT,
      created_at INTEGER NOT NULL
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS ai_usage(
      user_id TEXT NOT NULL,
      day TEXT NOT NULL,
      count INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY(user_id, day)
    )
    """,
]

_initialized: set[str] = set()
_init_lock = threading.Lock()


def now_ms() -> int:
    return int(time.time() * 1000)


def now_s() -> int:
    return int(time.time())


def new_id() -> str:
    return str(uuid.uuid4())


def db_path() -> str:
    return get_settings().db_path


def connect(path: str | None = None) -> sqlite3.Connection:
    target = path or db_path()
    conn = sqlite3.connect(target, timeout=15.0, isolation_level=None, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA busy_timeout = 5000")
    conn.execute("PRAGMA foreign_keys = ON")
    return conn


def _backup(path: Path) -> None:
    """Copy the database (WAL-safe) before a schema migration."""
    stamp = int(time.time())
    dest = path.with_name(f"{path.name}.bak-{stamp}")
    src = sqlite3.connect(str(path))
    try:
        dst = sqlite3.connect(str(dest))
        try:
            src.backup(dst)
        finally:
            dst.close()
    finally:
        src.close()


def _migrate(conn: sqlite3.Connection) -> None:
    columns = {row["name"] for row in conn.execute("PRAGMA table_info(txns)")}
    if "deleted_at" not in columns:
        conn.execute("ALTER TABLE txns ADD COLUMN deleted_at INTEGER")
        # 升级前已在回收站的账单，从升级时刻开始计时
        conn.execute("UPDATE txns SET deleted_at = ? WHERE deleted = 1", (now_ms(),))


def init_db(path: str | None = None) -> None:
    target = Path(path or db_path())
    target.parent.mkdir(parents=True, exist_ok=True)
    conn = connect(str(target))
    try:
        version = int(conn.execute("PRAGMA user_version").fetchone()[0])
        if version >= SCHEMA_VERSION:
            return
        if version > 0:
            _backup(target)
        conn.execute("PRAGMA journal_mode = WAL")
        conn.execute("BEGIN IMMEDIATE")
        try:
            for stmt in SCHEMA:
                conn.execute(stmt)
            _migrate(conn)
            conn.execute(f"PRAGMA user_version = {SCHEMA_VERSION}")
            conn.execute("COMMIT")
        except BaseException:
            conn.execute("ROLLBACK")
            raise
    finally:
        conn.close()


def get_conn() -> sqlite3.Connection:
    """Connection to the configured database, initialising it on first use."""
    target = db_path()
    if target not in _initialized or not Path(target).exists():
        with _init_lock:
            if target not in _initialized or not Path(target).exists():
                init_db(target)
                _initialized.add(target)
    return connect(target)


def reset_init_cache() -> None:
    """Test helper: forget which paths were initialised."""
    with _init_lock:
        _initialized.clear()


@contextmanager
def transaction(conn: sqlite3.Connection) -> Iterator[sqlite3.Connection]:
    """BEGIN IMMEDIATE … COMMIT/ROLLBACK."""
    conn.execute("BEGIN IMMEDIATE")
    try:
        yield conn
    except BaseException:
        try:
            conn.execute("ROLLBACK")
        except sqlite3.Error:
            pass
        raise
    else:
        conn.execute("COMMIT")


class savepoint:
    """SAVEPOINT wrapper usable inside an open transaction."""

    def __init__(self, conn: sqlite3.Connection, name: str) -> None:
        self.conn = conn
        self.name = name

    def __enter__(self) -> "savepoint":
        self.conn.execute(f"SAVEPOINT {self.name}")
        return self

    def __exit__(self, exc_type: Any, exc: Any, tb: Any) -> bool:
        if exc_type is None:
            self.conn.execute(f"RELEASE {self.name}")
        else:
            try:
                self.conn.execute(f"ROLLBACK TO {self.name}")
                self.conn.execute(f"RELEASE {self.name}")
            except sqlite3.Error:
                pass
        return False


def next_seq(conn: sqlite3.Connection, group_id: str) -> int:
    row = conn.execute("UPDATE groups SET seq = seq + 1 WHERE id = ? RETURNING seq", (group_id,)).fetchone()
    if row is None:
        raise sqlite3.IntegrityError("group not found")
    return int(row[0])


# ---------------------------------------------------------------------------
# Seeding helpers (also used by app.cli)
# ---------------------------------------------------------------------------


def seed_default_categories(conn: sqlite3.Connection, group_id: str) -> None:
    now = now_ms()
    rows: list[tuple[str, str, str, int]] = []
    for idx, (name, icon) in enumerate(DEFAULT_EXPENSE_CATEGORIES):
        rows.append(("expense", name, icon, idx))
    for idx, (name, icon) in enumerate(DEFAULT_INCOME_CATEGORIES):
        rows.append(("income", name, icon, 100 + idx))
    for kind, name, icon, sort in rows:
        seq = next_seq(conn, group_id)
        conn.execute(
            "INSERT INTO categories(id, group_id, kind, name, icon, sort, is_split, archived, rev, seq, deleted, created_at)"
            " VALUES(?,?,?,?,?,?,0,0,1,?,0,?)",
            (new_id(), group_id, kind, name, icon, sort, seq, now),
        )


def create_group(
    conn: sqlite3.Connection,
    name: str = DEFAULT_GROUP_NAME,
    avatar: str | None = DEFAULT_GROUP_AVATAR,
) -> str:
    """Create a group with its default categories. Must run inside a transaction."""
    gid = new_id()
    now = now_ms()
    conn.execute(
        "INSERT INTO groups(id, name, avatar, seq, profile_seq, rev, created_at) VALUES(?,?,?,0,0,1,?)",
        (gid, name, avatar, now),
    )
    # The group profile row is itself a syncable record: give it its own seq so
    # the first pull (since=0) includes it and checksums match on fresh clients.
    seq = next_seq(conn, gid)
    conn.execute("UPDATE groups SET profile_seq = ? WHERE id = ?", (seq, gid))
    seed_default_categories(conn, gid)
    return gid


def create_user(
    conn: sqlite3.Connection,
    username: str,
    pw_hash: str,
    *,
    display_name: str | None = None,
    is_admin: int = 0,
    group_id: str | None = None,
    group_name: str = DEFAULT_GROUP_NAME,
    group_avatar: str = DEFAULT_GROUP_AVATAR,
    avatar: str | None = None,
    ledger_name: str | None = None,
    ledger_avatar: str | None = None,
) -> dict[str, Any]:
    """Create a user plus their own ledger. Must run inside a transaction."""
    now = now_ms()
    if group_id is None:
        group_id = create_group(conn, group_name, group_avatar)
    uid = new_id()
    display = (display_name or "").strip() or username
    conn.execute(
        "INSERT INTO users(id, group_id, username, pw_hash, is_admin, display_name, avatar, created_at)"
        " VALUES(?,?,?,?,?,?,?,?)",
        (uid, group_id, username, pw_hash, 1 if is_admin else 0, display, avatar, now),
    )
    ledger_id = new_id()
    seq = next_seq(conn, group_id)
    conn.execute(
        "INSERT INTO ledgers(id, group_id, owner_id, name, avatar, rev, seq, deleted, created_at)"
        " VALUES(?,?,?,?,?,1,?,0,?)",
        (
            ledger_id,
            group_id,
            uid,
            (ledger_name or "").strip() or display,
            ledger_avatar or ("🌿" if is_admin else "☕"),
            seq,
            now,
        ),
    )
    return {
        "id": uid,
        "group_id": group_id,
        "username": username,
        "display_name": display,
        "is_admin": 1 if is_admin else 0,
        "ledger_id": ledger_id,
    }


def clear_all_tables(conn: sqlite3.Connection) -> None:
    """Test helper: empty every table while keeping the schema."""
    for table in (
        "applied_ops",
        "audit_logs",
        "ai_cache",
        "ai_usage",
        "invites",
        "tokens",
        "txns",
        "categories",
        "ledgers",
        "users",
        "groups",
    ):
        conn.execute(f"DELETE FROM {table}")
