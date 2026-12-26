import { memo } from "react";
import type { Bed } from "@/types/garden";
import type { Plant } from "@/types/plant";
import { familyColors, familyOf } from "@/data/plantFamilies";
import { hasPlantSvg } from "@/components/ui/PlantIcon";
import { bedLayout } from "@/lib/plantCounts";
import { freePlantings, mainRect, mergeRects } from "@/lib/freeBeds";
import { useRenderProbe } from "./renderProbe";

interface Props {
  bed: Bed;
  /** The bed's own cell size (lib/plantCounts.ts bedCellCm). */
  cellCm: number;
  detail: "icon" | "dot" | "soil";
  plantMap: Map<string, Plant>;
  /** Prefix of the plant <symbol> ids in this renderer's <defs>. */
  symbolPrefix: string;
  /** Screen pixels per cm (the zoom bucket): free beds size their icons by the planting, not the cell. */
  pxPerCm?: number;
}

/** A free-bed planting's icon on the map from this many screen pixels (its main rectangle's shorter side). */
const FREE_ICON_MIN_PX = 18;

/** The SVG icon id a plant is drawn with: its own, or a custom plant's catalogue icon; null = family dot. */
export function plantSymbolId(plantId: string, plant: Plant | undefined): string | null {
  if (hasPlantSvg(plantId)) return plantId;
  if (plant && hasPlantSvg(plant.icon)) return plant.icon;
  return null;
}

/**
 * A bed's crops and paths in its local frame (cells × cellCm), memoised per
 * bed on its cells, paths and the level of detail (§6.4): plant icons as
 * `<use>` of one shared symbol per plant, family-colour dots when cells are
 * small, nothing below 5 px per cell (the bed is then plain soil).
 *
 * Free beds (design plant-counts §7.3, §10) draw one group per planting: its
 * keys merged into rectangles in the crop's colour and one icon when the
 * planting is large enough on screen, so a 2,000-cell bed costs a few dozen
 * nodes and keeps the map's element budget.
 */
export const SiteBedContents = memo(function SiteBedContents({ bed, cellCm, detail, plantMap, symbolPrefix, pxPerCm }: Props) {
  useRenderProbe("bedContents", bed.id);
  if (bedLayout(bed) === "free") return <FreeBedContents bed={bed} cellCm={cellCm} plantMap={plantMap} symbolPrefix={symbolPrefix} pxPerCm={pxPerCm} />;
  if (detail === "soil") return null;
  const paths = bed.paths ?? [];
  return (
    <g aria-hidden="true">
      {paths.map((key) => {
        const [cx, cy] = key.split("-").map(Number);
        return <rect key={key} x={cx * cellCm} y={cy * cellCm} width={cellCm} height={cellCm} className="fill-gray-100/80 dark:fill-white/10" />;
      })}
      {bed.cells.map((c) => {
        const plant = plantMap.get(c.plantId);
        const x = c.cellX * cellCm;
        const y = c.cellY * cellCm;
        const symbol = detail === "icon" ? plantSymbolId(c.plantId, plant) : null;
        return symbol ? (
          <use key={`${c.cellX}-${c.cellY}`} href={`#${symbolPrefix}${symbol}`} x={x + cellCm * 0.11} y={y + cellCm * 0.11} width={cellCm * 0.78} height={cellCm * 0.78} />
        ) : (
          <circle
            key={`${c.cellX}-${c.cellY}`}
            cx={x + cellCm / 2}
            cy={y + cellCm / 2}
            r={cellCm * 0.3}
            fill={familyColors[familyOf(c.plantId, plant)]}
            className="dark:opacity-90"
          />
        );
      })}
    </g>
  );
}, (a, b) => a.bed.cells === b.bed.cells && a.bed.paths === b.bed.paths && a.bed.id === b.bed.id && a.cellCm === b.cellCm
  && a.bed.layout === b.bed.layout && a.detail === b.detail && a.plantMap === b.plantMap && a.symbolPrefix === b.symbolPrefix && a.pxPerCm === b.pxPerCm);

/** A free bed's crops on the map: one group per planting (see SiteBedContents). */
function FreeBedContents({ bed, cellCm, plantMap, symbolPrefix, pxPerCm }: Pick<Props, "bed" | "cellCm" | "plantMap" | "symbolPrefix" | "pxPerCm">) {
  const paths = mergeRects(bed.paths ?? []);
  return (
    <g aria-hidden="true">
      {paths.map((r) => (
        <rect key={`p${r.x}-${r.y}`} x={r.x * cellCm} y={r.y * cellCm} width={r.w * cellCm} height={r.h * cellCm} className="fill-gray-100/80 dark:fill-white/10" />
      ))}
      {freePlantings(bed.cells).map((g) => {
        const plant = plantMap.get(g.plantId);
        const color = familyColors[familyOf(g.plantId, plant)];
        const main = mainRect(g.rects)!;
        const side = Math.min(main.w, main.h) * cellCm;
        const symbol = pxPerCm === undefined || side * pxPerCm >= FREE_ICON_MIN_PX ? plantSymbolId(g.plantId, plant) : null;
        const icon = Math.min(side * 0.8, 60);
        const cx = (main.x + main.w / 2) * cellCm;
        const cy = (main.y + main.h / 2) * cellCm;
        return (
          <g key={g.id}>
            {g.rects.map((r) => (
              <rect key={`${r.x}-${r.y}`} x={r.x * cellCm} y={r.y * cellCm} width={r.w * cellCm} height={r.h * cellCm} fill={color} fillOpacity={0.35} className="dark:opacity-90" />
            ))}
            {symbol && <use href={`#${symbolPrefix}${symbol}`} x={cx - icon / 2} y={cy - icon / 2} width={icon} height={icon} />}
          </g>
        );
      })}
    </g>
  );
}
