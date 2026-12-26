import { describe, it, expect } from "vitest";
import { createStore } from "zustand";
import { encodeGardenToUrl, decodeGardenFromUrl, generateShareUrl, importTemplateToStore } from "@/lib/sharing";
import { deriveCells } from "@/lib/plantings";
import { createGardenSlice, type GardenSlice } from "@/store/gardenSlice";
import type { Garden } from "@/types/garden";

const garden: Garden = {
  id: "g1",
  name: "My Garden",
  season: "2026",
  beds: [{
    id: "b1",
    name: "Tomato Bed",
    x: 0,
    y: 0,
    width: 4,
    height: 3,
    environmentType: "greenhouse",
    greenhouseConfig: {
      material: "glass",
      heated: true,
      heatingType: "electric",
      ventilation: "automatic",
      minTempC: 5,
      maxTempC: 35,
      frostProtectionWeeks: 4,
    },
    plantings: [],
    cells: [
      { cellX: 0, cellY: 0, plantId: "tomato" },
      { cellX: 1, cellY: 0, plantId: "basil" },
      { cellX: 2, cellY: 0, plantId: "tomato", variety: "San Marzano" },
    ],
  }],
  createdAt: "2026-01-01",
  updatedAt: "2026-01-01",
};

describe("Garden sharing", () => {
  it("should encode and decode a garden", () => {
    const encoded = encodeGardenToUrl(garden);
    expect(encoded).toBeTruthy();
    expect(typeof encoded).toBe("string");

    const decoded = decodeGardenFromUrl(encoded);
    expect(decoded).not.toBeNull();
    expect(decoded!.name).toBe("My Garden");
    expect(decoded!.beds).toHaveLength(1);
    expect(decoded!.beds[0].w).toBe(4);
    expect(decoded!.beds[0].h).toBe(3);
    expect(decoded!.beds[0].env).toBe("greenhouse");
    expect(decoded!.beds[0].cells).toHaveLength(3);
  });

  it("round-trips square sizes and keeps different densities of the same crop separate", () => {
    const bed = {
      ...garden.beds[0], layout: "squares" as const, cellSizeCm: 30.48,
      plantings: [
        { id: "a", plantId: "carrot", cells: ["0-0", "1-0", "2-0"], count: { plants: 10, cells: 3, plantId: "carrot" }, status: "growing" as const, updatedAt: "2026-01-01" },
        { id: "b", plantId: "carrot", cells: ["3-0"], count: { plants: 9, cells: 1, plantId: "carrot" }, status: "growing" as const, updatedAt: "2026-01-01" },
      ],
    };
    bed.cells = deriveCells(bed, bed.plantings);
    const token = new URL(generateShareUrl({ ...garden, beds: [bed] })).hash.split("?")[1];
    const template = decodeGardenFromUrl(new URLSearchParams(token).get("t")!)!;
    expect(template.beds[0]).toMatchObject({ cs: 30.48, l: "squares", cells: [[0, 0, "carrot", 3.33, 0], [1, 0, "carrot", 3.33, 0], [2, 0, "carrot", 3.33, 0], [3, 0, "carrot", 9, 1]] });
    const store = createStore<GardenSlice>()(createGardenSlice);
    importTemplateToStore(template, { ...store.getState(), getState: store.getState });
    const imported = store.getState().gardens[0].beds[0];
    expect(imported).toMatchObject({ cellSizeCm: 30.48, layout: "squares", width: 4, height: 3 });
    expect(imported.plantings.map(({ count }) => count?.plants)).toEqual([10, 9]);
    expect(imported.cells.map(({ plantId }) => plantId)).toEqual(["carrot", "carrot", "carrot", "carrot"]);
  });

  it("round-trips a low density whose two-decimal value would change its total", () => {
    const cells = Array.from({ length: 250 }, (_, x) => `${x}-0`);
    const bed = {
      ...garden.beds[0], width: 250, height: 1, layout: "squares" as const, cellSizeCm: 30.48,
      plantings: [{
        id: "wide", plantId: "zucchini", cells, status: "growing" as const, updatedAt: "2026-01-01",
        count: { plants: 1, cells: 250, plantId: "zucchini" },
      }],
    };
    bed.cells = deriveCells(bed, bed.plantings);
    const template = decodeGardenFromUrl(encodeGardenToUrl({ ...garden, beds: [bed] }))!;
    const store = createStore<GardenSlice>()(createGardenSlice);
    importTemplateToStore(template, { ...store.getState(), getState: store.getState });
    expect(store.getState().gardens[0].beds[0].plantings[0].count).toEqual({ plants: 1, cells: 250, plantId: "zucchini" });
  });

  it("preserves the rounded count of each planting when they share a fractional density", () => {
    const bed = {
      ...garden.beds[0], layout: "squares" as const, cellSizeCm: 30.48,
      plantings: [0, 1].map((x) => ({
        id: `carrot-${x}`, plantId: "carrot", cells: [`${x}-0`], status: "growing" as const,
        updatedAt: "2026-01-01", count: { plants: 3, cells: 2, plantId: "carrot" },
      })),
    };
    bed.cells = deriveCells(bed, bed.plantings);
    const template = decodeGardenFromUrl(encodeGardenToUrl({ ...garden, beds: [bed] }))!;
    const store = createStore<GardenSlice>()(createGardenSlice);
    importTemplateToStore(template, { ...store.getState(), getState: store.getState });
    expect(store.getState().gardens[0].beds[0].plantings.map(({ cells, count }) => [cells, count?.plants]))
      .toEqual([[["0-0"], 2], [["1-0"], 2]]);
  });

  it("imports legacy links and drops invalid square sizes and densities", () => {
    const template = decodeGardenFromUrl(btoa(JSON.stringify({
      v: 1, name: "Legacy", beds: [
        { name: "Old", w: 2, h: 1, env: "outdoor_bed", cells: [[0, 0, "carrot"]] },
        { name: "Invalid", w: 2, h: 1, env: "outdoor_bed", cs: 0, l: "squares", cells: [[0, 0, "tomato", -5], null, [4, 0, "carrot", 9]] },
      ],
    })))!;
    const store = createStore<GardenSlice>()(createGardenSlice);
    importTemplateToStore(template, { ...store.getState(), getState: store.getState });
    const [legacy, invalid] = store.getState().gardens[0].beds;
    expect(legacy.plantings.map((p) => [p.plantId, p.count])).toEqual([["carrot", undefined]]);
    expect(invalid).not.toHaveProperty("layout");
    expect(invalid).not.toHaveProperty("cellSizeCm");
    expect(invalid.plantings.map((p) => [p.plantId, p.count])).toEqual([["tomato", undefined]]);
  });

  it("should return null for invalid data", () => {
    expect(decodeGardenFromUrl("invalid")).toBeNull();
    expect(decodeGardenFromUrl("")).toBeNull();
  });

  it("should produce reasonably sized URLs", () => {
    const encoded = encodeGardenToUrl(garden);
    // base64 of a small garden should be under 1KB
    expect(encoded.length).toBeLessThan(1000);
  });
});
