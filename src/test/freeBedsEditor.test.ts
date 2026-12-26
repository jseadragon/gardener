import { describe, it, expect, beforeEach, afterEach } from "vitest";
import plantsData from "@/data/plants.json";
import type { Bed, Garden, Planting } from "@/types/garden";
import type { Plant } from "@/types/plant";
import { useStore } from "@/store";
import { withPlantings } from "@/lib/plantings";
import { freeProjectionBytes, GRID_LIMITS, plantsInPlanting } from "@/lib/plantCounts";
import {
  boundingRect, FREE_PLANTING_KEYS, freeConflictPartners, freeNeighbours, isRectangle, moveReach, plantingGapCm, rectKeys, rectRefusal,
  resizeReach, rotateRect, shiftKeys, splitIntoRects, takenKeys, type Rect,
} from "@/lib/freeBeds";
import { decodeGardenFromUrl, encodeGardenToUrl, importTemplateToStore, plantingsFromRects } from "@/lib/sharing";
import { onFreeBedNotice, type FreeBedNotice } from "@/store/freeBedNotices";
import { restoreLayer } from "@/hooks/usePlantingLifecycle";

/**
 * The free-bed editor, stage 3b (docs/design/plant-counts-and-free-beds.md
 * §7.3, §7.4, §6.4, §5): move, resize and rotate geometry with collisions,
 * edges and the planting cap; "Split into rectangles"; the store actions with
 * the byte budget; the per-planting neighbour analysis by cm; sharing links
 * with rectangles.
 */

const plantMap = new Map((plantsData as Plant[]).map((p) => [p.id, p]));
const T = "2026-04-01T10:00:00.000Z";
const rect = (x: number, y: number, w: number, h: number) => rectKeys({ x, y, w, h });
const growing = (id: string, plantId: string, cells: string[], over: Partial<Planting> = {}): Planting => ({
  id, plantId, cells, status: "growing", plantedDate: "2026-04-10", plannedDate: "2026-04-10", updatedAt: T, ...over,
});
const freeBed = (id: string, plantings: Planting[], over: Partial<Bed> = {}): Bed =>
  withPlantings({ id, name: id, x: 0, y: 0, width: 30, height: 12, environmentType: "outdoor_bed", cells: [], plantings: [], layout: "free", cellSizeCm: 10, ...over }, plantings);
const garden = (beds: Bed[]): Garden => ({ id: "g1", name: "G", season: "2026", beds, createdAt: T, updatedAt: T });
const bedBox = { width: 30, height: 12 };

/** The fastest of n runs after a warm-up: a busy machine (a parallel test run) must not fail a budget. */
function bestOf(n: number, fn: () => void): number {
  fn();
  return Math.min(...Array.from({ length: n }, () => {
    const t0 = performance.now();
    fn();
    return performance.now() - t0;
  }));
}

