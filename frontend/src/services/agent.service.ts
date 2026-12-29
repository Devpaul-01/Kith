import { api } from '@/lib/axios';
import { AGENT_LIMITS } from '@/constants/agent';
import type {
  AgentUsage, ConversationList, ConversationPage, ConversationSummary, ProposalDecision, ProposalStatus,
} from '@/types/agent';

const base = (workspaceId: string) => `/v1/workspaces/${workspaceId}/agent`;

export const agentService = {
  transcribe: (w: string, audio: Blob) =>
    api.post(`${base(w)}/transcribe`, audio, { headers: { 'Content-Type': audio.type }, timeout: 45_000 })
      .then((r) => r.data as { text: string }),

  listConversations: (w: string, cursor?: string, signal?: AbortSignal) =>
    api
      .get(`${base(w)}/conversations`, { params: { limit: AGENT_LIMITS.listPageSize, cursor }, signal })
      .then((r) => r.data as ConversationList),

  getConversation: (w: string, id: string, before?: number, signal?: AbortSignal) =>
    api
      .get(`${base(w)}/conversations/${id}`, { params: { limit: AGENT_LIMITS.messagePageSize, before }, signal })
      .then((r) => r.data as ConversationPage),

  renameConversation: (w: string, id: string, title: string) =>
    api.patch(`${base(w)}/conversations/${id}`, { title }).then((r) => r.data as ConversationSummary),

  deleteConversation: (w: string, id: string) =>
    api.delete(`${base(w)}/conversations/${id}`).then(() => undefined),

  usage: (w: string, signal?: AbortSignal) =>
    api.get(`${base(w)}/usage`, { signal }).then((r) => r.data as AgentUsage),

  proposalStatus: (w: string, id: string, signal?: AbortSignal) =>
    api.get(`${base(w)}/proposals/${id}`, { signal }).then((r) => r.data as ProposalStatus),

  /** Asks the server to look for proof that an unclear action happened. Never re-runs it. */
  checkProposal: (w: string, id: string) =>
    api.post(`${base(w)}/proposals/${id}/check`, {}).then((r) => r.data as ProposalStatus),

  approveProposal: (w: string, id: string) =>
    api.post(`${base(w)}/proposals/${id}/approve`, {}).then((r) => r.data as ProposalDecision),

  rejectProposal: (w: string, id: string) =>
    api.post(`${base(w)}/proposals/${id}/reject`, {}).then((r) => r.data as ProposalDecision),

  confirmProposal: (w: string, id: string, token: string) =>
    api
      .post(`${base(w)}/proposals/${id}/confirm`, { confirmation: 'confirm', confirmation_token: token })
      .then((r) => r.data as ProposalDecision),
};
