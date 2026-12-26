import { useState } from "react";
import type { Plant } from "@/types/plant";

/** A planting on the key it was chosen on. */
export interface KeyedPlanting {
  id: string;
  key: string;
}

/**
 * The planner's intercrop state (design intercropping §8.1), each part tied to
 * the inspected key: the selected intercrop, the main planting whose "Add
 * intercrop" put the palette in intercrop mode, the crop picked there (its date
 * dialog), and the row to focus when the "Intercrops here" list comes back.
 * Inspecting another key drops what belonged to the old one.
 */
export function useIntercropSelection(inspectKey: string | null) {
  const [intercropSel, setIntercropSel] = useState<KeyedPlanting | null>(null);
  const [intercropHost, setIntercropHost] = useState<KeyedPlanting | null>(null);
  const [intercropPick, setIntercropPick] = useState<Plant | null>(null);
  const [intercropFocus, setIntercropFocus] = useState<string | null>(null);
  const [prevInspectKey, setPrevInspectKey] = useState(inspectKey);
  if (prevInspectKey !== inspectKey) {
    setPrevInspectKey(inspectKey);
    if (intercropSel && intercropSel.key !== inspectKey) setIntercropSel(null);
    if (intercropHost && intercropHost.key !== inspectKey) {
      setIntercropHost(null);
      setIntercropPick(null);
    }
    setIntercropFocus(null);
  }
  return {
    intercropSel, setIntercropSel,
    intercropHost, setIntercropHost,
    intercropPick, setIntercropPick,
    intercropFocus, setIntercropFocus,
  };
}
