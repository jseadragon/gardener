import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import i18next from "i18next";
import { I18nextProvider, initReactI18next } from "react-i18next";
import type { ReactNode } from "react";
import plantsData from "@/data/plants.json";
import type { Bed, Garden, Planting } from "@/types/garden";
import type { Plant } from "@/types/plant";
import { withPlantings } from "@/lib/plantings";
import { rectKeys } from "@/lib/freeBeds";
import { FreeBedPicture, placeName } from "@/components/planner/FreeBedPicture";
import { BedOverviewCard } from "@/components/planner/BedOverviewCard";
import { PrintBedLayout } from "@/components/planner/PrintBedLayout";
import { GardenMap, packBeds } from "@/components/dashboard/GardenMap";

/** Free beds as pictures (design plant-counts §7.3): overview card, print and the plan on Heute draw plantings, not cells. */

vi.mock("@/components/ui/charts/scale", async (original) => ({
  ...(await original<typeof import("@/components/ui/charts/scale")>()),
  useElementWidth: () => [() => {}, 900],
}));

const en = JSON.parse(readFileSync("public/locales/en/translation.json", "utf8"));
const i18n = i18next.createInstance();
await i18n.use(initReactI18next).init({ lng: "en", fallbackLng: false, resources: { en: { translation: en } }, interpolation: { escapeValue: false } });
const show = (ui: ReactNode) => render(<I18nextProvider i18n={i18n}><MemoryRouter>{ui}</MemoryRouter></I18nextProvider>);

const plants = plantsData as Plant[];
const plantMap = new Map(plants.map((p) => [p.id, p]));
const T = "2026-04-01T10:00:00.000Z";
const growing = (id: string, plantId: string, cells: string[], over: Partial<Planting> = {}): Planting => ({
  id, plantId, cells, status: "growing", plantedDate: "2026-04-01", plannedDate: "2026-04-01", updatedAt: T, ...over,
});
/** 1.2 × 4 m at 10 cm: a garlic row and a tomato block, 54 cells in two plantings. */
const freeBed = (): Bed => withPlantings(
  { id: "f", name: "Free bed", x: 0, y: 0, width: 12, height: 40, environmentType: "outdoor_bed", cells: [], plantings: [], layout: "free", cellSizeCm: 10, paths: rectKeys({ x: 0, y: 39, w: 12, h: 1 }) },
  [growing("g", "garlic", rectKeys({ x: 0, y: 0, w: 12, h: 2 }), { variety: "Vallelado" }), growing("t", "tomato", rectKeys({ x: 2, y: 5, w: 6, h: 5 }))],
);
const classicBed = (over: Partial<Bed> = {}): Bed => withPlantings(
  { id: "c", name: "Classic bed", x: 0, y: 0, width: 4, height: 4, environmentType: "outdoor_bed", cells: [], plantings: [], ...over },
  [growing("k", "kale", ["0-0", "1-0"])],
);
const garden = (beds: Bed[]): Garden => ({ id: "g1", name: "G", season: "2026", beds, createdAt: T, updatedAt: T });
const size = (svg: Element) => [Number(svg.getAttribute("width")), Number(svg.getAttribute("height"))];

describe("FreeBedPicture", () => {
  it("draws one shape per planting, also for a planting that is not a rectangle", () => {
    const bed = withPlantings(freeBed(), [growing("l", "kale", [...rectKeys({ x: 0, y: 0, w: 4, h: 2 }), ...rectKeys({ x: 0, y: 2, w: 2, h: 2 })])]);
    const { container } = render(<FreeBedPicture bed={bed} cellCm={10} scale={1} plantMap={plantMap} />);
    expect(container.querySelectorAll("[data-planting]")).toHaveLength(1);
    expect(container.querySelectorAll("[data-planting] rect")).toHaveLength(2);
    expect(container.querySelectorAll("[data-planting] use")).toHaveLength(1);
  });

  it("writes the longest name that fits, below the icon or beside it, else none", () => {
    expect(placeName(120, 100, 32, "Garlic")?.anchor).toBe("middle");
    expect(placeName(120, 20, 16, "Garlic")?.anchor).toBe("start");
    expect(placeName(30, 20, 16, "Garlic")).toBeNull();
    const names = (scale: number) => {
      const { container, unmount } = render(<FreeBedPicture bed={freeBed()} cellCm={10} scale={scale} plantMap={plantMap} namesOf={(g) => (g.variety ? ["Garlic · Vallelado", "Garlic"] : [])} />);
      const out = [...container.querySelectorAll("text")].map((el) => el.textContent);
      unmount();
      return out;
    };
    expect(names(1.6)).toEqual(["Garlic · Vallelado"]);
    expect(names(0.7)).toEqual(["Garlic"]);
    expect(names(0.4)).toEqual([]);
  });
});

