import type { FreeBedRefusal } from "@/lib/plantCounts";

/**
 * What the free-bed checks in the garden actions did (design plant-counts
 * §4.2): a growing write refused ("tooLarge", "budget"), or a state change
 * (promote, clear, skip, undo) written although the bed is now over its byte
 * budget ("over"). The actions keep their return values; the app shows one
 * toast per notice (hooks/useFreeBedNotices.ts), so every page — planner,
 * Heute, the map — says the same without each caller checking.
 */
export type FreeBedNotice = FreeBedRefusal | "over";

type Listener = (notice: FreeBedNotice) => void;
const listeners = new Set<Listener>();

/** Subscribes to notices; returns the unsubscribe function. */
export function onFreeBedNotice(listener: Listener): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function emitFreeBedNotice(notice: FreeBedNotice): void {
  for (const l of listeners) l(notice);
}
