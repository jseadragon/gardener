/**
 * Intercrop rows in the planner's timelines (docs/design/intercropping.md §4,
 * PR 4b): CellTimeline and BedTimeline list plantings of both layers and say
 * which rows are intercrops in text; CellTimeline shows the new warnings and
 * plans the next crop after the main crop, never after an intercrop.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fireEvent, render, screen, within } from "@testing-library/react";
import i18next from "i18next";
import { I18nextProvider, initReactI18next } from "react-i18next";
import plantsData from "@/data/plants.json";
import type { Plant } from "@/types/plant";
import type { Bed, Planting } from "@/types/garden";
import type { OccupancyCtx } from "@/lib/occupancy";
import { EPOCH, withPlantings } from "@/lib/plantings";
import { withIntercrops } from "@/lib/layers";
import { BedTimeline } from "@/components/planner/BedTimeline";
import { CellTimeline } from "@/components/planner/CellTimeline";

const en = JSON.parse(readFileSync("public/locales/en/translation.json", "utf8"));
const i18n = i18next.createInstance();
await i18n.use(initReactI18next).init({ lng: "en", fallbackLng: false, resources: { en: { translation: en } }, interpolation: { escapeValue: false } });

const plantMap = new Map((plantsData as Plant[]).map((p) => [p.id, p]));
const D = (iso: string) => {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, m - 1, d);
};
const ctx: OccupancyCtx = { lastFrostDate: "2026-05-15", today: D("2026-06-15"), plantMap, locationLat: 48, gardenCreatedAt: "2024-03-01" };
const growing = (id: string, plantId: string, cells: string[], planted: string): Planting =>
  ({ id, plantId, cells, status: "growing", plantedDate: planted, plannedDate: planted, updatedAt: EPOCH });
const all4 = ["0-0", "1-0", "0-1", "1-1"];

/** Corn as main crop; beans and a later onion (antagonists of each other) as intercrops. */
function fixture(): Bed {
  const b = withPlantings({ id: "b1", name: "Bed 1", x: 0, y: 0, width: 2, height: 2, environmentType: "outdoor_bed", cells: [], plantings: [] } as Bed, [
    growing("corn", "corn", all4, "2026-05-20"),
  ]);
  return withIntercrops(b, [growing("beans", "bean", all4, "2026-05-27"), growing("onion", "onion", ["0-0"], "2026-06-01")]);
}
const wrap = (node: React.ReactNode) => render(<I18nextProvider i18n={i18n}>{node}</I18nextProvider>);

describe("BedTimeline with intercrops", () => {
  it("lists both layers and marks the intercrop rows in text", () => {
    wrap(<BedTimeline bed={fixture()} ctx={ctx} season={2026} defaultOpen />);
    const items = within(screen.getByRole("list", { name: "Plantings in Bed 1" })).getAllByRole("listitem");
    expect(items.map((li) => li.querySelector(".font-medium")?.textContent)).toEqual(["Corn", "Bush Bean", "Onion"]);
    expect(items[0]).not.toHaveTextContent("Intercrop");
    expect(items[1]).toHaveTextContent(/Intercrop · 4 cells/);
    expect(items[2]).toHaveTextContent(/Intercrop · 1 cell/);
  });
});

describe("CellTimeline with intercrops", () => {
  const renderCell = () => wrap(
    <CellTimeline bed={fixture()} cellKey="0-0" ctx={ctx} planMonth={D("2026-06-01")} onPostpone={() => {}} onSkip={() => {}} onDelete={() => {}} onPlanNext={() => {}} />,
  );

  it("lists every layer on the cell, marks intercrops and shows the antagonist warning, no overlap", () => {
    renderCell();
    const items = [...document.querySelectorAll<HTMLElement>("li[data-planting-status]")];
    expect(items).toHaveLength(3);
    const [corn, beans, onion] = items;
    expect(corn).not.toHaveTextContent("Intercrop");
    expect(beans).toHaveTextContent("Intercrop");
    expect(beans).toHaveTextContent("Bush Bean and Onion inhibit each other on the same ground");
    expect(onion).toHaveTextContent("Onion and Bush Bean inhibit each other on the same ground");
    expect(corn.textContent).not.toMatch(/Overlaps|occupies/);
  });

  it("plans the next crop after the main crop, not after a later intercrop", () => {
    renderCell();
    fireEvent.click(screen.getByRole("button", { name: "Plan next crop" }));
    expect(screen.getByText(/^After Corn/)).toBeInTheDocument();
  });
});
