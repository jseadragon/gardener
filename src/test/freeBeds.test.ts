import { describe, it, expect, beforeEach, afterEach } from "vitest";
import plantsData from "@/data/plants.json";
import type { Bed, Garden, Planting } from "@/types/garden";
import type { Plant } from "@/types/plant";
import { useStore } from "@/store";
import { normalizeGardens, withPlantings } from "@/lib/plantings";
import { freeProjectionBytes, GRID_LIMITS, plantsInPlanting } from "@/lib/plantCounts";
import {
  bedFreeRoom, defaultFreeCm, dropCell, findFreeSpot, fitsFreeArea, freeBudgetUse, freeDraftRefusal, freePlantingPlants, freePlantings, isFreeGrid,
  largestFreeBedM2, mainRect, mergeRects, rectKeys, stationRect, takenKeys, FREE_PLANTING_KEYS,
} from "@/lib/freeBeds";
import { getGardenSowingAgenda } from "@/lib/advisor";
import { gardenSeasonsList } from "@/lib/lifecycle";
import { defaultFreePlants } from "@/lib/plantCounts";
import type { SeasonArchive } from "@/types/garden";
import { onFreeBedNotice, type FreeBedNotice } from "@/store/freeBedNotices";

/**
 * Free beds, stage 3a (docs/design/plant-counts-and-free-beds.md §4.2, §7.3,
 * §12): the geometry of the place action and the canvas, the free area for
 * the sowing agenda, and the byte budget and cell cap in every growing action.
 */

const plantMap = new Map((plantsData as Plant[]).map((p) => [p.id, p]));
const P = (id: string) => plantMap.get(id)!;
const T = "2026-04-01T10:00:00.000Z";
const NOTE = "Ä".repeat(1000); // 2,000 UTF-8 bytes

const growing = (id: string, plantId: string, cells: string[], over: Partial<Planting> = {}): Planting => ({
  id, plantId, cells, status: "growing", plantedDate: "2026-04-10", plannedDate: "2026-04-10", updatedAt: T, ...over,
});
const freeBed = (id: string, plantings: Planting[], over: Partial<Bed> = {}): Bed =>
  withPlantings({ id, name: id, x: 0, y: 0, width: 40, height: 50, environmentType: "outdoor_bed", cells: [], plantings: [], layout: "free", cellSizeCm: 10, ...over }, plantings);
const garden = (beds: Bed[], id = "g1"): Garden => ({ id, name: "G", season: "2026", beds, createdAt: T, updatedAt: T });
const rect = (x: number, y: number, w: number, h: number) => rectKeys({ x, y, w, h });

