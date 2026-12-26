/**
 * Free beds (design plant-counts §4, §7.3, stage 3a): plantings as rectangles
 * on a fine grid. Pure geometry for the canvas, the map and the place action;
 * the store keeps plain keys and the stored projection like every other bed.
 *
 * Every function here is pure and deterministic; the memo caches are keyed on
 * the (immutable) arrays they read, so a new write recomputes and an unchanged
 * bed costs nothing.
 */
import type { Bed, CellKey, CellPlanting, Garden, GrownAs } from "@/types/garden";
import type { Plant } from "@/types/plant";
import type { UnitSystem } from "@/lib/units";
import {
  bedCellCm, bedCellCount, bedLayout, defaultFreePlants, freeBedBytes, freeBedRefusal, GRID_LIMITS, plantsInPlanting, SQUARE_FOOT_CM, type FreeBedRefusal,
} from "@/lib/plantCounts";

/** A free bed's grid in cm: 10 cm to 30.48 cm (design §7.1; 12 in in imperial, 30 cm and a little in metric). */
export const FREE_GRID = { min: 10, max: SQUARE_FOOT_CM } as const;

/** Keys of one free-bed planting at most: history never truncates it (LIMITS.historyKeys, invariant 5). */
export const FREE_PLANTING_KEYS = 1024;

/** The grid a new free bed starts with: 10 cm, 4 in (10.16 cm) in imperial. */
export function defaultFreeCm(unitSystem: UnitSystem): number {
  return unitSystem === "imperial" ? 10.16 : 10;
}

/** A free-bed grid in the allowed range. */
export function isFreeGrid(cm: number | undefined): cm is number {
  return cm !== undefined && Number.isFinite(cm) && cm >= FREE_GRID.min && cm <= FREE_GRID.max;
}

interface ClientRect { left: number; top: number; width: number; height: number }

/**
 * The cell a drop lands on: the centre of the dragged item over the canvas
 * (a box sized to the bed), clamped into the bed; undefined without a usable
 * drop or canvas box (the caller then takes the first free spot).
 */
export function dropCell(drop: ClientRect | null | undefined, canvas: ClientRect, bed: Pick<Bed, "width" | "height">): { x: number; y: number } | undefined {
  if (!drop || !(canvas.width > 0) || !(canvas.height > 0)) return undefined;
  const cell = (centre: number, start: number, size: number, cells: number) =>
    Math.min(cells - 1, Math.max(0, Math.floor(((centre - start) / size) * cells)));
  return {
    x: cell(drop.left + drop.width / 2, canvas.left, canvas.width, bed.width),
    y: cell(drop.top + drop.height / 2, canvas.top, canvas.height, bed.height),
  };
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Keys of a rectangle, row by row. */
export function rectKeys({ x, y, w, h }: Rect): CellKey[] {
  const out: CellKey[] = [];
  for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) out.push(`${i}-${j}`);
  return out;
}

/**
 * The rectangle a crop gets when it is placed (design §7.3): one station at
 * its spacing, `ceil(spacing / cell) × ceil(rowSpacing / cell)` cells, never
 * more than the bed or the planting key cap. Width runs along the bed's width.
 */
export function stationRect(plant: Pick<Plant, "spacingCm" | "rowSpacingCm"> | undefined, cellCm: number, bed?: Pick<Bed, "width" | "height">): { w: number; h: number } {
  const along = plant && plant.spacingCm > 0 ? plant.spacingCm : cellCm;
  const across = plant && plant.rowSpacingCm > 0 ? plant.rowSpacingCm : along;
  // The epsilon keeps exact multiples exact (30 / 10 stays 3 despite floating point).
  let w = Math.max(1, Math.ceil(along / cellCm - 1e-9));
  let h = Math.max(1, Math.ceil(across / cellCm - 1e-9));
  if (bed) {
    w = Math.min(w, Math.max(1, Math.floor(bed.width)));
    h = Math.min(h, Math.max(1, Math.floor(bed.height)));
  }
  while (w * h > FREE_PLANTING_KEYS) {
    if (w >= h) w--; else h--;
  }
  return { w, h };
}

/** Keys a placement must not cover: the bed's paths and every key of the given rows. */
export function takenKeys(bed: Pick<Bed, "paths">, rows: readonly CellPlanting[]): Set<CellKey> {
  const taken = new Set<CellKey>(bed.paths ?? []);
  for (const r of rows) taken.add(`${r.cellX}-${r.cellY}`);
  return taken;
}

