import { test } from "node:test";
import assert from "node:assert/strict";
import { parseStatusQuestion, statusQuestions } from "../mods/agent-questions/statusQuestions.js";

test("parses the question and its options from Herdr's status message", () => {
  assert.deepEqual(parseStatusQuestion("answer: Procedo? (Sì, autorizzo tutto · Solo cliente · No)"), {
    title: "Procedo?",
    options: ["Sì, autorizzo tutto", "Solo cliente", "No"],
  });
  assert.deepEqual(parseStatusQuestion("answer: Testo (con parentesi) senza opzioni"), {
    title: "Testo (con parentesi) senza opzioni",
    options: [],
  });
});

test("lists blocked Claude questions from the report, skipping ones already found", () => {
  const terminals = [
    { address: "t1", status: "blocked", status_ms: 2000, report: { app: "claude-code", kind: "question", state: "blocked", msg: "answer: A? (Sì · No)" } },
    { address: "t2", status: "blocked", report: { app: "claude-code", kind: "question", state: "blocked", msg: "answer: B?" } },
    { address: "t3", status: "working", report: { app: "claude-code", state: "working", msg: "Running" } },
    { address: "t4", status: "blocked", report: { app: "codex", kind: "question", state: "blocked", msg: "answer: C?" } },
  ];
  const out = statusQuestions(terminals, ["t2"]);
  assert.equal(out.length, 1);
  assert.equal(out[0].terminal, "t1");
  assert.equal(out[0].agent, "claude");
  assert.equal(out[0].answerable, false);
  assert.equal(out[0].asked, 2);
  assert.deepEqual(out[0].questions, [{ index: 0, title: "A?", options: ["Sì", "No"] }]);
});

test("also reads the hc get shape, where status is the object", () => {
  const out = statusQuestions([{ address: "t9", status: { app: "claude-code", kind: "question", state: "blocked", msg: "answer: D?" } }], []);
  assert.equal(out.length, 1);
});
