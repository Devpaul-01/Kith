// Audit F-03, F-04, F-07, F-10, F-20, S-3, O-3: what the two member forms show and send.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { EditMemberModal } from './EditMemberModal';
import { CreateMemberModal } from './CreateMemberModal';
import { memberService } from '@/services/member.service';
import { useWorkspaceStore } from '@/store/workspaceStore';
import type { WorkspaceMember } from '@/types/models';

vi.mock('@/services/member.service', () => ({
  memberService: { create: vi.fn(), update: vi.fn() },
}));

const update = vi.mocked(memberService.update);
const create = vi.mocked(memberService.create);

const member = (over: Partial<WorkspaceMember> = {}): WorkspaceMember => ({
  id: 'm-1', user_id: 'u-1', workspace_id: 'ws-1', display_name: 'Ada Obi', role: 'member',
  is_proxy: false, is_active: true, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-02-01T00:00:00Z',
  relationship_category: 'blood', date_of_birth: '1990-05-14', ...over,
});

const admin = (id: string, over: Partial<WorkspaceMember> = {}) =>
  member({ id, user_id: `u-${id}`, role: 'admin', display_name: `Admin ${id}`, ...over });

const actingAs = (role: 'admin' | 'member') =>
  useWorkspaceStore.setState({ member: member({ role }) });

const wrap = (ui: React.ReactElement, client = new QueryClient()) =>
  render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);

const edit = (props: Partial<React.ComponentProps<typeof EditMemberModal>> = {}) => {
  const onClose = vi.fn();
  wrap(<EditMemberModal open onClose={onClose} member={member()} workspaceId="ws-1" isSelf={false} admins={[admin('a1'), admin('a2')]} {...props} />);
  return { onClose };
};

const save = () => userEvent.click(screen.getByRole('button', { name: /save changes/i }));

async function rename(to: string) {
  const name = screen.getByLabelText('Display Name');
  await userEvent.clear(name);
  await userEvent.type(name, to);
}

beforeEach(() => {
  vi.clearAllMocks();
  update.mockResolvedValue({ member: member() } as never);
  create.mockResolvedValue({ member: member() } as never);
});

describe('<EditMemberModal /> for a member editing themself', () => {
  beforeEach(() => actingAs('member'));

  it('offers only the three fields they may change (F-03)', () => {
    edit({ isSelf: true, admins: [] });
    expect(screen.getByLabelText('Display Name')).toBeInTheDocument();
    expect(screen.getByLabelText('Relationship to Head')).toBeInTheDocument();
    expect(screen.getByLabelText('Date of Birth')).toBeInTheDocument();
    expect(screen.queryByLabelText('Role')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Relationship Category')).not.toBeInTheDocument();
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/admin notes/i)).not.toBeInTheDocument();
  });

  it('sends only what they changed, with the version it was based on (F-03)', async () => {
    edit({ isSelf: true, admins: [] });
    await rename('Ada N. Obi');
    await save();
    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    expect(update).toHaveBeenCalledWith('ws-1', 'm-1', { display_name: 'Ada N. Obi', version: '2026-02-01T00:00:00Z' });
  });

  it('clears a date of birth with null, not an empty string (S-3)', async () => {
    edit({ isSelf: true, admins: [] });
    fireEvent.change(screen.getByLabelText('Date of Birth'), { target: { value: '' } });
    await save();
    await waitFor(() => expect(update).toHaveBeenCalled());
    expect(update.mock.calls[0][2]).toEqual({ date_of_birth: null, version: '2026-02-01T00:00:00Z' });
  });

  it('makes no request when nothing changed', async () => {
    const { onClose } = edit({ isSelf: true, admins: [] });
    await save();
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(update).not.toHaveBeenCalled();
  });
});

