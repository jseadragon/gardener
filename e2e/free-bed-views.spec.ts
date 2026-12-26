import { test, expect, type Page } from "./clock";

// Free beds outside the editor (docs/design/plant-counts-and-free-beds.md §7.3): the overview card and the plan on
// Heute draw the whole bed to scale inside their cards, from phone to desktop. Geometry, not class names.

const block = (x: number, y: number, w: number, h: number) => Array.from({ length: w * h }, (_, i) => `${x + (i % w)}-${y + Math.floor(i / w)}`);

async function open(page: Page, url: string) {
  const at = "2026-04-10T10:00:00.000Z";
  const p = (id: string, plantId: string, cells: string[]) => ({ id, plantId, cells, status: "growing", plannedDate: "2026-04-10", plantedDate: "2026-04-10", updatedAt: at });
  const plantings = [p("g1", "garlic", block(0, 0, 12, 2)), p("k", "kale", block(0, 5, 6, 6)), p("t", "tomato", block(4, 14, 5, 8))];
  // The rows the plantings project to: a bed stored with other rows counts as changed by an older build.
  const cells = plantings.flatMap((pl) => pl.cells.map((key) => {
    const [cellX, cellY] = key.split("-").map(Number);
    return { cellX, cellY, plantId: pl.plantId, plantedDate: pl.plantedDate, plantingId: pl.id };
  }));
  const bed = { id: "b1", name: "Bed 1", x: 0, y: 0, width: 12, height: 48, layout: "free", cellSizeCm: 10, environmentType: "outdoor_bed", cells, plantings, paths: block(0, 47, 12, 1) };
  await page.goto("/");
  await page.evaluate(([bed, at]) => {
    localStorage.setItem("gardener-storage", JSON.stringify({
      state: {
        locale: "en", unitSystem: "metric", gardens: [{ id: "g", name: "G", season: "2026", createdAt: at, updatedAt: at, beds: [bed] }], activeGardenId: "g",
        lastFrostDate: "2026-05-15", gridCellSizeCm: 30, onboardingDone: true, hasCompletedOnboarding: true,
      },
      version: 8,
    }));
  }, [bed, at] as const);
  await page.goto(url);
  await page.reload();
}

for (const { width, height, touch } of [{ width: 390, height: 844, touch: true }, { width: 1440, height: 900, touch: false }]) {
  test.describe(`${width} px`, () => {
    test.use({ viewport: { width, height }, isMobile: touch, hasTouch: touch });

    for (const [view, url] of [["overview", "/#/planner"], ["Heute", "/#/"]] as const) {
      test(`${view}: a free bed is drawn to scale inside its card`, async ({ page }) => {
        await open(page, url);
        const picture = page.locator("[data-free-picture]").first();
        await expect(picture).toBeVisible();
        await expect(picture.locator("[data-planting]")).toHaveCount(3);
        const box = (await picture.boundingBox())!;
        expect(box.height / box.width).toBeCloseTo(4, 1);
        expect(box.height).toBeLessThan(420);
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(width);
        expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
      });
    }
  });
}
