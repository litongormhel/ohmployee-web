import assert from "node:assert/strict";
import test from "node:test";
import {
  consolidateRovingCoverageGroupVacancies,
  getConsolidatedStoreBadge,
} from "../vacancyGrouping.ts";

function makeVacancy(overrides = {}) {
  return {
    id: "v-1",
    vcode: "0X00001",
    cgCode: null,
    accountId: "acc-1",
    accountName: "IMPORTED",
    groupId: "g-4",
    groupName: "Group 4",
    storeId: "s-1",
    storeName: "Thriftmart Tanay",
    storeLocation: "Tanay • Rizal",
    position_title: "Merchandiser",
    department: null,
    employmentType: "Stationary",
    vacancyStatus: "Open",
    pipelineStatus: "Vacancy - Open",
    derivedStatus: "Open",
    activeApplicantCount: 0,
    confirmedOnboardCount: 0,
    hasRecentHire: false,
    hasPendingClosure: false,
    closureRequestStatus: null,
    vacantDate: "2026-12-02",
    agingDays: 14,
    agingBucket: null,
    targetFillDate: null,
    urgencyLevel: "Standard",
    hrcoName: "—",
    applicantName: null,
    hasPenalty: false,
    penaltyExposure: 0,
    penaltyAmount: null,
    headcount: 1,
    hcFilled: 0,
    hcTotal: 1,
    hcDisplay: "0/1",
    lastActivityAt: null,
    remarks: null,
    stageBadge: "Vacancy - Open",
    rowCapabilities: {
      canViewDetail: true,
      canApprove: false,
      canUpdateApplicantStatus: true,
      canRequestClosure: true,
      raw: {},
    },
    totalCount: 1,
    ...overrides,
  };
}

test("consolidates 3-store roving CG + 1 stationary into 2 items (1 HC each)", () => {
  const rows = [
    makeVacancy({
      id: "v-2",
      vcode: "0X00002",
      cgCode: "CG-IG4-0001",
      storeName: "Eastern Tanay",
      employmentType: "Roving",
      assignedStoreDetails: [
        { storeName: "Thriftmart Tanay", vcode: "0X00001" },
        { storeName: "Eastern Tanay", vcode: "0X00002" },
        { storeName: "Sioson Supermarket", vcode: "0X00003" },
      ],
    }),
    makeVacancy({
      id: "v-6",
      vcode: "0X00006",
      cgCode: null,
      storeName: "Sally Ester",
      employmentType: "Stationary",
    }),
    makeVacancy({
      id: "v-1",
      vcode: "0X00001",
      cgCode: "CG-IG4-0001",
      storeName: "Thriftmart Tanay",
      employmentType: "Roving",
      assignedStoreDetails: [
        { storeName: "Thriftmart Tanay", vcode: "0X00001" },
        { storeName: "Eastern Tanay", vcode: "0X00002" },
        { storeName: "Sioson Supermarket", vcode: "0X00003" },
      ],
    }),
    makeVacancy({
      id: "v-3",
      vcode: "0X00003",
      cgCode: "CG-IG4-0001",
      storeName: "Sioson Supermarket",
      employmentType: "Roving",
      assignedStoreDetails: [
        { storeName: "Thriftmart Tanay", vcode: "0X00001" },
        { storeName: "Eastern Tanay", vcode: "0X00002" },
        { storeName: "Sioson Supermarket", vcode: "0X00003" },
      ],
    }),
  ];

  const consolidated = consolidateRovingCoverageGroupVacancies(rows);
  assert.equal(consolidated.length, 2);

  const rovingItem = consolidated[0];
  assert.equal(rovingItem.cgCode, "CG-IG4-0001");
  assert.equal(rovingItem.vcode, "0X00001"); // Anchor store picked
  assert.equal(rovingItem.hcTotal, 1);
  assert.equal(rovingItem.slotShare, 1);
  assert.equal(rovingItem.hcDisplay, "0/1");

  const badge = getConsolidatedStoreBadge(rovingItem);
  assert.equal(badge.anchorName, "Thriftmart Tanay");
  assert.equal(badge.extraStoresCount, 2);
  assert.equal(
    badge.allStoresTooltip,
    "Thriftmart Tanay • Eastern Tanay • Sioson Supermarket"
  );

  const stationaryItem = consolidated[1];
  assert.equal(stationaryItem.vcode, "0X00006");
  assert.equal(stationaryItem.hcTotal, 1);
  assert.equal(getConsolidatedStoreBadge(stationaryItem).extraStoresCount, 0);
});

test("keeps multi-slot stationary rows separate and untouched", () => {
  const rows = [
    makeVacancy({ id: "s1", vcode: "VC-1", storeName: "Store A", slotOrdinal: 1 }),
    makeVacancy({ id: "s2", vcode: "VC-1", storeName: "Store A", slotOrdinal: 2 }),
  ];

  const consolidated = consolidateRovingCoverageGroupVacancies(rows);
  assert.equal(consolidated.length, 2);
});
