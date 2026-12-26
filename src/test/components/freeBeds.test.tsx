import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { act, fireEvent, render, renderHook, screen, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import i18next from "i18next";
import { I18nextProvider, initReactI18next } from "react-i18next";
import { DndContext } from "@dnd-kit/core";
import type { ReactNode } from "react";
import plantsData from "@/data/plants.json";
import type { Bed, Garden, Planting } from "@/types/garden";
import type { Plant } from "@/types/plant";
import { useStore } from "@/store";
import { withPlantings } from "@/lib/plantings";
import { rectKeys } from "@/lib/freeBeds";
import { emitFreeBedNotice } from "@/store/freeBedNotices";

/**
 * Free beds in the UI, stage 3a (docs/design/plant-counts-and-free-beds.md
 * §7.1, §7.3, §12): the bed dialog's Free layout with grid, cap and budget
 * messages; the read-only canvas (one group per planting, never BedGrid);
 * the list "In this bed" per planting; the minimal place action, inspector
 * edits on whole plantings, and the map drawing per planting.
 */

type ToastCall = { message: string; type: string; undo?: () => void };
const toasts: ToastCall[] = [];
vi.mock("@/components/ui/Toast", () => ({
  useToast: () => ({
    toast: (message: string, type: string, opts?: { action?: { onClick: () => void } }) => toasts.push({ message, type, undo: opts?.action?.onClick }),
    confirm: () => Promise.resolve(true),
  }),
  useConfirmDelete: () => () => Promise.resolve(true),
}));

const { BedDialog } = await import("@/components/planner/PlannerDialogs");
const { useBedSave } = await import("@/components/planner/useBedSave");
const { FreeBedCanvas } = await import("@/components/planner/FreeBedCanvas");
const { BedCropList } = await import("@/components/planner/BedCropList");
const { GardenPlanner } = await import("@/components/planner/GardenPlanner");
const { SiteBedContents } = await import("@/components/site/SiteBedContents");
const { useFreeBedNotices } = await import("@/hooks/useFreeBedNotices");

const en = JSON.parse(readFileSync("public/locales/en/translation.json", "utf8"));
const i18n = i18next.createInstance();
await i18n.use(initReactI18next).init({ lng: "en", fallbackLng: false, resources: { en: { translation: en } }, interpolation: { escapeValue: false } });
const wrap = (ui: ReactNode) => <I18nextProvider i18n={i18n}>{ui}</I18nextProvider>;
const plain = (s: string | null | undefined) => (s ?? "").replace(/[\u00a0\u202f]/g, " ");

const plantMap = new Map((plantsData as Plant[]).map((p) => [p.id, p]));
const name = (id: string) => (en.plants.catalog[id]?.name as string) ?? id;
const T = "2026-04-01T10:00:00.000Z";
const NOTE = "Ä".repeat(1000);
const rect = (x: number, y: number, w: number, h: number) => rectKeys({ x, y, w, h });
const growing = (id: string, plantId: string, cells: string[], over: Partial<Planting> = {}): Planting => ({
  id, plantId, cells, status: "growing", plantedDate: "2026-04-01", plannedDate: "2026-04-01", updatedAt: T, ...over,
});
const freeBed = (plantings: Planting[], over: Partial<Bed> = {}): Bed =>
  withPlantings({ id: "b1", name: "Free bed", x: 0, y: 0, width: 60, height: 12, environmentType: "outdoor_bed", cells: [], plantings: [], layout: "free", cellSizeCm: 10, ...over }, plantings);
/** The three crops of the design's example: a squash, a garlic row, carrots. */
const example = () => freeBed([
  growing("sq", "squash", rect(0, 0, 9, 12)),
  growing("ga", "garlic", rect(12, 0, 12, 2)),
  growing("ca", "carrot", rect(12, 4, 20, 3)),
]);
function seed(beds: Bed[], over: Partial<Garden> = {}, unitSystem: "metric" | "imperial" = "metric") {
  useStore.setState({
    gardens: [{ id: "g1", name: "G", season: "2026", beds, createdAt: T, updatedAt: T, ...over }],
    activeGardenId: "g1", gridCellSizeCm: 30, unitSystem, customPlants: [], seasonArchives: [], lastFrostDate: "2026-05-15", locationLat: null, locale: "en",
  });
}
const stored = () => useStore.getState().gardens[0].beds[0];

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = vi.fn(function (this: HTMLDialogElement) { this.open = true; });
  HTMLDialogElement.prototype.close = vi.fn(function (this: HTMLDialogElement) { this.open = false; this.dispatchEvent(new Event("close")); });
});
beforeEach(() => {
  toasts.length = 0;
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches: query.includes("min-width"), media: query, addEventListener: () => {}, removeEventListener: () => {},
    addListener: () => {}, removeListener: () => {}, onchange: null, dispatchEvent: () => false,
  }));
});