describe("editor geometry (§7.3)", () => {
  it("a move goes one cell at a time and stops at the first neighbour or the bed's edge", () => {
    const keys = rect(0, 0, 2, 3);
    const taken = new Set(rect(6, 0, 2, 2));
    expect(moveReach(bedBox, taken, keys, 3, 0)).toEqual({ dx: 3, dy: 0, stop: null });
    // The neighbour at x = 6: the garlic stops touching it, not jumping over it.
    expect(moveReach(bedBox, taken, keys, 10, 0)).toEqual({ dx: 4, dy: 0, stop: "taken" });
    expect(moveReach(bedBox, taken, keys, -1, 0)).toEqual({ dx: 0, dy: 0, stop: "bounds" });
    // x first, then y: down 20 stops at the bottom edge (12 − 3).
    expect(moveReach(bedBox, taken, keys, 0, 20)).toEqual({ dx: 0, dy: 9, stop: "bounds" });
    // Any shape moves: an L of three keys.
    const l = ["0-0", "0-1", "1-1"];
    expect(shiftKeys(l, ...Object.values(moveReach(bedBox, new Set(["3-1"]), l, 5, 0)).slice(0, 2) as [number, number])).toEqual(["1-0", "1-1", "2-1"]);
  });

  it("a resize moves one edge, never below one cell, past the edge, a neighbour or the key cap", () => {
    const r: Rect = { x: 2, y: 2, w: 2, h: 3 };
    const taken = new Set(rect(10, 0, 1, 12));
    expect(resizeReach(bedBox, taken, r, "right", 4)).toEqual({ rect: { x: 2, y: 2, w: 6, h: 3 }, stop: null });
    expect(resizeReach(bedBox, taken, r, "right", 20)).toEqual({ rect: { x: 2, y: 2, w: 8, h: 3 }, stop: "taken" });
    expect(resizeReach(bedBox, taken, r, "left", 5)).toEqual({ rect: { x: 0, y: 2, w: 4, h: 3 }, stop: "bounds" });
    expect(resizeReach(bedBox, taken, r, "top", -10)).toEqual({ rect: { x: 2, y: 4, w: 2, h: 1 }, stop: null });
    expect(resizeReach(bedBox, taken, r, "bottom", 2)).toEqual({ rect: { x: 2, y: 2, w: 2, h: 5 }, stop: null });
    // The cap: 1,024 keys at most in a big bed.
    const big = { width: 200, height: 10 };
    const capped = resizeReach(big, new Set(), { x: 0, y: 0, w: 100, h: 10 }, "right", 100);
    expect(capped.rect.w * capped.rect.h).toBeLessThanOrEqual(FREE_PLANTING_KEYS);
    expect(capped).toEqual({ rect: { x: 0, y: 0, w: 102, h: 10 }, stop: "cap" });
  });

  it("rotate swaps width and length around the centre, moves inside the bed, refuses a neighbour", () => {
    expect(rotateRect(bedBox, new Set(), { x: 4, y: 4, w: 6, h: 2 })).toEqual({ rect: { x: 6, y: 2, w: 2, h: 6 } });
    // At the top edge: moved inside.
    expect(rotateRect(bedBox, new Set(), { x: 0, y: 0, w: 8, h: 2 })).toEqual({ rect: { x: 3, y: 0, w: 2, h: 8 } });
    expect(rotateRect(bedBox, new Set(["7-6"]), { x: 4, y: 4, w: 6, h: 2 })).toEqual({ refusal: "taken" });
    expect(rotateRect(bedBox, new Set(), { x: 0, y: 0, w: 20, h: 2 })).toEqual({ refusal: "bounds" });
    expect(rotateRect(bedBox, new Set(), { x: 1, y: 1, w: 3, h: 3 })).toEqual({ rect: { x: 1, y: 1, w: 3, h: 3 } });
  });

  it("rectRefusal checks the inspector's values: whole cells, inside, free, under the cap", () => {
    const taken = takenKeys({ paths: ["5-5"] }, []);
    expect(rectRefusal(bedBox, taken, { x: 0, y: 0, w: 3, h: 3 })).toBeNull();
    expect(rectRefusal(bedBox, taken, { x: 4, y: 4, w: 3, h: 3 })).toBe("taken");
    expect(rectRefusal(bedBox, taken, { x: 28, y: 0, w: 3, h: 1 })).toBe("bounds");
    expect(rectRefusal(bedBox, taken, { x: 0, y: 0, w: 0, h: 1 })).toBe("invalid");
    expect(rectRefusal(bedBox, taken, { x: 0.5, y: 0, w: 1, h: 1 })).toBe("invalid");
    expect(rectRefusal({ width: 100, height: 100 }, new Set(), { x: 0, y: 0, w: 33, h: 32 })).toBe("cap");
  });

  it("split into rectangles: largest first, every key once, a rectangle stays itself", () => {
    expect(splitIntoRects(rect(2, 3, 4, 2))).toEqual([{ x: 2, y: 3, w: 4, h: 2 }]);
    // An L: a 4 × 2 block and the 1 × 2 foot under its left end.
    const l = [...rect(0, 0, 4, 2), ...rect(0, 2, 1, 2)];
    const parts = splitIntoRects(l);
    expect(parts).toEqual([{ x: 0, y: 0, w: 4, h: 2 }, { x: 0, y: 2, w: 1, h: 2 }]);
    // A ring around a hole, and scattered keys: covered exactly once.
    const ring = rect(0, 0, 5, 5).filter((k) => k !== "2-2");
    const scattered = ["0-0", "4-4", "9-1", "3-3", "4-3"];
    for (const keys of [ring, scattered]) {
      const covered = splitIntoRects(keys).flatMap(rectKeys);
      expect(new Set(covered).size).toBe(covered.length);
      expect(covered.sort()).toEqual([...keys].sort());
    }
    expect(isRectangle(rect(0, 0, 3, 3))).toBe(true);
    expect(isRectangle(l)).toBe(false);
    expect(boundingRect(l)).toEqual({ x: 0, y: 0, w: 4, h: 4 });
    expect(splitIntoRects([])).toEqual([]);
  });

  it("finds the rectangles of a 1,024-key planting quickly (a pure function, run on a click)", () => {
    const comb = rect(0, 0, 64, 16).filter((k) => Number(k.split("-")[0]) % 2 === 0 || k.endsWith("-0"));
    let parts: ReturnType<typeof splitIntoRects> = [];
    expect(bestOf(5, () => { parts = splitIntoRects(comb); })).toBeLessThan(200);
    expect(parts.flatMap(rectKeys).length).toBe(comb.length);
  });
});

