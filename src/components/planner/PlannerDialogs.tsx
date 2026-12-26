import { useState } from "react";
import { ChoiceTiles } from "@/components/ui/ChoiceTiles";
import { useTranslation } from "react-i18next";
import {
  ArrowLeftRight, ArrowUpDown, ChartColumn, Flame, Grid2x2, Grid3x3, LayoutGrid, Network, Scale, Sprout, SquareDashed, Trash2, Wheat, Zap, type LucideIcon,
} from "lucide-react";
import type { Bed, EnvironmentType, GrownAs } from "@/types/garden";
import { STRATEGY_DETAILS, DIRECTION_DETAILS, type PlantingDirection, type PlantingStrategy } from "@/lib/bedRecommendation";
import { useFormat } from "@/hooks/useFormat";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { UnitInput } from "@/components/ui/UnitInput";
import { bedCellCm, defaultSquareCm, GRID_LIMITS, isCellSize, SQUARE_FOOT_CM } from "@/lib/plantCounts";
import { squarePresetLabel } from "@/lib/format";
import { bedToDraft, draftCellCm, draftToBed, usableMetres, type BedDraft, type BedReplacement } from "./bedDraft";
import { Checkbox } from "@/components/ui/Checkbox";
import { LABEL_CLASS } from "@/components/ui/Field";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { cn } from "@/lib/cn";
import { ENVIRONMENT_LUCIDE } from "./environment";
import { ColdFrameConfigPanel, ContainerConfigPanel, GreenhouseConfigPanel, RaisedBedConfigPanel } from "./EnvironmentConfigPanels";

const ALL_ENVIRONMENTS: EnvironmentType[] = [
  "outdoor_bed", "raised_bed", "greenhouse", "cold_frame",
  "polytunnel", "container", "windowsill", "vertical",
];

const LAYOUT_ICONS: Record<GrownAs, LucideIcon> = { grid: Grid3x3, squares: LayoutGrid, free: SquareDashed };

/** Square-size presets: 30 cm and 1 ft (the Settings pattern). */
const SQUARE_PRESETS_CM = [30, SQUARE_FOOT_CM] as const;

interface BedDialogProps {
  open: boolean;
  /** The bed being edited; undefined = create. */
  bed?: Bed;
  /** The global cell size (Settings); the dialog works out the bed's own. */
  gridCellSizeCm: number;
  /** The edited bed has a place on the map ("Use the old bed's place on the map"). */
  placedOnMap?: boolean;
  onClose: () => void;
  /** `replace`: the effective cell size changed on a bed with plantings, so a new bed is created instead. */
  onSave: (draft: BedDraft, replace?: BedReplacement) => void;
  onDelete?: (bed: Bed) => void;
}

/**
 * One dialog to create and to edit a bed (name, type, layout, size, type settings).
 * The parent remounts it per bed via `key`, so the draft starts fresh.
 *
 * A bed with plantings keeps its cell size (design plant-counts §3.6): a size
 * that changes the effective cell size turns Save into "Create a new bed with
 * this grid", which first asks in a second step (rename the old bed, which
 * keeps its history).
 */
