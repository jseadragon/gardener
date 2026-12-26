import { test, expect, type Page } from "./clock";

/**
 * Intercropping in a free bed (docs/design/intercropping.md §8.2, §13 E2E):
 * corn as the main planting, beans added as an intercrop over its rectangle
 * from the inspector, the dashed outline on the canvas, the intercrop selected
 * and moved over the corn with the keyboard, everything still there after a
 * reload, and the outline on the overview card. On a desktop and a phone.
 */

const block = (x: number, y: number, w: number, h: number) => Array.from({ length: w * h }, (_, i) => `${x + (i % w)}-${y + Math.floor(i / w)}`);

async function seed(page: Page) {
  const at = "2026-12-01T10:00:00.000Z";
  const corn = { id: "corn", plantId: "corn", cells: block(0, 0, 8, 6), status: "growing", plannedDate: "2026-12-01", plantedDate: "2026-12-01", updatedAt: at };
  const cells = corn.cells.map((key) => {
    const [cellX, cellY] = key.split("-").map(Number);
    return { cellX, cellY, plantId: "corn", plantedDate: corn.plantedDate, plantingId: "corn" };
  });
  const bed = { id: "b1", name: "Three sisters", x: 0, y: 0, width: 30, height: 12, layout: "free", cellSizeCm: 10, environmentType: "outdoor_bed", cells, plantings: [corn] };
  await page.goto("/");
  await page.evaluate(([bed, at]) => {
    localStorage.setItem("gardener-storage", JSON.stringify({
      state: {
        locale: "en", unitSystem: "metric", gardens: [{ id: "g1", name: "G", season: "2026", createdAt: at, updatedAt: at, beds: [bed] }], activeGardenId: "g1",
        lastFrostDate: "2026-05-15", gridCellSizeCm: 30, onboardingDone: true, hasCompletedOnboarding: true,
      },
      version: 8,
    }));
  }, [bed, at] as const);
  await page.reload();
}

for (const phone of [false, true]) {
  test.describe(phone ? "phone" : "desktop", () => {
    if (phone) test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

    test("corn with beans as intercrop: add over the planting, see the outline, select and move it, reload", async ({ page }) => {
      await seed(page);
      await page.goto("/#/planner?bed=b1");
      const panel = page.locator(phone ? "[data-planner-sheet]" : "aside.sticky");
      const canvas = page.locator("[data-free-bed]");
      await expect(canvas.locator("[data-intercrop]")).toHaveCount(0);

      // Select the corn and add beans as an intercrop.
      await canvas.locator('[data-planting="corn"]').click();
      if (phone) await panel.getByRole("button", { name: /^Details/ }).first().click();
      const here = panel.getByRole("region", { name: "Intercrops here" });
      await here.getByRole("button", { name: "Add intercrop" }).click();
      await expect(panel.getByRole("heading", { name: "Intercrop on Corn" })).toBeAttached();
      await panel.getByPlaceholder("Search plants…").fill("bean");
      await panel.getByRole("button", { name: /^Bush Bean/ }).first().click();
      const dialog = page.getByRole("dialog", { name: "Intercrop on Corn" });
      await expect(dialog.getByRole("checkbox")).toHaveCount(0);
      await dialog.getByRole("button", { name: "Add intercrop" }).click();
      await expect(page.getByText(/Bush Bean added as intercrop \(80\s×\s60\scm\)/)).toBeVisible();

      // The outline over the corn, the corn's name carries it.
      const bean = canvas.locator("[data-intercrop]");
      await expect(bean).toHaveCount(1);
      await expect(bean.locator("[data-ic-outline]")).toHaveAttribute("stroke-dasharray", "6 4");
      await expect(canvas.locator('[data-planting="corn"]')).toHaveAttribute("aria-label", /with Bush Bean as intercrop$/);

      // Select the intercrop: from "Intercrops here" on a phone, by its icon on a desktop.
      if (phone) await panel.getByRole("region", { name: "Intercrops here" }).getByRole("button", { name: /^Bush Bean/ }).click();
      else await bean.locator("[data-ic-icon-hit]").click();
      await expect(panel.getByRole("region", { name: "Intercrop: Bush Bean" })).toBeVisible();
      await expect(bean).toHaveAttribute("aria-pressed", "true");
      await expect(bean.locator("[data-ic-selected]")).toHaveCount(1);

      // The keyboard moves it over the corn; the live region names the layer.
      await bean.focus();
      await page.keyboard.press("ArrowRight");
      await expect(page.locator("[data-free-live]")).toContainText(/^Bush Bean, intercrop, 80\s×\s60\scm, \d+ plants?, 10\scm from the left/);
      await expect(canvas.locator('[data-planting="corn"]')).toHaveAttribute("aria-label", /^Corn, 80\s×\s60\scm/);

      // After a reload it is still there, and the overview card draws it.
      await page.reload();
      await expect(canvas.locator("[data-intercrop]")).toHaveCount(1);
      await page.goto("/#/planner");
      await expect(page.locator("[data-free-picture] [data-intercrop]")).toHaveCount(1);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    });
  });
}
