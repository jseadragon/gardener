import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { useStore } from "@/store";
import { useToast } from "@/components/ui/Toast";
import type { Bed, SiteBedObject } from "@/types/garden";
import { bedCellCm, bedLayout } from "@/lib/plantCounts";
import { bedObjectId } from "@/lib/site";
import { draftCellCm, draftToBed, type BedDraft, type BedReplacement } from "./bedDraft";

/** What saving the bed dialog did; the page adds its own follow-up (open the bed, place it on the map). */
export type BedSaveResult =
  | { kind: "created"; bedId: string }
  | { kind: "saved" }
  /** "Create a new bed with this grid": the new bed's id and what happened to the map place. */
  | { kind: "replaced"; bedId: string; placement: "swapped" | "unplaced" | "refused" }
  | { kind: "failed" };

interface Options {
  pushUndo: (action: { label: string; undo: () => void }) => void;
  guardUndo: (fn: () => void) => () => void;
}

/**
 * Saves the bed dialog (planner and map share it, design plant-counts §3.6, §7.1):
 *  - create: addBed with the layout and, for square beds, their own cell size;
 *  - edit: setBedGrid when the layout or the effective cell size changes, then
 *    updateBed with name, type and size (paths read back after setBedGrid,
 *    which may have converted them);
 *  - replace: a new empty bed with the chosen grid (name + suffix), the old bed
 *    optionally renamed, the map place optionally swapped, and one undo that
 *    removes the new bed and puts the old place and name back while the new bed
 *    is still empty.
 * Toasts are shown here, so both pages say the same.
 */
export function useBedSave(gardenId: string | null, { pushUndo, guardUndo }: Options) {
  const { t } = useTranslation();
  const { toast } = useToast();

  // "Create a new bed with this grid" (§3.6).
  const replaceBed = useCallback((d: BedDraft, old: Bed, r: BedReplacement, cellSizeCm: number): BedSaveResult => {
    const s = useStore.getState();
    const gid = gardenId;
    const garden = s.gardens.find((g) => g.id === gid);
    if (!gid || !garden) return { kind: "failed" };
    const grid = d.layout === "grid" ? {} : { layout: d.layout };
    const name = t("planner.layout.newBedName", { name: d.name.trim() || old.name });
    // The new bed starts empty: nothing is copied, so nothing is converted (§3.6).
    const bedId = s.addBed(gid, { ...draftToBed({ ...d, name }, cellSizeCm), ...grid, cellSizeCm, x: 0, y: garden.beds.length });
    if (!bedId) return { kind: "failed" };
    const renamed = r.oldName !== old.name;
    if (renamed) s.updateBed(gid, old.id, { name: r.oldName });
    const oldPlace = garden.site?.version === 1
      ? garden.site.objects.find((o): o is SiteBedObject => o.id === bedObjectId(old.id) && o.kind === "bed")
      : undefined;
    const placement = r.usePlace && oldPlace ? s.swapBedPlacement(gid, old.id, bedId) : "unplaced";
    const undo = () => {
      const now = useStore.getState();
      const created = now.gardens.find((g) => g.id === gid)?.beds.find((b) => b.id === bedId);
      // Only while the new bed is untouched: crops placed in it since are never deleted by an undo.
      if (created && created.plantings.length > 0) {
        toast(t("planner.layout.undoUsed"), "warning");
        return;
      }
      now.deleteBed(gid, bedId);
      if (placement === "swapped" && oldPlace) now.restoreSiteObjects(gid, [oldPlace]);
      if (renamed) now.updateBed(gid, old.id, { name: old.name });
    };
    pushUndo({ label: "newBed", undo });
    toast(t("planner.layout.newBedCreated", { name }), "success", { action: { label: t("common.undo"), onClick: guardUndo(undo) } });
    if (placement === "refused") toast(t("planner.layout.newBedNotOnMap"), "warning");
    return { kind: "replaced", bedId, placement };
  }, [gardenId, pushUndo, guardUndo, t, toast]);

  return useCallback((draft: BedDraft, editing: Bed | undefined, replace?: BedReplacement): BedSaveResult => {
    const store = useStore.getState();
    const garden = store.gardens.find((g) => g.id === gardenId);
    if (!gardenId || !garden) return { kind: "failed" };
    const global = store.gridCellSizeCm;
    const size = draftCellCm(draft, editing, global);
    if (size === undefined) return { kind: "failed" };
    // Square (and free) beds keep their own size; a classic bed only when it already had one.
    const grid = draft.layout === "grid" ? {} : { layout: draft.layout };
    const ownSize = draft.layout !== "grid" || editing?.cellSizeCm !== undefined ? { cellSizeCm: size } : {};

    if (!editing) {
      const fields = draftToBed(draft, size);
      const bedId = store.addBed(gardenId, { ...fields, ...grid, ...ownSize, x: 0, y: garden.beds.length });
      if (!bedId) return { kind: "failed" };
      toast(t("planner.bedCreated", { name: fields.name }), "success");
      return { kind: "created", bedId };
    }

    if (replace) return replaceBed(draft, editing, replace, size);

    const layoutChanges = draft.layout !== bedLayout(editing);
    if (layoutChanges || size !== bedCellCm(editing, global)) {
      const result = store.setBedGrid(gardenId, editing.id, { layout: draft.layout, cellSizeCm: size, widthM: draft.widthM, heightM: draft.heightM });
      if (result !== "ok" && result !== "unchanged") {
        toast(t("planner.layout.failed"), "error");
        return { kind: "failed" };
      }
    }
    // setBedGrid may have converted width, height and paths (an empty bed at a new size): read them back.
    const current = useStore.getState().gardens.find((g) => g.id === gardenId)?.beds.find((b) => b.id === editing.id) ?? editing;
    const fields = draftToBed(draft, size);
    const inside = (k: string) => { const [x, y] = k.split("-").map(Number); return x < fields.width && y < fields.height; };
    // Crops and plans outside the new size are dropped by updateBed (fitToBed); history keeps them.
    store.updateBed(gardenId, editing.id, { ...fields, paths: (current.paths ?? []).filter(inside) });
    toast(t("planner.bedSaved"), "success");
    return { kind: "saved" };

  }, [gardenId, replaceBed, t, toast]);
}
