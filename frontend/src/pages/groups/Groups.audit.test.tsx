// Frontend regressions for the Groups audit: GRP-05, 06, 07, 13, 14 and the
// instructional copy. These run in CI (the Playwright suite does not).
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, cleanup } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach } from 'vitest';

const { api, toast } = vi.hoisted(() => ({
  api: { list: vi.fn(), get: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn(), addMembers: vi.fn(), removeMember: vi.fn(), members: vi.fn() },
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));
vi.mock('@/services/group.service', () => ({ groupService: api }));
vi.mock('@/services/member.service', () => ({ memberService: { list: (...a: unknown[]) => api.members(...a) } }));
vi.mock('@/services/participant.service', () => ({ participantService: {} }));
vi.mock('@/lib/toast', () => ({ default: toast, showToast: toast }));
vi.mock('@/hooks/useWorkspace', () => ({ useWorkspace: () => ({ workspaceId: 'ws' }) }));
vi.mock('@/hooks/useIsAdmin', () => ({ useIsAdmin: () => true }));

import GroupsPage from './GroupsPage';
import { CreateGroupModal } from '@/components/groups/CreateGroupModal';
import { GroupDetailModal } from '@/components/groups/GroupDetailModal';
import { AddFromGroupModal } from '@/components/participants/AddFromGroupModal';
import { KEYS } from '@/constants/queryKeys';

const client = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });
const mount = (ui: React.ReactElement, qc = client()) => {
  render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
  return qc;
};
const group = (n: number) => ({ id: `g${n}`, name: `Group ${n}`, description: null, member_count: 1, members: [{ id: 'm1', display_name: 'Ada', role: 'member', is_proxy: false }] });
const person = (i: number) => ({ id: `m${i}`, display_name: `Person ${i}`, role: 'member', is_proxy: false });
const fromGroup = <AddFromGroupModal open onClose={() => {}} workspaceId="ws" containerId="c" enableMoney={false} enableTasks={false} onSuccess={() => {}} />;

beforeEach(() => {
  vi.clearAllMocks();
  api.members.mockResolvedValue({ members: [] });
});
afterEach(cleanup);

describe('GRP-05 a failed load is not an empty workspace', () => {
  it('shows an error without "No groups yet", and retry recovers', async () => {
    api.list.mockRejectedValueOnce(new Error('500')).mockResolvedValue({ groups: [group(1)] });
    mount(<GroupsPage />);
    expect(await screen.findByText('We couldn’t load your groups.')).toBeInTheDocument();
    expect(screen.queryByText('No groups yet')).not.toBeInTheDocument();
    expect(screen.queryByText(/groups? total/)).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Group 1')).toBeInTheDocument();
  });

  it('keeps showing the error while the API stays down', async () => {
    api.list.mockRejectedValue(new Error('500'));
    mount(<GroupsPage />);
    await userEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(api.list).toHaveBeenCalledTimes(2));
    expect(await screen.findByText('We couldn’t load your groups.')).toBeInTheDocument();
  });

  it('keeps a cached list and says it may be out of date', async () => {
    api.list.mockRejectedValue(new Error('500'));
    const qc = client();
    qc.setQueryData(KEYS.groups('ws'), { groups: [group(1)] });
    mount(<GroupsPage />, qc);
    await qc.refetchQueries({ queryKey: KEYS.groups('ws') });
    expect(await screen.findByText(/may be out of date/)).toBeInTheDocument();
    expect(screen.getByText('Group 1')).toBeInTheDocument();
  });

  it('still shows the empty state for a successful empty list', async () => {
    api.list.mockResolvedValue({ groups: [] });
    mount(<GroupsPage />);
    expect(await screen.findByText('No groups yet')).toBeInTheDocument();
  });
});