// --- bed dialog --------------------------------------------------------------------------------

describe("BedDialog: Free layout (§7.1)", () => {
  const open = (bed?: Bed, onSave = vi.fn()) => {
    render(wrap(<BedDialog open bed={bed} gridCellSizeCm={30} onClose={() => {}} onSave={onSave} />));
    return onSave;
  };
  const sizeField = () => screen.getByRole("textbox", { name: /Grid size/ });

  it("offers Free for every bed; it starts at a 10 cm grid and saves 1.2 × 2.4 m as 12 × 24 cells", () => {
    seed([]);
    const onSave = open();
    fireEvent.change(screen.getByRole("textbox", { name: en.planner.bedName }), { target: { value: "Row bed" } });
    fireEvent.click(screen.getByRole("radio", { name: en.planner.layout.free }));
    expect(sizeField()).toHaveValue("10");
    expect(screen.getByText(en.planner.layout.freeHint)).toBeInTheDocument();
    expect(plain(screen.getByText(/Will be saved as/).textContent)).toContain("12 × 24 cells (10 cm each)");
    fireEvent.click(screen.getByRole("button", { name: en.common.save }));
    expect(onSave.mock.calls[0][0]).toMatchObject({ layout: "free", cellSizeCm: 10 });
  });

  it("starts at 4 in (10.16 cm) in imperial", () => {
    seed([], {}, "imperial");
    open();
    fireEvent.click(screen.getByRole("radio", { name: en.planner.layout.free }));
    expect(sizeField()).toHaveValue("4");
  });

  it("allows 12 in (30.48 cm) in imperial, the top of the range", () => {
    seed([], {}, "imperial");
    const onSave = open();
    fireEvent.change(screen.getByRole("textbox", { name: en.planner.bedName }), { target: { value: "Row bed" } });
    fireEvent.click(screen.getByRole("radio", { name: en.planner.layout.free }));
    fireEvent.change(sizeField(), { target: { value: "12" } });
    expect(sizeField()).not.toHaveAccessibleDescription(/Between/);
    fireEvent.click(screen.getByRole("button", { name: en.common.save }));
    expect(onSave.mock.calls[0][0]).toMatchObject({ layout: "free", cellSizeCm: 30.48 });
  });

  it("allows a free grid of 10–30 cm only", () => {
    seed([]);
    open();
    fireEvent.change(screen.getByRole("textbox", { name: en.planner.bedName }), { target: { value: "Row bed" } });
    fireEvent.click(screen.getByRole("radio", { name: en.planner.layout.free }));
    fireEvent.change(sizeField(), { target: { value: "40" } });
    expect(sizeField()).toHaveAccessibleDescription(/Between 10\scm and 30\scm/);
    expect(screen.getByRole("button", { name: en.common.save })).toBeDisabled();
  });

  it("above 2,000 cells it cannot be saved and names the largest bed at the chosen grid", () => {
    seed([]);
    open();
    fireEvent.change(screen.getByRole("textbox", { name: en.planner.bedName }), { target: { value: "Big" } });
    fireEvent.click(screen.getByRole("radio", { name: en.planner.layout.free }));
    fireEvent.change(screen.getByRole("textbox", { name: new RegExp(`^${en.planner.width}`) }), { target: { value: "5" } });
    fireEvent.change(screen.getByRole("textbox", { name: new RegExp(`^${en.planner.length}`) }), { target: { value: "5" } });
    expect(plain(screen.getByText(/a free bed holds at most/).textContent)).toBe("At this grid a free bed holds at most 20 m² (2,000 cells).");
    expect(screen.getByRole("button", { name: en.common.save })).toBeDisabled();
    // A coarser grid holds more: 20 cm → 80 m².
    fireEvent.change(sizeField(), { target: { value: "20" } });
    expect(screen.queryByText(/a free bed holds at most/)).toBeNull();
    expect(screen.getByRole("button", { name: en.common.save })).toBeEnabled();
  });

  it("switching a bed with long notes to Free names the storage limit before saving", () => {
    const heavy = withPlantings({ id: "b1", name: "Notes", x: 0, y: 0, width: 20, height: 10, environmentType: "outdoor_bed", cells: [], plantings: [], cellSizeCm: 10 },
      [growing("n", "carrot", rect(0, 0, 20, 10), { notes: NOTE })]);
    seed([heavy]);
    open(heavy);
    fireEvent.click(screen.getByRole("radio", { name: en.planner.layout.free }));
    expect(screen.getByText(en.planner.free.budget)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: en.common.save })).toBeDisabled();
  });
});

