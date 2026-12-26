/**
 * Readers of the intercrop layer (docs/design/intercropping.md §4, §6, §7,
 * §13 "Yield", "Tasks", "Issues"; PR 4b): forecasts and intercropAreaM2 with
 * the three-sisters worked example of §6, plant-number labels, harvest-ready,
 * plan tasks with the duplicate-id guard, rotation across layers, the
 * same-key rules and the two new warnings, analytics and the season and
 * timeline readers. Beds without intercrops must give the numbers they gave
 * before: every reader is also checked against the bed without its intercrops.
 * Fixed dates throughout: `today` comes in through the context.
 */
import { describe, it, expect } from "vitest";
import plantsData from "@/data/plants.json";
import type { Plant } from "@/types/plant";
import type { Bed, Garden, Planting } from "@/types/garden";
import { EPOCH, withPlantings } from "@/lib/plantings";
import { currentPlantIds, intercropSet, layeredPlantings, withIntercrops } from "@/lib/layers";
import { frostRiskByBed } from "@/lib/weatherAlerts";
import { intercropAreaM2, intercropPlants, plantsByCrop, plantsByCropInBed, plantsInBed, plantsOnRows } from "@/lib/plantCounts";
import { bedCropAreas, bedForecastKg, bedPlantAreas, getForecastYield, intercropAreas, plantedAreaByPlant } from "@/lib/metrics";
import { calculateSufficiency, estimatePlantArea, forecastPlanting, hasPlannedPlantings, plannedPlantingForecasts, type ForecastCtx } from "@/lib/sufficiency";
import { getHarvestReady } from "@/lib/season";
import { gardenPlanTasks } from "@/lib/planTasks";
import { bedRotation } from "@/lib/rotation";
import { bedIssues, plantingIssues, type OccupancyCtx, type PlantingIssue } from "@/lib/occupancy";
import { bedUseByMonth, gardenAnalytics } from "@/lib/analytics";
import { endSeasonItems, gardenSeasonsList, historySeasonCount, plansDueBy } from "@/lib/lifecycle";
import { gardenSeasons } from "@/components/planner/planTime";

const plants = plantsData as Plant[];
const plantMap = new Map(plants.map((p) => [p.id, p]));
const GRID = 30;

const D = (iso: string) => {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, m - 1, d);
};
const ctx = (over: Partial<ForecastCtx> = {}): ForecastCtx => ({
  lastFrostDate: "2026-05-15", today: D("2026-06-15"), plantMap, locationLat: 48,
  gardenCreatedAt: "2025-03-10T09:00:00.000Z", gridCellSizeCm: GRID, ...over,
});

const all9 = ["0-0", "1-0", "2-0", "0-1", "1-1", "2-1", "0-2", "1-2", "2-2"];
const pl = (id: string, plantId: string, cells: string[], over: Partial<Planting> = {}): Planting => ({
  id, plantId, cells, status: "growing", plantedDate: "2026-05-20", plannedDate: "2026-05-20", updatedAt: EPOCH, ...over,
});
const planned = (id: string, plantId: string, cells: string[], date: string, over: Partial<Planting> = {}): Planting =>
  pl(id, plantId, cells, { status: "planned", plantedDate: undefined, plannedDate: date, ...over });
const cleared = (id: string, plantId: string, cells: string[], planted: string, clearedDate: string, over: Partial<Planting> = {}): Planting =>
  pl(id, plantId, cells, { status: "cleared", plantedDate: planted, plannedDate: planted, clearedDate, ...over });

const bed = (plantings: Planting[], intercrops: Planting[] = [], over: Partial<Bed> = {}): Bed => {
  const b = withPlantings({ id: "b1", name: "Bed", x: 0, y: 0, width: 3, height: 3, environmentType: "outdoor_bed", cells: [], plantings: [], ...over }, plantings);
  return intercrops.length > 0 ? withIntercrops(b, intercrops) : b;
};
const garden = (beds: Bed[]): Garden => ({ id: "g1", name: "G", beds, season: "2026", createdAt: "2025-03-10T09:00:00.000Z", updatedAt: EPOCH });
/** The same bed without its intercrop layer: the reference every main-layer number must match. */
const mainOnly = (b: Bed): Bed => {
  const { intercrops: _ic, ...rest } = b;
  void _ic;
  return rest as Bed;
};