describe("per-planting neighbours by distance in cm (§5, stage 3)", () => {
  it("measures edge to edge; antagonists and companions count within the direct radius, 30 cm (as analyzeNeighbours per cell)", () => {
    expect(plantingGapCm([{ x: 0, y: 0, w: 2, h: 2 }], [{ x: 5, y: 0, w: 1, h: 1 }], 10)).toBe(30);
    expect(plantingGapCm([{ x: 0, y: 0, w: 2, h: 2 }], [{ x: 5, y: 6, w: 1, h: 1 }], 10)).toBe(50);
    expect(plantingGapCm([{ x: 0, y: 0, w: 2, h: 2 }], [{ x: 2, y: 0, w: 1, h: 1 }], 10)).toBe(0);
    // Garlic and beans (antagonists) 20 cm apart; garlic and tomato (companions) touching;
    // tomato and carrots (companions) 40 cm apart; carrots and dill (antagonists) 1 m apart.
    const bed = freeBed("b", [
      growing("ga", "garlic", rect(0, 0, 2, 3)),
      growing("be", "bean", rect(4, 0, 1, 3)),
      growing("to", "tomato", rect(0, 3, 5, 7)),
      growing("ca", "carrot", rect(9, 3, 1, 3)),
      growing("di", "dill", rect(20, 3, 1, 2)),
    ]);
    const { conflicts, companionPairs } = freeNeighbours(bed.cells, plantMap, 10);
    expect(conflicts.map((c) => [c.a.plantId, c.b.plantId, c.gapCm])).toEqual([["garlic", "bean", 20]]);
    expect(conflicts[0].a).toMatchObject({ id: "ga", x: 0, y: 0 });
    expect(companionPairs).toBe(1);
    expect(freeConflictPartners(conflicts)).toEqual(new Map([["ga", ["bean"]], ["be", ["garlic"]]]));
    // Exactly 30 cm still counts, 40 cm no longer.
    const at = (x: number) => freeNeighbours(freeBed("b", [growing("ga", "garlic", rect(0, 0, 2, 3)), growing("be", "bean", rect(x, 0, 1, 3))]).cells, plantMap, 10).conflicts.length;
    expect([at(5), at(6)]).toEqual([1, 0]);
  });

  it("stays fast for a full 2,000-cell bed of 40 plantings (O(P²), never per cell)", () => {
    const crops = ["garlic", "bean", "tomato", "carrot", "onion"];
    const ps = Array.from({ length: 40 }, (_, i) => growing(`p${i}`, crops[i % 5], rect((i % 8) * 5, Math.floor(i / 8) * 10, 5, 10)));
    const bed = freeBed("b", ps, { width: 40, height: 50 });
    let result = freeNeighbours(bed.cells, plantMap, 10);
    expect(bestOf(5, () => { result = freeNeighbours(bed.cells, plantMap, 10); })).toBeLessThan(50);
    expect(result.conflicts.length).toBeGreaterThan(0);
  });
});

