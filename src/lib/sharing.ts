import type { Bed, BedLayout, Garden, Planting } from "@/types/garden";
import { LIMITS, newPlantingId } from "./plantings";
import { bedLayout, effectiveCount, sanitizeCellSize } from "./plantCounts";
import { intercropSet } from "./layers";

/** A shared row: [x, y, plantId] or, for a planting with its own plant count, [x, y, plantId, plants per cell]. */
type SharedRow = [number, number, string] | [number, number, string, number];

interface SharedGardenTemplate {
  v: 1;
  name: string;
  beds: Array<{
    name: string;
    w: number;
    h: number;
    env: string;
    /** The bed's own cell size in cm (absent: the importer's global size). */
    cs?: number;
    /** The bed's layout; absent = the classic grid. Only "squares" is read in this build (design plant-counts §6.4). */
    l?: BedLayout;
    cells: SharedRow[];
    /**
     * Growing intercrops of classic and square beds (design intercropping §12), rows like `cells`; a key may appear
     * in several rows. Older importers ignore it and create the main layer only.
     */
    ic?: SharedRow[];
  }>;
}

/** Plants per cell of a counted planting, two decimals (design plant-counts §6.4). */
function rowDensity(p: Planting | undefined): number | undefined {
  const count = p ? effectiveCount(p) : undefined;
  return count ? Math.round((count.plants / count.cells) * 100) / 100 : undefined;
}

function bedToTemplate(b: Bed): SharedGardenTemplate["beds"][number] {
  const byId = new Map((b.plantings ?? []).map((p) => [p.id, p]));
  const shared: SharedGardenTemplate["beds"][number] = {
    name: b.name,
    w: b.width,
    h: b.height,
    env: b.environmentType ?? "outdoor_bed",
    cells: b.cells.map((c): SharedRow => {
      const d = rowDensity(c.plantingId !== undefined ? byId.get(c.plantingId) : undefined);
      return d === undefined ? [c.cellX, c.cellY, c.plantId] : [c.cellX, c.cellY, c.plantId, d];
    }),
  };
  if (b.cellSizeCm !== undefined) shared.cs = b.cellSizeCm;
  const layout = bedLayout(b);
  if (layout !== "grid") shared.l = layout;
  // Free beds share their intercrops as rectangles in a later build (stage 4d).
  if (layout !== "free") {
    const paths = new Set(b.paths ?? []);
    const ic: SharedRow[] = [];
    // The intercrops every other reader counts (layeredPlantings), in layer order.
    for (const p of intercropSet(b)) {
      if (p.status !== "growing") continue;
      const d = rowDensity(p);
      for (const key of p.cells) {
        if (paths.has(key)) continue;
        const [x, y] = key.split("-").map(Number);
        if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x >= b.width || y >= b.height) continue;
        ic.push(d === undefined ? [x, y, p.plantId] : [x, y, p.plantId, d]);
      }
    }
    if (ic.length > 0) shared.ic = ic;
  }
  return shared;
}

function gardenToTemplate(garden: Garden): SharedGardenTemplate {
  return { v: 1, name: garden.name, beds: garden.beds.map(bedToTemplate) };
}

export function encodeGardenToUrl(garden: Garden): string {
  const template = gardenToTemplate(garden);
  const json = JSON.stringify(template);
  const encoded = btoa(unescape(encodeURIComponent(json)));
  return encoded;
}

export function decodeGardenFromUrl(encoded: string): SharedGardenTemplate | null {
  try {
    const json = decodeURIComponent(escape(atob(encoded)));
    const template = JSON.parse(json) as SharedGardenTemplate;
    if (template.v !== 1 || !template.name || !Array.isArray(template.beds)) {
      return null;
    }
    return template;
  } catch {
    return null;
  }
}

export function generateShareUrl(garden: Garden): string {
  const encoded = encodeGardenToUrl(garden);
  const base = window.location.origin + window.location.pathname;
  return `${base}#/import?t=${encoded}`;
}

/** A link bed's side in cells: at least 1; undefined when it is not a finite number. */
function linkBedSide(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) ? Math.max(1, Math.floor(v)) : undefined;
}

