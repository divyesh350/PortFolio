import assert from "node:assert/strict";
import test from "node:test";
import { createFrameStore } from "../src/components/jarvis/browser/frame-store";
import {
  readRecords,
  writeRecord,
} from "../src/components/jarvis/life-os/records";

test("frames are ephemeral, isolated and skip duplicate notifications", () => {
  const a = createFrameStore(),
    b = createFrameStore();
  let renders = 0;
  const off = a.subscribe(() => renders++);
  a.getState().setImage("fixture");
  a.getState().setImage("fixture");
  assert.equal(renders, 1);
  assert.equal(b.getState().image, null);
  a.getState().setImage(null);
  assert.equal(renders, 2);
  off();
});
test("goals use the tree first and fetch a flat list only on fallback", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () =>
    Response.json({ flatGoals: [] }),
  );
  const signal = new AbortController().signal;
  assert.deepEqual(await readRecords("goals", signal), []);
  assert.equal(fetch.mock.callCount(), 1);
  fetch.mock.mockImplementationOnce(
    async () => new Response(null, { status: 503 }),
  );
  fetch.mock.mockImplementation(async () => Response.json([{ id: "1" }]));
  assert.deepEqual(await readRecords("goals", signal), [{ id: "1" }]);
  assert.equal(fetch.mock.calls.at(-1)?.arguments[0], "/api/life-os/goals");
});
test("cancelling a goals request never starts a second request", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () => {
    throw Error("cancelled");
  });
  await assert.rejects(readRecords("goals", AbortSignal.abort()));
  assert.equal(fetch.mock.callCount(), 1);
});
test("failed mutations show an error without reporting success", async (t) => {
  t.mock.method(globalThis, "fetch", async () => {
    throw Error("offline");
  });
  let tone = "";
  const result = await writeRecord(
    (n) => {
      tone = n.tone;
    },
    "/api/life-os/tasks",
    { method: "PATCH" },
  );
  assert.equal(tone, "bad");
  assert.equal(result.ok, false);
});

import {
  blobToBase64,
  decodeBase64Bytes,
  stripMarkdownForSpeech,
} from "../src/lib/voice-codec";

test("voice transports share lossless encoding across chunk boundaries", async () => {
  const bytes = Uint8Array.from({ length: 70000 }, (_, i) => i % 256);
  assert.deepEqual(
    decodeBase64Bytes(await blobToBase64(new Blob([bytes]))),
    bytes,
  );
  assert.equal(
    stripMarkdownForSpeech("**Open** [jobs](https://example.org)"),
    "Open jobs",
  );
});
