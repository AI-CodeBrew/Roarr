import { test } from "node:test";
import assert from "node:assert/strict";
import { awaitPublishHandoff } from "../app/lib/publishHandoff.js";

const start = () => Response.json({ success: true, started: true, publish_started_at: 20 }, { status: 202 });
const options = { delay: async () => {}, now: () => 0 };
test("never treats legacy publication or an older editor link as this run's result", async () => {
  const rows = [
    { published: true, publish_started_at: 20, publish_status: "completed" },
    { publish_started_at: 19, publish_status: "editor_required", preview_link: "old" },
    { publish_started_at: 20, publish_status: "editor_required", preview_link: "editor" },
  ];
  assert.equal((await awaitPublishHandoff(start(), async () => Response.json(rows.shift()), options)).preview_link, "editor");
  assert.equal(rows.length, 0);
});
test("surfaces worker errors even for previously published records", async () => {
  await assert.rejects(awaitPublishHandoff(start(), async () => Response.json({
    published: true, publish_started_at: 20, publish_status: "failed", publish_error: "Image import failed",
  }), options), /Image import failed/);
});
test("does not poll after an unconfirmed start", async () => {
  await assert.rejects(awaitPublishHandoff(Response.json({ success: true }), () => {
    assert.fail("unexpected status poll");
  }), /Missing preparation job ID/);
});
