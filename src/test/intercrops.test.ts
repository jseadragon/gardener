/**
 * Intercropping PR 4a, model and safety (docs/design/intercropping.md §3, §5,
 * §10, §11, §13): sanitising, the two-pass id dedupe and the load-time check,
 * merge unions, the adopt union for snapshots of older writers (caps), the
 * store actions with layer dispatch, duplicates, the grid rule and the free-bed
 * budget. Older builds are simulated with what `main` does to an unknown bed field.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import type { Bed, Garden, Planting } from "@/types/garden";
import { useStore } from "@/store";
import {
  dedupeIds, fitToBed, handOverCells, hasDuplicatePlantingIds, importedBedIntercrops, LIMITS, mergeGarden, mergeGardenStates, normalizeGardens, repairDuplicateIds,
  resolveDoubleClaims, withPlantings,
} from "@/lib/plantings";
import { bedIntercrops, withIntercrops } from "@/lib/layers";
import { applySnapshot, buildPayload, unionIntercrops, writerKnowsIntercrops } from "@/hooks/useBackendSync";
import { freeBedBytes, freeProjectionBytes, GRID_LIMITS } from "@/lib/plantCounts";
import { rectKeys, FREE_PLANTING_KEYS } from "@/lib/freeBeds";
import { onFreeBedNotice, type FreeBedNotice } from "@/store/freeBedNotices";
import { checkInvariants, clone } from "./plantingsFixtures";

const T1 = "2026-05-01T10:00:00.000Z";
const T2 = "2026-05-02T10:00:00.000Z";
const T3 = "2026-05-03T10:00:00.000Z";
const all9 = ["0-0", "1-0", "2-0", "0-1", "1-1", "2-1", "0-2", "1-2", "2-2"];

const growing = (id: string, plantId: string, cells: string[], over: Partial<Planting> = {}): Planting => ({
  id, plantId, cells, status: "growing", plantedDate: "2026-05-01", plannedDate: "2026-05-01", updatedAt: T1, ...over,
});
const planned = (id: string, plantId: string, cells: string[], over: Partial<Planting> = {}): Planting => ({
  id, plantId, cells, status: "planned", plannedDate: "2026-06-01", updatedAt: T1, ...over,
});
const cleared = (id: string, plantId: string, cells: string[], clearedDate: string, over: Partial<Planting> = {}): Planting =>
  growing(id, plantId, cells, { status: "cleared", clearedDate, ...over });

function bed(id: string, plantings: Planting[], intercrops?: Planting[], over: Partial<Bed> = {}): Bed {
  const b = withPlantings({ id, name: id, x: 0, y: 0, width: 3, height: 3, environmentType: "outdoor_bed", cells: [], plantings: [], ...over }, plantings);
  return intercrops ? withIntercrops(b, intercrops) : b;
}
const garden = (id: string, beds: Bed[]): Garden => ({ id, name: id, season: "2026", beds, createdAt: T1, updatedAt: T1 });
/** The three sisters: corn main, beans and pumpkin as intercrops on all nine cells. */
const sisters = (id = "b1") => bed(id, [growing("corn", "corn", all9)], [growing("bean", "bean", all9), growing("pumpkin", "pumpkin", all9)]);
const ids = (list: Planting[] | undefined) => (list ?? []).map((p) => p.id);
const allIds = (gardens: Garden[]) => gardens.flatMap((g) => g.beds.flatMap((b) => [...ids(b.plantings), ...ids(b.intercrops)]));
const sortedIc = (b: Bed) => [...bedIntercrops(b)].sort((x, y) => x.id.localeCompare(y.id));

// --- older builds (today's `main`): what they do to an unknown bed field ---------------------

/** main's merge keeps its own copy of an unknown bed field and drops the remote one (§0). */
function olderMerge(local: Garden, remote: Garden): Garden {
  const merged = mergeGarden(local, remote);
  return {
    ...merged,
    beds: merged.beds.map((b) => {
      const own = local.beds.find((x) => x.id === b.id);
      if (!own) return b;
      const out: Bed = { ...b };
      if (own.intercrops) out.intercrops = own.intercrops;
      else delete out.intercrops;
      return out;
    }),
  };
}
/** main's duplicateBed: fresh ids for plantings, every other field JSON-cloned (intercrops with their ids). */
function olderDuplicateBed(g: Garden, bedId: string, newId: string): Garden {
  const source = g.beds.find((b) => b.id === bedId)!;
  const copy: Bed = { ...clone(source), id: newId, plantings: source.plantings.filter((p) => p.status !== "cleared").map((p, i) => ({ ...p, id: `${p.id}-copy${i}` })) };
  return { ...g, beds: [...g.beds, withPlantings(copy, copy.plantings)] };
}
/** main's updateBed resize: fitToBed on plantings only; intercrops keep their keys. */
function olderResize(g: Garden, bedId: string, width: number): Garden {
  return { ...g, beds: g.beds.map((b) => (b.id === bedId ? withPlantings({ ...b, width }, b.plantings.map((p) => ({ ...p, cells: p.cells.filter((k) => Number(k.split("-")[0]) < width) })).filter((p) => p.cells.length > 0)) : b)) };
}

