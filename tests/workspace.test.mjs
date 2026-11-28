import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import vm from "node:vm";

const sidebar = new URL("../mods/workspace-sidebar/main.js", import.meta.url);
const metrics = resolve("mods/workspace-sidebar/session_metrics.py");
const id = "12345678-1234-1234-1234-123456789abc";

test("the active list identifies the working Claude pane and independent Codex children", () => {
  const c = { key: "codex", name: "Codex", agent: true };
  const a = { key: "claude", name: "Claude Code", agent: true };
  const space = { id: "repo", name: "Repo", folder: "/repo", active: true, tabs: [
    { id: "tab", index: 1, name: "Nuovo progetto", named: true, active: true, status: "working" },
  ] };
  const agents = [
    { address: "t1", tab: "tab", pane: "p1", focused: true, status: "idle", program: c },
    { address: "t2", tab: "tab", pane: "p2", focused: false, status: "working", program: a },
  ];
  const terms = [
    { address: "t1", state: "live", program: c, status: "idle" },
    { address: "t2", state: "live", program: a, status: "working" },
    { address: "t3", parent: "t2", name: "Test indipendente", state: "live", status: "working", program: c },
    { address: "t4", parent: "t2", name: "Finito", state: "finished", status: "done", program: c },
  ];
  const actions = [];
  const storage = new Map();
  const context = vm.createContext({
    View: class {}, InputState: { new: () => ({ on() {} }) },
    localStorage: { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value) },
    checking: () => true, props: () => ({}), shared: () => "omarchy-workspace",
    spaces: () => [space], agents: () => agents, terminals: () => terms,
    panes: () => agents.map(a => ({ tab: a.tab, terminal: a.address })),
    focused: () => ({ terminal: "t1" }),
    run: (command, args) => actions.push([command, args.terminal]),
  });
  const source = readFileSync(sidebar, "utf8").replace(/^import\s+[^;]+;\s*/gm, "")
    .replace("export default class", "globalThis.Sidebar = class");
  vm.runInContext(source, context);
  const view = new context.Sidebar();
  view.init();
  const model = view.model();
  assert.equal(model.all.find(row => row.terminal === "t1").status, "idle");
  assert.equal(model.all.find(row => row.terminal === "t2").status, "working");
  const child = model.all.find(row => row.terminal === "t3");
  assert.equal(child.status, "working");
  assert.equal(child.space.id, "repo");
  assert.equal(model.all.find(row => row.terminal === "t4"), undefined);
  view.open(child);
  assert.deepEqual(actions, [["terminal.peek", "t3"]]);
});

test("Codex counters read the last complete model context event", () => {
  const tmp = mkdtempSync(join(tmpdir(), "omarchy-codex-test-"));
  try {
    const log = join(tmp, "rollout.jsonl");
    const data = {
      type: "event_msg", payload: {
        type: "token_count",
        info: { total_token_usage: { total_tokens: 1800 }, last_token_usage: { total_tokens: 250 }, model_context_window: 1000 },
        rate_limits: { primary: { used_percent: 10, resets_at: 2000000000 } },
      },
    };
    writeFileSync(log, JSON.stringify(data) + '\n{"incomplete":');
    const result = spawnSync("python3", ["-I", "-c",
      "import json,runpy,sys; from pathlib import Path; m=runpy.run_path(sys.argv[1]); print(json.dumps(m['codex_usage'](Path(sys.argv[2]))))",
      metrics, log], { encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), {
      provider: "codex", used: 1800, left: 750, short: [90, 2000000000], long: null,
    });
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("Claude Code reports scoped data and an estimated context amount", () => {
  const tmp = mkdtempSync(join(tmpdir(), "omarchy-claude-test-"));
  try {
    const payload = {
      session_id: id,
      context_window: { context_window_size: 200000, remaining_percentage: 60, total_input_tokens: 1200, total_output_tokens: 100 },
    };
    const result = spawnSync("python3", ["-I", metrics, "capture-claude"], {
      input: JSON.stringify(payload),
      env: { ...process.env, XDG_STATE_HOME: tmp, HC_TERMINAL_ID: "t1" },
      encoding: "utf8",
    });
    assert.equal(result.status, 0, result.stderr);
    const actual = JSON.parse(readFileSync(join(tmp, "herdr-workspace", "claude-t1.json"), "utf8"));
    assert.equal(actual.session, id);
    assert.equal(actual.left, 120000);
    assert.equal(actual.used, 1300);
    assert.equal(actual.estimated, true);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
