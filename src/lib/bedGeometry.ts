import type { Bed, CellPlanting } from "@/types/garden";

export const SQUARE_FOOT_EDGE_CM = 30.48;
export const MAX_SQUARE_GRID_CELLS = 50_000;

export function validSquareSizeCm(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 && value <= 5000;
}

export function bedCellSizeCm(bed: Pick<Bed, "squareSizeCm">, gridCellSizeCm: number): number {
  return validSquareSizeCm(bed.squareSizeCm) ? bed.squareSizeCm : gridCellSizeCm;
}

export function cellPlantCount(cell: Pick<CellPlanting, "plantCount">): number {
  const count = cell.plantCount;
  return typeof count === "number" && Number.isSafeInteger(count) && count > 0 ? count : 1;
}

export function bedPlantCount(bed: Pick<Bed, "cells" | "squareSizeCm">): number {
  if (!validSquareSizeCm(bed.squareSizeCm)) return bed.cells.length;
  return bed.cells.reduce((sum, cell) => sum + cellPlantCount(cell), 0);
}