describe("the editor in the store (§7.3, §4.2)", () => {
  const notices: FreeBedNotice[] = [];
  let off = () => {};
  beforeEach(() => {
    notices.length = 0;
    off = onFreeBedNotice((n) => notices.push(n));
  });
  afterEach(() => off());
  const seed = (beds: Bed[]) => useStore.setState({ gardens: [garden(beds)], activeGardenId: "g1", gridCellSizeCm: 30, customPlants: [] });
  const stored = () => useStore.getState().gardens[0].beds[0];

  it("setPlantingKeys moves and resizes a planting whole: same id, fields and density; the plants follow the area", () => {
    seed([freeBed("b1", [growing("a", "garlic", rect(0, 0, 2, 3), { variety: "Rose", count: { plants: 4, cells: 6, plantId: "garlic" } })])]);
    const s = useStore.getState();
    expect(s.setPlantingKeys("g1", "b1", "a", rect(5, 2, 2, 3))).toBe("ok");
    expect(stored().plantings).toEqual([expect.objectContaining({ id: "a", variety: "Rose", cells: rect(5, 2, 2, 3), count: { plants: 4, cells: 6, plantId: "garlic" } })]);
    expect(stored().cells.every((c) => c.plantingId === "a" && c.variety === "Rose")).toBe(true);
    // Twice as long: twice the plants, from the same density.
    expect(s.setPlantingKeys("g1", "b1", "a", rect(5, 2, 2, 6))).toBe("ok");
    expect(plantsInPlanting(stored().plantings[0], plantMap.get("garlic"), stored(), 30)).toBe(8);
    expect(s.setPlantingKeys("g1", "b1", "a", rect(5, 2, 2, 6))).toBe("unchanged");
  });

  it("refuses keys outside the bed, on a path, on another growing crop or above the key cap; nothing changes", () => {
    seed([freeBed("b1", [growing("a", "garlic", rect(0, 0, 2, 3)), growing("b", "carrot", rect(10, 0, 1, 3))], { paths: ["5-5"] })]);
    const before = stored();
    const s = useStore.getState();
    expect(s.setPlantingKeys("g1", "b1", "a", rect(29, 0, 2, 3))).toBe("invalid");
    expect(s.setPlantingKeys("g1", "b1", "a", rect(4, 4, 2, 3))).toBe("invalid");
    expect(s.setPlantingKeys("g1", "b1", "a", rect(9, 0, 2, 3))).toBe("invalid");
    expect(s.setPlantingKeys("g1", "b1", "missing", rect(3, 0, 1, 1))).toBe("invalid");
    expect(s.setPlantingKeys("g1", "b1", "a", [])).toBe("invalid");
    expect(stored()).toBe(before);
    seed([freeBed("b1", [growing("a", "garlic", rect(0, 0, 2, 3))], { width: 40, height: 50 })]);
    expect(useStore.getState().setPlantingKeys("g1", "b1", "a", rect(0, 0, 40, 26))).toBe("invalid");
    expect(notices).toEqual([]);
  });

  it("a plan may be moved over a growing crop (plans overlap in time and are reported, not refused)", () => {
    seed([freeBed("b1", [growing("a", "garlic", rect(0, 0, 2, 3)), { id: "p", plantId: "lettuce", cells: rect(10, 0, 3, 3), status: "planned", plannedDate: "2026-08-01", updatedAt: T }])]);
    expect(useStore.getState().setPlantingKeys("g1", "b1", "p", rect(0, 0, 3, 3))).toBe("ok");
    expect(stored().plantings.find((p) => p.id === "p")!.cells).toEqual(rect(0, 0, 3, 3));
  });

  it("a resize past the byte budget is refused with the reason and changes nothing", () => {
    const note = "Ä".repeat(1000);
    // A carrot planting with a long note, 60 keys: each key's row repeats the note.
    const bed = freeBed("b1", [growing("n", "carrot", rect(0, 0, 10, 6), { notes: note })], { width: 40, height: 50 });
    seed([bed]);
    const keysFor = (rows: number) => rect(0, 0, 10, rows);
    let rows = 6;
    while (freeProjectionBytes(withPlantings(bed, [{ ...bed.plantings[0], cells: keysFor(rows + 1) }])) <= GRID_LIMITS.freeBedBytes) rows++;
    const before = stored();
    expect(useStore.getState().setPlantingKeys("g1", "b1", "n", keysFor(rows + 1))).toBe("budget");
    expect(stored()).toBe(before);
    expect(notices).toEqual(["budget"]);
    // Up to the limit it passes.
    expect(useStore.getState().setPlantingKeys("g1", "b1", "n", keysFor(rows))).toBe("ok");
  });

  it("splitPlantingIntoRects: same fields and density per rectangle, the top-left keeps the id, undo-able as plantings", () => {
    const l = [...rect(0, 0, 4, 2), ...rect(0, 2, 1, 2)];
    seed([freeBed("b1", [growing("a", "carrot", l, { variety: "Nantes", notes: "n", count: { plants: 30, cells: 10, plantId: "carrot" } })])]);
    const ids = useStore.getState().splitPlantingIntoRects("g1", "b1", "a");
    expect(ids).toHaveLength(2);
    expect(ids![0]).toBe("a");
    const [first, second] = stored().plantings;
    expect(first).toMatchObject({ id: "a", cells: rect(0, 0, 4, 2), variety: "Nantes", notes: "n", count: { plants: 30, cells: 10, plantId: "carrot" } });
    expect(second).toMatchObject({ id: ids![1], cells: rect(0, 2, 1, 2), variety: "Nantes", notes: "n", count: { plants: 30, cells: 10, plantId: "carrot" } });
    // 3 per key: 24 + 6 = the 30 of before.
    const carrot = plantMap.get("carrot");
    expect(plantsInPlanting(first, carrot, stored(), 30) + plantsInPlanting(second, carrot, stored(), 30)).toBe(30);
    // A rectangle is not split.
    expect(useStore.getState().splitPlantingIntoRects("g1", "b1", "a")).toBeNull();
  });

  it("move, split and the editor's undo leave an intercrop layer (synced or converted data) untouched", () => {
    const ic = [growing("i", "bean", rect(0, 0, 1, 1))];
    const l = [...rect(0, 0, 4, 2), ...rect(0, 2, 1, 2)];
    seed([{ ...freeBed("b1", [growing("a", "carrot", l)]), intercrops: ic }]);
    const before = stored().plantings;
    expect(useStore.getState().splitPlantingIntoRects("g1", "b1", "a")).toHaveLength(2);
    expect(stored().intercrops).toBe(ic);
    expect(useStore.getState().setPlantingKeys("g1", "b1", "a", rect(10, 0, 4, 2))).toBe("ok");
    expect(stored().intercrops).toBe(ic);
    // The planner's undo puts the main layer back through restoreLayer; the intercrops stay.
    restoreLayer("g1", "b1", "main", before);
    expect(stored().plantings.map((p) => p.cells)).toEqual([l]);
    expect(stored().intercrops).toEqual(ic);
  });
});