// --- sanitising --------------------------------------------------------------------------

describe("sanitising intercrops (§10)", () => {
  it("hostile input: an object, non-records, keys outside, prototype keys, stray grownAs, ids of main plantings", () => {
    const raw = {
      ...bed("b1", [growing("corn", "corn", all9)]),
      intercrops: [
        null, 7, "x",
        { ...growing("corn", "bean", ["0-0", "1-1", "9-9", "bad"]), grownAs: "free" },
        JSON.parse('{"__proto__":{"polluted":1},"id":"p2","plantId":"pumpkin","cells":["2-2"],"status":"growing","updatedAt":"2026-05-01T10:00:00.000Z"}'),
        growing("off", "bean", ["7-7"]),
      ],
    };
    const g = normalizeGardens([garden("g1", [raw as unknown as Bed, { ...bed("b2", []), intercrops: { a: 1 } } as unknown as Bed])], []).gardens[0];
    const [b1, b2] = g.beds;
    // The main planting keeps its id; the intercrop with the same id is renamed (pass 2).
    expect(ids(b1.plantings)).toEqual(["corn"]);
    expect(b1.intercrops!.map((p) => [p.id, p.plantId, p.cells])).toEqual([["corn~b1", "bean", ["0-0", "1-1"]], ["p2", "pumpkin", ["2-2"]]]);
    expect(b1.intercrops![0].grownAs).toBeUndefined();
    expect(Object.prototype.hasOwnProperty.call(b1.intercrops![1], "__proto__")).toBe(false);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect("intercrops" in b2).toBe(false);
    // Idempotent; the projection is the main layer's.
    expect(normalizeGardens([g], []).gardens[0]).toEqual(g);
    checkInvariants([g]);
  });

  it("a huge array is capped at 500 (oldest history first) and an empty one deleted", () => {
    const history = Array.from({ length: 700 }, (_, i) => cleared(`h${i}`, "bean", ["0-0"], `2${String(i).padStart(3, "0")}-01-01`));
    const raw = [garden("g1", [{ ...bed("b1", []), intercrops: [...history, growing("live", "bean", ["0-0"])] }, { ...bed("b2", []), intercrops: [] }])];
    const g = normalizeGardens(raw, []).gardens[0];
    expect(g.beds[0].intercrops).toHaveLength(LIMITS.intercropsPerBed);
    expect(ids(g.beds[0].intercrops)).toContain("live");
    expect(ids(g.beds[0].intercrops)).not.toContain("h0");
    expect(ids(g.beds[0].intercrops)).toContain("h699");
    expect("intercrops" in g.beds[1]).toBe(false);
  });

  it("classic data without intercrops normalises exactly as before (no field appears)", () => {
    const g = normalizeGardens([garden("g1", [bed("b1", [growing("corn", "corn", all9)])])], []).gardens;
    expect("intercrops" in g[0].beds[0]).toBe(false);
  });
});

// --- dedupe --------------------------------------------------------------------------------

describe("dedupeIds over both layers (§3.3)", () => {
  const dupMain = () => [garden("g1", [bed("b1", [growing("x", "corn", ["0-0"])]), bed("b2", [growing("x", "corn", ["0-0"])])])];

  it("pass one is unchanged: duplicate main ids get the same new ids with and without intercrops", () => {
    const without = dedupeIds(dupMain());
    const withIc = dupMain();
    withIc[0].beds[0] = withIntercrops(withIc[0].beds[0], [growing("x", "bean", ["0-0"]), growing("x~b2", "bean", ["1-1"])]);
    const result = dedupeIds(withIc);
    expect(result.map((g) => g.beds.map((b) => ids(b.plantings)))).toEqual(without.map((g) => g.beds.map((b) => ids(b.plantings))));
    expect(ids(result[0].beds[1].plantings)).toEqual(["x~b2"]);
    // Intercrops colliding with a main id are renamed, never the main planting.
    // "x~b2" is b2's renamed main id by then, so the intercrop with that id is renamed as well.
    expect(ids(result[0].beds[0].intercrops)).toEqual(["x~b1", "x~b2~b1"]);
    expect(new Set(allIds(result)).size).toBe(allIds(result).length);
  });

  it("is deterministic: the same on repeated runs, at load (repairDuplicateIds) and at normalise", () => {
    const state = dupMain();
    state[0].beds[1] = withIntercrops(state[0].beds[1], [growing("x", "bean", ["0-0"]), growing("y", "bean", ["0-0"]), growing("y", "pumpkin", ["1-1"])]);
    const once = dedupeIds(clone(state));
    expect(dedupeIds(clone(state))).toEqual(once);
    expect(dedupeIds(once)).toEqual(once);
    expect(allIds(repairDuplicateIds(clone(state))!)).toEqual(allIds(once));
    expect(allIds(normalizeGardens(clone(state), []).gardens)).toEqual(allIds(once));
  });

  it("the load-time check: a linear scan finds duplicates; none → null; renamed main ids re-derive the projection", () => {
    expect(hasDuplicatePlantingIds([garden("g1", [sisters()])])).toBe(false);
    expect(repairDuplicateIds([garden("g1", [sisters()])])).toBeNull();
    expect(hasDuplicatePlantingIds("x")).toBe(false);
    expect(hasDuplicatePlantingIds([{ beds: [null, { plantings: "x", intercrops: [null, { id: "a" }, { id: "a" }] }] }])).toBe(true);
    const fixed = repairDuplicateIds(dupMain())!;
    checkInvariants(fixed);
    // Non-record gardens and gardens without a beds array pass through unchanged, in place.
    const odd = { id: "odd", beds: "x" };
    const mixed = repairDuplicateIds([null, odd, ...dupMain(), 7]) as unknown[];
    expect(mixed[0]).toBeNull();
    expect(mixed[1]).toBe(odd);
    expect(mixed[3]).toBe(7);
    expect(ids((mixed[2] as Garden).beds[1].plantings)).toEqual(["x~b2"]);
    expect(fixed[0].beds[1].cells[0].plantingId).toBe("x~b2");
  });
});

