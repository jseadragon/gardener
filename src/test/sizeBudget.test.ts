import { describe, it, expect } from "vitest";
import type { Bed, Garden, Planting, SeasonArchive, SiteLayer, SiteObject } from "@/types/garden";
import { normalizeGardens, withPlantings } from "@/lib/plantings";
import { sanitizeSite, siteByteSize } from "@/lib/site";
import { useStore } from "@/store";
import { rng } from "./plantingsFixtures";
import { freeBedBytes, freeProjectionBytes, GRID_LIMITS } from "@/lib/plantCounts";
import { withIntercrops } from "@/lib/layers";
import { plannedPlantingForecasts } from "@/lib/sufficiency";
import { bedUseByMonth } from "@/lib/analytics";
import plantsData from "@/data/plants.json";
import type { Plant } from "@/types/plant";

const catalogMap = new Map((plantsData as Plant[]).map((p) => [p.id, p]));

/**
 * Size budget (design §5.4): a deterministic 10-year heavy user, 20 beds of
 * 60 cells, 3 cycles a year of 5 blocks of 12 cells (300 blocks a year), with
 * umlauts in notes. Budgets are UTF-8 bytes, the stricter of localStorage's
 * UTF-16 code units and express.json's byte limit.
 */
const bytes = (v: unknown) => new TextEncoder().encode(JSON.stringify(v)).length;
const PLANTS = ["carrot", "lettuce", "onion", "beetroot", "spinach", "radish", "kale", "leek"];