function fitsAt(taken: ReadonlySet<CellKey>, x: number, y: number, w: number, h: number): boolean {
  for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) if (taken.has(`${i}-${j}`)) return false;
  return true;
}

/**
 * Where a `w × h` rectangle can go (the minimal place action of stage 3a):
 * at `prefer` (its top-left, moved inside the bed) when that ground is free,
 * else the first free position row by row from the top left; null when the
 * bed has no such free spot. Worst case O(cells × w × h), a few hundred
 * thousand look-ups for a full 2,000-cell bed.
 */
export function findFreeSpot(
  bed: Pick<Bed, "width" | "height">,
  taken: ReadonlySet<CellKey>,
  size: { w: number; h: number },
  prefer?: { x: number; y: number },
): Rect | null {
  const { w, h } = size;
  const W = Math.floor(bed.width);
  const H = Math.floor(bed.height);
  if (w < 1 || h < 1 || w > W || h > H) return null;
  if (prefer) {
    const x = Math.min(Math.max(0, Math.floor(prefer.x)), W - w);
    const y = Math.min(Math.max(0, Math.floor(prefer.y)), H - h);
    if (fitsAt(taken, x, y, w, h)) return { x, y, w, h };
  }
  for (let y = 0; y + h <= H; y++) {
    for (let x = 0; x + w <= W; x++) {
      if (fitsAt(taken, x, y, w, h)) return { x, y, w, h };
    }
  }
  return null;
}

const rectCache = new WeakMap<readonly CellKey[], Rect[]>();

/**
 * A planting's keys merged into rectangles (design §7.3): row runs first,
 * then runs of equal span stacked downwards. A rectangle planting gives one
 * rectangle; a planting carved by a merge or painted by an older build gives
 * the union of a few. Memoised per keys array.
 */
export function mergeRects(keys: readonly CellKey[]): Rect[] {
  const hit = rectCache.get(keys);
  if (hit) return hit;
  const set = new Set<string>();
  const coords: Array<[number, number]> = [];
  for (const k of keys) {
    const i = k.indexOf("-");
    const x = Number(k.slice(0, i));
    const y = Number(k.slice(i + 1));
    if (!Number.isInteger(x) || !Number.isInteger(y) || set.has(k)) continue;
    set.add(k);
    coords.push([x, y]);
  }
  coords.sort((a, b) => a[1] - b[1] || a[0] - b[0]);
  const used = new Set<string>();
  const out: Rect[] = [];
  for (const [x, y] of coords) {
    if (used.has(`${x}-${y}`)) continue;
    let w = 1;
    while (set.has(`${x + w}-${y}`) && !used.has(`${x + w}-${y}`)) w++;
    let h = 1;
    for (;;) {
      let full = true;
      for (let i = x; i < x + w; i++) if (!set.has(`${i}-${y + h}`) || used.has(`${i}-${y + h}`)) { full = false; break; }
      if (!full) break;
      h++;
    }
    for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) used.add(`${i}-${j}`);
    out.push({ x, y, w, h });
  }
  rectCache.set(keys, out);
  return out;
}

/** The largest rectangle (by area, then the first): where a planting's icon and label go. */
export function mainRect(rects: readonly Rect[]): Rect | undefined {
  let best: Rect | undefined;
  for (const r of rects) if (!best || r.w * r.h > best.w * best.h) best = r;
  return best;
}

/** One planting of a free bed as drawn: its rows grouped, its keys merged. */
export interface FreePlanting {
  /** The planting's id, or a stable fallback for rows without one. */
  id: string;
  plantingId?: string;
  plantId: string;
  variety?: string;
  keys: CellKey[];
  rects: Rect[];
  /** The first key in the projection's order: the planting's anchor for selection. */
  anchor: { x: number; y: number };
}

const groupCache = new WeakMap<readonly CellPlanting[], FreePlanting[]>();

/**
 * A free bed's crops as plantings, from the rows it shows (`bed.cells`, or
 * the rows of a month view), in order of first appearance. Rows without a
 * planting id (an older build's projection) group by crop and fields.
 * Memoised per rows array.
 */
