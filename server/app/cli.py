"""Command line management (doc §13: `python -m app.cli create-user 用户名`).

Examples
--------
  python -m app.cli create-user admin                 # first run: group + admin
  python -m app.cli create-user bob                   # joins the first group as a member
  python -m app.cli create-user carol --admin
  python -m app.cli create-user dave --new-group --group-name 爸妈家
  python -m app.cli reset-password admin
  python -m app.cli list-users
"""

from __future__ import annotations

import argparse
import getpass
import sqlite3
import sys
from typing import Any

from .db import (
    DEFAULT_GROUP_AVATAR,
    DEFAULT_GROUP_NAME,
    create_user,
    get_conn,
    init_db,
    reset_init_cache,
    write_lock,
)
from .security import hash_password


def _validate_username(username: str) -> str:
    username = username.strip()
    if not (2 <= len(username) <= 24):
        raise ValueError("用户名需为 2–24 个字符")
    for ch in username:
        if not (ch.isalnum() or ch in "_-."):
            raise ValueError("用户名只能包含文字、字母、数字、下划线、短横线或点")
    return username


def _resolve_password(password: str | None, *, confirm: bool) -> str:
    if password is None:
        if not sys.stdin.isatty():
            raise ValueError("非交互环境请使用 --password 指定密码")
        p1 = getpass.getpass("密码（至少 8 位）: ")
        if confirm:
            p2 = getpass.getpass("再次输入密码: ")
            if p1 != p2:
                raise ValueError("两次输入的密码不一致")
        password = p1
    if len(password) < 8 or len(password) > 128:
        raise ValueError("密码长度需为 8–128 位")
    return password


def cmd_create_user(args: argparse.Namespace) -> int:
    username = _validate_username(args.username)
    password = _resolve_password(args.password, confirm=True)
    pw_hash = hash_password(password)
    display_name = (args.display_name or "").strip() or None
    if display_name is not None and len(display_name) > 24:
        raise ValueError("昵称过长（最多 24 字）")

    init_db()
    conn = get_conn()
    try:
        with write_lock:
            conn.execute("BEGIN IMMEDIATE")
            try:
                exists = conn.execute("SELECT 1 FROM users WHERE username = ?", (username,)).fetchone()
                if exists is not None:
                    raise ValueError(f"用户名 {username} 已存在")
                group_row = None
                group_id: str | None = None
                is_admin = 1 if args.admin else 0
                if args.group_id:
                    group_row = conn.execute("SELECT id, name FROM groups WHERE id = ?", (args.group_id,)).fetchone()
                    if group_row is None:
                        raise ValueError("指定的群组不存在")
                    group_id = group_row["id"]
                elif args.new_group:
                    group_id = None
                    is_admin = 1
                else:
                    first = conn.execute("SELECT id, name FROM groups ORDER BY created_at ASC, rowid ASC LIMIT 1").fetchone()
                    if first is None:
                        group_id = None  # fresh install: create the default group
                        is_admin = 1
                    else:
                        group_row = first
                        group_id = first["id"]
                created = create_user(
                    conn,
                    username,
                    pw_hash,
                    display_name=display_name,
                    is_admin=is_admin,
                    group_id=group_id,
                    group_name=(args.group_name or DEFAULT_GROUP_NAME),
                    group_avatar=DEFAULT_GROUP_AVATAR,
                )
                conn.execute("COMMIT")
            except BaseException:
                try:
                    conn.execute("ROLLBACK")
                except sqlite3.Error:
                    pass
                raise
        g = conn.execute("SELECT name FROM groups WHERE id = ?", (created["group_id"],)).fetchone()
        role = "管理员" if created["is_admin"] else "成员"
        print(f"已创建{role} {username}（昵称：{created['display_name']}，群组：{g['name'] if g else created['group_id']}）")
        if is_admin and group_id is None:
            print("请登录后在「账本」页创建邀请码，让其他成员凭邀请码注册。")
        return 0
    finally:
        conn.close()


def cmd_reset_password(args: argparse.Namespace) -> int:
    username = args.username.strip()
    password = _resolve_password(args.password, confirm=True)
    pw_hash = hash_password(password)
    init_db()
    conn = get_conn()
    try:
        with write_lock:
            conn.execute("BEGIN IMMEDIATE")
            try:
                row = conn.execute("SELECT id FROM users WHERE username = ?", (username,)).fetchone()
                if row is None:
                    raise ValueError(f"用户 {username} 不存在")
                conn.execute("UPDATE users SET pw_hash = ? WHERE id = ?", (pw_hash, row["id"]))
                conn.execute("DELETE FROM tokens WHERE user_id = ?", (row["id"],))
                conn.execute("COMMIT")
            except BaseException:
                try:
                    conn.execute("ROLLBACK")
                except sqlite3.Error:
                    pass
                raise
        print(f"已重置 {username} 的密码，原有登录会话已全部失效。")
        return 0
    finally:
        conn.close()


def cmd_list_users(_args: argparse.Namespace) -> int:
    init_db()
    conn = get_conn()
    try:
        rows = conn.execute(
            """
            SELECT u.username, u.display_name, u.is_admin, g.name AS group_name, l.name AS ledger_name
            FROM users u
            JOIN groups g ON g.id = u.group_id
            LEFT JOIN ledgers l ON l.owner_id = u.id AND l.deleted = 0
            ORDER BY g.created_at ASC, u.created_at ASC
            """
        ).fetchall()
    finally:
        conn.close()
    if not rows:
        print("还没有任何用户。运行：python -m app.cli create-user <用户名>")
        return 0
    for r in rows:
        role = "管理员" if r["is_admin"] else "成员"
        print(f"{r['username']}\t{r['display_name']}\t{role}\t群组：{r['group_name']}\t账本：{r['ledger_name'] or '-'}")
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="python -m app.cli", description="拾光记账服务端管理工具")
    sub = parser.add_subparsers(dest="command", required=True)

    p_create = sub.add_parser("create-user", help="创建用户（首个用户自动成为管理员）")
    p_create.add_argument("username")
    p_create.add_argument("--password", help="密码（省略则交互输入）")
    p_create.add_argument("--display-name", help="显示昵称")
    p_create.add_argument("--admin", action="store_true", help="设为管理员")
    p_create.add_argument("--new-group", action="store_true", help="创建一个新群组并成为其管理员")
    p_create.add_argument("--group-id", help="加入指定群组")
    p_create.add_argument("--group-name", help="新群组名称（默认：我们的小家）")
    p_create.set_defaults(func=cmd_create_user)

    p_reset = sub.add_parser("reset-password", help="重置密码并注销所有会话")
    p_reset.add_argument("username")
    p_reset.add_argument("--password", help="新密码（省略则交互输入）")
    p_reset.set_defaults(func=cmd_reset_password)

    p_list = sub.add_parser("list-users", help="列出所有用户")
    p_list.set_defaults(func=cmd_list_users)
    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    try:
        return int(args.func(args))
    except ValueError as err:
        print(f"错误：{err}", file=sys.stderr)
        return 1


if __name__ == "__main__":  # pragma: no cover
    reset_init_cache()
    raise SystemExit(main())