// --- merge -----------------------------------------------------------------------------------

describe("mergeGarden unions intercrops (§5.2)", () => {
  it("by id, the newer copy wins, dismissed tasks unioned, no claim resolution, fitted to the merged bed", () => {
    const local = garden("g1", [bed("b1", [growing("corn", "corn", all9)], [growing("bean", "bean", all9, { notes: "local", dismissedTasks: ["water:1"] })])]);
    const remote = garden("g1", [bed("b1", [growing("corn", "corn", all9)], [
      growing("bean", "bean", all9, { notes: "remote", updatedAt: T2, dismissedTasks: ["harvest:0"] }),
      growing("pumpkin", "pumpkin", [...all9, "5-5"]),
    ])]);
    const merged = mergeGarden(local, remote).beds[0];
    expect(merged.intercrops!.map((p) => [p.id, p.notes, p.cells.length])).toEqual([["bean", "remote", 9], ["pumpkin", undefined, 9]]);
    expect(merged.intercrops![0].dismissedTasks).toEqual(["harvest:0", "water:1"]);
    expect(merged.cells).toEqual(local.beds[0].cells);
  });

  it("both directions and a relay A→B→A give the same gardens", () => {
    const a = [garden("g1", [bed("b1", [growing("corn", "corn", all9)], [growing("bean", "bean", all9, { updatedAt: T2 }), growing("a-only", "squash", ["0-0"])])])];
    const b = [garden("g1", [bed("b1", [growing("corn", "corn", all9)], [growing("bean", "bean", all9, { notes: "older", updatedAt: T1 }), growing("b-only", "pumpkin", ["1-1"])])])];
    const ab = mergeGardenStates({ gardens: clone(a), archives: [] }, { gardens: clone(b) }).gardens;
    const ba = mergeGardenStates({ gardens: clone(b), archives: [] }, { gardens: clone(a) }).gardens;
    expect(sortedIc(ab[0].beds[0])).toEqual(sortedIc(ba[0].beds[0]));
    expect(ids(ab[0].beds[0].intercrops)).toEqual(["bean", "a-only", "b-only"]);
    const relay = mergeGardenStates({ gardens: clone(a), archives: [] }, { gardens: ba }).gardens;
    expect(relay).toEqual(ab);
  });

  it("the grid rule converts intercrops like main plantings (size race) and stamps cleared ones on a layout switch", () => {
    // Local: classic 30 cm, untouched. Remote: the same bed switched to 15 cm squares later (grid stamp wins).
    const base = bed("b1", [], [growing("bean", "bean", ["0-0"]), cleared("old", "bean", ["1-1"], "2025-09-01")], { width: 2, height: 2 });
    // The intercrops exist only locally (added before the remote's switch reached this device).
    const remoteBed: Bed = { ...clone(base), layout: "squares", cellSizeCm: 15, width: 4, height: 4, gridUpdatedAt: T3 };
    delete remoteBed.intercrops;
    const merged = mergeGarden(garden("g1", [base]), garden("g1", [remoteBed]), Date.now(), 30).beds[0];
    expect(merged.layout).toBe("squares");
    const bean = merged.intercrops!.find((p) => p.id === "bean")!;
    // Only on the older side: converted once by overlap, 1 cell of 30 cm = 4 of 15 cm, its plant number kept.
    expect(bean.cells.sort()).toEqual(["0-0", "0-1", "1-0", "1-1"]);
    expect(bean.count).toMatchObject({ plants: 1, cells: 4 });
    expect(merged.intercrops!.find((p) => p.id === "old")!.grownAs).toBe("grid");
  });
});

// --- sync: caps and the adopt union ----------------------------------------------------------

