import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { startServer, type TestServer } from "./server.js";

/**
 * The snapshot keeps fields the backend does not describe verbatim (SyncPayloadSchema
 * is loose): the app's `caps` marker and `Bed.intercrops` must come back exactly as
 * sent, or a device would take a newer writer's snapshot for an older one's
 * (docs/design/intercropping.md §5.2).
 */

let server: TestServer | null = null;
afterEach(async () => {
  await server?.close();
  server = null;
});

test("POST /api/sync stores caps and bed intercrops verbatim; GET returns them", async () => {
  server = await startServer();
  const intercrops = [{ id: "bean", plantId: "bean", cells: ["0-0", "1-1"], status: "growing", updatedAt: "2026-05-01T10:00:00.000Z" }];
  const body = {
    caps: ["intercrops"],
    gardens: [{ id: "g1", name: "G", beds: [{ id: "b1", name: "B", cells: [], plantings: [], intercrops }] }],
    tasks: [],
  };
  const post = await fetch(`${server.url}/api/sync`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  assert.equal(post.status, 200);
  const got = (await (await fetch(`${server.url}/api/sync`)).json()) as typeof body & { savedAt: string };
  assert.deepEqual(got.caps, ["intercrops"]);
  assert.deepEqual(got.gardens[0].beds[0].intercrops, intercrops);

  // An older client's snapshot carries no caps: none come back.
  const older = { gardens: [{ id: "g1", name: "G", beds: [{ id: "b1", name: "B", cells: [], plantings: [] }] }], tasks: [] };
  await fetch(`${server.url}/api/sync`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(older) });
  const again = (await (await fetch(`${server.url}/api/sync`)).json()) as Record<string, unknown>;
  assert.equal("caps" in again, false);
});
