// An approval card's status and actions. The server is authoritative; the
// browser clock only drives the countdown.
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { invalidationKeys } from '@/components/assistant/proposal/presenters';
import { TURN_ERROR_COPY } from '@/constants/agent';
import { KEYS } from '@/constants/queryKeys';
import { agentService } from '@/services/agent.service';
import type { Proposal, ProposalDecision, ProposalStatus, ProposalStatusName } from '@/types/agent';
import { parseApiError } from '@/utils/errors';

const POLLED: ProposalStatusName[] = [
  'approval_pending', 'confirmation_pending', 'rejection_pending', 'audit_pending', 'indeterminate',
];
const FINAL: ProposalStatusName[] = ['executed', 'rejected', 'failed', 'expired'];
const BACKOFF = [1000, 2000, 4000, 8000, 15_000, 30_000];
const POLL_LIMIT = 5 * 60_000;
const BUSY_RETRY_MS = 1000;

export const ROLE_CHANGED = "Your role changed. This card can't be approved now.";
export const STALE = 'This changed since the card was made. Ask again for a new card.';

/** One automatic retry, only while another request holds the card. */
async function retryWhileBusy<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    if (parseApiError(error).code !== 'AGENT_PROPOSAL_BUSY') throw error;
    await new Promise((resolve) => setTimeout(resolve, BUSY_RETRY_MS));
    return call();
  }
}

export type CardAction = 'approve' | 'reject' | 'confirm';

export function useProposal(workspaceId: string, proposal: Proposal, saved?: ProposalStatus | null) {
  const qc = useQueryClient();
  const key = KEYS.agentProposal(workspaceId, proposal.id);
  const polling = useRef<{ since: number; count: number } | null>(null);

  const query = useQuery({
    queryKey: key,
    queryFn: async ({ signal }): Promise<ProposalStatus> => {
      try {
        const current = await agentService.proposalStatus(workspaceId, proposal.id, signal);
        if (current.status !== 'indeterminate') return current;
        // Let the server check the records before asking the person to.
        try { return await agentService.checkProposal(workspaceId, proposal.id); } catch { return current; }
      } catch (error) {
        if (parseApiError(error).code === 'AGENT_PROPOSAL_NOT_FOUND') {
          return { proposal_id: proposal.id, status: 'unavailable' };
        }
        throw error;
      }
    },
    initialData: saved ?? undefined,
    staleTime: 30_000,
    refetchInterval: (q) => {
      const status = q.state.data?.status;
      if (!status || !POLLED.includes(status)) { polling.current = null; return false; }
      polling.current ??= { since: Date.now(), count: 0 };
      if (Date.now() - polling.current.since > POLL_LIMIT) return false;
      return BACKOFF[Math.min(polling.current.count, BACKOFF.length - 1)];
    },
  });
  useEffect(() => { if (polling.current) polling.current.count += 1; }, [query.dataUpdatedAt]);

  // A reloaded conversation can carry a newer status than the cached one.
  useEffect(() => {
    if (!saved) return;
    const cached = qc.getQueryData<ProposalStatus>(key);
    if (!cached || (!FINAL.includes(cached.status) && (saved.checked_at ?? '') > (cached.checked_at ?? ''))) {
      qc.setQueryData(key, saved);
    }
  }, [saved?.status, saved?.checked_at]);

  const status = query.data?.status;

  // Refresh the rest of Kith when this card is seen to execute.
  const previous = useRef(status);
  useEffect(() => {
    if (previous.current && previous.current !== 'executed' && status === 'executed') {
      for (const queryKey of invalidationKeys(proposal.tool, workspaceId)) {
        void qc.invalidateQueries({ queryKey: [...queryKey] });
      }
    }
    previous.current = status;
  }, [status]);

  const [pending, setPending] = useState<CardAction | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [locked, setLocked] = useState(false);
  const [oneTime, setOneTime] = useState<ProposalDecision['one_time'] | null>(null);
  // The Tier 4 token stays in memory only.
  const token = useRef<string | null>(null);
  const busy = useRef(false);

  const setStatus = (next: ProposalStatusName, extra: Partial<ProposalStatus> = {}) => {
    qc.setQueryData<ProposalStatus>(key, {
      proposal_id: proposal.id, tool: proposal.tool, expires_at: proposal.expires_at,
      ...extra, status: next, checked_at: new Date().toISOString(),
    });
  };

  const apply = (decision: ProposalDecision) => {
    if (decision.status === 'awaiting_confirmation') token.current = decision.confirmation_token ?? null;
    if (decision.one_time) setOneTime(decision.one_time);
    setStatus(decision.status, { result: decision.result });
  };

  const handle = (error: unknown) => {
    const { code } = parseApiError(error);
    switch (code) {
      case 'AGENT_PROPOSAL_EXPIRED': setStatus('expired'); break;
      case 'AGENT_PROPOSAL_STALE': setNotice(STALE); setStatus('failed'); break;
      case 'AGENT_PROPOSAL_INDETERMINATE': setStatus('indeterminate'); break;
      case 'AGENT_PROPOSAL_NOT_FOUND': setStatus('unavailable'); break;
      case 'AGENT_PROPOSAL_DECIDED':
      case 'AGENT_PROPOSAL_CONFIRMATION_REQUIRED':
        void query.refetch();
        break;
      case 'FORBIDDEN': setNotice(ROLE_CHANGED); setLocked(true); break;
      case 'RATE_LIMITED': setNotice('Too many approval requests. Try again in a minute.'); break;
      case 'NETWORK_ERROR': setNotice("You're offline or the connection dropped."); break;
      default: setNotice(TURN_ERROR_COPY[code]?.message ?? 'Something went wrong. Try again.');
    }
  };

  const act = async (action: CardAction, work: () => Promise<void>) => {
    if (busy.current) return;
    busy.current = true;
    setPending(action);
    setNotice(null);
    try { await work(); } catch (error) { handle(error); } finally {
      busy.current = false;
      setPending(null);
    }
  };

  const approveOnce = () => retryWhileBusy(() => agentService.approveProposal(workspaceId, proposal.id));

  return {
    status,
    result: query.data?.result as Record<string, unknown> | undefined,
    loading: query.isPending,
    loadFailed: query.isError && !query.data,
    reload: () => void query.refetch(),
    pending,
    notice,
    locked,
    oneTime,
    dismissOneTime: () => setOneTime(null),
    approve: () => act('approve', async () => apply(await approveOnce())),
    reject: () => act('reject', async () =>
      apply(await retryWhileBusy(() => agentService.rejectProposal(workspaceId, proposal.id)))),
    confirm: () => act('confirm', async () => {
      // Approving again returns the same token, for a card loaded from history.
      const fetchToken = async () => {
        const decision = await approveOnce();
        apply(decision);
        return decision.status === 'awaiting_confirmation' ? token.current : null;
      };
      const send = (value: string) =>
        retryWhileBusy(() => agentService.confirmProposal(workspaceId, proposal.id, value));
      const first = token.current ?? await fetchToken();
      if (!first) return;
      try {
        apply(await send(first));
      } catch (error) {
        if (parseApiError(error).code !== 'FORBIDDEN') throw error;
        token.current = null;
        const again = await fetchToken();
        if (again) apply(await send(again));
      }
    }),
  };
}