describe("useBedSave: free beds", () => {
  const hook = () => renderHook(() => useBedSave("g1", { pushUndo: () => {}, guardUndo: (fn) => fn }), { wrapper: ({ children }) => wrap(children) }).result.current;
  const draft = (over: object = {}) => ({
    name: "Row bed", widthM: 1.2, heightM: 6, environmentType: "outdoor_bed" as const, greenhouseConfig: { material: "glass" as const, heated: false, ventilation: "manual" as const, minTempC: 5, maxTempC: 35, frostProtectionWeeks: 4 },
    coldFrameConfig: { frostProtectionWeeks: 3 }, raisedBedConfig: { heightCm: 80 }, containerConfig: { volumeLiters: 30, material: "terracotta" as const }, layout: "free" as const, cellSizeCm: 10, ...over,
  });

  it("creates a free bed with its own 10 cm grid", () => {
    seed([]);
    const result = hook()(draft(), undefined);
    expect(result.kind).toBe("created");
    expect(stored()).toMatchObject({ layout: "free", cellSizeCm: 10, width: 12, height: 60 });
  });

  it("refuses a new free bed above the cap with the reason (a safety net behind the dialog)", () => {
    seed([]);
    expect(hook()(draft({ widthM: 5, heightM: 5 }), undefined).kind).toBe("failed");
    expect(useStore.getState().gardens[0].beds).toHaveLength(0);
    expect(toasts.map((t) => t.message)).toEqual([en.planner.free.tooLargeAction]);
  });
});

// --- canvas ------------------------------------------------------------------------------------

