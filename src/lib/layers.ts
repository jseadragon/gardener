/**
 * The planting layers of a bed (docs/design/intercropping.md §4): the main
 * layer `plantings` (one growing crop per key, projected into `cells`) and the
 * intercrop layer `intercrops` (crops that share ground with it on purpose,
 * never projected, never claim-resolved).
 *
 * Pure. `bedIntercrops` and `withIntercrops` live in lib/plantings.ts beside
 * `withPlantings`, so the normaliser and the merge use them without an import
 * cycle; they are re-exported here, the module readers and actions import.
 */
import type { Bed, Planting } from "@/types/garden";
import { bedIntercrops, withIntercrops, withPlantings } from "./plantings";

export { bedIntercrops, withIntercrops };

export type Layer = "main" | "intercrop";

const allCache = new WeakMap<Bed, Planting[]>();
const idCache = new WeakMap<Bed, Map<string, { planting: Planting; layer: Layer }>>();

/** Every planting of the bed: `plantings`, then its intercrops. Memoised per bed object. */
export function allPlantings(bed: Bed): Planting[] {
  let all = allCache.get(bed);
  if (!all) {
    const main = Array.isArray(bed.plantings) ? bed.plantings : [];
    const ic = bedIntercrops(bed);
    all = ic.length === 0 ? main : [...main, ...ic];
    allCache.set(bed, all);
  }
  return all;
}

/**
 * The planting with this id and the layer that holds it, or null. Ids are
 * unique across both layers (dedupeIds); should a duplicate slip through, the
 * first occurrence in allPlantings order wins (main layer first, as `find`
 * over `plantings` did). Memoised per bed object (one id map).
 */
export function findPlanting(bed: Bed, id: string): { planting: Planting; layer: Layer } | null {
  let byId = idCache.get(bed);
  if (!byId) {
    byId = new Map();
    const map = byId;
    const add = (list: Planting[], layer: Layer) => {
      for (const p of list) if (!map.has(p.id)) map.set(p.id, { planting: p, layer });
    };
    add(Array.isArray(bed.plantings) ? bed.plantings : [], "main");
    add(bedIntercrops(bed), "intercrop");
    idCache.set(bed, byId);
  }
  return byId.get(id) ?? null;
}

/** A planting of the bed with the layer that holds it. */
export interface LayeredPlanting {
  planting: Planting;
  layer: Layer;
}

const layeredCache = new WeakMap<Bed, LayeredPlanting[]>();

/**
 * Every planting of the bed with its layer, the one rule for readers that
 * count both layers (design intercropping §4): the main layer as it is, then
 * each intercrop that findPlanting resolves to itself. An intercrop whose id
 * a main planting (or an earlier intercrop) already holds, a duplicate the
 * load-time dedupeIds has not repaired yet, is left out, so readers agree
 * with findPlanting. Memoised per bed object.
 */
export function layeredPlantings(bed: Bed): LayeredPlanting[] {
  let out = layeredCache.get(bed);
  if (!out) {
    const list: LayeredPlanting[] = (Array.isArray(bed.plantings) ? bed.plantings : []).map((planting) => ({ planting, layer: "main" as const }));
    for (const p of bedIntercrops(bed)) if (findPlanting(bed, p.id)?.planting === p) list.push({ planting: p, layer: "intercrop" });
    out = list;
    layeredCache.set(bed, out);
  }
  return out;
}

/** The intercrops of the bed that layeredPlantings counts, as a set of planting objects. Memoised per bed object. */
const intercropSetCache = new WeakMap<Bed, ReadonlySet<Planting>>();
export function intercropSet(bed: Bed): ReadonlySet<Planting> {
  let set = intercropSetCache.get(bed);
  if (!set) {
    set = new Set(layeredPlantings(bed).flatMap((e) => (e.layer === "intercrop" ? [e.planting] : [])));
    intercropSetCache.set(bed, set);
  }
  return set;
}

/**
 * The crops in the bed now: its rows (`bed.cells`, the main layer) and the
 * growing intercrops layeredPlantings counts, rows first. For the "in the
 * garden" checks (plant list, seeds, preservation).
 */
export function currentPlantIds(bed: Bed): string[] {
  const ids = new Set<string>();
  for (const c of Array.isArray(bed.cells) ? bed.cells : []) ids.add(c.plantId);
  for (const e of layeredPlantings(bed)) if (e.layer === "intercrop" && e.planting.status === "growing") ids.add(e.planting.plantId);
  return [...ids];
}

/** The plantings of one layer of the bed. */
export function layerOf(bed: Bed, layer: Layer): Planting[] {
  return layer === "main" ? bed.plantings : bedIntercrops(bed);
}

/**
 * The bed with one layer replaced: the main layer through withPlantings (the
 * caller resolves claims where its action needs it, as today), the intercrop
 * layer through withIntercrops.
 */
export function withLayer(bed: Bed, layer: Layer, list: Planting[], stamp?: string): Bed {
  return layer === "main" ? withPlantings(bed, list) : withIntercrops(bed, list, stamp);
}

/**
 * The bed with both layers: withPlantings for the main layer (unchanged rules),
 * withIntercrops for the other. `intercrops` undefined leaves the intercrop
 * layer as it is.
 */
export function withLayers(bed: Bed, plantings: Planting[], intercrops?: Planting[]): Bed {
  const main = withPlantings(bed, plantings);
  return intercrops === undefined ? main : withIntercrops(main, intercrops);
}

/** The bed with its intercrops re-fitted to its size and paths (after a resize or a new path). */
export function refitIntercrops(bed: Bed, stamp?: string): Bed {
  return "intercrops" in bed ? withIntercrops(bed, bedIntercrops(bed), stamp) : bed;
}