export function freePlantings(rows: readonly CellPlanting[]): FreePlanting[] {
  const hit = groupCache.get(rows);
  if (hit) return hit;
  const byId = new Map<string, FreePlanting>();
  for (const r of rows) {
    const id = r.plantingId ?? `${r.plantId}|${r.variety ?? ""}|${r.plantedDate ?? ""}`;
    let g = byId.get(id);
    if (!g) {
      g = { id, plantingId: r.plantingId, plantId: r.plantId, variety: r.variety, keys: [], rects: [], anchor: { x: r.cellX, y: r.cellY } };
      byId.set(id, g);
    }
    g.keys.push(`${r.cellX}-${r.cellY}`);
  }
  const out = [...byId.values()];
  for (const g of out) g.rects = mergeRects(g.keys);
  groupCache.set(rows, out);
  return out;
}

/**
 * Plants of a drawn planting (canvas, list "In this bed"): plantsInPlanting of
 * its planting when the rows show all of its keys, else the free layout's
 * default for the keys shown (rows of an older build, a month view's part).
 */
export function freePlantingPlants(
  g: FreePlanting,
  bed: Pick<Bed, "plantings" | "layout" | "cellSizeCm">,
  plantMap: ReadonlyMap<string, Plant>,
  gridCellSizeCm: number,
): number {
  const p = g.plantingId !== undefined ? bed.plantings.find((x) => x.id === g.plantingId) : undefined;
  const plant = plantMap.get(g.plantId);
  if (p && p.plantId === g.plantId && p.cells.length === g.keys.length) return plantsInPlanting(p, plant, bed, gridCellSizeCm);
  return defaultFreePlants(g.keys.length, plant, bedCellCm(bed, gridCellSizeCm));
}

/**
 * Room left in a bed for the sowing agenda (design §5, `freeCells`): free
 * cells for every bed, plus the free area in cm² for free beds, where a crop
 * needs at least one default footprint (`fitsFreeArea`).
 */
export function bedFreeRoom(bed: Pick<Bed, "width" | "height" | "paths" | "cells" | "layout" | "cellSizeCm">, gridCellSizeCm: number): { freeCells: number; freeAreaCm2?: number; cellCm: number } {
  const freeCells = Math.max(0, bedCellCount(bed) - new Set(bed.paths ?? []).size - bed.cells.length);
  const cellCm = bedCellCm(bed, gridCellSizeCm);
  if (bedLayout(bed) !== "free") return { freeCells, cellCm };
  return { freeCells, cellCm, freeAreaCm2: freeCells * cellCm * cellCm };
}

/** A crop's default footprint fits into `freeAreaCm2` of a free bed (by area, not by shape). */
export function fitsFreeArea(freeAreaCm2: number, plant: Pick<Plant, "spacingCm" | "rowSpacingCm"> | undefined, cellCm: number): boolean {
  const { w, h } = stationRect(plant, cellCm);
  return freeAreaCm2 + 1e-6 >= w * h * cellCm * cellCm;
}

/** The largest free bed at `cellCm`, in m² (the cell cap times the cell's area): the dialog's "at most" hint. */
export function largestFreeBedM2(cellCm: number): number {
  return (GRID_LIMITS.freeBedCells * cellCm * cellCm) / 10_000;
}

/**
 * Why the bed dialog cannot save a free bed of `cols × rows` cells, or null
 * (design §7.1): above the cell cap, or the bed's crops (switching an
 * existing bed to free) over the byte budget. Uses the same check as the store.
 */
export function freeDraftRefusal(
  bed: Bed | undefined,
  layout: GrownAs,
  cellCm: number,
  cols: number,
  rows: number,
  gardens: readonly Garden[],
): FreeBedRefusal | null {
  if (layout !== "free") return null;
  const base: Bed = bed ?? { id: "\u0000new", name: "", x: 0, y: 0, width: 0, height: 0, environmentType: "outdoor_bed", cells: [], plantings: [] };
  const after: Bed = { ...base, layout: "free", cellSizeCm: cellCm, width: cols, height: rows };
  return freeBedRefusal(bed, after, gardens);
}

/** Share of the per-bed byte budget a free bed uses, 0..∞ (the editor shows it from 80 %). */
export function freeBudgetUse(bed: Pick<Bed, "cells" | "layout" | "cellSizeCm" | "intercrops">): number {
  if (bedLayout(bed) !== "free") return 0;
  return freeBedBytes(bed) / GRID_LIMITS.freeBedBytes;
}
