import { useQuery } from '@tanstack/react-query';
import { createClient } from '@/lib/supabase/client';
import type { ApprovalStatusTab, RequestPaginationParams } from '@/lib/queries/requests';

export interface AccountPositionRequest {
  id: string;
  account_id: string;
  requested_position_name: string;
  justification: string;
  status: 'Pending' | 'Approved' | 'Rejected';
  linked_position_id: string | null;
  requested_by: string | null;
  processed_by: string | null;
  processed_at: string | null;
  rejection_reason: string | null;
  created_at: string;
  accounts?: { account_name: string } | null;
}

export interface PositionRequestCounts {
  pending: number;
  approved: number;
  rejected: number;
}

const STATUS_BY_TAB: Record<ApprovalStatusTab, AccountPositionRequest['status']> = {
  pending: 'Pending',
  approved: 'Approved',
  rejected: 'Rejected',
};

export async function fetchPositionRequests(
  tab?: ApprovalStatusTab,
  params?: RequestPaginationParams
): Promise<AccountPositionRequest[]> {
  const supabase = createClient();
  let query = supabase
    .from('account_position_requests')
    .select('*, accounts(account_name)')
    .order('created_at', { ascending: false });

  if (tab) {
    query = query.eq('status', STATUS_BY_TAB[tab]);
  }

  if (params?.page && params?.limit) {
    const from = (params.page - 1) * params.limit;
    query = query.range(from, from + params.limit - 1);
  }

  const { data, error } = await query;
  if (error) {
    console.error('[PostgREST Schema Error] fetchPositionRequests:', error);
    throw error;
  }
  return (data ?? []) as AccountPositionRequest[];
}

export async function fetchPositionRequestCounts(): Promise<PositionRequestCounts> {
  const supabase = createClient();
  const buckets: Array<[keyof PositionRequestCounts, AccountPositionRequest['status']]> = [
    ['pending', 'Pending'],
    ['approved', 'Approved'],
    ['rejected', 'Rejected'],
  ];

  const entries = await Promise.all(
    buckets.map(async ([key, status]) => {
      const { count, error } = await supabase
        .from('account_position_requests')
        .select('id', { count: 'exact', head: true })
        .eq('status', status);
      if (error) {
        console.error('[PostgREST Schema Error] fetchPositionRequestCounts:', error);
      }
      return [key, count ?? 0] as const;
    })
  );

  return Object.fromEntries(entries) as unknown as PositionRequestCounts;
}

export async function submitPositionRequest(
  accountId: string,
  requestedPositionName: string,
  justification: string
): Promise<string> {
  const supabase = createClient();
  const { data, error } = await supabase.rpc('submit_position_request', {
    p_account_id: accountId,
    p_requested_position_name: requestedPositionName,
    p_justification: justification,
  });

  if (error) {
    console.error('[PostgREST Schema Error] submit_position_request:', error);
    throw error;
  }
  return data as string;
}

export async function processPositionRequest(params: {
  requestId: string;
  action: 'reject' | 'link_existing' | 'create_and_link';
  linkedPositionId?: string | null;
  rejectionReason?: string | null;
}): Promise<string | null> {
  const supabase = createClient();
  const { data, error } = await supabase.rpc('process_position_request', {
    p_request_id: params.requestId,
    p_action: params.action,
    p_linked_position_id: params.linkedPositionId ?? null,
    p_rejection_reason: params.rejectionReason ?? null,
  });

  if (error) {
    console.error('[PostgREST Schema Error] process_position_request:', error);
    throw error;
  }
  return (data as string | null) ?? null;
}

export function usePositionRequests(
  tab: ApprovalStatusTab,
  params?: RequestPaginationParams,
  options?: { enabled?: boolean }
) {
  return useQuery({
    queryKey: ['position-requests', tab, params?.page ?? null, params?.limit ?? null],
    queryFn: () => fetchPositionRequests(tab, params),
    enabled: options?.enabled,
  });
}

export function usePositionRequestCounts(options?: { enabled?: boolean }) {
  return useQuery({
    queryKey: ['position-requests', 'counts'],
    queryFn: fetchPositionRequestCounts,
    enabled: options?.enabled,
  });
}
