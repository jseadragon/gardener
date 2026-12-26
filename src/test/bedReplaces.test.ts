/**
 * Bed.replaces (design plant-counts §3.6, Q9): the link a bed made with
 * "Create a new bed with this grid" keeps to the bed it replaces, so the crop
 * rotation follows new → old → older. Sanitising, the chain (cycles, dangling
 * ids, depth cap), the store and merges carrying it, and the rotation rules
 * reading the predecessors' history at bed level only.
 */
import { describe, it, expect, beforeEach } from "vitest";
import plantsData from "@/data/plants.json";
import type { Plant } from "@/types/plant";
import type { Bed, Garden, Planting } from "@/types/garden";
import { useStore } from "@/store";
import { buildExportData } from "@/lib/dataExport";
import { importAllData } from "@/lib/dataImport";
import { EPOCH, mergeGarden, normalizeGardens, sanitizeBedGrid, withPlantings } from "@/lib/plantings";
import { REPLACES_MAX_DEPTH, rotationPredecessors, replacedBy, sanitizeReplaces } from "@/lib/bedReplaces";
import { bedIssues, plantingIssues, type OccupancyCtx } from "@/lib/occupancy";
import { bedRotation, gardenRotation } from "@/lib/rotation";

const plantMap = new Map((plantsData as Plant[]).map((p) => [p.id, p]));
const ctx: OccupancyCtx = { lastFrostDate: "2026-05-15", today: new Date(2026, 5, 1), plantMap, locationLat: 48, gardenCreatedAt: "2024-03-01" };

let n = 0;
const pl = (plantId: string, cells: string[], fields: Partial<Planting>): Planting => ({ id: `p${++n}`, plantId, cells, status: "growing", updatedAt: EPOCH, ...fields });
const cleared = (plantId: string, cells: string[], planted: string, clearedDate: string) =>
  pl(plantId, cells, { status: "cleared", plantedDate: planted, plannedDate: planted, clearedDate });
const planned = (plantId: string, cells: string[], date: string) => pl(plantId, cells, { status: "planned", plannedDate: date });

function bed(id: string, plantings: Planting[] = [], extra: Partial<Bed> = {}): Bed {
  return withPlantings({ id, name: id, x: 0, y: 0, width: 4, height: 2, environmentType: "outdoor_bed", cells: [], plantings: [], ...extra } as Bed, plantings);
}
function garden(beds: Bed[], id = "g"): Garden {
  return { id, name: "Garden", season: "2026", createdAt: "2024-03-01", updatedAt: EPOCH, beds } as Garden;
}

describe("sanitizeReplaces", () => {
  it("keeps a string of 1–64 characters other than the bed's own id", () => {
    expect(sanitizeReplaces("old", "new")).toBe("old");
    expect(sanitizeReplaces("x".repeat(64), "new")).toBe("x".repeat(64));
    for (const bad of ["", "x".repeat(65), 42, null, undefined, {}, ["old"]]) expect(sanitizeReplaces(bad, "new")).toBeUndefined();
    expect(sanitizeReplaces("new", "new")).toBeUndefined();
  });

  it("sanitizeBedGrid drops an invalid link and leaves a valid one (and a bed without one) untouched", () => {
    const ok = { id: "b2", width: 2, height: 2, replaces: "b1" };
    expect(sanitizeBedGrid(ok)).toBe(ok);
    const plain = { id: "b2", width: 2, height: 2 };
    expect(sanitizeBedGrid(plain)).toBe(plain);
    expect(sanitizeBedGrid({ id: "b2", width: 2, height: 2, replaces: "b2" })).not.toHaveProperty("replaces");
    expect(sanitizeBedGrid({ id: "b2", width: 2, height: 2, replaces: "y".repeat(65) })).not.toHaveProperty("replaces");
    expect(sanitizeBedGrid({ id: "b2", width: 2, height: 2, replaces: 7 as unknown as string })).not.toHaveProperty("replaces");
  });
});