describe("free-bed geometry", () => {
  it("a crop gets one station at its spacing: ceil(spacing / cell) × ceil(rowSpacing / cell)", () => {
    expect(stationRect(P("squash"), 10)).toEqual({ w: 9, h: 18 });
    expect(stationRect(P("garlic"), 10)).toEqual({ w: 2, h: 3 });
    expect(stationRect(P("carrot"), 10)).toEqual({ w: 1, h: 3 });
    // Exact multiples stay exact; an imperial 4 in grid rounds up.
    expect(stationRect(P("garlic"), 15)).toEqual({ w: 1, h: 2 });
    expect(stationRect(P("garlic"), 10.16)).toEqual({ w: 2, h: 3 });
    expect(stationRect(undefined, 10)).toEqual({ w: 1, h: 1 });
  });

  it("the station never exceeds the bed or the planting key cap", () => {
    expect(stationRect(P("squash"), 10, { width: 6, height: 40 })).toEqual({ w: 6, h: 18 });
    const huge = stationRect({ spacingCm: 1000, rowSpacingCm: 1000 }, 10, { width: 500, height: 500 });
    expect(huge.w * huge.h).toBeLessThanOrEqual(FREE_PLANTING_KEYS);
  });

  it("finds a spot at the tap when the ground is free, else the first free spot row by row, else none", () => {
    const bed = { width: 10, height: 4, paths: ["0-0"] };
    const taken = takenKeys(bed, [{ cellX: 4, cellY: 1, plantId: "garlic" }]);
    expect(findFreeSpot(bed, taken, { w: 2, h: 2 }, { x: 6, y: 2 })).toEqual({ x: 6, y: 2, w: 2, h: 2 });
    // At the bed's edge the rectangle moves inside.
    expect(findFreeSpot(bed, taken, { w: 2, h: 2 }, { x: 9, y: 3 })).toEqual({ x: 8, y: 2, w: 2, h: 2 });
    // The tap covers the garlic: the first free spot instead (0-0 is a path).
    expect(findFreeSpot(bed, taken, { w: 2, h: 2 }, { x: 4, y: 1 })).toEqual({ x: 1, y: 0, w: 2, h: 2 });
    expect(findFreeSpot(bed, taken, { w: 11, h: 1 })).toBeNull();
    const full = new Set(rect(0, 0, 10, 4));
    expect(findFreeSpot(bed, full, { w: 1, h: 1 })).toBeNull();
  });

  it("merges a planting's keys into rectangles: one for a rectangle, a few for an L, memoised per array", () => {
    const keys = rect(2, 1, 12, 2);
    expect(mergeRects(keys)).toEqual([{ x: 2, y: 1, w: 12, h: 2 }]);
    expect(mergeRects(keys)).toBe(mergeRects(keys));
    const l = ["0-0", "1-0", "2-0", "0-1", "0-2"];
    const rects = mergeRects(l);
    expect(rects.reduce((n, r) => n + r.w * r.h, 0)).toBe(5);
    expect(mainRect(rects)).toEqual({ x: 0, y: 0, w: 3, h: 1 });
    expect(mergeRects(["x", "1-1", "1-1"])).toEqual([{ x: 1, y: 1, w: 1, h: 1 }]);
  });

  it("groups the shown rows into plantings with their default plants (§3.4: garlic row 5, squash 1)", () => {
    const bed = freeBed("b", [growing("g", "garlic", rect(0, 0, 12, 2)), growing("s", "squash", rect(0, 5, 9, 18))]);
    const groups = freePlantings(bed.cells);
    expect(groups.map((g) => [g.plantingId, g.keys.length, g.rects.length, g.anchor])).toEqual([
      ["g", 24, 1, { x: 0, y: 0 }],
      ["s", 162, 1, { x: 0, y: 5 }],
    ]);
    expect(groups.map((g) => freePlantingPlants(g, bed, plantMap, 30))).toEqual([5, 1]);
    // A count set by the user wins, as everywhere (plantsInPlanting).
    const counted = freeBed("b", [growing("g", "garlic", rect(0, 0, 12, 2), { count: { plants: 12, cells: 24, plantId: "garlic" } })]);
    expect(freePlantingPlants(freePlantings(counted.cells)[0], counted, plantMap, 30)).toBe(12);
    expect(plantsInPlanting(counted.plantings[0], P("garlic"), counted, 30)).toBe(12);
  });

  it("free-bed grid: 10 cm, 4 in in imperial, 10 cm to 12 in (30.48 cm); the largest bed at a grid is the cell cap's area", () => {
    expect(defaultFreeCm("metric")).toBe(10);
    expect(defaultFreeCm("imperial")).toBe(10.16);
    expect([9.99, 10, 30, 30.48, 30.49].map(isFreeGrid)).toEqual([false, true, true, true, false]);
    expect(largestFreeBedM2(10)).toBe(20);
    expect(largestFreeBedM2(30)).toBe(180);
  });
});