describe("FreeBedCanvas (§7.3)", () => {
  let width = 600;
  beforeEach(() => {
    width = 600;
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(() => width);
  });
  afterEach(() => vi.restoreAllMocks());

  const draw = (bed: Bed, onActivate = vi.fn(), extra: { selectedKey?: string | null; mode?: "inspect" | "place" } = {}) => {
    render(wrap(
      <DndContext>
        <FreeBedCanvas bed={bed} plantMap={plantMap} getPlantName={name} gridCellSizeCm={30} mode={extra.mode ?? "inspect"} selectedKey={extra.selectedKey ?? null} onActivate={onActivate} />
      </DndContext>,
    ));
    return onActivate;
  };

  it("draws one labelled group per planting with its size and plants, and never a BedGrid cell", () => {
    seed([example()]);
    draw(example());
    const group = screen.getByRole("group", { name: (n) => plain(n) === "Free bed, free bed, 6 × 1.2 m" });
    const plantings = within(group).getAllByRole("button");
    expect(plantings.map((b) => plain(b.getAttribute("aria-label")))).toEqual([
      "Butternut Squash, 90 × 120 cm, 1 plant",
      "Garlic, 120 × 20 cm, 5 plants",
      "Carrot, 200 × 30 cm, 40 plants",
    ]);
    // One rectangle per planting (their keys merged), no element per cell.
    expect(document.querySelectorAll("[data-planting] rect[data-area]")).toHaveLength(3);
    expect(document.querySelector("[data-x]")).toBeNull();
  });

  it("a planting is selected by tap, Enter or Space at its first key; the ground reports its cell", () => {
    seed([example()]);
    const onActivate = draw(example(), vi.fn(), { mode: "place" });
    const garlic = screen.getByRole("button", { name: /^Garlic/ });
    fireEvent.click(garlic);
    fireEvent.keyDown(garlic, { key: "Enter" });
    fireEvent.keyDown(garlic, { key: " " });
    expect(onActivate.mock.calls).toEqual([[12, 0], [12, 0], [12, 0]]);
    const ground = document.querySelector<SVGRectElement>("[data-ground]")!;
    ground.getBoundingClientRect = () => ({ left: 0, top: 0, width: 600, height: 120, right: 600, bottom: 120, x: 0, y: 0, toJSON: () => ({}) });
    fireEvent.click(ground, { clientX: 455, clientY: 95 });
    expect(onActivate).toHaveBeenLastCalledWith(45, 9);
  });

  it("marks the selected planting and shows the light grid only from 8 px per cell", () => {
    seed([example()]);
    draw(example(), vi.fn(), { selectedKey: "13-1" });
    expect(screen.getByRole("button", { name: /^Garlic/ })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: /Squash/ })).toHaveAttribute("aria-pressed", "false");
    // 600 px for 600 cm: 10 px per 10 cm cell.
    expect(document.querySelector("rect[fill^='url(#']")).not.toBeNull();
  });

  it("without room for the grid (a 6 m bed on a phone) it draws no grid lines", () => {
    width = 360;
    seed([example()]);
    draw(example());
    expect(document.querySelector("rect[fill^='url(#']")).toBeNull();
  });

  it("draws a full 2,000-cell free bed as a few dozen nodes, within the render budget", () => {
    const plantings = Array.from({ length: 40 }, (_, i) => growing(`p${i}`, ["carrot", "garlic", "lettuce", "onion"][i % 4], rect((i % 8) * 5, Math.floor(i / 8) * 10, 5, 10)));
    const full = freeBed(plantings, { width: 40, height: 50 });
    expect(full.cells).toHaveLength(2000);
    seed([full]);
    const runs: number[] = [];
    for (let i = 0; i < 3; i++) {
      const t0 = performance.now();
      const view = render(wrap(<DndContext><FreeBedCanvas bed={full} plantMap={plantMap} getPlantName={name} gridCellSizeCm={30} mode="inspect" selectedKey={null} onActivate={() => {}} /></DndContext>));
      runs.push(performance.now() - t0);
      if (i < 2) view.unmount();
    }
    expect(document.querySelectorAll("[data-planting]")).toHaveLength(40);
    expect(document.querySelectorAll("svg *").length).toBeLessThan(40 * 6 + 20);
    // jsdom is several times slower than a phone's DOM; this only guards against per-cell work.
    expect(Math.min(...runs)).toBeLessThan(200);
  });
});

