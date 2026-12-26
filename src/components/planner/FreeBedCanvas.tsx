import { memo, useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent } from "react";
import { useTranslation } from "react-i18next";
import { useDroppable } from "@dnd-kit/core";
import { TriangleAlert } from "lucide-react";
import type { Bed, CellKey } from "@/types/garden";
import type { Plant } from "@/types/plant";
import { useFormat } from "@/hooks/useFormat";
import { bedCellCm } from "@/lib/plantCounts";
import {
  FREE_PLANTING_KEYS, boundingRect, freePlantingPlants, freePlantings, isRectangle, mainRect, mergeRects, moveReach, resizeReach, rotateRect, shiftKeys,
  takenKeys, rectKeys,
  type FreeEdge, type FreeEditRefusal, type FreePlanting, type Rect,
} from "@/lib/freeBeds";
import { plantSymbolDefs } from "@/components/ui/PlantIcon";
import { plantSymbolId } from "@/components/site/SiteBedContents";
import { familyColors, familyOf } from "@/data/plantFamilies";
import type { GridMode } from "./BedGrid";

/** What an edit of the canvas asks the planner for, and what it got. */
export type FreeEditResult = { ok: true } | { ok: false; refusal: FreeEditRefusal };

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
  /**
   * The editor (design §7.3): moves, resizes and rotations of the selected planting
   * end here with its new keys. Absent: read only (a past month).
   */
  onEdit?: (g: FreePlanting, keys: CellKey[]) => FreeEditResult;
  /** Delete on the selected planting (design §7.4: removed at once, with an undo toast). */
  onRemove?: (g: FreePlanting) => void;
  /** Escape: the selection ends. */
  onDeselect?: () => void;
  /** 1 = the bed fits the width (and 60 % of the viewport height); above, the canvas scrolls. */
  zoom?: number;
  /** Per planting id: the crops it conflicts with (a warning mark on the planting). */
  conflictPartners?: ReadonlyMap<string, string[]>;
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
/** Resize handles: a 44 px hit area whatever the planting's size (design §7.3), a small visible grip inside. */
const HANDLE_HIT_PX = 44;
const GRIP_LONG_PX = 18;
const GRIP_SHORT_PX = 6;
/** A press moves this far before it is a drag, so a tap still selects. */
const DRAG_SLOP_PX = 4;
const EDGES: FreeEdge[] = ["left", "right", "top", "bottom"];

/** Usable canvas height: up to 60 % of the viewport (design §7.3), read once. */
function maxCanvasHeight(): number {
  return typeof window === "undefined" ? 480 : Math.max(200, Math.round(window.innerHeight * 0.6));
}

interface Drag {
  id: string;
  kind: "move" | FreeEdge;
  pointerId: number;
  startX: number;
  startY: number;
  /** The stored keys the drag starts from. */
  keys: CellKey[];
  rect: Rect;
  taken: Set<CellKey>;
  moved: boolean;
  /** The keys of the latest preview: what a release commits. */
  latest: CellKey[] | null;
}

/** The planting nearest to `from` in a direction, by the centres of their main rectangles (keyboard focus). */
function nearestInDirection(from: FreePlanting, all: FreePlanting[], dir: "left" | "right" | "up" | "down"): FreePlanting | null {
  const centre = (g: FreePlanting) => {
    const r = mainRect(g.rects)!;
    return [r.x + r.w / 2, r.y + r.h / 2];
  };
  const [fx, fy] = centre(from);
  let best: FreePlanting | null = null;
  let bestScore = Infinity;
  for (const g of all) {
    if (g === from) continue;
    const [x, y] = centre(g);
    const dx = x - fx;
    const dy = y - fy;
    const along = dir === "left" ? -dx : dir === "right" ? dx : dir === "up" ? -dy : dy;
    const across = dir === "left" || dir === "right" ? Math.abs(dy) : Math.abs(dx);
    if (along <= 0) continue;
    // Straight ahead beats off to the side.
    const score = along + 2 * across;
    if (score < bestScore) { bestScore = score; best = g; }
  }
  return best;
}

/**
 * A free bed (design plant-counts §7.3, §7.4). One SVG in cm: the bed outline,
 * a light grid from 8 px per cell, paths, and one group per planting — its keys
 * merged into rectangles (a planting of another shape as their union), the
 * crop's icon and, when there is room, its name and plant count. Free beds
 * never render through BedGrid (one element per cell does not scale to 10 cm).
 *
 * The editor: a tap selects a planting; the selected one moves by dragging its
 * body and resizes by four edge handles (44 px hit areas, pointer capture).
 * Every change snaps to the grid, stops at a neighbour and at the bed's edge,
 * stays under the planting key cap, and goes through `onEdit` (the store
 * refuses a write past the byte budget). Keyboard: one tab stop over the
 * plantings; arrows move focus, or move the selected planting by one cell;
 * Shift + arrows resize it from the right or bottom edge; R rotates; Delete
 * removes; Escape ends the selection. Changes and refusals are announced in a
 * polite live region. A tap on the ground reports that cell (place mode).
 */