/** §6 worked example: classic 3 × 3 bed at 30 cm, corn main, beans and pumpkin as intercrops on all 9 cells, no counts. */
const corn = pl("corn", "corn", all9);
const beans = pl("beans", "bean", all9, { plantedDate: "2026-05-27", plannedDate: "2026-05-27" });
const pumpkin = pl("pumpkin", "pumpkin", all9, { plantedDate: "2026-05-27", plannedDate: "2026-05-27" });
const sisters = () => bed([corn], [beans, pumpkin]);

const near = (v: number) => expect.closeTo(v, 9);
const kgm2 = (plantId: string) => plantMap.get(plantId)?.expectedYieldKgPerM2 ?? 0;

describe("yield and forecasts (§6)", () => {
  it("the three-sisters worked example: corn 0.81 m² (today's rule, bed cap), beans 0.36 m², pumpkin 0.81 m²", () => {
    const b = sisters();
    const c = ctx();
    expect(intercropAreaM2(beans, plantMap.get("bean"), b, GRID)).toEqual(near(0.36));
    expect(intercropAreaM2(pumpkin, plantMap.get("pumpkin"), b, GRID)).toEqual(near(0.81));
    // forecastPlanting finds the layer itself (findPlanting) and takes the intercrop branch.
    expect(forecastPlanting(corn, b, c)?.areaM2).toEqual(near(0.81));
    expect(forecastPlanting(beans, b, c)?.areaM2).toEqual(near(0.36));
    expect(forecastPlanting(pumpkin, b, c)?.areaM2).toEqual(near(0.81));
    expect(forecastPlanting(beans, b, c)?.kg).toEqual(near(0.36 * kgm2("bean")));
    // Current forecast: the same areas per crop.
    const area = plantedAreaByPlant([garden([b])], GRID, plantMap);
    expect(area.corn).toEqual(near(0.81));
    expect(area.bean).toEqual(near(0.36));
    expect(area.pumpkin).toEqual(near(0.81));
    expect(getForecastYield([garden([b])], plantMap, GRID).byPlant.bean).toEqual(near(360 * kgm2("bean")));
    expect(estimatePlantArea([garden([b])], "pumpkin", GRID, plantMap)).toEqual(near(0.81));
  });

  it("main-layer numbers are identical with and without intercrops", () => {
    const b = sisters();
    const ref = mainOnly(b);
    const c = ctx();
    expect(forecastPlanting(corn, b, c)).toEqual(forecastPlanting(corn, ref, c));
    expect(bedPlantAreas(b, plantMap, GRID)).toEqual(bedPlantAreas(ref, plantMap, GRID));
    expect(bedCropAreas(ref, plantMap, GRID)).toEqual(bedPlantAreas(ref, plantMap, GRID));
    expect(intercropAreas(ref, plantMap, GRID)).toEqual([]);
    expect(bedForecastKg(b, plantMap, GRID) - bedForecastKg(ref, plantMap, GRID))
      .toEqual(near(0.36 * kgm2("bean") + 0.81 * kgm2("pumpkin")));
  });

  it("no share between intercrops, no bed cap: a fourth layer adds its own area", () => {
    const b = bed([corn], [beans, pumpkin, pl("pea", "pea", all9)]);
    expect(forecastPlanting(beans, b, ctx())?.areaM2).toEqual(near(0.36));
    // pea 5 × 50 cm: 9 × 0.025 = 0.225 m².
    expect(plantedAreaByPlant([garden([b])], GRID, plantMap).pea).toEqual(near(0.225));
  });

  it("square and free beds: the count sets the plants, the footprint caps them; unusable keys never count", () => {
    const squares = bed([], [pl("beans", "bean", all9, { count: { plants: 4, cells: 9, plantId: "bean" } })], { layout: "squares", cellSizeCm: 30 });
    expect(intercropAreaM2(squares.intercrops![0], plantMap.get("bean"), squares, GRID)).toEqual(near(4 * 0.04));
    // Default per square for beans at 30 cm: 3 × 3 = 9 plants → 81 × 0.04 > footprint 0.81.
    const dense = bed([], [pl("beans", "bean", all9)], { layout: "squares", cellSizeCm: 30 });
    expect(intercropAreaM2(dense.intercrops![0], plantMap.get("bean"), dense, GRID)).toEqual(near(0.81));
    // Keys an older build's resize left outside the bed, and paths, are not counted.
    const shrunk: Bed = { ...sisters(), width: 3, height: 1, paths: ["1-0"] };
    expect(intercropPlants(beans, plantMap.get("bean"), shrunk, GRID)).toBe(2);
    expect(intercropAreaM2(beans, plantMap.get("bean"), shrunk, GRID)).toEqual(near(2 * 0.04));
  });

  it("calculateSufficiency counts growing intercrops with their own area and planting dates", () => {
    const b = sisters();
    const res = calculateSufficiency([garden([b])], plants, 2, GRID, "2026-05-15", [], [], D("2026-06-15"));
    const ref = calculateSufficiency([garden([mainOnly(b)])], plants, 2, GRID, "2026-05-15", [], [], D("2026-06-15"));
    const row = (r: typeof res, id: string) => r.plantYields.find((y) => y.plantId === id);
    expect(row(res, "bean")?.areaM2).toEqual(near(0.36));
    expect(row(res, "pumpkin")?.areaM2).toEqual(near(0.81));
    expect(row(res, "corn")).toEqual(row(ref, "corn"));
    expect(row(ref, "bean")).toBeUndefined();
  });

  it("planned intercrops are planned forecasts; growing and cleared ones are not", () => {
    const b = bed([corn], [planned("later", "bean", all9, "2026-07-01"), cleared("old", "bean", ["0-0"], "2026-04-01", "2026-05-01")]);
    expect(hasPlannedPlantings([garden([b])])).toBe(true);
    expect(hasPlannedPlantings([garden([mainOnly(b)])])).toBe(false);
    const fc = plannedPlantingForecasts([garden([b])], ctx());
    expect(fc.map((f) => [f.plantingId, f.areaM2])).toEqual([["later", near(0.36)]]);
  });
});

