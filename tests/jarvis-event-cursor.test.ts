import assert from "node:assert/strict";
import { test } from "node:test";
import { JarvisEventCursor } from "../src/hooks/jarvis-event-cursor";

test("out-of-order frames leave the reconnect cursor behind the first gap", () => {
  const cursor = new JarvisEventCursor();
  assert.equal(cursor.receive(1), true);
  assert.equal(cursor.receive(4), true);
  assert.equal(cursor.receive(4), false);
  assert.equal(cursor.afterSequence, 1);
  assert.equal(cursor.hasGap, true);
  assert.equal(cursor.receive(2), true);
  assert.equal(cursor.receive(3), true);
  assert.equal(cursor.afterSequence, 4);
  assert.equal(cursor.hasGap, false);
  assert.equal(cursor.receive(2), false);
});