describe("sync with older writers (§5.2)", () => {
  beforeEach(() => useStore.setState({ gardens: [], seasonArchives: [], lastSyncedAt: null }));

  it("the payload declares caps; only an array including \"intercrops\" counts as an aware writer", () => {
    expect(buildPayload().caps).toEqual(["intercrops"]);
    expect(writerKnowsIntercrops({ caps: ["intercrops"] })).toBe(true);
    expect(writerKnowsIntercrops({ caps: ["x", "intercrops"] })).toBe(true);
    for (const caps of [undefined, null, "intercrops", { intercrops: true }, ["x"], [["intercrops"]], 1]) {
      expect(writerKnowsIntercrops({ caps })).toBe(false);
    }
  });

  it("A adds, older B merges and pushes without caps, A adopts: the intercrop is kept and must be pushed", () => {
    const a = normalizeGardens([garden("g1", [sisters()])], []).gardens;
    const bBefore = normalizeGardens([garden("g1", [bed("b1", [growing("corn", "corn", all9)])])], []).gardens;
    const bEdited = { ...bBefore[0], name: "renamed on B" };
    const bSnapshot = olderMerge(bEdited, a[0]);
    expect(bSnapshot.beds[0].intercrops).toBeUndefined();
    useStore.setState({ gardens: clone(a) });
    const r = applySnapshot({ gardens: [bSnapshot], seasonArchives: [] }, "adopt");
    expect(r.restored).toBe(true);
    const st = useStore.getState().gardens;
    expect(st[0].name).toBe("renamed on B");
    expect(ids(st[0].beds[0].intercrops)).toEqual(["bean", "pumpkin"]);
    checkInvariants(st);
  });

  it("the same snapshot with caps from a new device C that deleted the intercrop: deleted", () => {
    const a = normalizeGardens([garden("g1", [sisters()])], []).gardens;
    const c = clone(a);
    c[0].beds[0] = withIntercrops(c[0].beds[0], c[0].beds[0].intercrops!.filter((p) => p.id !== "bean"));
    useStore.setState({ gardens: clone(a) });
    expect(applySnapshot({ gardens: c, seasonArchives: [], caps: ["intercrops"] }, "adopt").restored).toBe(false);
    expect(ids(useStore.getState().gardens[0].beds[0].intercrops)).toEqual(["pumpkin"]);
  });

  it("hostile caps count as an older writer and lead to the union", () => {
    const a = normalizeGardens([garden("g1", [sisters()])], []).gardens;
    const plain = normalizeGardens([garden("g1", [bed("b1", [growing("corn", "corn", all9)])])], []).gardens;
    for (const caps of ["intercrops", { 0: "intercrops" }, ["x"]]) {
      useStore.setState({ gardens: clone(a) });
      expect(applySnapshot({ gardens: clone(plain), caps }, "adopt").restored).toBe(true);
      expect(ids(useStore.getState().gardens[0].beds[0].intercrops)).toEqual(["bean", "pumpkin"]);
    }
  });

  it("an adopt that restores nothing reports restored: false; beds only on the remote side and deleted beds adopt as today", () => {
    const a = normalizeGardens([garden("g1", [sisters(), bed("b2", [])])], []).gardens;
    useStore.setState({ gardens: clone(a) });
    // Older B carries the same intercrops (it never touched them) and has deleted b2.
    const remote = clone(a);
    remote[0].beds = [remote[0].beds[0], bed("b3", [])];
    expect(applySnapshot({ gardens: remote }, "adopt").restored).toBe(false);
    expect(useStore.getState().gardens[0].beds.map((b) => b.id)).toEqual(["b1", "b3"]);
    // Without any local intercrops the adopt is the plain one.
    useStore.setState({ gardens: normalizeGardens([garden("g1", [bed("b1", [])])], []).gardens });
    expect(applySnapshot({ gardens: clone(remote) }, "adopt").restored).toBe(false);
    expect(useStore.getState().gardens).toEqual(normalizeGardens(clone(remote), []).gardens);
  });

  it("the union is capped at 500 (oldest history first), fitted to the adopted bed and deduped", () => {
    const hist = (prefix: string, year: number) => Array.from({ length: 400 }, (_, i) => cleared(`${prefix}${i}`, "bean", ["0-0"], `${year}-01-${String((i % 28) + 1).padStart(2, "0")}`));
    const local = [garden("g1", [bed("b1", [growing("corn", "corn", ["0-0"])], [...hist("l", 2020), growing("wide", "bean", ["0-0", "2-2"])], { width: 3, height: 3 })])];
    // The remote bed is smaller and has an intercrop whose id is the local main planting's.
    const remote = [garden("g1", [bed("b1", [growing("corn", "corn", ["0-0"])], [...hist("r", 2010), growing("corn", "squash", ["0-0"])], { width: 2, height: 2 })])];
    const union = unionIntercrops(normalizeGardens(remote, []).gardens, normalizeGardens(local, []).gardens);
    expect(union.restored).toBe(true);
    const b = union.gardens[0].beds[0];
    expect(b.intercrops).toHaveLength(LIMITS.intercropsPerBed);
    // 802 → 500: the 302 oldest cleared ones go, all from the remote's 2010.
    expect(ids(b.intercrops).filter((id) => /^r\d/.test(id))).toHaveLength(98);
    expect(ids(b.intercrops).filter((id) => /^l\d/.test(id))).toHaveLength(400);
    expect(b.intercrops!.find((p) => p.id === "wide")!.cells).toEqual(["0-0"]);
    expect(ids(b.plantings)).toEqual(["corn"]);
    expect(ids(b.intercrops)).toContain("corn~b1");
    expect(new Set(allIds(union.gardens)).size).toBe(allIds(union.gardens).length);
  });
});

