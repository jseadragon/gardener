import { memo, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useStore } from "@/store";
import { useShallow } from "zustand/react/shallow";
import { useFormat } from "@/hooks/useFormat";
import { useToday } from "@/hooks/useToday";
import { getPhaseWindows, harvestStatus, plantedHarvestWindow, seasonFrost, type HarvestStatus } from "@/lib/season";
import { autumnPhaseWindows } from "@/lib/advisor";
import { bedCellCm, bedLayout, plantsByCrop } from "@/lib/plantCounts";
import { freePlantingPlants, freePlantings } from "@/lib/freeBeds";
import { cn } from "@/lib/cn";
import { getFrostProtectionWeeks, type Bed } from "@/types/garden";
import type { Plant } from "@/types/plant";
import { PlantIconDisplay } from "@/components/ui/PlantIconDisplay";

interface Props {
  bed: Bed;
  plantMap: Map<string, Plant>;
  getPlantName: (id: string) => string;
  /** Selects the first cell of that crop (free beds: of that planting) in the grid. */
  onSelectCell: (x: number, y: number) => void;
  /** Free beds: the inspected key, so the row of its planting shows as selected. */
  selectedKey?: string | null;
}

const HARVEST_STATUS_KEY: Record<HarvestStatus, string> = {
  open: "planner.cropListHarvest",
  late: "planner.cropListHarvestLate",
  over: "planner.cropListHarvestOver",
};

/**
 * What stands in the bed, one row per crop: count and this season's harvest
 * window — from the cells' planting dates when set, else the same season
 * windows as the calendar (`getPhaseWindows` with the bed's frost protection). Fills the side pane next to a tall bed on wide
 * screens.
 *
 * Free beds (design plant-counts §7.3): one row per planting, with its size, under the canvas — the reliable way to
 * select a small planting there.
 */
