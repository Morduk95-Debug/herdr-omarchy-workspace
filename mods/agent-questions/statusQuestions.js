// Claude Code writes an AskUserQuestion to its transcript only once it is answered, so
// questions.py cannot see a question that is still waiting. Herdr's agent status can: the
// terminal reports `{kind: "question", state: "blocked", msg: "answer: <text> (A · B · C)"}`.
// This turns those statuses into question entries for terminals the scan did not cover.

const PREFIX = /^answer:\s*/i;

/** "answer: Text? (Yes · No)" -> { title: "Text?", options: ["Yes", "No"] } */
export function parseStatusQuestion(msg) {
  let text = String(msg ?? "").replace(PREFIX, "").trim();
  let options = [];
  const m = text.match(/\(([^()]*·[^()]*)\)\s*$/);
  if (m) {
    options = m[1].split("·").map((o) => o.trim()).filter(Boolean);
    text = text.slice(0, m.index).trim();
  }
  return { title: text, options };
}

/** Question entries for Claude terminals that Herdr reports as waiting on a question. */
export function statusQuestions(terminals, foundTerminals) {
  const found = new Set(foundTerminals);
  const out = [];
  for (const t of terminals ?? []) {
    // `hc get` calls it `status`; the app's terminals() may expose it as `report`.
    const s = [t?.status, t?.report].find((x) => x && typeof x === "object" && x.kind === "question");
    if (!s || s.state !== "blocked") continue;
    const app = String(s.app ?? t.report?.app ?? t.status?.app ?? "").toLowerCase();
    if (!app.includes("claude")) continue;
    const address = String(t.address ?? "");
    if (!address || found.has(address)) continue;
    const { title, options } = parseStatusQuestion(s.msg);
    if (!title) continue;
    out.push({
      key: `status:${address}:${t.status_ms ?? ""}`,
      agent: "claude",
      terminal: address,
      asked: (Number(t.status_ms) || Date.now()) / 1000,
      turn: "open",
      questions: [{ index: 0, title, options }],
      answerable: false,
    });
  }
  return out;
}