export function BedDialog({ open, bed, gridCellSizeCm, placedOnMap = false, onClose, onSave, onDelete }: BedDialogProps) {
  const { t } = useTranslation();
  const fmt = useFormat();
  const { formatDimensions, formatShown, formatLength, toDisplay, unitSystem } = fmt;
  const ownCm = bedCellCm(bed, gridCellSizeCm);
  const [draft, setDraft] = useState<BedDraft>(() => bedToDraft(bed, ownCm, unitSystem));
  const [step, setStep] = useState<"edit" | "replace">("edit");
  const [usePlace, setUsePlace] = useState(placedOnMap);
  const [oldName, setOldName] = useState("");
  const patch = (p: Partial<BedDraft>) => setDraft((d) => ({ ...d, ...p }));
  // The draft holds what was typed, in metres (NaN while unreadable); only usable sizes count.
  const widthM = usableMetres(draft.widthM);
  const heightM = usableMetres(draft.heightM);
  const hasPlantings = (bed?.plantings.length ?? 0) > 0;
  const keepsOwnSize = isCellSize(bed?.cellSizeCm);
  const cellCm = draftCellCm(draft, bed, gridCellSizeCm);
  const cm = cellCm ?? ownCm;
  // A new effective size on a bed with crops or history: a new bed instead (the old one keeps its keys).
  const replaces = !!bed && hasPlantings && cellCm !== undefined && cellCm !== ownCm;
  const squares = draft.layout === "squares";
  const showSize = draft.layout !== "grid" || keepsOwnSize;

  const { width: cols, height: rows } = draftToBed(draft, cm);
  // Plans count too: they lose the cells outside the new size (history keeps them).
  const outside = (k: string) => { const [x, y] = k.split("-").map(Number); return x >= cols || y >= rows; };
  const shrinks = bed && !replaces && (cols < bed.width || rows < bed.height)
    && (bed.cells.some((c) => c.cellX >= cols || c.cellY >= rows) || (bed.plantings ?? []).some((p) => p.status === "planned" && p.cells.some(outside)));
  const valid = draft.name.trim().length > 0 && widthM > 0 && heightM > 0 && cellCm !== undefined;

  const changeLayout = (layout: GrownAs) => {
    // Squares start at 1 ft / 30 cm; a bed with crops keeps its size, so a layout switch never forces a new bed.
    const size = layout === "grid" ? (keepsOwnSize ? draft.cellSizeCm : ownCm) : hasPlantings || keepsOwnSize ? draft.cellSizeCm : defaultSquareCm(unitSystem);
    patch({ layout, cellSizeCm: size });
  };
  const save = () => {
    if (!valid) return;
    if (!replaces) { onSave(draft); return; }
    // The old bed's rename suggestion: "Bed 1 (until 2026)".
    setOldName(t("planner.layout.oldBedName", { name: bed.name, year: String(new Date().getFullYear()) }));
    setStep("replace");
  };
  const sizeRange = { min: formatLength(GRID_LIMITS.cellSizeMin), max: formatLength(GRID_LIMITS.cellSizeMax) };
  const layoutOptions: GrownAs[] = draft.layout === "free" || bed?.layout === "free" ? ["grid", "squares", "free"] : ["grid", "squares"];
  const newName = t("planner.layout.newBedName", { name: draft.name.trim() });

  if (step === "replace" && bed) {
    return (
      <Modal
        open={open}
        onClose={onClose}
        title={t("planner.layout.newBedTitle")}
        footer={
          <>
            <Button variant="secondary" className="mr-auto" onClick={() => setStep("edit")}>{t("common.back")}</Button>
            <Button onClick={() => onSave(draft, { oldName: oldName.trim() || bed.name, usePlace: placedOnMap && usePlace })}>{t("planner.layout.newBedConfirm")}</Button>
          </>
        }
      >
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); onSave(draft, { oldName: oldName.trim() || bed.name, usePlace: placedOnMap && usePlace }); }}>
          <p className="text-sm text-gray-700 dark:text-gray-300">{t("planner.layout.newBedText", { name: newName })}</p>
          <Input label={t("planner.layout.oldBedRename")} value={oldName} onChange={(e) => setOldName(e.target.value)} hint={t("planner.layout.oldBedHint")} autoFocus />
          <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
        </form>
      </Modal>
    );
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={bed ? t("planner.editBed") : t("planner.addBed")}
      footer={
        <>
          {bed && onDelete && (
            <Button variant="danger-ghost" className="mr-auto" onClick={() => onDelete(bed)}>
              <Trash2 size={16} aria-hidden="true" />
              {t("common.delete")}
            </Button>
          )}
          <Button variant="secondary" onClick={onClose}>{t("common.cancel")}</Button>
          <Button onClick={save} disabled={!valid}>{replaces ? t("planner.layout.newBed") : t("common.save")}</Button>
        </>
      }
    >
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save(); }}>
        <Input label={t("planner.bedName")} value={draft.name} onChange={(e) => patch({ name: e.target.value })} placeholder={t("planner.bedNamePlaceholder")} autoFocus />
        <ChoiceTiles
          label={t("planner.environment")}
          value={draft.environmentType}
          onChange={(env) => patch({ environmentType: env })}
          options={ALL_ENVIRONMENTS.map((env) => ({ value: env, label: t(`planner.environmentTypes.${env}`), icon: ENVIRONMENT_LUCIDE[env] }))}
        />
        <div>
          <p className={LABEL_CLASS}>{t("planner.layout.label")}</p>
          <SegmentedControl
            fullWidth
            label={t("planner.layout.label")}
            value={draft.layout}
            onChange={changeLayout}
            options={layoutOptions.map((l) => ({ value: l, label: t(`planner.layout.${l}`), icon: LAYOUT_ICONS[l] }))}
          />
          {squares && <p className="mt-1.5 text-xs text-gray-500 dark:text-gray-400">{t("planner.layout.squaresHint")}</p>}
        </div>
        {showSize && (
          <div>
            <UnitInput
              label={squares ? t("planner.squareSize") : t("planner.cellSize")}
              unit="cm"
              decimals={2}
              value={draft.cellSizeCm}
              onValueChange={(v) => patch({ cellSizeCm: v ?? NaN })}
              example={{ metric: 30, imperial: 12 }}
              error={cellCm === undefined ? t("planner.cellSizeRange", sizeRange) : undefined}
              hint={replaces ? t("planner.layout.sizeLocked") : keepsOwnSize ? t("planner.layout.ownSize") : undefined}
            />
            {squares && (
              <SegmentedControl
                size="md"
                className="mt-2"
                label={t("planner.squarePresets")}
                value={String(SQUARE_PRESETS_CM.find((v) => cellCm === v) ?? "")}
                onChange={(v) => patch({ cellSizeCm: Number(v) })}
                options={SQUARE_PRESETS_CM.map((v) => ({ value: String(v), label: squarePresetLabel(fmt, v) }))}
              />
            )}
          </div>
        )}
        {/* Text fields with a decimal keypad: a native number field shows spin arrows and the browser's separator ("1.8"), not the app's ("1,8"). Metres, or feet in imperial. */}
        <div className="grid grid-cols-2 items-end gap-4">
          <UnitInput label={t("planner.width")} unit="m" value={draft.widthM} onValueChange={(v) => patch({ widthM: v ?? NaN })} />
          <UnitInput label={t("planner.length")} unit="m" value={draft.heightM} onValueChange={(v) => patch({ heightM: v ?? NaN })} />
        </div>
        {widthM > 0 && heightM > 0 && cellCm !== undefined && (
          <p className="-mt-2 text-xs text-gray-500 dark:text-gray-400">
            {t(squares ? "planner.squareGridInfo" : "planner.gridInfo", {
              dimensions: formatDimensions(cols * cm, rows * cm),
              cells: `${cols} × ${rows}`,
              size: formatShown("cm", toDisplay("cm", cm), 2),
            })}
          </p>
        )}
        {shrinks && <p className="-mt-2 text-xs font-medium text-warning">{t("planner.shrinkWarning")}</p>}
        {replaces && placedOnMap && (
          <Checkbox label={t("planner.layout.newBedPlace")} checked={usePlace} onChange={(e) => setUsePlace(e.target.checked)} />
        )}
        {draft.environmentType === "greenhouse" && <GreenhouseConfigPanel config={draft.greenhouseConfig} onChange={(c) => patch({ greenhouseConfig: c })} />}
        {draft.environmentType === "cold_frame" && <ColdFrameConfigPanel config={draft.coldFrameConfig} onChange={(c) => patch({ coldFrameConfig: c })} />}
        {draft.environmentType === "raised_bed" && <RaisedBedConfigPanel config={draft.raisedBedConfig} onChange={(c) => patch({ raisedBedConfig: c })} />}
        {draft.environmentType === "container" && <ContainerConfigPanel config={draft.containerConfig} onChange={(c) => patch({ containerConfig: c })} />}
        <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
      </form>
    </Modal>
  );
}