describe("BedCropList in free beds", () => {
  it("lists one row per planting with plants and size, and selects that planting", () => {
    const bed = freeBed([growing("g1", "garlic", rect(0, 0, 12, 2)), growing("g2", "garlic", rect(0, 4, 2, 3), { variety: "Rose" })]);
    seed([bed]);
    const onSelect = vi.fn();
    render(wrap(<BedCropList bed={bed} plantMap={plantMap} getPlantName={name} onSelectCell={onSelect} selectedKey="1-5" />));
    const rows = screen.getAllByRole("button");
    expect(rows.map((r) => plain(r.textContent))).toEqual([
      expect.stringContaining("Garlic5 plants · 120 × 20 cm"),
      expect.stringContaining("Garlic · Rose1 plant · 20 × 30 cm"),
    ]);
    expect(rows[1]).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(rows[1]);
    expect(onSelect).toHaveBeenCalledWith(0, 4);
  });
});

// --- the planner -------------------------------------------------------------------------------

describe("GardenPlanner with a free bed (stage 3a)", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 4, 20, 10));
  });
  afterEach(() => vi.useRealTimers());

  const renderPlanner = (search = "?bed=b1") => render(wrap(
    <MemoryRouter initialEntries={[`/planner${search}`]}>
      <Routes><Route path="/planner" element={<GardenPlanner />} /></Routes>
    </MemoryRouter>,
  ));
  const palette = () => screen.getAllByRole("list", { name: en.palette.listLabel })[0];

  it("shows the canvas and the list instead of BedGrid, with zoom, without paths or auto-fill", () => {
    seed([example()]);
    renderPlanner();
    expect(document.querySelector("[data-free-bed]")).not.toBeNull();
    expect(document.querySelector("[data-x]")).toBeNull();
    // Zoom from "fits the card" (100 %) up: nothing to zoom out to at first (stage 3b).
    expect(screen.getByRole("button", { name: en.planner.zoomOut })).toBeDisabled();
    expect(screen.getByRole("button", { name: en.planner.zoomIn })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "Actions for Free bed" }));
    expect(screen.queryByRole("menuitem", { name: en.planner.pathMode })).toBeNull();
    expect(screen.queryByRole("menuitem", { name: en.planner.autoFill })).toBeNull();
    expect(screen.getByRole("heading", { name: en.planner.cropListTitle })).toBeInTheDocument();
  });

  it("places a picked crop as one station at a free spot; undo takes it back", () => {
    seed([example()]);
    renderPlanner();
    fireEvent.click(within(palette()).getAllByRole("button")[0]);
    fireEvent.click(screen.getAllByRole("button", { name: en.planner.free.place })[0]);
    const placed = stored().plantings.filter((p) => !["sq", "ga", "ca"].includes(p.id));
    expect(placed).toHaveLength(1);
    const plantId = placed[0].plantId;
    expect(placed[0]).toMatchObject({ status: "growing", plantedDate: "2026-05-20" });
    // Not on any other crop.
    const others = new Set(["sq", "ga", "ca"].flatMap((id) => stored().plantings.find((p) => p.id === id)!.cells));
    expect(placed[0].cells.some((k) => others.has(k))).toBe(false);
    // Drawn on the canvas, listed under it.
    expect(document.querySelector(`[data-planting="${placed[0].id}"]`)).not.toBeNull();
    const list = screen.getByRole("heading", { name: en.planner.cropListTitle }).closest("section")!;
    expect(within(list).getByRole("button", { name: new RegExp(`^${name(plantId)}`) })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Undo (Ctrl+Z)" }));
    expect(stored().plantings.map((p) => p.id)).toEqual(["sq", "ga", "ca"]);
  });

  it("in a month view the place action plans the crop, never before today", () => {
    seed([example()]);
    const placed = (at: string) => {
      const view = renderPlanner(`?bed=b1&at=${at}`);
      fireEvent.click(within(palette()).getAllByRole("button")[0]);
      fireEvent.click(screen.getAllByRole("button", { name: en.planner.free.place })[0]);
      view.unmount();
      return stored().plantings.filter((p) => !["sq", "ga", "ca"].includes(p.id));
    };
    // This month (today is 20 May): the suggested day is clamped to today.
    const may = placed("2026-05");
    expect(may).toEqual([expect.objectContaining({ status: "planned" })]);
    expect(may[0].plannedDate! >= "2026-05-20").toBe(true);
    expect(may[0].plannedDate!.startsWith("2026-05")).toBe(true);
    // A later month: planned in that month.
    const both = placed("2026-09");
    expect(both).toHaveLength(2);
    expect(both[1]).toMatchObject({ status: "planned" });
    expect(both[1].plannedDate!.startsWith("2026-09")).toBe(true);
  });

  it("a full bed says there is no free spot", () => {
    seed([freeBed([growing("all", "carrot", rect(0, 0, 10, 10))], { width: 10, height: 10 })]);
    renderPlanner();
    fireEvent.click(within(palette()).getAllByRole("button")[0]);
    fireEvent.click(screen.getAllByRole("button", { name: en.planner.free.place })[0]);
    expect(stored().plantings).toHaveLength(1);
    expect(document.querySelector("[data-feedback]")?.textContent).toMatch(/No free spot of/);
  });

  it("the inspector edits and removes whole plantings: one cell never splits off a rectangle", () => {
    seed([example()]);
    renderPlanner();
    const list = screen.getByRole("heading", { name: en.planner.cropListTitle }).closest("section")!;
    fireEvent.click(within(list).getByRole("button", { name: /^Garlic/ }));
    const inspector = screen.getAllByRole("region", { name: new RegExp(en.planner.inspectorLabel.replace("{{name}}", "Garlic")) })[0];
    expect(plain(inspector.textContent)).toContain("120 × 20 cm · 5 plants");
    fireEvent.change(within(inspector).getByRole("textbox", { name: en.planner.variety }), { target: { value: "Rose" } });
    expect(stored().plantings.filter((p) => p.plantId === "garlic")).toEqual([expect.objectContaining({ id: "ga", variety: "Rose", cells: rect(12, 0, 12, 2) })]);
    fireEvent.click(within(inspector).getByRole("button", { name: en.planner.removePlant }));
    expect(stored().plantings.some((p) => p.id === "ga")).toBe(false);
    expect(stored().cells.some((c) => c.plantId === "garlic")).toBe(false);
    toasts.at(-1)!.undo!();
    expect(stored().plantings.find((p) => p.id === "ga")?.cells).toEqual(rect(12, 0, 12, 2));
  });
});

