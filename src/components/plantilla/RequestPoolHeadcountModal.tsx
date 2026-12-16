"use client";

import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AlertCircle, Loader2, Minus, Plus, PlusCircle } from "lucide-react";
import { useCurrentUser } from "@/lib/auth";
import { fetchPlantillaScopedAccounts } from "@/lib/queries/plantilla";
import {
  useCreatePoolVacancy,
  usePoolPositions,
  useStoreLocations,
  useWorkforcePoolTypes,
} from "@/lib/queries/workforcePool";
import { Modal } from "@/components/shared/Modal";
import type { ActionModalProps } from "@/types/modal";

export type RequestPoolHeadcountModalProps = ActionModalProps;

export function RequestPoolHeadcountModal({
  isOpen,
  onClose,
  onSuccess,
}: RequestPoolHeadcountModalProps) {
  const [poolTypeCode, setPoolTypeCode] = useState<string>("");
  const [positionId, setPositionId] = useState<string>("");
  const [accountId, setAccountId] = useState<string>("");
  const [headcountNeeded, setHeadcountNeeded] = useState<number>(1);
  const [reason, setReason] = useState<string>("");
  const [province, setProvince] = useState<string>("");
  const [city, setCity] = useState<string>("");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const mutation = useCreatePoolVacancy();
  const poolTypesQuery = useWorkforcePoolTypes();
  const positionsQuery = usePoolPositions();
  const locationsQuery = useStoreLocations(isOpen);

  const effectivePoolTypeCode = useMemo(() => {
    const types = poolTypesQuery.data ?? [];
    if (poolTypeCode && types.some((t) => (t.code || t.name.toUpperCase()) === poolTypeCode)) {
      return poolTypeCode;
    }
    const first = types[0];
    return first ? first.code || first.name.toUpperCase() : "";
  }, [poolTypeCode, poolTypesQuery.data]);

  // Automatically match Pool Position to selected Workforce Pool Type
  const effectivePositionId = useMemo(() => {
    if (positionId) return positionId;
    const types = poolTypesQuery.data ?? [];
    const positions = positionsQuery.data ?? [];
    if (!effectivePoolTypeCode || positions.length === 0) return "";

    const selectedType = types.find(
      (t) => (t.code || t.name.toUpperCase()) === effectivePoolTypeCode
    );
    const typeNameLower = (selectedType?.name ?? "").toLowerCase();
    const typeCodeLower = effectivePoolTypeCode.toLowerCase();

    const matched = positions.find((p) => {
      const posLower = p.name.toLowerCase();
      return (
        posLower === typeCodeLower ||
        typeNameLower.includes(posLower) ||
        posLower.includes(typeCodeLower)
      );
    });

    return matched?.id ?? "";
  }, [positionId, effectivePoolTypeCode, poolTypesQuery.data, positionsQuery.data]);

  const availableCities = useMemo(() => {
    if (!province) return [];
    const found = (locationsQuery.data ?? []).find((l) => l.province === province);
    return found?.cities ?? [];
  }, [province, locationsQuery.data]);

  const isDirty =
    accountId !== "" ||
    headcountNeeded !== 1 ||
    reason.trim() !== "" ||
    province.trim() !== "" ||
    city.trim() !== "";

  const currentUser = useCurrentUser();

  // Load pool accounts or general accounts strictly respecting user scope
  const accountsQuery = useQuery({
    queryKey: ["plantilla", "request-accounts", currentUser?.accountScope, currentUser?.groupScope],
    queryFn: async () => {
      const accounts = await fetchPlantillaScopedAccounts(currentUser);
      return accounts
        .sort((a, b) => {
          if (a.isPoolAccount !== b.isPoolAccount) {
            return a.isPoolAccount ? -1 : 1;
          }
          return a.name.localeCompare(b.name);
        })
        .map((r) => ({
          id: r.id,
          name: r.name,
          isPoolAccount: r.isPoolAccount,
        }));
    },
    enabled: isOpen && !!currentUser,
  });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);

    if (!effectivePoolTypeCode) {
      setErrorMessage("Please select a pool type.");
      return;
    }
    if (!effectivePositionId) {
      setErrorMessage("Please select a pool position.");
      return;
    }
    if (!accountId) {
      setErrorMessage("Please select an account.");
      return;
    }
    if (headcountNeeded < 1) {
      setErrorMessage("Required HC must be at least 1.");
      return;
    }
    if (!reason.trim()) {
      setErrorMessage("Please enter a reason / justification.");
      return;
    }

    mutation.mutate(
      {
        poolTypeCode: effectivePoolTypeCode,
        positionId: effectivePositionId,
        requestingAccountId: accountId,
        headcountNeeded,
        priority: "normal",
        reason: reason.trim(),
        requestedProvince: province.trim() || null,
        requestedCity: city.trim() || null,
      },
      {
        onSuccess: () => {
          onSuccess?.();
          onClose();
        },
        onError: (err) => {
          setErrorMessage(err.message || "Failed to create pool vacancy.");
        },
      }
    );
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title="Request Moses Pool Headcount"
      subtitle="Create new approved pool slots / vacancies"
      icon={PlusCircle}
      isSubmitting={mutation.isPending}
      isDirty={isDirty}
      disableBackdropClick
      maxWidthClass="max-w-lg"
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        {errorMessage && (
          <div className="flex items-start gap-2 p-3 text-xs text-danger-text bg-danger-bg border border-danger-border rounded-lg">
            <AlertCircle className="h-4 w-4 shrink-0 mt-0.5 text-danger-text" />
            <span>{errorMessage}</span>
          </div>
        )}

        <div className="space-y-3 text-sm">
          <div>
            <label className="block text-xs font-semibold text-text-secondary mb-1">
              Workforce Pool Type <span className="text-danger-text">*</span>
            </label>
            <select
              value={effectivePoolTypeCode}
              onChange={(e) => {
                setPoolTypeCode(e.target.value);
                setPositionId("");
              }}
              className="w-full text-sm rounded-lg border border-border-default bg-surface px-3 py-2 text-text-primary focus:border-brand-primary focus:outline-hidden"
            >
              {(poolTypesQuery.data ?? []).map((t) => (
                <option key={t.id} value={t.code || t.name.toUpperCase()}>
                  {t.name} ({t.code || t.name})
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-xs font-semibold text-text-secondary mb-1">
              Pool Position <span className="text-danger-text">*</span>
            </label>
            <select
              value={effectivePositionId}
              onChange={(e) => setPositionId(e.target.value)}
              className="w-full text-sm rounded-lg border border-border-default bg-surface px-3 py-2 text-text-primary focus:border-brand-primary focus:outline-hidden"
            >
              <option value="">Select Pool Position</option>
              {(positionsQuery.data ?? []).map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-xs font-semibold text-text-secondary mb-1">
              Account <span className="text-danger-text">*</span>
            </label>
            <select
              value={accountId}
              onChange={(e) => setAccountId(e.target.value)}
              className="w-full text-sm rounded-lg border border-border-default bg-surface px-3 py-2 text-text-primary focus:border-brand-primary focus:outline-hidden"
            >
              <option value="">Select Account</option>
              {(accountsQuery.data ?? []).map((acc) => (
                <option key={acc.id} value={acc.id}>
                  {acc.isPoolAccount ? `★ ${acc.name} (HQ Pool)` : acc.name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-xs font-semibold text-text-secondary mb-1">
              Required HC <span className="text-danger-text">*</span>
            </label>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setHeadcountNeeded((prev) => Math.max(1, prev - 1))}
                disabled={headcountNeeded <= 1}
                aria-label="Decrease Required HC"
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-border-default bg-surface text-text-primary hover:bg-surface-hover disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed transition-colors"
              >
                <Minus className="h-4 w-4" />
              </button>
              <input
                type="number"
                min={1}
                max={50}
                value={headcountNeeded}
                onChange={(e) => {
                  const val = Number(e.target.value);
                  if (!Number.isNaN(val)) {
                    setHeadcountNeeded(Math.min(50, Math.max(1, val)));
                  }
                }}
                className="w-full text-center text-sm rounded-lg border border-border-default bg-surface px-3 py-2 text-text-primary focus:border-brand-primary focus:outline-hidden"
              />
              <button
                type="button"
                onClick={() => setHeadcountNeeded((prev) => Math.min(50, prev + 1))}
                disabled={headcountNeeded >= 50}
                aria-label="Increase Required HC"
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-border-default bg-surface text-text-primary hover:bg-surface-hover disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed transition-colors"
              >
                <Plus className="h-4 w-4" />
              </button>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-text-secondary mb-1">Target Province</label>
              <select
                value={province}
                onChange={(e) => {
                  setProvince(e.target.value);
                  setCity("");
                }}
                className="w-full text-sm rounded-lg border border-border-default bg-surface px-3 py-2 text-text-primary focus:border-brand-primary focus:outline-hidden"
              >
                <option value="">Select Province</option>
                {(locationsQuery.data ?? []).map((loc) => (
                  <option key={loc.province} value={loc.province}>
                    {loc.province}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-text-secondary mb-1">Target City</label>
              <select
                value={city}
                onChange={(e) => setCity(e.target.value)}
                disabled={!province}
                className="w-full text-sm rounded-lg border border-border-default bg-surface px-3 py-2 text-text-primary focus:border-brand-primary focus:outline-hidden disabled:opacity-50"
              >
                <option value="">{province ? "Select City" : "Select Province first"}</option>
                {availableCities.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-text-secondary mb-1">
              Reason / Justification <span className="text-danger-text">*</span>
            </label>
            <textarea
              rows={2}
              required
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Operational reasons for expanding pool required slots..."
              className="w-full text-sm rounded-lg border border-border-default bg-surface p-2.5 text-text-primary placeholder:text-text-muted focus:border-brand-primary focus:outline-hidden"
            />
          </div>
        </div>

        <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-border-default">
          <button
            type="button"
            onClick={onClose}
            disabled={mutation.isPending}
            className="px-4 py-2 text-xs font-semibold text-text-secondary bg-surface border border-border-default rounded-lg hover:bg-surface-hover hover:text-text-primary transition-colors cursor-pointer disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={mutation.isPending}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-brand-button-text bg-brand-button rounded-lg hover:bg-brand-secondary transition-colors cursor-pointer shadow-xs disabled:opacity-50"
          >
            {mutation.isPending && <Loader2 className="h-4 w-4 animate-spin" />}
            Create Pool Vacancy
          </button>
        </div>
      </form>
    </Modal>
  );
}
