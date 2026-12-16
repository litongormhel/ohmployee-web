import type { VacancyListItem } from "@/lib/queries/vacancy";

export interface ConsolidatedStoreBadge {
  anchorName: string;
  extraStoresCount: number;
  allStoresTooltip: string;
  memberStoreNames: string[];
}

function cleanStoreLabel(raw: string | null | undefined): string {
  if (!raw) return "";
  return raw.replace(/\s*\([^)]*\)/g, "").trim();
}

/**
 * Consolidates open Roving Coverage Group member-store vacancy rows that share the same
 * CGCode (e.g., CG-IG4-0001 across 3 member stores) into 1 canonical row per roving headcount (1 HC).
 *
 * - Stationary vacancies and rows without a CGCode pass through untouched.
 * - Preserves the Anchor store row as the canonical primary row (matching assignedStoreDetails[0]
 *   or lowest VCode fallback) so Add Applicant / Detail Drawer / Closure actions bind cleanly.
 * - Populates assignedStoreDetails & assignedStores with all unique member stores (anchor first)
 *   and sets headcount / hcTotal / slotShare = 1, hcFilled = 0, hcDisplay = "0/1".
 */
export function consolidateRovingCoverageGroupVacancies(
  rows: VacancyListItem[]
): VacancyListItem[] {
  if (!rows || rows.length === 0) return [];

  const cgGroups = new Map<string, VacancyListItem[]>();
  const outputOrder: Array<{ kind: "single"; row: VacancyListItem } | { kind: "group"; key: string }> = [];

  for (const row of rows) {
    const cgCode = (row.cgCode || (row.vcode?.startsWith("CG-") ? row.vcode : "") || "")
      .trim()
      .toUpperCase();
    const isRoving = Boolean(
      row.employmentType?.toLowerCase() === "roving" ||
        cgCode.length > 0
    );

    if (!isRoving || !cgCode) {
      outputOrder.push({ kind: "single", row });
      continue;
    }

    const statusKey = (row.derivedStatus || row.vacancyStatus || "Open").trim().toLowerCase();
    const groupKey = `${cgCode}::${statusKey}`;

    if (!cgGroups.has(groupKey)) {
      cgGroups.set(groupKey, []);
      outputOrder.push({ kind: "group", key: groupKey });
    }
    cgGroups.get(groupKey)!.push(row);
  }

  const result: VacancyListItem[] = [];

  for (const entry of outputOrder) {
    if (entry.kind === "single") {
      result.push(entry.row);
      continue;
    }

    const members = cgGroups.get(entry.key) ?? [];
    if (members.length === 0) continue;

    // Collect all unique member store details across the group, preferring existing assignedStoreDetails order (anchor first)
    const detailMap = new Map<string, { storeName: string; vcode: string | null }>();

    const registerDetail = (storeName: string | null | undefined, vcode: string | null | undefined) => {
      const cleanedName = cleanStoreLabel(storeName);
      if (!cleanedName) return;
      const key = (vcode?.trim().toUpperCase()) || cleanedName.toLowerCase();
      if (!detailMap.has(key)) {
        detailMap.set(key, {
          storeName: cleanedName,
          vcode: vcode?.trim() || null,
        });
      }
    };

    // First register any pre-populated assignedStoreDetails (which DB orders anchor-first)
    for (const m of members) {
      if (Array.isArray(m.assignedStoreDetails)) {
        for (const d of m.assignedStoreDetails) {
          registerDetail(d.storeName, d.vcode);
        }
      }
    }
    // Then register each member row itself (ensuring all member rows are captured)
    for (const m of members) {
      registerDetail(m.storeName, m.vcode);
      if (Array.isArray(m.assignedStores)) {
        for (const s of m.assignedStores) {
          registerDetail(s, null);
        }
      }
    }

    const allDetails = Array.from(detailMap.values());
    const anchorDetail = allDetails[0];

    // Pick canonical Anchor row: match anchorDetail by vcode or storeName, else lowest vcode
    let anchorRow = members[0];
    if (anchorDetail) {
      const matched = members.find(
        (m) =>
          (anchorDetail.vcode &&
            m.vcode &&
            m.vcode.trim().toUpperCase() === anchorDetail.vcode.toUpperCase()) ||
          cleanStoreLabel(m.storeName).toLowerCase() === anchorDetail.storeName.toLowerCase()
      );
      if (matched) {
        anchorRow = matched;
      }
    } else {
      anchorRow = [...members].sort((a, b) =>
        (a.vcode || "").localeCompare(b.vcode || "")
      )[0];
    }

    // Reorder allDetails so anchorRow is strictly index 0
    const anchorVcodeUpper = (anchorRow.vcode || "").trim().toUpperCase();
    const anchorNameLower = cleanStoreLabel(anchorRow.storeName).toLowerCase();
    const orderedDetails = [...allDetails].sort((a, b) => {
      const aIsAnchor =
        (anchorVcodeUpper && a.vcode?.toUpperCase() === anchorVcodeUpper) ||
        a.storeName.toLowerCase() === anchorNameLower;
      const bIsAnchor =
        (anchorVcodeUpper && b.vcode?.toUpperCase() === anchorVcodeUpper) ||
        b.storeName.toLowerCase() === anchorNameLower;
      if (aIsAnchor && !bIsAnchor) return -1;
      if (!aIsAnchor && bIsAnchor) return 1;
      return 0;
    });

    const maxAging = members.reduce<number | null>((acc, m) => {
      if (m.agingDays == null) return acc;
      return acc == null ? m.agingDays : Math.max(acc, m.agingDays);
    }, anchorRow.agingDays ?? null);

    const firstRemark =
      members.find((m) => m.remarks && m.remarks.trim() && m.remarks.trim() !== "—")?.remarks ??
      anchorRow.remarks;

    result.push({
      ...anchorRow,
      employmentType: "Roving",
      agingDays: maxAging,
      remarks: firstRemark,
      assignedStoreDetails: orderedDetails,
      assignedStores: orderedDetails.map((d) => d.storeName),
      headcount: 1,
      hcTotal: 1,
      hcFilled: 0,
      hcDisplay: "0/1",
      slotShare: 1,
    });
  }

  return result;
}

/**
 * Extracts Anchor Store display name, "+N stores" extra count, and full member store tooltip
 * for a roving Coverage Group vacancy row.
 */
export function getConsolidatedStoreBadge(row: VacancyListItem): ConsolidatedStoreBadge {
  const anchorFallback = cleanStoreLabel(row.storeName) || "Unnamed Store";
  const seen = new Set<string>();
  const names: string[] = [];

  const pushUnique = (raw: string | null | undefined) => {
    const cleaned = cleanStoreLabel(raw);
    if (!cleaned) return;
    const key = cleaned.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      names.push(cleaned);
    }
  };

  pushUnique(anchorFallback);
  if (Array.isArray(row.assignedStoreDetails)) {
    for (const d of row.assignedStoreDetails) {
      pushUnique(d.storeName);
    }
  }
  if (Array.isArray(row.assignedStores)) {
    for (const s of row.assignedStores) {
      pushUnique(s);
    }
  }

  const anchorName = names[0] || anchorFallback;
  const extraStoresCount = Math.max(0, names.length - 1);
  return {
    anchorName,
    extraStoresCount,
    allStoresTooltip: names.join(" • "),
    memberStoreNames: names,
  };
}