describe("plant-number labels (§4)", () => {
  it("plantsInBed and plantsByCropInBed add growing intercrops: 9 corn, 9 beans, 4 pumpkins", () => {
    const b = bed([corn], [beans, pl("pumpkin", "pumpkin", all9, { count: { plants: 4, cells: 9, plantId: "pumpkin" } }), planned("plan", "pea", all9, "2026-07-01")]);
    expect(Object.fromEntries(plantsByCropInBed(b, plantMap, GRID))).toEqual({ corn: 9, bean: 9, pumpkin: 4 });
    expect(plantsInBed(b, plantMap, GRID)).toBe(22);
  });

  it("without intercrops they equal plantsOnRows and plantsByCrop", () => {
    const b = bed([corn, pl("lettuce", "lettuce", ["0-0"])], [], { layout: "squares", cellSizeCm: 30 });
    expect(plantsInBed(b, plantMap, GRID)).toBe(plantsOnRows(b, plantMap, GRID));
    expect(plantsByCropInBed(b, plantMap, GRID)).toEqual(plantsByCrop(b, b.cells, plantMap, GRID));
  });
});

describe("harvest-ready (§4)", () => {
  it("a growing intercrop whose window is open adds its plants; a bed without one is unchanged", () => {
    // bean: 50–65 days after 27 May → 16 Jul – 31 Jul; lettuce: 30–60 days after 20 May → 19 Jun – 19 Jul.
    const b = bed([pl("lettuce", "lettuce", ["0-0", "1-0"])], [beans]);
    const day = D("2026-07-20");
    const ready = getHarvestReady([garden([b])], plantMap, day, "2026-05-15", GRID);
    expect(ready.map((r) => [r.plantId, r.cells])).toEqual(expect.arrayContaining([["bean", 9], ["lettuce", 2]]));
    expect(getHarvestReady([garden([mainOnly(b)])], plantMap, day, "2026-05-15", GRID).map((r) => r.plantId)).toEqual(["lettuce"]);
    // The same crop in both layers is one entry with both plant numbers.
    const twice = bed([pl("b-main", "bean", ["0-0"], { plantedDate: "2026-05-27" })], [beans]);
    expect(getHarvestReady([garden([twice])], plantMap, day, "2026-05-15", GRID).map((r) => [r.key, r.cells])).toEqual([["b1:bean", 10]]);
  });
});

