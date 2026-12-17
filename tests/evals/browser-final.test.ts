import assert from "node:assert/strict";
import { test } from "node:test";
import { reliableBrowserFinal } from "../../src/lib/speech-locale";

const english = [
  "Show my tasks",
  "What is overdue",
  "Play a song",
  "Arijit Singh",
  "Find Node.js jobs in Bengaluru",
  "Call at 5 pm",
  "List my goals",
  "Open project 3",
  "Check Redis",
  "Update the second one",
  "Stop",
  "Find roles in Pune",
  "What is due tomorrow",
  "Tell me more about it",
  "Show my reminders",
];
const mixed = [
  "Aaj mere pending tasks kya hain",
  "Second wale ki details batao",
  "Kal ka plan",
  "Mera budget",
  "Gana chalao",
  "Riya ko yaad dilao",
  "12 baje",
  "Project dikhao",
  "आज का काम",
  "कल की मीटिंग",
];
for (const text of english)
  test("final caption · " + text, () => {
    assert.ok(reliableBrowserFinal("en-IN", text, text, 0.9));
    assert.ok(!reliableBrowserFinal("en-IN", text, text + " later", 0.9));
  });
for (const text of mixed)
  test("prefer server · " + text, () =>
    assert.ok(!reliableBrowserFinal("hinglish", text, text, 0.95)),
  );
for (const [text, score] of [
  ["", 1],
  ["  ", 1],
  ["noise", 0.2],
  ["Delete task 2", undefined],
  ["Send it", 0.77],
] as const)
  test("reject · " + JSON.stringify(text), () =>
    assert.ok(!reliableBrowserFinal("en-IN", text, text, score)),
  );
