import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, renderHook } from "@testing-library/react";
import type { Planting } from "@/types/garden";
import { useStore } from "@/store";
import { withPlantings } from "@/lib/plantings";
import { withIntercrops } from "@/lib/layers";

/**
 * The lifecycle hook on an intercrop (docs/design/intercropping.md §4, §13
 * "Lifecycle"): promoting it never asks to clear the crops below, and the undo
 * puts back the intercrop layer, leaving the main layer as it is.
 */

const confirm = vi.fn(() => Promise.resolve(true));
const toasts: Array<{ undo?: () => void }> = [];
vi.mock("@/components/ui/Toast", () => ({
  useToast: () => ({
    toast: (_m: string, _t: string, opts?: { action?: { onClick: () => void } }) => toasts.push({ undo: opts?.action?.onClick }),
    confirm,
  }),
}));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (k: string) => k, i18n: { language: "en" } }) }));

const { usePlantingLifecycle } = await import("@/hooks/usePlantingLifecycle");

const T = "2026-05-01T10:00:00.000Z";
const all9 = ["0-0", "1-0", "2-0", "0-1", "1-1", "2-1", "0-2", "1-2", "2-2"];
const corn: Planting = { id: "corn", plantId: "corn", cells: all9, status: "growing", plantedDate: "2026-05-01", plannedDate: "2026-05-01", updatedAt: T };
const bean: Planting = { id: "bean", plantId: "bean", cells: all9, status: "planned", plannedDate: "2026-05-20", updatedAt: T };
const stored = () => useStore.getState().gardens[0].beds[0];

beforeEach(() => {
  confirm.mockClear();
  toasts.length = 0;
  const bed = withIntercrops(withPlantings({ id: "b1", name: "B", x: 0, y: 0, width: 3, height: 3, environmentType: "outdoor_bed", cells: [], plantings: [] }, [corn]), [bean]);
  useStore.setState({ gardens: [{ id: "g1", name: "G", season: "2026", beds: [bed], createdAt: T, updatedAt: T }], syncEpoch: 0 });
});

describe("usePlantingLifecycle on an intercrop", () => {
  it("promote asks nothing, clears nothing, and its undo restores the intercrop layer only", async () => {
    const { result } = renderHook(() => usePlantingLifecycle());
    const main = stored().plantings;
    await act(async () => { expect(await result.current.promote("g1", "b1", bean, { date: "2026-05-20" })).toBe(true); });
    expect(confirm).not.toHaveBeenCalled();
    expect(stored().plantings).toBe(main);
    expect(stored().intercrops![0].status).toBe("growing");
    act(() => toasts.at(-1)!.undo!());
    expect(stored().intercrops![0]).toEqual(bean);
    expect(stored().plantings).toEqual(main);
  });

  it("a main plan on the same keys still asks about the growing main crop", async () => {
    const plan: Planting = { id: "kale", plantId: "kale", cells: ["0-0"], status: "planned", plannedDate: "2026-05-20", updatedAt: T };
    useStore.getState().setBedPlantings("g1", "b1", [corn, plan]);
    const { result } = renderHook(() => usePlantingLifecycle());
    await act(async () => { await result.current.promote("g1", "b1", plan, { date: "2026-05-20" }); });
    expect(confirm).toHaveBeenCalledOnce();
  });
});
