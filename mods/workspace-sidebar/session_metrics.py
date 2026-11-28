"""Read session counters and publish Claude Code statusline telemetry for Herdr."""

import json
import math
import os
import re
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import time
from collections import deque
from contextlib import closing
from pathlib import Path

HOME = Path.home()
STATE = Path(os.environ.get("XDG_STATE_HOME") or HOME / ".local/state") / "herdr-workspace"
UUID = r"[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}"
SESSION_ID = re.compile(UUID, re.I)
ADDRESS = re.compile(r"t[a-z0-9]+")
ROLLOUT = re.compile(rf"^rollout-.*({UUID})\.(?:jsonl|jsonl\.zst)$", re.I)
CLAUDE = re.compile(rf"^({UUID})\.jsonl$", re.I)
TAIL = 768 * 1024


def number(value):
    if type(value) in (int, float) and math.isfinite(value) and value >= 0:
        return value
    return None


def limit(window, pct_key, reset_key):
    if not isinstance(window, dict):
        return None
    used = number(window.get(pct_key))
    reset = number(window.get(reset_key))
    if used is None or not reset:
        return None
    return [round(max(0, 100 - used)), int(reset)]


def capture_claude():
    address = os.environ.get("HC_TERMINAL_ID", "")
    if not ADDRESS.fullmatch(address):
        return
    payload = json.load(sys.stdin)
    if not SESSION_ID.fullmatch(str(payload.get("session_id", ""))):
        return
    context = payload.get("context_window") or {}
    limits = payload.get("rate_limits") or {}
    cap = number(context.get("context_window_size"))
    remaining = number(context.get("remaining_percentage"))
    total_in = number(context.get("total_input_tokens"))
    total_out = number(context.get("total_output_tokens"))
    item = {
        "session": payload["session_id"].lower(),
        "provider": "claude",
        "at": int(time.time() * 1000),
        "used": int(total_in + total_out) if total_in is not None and total_out is not None else None,
        "left": int(cap * min(100, remaining) / 100) if cap and remaining is not None else None,
        "estimated": True,
        "short": limit(limits.get("five_hour"), "used_percentage", "resets_at"),
        "long": limit(limits.get("seven_day"), "used_percentage", "resets_at"),
    }
    STATE.mkdir(mode=0o700, parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=STATE, prefix="claude-", delete=False) as f:
        f.write(json.dumps(item).encode())
    os.replace(f.name, STATE / f"claude-{address}.json")
    if remaining is not None:
        print(f"Contesto {round(remaining)}% libero")


def read_json(path, default):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return default


def local_sessions(terminals):
    sessions = {}
    expected = {}
    for term in terminals:
        pid = term.get("pid")
        if type(pid) is int and pid > 1:
            expected.setdefault(pid, set()).add(term["provider"])
    executable = shutil.which("lsof")
    if not expected or not executable:
        return sessions
    try:
        result = subprocess.run(
            [executable, "-nP", "-a", "-p", ",".join(map(str, expected)), "-Fpn"],
            capture_output=True, text=True, timeout=4, check=False,
        )
    except (OSError, subprocess.TimeoutExpired):
        return sessions
    pid = None
    for line in result.stdout.splitlines():
        if re.fullmatch(r"p[0-9]+", line):
            pid = int(line[1:])
        elif line.startswith("n/") and pid in expected:
            path = Path(line[1:])
            match = None
            provider = None
            if "codex" in expected[pid]:
                match = ROLLOUT.fullmatch(path.name)
                if not match and path.parent.name == "thread-writer-locks":
                    match = SESSION_ID.fullmatch(path.stem)
                provider = "codex"
            if not match and "claude" in expected[pid] and path.parent.parent.name == "projects":
                match = CLAUDE.fullmatch(path.name)
                provider = "claude"
            if match:
                session = match.group(1) if match.lastindex else match.group(0)
                sessions.setdefault(pid, []).append((provider, session.lower(), path))
    return sessions