describe("dropping a crop on the canvas", () => {
  it("maps the dragged item's centre to the bed's cell, clamped inside; no box means no position", () => {
    const canvas = { left: 100, top: 50, width: 600, height: 120 }; // a 60 × 12 cell bed at 10 px per cell
    const bed = { width: 60, height: 12 };
    // A 40 px item whose centre is at (455, 145): cell 35, 9.
    expect(dropCell({ left: 435, top: 125, width: 40, height: 40 }, canvas, bed)).toEqual({ x: 35, y: 9 });
    // Its centre just outside the canvas (dnd-kit reports the drop while any part overlaps): the edge cell.
    expect(dropCell({ left: 690, top: 0, width: 40, height: 40 }, canvas, bed)).toEqual({ x: 59, y: 0 });
    expect(dropCell(null, canvas, bed)).toBeUndefined();
    expect(dropCell({ left: 0, top: 0, width: 1, height: 1 }, { ...canvas, width: 0 }, bed)).toBeUndefined();
  });
});

describe("free area for the sowing agenda (§5 freeCells)", () => {
  it("free beds report their free area; a crop is offered only while one default footprint fits by area", () => {
    const bed = freeBed("b", [growing("g", "garlic", rect(0, 0, 10, 10))], { width: 10, height: 12 });
    const room = bedFreeRoom(bed, 30);
    expect(room).toEqual({ freeCells: 20, cellCm: 10, freeAreaCm2: 2000 });
    expect(fitsFreeArea(2000, P("garlic"), 10)).toBe(true); // 20 × 30 cm
    expect(fitsFreeArea(2000, P("squash"), 10)).toBe(false); // 90 × 180 cm
    const classic = withPlantings({ id: "c", name: "c", x: 0, y: 0, width: 2, height: 2, environmentType: "outdoor_bed", cells: [], plantings: [] }, []);
    expect(bedFreeRoom(classic, 30)).toEqual({ freeCells: 4, cellCm: 30 });

    const plants = [P("garlic"), P("squash")];
    const agenda = getGardenSowingAgenda(plants, "2026-05-15", [
      { id: "b", name: "Free", environmentType: "outdoor_bed", frostProtectionWeeks: 0, ...room, plantIds: [] },
    ], { now: new Date(2026, 5, 1), horizonWeeks: 52 });
    const offered = new Set(agenda.now.map((r) => r.plantId));
    expect(offered.has("squash")).toBe(false);
  });
});

describe("the bed dialog's free-bed check (§7.1)", () => {
  it("refuses a free bed above 2,000 cells and a switch to free whose crops exceed the budget", () => {
    expect(freeDraftRefusal(undefined, "free", 10, 40, 50, [])).toBeNull();
    expect(freeDraftRefusal(undefined, "free", 10, 50, 50, [])).toBe("tooLarge");
    expect(freeDraftRefusal(undefined, "grid", 10, 50, 50, [])).toBeNull();
    // A classic bed with long notes on many cells: fine as a classic bed, too heavy as a free bed.
    const heavy = withPlantings({ id: "h", name: "h", x: 0, y: 0, width: 20, height: 10, environmentType: "outdoor_bed", cells: [], plantings: [], cellSizeCm: 10 },
      [growing("n", "carrot", rect(0, 0, 20, 10), { notes: NOTE })]);
    expect(freeProjectionBytes(heavy)).toBeGreaterThan(GRID_LIMITS.freeBedBytes);
    expect(freeDraftRefusal(heavy, "free", 10, 20, 10, [garden([heavy])])).toBe("budget");
  });
});

// --- the store: budget and cap in every growing action (§4.2) -------------------------------------

