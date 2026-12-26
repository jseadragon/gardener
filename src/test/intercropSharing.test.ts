import { describe, it, expect, vi } from "vitest";
import { create } from "zustand";
import type { Bed, Garden, Planting } from "@/types/garden";
import { createSettingsSlice, type SettingsSlice } from "@/store/settingsSlice";
import { createGardenSlice, type GardenSlice } from "@/store/gardenSlice";
import { createSiteSlice, type SiteSlice } from "@/store/siteSlice";
import { LIMITS, withPlantings } from "@/lib/plantings";
import { bedIntercrops, withIntercrops } from "@/lib/layers";
import { decodeGardenFromUrl, encodeGardenToUrl, importTemplateToStore } from "@/lib/sharing";

/**
 * Sharing links and intercrops (docs/design/intercropping.md §10, §12): the
 * optional `ic` rows carry the growing intercrops of classic and square beds;
 * on import they are untrusted, so malformed rows, rows outside the bed and
 * rows above the limits are dropped before any planting is made.
 */

type Store = SettingsSlice & GardenSlice & SiteSlice;
const createStore = () => create<Store>()((...a) => ({ ...createSettingsSlice(...a), ...createGardenSlice(...a), ...createSiteSlice(...a) }));

const T = "2026-05-01T10:00:00.000Z";
const all9 = ["0-0", "1-0", "2-0", "0-1", "1-1", "2-1", "0-2", "1-2", "2-2"];
const p = (id: string, plantId: string, cells: string[], over: Partial<Planting> = {}): Planting => ({
  id, plantId, cells, status: "growing", plantedDate: "2026-05-01", plannedDate: "2026-05-01", updatedAt: T, ...over,
});
const bedWith = (main: Planting[], intercrops: Planting[], over: Partial<Bed> = {}): Bed =>
  withIntercrops(withPlantings({ id: "b1", name: "Three sisters", x: 0, y: 0, width: 3, height: 3, environmentType: "outdoor_bed", cells: [], plantings: [], ...over }, main), intercrops);
const garden = (...beds: Bed[]): Garden => ({ id: "g1", name: "G", season: "2026", beds, createdAt: T, updatedAt: T });

type Template = NonNullable<ReturnType<typeof decodeGardenFromUrl>>;

function importInto(template: Template | Record<string, unknown>) {
  const store = createStore();
  const setBedPlantings = vi.fn((g: string, b: string, pl: Planting[], ic?: Planting[]) => store.getState().setBedPlantings(g, b, pl, ic));
  const gid = importTemplateToStore(template as Template, (n) => store.getState().addGarden(n), (g, b) => { store.getState().addBed(g, b as never); },
    (g, b, c) => store.getState().setCell(g, b, c), store.getState, setBedPlantings);
  return { beds: store.getState().gardens.find((g) => g.id === gid)!.beds, setBedPlantings };
}

const linkBed = (ic: unknown, over: Record<string, unknown> = {}) => ({ v: 1, name: "L", beds: [{ name: "B", w: 3, h: 3, env: "outdoor_bed", cells: [[1, 1, "corn"]], ic, ...over }] });

