'use client';

import { useEffect, useState } from 'react';
import { createClient } from '@/lib/supabase/client';
import {
  HeadcountPositionField,
  MasterDataResolutionPanel,
  RateBreakdownAndAllowanceCard,
  PenaltyConfigurationForm,
  PdcaPenaltyDashboard,
} from '@/components/feature-plan/FeaturePlanComponents';

export default function FeaturePlanPage() {
  const supabase = createClient();
  const [positions, setPositions] = useState<{ id: string; title: string }[]>([]);
  const [accounts, setAccounts] = useState<{ id: string; name: string }[]>([]);
  const [stores, setStores] = useState<{ id: string; name: string }[]>([]);

  useEffect(() => {
    async function load() {
      const [posRes, accRes, storeRes] = await Promise.all([
        supabase.from('positions').select('id, title').order('title'),
        supabase.from('accounts').select('id, name').order('name'),
        supabase.from('stores').select('id, name').limit(50),
      ]);
      setPositions(posRes.data ?? []);
      setAccounts(accRes.data ?? []);
      setStores(storeRes.data ?? []);
    }
    load();
  }, [supabase]);

  return (
    <div className="space-y-8 p-6">
      <h1 className="text-2xl font-bold">Feature Plan: Master Data, Rates &amp; PDCA Penalties</h1>

      <section className="space-y-2">
        <h2 className="text-lg font-semibold">1. Ops Headcount Request (Request-Only Master Data)</h2>
        {stores[0] && (
          <HeadcountPositionField
            positions={positions}
            storeId={stores[0].id}
            requiredHeadcount={1}
          />
        )}
      </section>

      <section className="space-y-2">
        <h2 className="text-lg font-semibold">2. Penalty Configuration (Effective-Dated)</h2>
        <PenaltyConfigurationForm accounts={accounts} />
      </section>

      <section className="space-y-2">
        <h2 className="text-lg font-semibold">3. PDCA Vacancy Penalty Dashboard</h2>
        <PdcaPenaltyDashboard accounts={accounts} />
      </section>

      <section className="space-y-2">
        <h2 className="text-lg font-semibold">4. Decoupled Rates &amp; Allowances</h2>
        {accounts[0] && (
          <RateBreakdownAndAllowanceCard
            regionName="NCR"
            motherAccountId={accounts[0].id}
            canEditAllowance={true}
          />
        )}
      </section>
    </div>
  );
}
