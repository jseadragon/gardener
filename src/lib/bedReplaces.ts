/**
 * `Bed.replaces` (docs/design/plant-counts-and-free-beds.md §3.6, Q9): a bed
 * made with "Create a new bed with this grid" names the bed it replaces, so the
 * crop rotation checks keep reading what grew on that ground. Only rotation
 * reads the link; the season view, analytics and harvests stay per bed.
 */
import type { Bed } from "@/types/garden";

/** Longest id a `replaces` link may hold (planting and bed ids are far shorter). */
export const REPLACES_MAX_LENGTH = 64;
/** How many predecessors the rotation follows: new → old → older … */
export const REPLACES_MAX_DEPTH = 10;

/** A usable `replaces` value: a non-empty string of at most 64 characters that is not the bed's own id; else undefined. */
export function sanitizeReplaces(value: unknown, ownId: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 && value.length <= REPLACES_MAX_LENGTH && value !== ownId ? value : undefined;
}

const NONE: readonly Bed[] = Object.freeze([]);

interface Index {
  byId: Map<string, Bed>;
  chains: Map<Bed, readonly Bed[]>;
}

/** Per bed list (a garden's `beds` array is replaced on every change), so loops over a garden resolve each chain once. */
const indexes = new WeakMap<readonly Bed[], Index>();

/**
 * The beds this bed replaces, nearest first (its `replaces`, that bed's
 * `replaces`, …), looked up in `beds` (the bed's garden). The chain stops at a
 * missing bed (deleted since: not an error), an invalid link, a bed already in
 * the chain (a cycle) or after REPLACES_MAX_DEPTH beds. Memoised per `beds`
 * array; a bed without a link returns one shared empty array.
 */
export function rotationPredecessors(bed: Bed, beds: readonly Bed[]): readonly Bed[] {
  if (sanitizeReplaces(bed.replaces, bed.id) === undefined) return NONE;
  let index = indexes.get(beds);
  if (!index) {
    index = { byId: new Map(beds.map((b) => [b.id, b])), chains: new Map() };
    indexes.set(beds, index);
  }
  const cached = index.chains.get(bed);
  if (cached) return cached;
  const out: Bed[] = [];
  const visited = new Set<string>([bed.id]);
  let cur = bed;
  while (out.length < REPLACES_MAX_DEPTH) {
    const id = sanitizeReplaces(cur.replaces, cur.id);
    if (id === undefined || visited.has(id)) break;
    const next = index.byId.get(id);
    if (!next) break;
    visited.add(id);
    out.push(next);
    cur = next;
  }
  const chain = out.length > 0 ? out : NONE;
  index.chains.set(bed, chain);
  return chain;
}

/** Beds in `beds` that replace `bedId` directly (for the delete confirmation). */
export function replacedBy(bedId: string, beds: readonly Bed[]): Bed[] {
  return beds.filter((b) => b.id !== bedId && b.replaces === bedId);
}
