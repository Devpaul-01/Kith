import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router-dom';

const markRead = vi.fn();
vi.mock('@/hooks/useNotifications', () => ({ useMarkRead: () => ({ mutate: markRead }) }));

import { NotificationItem } from './NotificationItem';

const ID = '3f9c1c0e-8a55-4d7e-9b5c-0d1f2a3b4c5d';
let loc: ReturnType<typeof useLocation>;
const Spy = () => { loc = useLocation(); return null; };

function setup(over: Record<string, unknown>) {
  const onClose = vi.fn();
  const n = { id: 'n1', user_id: 'u', type: 'task_assigned', title: 'New task', body: 'Do it', is_read: false, created_at: new Date().toISOString(), reference_type: 'container', reference_id: ID, ...over } as any;
  render(<MemoryRouter initialEntries={['/app/dashboard']}><Spy /><NotificationItem notification={n} onClose={onClose} /></MemoryRouter>);
  return { onClose };
}
beforeEach(() => { vi.clearAllMocks(); });

describe('<NotificationItem />', () => {
  it('a task notification opens the container\'s tasks page, marks it read and closes the drawer', async () => {
    const { onClose } = setup({});
    await userEvent.click(screen.getByRole('button'));
    expect(loc.pathname).toBe(`/app/containers/${ID}/tasks`);
    expect(markRead).toHaveBeenCalledWith('n1');
    expect(onClose).toHaveBeenCalled();
  });

  it('a contribution notification opens the ledger', async () => {
    setup({ type: 'contribution_confirmed' });
    await userEvent.click(screen.getByRole('button'));
    expect(loc.pathname).toBe(`/app/containers/${ID}/ledger`);
  });

  it('an old notification that stored a task id does not navigate to a URL built from it', async () => {
    setup({ reference_type: 'task' });
    await userEvent.click(screen.getByRole('button'));
    expect(loc.pathname).toBe('/app/notifications');
  });

  it('an already-read notification is not re-marked', async () => {
    setup({ is_read: true });
    await userEvent.click(screen.getByRole('button'));
    expect(markRead).not.toHaveBeenCalled();
  });
});
