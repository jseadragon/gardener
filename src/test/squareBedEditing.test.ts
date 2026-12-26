import { beforeEach, describe, expect, it } from "vitest";
import { bedToDraft } from "@/components/planner/PlannerDialogs";
import { saveBedDraft } from "@/components/planner/bedDraftActions";
import { plantsOnRows } from "@/lib/plantCounts";
import { bedObjectId, centreOf, siteCtx } from "@/lib/site";
import { useStore } from "@/store";
import type { SiteBedObject } from "@/types/site";

beforeEach(() => useStore.setState({ gardens: [], activeGardenId: null, gridCellSizeCm: 30 }));

function seededBed() {
  const store = useStore.getState();
  const gid = store.addGarden("Garden");
  const bid = store.addBed(gid, { name: "Bed", width: 4, height: 4, x: 0, y: 0, environmentType: "outdoor_bed", layout: "squares", cellSizeCm: 30 })!;
  const garden = () => useStore.getState().gardens.find((g) => g.id === gid)!;
  const bed = () => garden().beds.find((b) => b.id === bid)!;
  for (let x = 0; x < 3; x++) store.setCell(gid, bid, { cellX: x, cellY: 0, plantId: "carrot" });
  return { store, gid, bid, garden, bed };
}

describe("Editing a square bed", () => {
  it("edits a fractional planting total, then changes one square without reinterpreting the rest", () => {
    const { store, gid, bid, bed } = seededBed();
    const [planting] = bed().plantings;
    store.setSquarePlantCount(gid, bid, planting.id, "0-0", 10, "planting");
    expect(bed().plantings[0].count).toEqual({ plants: 10, cells: 3, plantId: "carrot" });

    store.setSquarePlantCount(gid, bid, planting.id, "0-0", 8, "square");
    const [split, kept] = bed().plantings;
    expect(split).toMatchObject({ cells: ["0-0"], count: { plants: 8, cells: 1, plantId: "carrot" } });
    expect(kept).toMatchObject({ id: planting.id, cells: ["1-0", "2-0"], count: { plants: 10, cells: 3, plantId: "carrot" } });
    expect(plantsOnRows(bed(), undefined, 30)).toBe(15);
    expect(bed().cells.map((c) => c.plantingId)).toEqual([split.id, kept.id, kept.id]);
  });

  it("moves the map placement to an empty replacement and restores it on undo", () => {
    const { store, gid, bid, garden, bed } = seededBed();
    store.initSite(gid);
    store.placeBed(gid, bid, [100, 150]);
    store.updateSiteObject(gid, bedObjectId(bid), { rotationDeg: 90 });
    const old = garden().site!.objects.find((o) => o.id === bedObjectId(bid)) as SiteBedObject;
    const origin = centreOf(old, siteCtx(garden(), 30));
    const oldPlantings = bed().plantings;
    const draft = { ...bedToDraft(bed(), 30), name: "New grid", widthM: 1.6, cellSizeCm: 40 };

    const result = saveBedDraft(gid, bid, draft, { replace: true, movePlacement: true });
    if (result?.kind !== "replacement") throw new Error("Expected a replacement bed");
    expect(result.moved).toBe(true);
    expect(bed().plantings).toBe(oldPlantings);
    expect(garden().beds.find((b) => b.id === result.id)).toMatchObject({ width: 4, height: 3, plantings: [], cellSizeCm: 40 });
    const [replacement] = garden().site!.objects;
    expect(replacement).toMatchObject({ bedId: result.id, rotationDeg: old.rotationDeg, z: old.z });
    expect(centreOf(replacement, siteCtx(garden(), 30))).toEqual(origin);
    expect(garden().site!.removed).toHaveProperty(old.id);

    expect(result.undo()).toBe(true);
    expect(garden().beds.map((b) => b.id)).toEqual([bid]);
    expect(garden().site!.objects).toEqual([expect.objectContaining({ id: old.id, x: old.x, y: old.y, rotationDeg: old.rotationDeg })]);
  });
});
