import { api } from '@/lib/axios';
import type { Dispute, DisputeEntry, DisputeOutcome, DisputeStatus } from '@/types/models';
import type { PaginationMeta } from '@/types/api';

export interface DisputeListParams { status?: DisputeStatus; page?: number; per_page?: number }
export interface DisputeList { disputes: Dispute[]; meta?: { pagination: PaginationMeta } }
export interface DisputeDetail { dispute: Dispute; entry: DisputeEntry | null }

const base = (w: string) => `/v1/workspaces/${w}/disputes`;

export const disputeService = {
  /** Admin: every dispute in the workspace. */
  list: (w: string, params?: DisputeListParams): Promise<DisputeList> =>
    api.get(base(w), { params }).then((r) => r.data),
  /** Any member: the disputes they raised. */
  mine: (w: string, params?: DisputeListParams): Promise<DisputeList> =>
    api.get(`${base(w)}/mine`, { params }).then((r) => r.data),
  get: (w: string, d: string): Promise<DisputeDetail> => api.get(`${base(w)}/${d}`).then((r) => r.data),
  raise: (w: string, c: string, e: string, payload: { reason: string }) =>
    api.post(`/v1/workspaces/${w}/containers/${c}/ledger/${e}/dispute`, payload).then((r) => r.data),
  addNote: (w: string, d: string, payload: { note: string }) => api.post(`${base(w)}/${d}/note`, payload).then((r) => r.data),
  resolve: (w: string, d: string, payload: { resolution_note: string; outcome: DisputeOutcome }) =>
    api.post(`${base(w)}/${d}/resolve`, payload).then((r) => r.data),
};
