import { memo, useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import { useTranslation } from "react-i18next";
import { useDroppable } from "@dnd-kit/core";
import type { Bed } from "@/types/garden";
import type { Plant } from "@/types/plant";
import { useFormat } from "@/hooks/useFormat";
import { bedCellCm } from "@/lib/plantCounts";
import { freePlantingPlants, freePlantings, mainRect, mergeRects, type FreePlanting } from "@/lib/freeBeds";
import { plantSymbolMarkup } from "@/components/ui/PlantIcon";
import { plantSymbolId } from "@/components/site/SiteBedContents";
import { familyColors, familyOf } from "@/data/plantFamilies";
import type { GridMode } from "./BedGrid";

interface Props {
  /** The bed as shown: the stored bed (Now) or bedAt's month view. */
  bed: Bed;
  plantMap: Map<string, Plant>;
  getPlantName: (id: string) => string;
  /** The global cell size (Settings); a free bed always has its own. */
  gridCellSizeCm: number;
  mode: GridMode;
  /** The inspected key: the planting holding it is drawn selected. */
  selectedKey: string | null;
  /** A tap on a planting (its first key) or on the ground (that cell). */
  onActivate: (x: number, y: number) => void;
}

/** The light grid appears only from this many pixels per cell (design §7.3). */
const GRID_MIN_PX = 8;
/** Icons at most this large on screen, and only from this size. */
const ICON_MAX_PX = 44;
const ICON_MIN_PX = 14;
/** Labels need this much room on screen (width × height of the planting's main rectangle). */
const LABEL_MIN_W = 64;
const LABEL_MIN_H = 44;
const LABEL_PX = 12;

/** Usable canvas height: up to 60 % of the viewport (design §7.3), read once. */
function maxCanvasHeight(): number {
  return typeof window === "undefined" ? 480 : Math.max(200, Math.round(window.innerHeight * 0.6));
}

/**
 * A free bed (design plant-counts §7.3, stage 3a: read-only geometry). One SVG
 * in cm: the bed outline, a light grid from 8 px per cell, paths, and one
 * group per planting — its keys merged into rectangles, the crop's icon and,
 * when there is room, its name and plant count. Free beds never render
 * through BedGrid (one element per cell does not scale to a 10 cm grid).
 *
 * Plantings are buttons (Enter / Space select them for the inspector); a tap
 * on the ground reports that cell, so the planner can place the chosen crop
 * there. The whole canvas is a drop target for palette drags. Moving,
 * resizing and keyboard placement come with the editor (stage 3b).
 */
export const FreeBedCanvas = memo(function FreeBedCanvas({ bed, plantMap, getPlantName, gridCellSizeCm, mode, selectedKey, onActivate }: Props) {
  const { t } = useTranslation();
  const { formatArea, formatDimensions, formatPlantingSize } = useFormat();
  const cm = bedCellCm(bed, gridCellSizeCm);
  const W = Math.max(1, bed.width) * cm;
  const H = Math.max(1, bed.height) * cm;

  const wrapRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  // Read once: a later viewport change (address bar, keyboard) must not resize the bed under the finger.
  const [maxHeight] = useState(maxCanvasHeight);
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const measure = () => setWidth(el.clientWidth);
    measure();
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
    ro?.observe(el);
    return () => ro?.disconnect();
  }, []);
  // Pixels per cm: the bed fills the width and keeps its aspect ratio, up to maxHeight.
  const scale = Math.min((width || 320) / W, maxHeight / H);
  const cellPx = cm * scale;

  const { setNodeRef, isOver } = useDroppable({ id: `free-${bed.id}`, data: { bedId: bed.id, free: true } });

  const plantings = freePlantings(bed.cells);
  const pathRects = useMemo(() => mergeRects(bed.paths ?? []), [bed.paths]);
  const prefix = `fb-${bed.id.replace(/[^a-zA-Z0-9_-]/g, "")}-`;
  const symbols = useMemo(() => {
    const ids = new Set<string>();
    for (const g of plantings) {
      const id = plantSymbolId(g.plantId, plantMap.get(g.plantId));
      if (id) ids.add(id);
    }
    return [...ids].sort().map((id) => plantSymbolMarkup(id, `${prefix}${id}`)).filter(Boolean).join("");
  }, [plantings, plantMap, prefix]);

  const sizeOf = (g: FreePlanting): string => (g.rects.length === 1
    ? formatPlantingSize(g.rects[0].w * cm, g.rects[0].h * cm)
    : formatArea((g.keys.length * cm * cm) / 10_000));

  const ground = (e: MouseEvent<SVGRectElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    if (!(box.width > 0) || !(box.height > 0)) return;
    const x = Math.floor(((e.clientX - box.left) / box.width) * bed.width);
    const y = Math.floor(((e.clientY - box.top) / box.height) * bed.height);
    onActivate(Math.min(bed.width - 1, Math.max(0, x)), Math.min(bed.height - 1, Math.max(0, y)));
  };
  const key = (g: FreePlanting) => (e: KeyboardEvent<SVGGElement>) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    e.preventDefault();
    onActivate(g.anchor.x, g.anchor.y);
  };

  const stroke = { vectorEffect: "non-scaling-stroke" as const };
  return (
    <div ref={wrapRef} data-bed-grid data-free-bed className="w-full">
      <div ref={setNodeRef} className="mx-auto" style={{ width: W * scale, height: H * scale }}>
        <svg
          role="group"
          aria-label={t("planner.free.canvasLabel", { name: bed.name, size: formatDimensions(W, H) })}
          viewBox={`0 0 ${W} ${H}`}
          width={W * scale}
          height={H * scale}
          className={`block touch-manipulation overflow-visible ${isOver ? "rounded-sm ring-2 ring-garden-500" : ""}`}
        >
          <defs>
            <pattern id={`${prefix}grid`} patternUnits="userSpaceOnUse" width={cm} height={cm}>
              <path d={`M ${cm} 0 L 0 0 0 ${cm}`} fill="none" strokeWidth={1} {...stroke} className="stroke-earth-400/25 dark:stroke-white/10" />
            </pattern>
          </defs>
          {symbols && <defs dangerouslySetInnerHTML={{ __html: symbols }} />}
          {/* The ground: a tap here reports its cell (place mode places there). */}
          <rect
            data-ground
            width={W}
            height={H}
            onClick={ground}
            className={`fill-earth-50 dark:fill-earth-700/25 ${mode === "place" ? "cursor-copy" : "cursor-default"}`}
          />
          {cellPx >= GRID_MIN_PX && <rect width={W} height={H} fill={`url(#${prefix}grid)`} pointerEvents="none" />}
          {pathRects.map((r) => (
            <rect key={`p${r.x}-${r.y}`} x={r.x * cm} y={r.y * cm} width={r.w * cm} height={r.h * cm} pointerEvents="none" className="fill-gray-200/90 dark:fill-white/10" />
          ))}
          {plantings.map((g) => {
            const plant = plantMap.get(g.plantId);
            const color = plant?.color ?? familyColors[familyOf(g.plantId, plant)];
            const selected = selectedKey !== null && g.keys.includes(selectedKey);
            const main = mainRect(g.rects)!;
            const name = getPlantName(g.plantId);
            const count = freePlantingPlants(g, bed, plantMap, gridCellSizeCm);
            const label = `${name} · ${count}`;
            const wPx = main.w * cellPx;
            const hPx = main.h * cellPx;
            const iconPx = Math.min(ICON_MAX_PX, Math.min(wPx, hPx) * 0.7);
            const hasIcon = iconPx >= ICON_MIN_PX;
            const symbol = plantSymbolId(g.plantId, plant);
            // The label's rough width (0.6 em per character). Stacked under the icon when the
            // rectangle is tall enough, beside it in a row (a garlic or carrot row), else icon only.
            const labelPx = label.length * LABEL_PX * 0.6;
            const stacked = wPx >= Math.max(LABEL_MIN_W, labelPx + 8) && hPx >= LABEL_MIN_H + (hasIcon ? iconPx * 0.6 : 0);
            const rowIconPx = hasIcon ? Math.min(iconPx, 24) : 0;
            const inRow = !stacked && hPx >= LABEL_PX + 8 && wPx >= rowIconPx + labelPx + 20;
            const showLabel = stacked || inRow;
            const cx = (main.x + main.w / 2) * cm;
            const cy = (main.y + main.h / 2) * cm;
            const icon = (inRow ? rowIconPx : iconPx) / scale;
            // In a row the pair is centred: icon, 4 px gap, label.
            const rowLeft = cx - (rowIconPx + (hasIcon ? 4 : 0) + labelPx) / (2 * scale);
            const iconX = inRow ? rowLeft : cx - icon / 2;
            const iconY = stacked ? cy - (LABEL_PX * 0.9) / scale - icon / 2 : cy - icon / 2;
            return (
              <g
                key={g.id}
                role="button"
                tabIndex={0}
                aria-pressed={selected}
                aria-label={t("planner.free.a11yPlanting", { count, plant: g.variety ? `${name} · ${g.variety}` : name, size: sizeOf(g) })}
                data-planting={g.plantingId ?? g.id}
                onClick={(e) => { e.stopPropagation(); onActivate(g.anchor.x, g.anchor.y); }}
                onKeyDown={key(g)}
                className="group cursor-pointer text-gray-900 outline-none dark:text-white"
              >
                {g.rects.map((r) => (
                  <rect
                    key={`${r.x}-${r.y}`}
                    x={r.x * cm}
                    y={r.y * cm}
                    width={r.w * cm}
                    height={r.h * cm}
                    rx={Math.min(r.w, r.h) * cm * 0.08}
                    fill={color}
                    fillOpacity={selected ? 0.4 : 0.22}
                    // Mixed with the text colour, so pale crops (garlic, onion) keep an edge on light soil.
                    style={{ stroke: `color-mix(in oklab, ${color} 70%, currentColor)` }}
                    strokeWidth={selected ? 3 : 1.5}
                    {...stroke}
                    className="transition-[fill-opacity] group-hover:[fill-opacity:0.32] group-focus-visible:[stroke-width:3]"
                  />
                ))}
                {selected && (
                  <rect
                    x={main.x * cm}
                    y={main.y * cm}
                    width={main.w * cm}
                    height={main.h * cm}
                    fill="none"
                    strokeWidth={2}
                    strokeDasharray="4 3"
                    {...stroke}
                    className="stroke-garden-700 dark:stroke-garden-300"
                  />
                )}
                {hasIcon && (symbol ? (
                  <use href={`#${prefix}${symbol}`} x={iconX} y={iconY} width={icon} height={icon} pointerEvents="none" />
                ) : (
                  <text x={iconX + icon / 2} y={iconY + icon * 0.8} fontSize={icon * 0.8} textAnchor="middle" pointerEvents="none">{plant?.icon ?? "•"}</text>
                ))}
                {showLabel && (
                  <text
                    x={inRow ? rowLeft + (rowIconPx + (hasIcon ? 4 : 0)) / scale : cx}
                    y={inRow ? cy + (LABEL_PX * 0.35) / scale : cy + (hasIcon ? icon / 2 + LABEL_PX / scale : (LABEL_PX * 0.35) / scale)}
                    fontSize={LABEL_PX / scale}
                    textAnchor={inRow ? "start" : "middle"}
                    pointerEvents="none"
                    className="fill-gray-900 font-medium dark:fill-gray-100"
                  >
                    {label}
                  </text>
                )}
              </g>
            );
          })}
          <rect width={W} height={H} fill="none" strokeWidth={2} {...stroke} pointerEvents="none" className="stroke-earth-500 dark:stroke-earth-300/70" />
        </svg>
      </div>
    </div>
  );
});
