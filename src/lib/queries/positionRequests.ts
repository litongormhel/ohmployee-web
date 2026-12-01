import { createClient } from '@/lib/supabase/client';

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
  accounts?: { name: string } | null;
}

export async function fetchPositionRequests(
  status?: 'Pending' | 'Approved' | 'Rejected'
): Promise<AccountPositionRequest[]> {
  const supabase = createClient();
  let query = supabase
    .from('account_position_requests')
    .select('*, accounts(name)')
    .order('created_at', { ascending: false });

  if (status) {
    query = query.eq('status', status);
  }

  const { data, error } = await query;
  if (error) {
    console.error('[PostgREST Schema Error] fetchPositionRequests:', error);
    throw error;
  }
  return (data ?? []) as AccountPositionRequest[];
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
