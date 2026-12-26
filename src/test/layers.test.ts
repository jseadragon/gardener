/**
 * The intercrop layer's model (docs/design/intercropping.md §3, §4, §13 "Model",
 * "Projection untouched"): allPlantings, findPlanting, withIntercrops,
 * withLayers, and that intercrops never change the main layer's projection.
 */
import { describe, it, expect } from "vitest";
import type { Bed, Planting } from "@/types/garden";
import { LIMITS, withPlantings } from "@/lib/plantings";
import { allPlantings, bedIntercrops, findPlanting, refitIntercrops, withIntercrops, withLayer, withLayers } from "@/lib/layers";

const T = "2026-05-01T10:00:00.000Z";
const growing = (id: string, plantId: string, cells: string[], over: Partial<Planting> = {}): Planting => ({
  id, plantId, cells, status: "growing", plantedDate: "2026-05-01", plannedDate: "2026-05-01", updatedAt: T, ...over,
});
const cleared = (id: string, clearedDate: string, over: Partial<Planting> = {}): Planting => growing(id, "bean", ["0-0"], { status: "cleared", clearedDate, ...over });
const bed = (plantings: Planting[], over: Partial<Bed> = {}): Bed =>
  withPlantings({ id: "b", name: "B", x: 0, y: 0, width: 3, height: 3, environmentType: "outdoor_bed", cells: [], plantings: [], ...over }, plantings);
const all9 = ["0-0", "1-0", "2-0", "0-1", "1-1", "2-1", "0-2", "1-2", "2-2"];

describe("allPlantings and findPlanting", () => {
  it("lists the main layer, then the intercrops, memoised per bed object", () => {
    const corn = growing("corn", "corn", all9);
    const b = withIntercrops(bed([corn]), [growing("bean", "bean", all9), growing("pumpkin", "pumpkin", ["1-1"])]);
    expect(allPlantings(b).map((p) => p.id)).toEqual(["corn", "bean", "pumpkin"]);
    expect(allPlantings(b)).toBe(allPlantings(b));
    // Without intercrops the main array itself.
    const plain = bed([corn]);
    expect(allPlantings(plain)).toBe(plain.plantings);
  });

  it("finds a planting in either layer with its layer, null otherwise; the main layer wins a duplicate", () => {
    const b = withIntercrops(bed([growing("corn", "corn", all9)]), [growing("bean", "bean", all9), growing("corn", "squash", ["0-0"])]);
    expect(findPlanting(b, "bean")).toEqual({ planting: b.intercrops![0], layer: "intercrop" });
    expect(findPlanting(b, "corn")?.layer).toBe("main");
    expect(findPlanting(b, "corn")?.planting.plantId).toBe("corn");
    expect(findPlanting(b, "nope")).toBeNull();
  });

  it("bedIntercrops: none for an absent or hostile field, one frozen empty array", () => {
    expect(bedIntercrops(bed([]))).toEqual([]);
    expect(bedIntercrops({ intercrops: "x" } as unknown as Bed)).toBe(bedIntercrops(bed([])));
    expect(Object.isFrozen(bedIntercrops(bed([])))).toBe(true);
  });
});