// --- older builds -----------------------------------------------------------------------------

describe("older builds keep every intercrop (§5.1)", () => {
  it("normalise, resize, duplicateBed and merge in an older build: nothing lost; duplicates repaired at load", () => {
    let g = normalizeGardens([garden("g1", [sisters()])], []).gardens[0];
    // Normalise: unknown bed fields survive (raw load does not even normalise).
    g = normalizeGardens(clone([g]), []).gardens[0];
    expect(ids(g.beds[0].intercrops)).toEqual(["bean", "pumpkin"]);
    // Older resize to 2 columns: intercrop keys outside stay until a new-build write or normalise.
    const resized = olderResize(g, "b1", 2);
    expect(resized.beds[0].intercrops![0].cells).toHaveLength(9);
    expect(normalizeGardens([resized], []).gardens[0].beds[0].intercrops![0].cells).toHaveLength(6);
    // Older duplicateBed copies the intercrops with their ids.
    const dup = olderDuplicateBed(g, "b1", "b9");
    expect(hasDuplicatePlantingIds([dup])).toBe(true);
    const fixed = repairDuplicateIds([dup])!;
    expect(ids(fixed[0].beds[0].intercrops)).toEqual(["bean", "pumpkin"]);
    expect(ids(fixed[0].beds[1].intercrops)).toEqual(["bean~b9", "pumpkin~b9"]);
    expect(new Set(allIds(fixed)).size).toBe(allIds(fixed).length);
    // Older merge with a remote that has no intercrops keeps its own.
    const merged = olderMerge(g, normalizeGardens([garden("g1", [bed("b1", [growing("corn", "corn", all9)])])], []).gardens[0]);
    expect(ids(merged.beds[0].intercrops)).toEqual(["bean", "pumpkin"]);
    // Older auto-fill (cells handed over) and undo (plantings replaced) spread the bed: intercrops stay.
    const filled = handOverCells(g, g.beds[0], [{ cellX: 0, cellY: 0, plantId: "lettuce" }], T3);
    expect(filled.intercrops).toBe(g.beds[0].intercrops);
    const undone = withPlantings(filled, resolveDoubleClaims(fitToBed(filled, g.beds[0].plantings)));
    expect(undone.intercrops).toBe(g.beds[0].intercrops);
  });

  it("a same-version load repairs duplicate ids before anything reads them", async () => {
    const g = normalizeGardens([garden("g1", [sisters()])], []).gardens[0];
    const dup = olderDuplicateBed(g, "b1", "b9");
    localStorage.setItem("gardener-storage", JSON.stringify({ state: { gardens: [dup] }, version: useStore.persist.getOptions().version }));
    await useStore.persist.rehydrate();
    const st = useStore.getState().gardens;
    expect(new Set(allIds(st)).size).toBe(allIds(st).length);
    expect(ids(st[0].beds[1].intercrops)).toEqual(["bean~b9", "pumpkin~b9"]);
    localStorage.removeItem("gardener-storage");
  });
});

// --- the store --------------------------------------------------------------------------------