describe("plan tasks (§4, §5.1)", () => {
  const tctx = { lastFrostDate: "2026-05-15", today: D("2026-06-15"), plantMap, locationLat: 48 };

  it("an intercrop gets sowing, harvest and clear tasks like a planting", () => {
    const b = bed([corn], [planned("ic-bean", "bean", all9, "2026-07-01")]);
    const keys = gardenPlanTasks(garden([b]), tctx).filter((d) => d.plantingId === "ic-bean").map((d) => d.key);
    expect(keys).toEqual(expect.arrayContaining(["ic-bean:sow_outdoors:0", "ic-bean:harvest:0", "ic-bean:clear:0"]));
    // The main layer's tasks are the ones it had alone.
    const main = (g: Garden) => gardenPlanTasks(g, tctx).filter((d) => d.plantingId === "corn");
    expect(main(garden([b]))).toEqual(main(garden([mainOnly(b)])));
  });

  it("a planting id met twice (an unrepaired older-build duplicate) yields its tasks once", () => {
    const first = bed([planned("dup", "bean", ["0-0"], "2026-07-01")]);
    const second = bed([], [planned("dup", "pea", ["1-1"], "2026-07-01")], { id: "b2" });
    const desired = gardenPlanTasks(garden([first, second]), tctx);
    const keys = desired.map((d) => d.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(desired.filter((d) => d.plantingId === "dup").every((d) => d.plantId === "bean" && d.bedId === "b1")).toBe(true);
    // A cleared copy does not hide a current one.
    const history = bed([cleared("dup2", "bean", ["0-0"], "2025-05-01", "2025-08-01")]);
    const current = bed([], [planned("dup2", "pea", ["1-1"], "2026-07-01")], { id: "b2" });
    expect(gardenPlanTasks(garden([history, current]), tctx).some((d) => d.plantingId === "dup2" && d.plantId === "pea")).toBe(true);
    // Within one bed an intercrop with a main planting's id is not counted at all (layeredPlantings, as findPlanting).
    const same = bed([cleared("dup3", "bean", ["0-0"], "2025-05-01", "2025-08-01")], [planned("dup3", "pea", ["1-1"], "2026-07-01")]);
    expect(gardenPlanTasks(garden([same]), tctx).some((d) => d.plantingId === "dup3")).toBe(false);
  });
});

describe("rotation across layers (§7)", () => {
  it("a legume intercrop of last season is a predecessor of a legume main crop", () => {
    const b = bed(
      [cleared("corn25", "corn", all9, "2025-05-20", "2025-09-10"), planned("pea26", "pea", ["0-0", "1-0"], "2026-07-01")],
      [cleared("bean25", "bean", all9, "2025-05-27", "2025-08-20")],
    );
    const r = bedRotation(b, ctx());
    expect(r.status).toBe("conflict");
    expect(r.conflicts.map((c) => [c.issue.type, c.plantId, c.otherPlantId])).toContainEqual(["rotationSameFamily", "pea", "bean"]);
    expect(r.last.families.map((f) => f.family)).toContain("fabaceae");
    expect(bedRotation(mainOnly(b), ctx()).status).not.toBe("conflict");
  });

  it("an intercrop is checked itself: beans as intercrop after peas as main crop", () => {
    const b = bed([cleared("pea25", "pea", all9, "2025-04-01", "2025-07-01")], [planned("bean26", "bean", all9, "2026-07-01")]);
    expect((bedIssues(b, ctx()).get("bean26") ?? []).map((i) => i.type)).toContain("rotationSameFamily");
  });
});

describe("same-key rules and warnings (§7)", () => {
  const types = (list: PlantingIssue[] | undefined) => (list ?? []).map((i) => i.type);
  const SAME_KEY = ["occupied", "overlap", "tight", "intercropSameCrop", "intercropAntagonist"];

  it("three sisters: no occupied / overlap / tight between layers, and companions get no message", () => {
    const issues = bedIssues(sisters(), ctx());
    for (const id of ["corn", "beans", "pumpkin"]) expect(types(issues.get(id)).filter((t) => SAME_KEY.includes(t))).toEqual([]);
  });

  it("the same crop on the same ground and time warns on both plantings", () => {
    const b = bed([pl("b-main", "bean", all9)], [beans]);
    const issues = bedIssues(b, ctx());
    expect(issues.get("b-main")).toEqual([expect.objectContaining({
      severity: "warning", type: "intercropSameCrop", messageKey: "validation.intercropSameCrop", otherId: "beans", cells: all9,
      messageParams: { plant: "bean", other: "bean", cells: 9 },
    })]);
    expect(types(issues.get("beans"))).toEqual(["intercropSameCrop"]);
  });

  it("antagonists on the same ground warn both ways, also when only one side lists the other", () => {
    const b = bed([pl("onion", "onion", all9, { plantedDate: "2026-04-15", plannedDate: "2026-04-15" })], [beans]);
    const issues = bedIssues(b, ctx());
    expect(issues.get("beans")?.find((i) => i.type === "intercropAntagonist")).toMatchObject({
      messageKey: "validation.intercropAntagonist", otherId: "onion", messageParams: { plant: "bean", other: "onion" },
    });
    expect(types(issues.get("onion"))).toContain("intercropAntagonist");
    // Only onion lists bean.
    const oneWay = new Map(plantMap);
    oneWay.set("bean", { ...plantMap.get("bean")!, antagonists: [] });
    const c = ctx({ plantMap: oneWay });
    expect(types(bedIssues(b, c).get("beans"))).toContain("intercropAntagonist");
    expect(types(bedIssues(b, c).get("onion"))).toContain("intercropAntagonist");
  });

  it("a concurrent intercrop of the same family is no succession: no sameSeasonFamily, but a later one is", () => {
    const b = bed([pl("pea", "pea", all9)], [pl("beans-now", "bean", all9, { plantedDate: "2026-05-27", plannedDate: "2026-05-27" })]);
    const issues = bedIssues(b, ctx());
    expect(types(issues.get("beans-now"))).not.toContain("sameSeasonFamily");
    expect(types(issues.get("pea"))).not.toContain("sameSeasonFamily");
    // A main pea after a cleared main pea of this season still gets it.
    const succession = bed([cleared("pea1", "pea", all9, "2026-03-20", "2026-06-01"), planned("pea2", "pea", all9, "2026-06-20")], [beans]);
    expect(types(bedIssues(succession, ctx()).get("pea2"))).toContain("sameSeasonFamily");
  });

  it("a cleared main pea, then a later planned intercrop bean of the same family, still gets sameSeasonFamily", () => {
    const b = bed([cleared("pea1", "pea", all9, "2026-03-20", "2026-06-01")], [planned("bean2", "bean", all9, "2026-06-20")]);
    expect(types(bedIssues(b, ctx()).get("bean2"))).toContain("sameSeasonFamily");
  });

  it("no warning without a shared day, and none for history", () => {
    const later = planned("late-bean", "bean", all9, "2026-11-01");
    const b = bed([pl("onion", "onion", all9, { plantedDate: "2026-04-15", plannedDate: "2026-04-15", status: "cleared", clearedDate: "2026-06-01" })], [later]);
    expect(types(bedIssues(b, ctx(), () => true).get("late-bean")).filter((t) => SAME_KEY.includes(t))).toEqual([]);
    expect(types(bedIssues(b, ctx(), () => true).get("onion")).filter((t) => SAME_KEY.includes(t))).toEqual([]);
  });

  it("two main plantings still conflict in a bed that has intercrops", () => {
    const b = bed([pl("onion", "onion", ["0-0"]), planned("lettuce", "lettuce", ["0-0"], "2026-06-20")], [beans]);
    expect(types(bedIssues(b, ctx()).get("lettuce"))).toContain("overlap");
    expect(bedIssues(b, ctx()).get("lettuce")).toEqual(bedIssues(mainOnly(b), ctx()).get("lettuce"));
  });

  it("plantingIssues finds a stored intercrop's layer; a prospective intercrop passes its layer", () => {
    const b = bed([pl("b-main", "bean", all9)]);
    const probe = planned("probe", "bean", ["0-0"], "2026-06-20");
    expect(types(plantingIssues(b, probe, ctx()))).toContain("overlap");
    expect(types(plantingIssues(b, probe, ctx(), "intercrop"))).toEqual(["intercropSameCrop"]);
    const stored = bed([pl("b-main", "bean", all9)], [beans]);
    expect(types(plantingIssues(stored, beans, ctx()))).toEqual(["intercropSameCrop"]);
  });
});

describe("analytics (§4)", () => {
  it("planned kg of the season include the intercrops' forecasts; bed use counts a shared key once", () => {
    const b = sisters();
    const c = ctx();
    const total = (g: Garden) => gardenAnalytics(g, [], c).season(2026).totals;
    const kg = (p: Planting) => forecastPlanting(p, b, c)!.kg;
    expect(total(garden([b])).plannedKg).toEqual(near(kg(corn) + kg(beans) + kg(pumpkin)));
    expect(total(garden([b])).areaM2).toEqual(near(0.81 + 0.36 + 0.81));
    expect(total(garden([mainOnly(b)])).plannedKg).toEqual(near(kg(corn)));
    // Beans stand within the corn's time on its cells: the bed is not used more.
    const inside = bed([corn], [beans]);
    expect(bedUseByMonth([inside], 2026, c)).toEqual(bedUseByMonth([mainOnly(inside)], 2026, c));
  });

  it("an intercrop standing alone uses its cells", () => {
    const alone = bed([], [beans]);
    const used = bedUseByMonth([alone], 2026, ctx()).reduce((s, m) => s + m.used, 0);
    expect(used).toBeGreaterThan(0);
  });

  it("harvests are attributed to intercrops of the same bed and crop", () => {
    const harvest = { id: "h1", plantId: "bean", bedId: "b1", gardenId: "g1", date: "2026-07-20", weightGrams: 500 };
    const a = gardenAnalytics(garden([sisters()]), [harvest as never], ctx({ today: D("2026-08-01") }));
    expect(a.attribution.get("h1")).toBe("beans");
  });
});

describe("seasons and timelines (§4)", () => {
  const occ: OccupancyCtx = ctx();
  const b = bed(
    [pl("corn", "corn", all9)],
    [cleared("bean24", "bean", ["0-0"], "2024-05-20", "2024-08-01"), pl("pumpkin", "pumpkin", all9), planned("pea", "pea", ["1-1"], "2026-06-18")],
  );

  it("gardenSeasons and historySeasonCount see intercrop history", () => {
    expect(gardenSeasons(garden([b]), occ)).toContain(2024);
    expect(gardenSeasons(garden([mainOnly(b)]), occ)).not.toContain(2024);
    expect(historySeasonCount(b, occ)).toBe(1);
    expect(historySeasonCount(mainOnly(b), occ)).toBe(0);
  });

  it("plansDueBy and endSeasonItems list intercrops", () => {
    expect(plansDueBy([garden([b])], D("2026-06-15"), D("2026-06-21")).map((d) => d.planting.id)).toEqual(["pea"]);
    expect(endSeasonItems(garden([b]), occ).map((i) => i.planting.id)).toEqual(["corn", "pumpkin"]);
  });

  it("gardenSeasonsList adds the intercrops' crops and plants", () => {
    const entry = gardenSeasonsList(garden([b]), [], occ, GRID).find((e) => e.season === 2026)!;
    expect(entry.beds[0].crops.map((cr) => cr.plantId)).toEqual(["corn", "pumpkin", "pea"]);
    expect(entry.plants).toBe(9 + 9 + 1);
    expect(entry.hasPlans).toBe(true);
  });
});

describe("layeredPlantings: one rule for every reader (§4)", () => {
  it("lists the main layer as it is, then the intercrops findPlanting resolves to themselves", () => {
    const dupOfMain = pl("corn", "squash", ["0-0"]);
    const dupOfIc = pl("beans", "pea", ["0-0"]);
    const b = bed([corn], [beans, dupOfMain, dupOfIc]);
    expect(layeredPlantings(b).map((e) => [e.planting.plantId, e.layer])).toEqual([["corn", "main"], ["bean", "intercrop"]]);
    expect([...intercropSet(b)]).toEqual([b.intercrops![0]]);
    expect(layeredPlantings(b)).toBe(layeredPlantings(b));
    // The skipped duplicates count nowhere: no issues, no forecast rows, no tasks.
    expect((bedIssues(b, ctx()).get("corn") ?? []).filter((i) => i.otherId === "corn")).toEqual([]);
    expect(bedIssues(b, ctx()).get("beans")?.some((i) => i.type === "intercropSameCrop")).not.toBe(true);
    expect(currentPlantIds(b)).toEqual(["corn", "bean"]);
    // Plant numbers and areas count the skipped duplicates nowhere either.
    expect(plantsInBed(b, plantMap, GRID)).toBe(9 + 9);
    expect(Object.keys(plantedAreaByPlant([garden([b])], GRID, plantMap)).sort()).toEqual(["bean", "corn"]);
    expect(plantedAreaByPlant([garden([b])], GRID, plantMap).bean).toEqual(near(0.36));
  });

  it("a bed without intercrops lists its plantings in order, all main", () => {
    const b = bed([corn, pl("lettuce", "lettuce", ["0-0"])]);
    expect(layeredPlantings(b).map((e) => e.planting)).toEqual(b.plantings);
    expect(layeredPlantings(b).every((e) => e.layer === "main")).toBe(true);
  });
});

describe("frost risk (§4, explicit add)", () => {
  const frost = { coldest: { date: "2026-06-16", tempMin: -2 } };
  it("a growing frost-tender intercrop puts the bed at risk; a harvested one past its grace does not", () => {
    // Lettuce is not frost-tender; the pumpkin intercrop is.
    const b = bed([pl("lettuce", "lettuce", all9)], [pumpkin]);
    expect(frostRiskByBed([b], plantMap, frost)).toEqual([{ bedId: "b1", plantIds: ["pumpkin"] }]);
    expect(frostRiskByBed([mainOnly(b)], plantMap, frost)).toEqual([]);
    // Planted in 2025: its window plus the grace has ended by June 2026.
    const old = bed([], [pl("old", "pumpkin", all9, { plantedDate: "2025-05-27", plannedDate: "2025-05-27" })]);
    expect(frostRiskByBed([old], plantMap, frost, { now: D("2026-06-15"), lastFrostDate: "2026-05-15" })).toEqual([]);
  });
});
