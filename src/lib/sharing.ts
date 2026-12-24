import { cellPlantCount, MAX_SQUARE_GRID_CELLS, validSquareSizeCm } from "@/lib/bedGeometry";
import type { Bed, CellPlanting, Garden } from "@/types/garden";

interface SharedGardenTemplate {
  v: 1;
  name: string;
  beds: Array<{
    name: string;
    w: number;
    h: number;
    env: string;
    squareSizeCm?: number;
    paths?: string[];
    cells: Array<[number, number, string, number?, string?]>; // [x, y, plantId, count, variety]
  }>;
}

function gardenToTemplate(garden: Garden): SharedGardenTemplate {
  return {
    v: 1,
    name: garden.name,
    beds: garden.beds.map((b) => ({
      name: b.name,
      w: b.width,
      h: b.height,
      env: b.environmentType ?? "outdoor_bed",
      squareSizeCm: b.squareSizeCm,
      paths: b.squareSizeCm === undefined ? undefined : b.paths,
      cells: b.cells.map((c) => {
        const cell: SharedGardenTemplate["beds"][number]["cells"][number] = [c.cellX, c.cellY, c.plantId];
        if (b.squareSizeCm !== undefined) {
          cell[3] = cellPlantCount(c);
          if (c.variety) cell[4] = c.variety;
        }
        return cell;
      }),
    })),
  };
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
    if (template.beds.some((bed) => bed.squareSizeCm !== undefined && (
      !validSquareSizeCm(bed.squareSizeCm) || !Number.isSafeInteger(bed.w) || !Number.isSafeInteger(bed.h) ||
      bed.w < 1 || bed.h < 1 || bed.w * bed.h > MAX_SQUARE_GRID_CELLS
    ))) return null;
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

export function importTemplateToStore(
  template: SharedGardenTemplate,
  addGarden: (name: string) => string,
  addBed: (gardenId: string, bed: Omit<Bed, "id" | "cells">) => void,
  setCell: (gardenId: string, bedId: string, cell: CellPlanting) => void,
  getState: () => { gardens: Garden[] },
) {
  const gardenId = addGarden(`${template.name} (imported)`);
  for (let i = 0; i < template.beds.length; i++) {
    const bed = template.beds[i];
    addBed(gardenId, {
      name: bed.name,
      x: 0,
      y: i,
      width: bed.w,
      height: bed.h,
      environmentType: bed.env as Bed["environmentType"],
      squareSizeCm: bed.squareSizeCm,
      paths: bed.paths,
    });
    const currentGarden = getState().gardens.find((g) => g.id === gardenId);
    const newBed = currentGarden?.beds[currentGarden.beds.length - 1];
    if (newBed) {
      for (const [x, y, plantId, count, variety] of bed.cells) {
        const cell = { cellX: x, cellY: y, plantId };
        setCell(gardenId, newBed.id, bed.squareSizeCm === undefined ? cell : { ...cell, plantCount: cellPlantCount({ plantCount: count }), variety });
      }
    }
  }
  return gardenId;
}
