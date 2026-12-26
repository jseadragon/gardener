import { test, expect, type Page } from "./clock";

/**
 * Intercropping on a classic bed (docs/design/intercropping.md §8.1, §13
 * E2E): corn as the main crop, beans added as an intercrop from the
 * inspector, the chip on the cells, the intercrop opened from "Intercrops
 * here", and everything still there after a reload. On a desktop and a phone.
 */

async function seed(page: Page) {
  await page.goto("/");
  await page.evaluate(() => {
    localStorage.setItem("gardener-storage", JSON.stringify({
      state: {
        locale: "en",
        gardens: [{
          id: "g1", name: "E2E Garden", season: "2026", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z",
          beds: [{ id: "b1", name: "Three sisters", x: 0, y: 0, width: 3, height: 3, cells: [], plantings: [], environmentType: "outdoor_bed" }],
        }],
        activeGardenId: "g1",
        tasks: [], harvests: [], journalEntries: [], weatherHistory: [], customPlants: [], expenses: [], seeds: [], soilTests: [],
        amendments: [], pests: [], waterEntries: [], animals: [], animalProducts: [], feedEntries: [], healthEvents: [], pantryItems: [],
        seasonArchives: [], weatherApiKey: "", locationLat: null, locationLon: null, locationName: "", lastFrostDate: "2026-05-15",
        gridCellSizeCm: 30, unitSystem: "metric", backendUrl: null, theme: "light",
      },
      version: 3,
    }));
  });
  await page.reload();
}

const cell = (page: Page, x: number, y: number) => page.locator(`[data-bed-grid] [data-x="${x}"][data-y="${y}"]`);

for (const phone of [false, true]) {
  test.describe(phone ? "phone" : "desktop", () => {
    if (phone) test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

    test("corn with beans as intercrop: add from the inspector, see the chip, open it, reload", async ({ page }) => {
      await seed(page);
      await page.goto("/#/planner?bed=b1");
      const panel = page.locator(phone ? "[data-planner-sheet]" : "aside");

      // Corn on all nine cells.
      if (phone) await panel.getByRole("button", { expanded: false }).first().click();
      await panel.getByPlaceholder("Search plants…").fill("corn");
      await panel.getByRole("button", { name: /^Corn/ }).first().click();
      for (let y = 0; y < 3; y++) for (let x = 0; x < 3; x++) await cell(page, x, y).click();
      await expect(page.locator("[data-bed-grid] [data-planted]")).toHaveCount(9);
      await expect(page.locator("[data-intercrop-chip]")).toHaveCount(0);

      // Inspect the middle cell (a tap on a planted cell leaves placing) and add beans as an intercrop.
      await cell(page, 1, 1).click();
      if (phone) await panel.getByRole("button", { name: /^Details/ }).first().click();
      const here = panel.getByRole("region", { name: "Intercrops here" });
      await here.getByRole("button", { name: "Add intercrop" }).click();
      await expect(panel.getByRole("heading", { name: "Intercrop on Corn" })).toBeVisible();
      await panel.getByPlaceholder("Search plants…").fill("bean");
      await panel.getByRole("button", { name: /^Bush Bean/ }).first().click();
      const dialog = page.getByRole("dialog", { name: "Intercrop on Corn" });
      await expect(dialog.getByRole("radio", { name: "In the ground" })).toBeChecked();
      await dialog.getByRole("button", { name: "Add intercrop" }).click();
      await expect(page.getByText("Bush Bean added as intercrop on 9 cells")).toBeVisible();

      // The chip on every corn cell, the names in the accessible name; the main crop unchanged.
      await expect(page.locator("[data-intercrop-chip]")).toHaveCount(9);
      await expect(cell(page, 0, 0)).toHaveAccessibleName(/^Corn, with Bush Bean as intercrop, Row 1, cell 1/);
      await expect(page.locator("[data-bed-grid] [data-planted]")).toHaveCount(9);

      // Open the intercrop from the inspector: its label, Back to main crop, the sky ring on its cells.
      await here.getByRole("button", { name: /^Bush Bean/ }).click();
      const inspector = panel.getByRole("region", { name: "Intercrop: Bush Bean" });
      await expect(inspector.getByText("Intercrop", { exact: true })).toBeVisible();
      await expect(page.locator("[data-intercrop-selected]")).toHaveCount(9);
      await inspector.getByRole("button", { name: "Back to main crop" }).click();
      await expect(page.locator("[data-intercrop-selected]")).toHaveCount(0);

      // After a reload the intercrop is still there.
      await page.reload();
      await expect(page.locator("[data-intercrop-chip]")).toHaveCount(9);
      await expect(cell(page, 2, 2)).toHaveAccessibleName(/^Corn, with Bush Bean as intercrop/);
      await cell(page, 2, 2).click();
      if (phone) await panel.getByRole("button", { name: /^Details/ }).first().click();
      await expect(panel.getByRole("region", { name: "Intercrops here" }).getByRole("button", { name: /^Bush Bean/ })).toBeVisible();
    });
  });
}