describe("rotationPredecessors", () => {
  it("follows the chain nearest first", () => {
    const beds = [bed("a"), bed("b", [], { replaces: "a" }), bed("c", [], { replaces: "b" })];
    expect(rotationPredecessors(beds[2], beds).map((b) => b.id)).toEqual(["b", "a"]);
    expect(rotationPredecessors(beds[1], beds).map((b) => b.id)).toEqual(["a"]);
    expect(rotationPredecessors(beds[0], beds)).toEqual([]);
    expect(replacedBy("a", beds).map((b) => b.id)).toEqual(["b"]);
  });

  it("stops at a deleted bed without an error", () => {
    const beds = [bed("b", [], { replaces: "gone" }), bed("c", [], { replaces: "b" })];
    expect(rotationPredecessors(beds[1], beds).map((b) => b.id)).toEqual(["b"]);
    expect(rotationPredecessors(beds[0], beds)).toEqual([]);
  });

  it("stops at a cycle and at a self link", () => {
    const beds = [bed("a", [], { replaces: "c" }), bed("b", [], { replaces: "a" }), bed("c", [], { replaces: "b" })];
    expect(rotationPredecessors(beds[2], beds).map((b) => b.id)).toEqual(["b", "a"]);
    const self = [bed("s", [], { replaces: "s" })];
    expect(rotationPredecessors(self[0], self)).toEqual([]);
  });

  it("follows at most REPLACES_MAX_DEPTH beds", () => {
    const beds = Array.from({ length: 15 }, (_, i) => bed(`b${i}`, [], i > 0 ? { replaces: `b${i - 1}` } : {}));
    const chain = rotationPredecessors(beds[14], beds);
    expect(chain).toHaveLength(REPLACES_MAX_DEPTH);
    expect(chain[0].id).toBe("b13");
    expect(chain[REPLACES_MAX_DEPTH - 1].id).toBe("b4");
  });

  it("is memoised per bed list and shares one empty array", () => {
    const beds = [bed("a"), bed("b", [], { replaces: "a" })];
    expect(rotationPredecessors(beds[1], beds)).toBe(rotationPredecessors(beds[1], beds));
    expect(rotationPredecessors(beds[0], beds)).toBe(rotationPredecessors(bed("x"), []));
  });
});

describe("Bed.replaces in the store and the merges", () => {
  beforeEach(() => useStore.setState({ gardens: [garden([bed("old", [cleared("tomato", ["0-0"], "2025-05-01", "2025-09-30")])])], activeGardenId: "g", seasonArchives: [] }));
  const beds = () => useStore.getState().gardens[0].beds;

  it("addBed carries a valid link and drops an invalid one; updateBed never changes it", () => {
    const id = useStore.getState().addBed("g", { name: "New", x: 0, y: 1, width: 2, height: 2, environmentType: "outdoor_bed", replaces: "old" })!;
    expect(beds().find((b) => b.id === id)!.replaces).toBe("old");
    useStore.getState().updateBed("g", id, { name: "Renamed", replaces: "other" } as Partial<Bed>);
    expect(beds().find((b) => b.id === id)).toMatchObject({ name: "Renamed", replaces: "old" });
    const bad = useStore.getState().addBed("g", { name: "Bad", x: 0, y: 2, width: 2, height: 2, environmentType: "outdoor_bed", replaces: "z".repeat(65) })!;
    expect(beds().find((b) => b.id === bad)).not.toHaveProperty("replaces");
  });

  it("duplicateBed replaces nothing; duplicateGarden points the links at its own copies", () => {
    const id = useStore.getState().addBed("g", { name: "New", x: 0, y: 1, width: 2, height: 2, environmentType: "outdoor_bed", replaces: "old" })!;
    useStore.getState().duplicateBed("g", id);
    expect(beds()[2].name).toBe("New (copy)");
    expect(beds()[2]).not.toHaveProperty("replaces");
    useStore.getState().duplicateGarden("g");
    const copy = useStore.getState().gardens[1];
    const [oldCopy, newCopy] = copy.beds;
    expect(newCopy.replaces).toBe(oldCopy.id);
    expect(oldCopy).not.toHaveProperty("replaces");
  });

  it("normalizeGardens drops invalid links and keeps valid and dangling ones", () => {
    const { gardens } = normalizeGardens([garden([
      bed("a"), bed("b", [], { replaces: "a" }), bed("c", [], { replaces: "c" }), bed("d", [], { replaces: "x".repeat(99) }), bed("e", [], { replaces: "gone" }),
    ])], []);
    expect(gardens[0].beds.map((b) => b.replaces)).toEqual([undefined, "a", undefined, undefined, "gone"]);
  });

  it("mergeGarden keeps the link of a bed on either side", () => {
    const local = garden([bed("a"), bed("b", [], { replaces: "a" })]);
    const remote = garden([bed("a"), bed("c", [], { replaces: "a" })]);
    const merged = mergeGarden(local, remote);
    expect(merged.beds.map((b) => [b.id, b.replaces])).toEqual([["a", undefined], ["b", "a"], ["c", "a"]]);
    expect(mergeGarden(remote, local).beds.find((b) => b.id === "b")!.replaces).toBe("a");
  });

  it("a backup import keeps valid links and drops invalid ones", async () => {
    const file = buildExportData();
    file.data.gardens = [garden([bed("a"), bed("b", [], { replaces: "a" }), bed("c", [], { replaces: "c" })])];
    await importAllData(JSON.parse(JSON.stringify(file)), "overwrite");
    expect(beds().map((b) => b.replaces)).toEqual([undefined, "a", undefined]);
  });
});

