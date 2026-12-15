import { listWebPlantillaEmployees, type PlantillaEmployeeListItem } from "@/lib/queries/plantilla";

export interface PlantillaExportFilters {
  search?: string;
  accountId?: string;
  groupId?: string;
}

export interface PlantillaExportResult {
  csv: string;
  rowCount: number;
  filename: string;
  scopeTitle: string;
}

const EMPLOYEE_STATUS_TABS = [
  "Active",
  "On-Leave",
  "Floating",
  "Deactivation",
  "Inactive",
] as const;

function escapeCsvValue(val: unknown): string {
  if (val === null || val === undefined) return "";
  const raw = String(val).trim();
  const str = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function getExportTimestamp(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}_${pad(date.getHours())}${pad(date.getMinutes())}`;
}

function mapTabToRpcStatus(tab: string): string {
  const norm = tab.toLowerCase().trim();
  if (norm === "active") return "Active";
  if (norm === "on-leave" || norm === "on_leave") return "On-Leave";
  if (norm === "floating") return "Floating";
  if (norm === "deactivation") return "Deactivation";
  if (norm === "inactive") return "Inactive";
  return "Active";
}

async function fetchAllByStatus(
  status: string,
  filters: PlantillaExportFilters,
): Promise<PlantillaEmployeeListItem[]> {
  const PAGE_BATCH = 200;
  let page = 1;
  const rows: PlantillaEmployeeListItem[] = [];

  while (true) {
    const res = await listWebPlantillaEmployees({
      status,
      accountId: filters.accountId || undefined,
      groupId: filters.groupId || undefined,
      search: filters.search?.trim() || undefined,
      page,
      pageSize: PAGE_BATCH,
    });

    const batch = res.data ?? [];
    rows.push(...batch);

    if (batch.length < PAGE_BATCH) {
      break;
    }
    page += 1;
  }

  return rows;
}

export async function fetchPlantillaForExport(
  scope: "current_tab" | "all_statuses",
  currentTab: string,
  filters: PlantillaExportFilters = {},
  includeSensitive = false,
): Promise<PlantillaExportResult> {
  const targetStatuses =
    scope === "all_statuses"
      ? [...EMPLOYEE_STATUS_TABS]
      : [mapTabToRpcStatus(currentTab)];

  const results = await Promise.all(
    targetStatuses.map((st) => fetchAllByStatus(st, filters)),
  );
  const allRows = results.flat();

  const includeFloatingCols =
    scope === "all_statuses" || targetStatuses[0] === "Floating";
  const includeSeparationCols =
    scope === "all_statuses" ||
    targetStatuses[0] === "Deactivation" ||
    targetStatuses[0] === "Inactive";

  const headers: string[] = [
    "Emploc #",
    "Employee Name",
    "Status",
    "Position",
    "Account",
    "Operational Group",
    "Store",
    "VCode",
    "Assignment Type",
    "Assigned HRCO",
    "Hire Date",
  ];

  if (includeFloatingCols) {
    headers.push("Floating Since", "Floating Days Elapsed");
  }
  if (includeSeparationCols) {
    headers.push("Separation Status", "Separation Date", "Remarks");
  }
  if (includeSensitive) {
    headers.push(
      "Daily Rate",
      "SSS No.",
      "Pag-IBIG No.",
      "PhilHealth No.",
      "TIN No.",
      "Contact Number",
      "Email",
      "Address",
      "Birthdate",
    );
  }

  const headerLine = headers.map(escapeCsvValue).join(",");
  const dataLines = allRows.map((r) => {
    const rowRecord = r as unknown as Record<string, unknown>;
    const cols: unknown[] = [
      r.employeeNo ?? "",
      r.fullName ?? "",
      rowRecord.status ?? "",
      rowRecord.position ?? "",
      r.accountName ?? "",
      rowRecord.groupName ?? "",
      rowRecord.storeName ?? "",
      r.vcode ?? "",
      rowRecord.deploymentType ?? "",
      rowRecord.coordinator ?? "",
      rowRecord.hireDate ? String(rowRecord.hireDate).slice(0, 10) : "",
    ];

    if (includeFloatingCols) {
      const floatingSince = rowRecord.floatingSince
        ? String(rowRecord.floatingSince).slice(0, 10)
        : "";
      let daysElapsed = "";
      if (floatingSince) {
        const d = new Date(floatingSince);
        if (!Number.isNaN(d.getTime())) {
          daysElapsed = String(Math.max(0, Math.floor((Date.now() - d.getTime()) / 86400000)));
        }
      }
      cols.push(floatingSince, daysElapsed);
    }

    if (includeSeparationCols) {
      cols.push(
        rowRecord.separationStatus ?? "",
        rowRecord.dateOfSeparation ? String(rowRecord.dateOfSeparation).slice(0, 10) : "",
        rowRecord.remarks ?? "",
      );
    }

    if (includeSensitive) {
      cols.push(
        rowRecord.dailyRate ?? "",
        rowRecord.sssNo ?? "",
        rowRecord.pagibigNo ?? "",
        rowRecord.philhealthNo ?? "",
        rowRecord.tinNo ?? "",
        rowRecord.contactNumber ?? "",
        rowRecord.email ?? "",
        rowRecord.address ?? "",
        rowRecord.birthdate ? String(rowRecord.birthdate).slice(0, 10) : "",
      );
    }

    return cols.map(escapeCsvValue).join(",");
  });

  const scopeTitle =
    scope === "all_statuses" ? "All_Employees" : mapTabToRpcStatus(currentTab);
  const filename = `OHMployee_Plantilla_${scopeTitle}_${getExportTimestamp()}.csv`;

  return {
    csv: "\uFEFF" + [headerLine, ...dataLines].join("\r\n"),
    rowCount: allRows.length,
    filename,
    scopeTitle,
  };
}
