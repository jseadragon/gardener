import { useMemo, useState } from "react";
import { useStore } from "@/store";
import { useShallow } from "zustand/react/shallow";
import { usePlants } from "@/hooks/usePlants";
import { getGardenSowingAgenda, type AgendaBedContext } from "@/lib/advisor";
import { getFrostProtectionWeeks } from "@/types/garden";
import { bedFreeRoom } from "@/lib/freeBeds";

/**
 * "Jetzt säen & pflanzen" for the whole garden: the union of every bed's
 * palette (`getPlantableNow` with the bed's type and frost protection), each
 * row naming its beds, plus sowing indoors. The one agenda the dashboard and
 * the calendar show — a crop appears here exactly when a bed's palette offers it.
 */
export function useSowingAgenda() {
  const { lastFrostDate, gardens, gridCellSizeCm } = useStore(useShallow((s) => ({ lastFrostDate: s.lastFrostDate, gardens: s.gardens, gridCellSizeCm: s.gridCellSizeCm })));
  const plants = usePlants();
  const [now] = useState(() => new Date());
  const beds = useMemo<AgendaBedContext[]>(
    () => gardens.flatMap((g) => g.beds.map((b) => ({
      id: b.id,
      name: gardens.length > 1 ? `${g.name} · ${b.name}` : b.name,
      environmentType: b.environmentType ?? "outdoor_bed",
      frostProtectionWeeks: getFrostProtectionWeeks(b),
      // Free cells; free beds also their free area (a crop needs one default footprint, design plant-counts §5).
      ...bedFreeRoom(b, gridCellSizeCm),
      plantIds: [...new Set(b.cells.map((c) => c.plantId))],
    }))),
    [gardens, gridCellSizeCm],
  );
  return useMemo(() => getGardenSowingAgenda(plants, lastFrostDate, beds, { now }), [plants, lastFrostDate, beds, now]);
}