export const BedCropList = memo(function BedCropList({ bed, plantMap, getPlantName, onSelectCell, selectedKey = null }: Props) {
  const { t } = useTranslation();
  const { formatArea, formatDate, formatPlantingSize } = useFormat();
  const free = bedLayout(bed) === "free";
  const { lastFrostDate, gridCellSizeCm } = useStore(useShallow((s) => ({ lastFrostDate: s.lastFrostDate, gridCellSizeCm: s.gridCellSizeCm })));
  const today = useToday();

  const rows = useMemo(() => {
    type Row = { id: string; plant: Plant; count: number; x: number; y: number; planted: string[]; variety?: string; size?: string; keys?: string[] };
    const byPlant = new Map<string, Row>();
    if (free) {
      // One row per planting, anchored at its first key; size from its rectangles.
      const cm = bedCellCm(bed, gridCellSizeCm);
      const plantedOf = new Map(bed.cells.map((c) => [`${c.cellX}-${c.cellY}`, c.plantedDate]));
      for (const g of freePlantings(bed.cells)) {
        const plant = plantMap.get(g.plantId);
        if (!plant) continue;
        const planted = plantedOf.get(g.keys[0]);
        byPlant.set(g.id, {
          id: g.id, plant, count: freePlantingPlants(g, bed, plantMap, gridCellSizeCm), x: g.anchor.x, y: g.anchor.y,
          planted: planted ? [planted] : [], variety: g.variety, keys: g.keys,
          size: g.rects.length === 1 ? formatPlantingSize(g.rects[0].w * cm, g.rects[0].h * cm) : formatArea((g.keys.length * cm * cm) / 10_000),
        });
      }
    } else {
      // Rows per crop, anchored at its first cell in bed.cells order; the count is its plants
      // (lib/plantCounts.ts: one per cell in classic beds, the planting's count where set).
      const plants = plantsByCrop(bed, bed.cells, plantMap, gridCellSizeCm);
      for (const cell of bed.cells) {
        const plant = plantMap.get(cell.plantId);
        if (!plant) continue;
        const row = byPlant.get(plant.id) ?? { id: plant.id, plant, count: plants.get(plant.id) ?? 0, x: cell.cellX, y: cell.cellY, planted: [] };
        if (cell.plantedDate) row.planted.push(cell.plantedDate);
        byPlant.set(plant.id, row);
      }
    }
    const frostProtectionWeeks = getFrostProtectionWeeks(bed);
    const frost = seasonFrost(lastFrostDate, today);
    return [...byPlant.values()]
      .map((r) => {
        // Real planting dates win (the harvest log follows them, as does the
        // sufficiency forecast): earliest planting + min days … latest + max days.
        const planted = plantedHarvestWindow(r.plant, r.planted, { lastFrostDate, now: today, protectionWeeks: frostProtectionWeeks });
        if (planted) return { ...r, window: planted };
        // Spring harvest and, for autumn-sown crops, the autumn harvest: show the
        // one still ahead or running (lamb's lettuce in October → autumn/winter).
        const spring = getPhaseWindows(r.plant, frost, { frostProtectionWeeks }).find((w) => w.phase === "harvest") ?? null;
        const autumn = autumnPhaseWindows(r.plant.id, frost.getFullYear(), frostProtectionWeeks, bed.environmentType, r.plant).find((w) => w.phase === "harvest") ?? null;
        const window = autumn && (!spring || spring.end < today) ? autumn : spring;
        return { ...r, window };
      })
      // Crops without a seasonal window (perennials) go last.
      .sort((a, b) => (a.window?.start.getTime() ?? Infinity) - (b.window?.start.getTime() ?? Infinity));
  }, [bed, free, plantMap, gridCellSizeCm, lastFrostDate, today, formatArea, formatPlantingSize]);

  // "Mai" for a single month, "Jun–Nov" otherwise (unspaced en dash, DESIGN_SYSTEM §13).
  const range = (start: Date, end: Date) => {
    const a = formatDate(start, "month");
    const b = formatDate(end, "month");
    return a === b ? a : `${a}–${b}`;
  };

  if (rows.length === 0) return null;

  return (
    <section className="border-t border-gray-100 px-3 py-4 sm:px-4 dark:border-white/5" aria-labelledby={`crops-${bed.id}`}>
      <h3 id={`crops-${bed.id}`} className="mb-2 text-sm font-semibold text-gray-900 dark:text-gray-100">{t("planner.cropListTitle")}</h3>
      <ul className="divide-y divide-gray-100 dark:divide-white/5">
        {rows.map(({ id, plant, count, x, y, window, variety, size, keys }) => {
          const selected = !!keys && selectedKey !== null && keys.includes(selectedKey);
          return (
          <li key={id}>
            <button
              type="button"
              onClick={() => onSelectCell(x, y)}
              aria-pressed={free ? selected : undefined}
              className={cn(
                "-mx-2 flex min-h-11 w-[calc(100%+1rem)] items-center gap-3 rounded-lg px-2 py-1.5 text-left hover:bg-gray-50 dark:hover:bg-white/5",
                selected && "bg-garden-50 ring-1 ring-garden-600 hover:bg-garden-50 dark:bg-garden-500/15 dark:ring-garden-400 dark:hover:bg-garden-500/15",
              )}
            >
              <PlantIconDisplay plantId={plant.id} emoji={plant.icon} size={24} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium text-gray-900 dark:text-gray-100">
                  {getPlantName(plant.id)}
                  {variety && <span className="font-normal text-gray-500 dark:text-gray-400"> · {variety}</span>}
                </span>
                <span className="block text-xs text-gray-500 dark:text-gray-400">
                  {t("planner.cropListCount", { count })}
                  {size && <> · {size}</>}
                  {/* Over (past the late grace): the cells are free to clear. Late: still listed on Heute and Kalender, the same "Zügig ernten". */}
                  {window && <> · {t(HARVEST_STATUS_KEY[harvestStatus(window, today)], { range: range(window.start, window.end) })}</>}
                </span>
              </span>
            </button>
          </li>
          );
        })}
      </ul>
    </section>
  );
});