function heavyState() {
  const r = rng(2026);
  const hex = (n: number) => Array.from({ length: n }, () => r.int(16).toString(16)).join("");
  const uuid = () => `pl-${hex(8)}-${hex(4)}-4${hex(3)}-a${hex(3)}-${hex(12)}`;
  const day = (y: number, m: number, d: number) => `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  const gardenId = "1767225600000";
  const beds: Bed[] = [];
  for (let b = 0; b < 20; b++) {
    const bedId = String(1767225600001 + b);
    const plantings: Planting[] = [];
    for (let year = 2017; year <= 2026; year++) {
      for (let cycle = 0; cycle < 3; cycle++) {
        const current = year === 2026 && cycle === 2;
        for (let block = 0; block < 5; block++) {
          const cells = Array.from({ length: 12 }, (_, i) => `${(block * 2 + (i % 2))}-${Math.floor(i / 2)}`);
          const planted = day(year, 3 + cycle * 3, 1 + block);
          const p: Planting = {
            id: uuid(),
            plantId: r.pick(PLANTS),
            cells,
            status: current ? "growing" : "cleared",
            plannedDate: planted,
            plantedDate: planted,
            updatedAt: `${planted}T08:00:00.000Z`,
          };
          if (!current) p.clearedDate = day(year, 5 + cycle * 3, 10 + block);
          if (block === 0) p.notes = "Gießen früh, Möhren dünnen";
          plantings.push(p);
        }
      }
    }
    beds.push(withPlantings({ id: bedId, name: `Beet ${b + 1}`, x: 0, y: b, width: 10, height: 6, environmentType: "outdoor_bed", cells: [], plantings }, plantings));
  }
  const garden: Garden = { id: gardenId, name: "Hof", season: "2026", beds, createdAt: "2017-01-01T00:00:00.000Z", updatedAt: "2026-09-01T00:00:00.000Z" };
  // Ten seasons ended by PR 1–3 builds: archives in history, each with a full copy of
  // the beds' cells (no plantings), as their archiveSeason wrote them.
  const snapshot = beds.map(({ plantings: _p, cellsSig: _s, ...rest }) => {
    void _p; void _s;
    return { ...rest, cells: rest.cells.map(({ plantingId: _id, ...c }) => { void _id; return c; }) } as Bed;
  });
  const seasonArchives: SeasonArchive[] = Array.from({ length: 10 }, (_, i) => ({
    season: String(2016 + i), gardenId, gardenName: "Hof", beds: JSON.parse(JSON.stringify(snapshot)), archivedAt: `${2016 + i}-11-01T10:00:00.000Z`,
    mappedBedIds: beds.map((b) => b.id), inHistory: true,
  }));
  return { gardens: [garden], seasonArchives };
}

describe("size budget (10-year heavy user)", () => {
  const state = heavyState();

  it("has the shape of the §5.4 heavy user", () => {
    const plantings = state.gardens[0].beds.flatMap((b) => b.plantings);
    expect(plantings).toHaveLength(20 * 10 * 15);
    expect(state.gardens[0].beds.reduce((n, b) => n + b.cells.length, 0)).toBe(1200);
  });

  it("after the normaliser strips the archives, gardens + archives of 10 years stay below 1.5 MB (UTF-8)", () => {
    const unstripped = bytes({ gardens: state.gardens, seasonArchives: state.seasonArchives });
    const normalized = normalizeGardens(state.gardens, state.seasonArchives);
    expect(normalized.archives.every((a) => a.beds.length === 0 && a.inHistory)).toBe(true);
    const stripped = bytes({ gardens: normalized.gardens, seasonArchives: normalized.archives });
    expect(stripped).toBeLessThan(1.5 * 1024 * 1024);
    // The archive copies were the largest consumer (§5.4): without stripping the budget would not hold.
    expect(unstripped).toBeGreaterThan(1.5 * 1024 * 1024);
  });

  it("normalising it is cheap and changes nothing", () => {
    const r = normalizeGardens(state.gardens, state.seasonArchives);
    expect(r.gardens).toEqual(state.gardens);
    expect(normalizeGardens(r.gardens, r.archives)).toEqual(r);
    // Wall-clock time on a busy test worker is noisy (the full suite runs files in
    // parallel), so take the best of three runs and only guard against a
    // pathological regression (e.g. quadratic work); ~75 ms is typical locally.
    const runs = [0, 1, 2].map(() => {
      const t0 = performance.now();
      normalizeGardens(state.gardens, state.seasonArchives);
      return performance.now() - t0;
    });
    expect(Math.min(...runs)).toBeLessThan(1000);
  });
});

// --- property map (docs/design/property-map.md §16) ---------------------------------------------

describe("size budget (property map)", () => {
  const STAMP = "2026-09-01T08:00:00.000Z";
  const NOW = Date.parse("2026-09-02T00:00:00.000Z");

  /** The §16 heavy site: 60 beds, 110 other objects, 30 lines × 60 points, 256 tombstones, notes with umlauts. */
  function heavySite() {
    const r = rng(16);
    const hex = (n: number) => Array.from({ length: n }, () => r.int(16).toString(16)).join("");
    const uuid = () => `so-${hex(8)}-${hex(4)}-4${hex(3)}-a${hex(3)}-${hex(12)}`;
    const pos = () => Math.round(r.next() * 200000) / 10;
    const rel = () => Math.round(r.next() * 20000) / 10;
    const beds: Bed[] = Array.from({ length: 60 }, (_, i) => ({
      id: String(1767225600001 + i), name: `Beet ${i}`, x: 0, y: i, width: 4, height: 2, cells: [], plantings: [], environmentType: "outdoor_bed",
    }));
    const objects: SiteObject[] = beds.map((b) => ({ id: `so-bed-${b.id}`, kind: "bed", bedId: b.id, x: pos(), y: pos(), rotationDeg: r.int(4) * 15, z: 200, updatedAt: STAMP }));
    const kinds = ["pot", "tree", "shrub", "greenhouse", "building", "water", "label"] as const;
    for (let i = 0; i < 110; i++) {
      const kind = kinds[i % kinds.length];
      const base = { id: uuid(), x: pos(), y: pos(), rotationDeg: 0, z: 300, updatedAt: STAMP, name: `Größe Ä${i}` };
      objects.push(
        kind === "greenhouse" || kind === "building" ? { ...base, kind, widthCm: 600, heightCm: 400.5 }
          : kind === "water" ? { ...base, kind, waterKind: "rain_barrel", capacityL: 300 }
            : kind === "label" ? { ...base, kind, text: "Kräuterspirale am Südhang, über dem Teich" }
              : { ...base, kind, diameterCm: 350, plantId: "apple" },
      );
    }
    for (let i = 0; i < 30; i++) {
      objects.push({ id: uuid(), kind: "fence", x: pos(), y: pos(), rotationDeg: 0, z: 450, widthCm: 5, updatedAt: STAMP, points: Array.from({ length: 60 }, () => [rel(), rel()]) });
    }
    // Notes: 20 objects × 300 characters with umlauts, one at the 2,000 limit in a 3-byte script.
    for (let i = 0; i < 20; i++) objects[60 + i].notes = "Äpfel ernten, Gießkanne füllen. ".repeat(10).slice(0, 300);
    objects[90].notes = "日".repeat(2000);
    const removed = Object.fromEntries(Array.from({ length: 256 }, () => [uuid(), STAMP]));
    const site: SiteLayer = {
      version: 1, objects, removed, northDeg: 12.5, snapStepCm: 50, snap: true, boundsCm: { width: 4000, height: 3000 }, updatedAt: STAMP, imageUpdatedAt: STAMP,
      image: { ref: "photo:site-4u8499cd716ajvkhmnzqj", sourceHash: "28zqqoc0y52nfhk0l8th7", processing: 1, mime: "image/jpeg", bytes: 1456789, widthPx: 3072, heightPx: 2304, cmPerPx: 9.8, calibration: { a: [120.5, 80], b: [1210, 95.5], distanceCm: 1000 }, x: 0, y: 0, rotationDeg: 0, opacity: 0.85, locked: true },
    };
    return { beds, site };
  }

  it("a heavy site stays ≤ 100 KB per garden and survives sanitising whole", () => {
    const { beds, site } = heavySite();
    expect(site.objects).toHaveLength(200);
    const bytes = siteByteSize(site);
    expect(bytes).toBeLessThanOrEqual(100 * 1024);
    // The 3-byte note alone is 6 KB: bytes, not characters, are measured.
    expect(bytes).toBeGreaterThan(JSON.stringify(site).length + 2 * 2000 - 1);
    expect(sanitizeSite(site, { beds }, NOW)).toEqual(site);
  });

  it("filling a site with maximal notes through the actions stops at 256 KB; the refused write changes nothing", () => {
    useStore.setState({ gardens: [], unitSystem: "metric" });
    const s = useStore.getState();
    const gid = s.addGarden("Hof");
    s.initSite(gid);
    const site = () => useStore.getState().gardens.find((g) => g.id === gid)!.site!;
    let refused = false;
    for (let i = 0; i < 400 && !refused; i++) {
      const id = useStore.getState().addSiteObject(gid, { kind: "pot", x: i, y: 0, diameterCm: 40, name: "Ü".repeat(100) });
      if (id === null) { refused = true; break; }
      const before = useStore.getState();
      if (!useStore.getState().updateSiteObject(gid, id, { notes: "ä".repeat(2000) })) {
        expect(useStore.getState()).toBe(before);
        refused = true;
      }
    }
    expect(refused).toBe(true);
    expect(siteByteSize(site())).toBeLessThanOrEqual(256 * 1024);
    expect(siteByteSize(site())).toBeGreaterThan(250 * 1024);
  });

  it("a 5 MB crafted site with unknown fields is ≤ 1 MB after sanitising and carries no unknown keys", () => {
    const objects = Array.from({ length: 6000 }, (_, i) => ({
      id: `so-${i}`, kind: "pot", x: i, y: 0, rotationDeg: 0, z: 300, diameterCm: 40, updatedAt: STAMP, notes: "ö".repeat(2000), evil: "x".repeat(400), nested: { a: [1, 2, 3] },
    }));
    const input = { version: 1, objects, northDeg: 0, snapStepCm: 50, snap: true, updatedAt: STAMP, extra: "y".repeat(1000) };
    expect(new TextEncoder().encode(JSON.stringify(input)).length).toBeGreaterThan(5 * 1024 * 1024);
    const out = sanitizeSite(input, { beds: [] }, NOW)!;
    expect(siteByteSize(out)).toBeLessThanOrEqual(1024 * 1024);
    const allowed = new Set(["id", "kind", "x", "y", "rotationDeg", "z", "diameterCm", "updatedAt", "notes"]);
    expect(out.objects.every((o) => Object.keys(o).every((k) => allowed.has(k)))).toBe(true);
    expect(Object.keys(out).sort()).toEqual(["northDeg", "objects", "snap", "snapStepCm", "updatedAt", "version"]);
  });
});

describe("merge cost (property map)", () => {
  it("a both-changed merge of four heavy maps stays fast", { timeout: 60_000 }, async () => {
    const { mergeGardenStates } = await import("@/lib/plantings");
    const T = "2026-05-01T00:00:00.000Z";
    const NOW = Date.parse("2026-06-01T00:00:00.000Z");
    const gardens = Array.from({ length: 4 }, (_, gi) => ({
      id: `g${gi}`, name: `G${gi}`, beds: [], season: "2026", createdAt: T, updatedAt: T,
      site: {
        version: 1, northDeg: 0, snapStepCm: 50, snap: true, updatedAt: T,
        objects: Array.from({ length: 500 }, (_, i) => ({ id: `so-${gi}-${i}`, kind: "tree", x: i, y: 0, rotationDeg: 0, z: 400, diameterCm: 300, name: `Apfel ${i}`, notes: "ü".repeat(200), updatedAt: T })),
      },
    })) as Garden[];
    const local = normalizeGardens(gardens, [], { now: NOW }).gardens;
    const runs = [0, 1, 2].map(() => {
      const t0 = performance.now();
      mergeGardenStates({ gardens: local, archives: [] }, { gardens: JSON.parse(JSON.stringify(gardens)), archives: [] }, NOW);
      return performance.now() - t0;
    });
    // ~20–40 ms locally after removing the redundant re-sanitising (it was ~90 ms); generous for busy CI workers.
    expect(Math.min(...runs)).toBeLessThan(500);
  });
});

// --- free beds (docs/design/plant-counts-and-free-beds.md §4.2, §10, §12) ------------------------

/**
 * The free-bed heavy user of §4.2: six 6 × 1.2 m beds at 10 cm (720 cells),
 * three full cycles a year for ten years, six plantings of 120 keys filling
 * the bed each cycle, real planting ids and dates, no notes.
 */
function freeBedUser() {
  const r = rng(125);
  const hex = (n: number) => Array.from({ length: n }, () => r.int(16).toString(16)).join("");
  const uuid = () => `pl-${hex(8)}-${hex(4)}-4${hex(3)}-a${hex(3)}-${hex(12)}`;
  const day = (y: number, m: number, d: number) => `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  const beds: Bed[] = [];
  for (let b = 0; b < 6; b++) {
    const plantings: Planting[] = [];
    for (let year = 2017; year <= 2026; year++) {
      for (let cycle = 0; cycle < 3; cycle++) {
        const current = year === 2026 && cycle === 2;
        for (let block = 0; block < 6; block++) {
          // 10 × 12 cells side by side along the 60-cell bed.
          const cells = Array.from({ length: 120 }, (_, i) => `${block * 10 + (i % 10)}-${Math.floor(i / 10)}`);
          const planted = day(year, 3 + cycle * 3, 1 + block);
          const p: Planting = { id: uuid(), plantId: r.pick(PLANTS), cells, status: current ? "growing" : "cleared", plannedDate: planted, plantedDate: planted, updatedAt: `${planted}T08:00:00.000Z` };
          if (!current) p.clearedDate = day(year, 5 + cycle * 3, 10 + block);
          plantings.push(p);
        }
      }
    }
    beds.push(withPlantings({ id: `free-${b}`, name: `Freiformbeet ${b + 1}`, x: 0, y: b, width: 60, height: 12, environmentType: "outdoor_bed", cells: [], plantings, layout: "free", cellSizeCm: 10 }, plantings));
  }
  const garden: Garden = { id: "free-garden", name: "Hof", season: "2026", beds, createdAt: "2017-01-01T00:00:00.000Z", updatedAt: "2026-09-01T00:00:00.000Z" };
  return [garden];
}

