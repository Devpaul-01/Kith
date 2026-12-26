/**
 * The API answers 404 "Workspace not found" once the signed-in user stops being
 * an active member (removed, deactivated, or the workspace was deleted).
 */
export function isWorkspaceGone(error: unknown): boolean {
  const response = (error as { response?: { status?: number; data?: { error?: { message?: string } } } } | null)?.response;
  return response?.status === 404 && response.data?.error?.message === 'Workspace not found';
}