describe('GRP-06 name validation', () => {
  const open = () => mount(<CreateGroupModal open onClose={() => {}} workspaceId="ws" />);
  const submit = () => userEvent.click(screen.getByRole('button', { name: 'Create Group' }));

  it.each([['     ', 'Group name is required'], ['x'.repeat(81), 'Name must be at most 80 characters']])(
    'rejects %j inline without calling the API', async (name, message) => {
      open();
      await userEvent.type(screen.getByLabelText('Group Name *'), name);
      await submit();
      expect(await screen.findByText(message)).toBeInTheDocument();
      expect(api.create).not.toHaveBeenCalled();
    });

  it('says why a too-long description is not submitted', async () => {
    open();
    await userEvent.type(screen.getByLabelText('Group Name *'), 'Cousins');
    await userEvent.click(screen.getByLabelText('Description (optional)'));
    await userEvent.paste('x'.repeat(301));
    await submit();
    expect(await screen.findByText('Description must be at most 300 characters')).toBeInTheDocument();
    expect(api.create).not.toHaveBeenCalled();
  });

  it('trims the name before sending it', async () => {
    api.create.mockResolvedValue({});
    open();
    await userEvent.type(screen.getByLabelText('Group Name *'), '  Cousins  ');
    await submit();
    await waitFor(() => expect(api.create).toHaveBeenCalledWith('ws', expect.objectContaining({ name: 'Cousins' })));
  });

  it('shows the server validation message', async () => {
    api.create.mockRejectedValue({ isAxiosError: true, response: { status: 400, data: { error: { message: 'Text contains an unsupported character' } } } });
    open();
    await userEvent.type(screen.getByLabelText('Group Name *'), 'Cousins');
    await submit();
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Text contains an unsupported character'));
  });
});

describe('group detail', () => {
  const open = (count: number) => {
    api.get.mockResolvedValue({ group: { id: 'g1', name: 'Elders', description: null }, members: Array.from({ length: count }, (_, i) => person(i)) });
    mount(<GroupDetailModal open onClose={() => {}} groupId="g1" workspaceId="ws" />);
  };

  it.each([[0, '0 members'], [1, '1 member'], [2, '2 members'], [12, '12 members']])('GRP-07 labels %i as "%s"', async (count, label) => {
    open(count);
    expect(await screen.findByText(label)).toBeInTheDocument();
  });

  it('GRP-14 names each remove button and still asks before removing', async () => {
    api.removeMember.mockResolvedValue({});
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
    open(2);
    const button = await screen.findByRole('button', { name: 'Remove Person 1 from group' });
    await userEvent.click(button);
    expect(api.removeMember).not.toHaveBeenCalled();
    await userEvent.click(button);
    await waitFor(() => expect(api.removeMember).toHaveBeenCalledWith('ws', 'g1', 'm1'));
    expect(confirmSpy).toHaveBeenCalledTimes(2);
  });

  it('says why a too-long description is not saved from the edit form', async () => {
    open(1);
    await userEvent.click(await screen.findByTitle('Edit group'));
    await userEvent.click(screen.getByLabelText('Description'));
    await userEvent.paste('x'.repeat(301));
    await userEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    expect(await screen.findByText('Description must be at most 300 characters')).toBeInTheDocument();
    expect(api.update).not.toHaveBeenCalled();
  });

  it('does not save a whitespace-only name from the edit form', async () => {
    open(1);
    await userEvent.click(await screen.findByTitle('Edit group'));
    const name = screen.getByLabelText('Group Name');
    await userEvent.clear(name);
    await userEvent.type(name, '   ');
    await userEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    expect(await screen.findByText('Group name is required')).toBeInTheDocument();
    expect(api.update).not.toHaveBeenCalled();
  });
});

it('GRP-14 names the delete button on the list', async () => {
  api.list.mockResolvedValue({ groups: [group(1)] });
  mount(<GroupsPage />);
  expect(await screen.findByRole('button', { name: 'Delete group Group 1' })).toBeInTheDocument();
});

describe('add from group', () => {
  it('GRP-13 reads the same cache entry the rest of the app invalidates', async () => {
    api.list.mockResolvedValueOnce({ groups: [] }).mockResolvedValue({ groups: [group(1)] });
    const qc = mount(fromGroup);
    expect(await screen.findByText(/Create a group first in the Groups section/)).toBeInTheDocument();

    await qc.invalidateQueries({ queryKey: KEYS.groups('ws') });

    expect(await screen.findByRole('option', { name: 'Group 1 (1 member)' })).toBeInTheDocument();
    expect(api.list).toHaveBeenCalledWith('ws');
  });

  it('does not present a failed load as "no groups"', async () => {
    api.list.mockRejectedValue(new Error('500'));
    mount(fromGroup);
    expect(await screen.findByText('We couldn’t load your groups.')).toBeInTheDocument();
    expect(screen.queryByText(/No groups available/)).not.toBeInTheDocument();
  });
});
