"""Read the local Codex sidebar catalog. Only display metadata leaves the databases."""

import json
import os
import re
import sqlite3
from contextlib import closing
from pathlib import Path

KEYS = (
    "local-projects",
    "project-order",
    "pinned-project-ids",
    "pinned-thread-ids",
    "app-server-pinned-thread-order-v1",
    "thread-project-assignments",
    "app-server-project-id-by-legacy-project-id-by-host",
)

THREAD_ID = re.compile(r"[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}", re.I)


def connect(path):
    return sqlite3.connect(path.as_uri() + "?mode=ro", uri=True, timeout=2)


def preferences(codex):
    try:
        raw = json.loads((codex / ".codex-global-state.json").read_text(encoding="utf-8"))
        settings = {key: raw[key] for key in KEYS if key in raw}
    except (OSError, ValueError):
        settings = {}

    try:
        with closing(connect(codex / ".codex-global-state.sqlite")) as db:
            placeholders = ",".join("?" for _ in KEYS)
            for key, value in db.execute(
                f"SELECT key, value FROM settings WHERE key IN ({placeholders})", KEYS
            ):
                settings[key] = json.loads(value)
    except (sqlite3.Error, ValueError):
        if not settings:
            raise
    return settings


def catalog(codex):
    settings = preferences(codex)
    all_projects = settings.get("local-projects") or {}
    project_order = dict.fromkeys([
        *(settings.get("pinned-project-ids") or []),
        *(settings.get("project-order") or []),
        *all_projects,
    ])
    pinned = settings.get("app-server-pinned-thread-order-v1")
    if pinned is None:
        pinned = settings.get("pinned-thread-ids") or []
    assignments = settings.get("thread-project-assignments") or {}
    project_aliases = {
        new: old
        for mapping in (settings.get("app-server-project-id-by-legacy-project-id-by-host") or {}).values()
        for old, new in mapping.items()
        if new
    }
    projects = {}
    for project_id in project_order:
        data = all_projects.get(project_id)
        if not data or not data.get("name"):
            continue
        roots = [root for root in data.get("rootPaths", []) if Path(root).is_absolute()]
        projects[project_id] = {
            "id": project_id,
            "name": data["name"],
            "roots": roots,
            "folder": next((root for root in roots if Path(root).is_dir()), None),
            "chats": [],
        }

    with closing(connect(codex / "state_5.sqlite")) as db:
        db.row_factory = sqlite3.Row
        rows = db.execute("""
            SELECT id, name, title, cwd, project_id
            FROM threads
            WHERE archived = 0 AND (thread_source IS NULL OR thread_source = 'user')
            ORDER BY COALESCE(recency_at_ms, updated_at_ms, updated_at * 1000) DESC
        """).fetchall()

    pins = {}
    pinned_set = set(pinned)
    for row in rows:
        thread_id = row["id"]
        if not THREAD_ID.fullmatch(thread_id):
            continue
        project_id = (assignments.get(thread_id) or {}).get("projectId")
        if project_id not in projects:
            project_id = project_aliases.get(row["project_id"], row["project_id"])
        project = projects.get(project_id)
        if not project and thread_id not in pinned_set:
            continue
        name = " ".join((row["name"] or row["title"] or "").split())[:150]
        original = Path(row["cwd"]) if row["cwd"] else None
        folder = str(original) if original and original.is_absolute() and original.is_dir() else None
        chat = {
            "id": thread_id,
            "name": name or "Chat Codex",
            "folder": folder or (project["folder"] if project else None),
            "project": project["id"] if project else None,
        }
        if project:
            project["chats"].append(chat)
        if thread_id in pinned_set:
            pins[thread_id] = chat

    return {"pinned": [pins[tid] for tid in dict.fromkeys(pinned) if tid in pins],
            "projects": list(projects.values())}


if __name__ == "__main__":
    codex_home = Path(os.environ.get("CODEX_HOME") or Path.home() / ".codex").expanduser().resolve()
    if not (codex_home / "state_5.sqlite").exists():
        document = {"pinned": [], "projects": []}
    else:
        document = catalog(codex_home)
    print(json.dumps(document, ensure_ascii=False))
