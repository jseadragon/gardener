import type { GardenSlice } from "@/store/gardenSlice";
import type { Bed, CellKey, Garden, Planting } from "@/types/garden";
import type { Plant } from "@/types/plant";
import { DEFAULT_METRIC_GRID_CM, effectiveCount, plantsInPlanting, sanitizeCellSize, withCount } from "./plantCounts";
import { cellKey, LIMITS, newPlantingId } from "./plantings";

type SharedCount = [plantsPerCell: number, block: number];
type SharedCell = [x: number, y: number, plantId: string, plantsPerCell?: number, block?: number];

interface SharedGardenTemplate {
  v: 1;
  name: string;
  beds: Array<{
    name: string;
    w: number;
    h: number;
    env: string;
    cs?: number;
    l?: "squares";
    cells: SharedCell[];
  }>;
}

function sharedBed(bed: Bed): SharedGardenTemplate["beds"][number] {
  const counts = new Map<string, SharedCount>();
  for (const planting of bed.plantings) {
    const count = effectiveCount(planting);
    const keys = planting.cells.length;
    if (!count || planting.status !== "growing" || keys === 0) continue;
    const total = plantsInPlanting(planting, undefined, bed, DEFAULT_METRIC_GRID_CM);
    const rounded = Math.round((count.plants / count.cells) * 100) / 100;
    const density = rounded > 0 && Math.round(rounded * keys) === total ? rounded : total / keys;
    // Keep each planting's rounding and count limit independent on import.
    counts.set(planting.id, [density, counts.size]);
  }
  const cs = sanitizeCellSize(bed.cellSizeCm);
  return {
    name: bed.name,
    w: bed.width,
    h: bed.height,
    env: bed.environmentType ?? "outdoor_bed",
    cs,
    l: cs !== undefined && bed.layout === "squares" ? "squares" : undefined,
    cells: bed.cells.map((cell) => {
      const count = cell.plantingId === undefined ? undefined : counts.get(cell.plantingId);
      return count
        ? [cell.cellX, cell.cellY, cell.plantId, ...count]
        : [cell.cellX, cell.cellY, cell.plantId];
    }),
  };
}

function gardenToTemplate(garden: Garden): SharedGardenTemplate {
  return { v: 1, name: garden.name, beds: garden.beds.map(sharedBed) };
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
    if (template?.v !== 1 || typeof template.name !== "string" || !template.name || !Array.isArray(template.beds) ||
      template.beds.some((bed) => !bed || typeof bed.name !== "string" || !Array.isArray(bed.cells))) {
      return null;
    }
    for (const bed of template.beds) {
      bed.cells = bed.cells.filter((row) => Array.isArray(row) && typeof row[2] === "string");
    }
    return template;
  } catch {
    return null;
  }
}

export function generateShareUrl(garden: Garden): string {
  const encoded = encodeGardenToUrl(garden);
  const base = window.location.origin + window.location.pathname;
  return `${base}#/import?t=${encodeURIComponent(encoded)}`;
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

interface ShareImportActions extends Pick<GardenSlice, "addGarden" | "addBed" | "setBedPlantings"> {
  getState: () => Pick<GardenSlice, "gardens"> & { gridCellSizeCm?: number };
  plantMap?: ReadonlyMap<string, Plant>;
}

function templatePlantings(rows: SharedCell[], bed: Bed, season: string, grid: number, plantMap?: ReadonlyMap<string, Plant>): Planting[] {
  // The last valid row for a square wins, as in the former setCell import.
  const byCell = new Map<CellKey, { plantId: string; density?: number; block?: number }>();
  for (const row of rows) {
    if (!Array.isArray(row)) continue;
    const [x, y, plantId, rawDensity, rawBlock] = row;
    if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x >= bed.width || y >= bed.height) continue;
    if (typeof plantId !== "string" || !plantId || plantId.length > 64) continue;
    const density = typeof rawDensity === "number" && Number.isFinite(rawDensity) && rawDensity > 0 && rawDensity <= LIMITS.countPlants
      ? rawDensity : undefined;
    const block = density !== undefined && typeof rawBlock === "number" && Number.isSafeInteger(rawBlock) && rawBlock >= 0 && rawBlock < LIMITS.linkBedCells
      ? rawBlock : undefined;
    byCell.set(cellKey(x, y), { plantId, density, block });
  }
  const blocks = new Map<string, { plantId: string; density?: number; cells: CellKey[] }>();
  for (const [key, row] of byCell) {
    const blockKey = JSON.stringify([row.plantId, row.density, row.block]);
    const block = blocks.get(blockKey);
    if (block) block.cells.push(key);
    else blocks.set(blockKey, { ...row, cells: [key] });
  }
  const updatedAt = new Date().toISOString();
  return Array.from(blocks.values(), ({ plantId, density, cells }) => {
    const planting: Planting = {
      id: newPlantingId(), plantId, cells, season, status: "growing", origin: "template", updatedAt,
    };
    return density === undefined ? planting : withCount(planting, density * cells.length, plantMap?.get(plantId), bed, grid);
  });
}

/** Imports the template as a new garden with growing plantings. */
export function importTemplateToStore(template: SharedGardenTemplate, actions: ShareImportActions): string {
  const { addGarden, addBed, setBedPlantings, getState, plantMap } = actions;
  const gardenId = addGarden(`${template.name} (imported)`);
  for (let i = 0; i < template.beds.length; i++) {
    const bed = template.beds[i];
    const width = linkBedSide(bed.w);
    const height = linkBedSide(bed.h);
    if (width === undefined || height === undefined || isLinkBedTooLarge(bed)) continue;
    const cellSizeCm = sanitizeCellSize(bed.cs);
    const bedId = addBed(gardenId, {
      name: bed.name, x: 0, y: i, width, height,
      environmentType: bed.env as Bed["environmentType"],
      cellSizeCm,
      layout: cellSizeCm !== undefined && bed.l === "squares" ? "squares" : undefined,
    });
    if (!bedId || !Array.isArray(bed.cells)) continue;
    const { gardens, gridCellSizeCm = DEFAULT_METRIC_GRID_CM } = getState();
    const garden = gardens.find((g) => g.id === gardenId);
    const created = garden?.beds.find((b) => b.id === bedId);
    if (garden && created) {
      setBedPlantings(gardenId, bedId, templatePlantings(bed.cells, created, garden.season, gridCellSizeCm, plantMap));
    }
  }
  return gardenId;
}