describe("store actions on the intercrop layer (§4)", () => {
  const notices: FreeBedNotice[] = [];
  let off = () => {};
  beforeEach(() => {
    notices.length = 0;
    off = onFreeBedNotice((n) => notices.push(n));
  });
  afterEach(() => off());

  const seed = (beds: Bed[], more: Garden[] = []) => useStore.setState({ gardens: [garden("g1", beds), ...more], activeGardenId: "g1", gridCellSizeCm: 30, customPlants: [], seasonArchives: [] });
  const stored = (id = "b1") => useStore.getState().gardens[0].beds.find((b) => b.id === id)!;
  const s = () => useStore.getState();

  it("addIntercrop: a plan or a growing crop on top of the main crop; cells unchanged; the limits refuse", () => {
    seed([bed("b1", [growing("corn", "corn", all9)], undefined, { paths: ["2-2"] })]);
    const before = stored();
    const plan = s().addIntercrop("g1", "b1", { plantId: "bean", cells: [...all9, "9-9"], plannedDate: "2026-06-01", notes: "pole", method: "direct" });
    expect(plan).not.toBeNull();
    expect(stored().intercrops![0]).toMatchObject({ id: plan, status: "planned", plannedDate: "2026-06-01", notes: "pole", method: "direct" });
    expect(stored().intercrops![0].cells).toEqual(all9.filter((k) => k !== "2-2"));
    expect(stored().plantings).toBe(before.plantings);
    expect(stored().cells).toBe(before.cells);
    const g1 = s().addIntercrop("g1", "b1", { plantId: "pumpkin", cells: ["0-0"], plantedDate: "2026-05-10" });
    expect(stored().intercrops!.find((p) => p.id === g1)).toMatchObject({ status: "growing", plantedDate: "2026-05-10", plannedDate: "2026-05-10" });
    expect(s().addIntercrop("g1", "b1", { plantId: "squash", cells: ["0-0"] })).not.toBeNull();
    expect(s().addIntercrop("g1", "b1", { plantId: "radish", cells: ["0-0", "1-1"] })).not.toBeNull();
    // A fourth growing intercrop on 0-0 is refused; a plan there is not.
    const full = stored();
    expect(s().addIntercrop("g1", "b1", { plantId: "lettuce", cells: ["1-1", "0-0"] })).toBeNull();
    expect(stored()).toBe(full);
    expect(s().addIntercrop("g1", "b1", { plantId: "lettuce", cells: ["0-0"], plannedDate: "2027-04-01" })).not.toBeNull();
    // Invalid input.
    expect(s().addIntercrop("g1", "b1", { plantId: "", cells: ["1-1"] })).toBeNull();
    expect(s().addIntercrop("g1", "b1", { plantId: "bean", cells: ["1-1"], plannedDate: "soon" })).toBeNull();
    expect(s().addIntercrop("g1", "b1", { plantId: "bean", cells: ["1-1"], plantedDate: "2026-02-30" })).toBeNull();
    expect(s().addIntercrop("g1", "b1", { plantId: "bean", cells: ["2-2", "7-7"] })).toBeNull();
    expect(s().addIntercrop("g1", "nope", { plantId: "bean", cells: ["1-1"] })).toBeNull();
    checkInvariants(s().gardens);
  });

  it("addIntercrop refuses a full layer and more than FREE_PLANTING_KEYS keys in a free bed", () => {
    const history = Array.from({ length: LIMITS.intercropsPerBed }, (_, i) => cleared(`h${i}`, "bean", ["0-0"], "2025-09-01"));
    seed([bed("b1", [], history), bed("f", [], undefined, { layout: "free", cellSizeCm: 10, width: 40, height: 50 })]);
    expect(s().addIntercrop("g1", "b1", { plantId: "bean", cells: ["0-0"] })).toBeNull();
    expect(s().addIntercrop("g1", "f", { plantId: "bean", cells: rectKeys({ x: 0, y: 0, w: 40, h: 26 }) })).toBeNull();
    expect(s().addIntercrop("g1", "f", { plantId: "bean", cells: rectKeys({ x: 0, y: 0, w: 32, h: 32 }) })).not.toBeNull();
    expect(stored("f").intercrops![0].cells).toHaveLength(FREE_PLANTING_KEYS);
  });

  it("promote, postpone, skip and turn into plan act on the intercrop's layer; promote never clears anything", () => {
    seed([bed("b1", [growing("corn", "corn", all9)], [
      planned("bean", "bean", all9),
      growing("pumpkin", "pumpkin", ["0-0"]),
      planned("late", "squash", ["1-1"]),
      planned("skip", "radish", ["2-2"]),
      growing("ahead", "lettuce", ["2-1"], { plantedDate: "2099-04-01", plannedDate: "2099-04-01" }),
    ])]);
    const main = stored().plantings;
    const id = s().promotePlanting("g1", "b1", "bean", "2026-05-20");
    expect(id).toBe("bean");
    const b = stored();
    expect(b.plantings).toBe(main);
    expect(b.intercrops!.find((p) => p.id === "bean")).toMatchObject({ status: "growing", plantedDate: "2026-05-20", cells: all9 });
    expect(b.intercrops!.find((p) => p.id === "pumpkin")!.status).toBe("growing");
    // Partial promote splits within the layer.
    s().promotePlanting("g1", "b1", "late", "2026-05-20", ["1-1"]);
    expect(stored().intercrops!.find((p) => p.id === "late")!.status).toBe("growing");
    s().postponePlanting("g1", "b1", "skip", 7);
    expect(stored().intercrops!.find((p) => p.id === "skip")!.plannedDate).toBe("2026-06-08");
    s().skipPlanting("g1", "b1", "skip", "2026-06-01");
    expect(stored().intercrops!.find((p) => p.id === "skip")).toMatchObject({ status: "cleared", clearedDate: "2026-06-01" });
    s().turnIntoPlan("g1", "b1", "ahead");
    expect(stored().intercrops!.find((p) => p.id === "ahead")).toMatchObject({ status: "planned", plannedDate: "2099-04-01" });
    expect(stored().plantings).toBe(main);
    checkInvariants(s().gardens);
  });

  it("clear (full and partial), update, delete with successors, tombstones, clear bed and end season", () => {
    seed([bed("b1", [growing("corn", "corn", all9)], [
      growing("bean", "bean", all9),
      growing("pumpkin", "pumpkin", ["0-0", "1-0"]),
      planned("next", "pumpkin", ["0-0"], { successionOf: "pumpkin" }),
    ])]);
    s().clearPlanting("g1", "b1", "pumpkin", "2026-06-01", ["1-0"]);
    const ic = stored().intercrops!;
    expect(ic.find((p) => p.id === "pumpkin")).toMatchObject({ status: "growing", cells: ["0-0"] });
    expect(ic.find((p) => p.status === "cleared" && p.plantId === "pumpkin")!.cells).toEqual(["1-0"]);
    s().updatePlanting("g1", "b1", "bean", { notes: "pole beans", count: 18 });
    expect(stored().intercrops!.find((p) => p.id === "bean")).toMatchObject({ notes: "pole beans", count: { plants: 18, cells: 9 } });
    s().deletePlanting("g1", "b1", "pumpkin");
    expect(stored().intercrops!.find((p) => p.id === "next")!.successionOf).toBeUndefined();
    s().setPlanTasksDismissed([{ gardenId: "g1", bedId: "b1", plantingId: "bean", suffix: "water:1" }], true);
    expect(stored().intercrops!.find((p) => p.id === "bean")!.dismissedTasks).toEqual(["water:1"]);
    s().clearBed("g1", "b1", "2026-07-01");
    expect(stored().plantings[0].status).toBe("cleared");
    expect(stored().intercrops!.find((p) => p.id === "bean")!.status).toBe("cleared");
    checkInvariants(s().gardens);

    seed([sisters()]);
    s().endSeason("g1", ["pumpkin"], "2026-09-01");
    expect(stored().plantings[0].status).toBe("growing");
    expect(stored().intercrops!.map((p) => p.status)).toEqual(["growing", "cleared"]);
  });

  it("setBedPlantings restores both layers for undo; undefined leaves the intercrops alone", () => {
    seed([sisters()]);
    const before = stored();
    s().clearPlanting("g1", "b1", "bean", "2026-06-01");
    s().setBedPlantings("g1", "b1", before.plantings);
    expect(stored().intercrops!.find((p) => p.id === "bean")!.status).toBe("cleared");
    s().setBedPlantings("g1", "b1", stored().plantings, before.intercrops);
    expect(stored().intercrops).toEqual(before.intercrops);
    s().setBedPlantings("g1", "b1", stored().plantings, []);
    expect("intercrops" in stored()).toBe(false);
  });

  // The planner's undo paths (GardenPlanner path mode, handleClearBed; usePlanActions.changePlan):
  // snapshot both layers, run the action, revert as the handler does.
  it("undo replay: a path, clearing the bed and a timeline action restore both layers", () => {
    seed([sisters()]);
    const original = stored();
    // Path mode: paths + both layers.
    const path = { paths: original.paths ?? [], plantings: original.plantings, intercrops: bedIntercrops(original) };
    s().togglePath("g1", "b1", 1, 1);
    expect(stored().intercrops![0].cells).not.toContain("1-1");
    s().updateBed("g1", "b1", { paths: path.paths });
    s().setBedPlantings("g1", "b1", path.plantings, path.intercrops);
    expect(stored().plantings).toEqual(original.plantings);
    expect(stored().intercrops).toEqual(original.intercrops);
    expect(stored().paths ?? []).toEqual([]);
    // Clear bed.
    const before = stored().plantings;
    const beforeIc = bedIntercrops(stored());
    s().clearBed("g1", "b1", "2026-07-01");
    expect(stored().plantings === before && bedIntercrops(stored()) === beforeIc).toBe(false);
    expect(stored().intercrops!.every((p) => p.status === "cleared")).toBe(true);
    s().setBedPlantings("g1", "b1", before, beforeIc);
    expect(stored().plantings).toEqual(original.plantings);
    expect(stored().intercrops).toEqual(original.intercrops);
    // A bed with only intercrops: clearing it is a change too (the "nothing cleared" check sees both layers).
    seed([bed("b1", [], [growing("bean", "bean", ["0-0"])])]);
    const icOnly = bedIntercrops(stored());
    s().clearBed("g1", "b1", "2026-07-01");
    expect(bedIntercrops(stored())).not.toBe(icOnly);
    // Timeline: delete an intercrop plan, then revert.
    seed([bed("b1", [growing("corn", "corn", all9)], [planned("plan", "bean", ["0-0"])])]);
    const tl = { plantings: stored().plantings, intercrops: bedIntercrops(stored()) };
    s().deletePlanting("g1", "b1", "plan");
    expect("intercrops" in stored()).toBe(false);
    s().setBedPlantings("g1", "b1", tl.plantings, tl.intercrops);
    expect(ids(stored().intercrops)).toEqual(["plan"]);
  });

  it("duplicateBed and duplicateGarden copy growing and planned intercrops with fresh ids, no history", () => {
    seed([bed("b1", [growing("corn", "corn", all9)], [
      growing("bean", "bean", all9),
      planned("next", "bean", ["0-0"], { successionOf: "bean" }),
      cleared("old", "bean", ["1-1"], "2025-09-01"),
    ])]);
    expect(s().duplicateBed("g1", "b1")).toBe(true);
    const copy = s().gardens[0].beds[1];
    expect(copy.intercrops!.map((p) => p.plantId)).toEqual(["bean", "bean"]);
    const [bean, next] = copy.intercrops!;
    expect(["bean", "next", "old"]).not.toContain(bean.id);
    expect(next.successionOf).toBe(bean.id);
    const dupGarden = s().duplicateGarden("g1");
    const gcopy = s().gardens.find((g) => g.id === dupGarden.id)!;
    expect(gcopy.beds[0].intercrops).toHaveLength(2);
    expect(new Set(allIds(s().gardens)).size).toBe(allIds(s().gardens).length);
    checkInvariants(s().gardens);
  });

  it("the grid: the size lock holds a bed with only intercrops; a layout switch stamps cleared intercrops", () => {
    seed([bed("b1", [], [growing("bean", "bean", ["0-0"]), cleared("old", "bean", ["1-1"], "2025-09-01")])]);
    expect(s().setBedGrid("g1", "b1", { layout: "grid", cellSizeCm: 15, widthM: 0.9, heightM: 0.9 })).toBe("sizeLocked");
    expect(s().setBedGrid("g1", "b1", { layout: "squares", cellSizeCm: 30, widthM: 0.9, heightM: 0.9 })).toBe("ok");
    const ic = stored().intercrops!;
    expect(ic.find((p) => p.id === "old")!.grownAs).toBe("grid");
    expect(ic.find((p) => p.id === "bean")!.grownAs).toBeUndefined();
  });

  it("a resize and a new path fit the intercrops; a garden file brings them with fresh ids", () => {
    seed([sisters()]);
    s().updateBed("g1", "b1", { width: 2 });
    expect(stored().intercrops![0].cells).toEqual(["0-0", "1-0", "0-1", "1-1", "0-2", "1-2"]);
    s().togglePath("g1", "b1", 0, 0);
    expect(stored().intercrops!.every((p) => !p.cells.includes("0-0"))).toBe(true);

    const file = clone(sisters());
    const target = bed("new", []);
    const imported = importedBedIntercrops(garden("g2", [target]), target, file, T3);
    expect(imported.map((p) => p.plantId)).toEqual(["bean", "pumpkin"]);
    expect(imported.some((p) => p.id === "bean" || p.id === "pumpkin")).toBe(false);
    expect(imported.every((p) => p.updatedAt === T3)).toBe(true);
    expect(importedBedIntercrops(garden("g2", [target]), target, { plantings: [] }, T3)).toEqual([]);
    expect(importedBedIntercrops(garden("g2", [target]), target, { intercrops: "x" }, T3)).toEqual([]);
  });

  it("the free-bed budget counts growing and planned intercrops: a heavy one is refused, clear and promote warn", () => {
    const NOTE = "Ä".repeat(1000);
    const free = (plantings: Planting[], intercrops?: Planting[]) => bed("b1", plantings, intercrops, { layout: "free", cellSizeCm: 10, width: 40, height: 50 });
    // A projection of ~254 KB: 124 cells with 2 KB notes each.
    const heavy = free([growing("n", "carrot", rectKeys({ x: 0, y: 0, w: 31, h: 4 }), { notes: NOTE })]);
    expect(freeProjectionBytes(heavy)).toBeLessThan(GRID_LIMITS.freeBedBytes);
    seed([heavy]);
    expect(s().addIntercrop("g1", "b1", { plantId: "bean", cells: rectKeys({ x: 0, y: 0, w: 32, h: 32 }), plannedDate: "2026-06-01", notes: "x".repeat(2000) })).toBeNull();
    expect(notices).toEqual(["budget"]);
    expect("intercrops" in stored()).toBe(false);

    // History does not count; growing and planned ones do.
    const withHistory = free([], [cleared("h", "bean", ["0-0"], "2025-09-01", { notes: NOTE })]);
    expect(freeBedBytes(withHistory)).toBe(freeProjectionBytes(withHistory));
    const withPlan = free([], [planned("p", "bean", ["0-0"], { notes: NOTE })]);
    expect(freeBedBytes(withPlan)).toBeGreaterThan(freeProjectionBytes(withPlan) + 2000);

    // Over budget already: promote and clear of an intercrop still write, with a warning.
    const over = free([growing("n", "carrot", rectKeys({ x: 0, y: 0, w: 12, h: 10 }), { notes: NOTE })], [planned("p", "bean", ["0-0"], { notes: NOTE.repeat(10) })]);
    expect(freeBedBytes(over)).toBeGreaterThan(GRID_LIMITS.freeBedBytes);
    seed([over]);
    notices.length = 0;
    expect(s().promotePlanting("g1", "b1", "p", "2026-05-20")).toBe("p");
    expect(notices).toEqual(["over"]);
    s().clearPlanting("g1", "b1", "p", "2026-06-01");
    expect(stored().intercrops![0].status).toBe("cleared");
  });
});