def tail_objects(path, cap):
    if path.suffix == ".zst":
        executable = shutil.which("zstd")
        if not executable:
            return
        with subprocess.Popen([executable, "-dc", "--", str(path)], stdout=subprocess.PIPE,
                              stderr=subprocess.DEVNULL) as process:
            chunk_size = 256 * 1024
            chunks = deque(maxlen=cap // chunk_size + 1)
            end = 0
            for chunk in iter(lambda: process.stdout.read(chunk_size), b""):
                chunks.append(chunk)
                end += len(chunk)
            if process.wait() != 0:
                return
        start = max(0, end - cap)
        lines = b"".join(chunks)[-cap:].splitlines()
    else:
        with path.open("rb") as f:
            end = f.seek(0, 2)
            start = max(0, end - cap)
            f.seek(start)
            lines = f.read().splitlines()
    if start and lines:
        lines.pop(0)
    for line in reversed(lines):
        try:
            yield json.loads(line)
        except (ValueError, UnicodeError):
            continue


def codex_usage(path):
    quota = {}
    capacities = (TAIL * 4,) if path.suffix == ".zst" else (TAIL, TAIL * 4)
    for cap in capacities:
        for record in tail_objects(path, cap):
            if record.get("type") != "event_msg":
                continue
            payload = record.get("payload") or {}
            if payload.get("type") != "token_count":
                continue
            limits = payload.get("rate_limits") or {}
            if not quota and limits.get("limit_id", "codex") in ("codex", None):
                quota = {
                    "short": limit(limits.get("primary"), "used_percent", "resets_at"),
                    "long": limit(limits.get("secondary"), "used_percent", "resets_at"),
                }
            info = payload.get("info")
            if not info:
                continue
            total = number((info.get("total_token_usage") or {}).get("total_tokens"))
            last = number((info.get("last_token_usage") or {}).get("total_tokens"))
            capacity = number(info.get("model_context_window"))
            return {
                "provider": "codex",
                "used": int(total) if total is not None else None,
                "left": max(0, int(capacity - last)) if capacity and last is not None else None,
                **quota,
            }
        if path.stat().st_size <= cap:
            break
    return {"provider": "codex", **quota}


def claude_usage(path):
    for record in tail_objects(path, TAIL):
        if record.get("type") != "assistant":
            continue
        usage = (record.get("message") or {}).get("usage") or {}
        reported = [number(usage.get(key)) for key in
                    ("input_tokens", "cache_read_input_tokens", "cache_creation_input_tokens", "output_tokens")]
        if any(value is not None for value in reported):
            return {"provider": "claude", "last": int(sum(value or 0 for value in reported))}
    return {"provider": "claude"}


def codex_rollouts(codex, ids):
    if not ids:
        return {}
    try:
        url = (codex / "state_5.sqlite").as_uri() + "?mode=ro"
        with closing(sqlite3.connect(url, uri=True, timeout=2)) as db:
            params = ",".join("?" for _ in ids)
            rows = db.execute(f"SELECT id, rollout_path FROM threads WHERE id IN ({params})", list(ids))
            return {key: Path(value) for key, value in rows if value}
    except (OSError, sqlite3.Error):
        return {}


def report(request):
    terms = [term for term in request.get("terminals", [])
             if ADDRESS.fullmatch(term.get("address", "")) and term.get("provider") in ("codex", "claude")]
    discovered = local_sessions(terms)
    codex_home = Path(os.environ.get("CODEX_HOME") or HOME / ".codex").expanduser().resolve()
    ids = {key.lower() for key in request.get("codex", []) if SESSION_ID.fullmatch(key)}
    bindings = {}
    claude = {}
    for term in terms:
        address, provider = term["address"], term["provider"]
        candidates = [(key, path) for owner, key, path in discovered.get(term.get("pid"), []) if owner == provider]
        if provider == "claude":
            telemetry = read_json(STATE / f"claude-{address}.json", {})
            if telemetry.get("at", 0) >= (term.get("created") or 1) and telemetry.get("session"):
                key = telemetry["session"]
                claude[address] = telemetry
                bindings[address] = key
                continue
            unique = {key: path for key, path in candidates if path.suffix == ".jsonl"}
            if len(unique) == 1:
                key, path = next(iter(unique.items()))
                try:
                    claude[address] = claude_usage(path)
                    bindings[address] = key
                except OSError:
                    pass
            continue
        keys = {key for key, _ in candidates}
        explicit = term.get("session") or ""
        if len(keys) == 1:
            key = next(iter(keys))
        elif SESSION_ID.fullmatch(explicit):
            key = explicit.lower()
        else:
            continue
        bindings[address] = key
        ids.add(key)

    results = {}
    old = read_json(STATE / "codex-metrics.json", {})
    cache = {}
    for key, path in codex_rollouts(codex_home, ids).items():
        if path.suffix != ".jsonl" and not path.name.endswith(".jsonl.zst"):
            continue
        try:
            change = path.stat().st_mtime_ns
            previous = old.get(key)
            if previous and previous.get("mtime") == change and previous.get("path") == str(path):
                entry = previous
            else:
                entry = {"mtime": change, "path": str(path), "metrics": codex_usage(path)}
            cache[key] = entry
            results[key] = entry["metrics"]
        except OSError:
            continue
    if cache != old:
        STATE.mkdir(mode=0o700, parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(dir=STATE, prefix="codex-", delete=False) as f:
            f.write(json.dumps(cache).encode())
        os.replace(f.name, STATE / "codex-metrics.json")
    active = {}
    for term in terms:
        address = term["address"]
        session = bindings.get(address)
        if session:
            metrics = claude.get(address, {}) if term["provider"] == "claude" else results.get(session, {})
            active[address] = {**metrics, "session": session, "provider": term["provider"],
                               "created": term.get("created"), "pid": term.get("pid")}
    return {"codex": results, "active": active}


if __name__ == "__main__":
    if sys.argv[1:] == ["capture-claude"]:
        try:
            capture_claude()
        except (OSError, ValueError, TypeError):
            pass
    else:
        print(json.dumps(report(json.loads(sys.argv[1]))))