/**
 * A link bed above LIMITS.linkBedCells (each side counted as at least one
 * cell): refused on import, because links are untrusted and opened by others
 * (design plant-counts §9). Size and grid fields of the beds that pass are
 * sanitised by addBed.
 */
export function isLinkBedTooLarge(bed: { w: unknown; h: unknown }): boolean {
  const w = linkBedSide(bed.w);
  const h = linkBedSide(bed.h);
  return w !== undefined && h !== undefined && w * h > LIMITS.linkBedCells;
}

/** Plants per cell from a link row: a finite number above 0, at most the plant cap, two decimals; else undefined. */
function linkDensity(v: unknown): number | undefined {
  if (typeof v !== "number" || !Number.isFinite(v) || v <= 0) return undefined;
  const d = Math.round(Math.min(v, LIMITS.countPlants) * 100) / 100;
  return d > 0 ? d : undefined;
}

/** A link row inside the bed, or null (a shared link is untrusted input). */
function linkRow(row: unknown, bed: Pick<Bed, "width" | "height">): { x: number; y: number; plantId: string; density?: number } | null {
  if (!Array.isArray(row)) return null;
  const [x, y, plantId, density] = row as unknown[];
  if (!Number.isInteger(x) || !Number.isInteger(y) || (x as number) < 0 || (y as number) < 0 || (x as number) >= bed.width || (y as number) >= bed.height) return null;
  if (typeof plantId !== "string" || !plantId || plantId.length > 64) return null;
  return { x: x as number, y: y as number, plantId, density: linkDensity(density) };
}

/**
 * Growing plantings of a link bed whose rows carry plant densities: one per crop
 * and density, first row wins a cell, each with a count of density × its keys.
 */
function plantingsFromRows(rows: ReturnType<typeof linkRow>[], season: string | undefined, now: string): Planting[] {
  const groups = new Map<string, { p: Planting; density?: number }>();
  const taken = new Set<string>();
  for (const row of rows) {
    if (!row) continue;
    const key = `${row.x}-${row.y}`;
    if (taken.has(key)) continue;
    taken.add(key);
    const id = `${row.plantId}|${row.density ?? ""}`;
    let group = groups.get(id);
    if (!group) {
      const p: Planting = { id: newPlantingId(), plantId: row.plantId, cells: [], status: "growing", updatedAt: now };
      if (season && /^\d{4}$/.test(season)) p.season = season;
      group = { p, density: row.density };
      groups.set(id, group);
    }
    group.p.cells.push(key);
  }
  return [...groups.values()].map(({ p, density }) => {
    if (density === undefined) return p;
    const plants = Math.min(LIMITS.countPlants, Math.max(1, Math.round(density * p.cells.length)));
    return { ...p, count: { plants, cells: p.cells.length, plantId: p.plantId } };
  });
}

/**
 * Intercrops of a link bed (design intercropping §10, §12): rows are untrusted, so at most
 * LIMITS.intercropsPerKey × the bed's cells and LIMITS.linkBedCells rows are read, each must
 * lie inside the bed, a crop and density appear once per key, and a key takes at most
 * LIMITS.intercropsPerKey crops; everything else is dropped before any planting is made.
 * Then one growing intercrop per crop and density, like plantingsFromRows.
 */
function intercropsFromRows(raw: unknown, bed: Pick<Bed, "width" | "height">, season: string | undefined, now: string): Planting[] {
  if (!Array.isArray(raw)) return [];
  const max = Math.min(LIMITS.intercropsPerKey * bed.width * bed.height, LIMITS.linkBedCells);
  const perKey = new Map<string, Set<string>>();
  const groups = new Map<string, { p: Planting; density?: number }>();
  for (const item of raw.slice(0, max)) {
    const row = linkRow(item, bed);
    if (!row) continue;
    const key = `${row.x}-${row.y}`;
    const id = `${row.plantId}|${row.density ?? ""}`;
    const onKey = perKey.get(key) ?? new Set<string>();
    if (onKey.has(id) || onKey.size >= LIMITS.intercropsPerKey) continue;
    onKey.add(id);
    perKey.set(key, onKey);
    let group = groups.get(id);
    if (!group) {
      const p: Planting = { id: newPlantingId(), plantId: row.plantId, cells: [], status: "growing", updatedAt: now };
      if (season && /^\d{4}$/.test(season)) p.season = season;
      group = { p, density: row.density };
      groups.set(id, group);
    }
    group.p.cells.push(key);
  }
  return [...groups.values()].map(({ p, density }) => {
    if (density === undefined) return p;
    const plants = Math.min(LIMITS.countPlants, Math.max(1, Math.round(density * p.cells.length)));
    return { ...p, count: { plants, cells: p.cells.length, plantId: p.plantId } };
  });
}