describe("free beds in the store (§4.2)", () => {
  const notices: FreeBedNotice[] = [];
  let off = () => {};
  beforeEach(() => {
    notices.length = 0;
    off = onFreeBedNotice((n) => notices.push(n));
  });
  afterEach(() => off());

  const seed = (beds: Bed[], more: Garden[] = []) => useStore.setState({ gardens: [garden(beds), ...more], activeGardenId: "g1", gridCellSizeCm: 30, customPlants: [] });
  const stored = (id = "b1") => useStore.getState().gardens[0].beds.find((b) => b.id === id)!;

  it("placePlanting puts a rectangle in as its own growing planting, never joined, and only on free ground", () => {
    seed([freeBed("b1", [growing("a", "garlic", rect(0, 0, 2, 3), { plantedDate: "2026-04-01", plannedDate: "2026-04-01" })], { paths: ["9-9"] })]);
    const s = useStore.getState();
    const id = s.placePlanting("g1", "b1", { plantId: "garlic", cells: rect(4, 0, 2, 3), plantedDate: "2026-04-01" });
    expect(id).not.toBeNull();
    const placed = stored().plantings.find((p) => p.id === id)!;
    expect(placed).toMatchObject({ status: "growing", plantId: "garlic", cells: rect(4, 0, 2, 3), plantedDate: "2026-04-01", plannedDate: "2026-04-01" });
    // Same fields as "a", yet two plantings: rectangles stay apart.
    expect(stored().plantings.filter((p) => p.status === "growing")).toHaveLength(2);
    const before = stored();
    expect(s.placePlanting("g1", "b1", { plantId: "garlic", cells: rect(1, 0, 2, 1) })).toBeNull(); // over "a"
    expect(s.placePlanting("g1", "b1", { plantId: "garlic", cells: ["9-9"] })).toBeNull(); // path
    expect(s.placePlanting("g1", "b1", { plantId: "garlic", cells: ["40-0"] })).toBeNull(); // outside
    expect(s.placePlanting("g1", "b1", { plantId: "garlic", cells: rect(0, 10, 40, 26) })).toBeNull(); // 1,040 keys
    expect(s.placePlanting("g1", "b1", { plantId: "garlic", cells: ["20-20"], plantedDate: "soon" })).toBeNull();
    expect(stored()).toBe(before);
  });

  it("refuses a note that grows a free bed past 256 KB; nothing changes and the user is told", () => {
    seed([freeBed("b1", [growing("a", "carrot", rect(0, 0, 20, 10))])]);
    const before = stored();
    useStore.getState().updatePlanting("g1", "b1", "a", { notes: NOTE });
    expect(stored()).toBe(before);
    expect(notices).toEqual(["budget"]);
    // A short note passes.
    useStore.getState().updatePlanting("g1", "b1", "a", { notes: "fine" });
    expect(stored().plantings[0].notes).toBe("fine");
    expect(notices).toEqual(["budget"]);
  });

  it("refuses a growing write past 1 MB for all free beds, even when the bed itself is under 256 KB", () => {
    // Four beds of ~230 KB each (920 KB), a fifth bed small.
    const heavy = (id: string) => freeBed(id, [growing(`${id}-n`, "carrot", rect(0, 0, 11, 10), { notes: NOTE })]);
    const beds = ["b1", "b2", "b3", "b4"].map(heavy);
    for (const b of beds) expect(freeProjectionBytes(b)).toBeLessThan(GRID_LIMITS.freeBedBytes);
    seed([...beds, freeBed("b5", [growing("s", "carrot", rect(0, 0, 8, 10))])]);
    const before = stored("b5");
    useStore.getState().updatePlanting("g1", "b5", "s", { notes: NOTE });
    expect(stored("b5")).toBe(before);
    expect(notices).toEqual(["budget"]);
  });

  it("refuses duplicateBed and duplicateGarden over the budget; the original stays and nothing is added", () => {
    const heavy = (id: string) => freeBed(id, [growing(`${id}-n`, "carrot", rect(0, 0, 11, 10), { notes: NOTE })]);
    seed([heavy("b1"), heavy("b2"), heavy("b3"), heavy("b4")]);
    const gardens = useStore.getState().gardens;
    expect(useStore.getState().duplicateBed("g1", "b1")).toBe(false);
    const result = useStore.getState().duplicateGarden("g1");
    expect(result.refused).toBe("budget");
    expect(useStore.getState().gardens).toBe(gardens);
    expect(notices).toEqual(["budget", "budget"]);
    // Within the budget both copy as before.
    seed([freeBed("b1", [growing("a", "garlic", rect(0, 0, 2, 3))])]);
    expect(useStore.getState().duplicateBed("g1", "b1")).toBe(true);
    expect(useStore.getState().duplicateGarden("g1").refused).toBeUndefined();
  });

  it("promote, clear, skip and undo over the budget are written with a warning, never refused", () => {
    // Already over the budget (an older build wrote the note), plus a plan and a growing crop.
    const over = freeBed("b1", [
      growing("n", "carrot", rect(0, 0, 20, 10), { notes: NOTE }),
      { id: "plan", plantId: "lettuce", cells: rect(0, 20, 4, 4), status: "planned", plannedDate: "2026-04-01", updatedAt: T, notes: "x" },
      { id: "plan2", plantId: "lettuce", cells: rect(10, 20, 4, 4), status: "planned", plannedDate: "2026-04-01", updatedAt: T },
    ]);
    seed([over]);
    const before = stored().plantings;
    const promoted = useStore.getState().promotePlanting("g1", "b1", "plan", "2026-04-01", rect(0, 20, 2, 4));
    expect(promoted).not.toBeNull();
    expect(notices).toEqual(["over"]);
    useStore.getState().promotePlanting("g1", "b1", "plan");
    expect(stored().plantings.filter((p) => p.status === "growing")).toHaveLength(3);
    useStore.getState().skipPlanting("g1", "b1", "plan2", "2026-04-02");
    useStore.getState().clearPlanting("g1", "b1", "n", "2026-04-02");
    expect(stored().plantings.find((p) => p.id === "n")!.status).toBe("cleared");
    // Undo puts the heavy crop back: warned again, written.
    useStore.getState().setBedPlantings("g1", "b1", before);
    expect(stored().plantings.find((p) => p.id === "n")!.status).toBe("growing");
    expect(notices.at(-1)).toBe("over");
    expect(notices.every((n) => n === "over")).toBe(true);
  });

  it("shrinking and neutral writes pass without a notice; replaceGarden and sanitising never trim for size", () => {
    const over = freeBed("b1", [growing("n", "carrot", rect(0, 0, 20, 10), { notes: NOTE }), growing("m", "garlic", rect(0, 12, 2, 3))]);
    seed([over]);
    useStore.getState().deletePlanting("g1", "b1", "m");
    useStore.getState().updatePlanting("g1", "b1", "n", { notes: NOTE.slice(0, 900) });
    expect(stored().plantings.map((p) => p.id)).toEqual(["n"]);
    expect(notices).toEqual([]);
    // A garden snapshot over the budget comes back whole (undo of End season).
    useStore.getState().replaceGarden(garden([over]));
    expect(stored().cells).toHaveLength(200 + 6);
    // Sanitising keeps every row of an over-budget free bed.
    const normalized = normalizeGardens([garden([over])], []).gardens[0].beds[0];
    expect(normalized.cells).toHaveLength(206);
    expect(normalized.layout).toBe("free");
    expect(freeBudgetUse(normalized)).toBeGreaterThan(1);
    expect(notices).toEqual([]);
  });

  it("refuses a free bed resized past 2,000 cells (planner and map share updateBed) and keeps its layout", () => {
    seed([freeBed("b1", [])]);
    const before = stored();
    useStore.getState().updateBed("g1", "b1", { width: 41 });
    expect(stored()).toBe(before);
    expect(stored().layout).toBe("free");
    expect(notices).toEqual(["tooLarge"]);
    // Smaller passes.
    useStore.getState().updateBed("g1", "b1", { width: 30 });
    expect(stored().width).toBe(30);
  });

  it("setBedGrid refuses a switch to free above the cell cap; a classic bed of 2,000 cells switches", () => {
    seed([withPlantings({ id: "b1", name: "b", x: 0, y: 0, width: 50, height: 50, environmentType: "outdoor_bed", cells: [], plantings: [], cellSizeCm: 10 }, [])]);
    expect(useStore.getState().setBedGrid("g1", "b1", { layout: "free", cellSizeCm: 10, widthM: 5, heightM: 5 })).toBe("tooLarge");
    useStore.getState().updateBed("g1", "b1", { height: 40 });
    expect(useStore.getState().setBedGrid("g1", "b1", { layout: "free", cellSizeCm: 10, widthM: 5, heightM: 4 })).toBe("ok");
    expect(stored().layout).toBe("free");
  });

  it("updatePlanting edits a growing planting's planting day as a whole (the free-bed inspector)", () => {
    seed([freeBed("b1", [growing("a", "garlic", rect(0, 0, 2, 3))])]);
    useStore.getState().updatePlanting("g1", "b1", "a", { plantedDate: "2026-04-20", variety: "Ail rose" });
    const p = stored().plantings[0];
    expect(p).toMatchObject({ plantedDate: "2026-04-20", plannedDate: "2026-04-20", variety: "Ail rose", cells: rect(0, 0, 2, 3) });
    expect(stored().cells.every((c) => c.plantedDate === "2026-04-20" && c.variety === "Ail rose")).toBe(true);
    const unchanged = stored();
    useStore.getState().updatePlanting("g1", "b1", "a", { plantedDate: "20.4." });
    expect(stored()).toBe(unchanged);
  });
});