describe("withIntercrops", () => {
  it("never resolves claims: three growing intercrops on the same keys stay whole", () => {
    const list = [growing("bean", "bean", all9), growing("pumpkin", "pumpkin", all9), growing("squash", "squash", all9)];
    const b = withIntercrops(bed([growing("corn", "corn", all9)]), list);
    expect(b.intercrops).toEqual(list);
    expect(b.plantings.map((p) => p.cells)).toEqual([all9]);
  });

  it("fits growing and planned keys to the bed and its paths (history keeps them) with the stamp", () => {
    const b = withIntercrops(bed([], { paths: ["1-1"] }), [
      growing("g", "bean", ["0-0", "1-1", "5-5"]),
      growing("p", "bean", ["2-2"], { status: "planned", plantedDate: undefined }),
      growing("gone", "bean", ["9-9"]),
      cleared("h", "2025-09-01", { cells: ["7-7"] }),
    ], "2026-06-01T00:00:00.000Z");
    expect(b.intercrops!.map((p) => [p.id, p.cells])).toEqual([["g", ["0-0"]], ["p", ["2-2"]], ["h", ["7-7"]]]);
    expect(b.intercrops![0].updatedAt).toBe("2026-06-01T00:00:00.000Z");
    expect(b.intercrops![1].updatedAt).toBe(T);
  });

  it("deletes the field when nothing is left; never stores an empty array", () => {
    const b = withIntercrops(bed([]), [growing("x", "bean", ["0-0"])]);
    const emptied = withIntercrops(b, []);
    expect("intercrops" in emptied).toBe(false);
    expect("intercrops" in withIntercrops(bed([]), [growing("out", "bean", ["8-8"])])).toBe(false);
    const plain = bed([]);
    expect(withIntercrops(plain, [])).toBe(plain);
  });

  it("caps the layer at 500, dropping the oldest history first", () => {
    const history = Array.from({ length: 520 }, (_, i) => cleared(`h${i}`, `20${String(10 + Math.floor(i / 52)).padStart(2, "0")}-01-${String((i % 28) + 1).padStart(2, "0")}`));
    const live = growing("live", "bean", ["0-0"]);
    const b = withIntercrops(bed([]), [...history, live]);
    expect(b.intercrops).toHaveLength(LIMITS.intercropsPerBed);
    expect(b.intercrops!.some((p) => p.id === "live")).toBe(true);
    const kept = new Set(b.intercrops!.map((p) => p.id));
    const dropped = history.filter((p) => !kept.has(p.id));
    expect(dropped).toHaveLength(21);
    const oldestKept = b.intercrops!.filter((p) => p.status === "cleared").map((p) => p.clearedDate!).sort()[0];
    for (const p of dropped) expect(p.clearedDate! <= oldestKept).toBe(true);
  });

  it("removes a stray grownAs from growing and planned intercrops; cleared ones keep it", () => {
    const b = withIntercrops(bed([]), [growing("g", "bean", ["0-0"], { grownAs: "squares" }), cleared("h", "2025-09-01", { grownAs: "squares" })]);
    expect(b.intercrops![0].grownAs).toBeUndefined();
    expect(b.intercrops![1].grownAs).toBe("squares");
  });

  it("returns the bed itself when nothing changes (refitIntercrops after a no-op)", () => {
    const b = withIntercrops(bed([]), [growing("g", "bean", ["0-0"])]);
    expect(withIntercrops(b, b.intercrops!)).toBe(b);
    expect(refitIntercrops(b)).toBe(b);
    const plain = bed([]);
    expect(refitIntercrops(plain)).toBe(plain);
  });
});

describe("the projection never depends on intercrops", () => {
  it("a bed with overlapping intercrops has the same cells and cellsSig as without them", () => {
    const corn = growing("corn", "corn", all9);
    const plain = bed([corn]);
    const mixed = withLayers(plain, [corn], [growing("bean", "bean", all9), growing("pumpkin", "pumpkin", ["0-0", "1-1"])]);
    expect(mixed.cells).toEqual(plain.cells);
    expect(mixed.cellsSig).toBe(plain.cellsSig);
    // Even with no main crop the projection stays empty.
    const alone = withLayers(bed([]), [], [growing("bean", "bean", all9)]);
    expect(alone.cells).toEqual([]);
    expect(alone.cellsSig).toBe(bed([]).cellsSig);
  });

  it("withLayers leaves the intercrops alone when not given; withLayer writes one layer", () => {
    const b = withIntercrops(bed([growing("corn", "corn", ["0-0"])]), [growing("bean", "bean", ["0-0"])]);
    const next = withLayers(b, [growing("corn", "corn", ["0-0", "1-0"])]);
    expect(next.intercrops).toBe(b.intercrops);
    expect(next.cells).toHaveLength(2);
    const ic = withLayer(b, "intercrop", [growing("bean", "bean", ["0-0", "1-0"])]);
    expect(ic.plantings).toBe(b.plantings);
    expect(ic.cells).toBe(b.cells);
    expect(ic.intercrops![0].cells).toEqual(["0-0", "1-0"]);
  });
});