describe("sharing links: intercrops (ic)", () => {
  it("exports the growing intercrops of a classic bed as rows, with densities of counted ones; plans and history stay out", () => {
    const bed = bedWith([p("corn", "corn", all9)], [
      p("bean", "bean", all9),
      p("pump", "pumpkin", ["0-0", "1-0"], { count: { plants: 1, cells: 2, plantId: "pumpkin" } }),
      p("plan", "squash", ["2-2"], { status: "planned", plantedDate: undefined, plannedDate: "2026-07-01" }),
      p("old", "pea", ["0-0"], { status: "cleared", clearedDate: "2026-04-30" }),
    ]);
    const t = decodeGardenFromUrl(encodeGardenToUrl(garden(bed)))!;
    const ic = t.beds[0].ic!;
    expect(ic.filter((r) => r[2] === "bean")).toHaveLength(9);
    expect(ic.filter((r) => r[2] === "pumpkin")).toEqual([[0, 0, "pumpkin", 0.5], [1, 0, "pumpkin", 0.5]]);
    expect(ic.some((r) => r[2] === "squash" || r[2] === "pea")).toBe(false);
    // The main layer exports exactly as before.
    expect(t.beds[0].cells).toHaveLength(9);
    expect(t.beds[0].cells!.every((r) => r[2] === "corn")).toBe(true);
  });

  it("a bed without intercrops has no ic field (links stay as before); free beds leave theirs to stage 4d", () => {
    const plain = decodeGardenFromUrl(encodeGardenToUrl(garden(bedWith([p("corn", "corn", ["0-0"])], []))))!;
    expect(plain.beds[0]).not.toHaveProperty("ic");
    const free = bedWith([], [p("bean", "bean", ["0-0"])], { layout: "free", cellSizeCm: 10 });
    expect(decodeGardenFromUrl(encodeGardenToUrl(garden(free)))!.beds[0]).not.toHaveProperty("ic");
  });

  it("round trip: corn as the main crop, bean and pumpkin as intercrops on the same cells, fresh ids, growing", () => {
    const source = bedWith([p("corn", "corn", all9)], [p("bean", "bean", all9), p("pump", "pumpkin", all9, { count: { plants: 3, cells: 9, plantId: "pumpkin" } })]);
    const { beds: [bed], setBedPlantings } = importInto(decodeGardenFromUrl(encodeGardenToUrl(garden(source)))!);
    expect(bed.plantings.map((x) => x.plantId)).toEqual(["corn"]);
    expect(bed.plantings[0].cells.toSorted()).toEqual(all9.toSorted());
    const ic = bedIntercrops(bed);
    expect(ic.map((x) => x.plantId).toSorted()).toEqual(["bean", "pumpkin"]);
    for (const x of ic) {
      expect(x.status).toBe("growing");
      expect(x.cells.toSorted()).toEqual(all9.toSorted());
      expect(["bean", "pump"]).not.toContain(x.id);
    }
    expect(ic.find((x) => x.plantId === "pumpkin")!.count).toEqual({ plants: 3, cells: 9, plantId: "pumpkin" });
    // The projection stays main-only.
    expect(bed.cells.every((c) => c.plantId === "corn")).toBe(true);
    // One write for the intercrops, with the main layer as it stood.
    expect(setBedPlantings).toHaveBeenCalledTimes(1);
  });

  it("an older importer (no setBedPlantings) creates the main layer only", () => {
    const store = createStore();
    const source = bedWith([p("corn", "corn", ["1-1"])], [p("bean", "bean", ["1-1"])]);
    importTemplateToStore(decodeGardenFromUrl(encodeGardenToUrl(garden(source)))!, (n) => store.getState().addGarden(n), (g, b) => { store.getState().addBed(g, b as never); },
      (g, b, c) => store.getState().setCell(g, b, c), store.getState);
    const bed = store.getState().gardens[0].beds[0];
    expect(bed.plantings.map((x) => x.plantId)).toEqual(["corn"]);
    expect(bed).not.toHaveProperty("intercrops");
  });

  it("hostile ic values that are not a row list are ignored", () => {
    for (const ic of ["1,1,bean", { 0: [1, 1, "bean"] }, null, 42, true, [[]], [null], [{}]]) {
      const { beds: [bed] } = importInto(linkBed(ic));
      expect(bed, JSON.stringify(ic)).not.toHaveProperty("intercrops");
      expect(bed.plantings.map((x) => x.plantId)).toEqual(["corn"]);
    }
  });

  it("drops malformed rows and rows outside the bed before making any key", () => {
    const { beds: [bed] } = importInto(linkBed([
      [3, 0, "bean"], [0, 3, "bean"], [-1, 0, "bean"], [0.5, 0, "bean"], ["0", 0, "bean"], [0, 0, ""], [0, 0, 7], [0, 0, "x".repeat(65)],
      [1e9, 1e9, "bean"], [Number.NaN, 0, "bean"],
      [2, 2, "bean"],
    ]));
    const ic = bedIntercrops(bed);
    expect(ic).toHaveLength(1);
    expect(ic[0].cells).toEqual(["2-2"]);
  });

  it("prototype-like crop ids stay plain data and never reach Object.prototype", () => {
    const { beds: [bed] } = importInto(linkBed([[0, 0, "__proto__"], [1, 0, "constructor"]]));
    expect(bedIntercrops(bed).map((x) => x.plantId).toSorted()).toEqual(["__proto__", "constructor"]);
    expect(({} as Record<string, unknown>).cells).toBeUndefined();
  });

  it("a crop and density once per key, at most LIMITS.intercropsPerKey crops on a key", () => {
    const { beds: [bed] } = importInto(linkBed([
      [0, 0, "bean"], [0, 0, "bean"], [0, 0, "pumpkin"], [0, 0, "squash"], [0, 0, "pea"], [0, 0, "radish"],
      [0, 0, "bean", 4],
    ]));
    const ic = bedIntercrops(bed);
    const onKey = ic.filter((x) => x.cells.includes("0-0"));
    expect(onKey).toHaveLength(LIMITS.intercropsPerKey);
    expect(onKey.map((x) => x.plantId)).toEqual(["bean", "pumpkin", "squash"]);
    expect(onKey.find((x) => x.plantId === "bean")!.cells).toEqual(["0-0"]);
  });

  it("reads at most LIMITS.intercropsPerKey × cells rows: a huge row list costs no more than that", () => {
    const rows = Array.from({ length: 50_000 }, (_, i) => [i % 3, Math.floor(i / 3) % 3, `crop${i}`]);
    const { beds: [bed] } = importInto(linkBed(rows));
    const ic = bedIntercrops(bed);
    // 27 rows read (3 × 3 × 3), each its own crop: three per key on all nine keys.
    expect(ic).toHaveLength(LIMITS.intercropsPerKey * 9);
    expect(ic.map((x) => x.plantId)).not.toContain("crop27");
  });

  it("a link bed above the cell limit is skipped with its intercrops", () => {
    const side = Math.ceil(Math.sqrt(LIMITS.linkBedCells)) + 1;
    const { beds } = importInto(linkBed([[0, 0, "bean"]], { w: side, h: side }));
    expect(beds).toHaveLength(0);
  });

  it("hostile densities fall back to the default count, never guessed", () => {
    const { beds: [bed] } = importInto(linkBed([[0, 0, "bean", -2], [1, 0, "bean", "4"], [2, 0, "bean", 1e12]]));
    const ic = bedIntercrops(bed);
    const plain = ic.find((x) => x.cells.includes("0-0"))!;
    expect(plain.count).toBeUndefined();
    expect(plain.cells.toSorted()).toEqual(["0-0", "1-0"]);
    expect(ic.find((x) => x.cells.includes("2-0"))!.count?.plants).toBe(LIMITS.countPlants);
  });
});
