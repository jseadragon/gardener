import { memo, useMemo } from "react";
import { bedForecastKg } from "@/lib/metrics";
import { useTranslation } from "react-i18next";
import type { Bed } from "@/types/garden";
import type { Plant } from "@/types/plant";
import { useFormat } from "@/hooks/useFormat";
import { cn } from "@/lib/cn";
import { bedLayout, plantsInBed } from "@/lib/plantCounts";
import { TriangleAlert } from "lucide-react";
import { Badge } from "@/components/ui/Badge";

interface Props {
  bed: Bed;
  plantMap: Map<string, Plant>;
  gridCellSizeCm: number;
  /** Good neighbour pairs; null where no neighbour analysis runs: the figure is left out. */
  companionPairs: number | null;
  conflictPairs: number;
  className?: string;
}

/**
 * Bed key figures: occupancy, species (classic beds) or plants of both layers (square and free
 * beds, which count them: design plant-counts §6, plantsInBed), forecast yield, neighbour pairs.
 */
export const BedStats = memo(function BedStats({ bed, plantMap, gridCellSizeCm, companionPairs, conflictPairs, className = "" }: Props) {
  const { t } = useTranslation();
  const { formatPercent, formatWeight, formatNumber } = useFormat();
  const counted = bedLayout(bed) !== "grid";

  const stats = useMemo(() => {
    const paths = new Set(bed.paths ?? []).size;
    const usable = Math.max(1, bed.width * bed.height - paths);
    // Same forecast as every other page (lib/metrics bedForecastKg).
    const yieldKg = bedForecastKg(bed, plantMap, gridCellSizeCm);
    const species = new Set<string>();
    for (const cell of bed.cells) if (plantMap.has(cell.plantId)) species.add(cell.plantId);
    const plants = counted ? plantsInBed(bed, plantMap, gridCellSizeCm) : 0;
    return { occupancy: bed.cells.length / usable, species: species.size, plants, yieldGrams: yieldKg * 1000 };
  }, [bed, plantMap, gridCellSizeCm, counted]);

  const items = [
    { label: t("bedStats.occupancy"), value: formatPercent(stats.occupancy) },
    counted
      ? { label: t("bedStats.plantTotal"), value: formatNumber(stats.plants) }
      : { label: t("bedStats.species"), value: String(stats.species) },
    { label: t("bedStats.forecast"), value: `~${formatWeight(stats.yieldGrams)}` },
    ...(companionPairs === null ? [] : [{
      label: t("bedStats.neighbours"),
      value: (
        <>
          <span>{t("bedStats.goodPairs", { count: companionPairs })}</span>
          {conflictPairs > 0 && <Badge tone="warning" icon={TriangleAlert} className="ml-1.5 align-middle">{t("bedStats.conflictPairs", { count: conflictPairs })}</Badge>}
        </>
      ),
    }]),
  ];

  return (
    // Own container: four columns under the full-width grid, two in the narrow side pane next to a tall bed.
    <div className="@container">
    <dl className={cn("grid grid-cols-2 gap-x-4 gap-y-3 @md:grid-cols-4", className)}>
      {items.map((it) => (
        <div key={it.label} className="min-w-0">
          <dt className="text-xs text-gray-500 dark:text-gray-400">{it.label}</dt>
          <dd className="mt-0.5 text-sm font-medium text-gray-900 tabular-nums dark:text-gray-100">{it.value}</dd>
        </div>
      ))}
    </dl>
    </div>
  );
});