describe("sharing links with rectangles (§6.4)", () => {
  it("a free bed travels as rectangles (a non-rectangular planting split), counts per rectangle; it comes back the same", () => {
    const l = [...rect(0, 0, 4, 2), ...rect(0, 2, 1, 2)];
    const bed = freeBed("b1", [
      growing("a", "garlic", rect(10, 0, 12, 2)),
      growing("c", "carrot", l, { count: { plants: 30, cells: 10, plantId: "carrot" } }),
    ]);
    const template = decodeGardenFromUrl(encodeGardenToUrl(garden([bed])))!;
    const shared = template.beds[0];
    expect(shared).toMatchObject({ l: "free", cs: 10, w: 30, h: 12 });
    expect(shared.cells).toBeUndefined();
    expect(shared.r).toEqual([[10, 0, 12, 2, "garlic"], [0, 0, 4, 2, "carrot", 24], [0, 2, 1, 2, "carrot", 6]]);

    useStore.setState({ gardens: [], activeGardenId: null, gridCellSizeCm: 30, customPlants: [] });
    const s = () => useStore.getState();
    const gid = importTemplateToStore(template, s().addGarden, (g, b) => { s().addBed(g, b as never); }, s().setCell, s, s().setBedPlantings);
    const imported = s().gardens.find((g) => g.id === gid)!.beds[0];
    expect(imported).toMatchObject({ layout: "free", cellSizeCm: 10, width: 30, height: 12 });
    expect(imported.plantings.map((p) => [p.plantId, p.cells.length, p.count?.plants])).toEqual([["garlic", 24, undefined], ["carrot", 8, 24], ["carrot", 2, 6]]);
    expect(imported.cells).toHaveLength(34);
  });

  it("hostile rectangles: outside the bed, above the key cap, overlapping, malformed, foreign counts — no key beyond them", () => {
    const bed = { width: 30, height: 12 };
    const out = plantingsFromRects([
      [0, 0, 2, 3, "garlic"],
      [1, 1, 2, 2, "carrot"], // overlaps the first
      [29, 0, 2, 1, "bean"], // past the edge
      [0, 0, 1e7, 1e7, "bean"], // asks for 10^14 keys
      [-1, 0, 1, 1, "bean"],
      [5, 5, 1.5, 1, "bean"],
      [5, 5, 1, 1, ""],
      [5, 5, 1, 1, "x".repeat(65)],
      "nonsense",
      [10, 0, 2, 2, "onion", -4],
      [12, 0, 2, 2, "onion", 1e12],
    ], bed, "2026", T);
    expect(out.map((p) => [p.plantId, p.cells.length, p.count?.plants])).toEqual([["garlic", 6, undefined], ["onion", 4, undefined], ["onion", 4, 1_000_000]]);
    expect(out.every((p) => p.status === "growing" && p.season === "2026")).toBe(true);
    // A planting cap of 1,024 keys: 32 × 33 is refused before any key is made.
    expect(plantingsFromRects([[0, 0, 32, 33, "garlic"]], { width: 100, height: 100 }, undefined, T)).toEqual([]);
    expect(plantingsFromRects("nope", bed, undefined, T)).toEqual([]);
  });

  it("a hostile link of 10,000 identical large rectangles stays fast: overlaps are found before keys are made", () => {
    const big = Array.from({ length: 10_000 }, () => [0, 0, 32, 32, "garlic"]);
    let out: ReturnType<typeof plantingsFromRects> = [];
    expect(bestOf(3, () => { out = plantingsFromRects(big, { width: 200, height: 200 }, undefined, T); })).toBeLessThan(500);
    expect(out).toHaveLength(1);
    expect(out[0].cells).toHaveLength(1024);
    // A bed too large for any link is refused outright.
    expect(plantingsFromRects([[0, 0, 1, 1, "garlic"]], { width: 1e5, height: 1e5 }, undefined, T)).toEqual([]);
  });

  it("decodes a link whose bed list holds non-objects by dropping them", () => {
    const encoded = btoa(unescape(encodeURIComponent(JSON.stringify({ v: 1, name: "G", beds: [null, 3, [1], { name: "B", w: 2, h: 1, env: "outdoor_bed" }] }))));
    expect(decodeGardenFromUrl(encoded)?.beds).toEqual([{ name: "B", w: 2, h: 1, env: "outdoor_bed" }]);
  });

  it("an older link with a free layout but cell rows only stays a classic bed (as in stage 3a)", () => {
    useStore.setState({ gardens: [], activeGardenId: null, gridCellSizeCm: 30, customPlants: [] });
    const s = () => useStore.getState();
    importTemplateToStore({ v: 1, name: "Old", beds: [{ name: "B", w: 2, h: 1, env: "outdoor_bed", cs: 30, l: "free", cells: [[0, 0, "carrot"]] }] },
      s().addGarden, (g, b) => { s().addBed(g, b as never); }, s().setCell, s, s().setBedPlantings);
    const bed = s().gardens[0].beds[0];
    expect(bed.layout).toBeUndefined();
    expect(bed.cells).toHaveLength(1);
  });
});
