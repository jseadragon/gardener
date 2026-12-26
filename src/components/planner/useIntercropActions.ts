import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { useStore } from "@/store";
import type { Planting } from "@/types/garden";
import { bedIntercrops } from "@/lib/layers";
import { bedLayout } from "@/lib/plantCounts";
import { usePlantName } from "@/hooks/usePlantName";
import { useToast } from "@/components/ui/Toast";
import { restoreLayer, storedBed } from "@/hooks/usePlantingLifecycle";
import { usePlantingSize } from "./usePlantingSize";

interface Args {
  gardenId: string | null;
  pushUndo: (action: { label: string; undo: () => void }) => void;
  guardUndo: (fn: () => void) => () => void;
}

/**
 * The planner's intercrop actions (design intercropping §8.1; free beds §8.2,
 * where an intercrop goes on the whole main planting): add on a main planting,
 * remove from one cell, delete.
 * Each snapshots the bed's intercrop layer and offers a guarded undo (the
 * planner's stack and the toast; the toast region is polite, so "Bean added as
 * intercrop on 9 cells" is announced, also on phones where the mode bar is
 * hidden while the inspector is open).
 */
export function useIntercropActions({ gardenId, pushUndo, guardUndo }: Args) {
  const { t } = useTranslation();
  const getPlantName = usePlantName();
  const { toast } = useToast();
  const plantingSize = usePlantingSize();

  const offerUndo = useCallback((gid: string, bedId: string, before: Planting[], label: string, message: string) => {
    // Only the intercrop layer goes back: a main-crop edit made since is kept (design intercropping §4).
    const revert = () => restoreLayer(gid, bedId, "intercrop", before);
    pushUndo({ label, undo: revert });
    toast(message, "success", { action: { label: t("common.undo"), onClick: guardUndo(revert) } });
  }, [pushUndo, guardUndo, toast, t]);

  /** A new intercrop on `keys`: growing since `date`, or planned for it. Returns its id, or null when refused. */
  const add = useCallback((bedId: string, plantId: string, keys: string[], date: string, planned: boolean): string | null => {
    if (!gardenId) return null;
    const bed = storedBed(gardenId, bedId);
    if (!bed) return null;
    const before = bedIntercrops(bed);
    const store = useStore.getState();
    const id = planned
      ? store.addIntercrop(gardenId, bedId, { plantId, cells: keys, plannedDate: date })
      : store.addIntercrop(gardenId, bedId, { plantId, cells: keys, plantedDate: date });
    if (!id) return null;
    const added = bedIntercrops(storedBed(gardenId, bedId) ?? bed).find((p) => p.id === id);
    const count = added?.cells.length ?? keys.length;
    const layout = bedLayout(bed);
    // Free beds say the intercrop's size, not hundreds of 10 cm cells (design intercropping §8.2).
    const message = layout === "free" && added
      ? t("planner.intercrop.addedFree", { plant: getPlantName(plantId), size: plantingSize(added, bed) })
      : t(layout === "squares" ? "planner.intercrop.addedSquares" : "planner.intercrop.added", { plant: getPlantName(plantId), count });
    offerUndo(gardenId, bedId, before, "intercrop", message);
    return id;
  }, [gardenId, offerUndo, t, getPlantName, plantingSize]);

  /** "Remove from this cell": the key is split off the intercrop and removed (the intercrop goes when it was its last). */
  const removeFromCell = useCallback((bedId: string, planting: Planting, key: string) => {
    if (!gardenId) return;
    const bed = storedBed(gardenId, bedId);
    if (!bed) return;
    const before = bedIntercrops(bed);
    useStore.getState().removeIntercropKey(gardenId, bedId, planting.id, key);
    const after = storedBed(gardenId, bedId);
    if (!after || bedIntercrops(after) === before) return;
    const squares = bedLayout(bed) === "squares";
    offerUndo(gardenId, bedId, before, "intercrop", t(squares ? "planner.intercrop.removedFromSquare" : "planner.intercrop.removedFromCell", { plant: getPlantName(planting.plantId) }));
  }, [gardenId, offerUndo, t, getPlantName]);

  /** Deletes the intercrop (an undoable single-item removal: no confirmation, an undo toast, DESIGN_SYSTEM rule 7). */
  const remove = useCallback((bedId: string, planting: Planting) => {
    if (!gardenId) return;
    const bed = storedBed(gardenId, bedId);
    if (!bed) return;
    const before = bedIntercrops(bed);
    useStore.getState().deletePlanting(gardenId, bedId, planting.id);
    const after = storedBed(gardenId, bedId);
    if (!after || bedIntercrops(after) === before) return;
    offerUndo(gardenId, bedId, before, "intercrop", t("planner.intercrop.deleted", { plant: getPlantName(planting.plantId) }));
  }, [gardenId, offerUndo, t, getPlantName]);

  return { add, removeFromCell, remove };
}
