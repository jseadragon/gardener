import { test, expect, type Page } from "./clock";

/**
 * Free beds, stage 3a (docs/design/plant-counts-and-free-beds.md §7.1, §7.3,
 * §12 E2E): create a free bed in the bed dialog, place garlic (a tap on the
 * desktop, "Place at a free spot" on a phone), reload, and find it drawn on
 * the canvas and listed under it with its size and plants; a size above the
 * cell cap cannot be saved. Resizing with the keyboard comes with the editor
 * (stage 3b).
 */

async function seed(page: Page) {
  await page.goto("/");
  await page.evaluate(() => {
    localStorage.setItem("gardener-storage", JSON.stringify({
      state: {
        locale: "en",
        gardens: [{ id: "g1", name: "E2E Garden", season: "2026", beds: [], createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" }],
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

async function pickPlant(page: Page, phone: boolean, query: string, name: RegExp) {
  const scope = phone ? page.locator("[data-planner-sheet]") : page.locator("aside");
  if (phone) await scope.getByRole("button", { expanded: false }).first().click();
  await scope.getByPlaceholder("Search plants…").fill(query);
  await scope.getByRole("button", { name }).first().click();
}

for (const phone of [false, true]) {
  test.describe(phone ? "phone" : "desktop", () => {
    if (phone) test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

    test("free bed: create, place garlic, reload; the cell cap holds in the dialog", async ({ page }) => {
      await seed(page);
      await page.goto("/#/planner");
      await page.getByRole("button", { name: /Add bed/i }).first().click();
      const dialog = page.getByRole("dialog");
      await dialog.getByLabel("Name").fill("Free bed");
      await dialog.getByRole("radio", { name: "Free" }).click();
      await expect(dialog.getByLabel("Grid size (cm)")).toHaveValue("10");
      await dialog.getByLabel("Width (m)").fill("6");
      await dialog.getByLabel("Length (m)").fill("1.2");
      await expect(dialog.getByText(/60 × 12 cells/)).toBeVisible();
      await dialog.getByRole("button", { name: /^Save$/ }).click();
      await expect(page.getByRole("heading", { name: "Free bed" })).toBeVisible();
      const canvas = page.getByRole("group", { name: /^Free bed, free bed/ });
      await expect(canvas).toBeVisible();
      // Never BedGrid: no cell buttons.
      await expect(page.locator("[data-bed-grid] [data-x]")).toHaveCount(0);

      await pickPlant(page, phone, "garlic", /Garlic/);
      if (phone) {
        await page.getByRole("button", { name: "Place at a free spot" }).click();
      } else {
        // A tap near the right end: the 20 × 30 cm station goes there.
        const box = (await page.locator("[data-ground]").boundingBox())!;
        await page.mouse.click(box.x + box.width * 0.9, box.y + box.height * 0.3);
      }
      const garlic = canvas.getByRole("button", { name: /^Garlic, 20 × 30\s?cm, 1 plant$/ });
      await expect(garlic).toBeVisible();

      await page.reload();
      await expect(canvas.getByRole("button", { name: /^Garlic/ })).toBeVisible();
      const list = page.locator("section").filter({ has: page.getByRole("heading", { name: "In this bed" }) });
      await expect(list.getByRole("button", { name: /Garlic/ })).toContainText(/1 plant · 20 × 30\s?cm/);

      // The cell cap: 6 × 20 m at 10 cm is 12,000 cells.
      await page.getByRole("button", { name: "Actions for Free bed" }).click();
      await page.getByRole("menuitem", { name: "Edit bed" }).click();
      await dialog.getByLabel("Length (m)").fill("20");
      await expect(dialog.getByText(/At this grid a free bed holds at most 20\s?m² \(2,000 cells\)\./)).toBeVisible();
      await expect(dialog.getByRole("button", { name: /^Save$/ })).toBeDisabled();
    });
  });
}