describe('<EditMemberModal /> for an admin', () => {
  beforeEach(() => actingAs('admin'));

  it('does not resend status, role or proxy settings the admin left alone', async () => {
    edit();
    await rename('Ada N. Obi');
    await save();
    await waitFor(() => expect(update).toHaveBeenCalled());
    expect(update.mock.calls[0][2]).toEqual({ display_name: 'Ada N. Obi', version: '2026-02-01T00:00:00Z' });
  });

  it('sends a changed status as a boolean', async () => {
    edit();
    await userEvent.selectOptions(screen.getByLabelText('Status'), 'false');
    await save();
    await waitFor(() => expect(update).toHaveBeenCalled());
    expect(update.mock.calls[0][2]).toMatchObject({ is_active: false });
  });

  it('cannot turn someone with their own login into a proxy (F-10)', () => {
    edit();
    expect(screen.getByRole('checkbox')).toBeDisabled();
    expect(screen.getByText(/signs in with their own account/i)).toBeInTheDocument();
  });

  it('keeps a proxy from being an admin (F-07)', async () => {
    edit({ member: member({ user_id: null, role: 'admin' }) });
    await userEvent.click(screen.getByRole('checkbox'));
    expect(screen.getByLabelText('Role')).toBeDisabled();
    expect(screen.getByLabelText('Role')).toHaveValue('member');
    await save();
    await waitFor(() => expect(update).toHaveBeenCalled());
    expect(update.mock.calls[0][2]).toMatchObject({ is_proxy: true, role: 'member' });
  });

  it('counts only admins who can sign in when protecting the last one', () => {
    const me = admin('a1');
    edit({ member: me, isSelf: true, admins: [me, admin('a2', { user_id: null }), admin('a3', { is_active: false })] });
    expect(screen.getByLabelText('Role')).toBeDisabled();
    expect(screen.getByText(/you are the last admin/i)).toBeInTheDocument();
  });

  it('shows a manager who has left, and offers only active admins otherwise (O-3, F-12)', () => {
    edit({
      member: member({ user_id: null, is_proxy: true, proxy_managed_by: 'gone', proxy_manager: { display_name: 'Uncle T', status: 'removed' } }),
      admins: [admin('a1'), admin('a2', { is_active: false })],
    });
    const options = Array.from((screen.getByLabelText('Managed By (Admin)') as HTMLSelectElement).options).map((o) => o.text);
    expect(options).toEqual(['Select an admin', 'Admin a1', 'Uncle T (removed)']);
    expect(screen.getByLabelText('Managed By (Admin)')).toHaveValue('gone');
  });

  it('refuses a date of birth in the future (F-20)', async () => {
    edit();
    const dob = screen.getByLabelText('Date of Birth');
    expect(dob).toHaveAttribute('max');
    expect(dob).toHaveAttribute('min', '1900-01-01');
    // Submit the form directly: the browser's own min/max check would otherwise stop it first.
    fireEvent.change(dob, { target: { value: '2999-12-31' } });
    fireEvent.submit(dob.closest('form')!);
    expect(await screen.findByText(/cannot be in the future/i)).toBeInTheDocument();
    expect(update).not.toHaveBeenCalled();
  });

  it('after a 409, says so and re-reads the member instead of claiming success', async () => {
    update.mockRejectedValue({ response: { status: 409, data: { error: { message: 'This record was changed by someone else.' } } } });
    const client = new QueryClient();
    const invalidate = vi.spyOn(client, 'invalidateQueries');
    const onClose = vi.fn();
    const onSuccess = vi.fn();
    wrap(<EditMemberModal open onClose={onClose} onSuccess={onSuccess} member={member()} workspaceId="ws-1" isSelf={false} />, client);
    await rename('Ada N. Obi');
    await save();
    expect(await screen.findByText(/someone else changed this member/i)).toBeInTheDocument();
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['members', 'ws-1', 'm-1'] });
    expect(onSuccess).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe('<CreateMemberModal />', () => {
  const open = (admins: WorkspaceMember[] = []) =>
    wrap(<CreateMemberModal open onClose={vi.fn()} workspaceId="ws-1" admins={admins} />);
  const submit = () => userEvent.click(screen.getByRole('button', { name: /add member/i }));

  it('adds a member with the date of birth left blank (F-04)', async () => {
    open();
    await userEvent.type(screen.getByLabelText('Display Name *'), 'Baby Obi');
    await submit();
    await waitFor(() => expect(create).toHaveBeenCalled());
    expect(create.mock.calls[0][1]).toMatchObject({ display_name: 'Baby Obi', date_of_birth: null });
  });

  it('adds a proxy as a plain member, managed by an active admin only (F-07, O-3)', async () => {
    open([admin('a1'), admin('a2', { is_active: false }), member({ id: 'plain' })]);
    await userEvent.type(screen.getByLabelText('Display Name *'), 'Grandma Obi');
    await userEvent.selectOptions(screen.getByLabelText('Role'), 'admin');
    await userEvent.click(screen.getByRole('checkbox'));
    expect(screen.getByLabelText('Role')).toBeDisabled();
    const manager = screen.getByLabelText('Managed By (Admin)') as HTMLSelectElement;
    expect(Array.from(manager.options).map((o) => o.text)).toEqual(['Select an admin', 'Admin a1']);
    await userEvent.selectOptions(manager, 'a1');
    await submit();
    await waitFor(() => expect(create).toHaveBeenCalled());
    expect(create.mock.calls[0][1]).toMatchObject({ role: 'member', is_proxy: true, proxy_managed_by: 'a1' });
  });

  it('refuses a date of birth before 1900 (F-20)', async () => {
    open();
    await userEvent.type(screen.getByLabelText('Display Name *'), 'Old Obi');
    const dob = screen.getByLabelText('Date of Birth');
    fireEvent.change(dob, { target: { value: '1800-01-01' } });
    fireEvent.submit(dob.closest('form')!);
    expect(await screen.findByText(/before 1900/i)).toBeInTheDocument();
    expect(create).not.toHaveBeenCalled();
  });
});