// --- map and notices ---------------------------------------------------------------------------

describe("the map draws free beds per planting (§5, §10)", () => {
  it("one group per planting with a merged rectangle, not one node per cell", () => {
    const bed = example();
    const { container } = render(<svg><SiteBedContents bed={bed} cellCm={10} detail="soil" plantMap={plantMap} symbolPrefix="t-" pxPerCm={0.5} /></svg>);
    // Three plantings, one rectangle each; an icon only where the planting is ≥ 18 px on screen:
    // the squash (90 cm → 45 px), not the 20 cm garlic row (10 px) or the 30 cm carrots (15 px).
    expect(container.querySelectorAll("g > g")).toHaveLength(3);
    expect(container.querySelectorAll("g > g > rect")).toHaveLength(3);
    expect([...container.querySelectorAll("use")].map((u) => u.getAttribute("href"))).toEqual(["#t-squash"]);
  });
});

describe("useFreeBedNotices", () => {
  it("turns the store's notices into one toast each", () => {
    renderHook(() => useFreeBedNotices(), { wrapper: ({ children }) => wrap(children) });
    act(() => { emitFreeBedNotice("budget"); emitFreeBedNotice("over"); emitFreeBedNotice("tooLarge"); });
    expect(toasts).toEqual([
      { message: en.planner.free.budget, type: "error", undo: undefined },
      { message: en.planner.free.budgetOver, type: "warning", undo: undefined },
      { message: en.planner.free.tooLargeAction, type: "error", undo: undefined },
    ]);
  });
});
