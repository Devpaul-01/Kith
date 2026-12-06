import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { EditMemberModal } from './EditMemberModal';
import { memberService } from '@/services/member.service';
import type { WorkspaceMember } from '@/types/models';

vi.mock('@/services/member.service', () => ({ memberService: { update: vi.fn(() => Promise.resolve({})) } }));

const member = (isActive: boolean) =>
  ({ id: 'm1', display_name: 'Grandma Efe', role: 'member', is_proxy: false, is_active: isActive, updated_at: 'v1' }) as WorkspaceMember;

const renderModal = (isActive: boolean) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <EditMemberModal open onClose={() => {}} member={member(isActive)} workspaceId="w1" isSelf={false} />
    </QueryClientProvider>,
  );

const savedPayload = async () => {
  fireEvent.click(screen.getByRole('button', { name: /save|update/i }));
  await waitFor(() => expect(memberService.update).toHaveBeenCalled());
  return vi.mocked(memberService.update).mock.calls[0]![2];
};

describe('EditMemberModal', () => {
  beforeEach(() => { vi.mocked(memberService.update).mockClear(); });

  it.each([true, false])('keeps the status when it was not touched (active: %s)', async (isActive) => {
    renderModal(isActive);
    const payload = await savedPayload();
    expect(payload.is_active).toBe(isActive);
    expect(payload.date_of_birth).toBeNull();
  });

  it('saves a changed status', async () => {
    renderModal(true);
    fireEvent.change(document.querySelector('select[name="is_active"]')!, { target: { value: 'false' } });
    expect((await savedPayload()).is_active).toBe(false);
  });
});
