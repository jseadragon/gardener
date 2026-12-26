import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { useShallow } from "zustand/react/shallow";
import { useStore } from "@/store";
import type { Bed, Planting } from "@/types/garden";
import { useFormat } from "@/hooks/useFormat";
import { bedCellCm, plantingLayout } from "@/lib/plantCounts";
import { mergeRects } from "@/lib/freeBeds";

/**
 * How big a planting is, as the planner says it (design plant-counts §5,
 * labels that count cells): in free beds its size — "120 × 20 cm" for a
 * rectangle, the area otherwise — and elsewhere its cells ("4 cells").
 */
export function usePlantingSize() {
  const { t } = useTranslation();
  const { formatArea, formatPlantingSize } = useFormat();
  const { gridCellSizeCm } = useStore(useShallow((s) => ({ gridCellSizeCm: s.gridCellSizeCm })));
  return useCallback((planting: Pick<Planting, "cells" | "status" | "grownAs">, bed: Pick<Bed, "layout" | "cellSizeCm">): string => {
    if (plantingLayout(planting, bed) !== "free") return t("season.cells", { count: planting.cells.length });
    const cm = bedCellCm(bed, gridCellSizeCm);
    const rects = mergeRects(planting.cells);
    return rects.length === 1
      ? formatPlantingSize(rects[0].w * cm, rects[0].h * cm)
      : formatArea((planting.cells.length * cm * cm) / 10_000);
  }, [t, formatArea, formatPlantingSize, gridCellSizeCm]);
}