describe("overview card", () => {
  const card = (bed: Bed) => show(<BedOverviewCard gardenId="g1" bed={bed} plantMap={plantMap} gridCellSizeCm={30} onOpen={vi.fn()} onEdit={vi.fn()} onAutoFill={vi.fn()} onDuplicate={vi.fn()} onDelete={vi.fn()} />);

  it("shows a free bed to scale in the space of a card and offers no auto-fill, as in the editor", () => {
    const { container } = card(freeBed());
    expect(container.querySelector("[data-mini-grid]")).toBeNull();
    const [w, h] = size(container.querySelector("[data-free-picture]")!);
    expect(h).toBeLessThanOrEqual(260);
    expect(h / w).toBeCloseTo(40 / 12, 3);
    fireEvent.click(screen.getByRole("button", { name: "Actions for Free bed" }));
    expect(screen.getByRole("menuitem", { name: en.common.duplicate })).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: en.planner.autoFill })).toBeNull();
  });

  it("keeps the grid and auto-fill for classic beds", () => {
    const { container } = card(classicBed());
    expect(container.querySelector("[data-mini-grid]")).not.toBeNull();
    expect(container.querySelector("[data-free-picture]")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Actions for Classic bed" }));
    expect(screen.getByRole("menuitem", { name: en.planner.autoFill })).toBeInTheDocument();
  });
});

describe("print", () => {
  it("draws a free bed to scale on one page with names, a classic bed as its grid", () => {
    const { container } = show(<PrintBedLayout garden={garden([freeBed(), classicBed()])} plants={plants} gridCellSizeCm={30} getPlantName={(id) => (en.plants.catalog[id]?.name as string) ?? id} />);
    const pictures = container.querySelectorAll("[data-free-picture]");
    expect(pictures).toHaveLength(1);
    const [w, h] = size(pictures[0]);
    expect(w).toBeLessThanOrEqual(640);
    expect(h).toBeLessThanOrEqual(800);
    expect(h / w).toBeCloseTo(40 / 12, 3);
    expect([...pictures[0].querySelectorAll("text")].map((el) => el.textContent)).toEqual(["Garlic · Vallelado", "Tomato"]);
    // The classic bed: 4 × 4 cells of 48 px, none for the free bed.
    expect([...container.querySelectorAll<HTMLElement>("div")].filter((el) => el.style.width === "48px")).toHaveLength(16);
  });
});

describe("the plan on Heute", () => {
  it("packs beds of different cell sizes to one scale", () => {
    const { u, placed } = packBeds([freeBed(), classicBed(), classicBed({ id: "s", layout: "squares", cellSizeCm: 15 })], 900, 250, 30);
    // 1.2 m wide each, except the square bed of 4 × 15 cm.
    expect(placed.map((p) => p.w / u)).toEqual([4, 4, 2].map((n) => expect.closeTo(n, 6)));
  });

  it("draws plantings in a free bed and cells in a classic one", () => {
    const { container } = show(<GardenMap garden={garden([freeBed(), classicBed()])} now={new Date(2026, 5, 1)} harvestReady={[]} frost={null} />);
    const links = [...container.querySelectorAll("li a")];
    expect(links).toHaveLength(2);
    expect(links[0].querySelectorAll("[data-planting]")).toHaveLength(2);
    // Frame and picture only: one sized box (the frame), no element per 10 cm cell.
    expect([...links[0].querySelectorAll<HTMLElement>("span")].filter((el) => el.style.width !== "")).toHaveLength(1);
    expect(links[1].querySelector("[data-free-picture]")).toBeNull();
  });
});