export const FreeBedCanvas = memo(function FreeBedCanvas({
  bed, plantMap, getPlantName, gridCellSizeCm, mode, selectedKey, onActivate, onEdit, onRemove, onDeselect, zoom = 1, conflictPartners,
}: Props) {
  const { t } = useTranslation();
  const { formatArea, formatDimensions, formatPlantingSize, formatLength, formatNumber } = useFormat();
  const cm = bedCellCm(bed, gridCellSizeCm);
  const W = Math.max(1, bed.width) * cm;
  const H = Math.max(1, bed.height) * cm;

  const wrapRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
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
  // Pixels per cm: the bed fills the width and keeps its aspect ratio, up to maxHeight; zoom scales from there.
  const fit = Math.min((width || 320) / W, maxHeight / H);
  const scale = fit * Math.max(1, zoom);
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
    return plantSymbolDefs(ids, prefix);
  }, [plantings, plantMap, prefix]);

  const sizeOf = (keys: readonly CellKey[], rects: readonly Rect[]): string => (rects.length === 1
    ? formatPlantingSize(rects[0].w * cm, rects[0].h * cm)
    : formatArea((keys.length * cm * cm) / 10_000));

  // --- editing --------------------------------------------------------------------------------
  /**
   * The planting as stored. A month view may show only part of a planting's keys (another
   * planting holds the rest that month), so every edit starts from the stored keys, never
   * from what is drawn; resize and rotate need the stored keys to be one rectangle.
   */
  const storedOf = (g: FreePlanting): { keys: CellKey[]; rect: Rect | null; whole: boolean } | null => {
    if (!onEdit || g.plantingId === undefined) return null;
    const p = bed.plantings.find((x) => x.id === g.plantingId);
    if (!p || p.status === "cleared" || p.cells.length === 0) return null;
    const keys = [...p.cells];
    return {
      keys,
      rect: isRectangle(keys) ? boundingRect(keys) : null,
      whole: keys.length === g.keys.length && g.keys.every((k) => p.cells.includes(k)),
    };
  };
  const editable = (g: FreePlanting): boolean => storedOf(g) !== null;
  /** What the planting must not cover: paths and every other planting shown. */
  const takenFor = (g: FreePlanting, own: readonly CellKey[]): Set<CellKey> => {
    const taken = takenKeys(bed, bed.cells);
    for (const k of g.keys) taken.delete(k);
    for (const k of own) taken.delete(k);
    return taken;
  };

  const [live, setLive] = useState<{ text: string; n: number }>({ text: "", n: 0 });
  const say = (text: string) => setLive((l) => ({ text, n: l.n + 1 }));
  const refusalText = (r: FreeEditRefusal | "unchanged") => t(`planner.free.refused.${r}`, { cells: formatNumber(FREE_PLANTING_KEYS) });
  // After a write the announcement reads the planting as stored (size, plants): when the new bed arrives.
  const [awaiting, setAwaiting] = useState<{ id: string; bed: Bed } | null>(null);
  const describe = (g: FreePlanting) => {
    const box = mainRect(g.rects)!;
    return t("planner.free.announce", {
      plant: getPlantName(g.plantId),
      size: sizeOf(g.keys, g.rects),
      count: freePlantingPlants(g, bed, plantMap, gridCellSizeCm),
      left: formatLength(box.x * cm),
      top: formatLength(box.y * cm),
    });
  };
  // State adjusted during render (React's pattern for derived updates), not an effect.
  if (awaiting && awaiting.bed !== bed) {
    setAwaiting(null);
    const g = plantings.find((p) => (p.plantingId ?? p.id) === awaiting.id);
    if (g) say(describe(g));
  }

  const commit = (g: FreePlanting, keys: CellKey[]) => {
    if (!onEdit) return;
    const result = onEdit(g, keys);
    if (result.ok) setAwaiting({ id: g.plantingId ?? g.id, bed });
    else say(refusalText(result.refusal));
  };

  const moveBy = (g: FreePlanting, dx: number, dy: number) => {
    const st = storedOf(g);
    if (!st) return;
    const reach = moveReach(bed, takenFor(g, st.keys), st.keys, dx, dy);
    if (reach.dx === 0 && reach.dy === 0) {
      say(refusalText(reach.stop ?? "unchanged"));
      return;
    }
    commit(g, shiftKeys(st.keys, reach.dx, reach.dy));
  };
  const resizeBy = (g: FreePlanting, edge: FreeEdge, delta: number) => {
    const st = storedOf(g);
    if (!st) return;
    if (!st.rect) { say(t("planner.free.notRect")); return; }
    const reach = resizeReach(bed, takenFor(g, st.keys), st.rect, edge, delta);
    const r = reach.rect;
    if (r.w === st.rect.w && r.h === st.rect.h) {
      say(refusalText(reach.stop ?? "unchanged"));
      return;
    }
    commit(g, rectKeys(r));
  };
  const rotate = (g: FreePlanting) => {
    const st = storedOf(g);
    if (!st) return;
    if (!st.rect) { say(t("planner.free.notRect")); return; }
    const turned = rotateRect(bed, takenFor(g, st.keys), st.rect);
    if ("refusal" in turned) { say(refusalText(turned.refusal)); return; }
    commit(g, rectKeys(turned.rect));
  };

  // Pointer drags: the body moves, a handle resizes. The preview is local until the pointer is released.
  const drag = useRef<Drag | null>(null);
  const [preview, setPreview] = useState<{ id: string; keys: CellKey[] } | null>(null);
  // The click a browser may send after a drag must not select something else. It comes before any new press,
  // so the next pointerdown in the canvas lifts the block.
  const suppressClick = useRef(false);
  const clickSuppressed = () => {
    const blocked = suppressClick.current;
    suppressClick.current = false;
    return blocked;
  };

  const startDrag = (e: PointerEvent<SVGElement>, g: FreePlanting, kind: "move" | FreeEdge) => {
    if (e.button !== 0) return;
    const st = storedOf(g);
    if (!st) return;
    // A handle sits inside the body: its press must not start a second drag there.
    e.stopPropagation();
    if (kind !== "move" && !st.rect) return;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    drag.current = {
      id: g.plantingId ?? g.id, kind, pointerId: e.pointerId, startX: e.clientX, startY: e.clientY,
      keys: st.keys, rect: st.rect ?? boundingRect(st.keys)!, taken: takenFor(g, st.keys), moved: false, latest: null,
    };
  };
  const dragMove = (e: PointerEvent<SVGElement>) => {
    const d = drag.current;
    if (!d || d.pointerId !== e.pointerId) return;
    e.stopPropagation();
    const px = e.clientX - d.startX;
    const py = e.clientY - d.startY;
    if (!d.moved && Math.hypot(px, py) < DRAG_SLOP_PX) return;
    d.moved = true;
    const cx = Math.round(px / cellPx);
    const cy = Math.round(py / cellPx);
    let keys: CellKey[];
    if (d.kind === "move") {
      const reach = moveReach(bed, d.taken, d.keys, cx, cy);
      keys = shiftKeys(d.keys, reach.dx, reach.dy);
    } else {
      const delta = d.kind === "left" ? -cx : d.kind === "right" ? cx : d.kind === "top" ? -cy : cy;
      keys = rectKeys(resizeReach(bed, d.taken, d.rect, d.kind, delta).rect);
    }
    d.latest = keys;
    setPreview({ id: d.id, keys });
  };
  const endDrag = (e: PointerEvent<SVGElement>) => {
    const d = drag.current;
    if (!d || d.pointerId !== e.pointerId) return;
    e.stopPropagation();
    drag.current = null;
    setPreview(null);
    if (!d.moved) return;
    suppressClick.current = true;
    const g = plantings.find((x) => (x.plantingId ?? x.id) === d.id);
    const keys = d.latest;
    if (g && keys && !(keys.length === d.keys.length && keys.every((k, i) => k === d.keys[i]))) {
      commit(g, keys);
    }
  };
  const cancelDrag = (e: PointerEvent<SVGElement>) => {
    e.stopPropagation();
    drag.current = null;
    setPreview(null);
  };

  // --- selection and keyboard -----------------------------------------------------------------
  const selectedG = selectedKey !== null ? plantings.find((g) => g.keys.includes(selectedKey)) ?? null : null;
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const stopId = selectedG?.id ?? (focusedId && plantings.some((g) => g.id === focusedId) ? focusedId : null) ?? plantings[0]?.id ?? null;
  const focusPlanting = (g: FreePlanting) => {
    setFocusedId(g.id);
    svgRef.current?.querySelector<SVGGElement>(`[data-planting-key="${CSS.escape(g.id)}"]`)?.focus();
  };

  const ground = (e: MouseEvent<SVGRectElement>) => {
    if (clickSuppressed()) return;
    const box = e.currentTarget.getBoundingClientRect();
    if (!(box.width > 0) || !(box.height > 0)) return;
    const x = Math.floor(((e.clientX - box.left) / box.width) * bed.width);
    const y = Math.floor(((e.clientY - box.top) / box.height) * bed.height);
    onActivate(Math.min(bed.width - 1, Math.max(0, x)), Math.min(bed.height - 1, Math.max(0, y)));
  };
  const onKey = (g: FreePlanting, selected: boolean) => (e: KeyboardEvent<SVGGElement>) => {
    if (e.target !== e.currentTarget || e.ctrlKey || e.metaKey || e.altKey) return;
    const arrows: Record<string, [number, number, "left" | "right" | "up" | "down"]> = {
      ArrowLeft: [-1, 0, "left"], ArrowRight: [1, 0, "right"], ArrowUp: [0, -1, "up"], ArrowDown: [0, 1, "down"],
    };
    const arrow = arrows[e.key];
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      onActivate(g.anchor.x, g.anchor.y);
    } else if (e.key === "Escape" && drag.current) {
      // Esc during a pointer drag cancels the drag only: the planting stays where it is stored and selected
      // (the planner's window Escape handler would end the selection, and with it the pointer handlers).
      e.preventDefault();
      e.stopPropagation();
      drag.current = null;
      setPreview(null);
    } else if (e.key === "Escape" && selected && onDeselect) {
      e.preventDefault();
      onDeselect();
    } else if (arrow && selected && editable(g)) {
      e.preventDefault();
      if (e.shiftKey) resizeBy(g, arrow[0] !== 0 ? "right" : "bottom", arrow[0] + arrow[1]);
      else moveBy(g, arrow[0], arrow[1]);
    } else if (arrow) {
      e.preventDefault();
      const next = nearestInDirection(g, plantings, arrow[2]);
      if (next) focusPlanting(next);
    } else if ((e.key === "r" || e.key === "R") && selected && editable(g)) {
      e.preventDefault();
      rotate(g);
    } else if ((e.key === "Delete" || e.key === "Backspace") && selected && editable(g) && onRemove) {
      e.preventDefault();
      onRemove(g);
    }
  };

  const stroke = { vectorEffect: "non-scaling-stroke" as const };
  return (
    <div
      ref={wrapRef}
      data-bed-grid
      data-free-bed
      onPointerDownCapture={() => { suppressClick.current = false; }}
      className={zoom > 1 ? "w-full overflow-auto overscroll-contain" : "w-full"}
      style={zoom > 1 ? { maxHeight } : undefined}
    >
      <div ref={setNodeRef} className="mx-auto" style={{ width: W * scale, height: H * scale }}>
        <svg
          ref={svgRef}
          role="group"
          // Focus lands here after the last planting is removed (no tab stop of its own).
          tabIndex={-1}
          aria-label={t("planner.free.canvasLabel", { name: bed.name, size: formatDimensions(W, H) })}
          aria-describedby={onEdit ? `${prefix}keys` : undefined}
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
            const selected = selectedG === g;
            const st = selected ? storedOf(g) : null;
            const canEdit = st !== null;
            // Only the selected planting is dragged: a preview left behind by a lost selection is never drawn.
            const shown = preview && selected && preview.id === (g.plantingId ?? g.id) ? preview.keys : g.keys;
            const rects = shown === g.keys ? g.rects : mergeRects(shown);
            const main = mainRect(rects)!;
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
            const partners = g.plantingId !== undefined ? conflictPartners?.get(g.plantingId) : undefined;
            const plantLabel = g.variety ? `${name} · ${g.variety}` : name;
            const a11y = t("planner.free.a11yPlanting", { count, plant: plantLabel, size: sizeOf(g.keys, g.rects) })
              + (partners?.length ? `, ${t("planner.conflictWith", { plants: partners.map(getPlantName).join(", ") })}` : "");
            const hit = HANDLE_HIT_PX / scale;
            // On a body narrower than two hit areas (a row, a phone) the hit areas of that axis move out
            // past the edge, so the body itself stays free to drag; the grips stay drawn on the edge.
            const outX = main.w * cm < 2 * hit ? hit / 2 : 0;
            const outY = main.h * cm < 2 * hit ? hit / 2 : 0;
            const mark = 16 / scale;
            return (
              <g
                key={g.id}
                role="button"
                tabIndex={g.id === stopId ? 0 : -1}
                aria-pressed={selected}
                aria-label={a11y}
                data-planting={g.plantingId ?? g.id}
                data-planting-key={g.id}
                onFocus={() => setFocusedId(g.id)}
                onClick={(e) => {
                  e.stopPropagation();
                  if (clickSuppressed()) return;
                  onActivate(g.anchor.x, g.anchor.y);
                }}
                onKeyDown={onKey(g, selected)}
                onPointerDown={canEdit ? (e) => startDrag(e, g, "move") : undefined}
                onPointerMove={canEdit ? dragMove : undefined}
                onPointerUp={canEdit ? endDrag : undefined}
                onPointerCancel={canEdit ? cancelDrag : undefined}
                // The selected planting takes the finger for dragging; the others leave it to scrolling.
                style={canEdit ? { touchAction: "none" } : undefined}
                className={`group text-gray-900 outline-none dark:text-white ${canEdit ? "cursor-move" : "cursor-pointer"}`}
              >
                {rects.map((r) => (
                  <rect
                    key={`${r.x}-${r.y}`}
                    data-area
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
                    className="transition-[fill-opacity] group-hover:[fill-opacity:0.32]"
                  />
                ))}
                {/* The keyboard focus ring: drawn, because an SVG group has no outline of its own. */}
                <rect
                  x={main.x * cm - 3 / scale}
                  y={main.y * cm - 3 / scale}
                  width={main.w * cm + 6 / scale}
                  height={main.h * cm + 6 / scale}
                  rx={4 / scale}
                  fill="none"
                  strokeWidth={2.5}
                  {...stroke}
                  pointerEvents="none"
                  className="hidden stroke-sky-600 group-focus-visible:inline dark:stroke-sky-300"
                />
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
                    pointerEvents="none"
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
                {partners?.length ? (
                  <g data-conflict pointerEvents="none" transform={`translate(${(main.x + main.w) * cm - mark * 1.1} ${main.y * cm + mark * 0.1})`}>
                    <circle cx={mark / 2} cy={mark / 2} r={mark / 2} className="fill-warning" />
                    <TriangleAlert x={mark * 0.2} y={mark * 0.18} width={mark * 0.6} height={mark * 0.6} strokeWidth={3} className="text-white dark:text-gray-950" />
                  </g>
                ) : null}
                {canEdit && st.whole && st.rect && rects.length === 1 && EDGES.map((edge) => {
                  const horizontal = edge === "top" || edge === "bottom";
                  const ex = edge === "left" ? main.x * cm : edge === "right" ? (main.x + main.w) * cm : cx;
                  const ey = edge === "top" ? main.y * cm : edge === "bottom" ? (main.y + main.h) * cm : cy;
                  const sign = edge === "left" || edge === "top" ? -1 : 1;
                  const hx = ex + (horizontal ? 0 : sign * outX);
                  const hy = ey + (horizontal ? sign * outY : 0);
                  const gw = (horizontal ? GRIP_LONG_PX : GRIP_SHORT_PX) / scale;
                  const gh = (horizontal ? GRIP_SHORT_PX : GRIP_LONG_PX) / scale;
                  return (
                    <g
                      key={edge}
                      data-handle={edge}
                      onPointerDown={(e) => startDrag(e, g, edge)}
                      onPointerMove={dragMove}
                      onPointerUp={endDrag}
                      onPointerCancel={cancelDrag}
                      style={{ touchAction: "none" }}
                      className={horizontal ? "cursor-ns-resize" : "cursor-ew-resize"}
                    >
                      {/* The hit area: 44 px on screen, transparent. */}
                      <rect x={hx - hit / 2} y={hy - hit / 2} width={hit} height={hit} fill="transparent" />
                      <rect
                        x={ex - gw / 2}
                        y={ey - gh / 2}
                        width={gw}
                        height={gh}
                        rx={Math.min(gw, gh) / 2}
                        strokeWidth={1.5}
                        {...stroke}
                        pointerEvents="none"
                        className="fill-white stroke-garden-700 dark:fill-gray-900 dark:stroke-garden-300"
                      />
                    </g>
                  );
                })}
              </g>
            );
          })}
          <rect width={W} height={H} fill="none" strokeWidth={2} {...stroke} pointerEvents="none" className="stroke-earth-500 dark:stroke-earth-300/70" />
        </svg>
      </div>
      {onEdit && <p id={`${prefix}keys`} hidden>{t("planner.free.keysHint")}</p>}
      {/* Moves, resizes and refusals, read out politely (design §7.4); a new node per message, so a repeat is read too. */}
      <div aria-live="polite" className="sr-only" data-free-live>
        <span key={live.n}>{live.text}</span>
      </div>
    </div>
  );
});