describe("the Seasons list counts free beds by area and plants (§7.5)", () => {
  const ctx = { lastFrostDate: "2026-05-15", today: new Date(2026, 9, 15), plantMap, locationLat: 48, gardenCreatedAt: "2025-01-01T00:00:00.000Z" };

  it("a live free bed: area per crop and the default plants per planting", () => {
    const bed = freeBed("b1", [growing("a", "garlic", rect(0, 0, 12, 2)), growing("c", "carrot", rect(0, 4, 20, 3))]);
    const s2026 = gardenSeasonsList(garden([bed]), [], ctx, 30).find((e) => e.season === 2026)!;
    expect(s2026.beds[0].crops).toEqual([
      { plantId: "carrot", cells: 60, areaM2: expect.closeTo(0.6, 6) },
      { plantId: "garlic", cells: 24, areaM2: expect.closeTo(0.24, 6) },
    ]);
    expect(s2026.plants).toBe(defaultFreePlants(24, P("garlic"), 10) + defaultFreePlants(60, P("carrot"), 10));
  });

  it("a crop grown both in a free and a classic block falls back to cells", () => {
    const bed = freeBed("b1", [
      growing("a", "garlic", rect(0, 0, 2, 3)),
      { ...growing("old", "garlic", ["5-5"]), status: "cleared", clearedDate: "2026-04-20", grownAs: "grid" },
    ]);
    const crop = gardenSeasonsList(garden([bed]), [], ctx, 30).find((e) => e.season === 2026)!.beds[0].crops[0];
    expect(crop).toEqual({ plantId: "garlic", cells: 7 });
  });

  it("the archived copy of a deleted free bed: per planting, by area, not one plant per 10 cm cell", () => {
    const copy = freeBed("b9", [growing("a", "garlic", rect(0, 0, 12, 2)), growing("s", "squash", rect(20, 0, 9, 12))]);
    const archive: SeasonArchive = { season: "2025", gardenId: "g1", gardenName: "G", archivedAt: "2025-10-01T10:00:00.000Z", beds: [copy] };
    const s2025 = gardenSeasonsList(garden([]), [archive], ctx, 30).find((e) => e.season === 2025)!;
    expect(s2025.beds[0]).toMatchObject({ bedId: "b9", fromArchive: true });
    expect(s2025.beds[0].crops).toEqual([
      { plantId: "squash", cells: 108, areaM2: expect.closeTo(1.08, 6) },
      { plantId: "garlic", cells: 24, areaM2: expect.closeTo(0.24, 6) },
    ]);
    expect(s2025.plants).toBe(defaultFreePlants(24, P("garlic"), 10) + 1);
  });
});