/** A full 2,000-cell free bed (4 × 5 m at 10 cm) with three cycles of 40 plantings of 50 keys in 2026. */
function fullFreeBed(): Bed {
  const plantings: Planting[] = [];
  for (let cycle = 0; cycle < 3; cycle++) {
    for (let block = 0; block < 40; block++) {
      const bx = (block % 8) * 5;
      const by = Math.floor(block / 8) * 10;
      const cells = Array.from({ length: 50 }, (_, i) => `${bx + (i % 5)}-${by + Math.floor(i / 5)}`);
      const planted = `2026-${String(3 + cycle * 3).padStart(2, "0")}-01`;
      const p: Planting = { id: `c${cycle}-b${block}`, plantId: PLANTS[block % PLANTS.length], cells, status: cycle === 2 ? "planned" : cycle === 1 ? "growing" : "cleared", updatedAt: "2026-01-01T00:00:00.000Z", plannedDate: planted };
      if (cycle < 2) p.plantedDate = planted;
      if (cycle === 0) p.clearedDate = "2026-05-20";
      plantings.push(p);
    }
  }
  return withPlantings({ id: "full", name: "Full", x: 0, y: 0, width: 40, height: 50, environmentType: "outdoor_bed", cells: [], plantings: [], layout: "free", cellSizeCm: 10 }, plantings);
}

