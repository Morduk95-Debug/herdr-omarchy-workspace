"""Install the local Omarchy Workspace variant using an existing Herdr installation."""

import json
import os
import shlex
import shutil
import subprocess
import tempfile
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
HOME = Path.home()
HERDR = Path(os.environ.get("HERDR_APP_HOME") or HOME / ".config/herdr-app")
CLAUDE = Path(os.environ.get("CLAUDE_CONFIG_DIR") or HOME / ".claude")
BACKUP = HERDR / "backups" / f"omarchy-workspace-{datetime.now():%Y%m%d-%H%M%S-%f}"

MODS = ("workspace-sidebar", "workspace-bar", "btop", "agent-questions")
FILES = (
    "layouts/omarchy-workspace.json",
    "themes/workspace-tokyo-night.json",
    "themes/catppuccin-latte.json",
    "backgrounds/omarchy/tokyo-night/1-winding-road.webp",
)
REQUIRED = ("token-usage", "lazygit", "lazygit-bar")


def read(path):
    return json.loads(path.read_text()) if path.exists() else {}


def config_bytes(data):
    return (json.dumps(data, indent=2, ensure_ascii=False) + "\n").encode()


def publish(target, content, backup_name):
    if target.exists() and target.read_bytes() == content:
        return
    if target.exists():
        backup = BACKUP / backup_name
        backup.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(target, backup)
    target.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=target.parent, prefix=".workspace-", delete=False) as f:
        f.write(content)
    if target.exists():
        shutil.copymode(target, f.name)
    os.replace(f.name, target)


def main():
    for name in REQUIRED:
        if not (HERDR / "mods" / name / "mod.json").is_file():
            raise SystemExit(f"Installa prima il mod richiesto: {name}")
    if not (HERDR / "AGENTS.md").is_file():
        raise SystemExit(f"Herdr home non trovata: {HERDR}")

    defaults = json.loads(subprocess.check_output(
        ["node", "--input-type=module", "-e",
         "import {codexArgv, claudeArgv} from './mods/workspace-sidebar/agent_defaults.js'; "
         "console.log(JSON.stringify({codex: codexArgv, claude: claudeArgv}));"],
        cwd=ROOT, text=True,
    ))
    programs_file = HERDR / "programs.json"
    programs = read(programs_file)
    entries = programs.setdefault("programs", {})
    for provider, argv in defaults.items():
        entry = entries.setdefault(provider, {})
        if entry.get("run") not in (None, argv):
            raise SystemExit(f"Esiste già un comando personalizzato per {provider} in {programs_file}")
        entry["run"] = argv

    settings_file = CLAUDE / "settings.json"
    claude = read(settings_file)
    statusline = {
        "type": "command",
        "command": "python3 -I " + shlex.quote(str(HERDR / "mods/workspace-sidebar/session_metrics.py"))
        + " capture-claude",
    }
    has_other_statusline = claude.get("statusLine") not in (None, statusline)
    if not has_other_statusline:
        claude["statusLine"] = statusline

    for name in MODS:
        for source in sorted((ROOT / "mods" / name).iterdir(),
                             key=lambda p: (p.name == "main.js", p.name)):
            if source.is_file():
                path = source.relative_to(ROOT)
                publish(HERDR / path, source.read_bytes(), path)
    for relative in FILES:
        publish(HERDR / relative, (ROOT / relative).read_bytes(), relative)
    publish(programs_file, config_bytes(programs), "programs.json")
    if not has_other_statusline:
        publish(settings_file, config_bytes(claude), "claude-settings.json")
    else:
        print("Claude Code ha già una status line personale. I contatori di sessione restano parziali.")
    if BACKUP.exists():
        print(f"Backup: {BACKUP}")
    print("Layout disponibile: omarchy-workspace")


if __name__ == "__main__":
    main()