describe("rotation across a replacement", () => {
  // The old bed grew tomatoes last season; the new bed (another grid) plans peppers, the same family.
  const old = () => bed("old", [cleared("tomato", ["0-0", "1-0"], "2025-05-20", "2025-09-30")]);
  const replacing = (extra: Partial<Bed> = {}) => bed("new", [planned("pepper", ["2-1"], "2026-06-10")], { replaces: "old", cellSizeCm: 20, ...extra });

  it("a same-family warning on the new bed because of the old bed's crop, at bed level", () => {
    const beds = [old(), replacing()];
    const history = rotationPredecessors(beds[1], beds);
    const issues = plantingIssues(beds[1], beds[1].plantings[0], ctx, undefined, history);
    const hit = issues.find((i) => i.type === "rotationSameFamily");
    expect(hit).toMatchObject({ messageKey: "validation.rotationSameFamily_bed", otherId: beds[0].plantings[0].id, cells: undefined });
    expect(bedIssues(beds[1], ctx, undefined, history).get(beds[1].plantings[0].id)?.some((i) => i.type === "rotationSameFamily")).toBe(true);
    // Without the history: nothing.
    expect(plantingIssues(beds[1], beds[1].plantings[0], ctx).some((i) => i.type === "rotationSameFamily")).toBe(false);
  });

  it("bedRotation reads the chain: last season, status, the conflict pair and the link back", () => {
    const beds = [bed("older", [cleared("cabbage", ["0-0"], "2024-04-15", "2024-08-30")]), { ...old(), replaces: "older" }, replacing()];
    const r = bedRotation(beds[2], ctx, beds);
    expect(r.last.families.map((f) => f.family)).toEqual(["solanaceae"]);
    expect(r.status).toBe("conflict");
    expect(r.conflicts[0]).toMatchObject({ plantId: "pepper", otherPlantId: "tomato", otherSeason: 2025 });
    expect(r.continues?.id).toBe("old");
    // The new bed is listed in the garden's rotation because of its predecessors.
    expect(gardenRotation(garden(beds), ctx).map((x) => x.bed.id)).toContain("new");
  });

  it("a predecessor's same-family intercrop from last season counts for the new bed", () => {
    const tomatoIc = cleared("tomato", ["1-1"], "2025-05-20", "2025-09-30");
    const beds = [bed("old", [cleared("lettuce", ["0-0", "1-1"], "2025-04-10", "2025-06-30")], { intercrops: [tomatoIc] }), replacing()];
    const history = rotationPredecessors(beds[1], beds);
    const hit = plantingIssues(beds[1], beds[1].plantings[0], ctx, undefined, history).find((i) => i.type === "rotationSameFamily");
    expect(hit).toMatchObject({ messageKey: "validation.rotationSameFamily_bed", otherId: tomatoIc.id });
    const r = bedRotation(beds[1], ctx, beds);
    expect(r.status).toBe("conflict");
    expect(r.conflicts[0]).toMatchObject({ plantId: "pepper", otherPlantId: "tomato", otherSeason: 2025 });
  });

  it("heavy feeder after heavy feeders (rotationOrder) through the history only", () => {
    // Zucchini (cucurbits) in the old bed last season; the new bed plans tomatoes: both heavy feeders, other families.
    const beds = [bed("old", [cleared("zucchini", ["0-0", "1-0"], "2025-05-20", "2025-09-30")]), bed("new", [planned("tomato", ["2-1"], "2026-06-10")], { replaces: "old", cellSizeCm: 20 })];
    const p = beds[1].plantings[0];
    const withHistory = plantingIssues(beds[1], p, ctx, undefined, rotationPredecessors(beds[1], beds));
    expect(withHistory.filter((i) => i.type === "rotationOrder")).toHaveLength(1);
    expect(withHistory.some((i) => i.type === "rotationSameFamily")).toBe(false);
    expect(plantingIssues(beds[1], p, ctx).some((i) => i.type === "rotationOrder")).toBe(false);
  });

  it("the bed's own same-family crop in the same key wins: a cell-level warning about its own planting", () => {
    const own = cleared("tomato", ["2-1"], "2025-05-20", "2025-09-30");
    const beds = [old(), bed("new", [own, planned("pepper", ["2-1"], "2026-06-10")], { replaces: "old", cellSizeCm: 20 })];
    const issues = plantingIssues(beds[1], beds[1].plantings[1], ctx, undefined, rotationPredecessors(beds[1], beds));
    const same = issues.filter((i) => i.type === "rotationSameFamily");
    expect(same).toHaveLength(1);
    expect(same[0]).toMatchObject({ messageKey: "validation.rotationSameFamily", otherId: own.id, cells: ["2-1"] });
  });

  it("perennials of a predecessor count for the note", () => {
    const beds = [bed("old", [pl("asparagus", ["0-0"], { plantedDate: "2024-04-01", plannedDate: "2024-04-01" })]), replacing()];
    expect(bedRotation(beds[1], ctx, beds).hasPerennials).toBe(true);
    expect(bedRotation(beds[1], ctx).hasPerennials).toBe(false);
  });

  it("the per-cell rules stay inside the bed: no family break from another grid's keys", () => {
    // Potato in the old bed two seasons ago, same key: the break rule does not cross beds.
    const beds = [bed("old", [cleared("potato", ["2-1"], "2024-04-20", "2024-08-20")]), replacing()];
    const issues = plantingIssues(beds[1], beds[1].plantings[0], ctx, undefined, rotationPredecessors(beds[1], beds));
    expect(issues.some((i) => i.type === "rotationBreak")).toBe(false);
    // The same crop in the new bed's own key would be one.
    const own = bed("new", [cleared("potato", ["2-1"], "2024-04-20", "2024-08-20"), planned("pepper", ["2-1"], "2026-06-10")]);
    expect(plantingIssues(own, own.plantings[1], ctx).some((i) => i.type === "rotationBreak")).toBe(true);
  });

  it("a dangling link reads like no link; beds without one are unchanged", () => {
    const lone = replacing({ replaces: "gone" });
    const beds = [lone];
    expect(bedRotation(lone, ctx, beds)).toEqual({ ...bedRotation(lone, ctx), continues: null });
    const g = garden([old(), bed("other", [planned("pepper", ["0-0"], "2026-06-10")])]);
    expect(gardenRotation(g, ctx)).toEqual(g.beds.map((b) => bedRotation(b, ctx)).filter((r) => r.last.families.length + r.current.families.length + r.next.families.length > 0));
  });
});