/** Best of `n` runs in ms: wall-clock time on a busy test worker is noisy. */
function bestOf(n: number, fn: () => void): number {
  fn();
  return Math.min(...Array.from({ length: n }, () => {
    const t0 = performance.now();
    fn();
    return performance.now() - t0;
  }));
}

describe("size budget (free beds)", () => {
  it("the free-bed heavy user stays under 1.75 MB at rest, projection included, and survives sanitising whole", () => {
    const gardens = freeBedUser();
    const beds = gardens[0].beds;
    expect(beds.every((b) => b.cells.length === 720 && b.layout === "free")).toBe(true);
    expect(beds[0].plantings).toHaveLength(180);
    const size = bytes({ gardens });
    expect(size).toBeLessThan(1.75 * 1024 * 1024);
    // The projection is stored whole (§4.1) and each bed stays inside its own budget.
    for (const b of beds) expect(freeProjectionBytes(b)).toBeLessThan(GRID_LIMITS.freeBedBytes);
    expect(normalizeGardens(gardens, []).gardens).toEqual(gardens);
  });

  it("the free-bed user plus a full-bed intercrop a year in two beds for ten years stays under 1.9 MB (design intercropping §11)", () => {
    const gardens = freeBedUser();
    const keys = Array.from({ length: 720 }, (_, i) => `${i % 60}-${Math.floor(i / 60)}`);
    gardens[0].beds = gardens[0].beds.map((b, i) => {
      if (i > 1) return b;
      const intercrops: Planting[] = [];
      for (let year = 2017; year <= 2026; year++) {
        const day = `${year}-05-01`;
        const p: Planting = { id: `pl-ic-${i}-${year}-0000-0000-000000000000`, plantId: "bean", cells: keys, status: year === 2026 ? "growing" : "cleared", plannedDate: day, plantedDate: day, updatedAt: `${day}T08:00:00.000Z` };
        if (year < 2026) p.clearedDate = `${year}-09-01`;
        intercrops.push(p);
      }
      return withIntercrops(b, intercrops);
    });
    const added = bytes({ gardens }) - bytes({ gardens: freeBedUser() });
    expect(added).toBeGreaterThan(100 * 1024);
    expect(added).toBeLessThan(150 * 1024);
    expect(bytes({ gardens })).toBeLessThan(1.9 * 1024 * 1024);
    // Only the growing intercrop counts against the bed's budget, and it fits.
    for (const b of gardens[0].beds) expect(freeBedBytes(b)).toBeLessThan(GRID_LIMITS.freeBedBytes);
    expect(freeBedBytes(gardens[0].beds[0]) - freeProjectionBytes(gardens[0].beds[0])).toBeLessThan(10 * 1024);
    expect(normalizeGardens(gardens, []).gardens).toEqual(gardens);
  });

  it("a full 2,000-cell free bed derives, forecasts and counts bed use within the §10 budget (50 ms)", () => {
    const bed = fullFreeBed();
    expect(bed.cells).toHaveLength(2000);
    const garden: Garden = { id: "g", name: "G", season: "2026", beds: [bed], createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" };
    const ctx = { lastFrostDate: "2026-05-15", today: new Date(2026, 6, 1), plantMap: catalogMap, locationLat: 48, gardenCreatedAt: garden.createdAt, gridCellSizeCm: 30 };
    const derive = bestOf(5, () => withPlantings({ ...bed, cellsSig: undefined }, bed.plantings));
    const forecast = bestOf(5, () => {
      plannedPlantingForecasts([garden], ctx);
      bedUseByMonth([bed], 2026, ctx);
    });
    expect(plannedPlantingForecasts([garden], ctx).length).toBeGreaterThan(0);
    expect(derive).toBeLessThan(50);
    expect(forecast).toBeLessThan(50);
  });
});
