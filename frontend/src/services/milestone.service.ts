// services/milestone.service.ts
import { api } from '@/lib/axios';
import type { Milestone } from '@/types/models';

export interface CreateMilestonePayload {
  title: string;
  milestone_date: string;
  description?: string;
  milestone_type?: string;
}

export interface UpdateMilestonePayload {
  title?: string;
  milestone_date?: string;
  description?: string;
  milestone_type?: string;
}

export interface TimelineItem {
  type: 'container_completed' | 'milestone';
  date: string;
  title: string;
  description: string | null;
  /** `url` is null when a milestone photo cannot currently be served. */
  photos: Array<{ url: string | null; name: string; size: number; mime_type: string }> | null;
  reference_id: string;
  reference_type: 'container' | 'milestone';
  milestone_type?: Milestone['milestone_type'];
}

export interface TimelineCursor {
  before_container: string | null;
  before_milestone: string | null;
}

export interface TimelinePageData {
  items: TimelineItem[];
  next_cursor: TimelineCursor;
  has_more: boolean;
}

export interface MilestonePhotoFile {
  url: string;
  name: string;
  size: number;
  mime_type: string;
  uploaded_by: string;
  uploaded_at: string;
}

export const milestoneService = {
  getTimeline: (workspaceId: string, cursor?: TimelineCursor): Promise<TimelinePageData> =>
    api.get(`/v1/workspaces/${workspaceId}/timeline`, {
      params: {
        before_container: cursor?.before_container ?? undefined,
        before_milestone: cursor?.before_milestone ?? undefined,
      },
    }).then(r => r.data),

  create: (workspaceId: string, payload: CreateMilestonePayload) =>
    api.post(`/v1/workspaces/${workspaceId}/milestones`, payload).then(r => r.data),

  update: (workspaceId: string, milestoneId: string, payload: UpdateMilestonePayload) =>
    api.patch(`/v1/workspaces/${workspaceId}/milestones/${milestoneId}`, payload).then(r => r.data),

  delete: (workspaceId: string, milestoneId: string) =>
    api.delete(`/v1/workspaces/${workspaceId}/milestones/${milestoneId}`).then(r => r.data),

  getPhotoUploadUrl: (workspaceId: string, milestoneId: string, fileData: { filename: string; content_type: string; file_size: number }) =>
    api.post(`/v1/workspaces/${workspaceId}/milestones/${milestoneId}/photos/upload-url`, fileData).then(r => r.data),

  confirmPhoto: (workspaceId: string, milestoneId: string, payload: { file_path: string; name: string; size: number; mime_type: string }) =>
    api.post(`/v1/workspaces/${workspaceId}/milestones/${milestoneId}/photos/confirm`, payload).then(r => r.data),
};