import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Minus, Plus, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Checkbox } from "@/components/ui/Checkbox";
import { IconButton } from "@/components/ui/IconButton";
import { Input } from "@/components/ui/Input";
import { useFormat } from "@/hooks/useFormat";
import { usePlantName } from "@/hooks/usePlantName";
import { bedCellCm, defaultPerSquare, GRID_LIMITS, plantsInPlanting, squareDensity } from "@/lib/plantCounts";
import { useStore } from "@/store";
import type { SquareCountScope } from "@/store/gardenSlice";
import type { Bed, Planting } from "@/types/garden";
import type { Plant } from "@/types/plant";

interface Props {
  gardenId: string;
  bed: Bed;
  planting: Planting;
  cellKey: string;
  plant: Plant;
  gridCellSizeCm: number;
}

export function SquarePlantCount({ gardenId, bed, planting, cellKey, plant, gridCellSizeCm }: Props) {
  const { t } = useTranslation();
  const { formatNumber } = useFormat();
  const getPlantName = usePlantName();
  const setCount = useStore((s) => s.setSquarePlantCount);
  const [onlySquare, setOnlySquare] = useState(false);
  const [draft, setDraft] = useState<string | null>(null);
  const keys = planting.cells.length;
  const squareOnly = keys > 1 && onlySquare;
  const density = squareDensity(planting, plant, bed, gridCellSizeCm);
  const perSquare = squareOnly || Number.isInteger(density);
  const scope: SquareCountScope = squareOnly ? "square" : perSquare ? "perSquare" : "planting";
  const roundedDensity = Math.max(1, Math.round(density));
  const value = perSquare ? roundedDensity : plantsInPlanting(planting, plant, bed, gridCellSizeCm);
  const max = Math.floor(GRID_LIMITS.countPlants / (scope === "perSquare" ? Math.max(1, keys) : 1));
  const defaultCount = defaultPerSquare(plant, bedCellCm(bed, gridCellSizeCm));
  const caption = formatNumber(density, { minimumFractionDigits: 1, maximumFractionDigits: density < 0.1 ? 6 : 1 });
  const number = draft !== null && /^\d+$/.test(draft) ? Number(draft) : NaN;
  const invalid = draft !== null && draft !== "" && (!Number.isInteger(number) || number < 1 || number > max);

  const write = (n: number, target: SquareCountScope = scope) => setCount(gardenId, bed.id, planting.id, cellKey, n, target);
  const commit = () => {
    if (number >= 1 && number <= max && number !== value) write(number);
    setDraft(null);
  };

  return (
    <div className="space-y-1">
      <div className="flex items-end gap-1">
        <IconButton icon={Minus} label={t("planner.decreaseCount")} className="min-h-11 min-w-11"
          disabled={value <= 1} onClick={() => write(Math.min(max, value - 1))} />
        <Input
          label={t(perSquare ? "planner.perSquareField" : "planner.plantsInPlanting")}
          inputMode="numeric"
          autoComplete="off"
          className="text-center tabular-nums"
          wrapperClassName="min-w-0 flex-1"
          value={draft ?? String(value)}
          aria-invalid={invalid || undefined}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === "Enter") { e.preventDefault(); commit(); }
            if (e.key === "Escape") { e.stopPropagation(); setDraft(null); }
          }}
        />
        <IconButton icon={Plus} label={t("planner.increaseCount")} className="min-h-11 min-w-11"
          disabled={value >= max} onClick={() => write(value + 1)} />
      </div>
      <p className="text-xs text-gray-500 dark:text-gray-400">
        {invalid
          ? t("planner.countRange", { max: formatNumber(max) })
          : perSquare
            ? t("planner.perSquareDefault", { plant: getPlantName(plant.id), perSquare: formatNumber(defaultCount) })
            : t("planner.perSquareCaption", { perSquare: caption })}
      </p>
      {keys > 1 && (
        <Checkbox label={t("planner.thisSquareOnly")} checked={squareOnly} onChange={(e) => setOnlySquare(e.target.checked)} />
      )}
      {!perSquare && (
        <Button variant="ghost" size="sm" onClick={() => write(roundedDensity, "perSquare")}>{t("planner.perSquareAction")}</Button>
      )}
      {density > 2 * defaultCount && (
        <p role="note" className="flex items-center gap-1.5 text-xs text-warning">
          <TriangleAlert size={14} aria-hidden="true" className="shrink-0" />
          {t("validation.tooDense", { plant: getPlantName(plant.id), perSquare: formatNumber(density) })}
        </p>
      )}
    </div>
  );
}
