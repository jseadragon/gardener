import { bedLayout } from "@/lib/plantCounts";
import { bedObjectId } from "@/lib/site";
import type { Garden } from "@/types/garden";
import { useStore } from "@/store";
import { draftToBed, type BedDraft, type BedSaveOptions } from "./PlannerDialogs";

type SavedBed = { id: string; name: string } & (
  | { kind: "edited" | "created" }
  | { kind: "replacement"; moveFailed: boolean; moved: boolean; undo: () => boolean }
);

function findPlacement(garden: Garden | undefined, bedId: string) {
  const site = garden?.site;
  return site?.version === 1 ? site.objects.find((o) => o.id === bedObjectId(bedId)) : undefined;
}

/** Use the same grid checks in the planner and on the property map. */
export function saveBedDraft(
  gardenId: string, bedId: string | undefined, draft: BedDraft, options: BedSaveOptions,
): SavedBed | undefined {
  const store = useStore.getState();
  const garden = store.gardens.find((g) => g.id === gardenId);
  const bed = garden?.beds.find((b) => b.id === bedId);
  if (!garden || (bedId && !bed)) return;
  const fields = draftToBed(draft, store.gridCellSizeCm);
  const { name } = fields;

  if (bed && !options.replace) {
    if (draft.cellSizeCm !== undefined &&
      (draft.cellSizeCm !== bed.cellSizeCm || draft.layout !== bedLayout(bed))) {
      const result = store.setBedGrid(gardenId, bed.id, {
        layout: draft.layout, cellSizeCm: draft.cellSizeCm, widthM: draft.widthM, heightM: draft.heightM,
      });
      if (result !== "ok" && result !== "unchanged") return;
    }
    const current = useStore.getState().gardens.find((g) => g.id === gardenId)?.beds.find((b) => b.id === bed.id);
    const paths = (current?.paths ?? []).filter((k) => {
      const [x, y] = k.split("-").map(Number);
      return x < fields.width && y < fields.height;
    });
    store.updateBed(gardenId, bed.id, { ...fields, paths });
    return { kind: "edited", id: bed.id, name };
  }

  const id = store.addBed(gardenId, {
    ...fields,
    x: 0,
    y: garden.beds.length,
    ...(draft.cellSizeCm === undefined ? {} : {
      layout: draft.layout === "grid" ? undefined : draft.layout,
      cellSizeCm: draft.cellSizeCm,
      gridUpdatedAt: new Date().toISOString(),
    }),
  });
  if (!id) return;
  if (!bed) return { kind: "created", id, name };

  const old = findPlacement(garden, bed.id);
  const moved = !!old && options.movePlacement && store.swapBedPlacement(gardenId, bed.id, id);
  const after = useStore.getState().gardens.find((g) => g.id === gardenId);
  const created = after?.beds.find((b) => b.id === id);
  const placed = findPlacement(after, id);
  const undo = () => {
    const live = useStore.getState().gardens.find((g) => g.id === gardenId);
    if (live?.beds.find((b) => b.id === id) !== created ||
      findPlacement(live, id) !== placed ||
      (moved && (!live?.beds.some((b) => b.id === bed.id) || findPlacement(live, bed.id)))) return false;
    store.deleteBed(gardenId, id);
    if (moved && old) store.restoreSiteObjects(gardenId, [old]);
    return true;
  };
  return { kind: "replacement", id, name, moved, moveFailed: options.movePlacement && !moved, undo };
}