// --- Auto-fill ---------------------------------------------------------------

const STRATEGY_ICONS: Record<PlantingStrategy, LucideIcon> = {
  balanced: Scale,
  calories: Flame,
  selfsufficient: Wheat,
  yield: ChartColumn,
  beginner: Sprout,
  quickharvest: Zap,
};

const DIRECTION_ICONS: Record<PlantingDirection, LucideIcon> = {
  rows_ew: ArrowLeftRight,
  rows_ns: ArrowUpDown,
  blocks: Grid2x2,
  companion_clusters: Network,
};

interface AutoFillProps {
  open: boolean;
  bedName: string;
  hasPlants: boolean;
  onClose: () => void;
  onApply: (strategy: PlantingStrategy, direction: PlantingDirection) => void;
}

/** Choose a strategy and a layout, then fill the bed — undoable via toast. */
export function AutoFillDialog({ open, bedName, hasPlants, onClose, onApply }: AutoFillProps) {
  const { t } = useTranslation();
  const [strategy, setStrategy] = useState<PlantingStrategy>("balanced");
  const [direction, setDirection] = useState<PlantingDirection>("rows_ew");

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t("planner.autoFill")}
      description={t("planner.autoFillDescription", { name: bedName })}
      size="lg"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>{t("common.cancel")}</Button>
          <Button onClick={() => onApply(strategy, direction)}>{t("planner.autoFillApply")}</Button>
        </>
      }
    >
      <div className="space-y-5">
        <div>
          <p className="mb-2 text-sm font-medium text-gray-700 dark:text-gray-300">{t("planner.strategy")}</p>
          <div role="radiogroup" aria-label={t("planner.strategy")} className="grid gap-2 sm:grid-cols-2">
            {(Object.keys(STRATEGY_DETAILS) as PlantingStrategy[]).map((key) => {
              const s = STRATEGY_DETAILS[key];
              const Icon = STRATEGY_ICONS[key];
              const selected = strategy === key;
              return (
                <button
                  key={key}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  onClick={() => setStrategy(key)}
                  className={cn(
                    "flex min-h-14 items-start gap-3 rounded-lg border p-3 text-left transition-colors",
                    selected
                      ? "border-garden-600 bg-garden-50 ring-1 ring-garden-600 dark:border-garden-400 dark:bg-garden-500/15 dark:ring-garden-400"
                      : "border-gray-200 hover:bg-gray-50 dark:border-white/10 dark:hover:bg-white/5",
                  )}
                >
                  <span className={cn("flex size-8 shrink-0 items-center justify-center rounded-lg", selected ? "bg-garden-600 text-white" : "bg-gray-100 text-gray-600 dark:bg-white/10 dark:text-gray-300")}>
                    <Icon size={16} aria-hidden="true" />
                  </span>
                  <span className="min-w-0">
                    <span className="block text-sm font-medium text-gray-900 dark:text-gray-100">{t(s.nameKey)}</span>
                    <span className="mt-0.5 block text-xs text-gray-500 dark:text-gray-400">{t(s.descKey)}</span>
                  </span>
                </button>
              );
            })}
          </div>
        </div>
        <div>
          <p className="mb-2 text-sm font-medium text-gray-700 dark:text-gray-300">{t("planner.direction")}</p>
          <div className="overflow-x-auto">
            <SegmentedControl
              label={t("planner.direction")}
              value={direction}
              onChange={setDirection}
              options={(Object.keys(DIRECTION_DETAILS) as PlantingDirection[]).map((key) => ({
                value: key,
                label: t(DIRECTION_DETAILS[key].nameKey),
                icon: DIRECTION_ICONS[key],
              }))}
            />
          </div>
          <p className="mt-1.5 text-xs text-gray-500 dark:text-gray-400">{t(`planner.directionHint.${direction}`)}</p>
        </div>
        {hasPlants && <p className="rounded-lg bg-info/10 p-3 text-sm text-info dark:bg-info/15">{t("planner.autoFillKeeps")}</p>}
      </div>
    </Modal>
  );
}
