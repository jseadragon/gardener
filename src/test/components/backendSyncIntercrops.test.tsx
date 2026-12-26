import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { useStore } from "@/store";
import { useBackendSync } from "@/hooks/useBackendSync";
import { clearSyncToken } from "@/lib/syncToken";
import { normalizeGardens, withPlantings } from "@/lib/plantings";
import { withIntercrops } from "@/lib/layers";
import type { Bed, Garden, Planting } from "@/types/garden";

/**
 * The adopt union is pushed back (docs/design/intercropping.md §5.2, §13): a
 * snapshot from an older writer (no caps) dropped this device's intercrops; the
 * adopt restores them and the next push sends them with caps. An adopt that
 * restores nothing stays unpushed, as before.
 */

vi.mock("@/lib/mediaSync", () => ({
  scheduleMediaAfterPull: vi.fn(() => Promise.resolve(undefined)),
  scheduleMediaAfterPush: vi.fn(() => Promise.resolve(undefined)),
}));

const URL_A = "http://backend-a";
const T = "2026-05-01T10:00:00.000Z";
const all9 = ["0-0", "1-0", "2-0", "0-1", "1-1", "2-1", "0-2", "1-2", "2-2"];
const growing = (id: string, plantId: string): Planting => ({ id, plantId, cells: all9, status: "growing", plantedDate: "2026-05-01", plannedDate: "2026-05-01", updatedAt: T });

function gardens(withBeans: boolean): Garden[] {
  let bed: Bed = withPlantings({ id: "b1", name: "B", x: 0, y: 0, width: 3, height: 3, environmentType: "outdoor_bed", cells: [], plantings: [] }, [growing("corn", "corn")]);
  if (withBeans) bed = withIntercrops(bed, [growing("bean", "bean")]);
  return normalizeGardens([{ id: "g1", name: "G", season: "2026", beds: [bed], createdAt: T, updatedAt: T }], []).gardens;
}

/** A backend whose snapshot comes from an older build: no caps, no intercrops. */
function stubBackend(snapshot: Record<string, unknown>) {
  const posts: Array<Record<string, unknown>> = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input);
    if (url.endsWith("/api/health")) return new Response('{"status":"ok"}', { status: 200 });
    if (url.endsWith("/api/sync") && (init.method ?? "GET") === "GET") return new Response(JSON.stringify(snapshot), { status: 200 });
    if (url.endsWith("/api/sync") && init.method === "POST") {
      posts.push(JSON.parse(String(init.body)) as Record<string, unknown>);
      return new Response(JSON.stringify({ synced: true, savedAt: "2026-05-03T00:00:00.000Z" }), { status: 200 });
    }
    return new Response("{}", { status: 404 });
  }));
  return posts;
}

/**
 * Lets the hook connect, pull and adopt, then waits past the 2 s push debounce
 * (in real time: the adopt itself arms the push timer).
 */
async function connectAndSettle() {
  const { result } = renderHook(() => useBackendSync());
  await waitFor(() => expect(result.current.outcome).toEqual({ kind: "adopted" }));
  await act(async () => { await new Promise((r) => setTimeout(r, 2300)); });
  return result;
}

beforeEach(() => {
  clearSyncToken();
  useStore.setState({ gardens: [], seasonArchives: [], lastSyncedAt: null, backendUrl: URL_A } as never);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  useStore.setState({ backendUrl: null } as never);
});

describe("useBackendSync: the adopt union of intercrops", () => {
  it("restores intercrops an older writer dropped and pushes them back with caps", async () => {
    useStore.setState({ gardens: gardens(true) });
    const posts = stubBackend({ gardens: gardens(false), tasks: [], savedAt: "2026-05-02T00:00:00.000Z" });
    await connectAndSettle();
    expect(useStore.getState().gardens[0].beds[0].intercrops?.map((p) => p.id)).toEqual(["bean"]);
    await waitFor(() => expect(posts).toHaveLength(1));
    const pushed = posts[0] as { caps?: unknown; gardens: Garden[] };
    expect(pushed.caps).toEqual(["intercrops"]);
    expect(pushed.gardens[0].beds[0].intercrops?.map((p) => p.id)).toEqual(["bean"]);
  });

  it("an adopt that restores nothing is not pushed, as before", async () => {
    useStore.setState({ gardens: gardens(false) });
    const posts = stubBackend({ gardens: gardens(false), tasks: [], savedAt: "2026-05-02T00:00:00.000Z" });
    await connectAndSettle();
    expect(posts).toHaveLength(0);
  });
});
