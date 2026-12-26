import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { useToast } from "@/components/ui/Toast";
import { onFreeBedNotice } from "@/store/freeBedNotices";

/**
 * One toast per free-bed notice of the garden actions (design plant-counts
 * §4.2): a refused growing write ("planner.free.budget", or the cell cap), or
 * a state change saved over the byte budget ("planner.free.budgetOver").
 * Mounted once in App, so the planner, Heute and the map all say the same.
 */
export function useFreeBedNotices() {
  const { t } = useTranslation();
  const { toast } = useToast();
  useEffect(() => onFreeBedNotice((notice) => {
    if (notice === "over") toast(t("planner.free.budgetOver"), "warning", { duration: 6000 });
    else toast(t(notice === "budget" ? "planner.free.budget" : "planner.free.tooLargeAction"), "error");
  }), [t, toast]);
}
