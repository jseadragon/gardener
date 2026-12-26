import { memo, useId, useMemo } from "react";
import type { Bed } from "@/types/garden";
import type { Plant } from "@/types/plant";
import { familyColors, familyOf } from "@/data/plantFamilies";
import { freePlantings, mainRect, mergeRects, type FreePlanting } from "@/lib/freeBeds";
import { plantSymbolDefs } from "@/components/ui/PlantIcon";
import { plantSymbolId } from "@/components/site/SiteBedContents";
import { cn } from "@/lib/cn";

interface Props {
  bed: Bed;
  /** The bed's own cell size (lib/plantCounts.ts bedCellCm). */
  cellCm: number;
  /** Screen (or page) pixels per cm. */
  scale: number;
  plantMap: Map<string, Plant>;
  /** Names to write on a planting, longest first: the first one that fits is used. */
  namesOf?: (planting: FreePlanting) => string[];
  /** Only paths and plantings: the caller draws ground and frame. */
  bare?: boolean;
  className?: string;
}

const ICON_MAX_PX = 32;
const ICON_MIN_PX = 6;
const FONT_PX = 11;
const PAD_PX = 3;
/** Rough width of a character at font size 1: only decides whether a name fits. */
const CHAR = 0.6;
const THIN = { vectorEffect: "non-scaling-stroke" } as const;

/** Icon and name in a `w × h` px box, from its top left: below each other, else side by side; null when the name does not fit. */
export function placeName(w: number, h: number, icon: number, name: string): { iconX: number; iconY: number; textX: number; textY: number; anchor: "middle" | "start" } | null {
  const text = [...name].length * CHAR * FONT_PX;
  if (text + 2 * PAD_PX <= w && icon + FONT_PX + 3 * PAD_PX <= h) {
    const top = (h - icon - PAD_PX - FONT_PX) / 2;
    return { iconX: (w - icon) / 2, iconY: top, textX: w / 2, textY: top + icon + PAD_PX + FONT_PX / 2, anchor: "middle" };
  }
  if (icon + text + 3 * PAD_PX <= w && FONT_PX <= h) {
    const left = (w - icon - PAD_PX - text) / 2;
    return { iconX: left, iconY: (h - icon) / 2, textX: left + icon + PAD_PX, textY: h / 2, anchor: "start" };
  }
  return null;
}

/**
 * A free bed as a still picture, to scale: one shape per planting with its
 * icon and, for print, its name (design plant-counts §7.3). For views that
 * show a bed without editing it: overview card, print, the plan on Heute.
 * The caller names the bed, so the picture is hidden from screen readers.
 */
export const FreeBedPicture = memo(function FreeBedPicture({ bed, cellCm, scale, plantMap, namesOf, bare = false, className }: Props) {
  const prefix = `fp${useId().replace(/[^a-zA-Z0-9_-]/g, "")}-`;
  const plantings = freePlantings(bed.cells);
  const pathRects = useMemo(() => mergeRects(bed.paths ?? []), [bed.paths]);
  const symbols = useMemo(() => {
    const ids = new Set<string>();
    for (const g of plantings) {
      const id = plantSymbolId(g.plantId, plantMap.get(g.plantId));
      if (id) ids.add(id);
    }
    return plantSymbolDefs(ids, prefix);
  }, [plantings, plantMap, prefix]);
  // Everything is laid out in pixels, so icons and names keep their size at any scale.
  const cell = cellCm * scale;
  const width = bed.width * cell;
  const height = bed.height * cell;

  return (
    <svg data-free-picture viewBox={`0 0 ${width} ${height}`} width={width} height={height} aria-hidden="true" className={cn("block h-auto shrink-0", className)}>
      {symbols && <defs dangerouslySetInnerHTML={{ __html: symbols }} />}
      {!bare && <rect width={width} height={height} className="fill-white/70 dark:fill-white/[0.03] print:fill-white" />}
      {pathRects.map((r) => (
        <rect key={`p${r.x}-${r.y}`} x={r.x * cell} y={r.y * cell} width={r.w * cell} height={r.h * cell} className="fill-gray-300/70 dark:fill-white/10 print:fill-gray-300" />
      ))}
      {plantings.map((g) => {
        const plant = plantMap.get(g.plantId);
        const color = plant?.color ?? familyColors[familyOf(g.plantId, plant)];
        const main = mainRect(g.rects)!;
        const [x, y, w, h] = [main.x * cell, main.y * cell, main.w * cell, main.h * cell];
        const icon = Math.min(w * 0.78, h * 0.78, ICON_MAX_PX);
        let name: string | undefined;
        let at: ReturnType<typeof placeName> = null;
        for (const n of namesOf?.(g) ?? []) {
          at = placeName(w, h, icon, n);
          if (at) {
            name = n;
            break;
          }
        }
        const place = at ?? { iconX: (w - icon) / 2, iconY: (h - icon) / 2, textX: 0, textY: 0, anchor: "middle" as const };
        const symbol = plantSymbolId(g.plantId, plant);
        return (
          <g key={g.id} data-planting={g.plantingId ?? g.id}>
            {g.rects.map((r) => (
              <rect
                key={`${r.x}-${r.y}`}
                x={r.x * cell}
                y={r.y * cell}
                width={r.w * cell}
                height={r.h * cell}
                fill={color}
                fillOpacity={0.25}
                // Mixed with the text colour, so pale crops keep an edge on light ground (as in FreeBedCanvas).
                style={{ stroke: `color-mix(in oklab, ${color} 70%, currentColor)` }}
                strokeWidth={1}
                {...THIN}
              />
            ))}
            {icon >= ICON_MIN_PX && (symbol ? (
              <use href={`#${prefix}${symbol}`} x={x + place.iconX} y={y + place.iconY} width={icon} height={icon} />
            ) : plant && (
              <text x={x + place.iconX + icon / 2} y={y + place.iconY + icon / 2} fontSize={icon * 0.8} textAnchor="middle" dominantBaseline="central">{plant.icon}</text>
            ))}
            {name && (
              <text x={x + place.textX} y={y + place.textY} fontSize={FONT_PX} textAnchor={place.anchor} dominantBaseline="central" className="fill-gray-900 font-medium dark:fill-gray-100 print:fill-black">
                {name}
              </text>
            )}
          </g>
        );
      })}
      {!bare && <rect width={width} height={height} fill="none" strokeWidth={2} {...THIN} className="stroke-earth-500 dark:stroke-earth-300/70 print:stroke-black" />}
    </svg>
  );
});