/**
 * Creates the template's garden. Beds above the link limit (isLinkBedTooLarge)
 * and beds whose size is not a number are left out; a side below one cell
 * becomes one, so no zero-size bed arises. A bed's own cell size (`cs`) and the
 * square layout (`l`) are passed to addBed, which sanitises them. Rows without
 * densities are placed with setCell as before; a bed whose rows carry densities
 * gets its plantings in one setBedPlantings write (one planting per crop and
 * density, so equal crops with different counts stay apart).
 */
export function importTemplateToStore(
  template: SharedGardenTemplate,
  addGarden: (name: string) => string,
  addBed: (gardenId: string, bed: { name: string; x: number; y: number; width: number; height: number; environmentType: string; cellSizeCm?: number; layout?: BedLayout }) => void,
  setCell: (gardenId: string, bedId: string, cell: { cellX: number; cellY: number; plantId: string }) => void,
  getState: () => { gardens: Garden[] },
  setBedPlantings?: (gardenId: string, bedId: string, plantings: Planting[], intercrops?: Planting[]) => void,
) {
  const gardenId = addGarden(`${template.name} (imported)`);
  for (let i = 0; i < template.beds.length; i++) {
    const bed = template.beds[i];
    const width = linkBedSide(bed.w);
    const height = linkBedSide(bed.h);
    if (width === undefined || height === undefined || isLinkBedTooLarge(bed)) continue;
    const fields: Parameters<typeof addBed>[1] = {
      name: bed.name,
      x: 0,
      y: i,
      width,
      height,
      environmentType: bed.env as Garden["beds"][0]["environmentType"],
    };
    const cellSizeCm = sanitizeCellSize(bed.cs);
    if (cellSizeCm !== undefined) fields.cellSizeCm = cellSizeCm;
    // Free beds come as rectangles in a later build; their cells rows import as a classic bed here.
    if (cellSizeCm !== undefined && bed.l === "squares") fields.layout = "squares";
    addBed(gardenId, fields);
    const currentGarden = getState().gardens.find((g) => g.id === gardenId);
    const newBed = currentGarden?.beds[currentGarden.beds.length - 1];
    if (newBed && Array.isArray(bed.cells)) {
      // A shared link is untrusted input: only well-formed rows inside the bed.
      const rows = bed.cells.map((row) => linkRow(row, newBed));
      if (setBedPlantings && rows.some((r) => r?.density !== undefined)) {
        setBedPlantings(gardenId, newBed.id, plantingsFromRows(rows, currentGarden?.season, new Date().toISOString()));
      } else {
        // setCell writes them as plantings; equal crops join one block per bed.
        for (const row of rows) if (row) setCell(gardenId, newBed.id, { cellX: row.x, cellY: row.y, plantId: row.plantId });
      }
    }
    // Intercrops of classic and square beds (`ic`), written with the main layer as it now stands.
    if (newBed && setBedPlantings && newBed.layout !== "free" && "ic" in bed) {
      const intercrops = intercropsFromRows(bed.ic, newBed, currentGarden?.season, new Date().toISOString());
      const stored = getState().gardens.find((g) => g.id === gardenId)?.beds.find((b) => b.id === newBed.id);
      if (stored && intercrops.length > 0) setBedPlantings(gardenId, newBed.id, stored.plantings, intercrops);
    }
  }
  return gardenId;
}
