// Regression tests for the Activities page findings (ACT-04, 06, 08-14 and the UI side
// of ACT-01). Only the network (api.get), the workspace/role hooks and toasts are faked;
// the component, react-query and the form controls are real.
import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, fireEvent, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const { get, toast, ctx } = vi.hoisted(() => ({
  get: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
  ctx: { workspaceId: 'ws-1', isAdmin: true },
}));
vi.mock('@/lib/axios', () => ({ api: { get } }));
vi.mock('@/lib/toast', () => ({ default: toast }));
vi.mock('@/hooks/useWorkspace', () => ({ useWorkspace: () => ({ workspaceId: ctx.workspaceId }) }));
vi.mock('@/hooks/useIsAdmin', () => ({ useIsAdmin: () => ctx.isAdmin }));

import ActivitiesPage from './ActivitiesPage';

const ACTIONS = [
  { value: 'member.invited', label: 'Member Invited' },
  { value: 'member.role_changed', label: 'Member Role Changed' },
  { value: 'group.deleted', label: 'Group Deleted' },
  { value: 'ledger.confirmed', label: 'Contribution Confirmed' },
];
const ACTORS = [
  { id: 'm1', display_name: 'Adaeze Admin', removed: false },
  { id: 'm2', display_name: 'Chidi', removed: true },
];
const entry = (i: number, over: Record<string, unknown> = {}) => ({
  id: `e${i}`, action: 'member.role_changed', target_type: 'workspace_member',
  actor_name: 'Adaeze Admin', details: [{ label: 'Member', value: `Person ${i}` }],
  created_at: '2026-03-10T12:00:00Z', ...over,
});

type LogResult = { entries: unknown[]; total: number };
let logHandler: (params: URLSearchParams) => LogResult | Promise<LogResult>;
let exportHandler: (params: URLSearchParams) => Promise<{ data: Blob; headers: Record<string, string> }>;

const urls = () => get.mock.calls.map(([u]) => new URL(u as string, 'http://x'));
const logRequests = () => urls().filter((u) => u.pathname.endsWith('/audit-log'));
const exportRequests = () => urls().filter((u) => u.pathname.endsWith('/audit-log/export'));
const lastLog = () => logRequests().slice(-1)[0].searchParams;

const csvResponse = (headers: Record<string, string> = {}) =>
  Promise.resolve({ data: new Blob(['Date']), headers: { 'x-truncated': 'false', ...headers } });

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const ui = () => <QueryClientProvider client={client}><ActivitiesPage /></QueryClientProvider>;
  const utils = render(ui());
  return { ...utils, client, rerenderPage: () => utils.rerender(ui()) };
}
const openFilters = async () => userEvent.click(screen.getByRole('button', { name: /^Filters/ }));
const optionLabels = (label: string) => within(screen.getByLabelText(label)).getAllByRole('option').map((o) => o.textContent);

beforeEach(() => {
  vi.clearAllMocks();
  ctx.workspaceId = 'ws-1';
  ctx.isAdmin = true;
  logHandler = () => ({ entries: [entry(1)], total: 1 });
  exportHandler = () => csvResponse();
  get.mockImplementation(async (url: string) => {
    const u = new URL(url, 'http://x');
    if (u.pathname.endsWith('/audit-log/actions')) return { data: { actions: ACTIONS } };
    if (u.pathname.endsWith('/audit-log/actors')) return { data: { actors: ACTORS } };
    if (u.pathname.endsWith('/audit-log/export')) return exportHandler(u.searchParams);
    const { entries, total } = await logHandler(u.searchParams);
    return { data: { entries, meta: { pagination: { page: Number(u.searchParams.get('page')), per_page: 20, total } } } };
  });
  URL.createObjectURL = vi.fn(() => 'blob:fake');
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
});
afterEach(() => { vi.restoreAllMocks(); });

describe('<ActivitiesPage /> rendering', () => {
  it('shows each entry with its server label, actor, target type and subject (ACT-06)', async () => {
    mount();

    const list = await screen.findByRole('list', { name: 'Activity log' });
    expect(await within(list).findByText('Member Role Changed')).toBeInTheDocument();
    expect(within(list).getByText('Adaeze Admin')).toBeInTheDocument();
    expect(within(list).getByTestId('target-type')).toHaveTextContent('Member');
    expect(within(list).getByText('Person 1')).toBeInTheDocument();
  });

  it('names an action the server list does not know in readable words', async () => {
    logHandler = () => ({ entries: [entry(1, { action: 'brand_new.thing_happened' })], total: 1 });
    mount();

    expect(await screen.findByText('Brand New Thing Happened')).toBeInTheDocument();
  });

  it('shows a labelled loading state, then the empty state for an empty log', async () => {
    let release!: (v: LogResult) => void;
    logHandler = () => new Promise<LogResult>((r) => { release = r; });
    mount();

    expect(screen.getByText('Loading activities')).toBeInTheDocument();
    release({ entries: [], total: 0 });
    expect(await screen.findByText('No activities found')).toBeInTheDocument();
    expect(screen.queryByText('Loading activities')).not.toBeInTheDocument();
  });

  it('members see the log without export or the person filter', async () => {
    ctx.isAdmin = false;
    mount();

    await waitFor(() => expect(logRequests().length).toBeGreaterThan(0));
    await userEvent.click(screen.getByRole('button', { name: 'Filters' }));
    expect(screen.queryByRole('button', { name: /Export/ })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Actor')).not.toBeInTheDocument();
    expect(urls().some((u) => u.pathname.endsWith('/audit-log/actors'))).toBe(false);
  });
});

describe('<ActivitiesPage /> filter sources (ACT-09, ACT-10)', () => {
  it('the Action filter offers every action the server lists', async () => {
    mount();
    await openFilters();

    await waitFor(() => expect(optionLabels('Action')).toEqual(['All Actions', ...ACTIONS.map((a) => a.label)]));
  });

  it('the Actor filter includes removed members, marked, from the audit-log actors source', async () => {
    mount();
    await openFilters();

    await waitFor(() => expect(optionLabels('Actor')).toEqual(['All Actors', 'Adaeze Admin', 'Chidi (removed)']));
    expect(urls().some((u) => u.pathname.endsWith('/members'))).toBe(false);
  });

  it('says so when a filter list cannot be loaded', async () => {
    const impl = get.getMockImplementation()!;
    get.mockImplementation((url: string) => (url.includes('/audit-log/act') ? Promise.reject(new Error('x')) : impl(url)));
    mount();
    await openFilters();

    expect(await screen.findByText('Could not load the list of actions')).toBeInTheDocument();
    expect(screen.getByText('Could not load the list of people')).toBeInTheDocument();
  });
});

describe('<ActivitiesPage /> pagination and filters (ACT-11, ACT-08)', () => {
  const manyPages = () => { logHandler = () => ({ entries: [entry(1)], total: 60 }); };
  const goToPage2 = async () => {
    await userEvent.click(await screen.findByRole('button', { name: /Next/ }));
    await screen.findByText('Page 2 of 3');
  };

  it.each([
    ['Action', 'action', () => userEvent.selectOptions(screen.getByLabelText('Action'), 'group.deleted')],
    ['Actor', 'actor_member_id', () => userEvent.selectOptions(screen.getByLabelText('Actor'), 'm2')],
    ['From Date', 'from', async () => { fireEvent.change(screen.getByLabelText('From Date'), { target: { value: '2026-03-01' } }); }],
    ['To Date', 'to', async () => { fireEvent.change(screen.getByLabelText('To Date'), { target: { value: '2026-03-31' } }); }],
  ])('changing %s returns to page 1, and never asks for page 2 of the new filter', async (_label, param, change) => {
    manyPages();
    mount();
    await goToPage2();
    await openFilters();
    await waitFor(() => expect(optionLabels('Action').length).toBeGreaterThan(1));

    await change();

    await waitFor(() => expect(lastLog().has(param)).toBe(true));
    expect(lastLog().get('page')).toBe('1');
    expect(logRequests().filter((u) => u.searchParams.has(param) && u.searchParams.get('page') !== '1')).toEqual([]);
  });

  it('Reset Filters goes back to page 1 with no filters', async () => {
    manyPages();
    mount();
    await openFilters();
    await waitFor(() => expect(optionLabels('Action').length).toBeGreaterThan(1));
    await userEvent.selectOptions(screen.getByLabelText('Action'), 'group.deleted');
    await goToPage2();

    await userEvent.click(screen.getByRole('button', { name: 'Reset Filters' }));

    await waitFor(() => expect(lastLog().has('action')).toBe(false));
    expect(lastLog().get('page')).toBe('1');
  });

  it('steps back to the last page when the current one no longer exists', async () => {
    let shrunk = false;
    logHandler = (p) => {
      if (p.get('page') === '2') { shrunk = true; return { entries: [], total: 20 }; }
      return { entries: [entry(shrunk ? 7 : 1)], total: shrunk ? 20 : 40 };
    };
    mount();

    await userEvent.click(await screen.findByRole('button', { name: /Next/ }));

    await waitFor(() => expect(lastLog().get('page')).toBe('1'));
    expect(await screen.findByText('Person 7')).toBeInTheDocument();
    expect(screen.queryByText('No activities found')).not.toBeInTheDocument();
  });

  it('switching workspace drops the previous workspace\'s filters and page', async () => {
    manyPages();
    const { rerenderPage } = mount();
    await openFilters();
    await waitFor(() => expect(optionLabels('Actor').length).toBeGreaterThan(1));
    await userEvent.selectOptions(screen.getByLabelText('Actor'), 'm2');
    await goToPage2();

    ctx.workspaceId = 'ws-2';
    rerenderPage();

    await waitFor(() => expect(logRequests().slice(-1)[0].pathname).toContain('/ws-2/'));
    const ws2 = logRequests().filter((u) => u.pathname.includes('/ws-2/'));
    expect(ws2.every((u) => !u.searchParams.has('actor_member_id') && u.searchParams.get('page') === '1')).toBe(true);
  });
});

describe('<ActivitiesPage /> date filters use the viewer\'s own days (ACT-01)', () => {
  // Vitest workers cannot change time zone at runtime, so the expectation is built from
  // the process's own zone. Run with TZ=Pacific/Auckland (etc.) to exercise others.
  it('From = To = Mar 10 covers that whole local day', async () => {
    mount();
    await openFilters();

    fireEvent.change(screen.getByLabelText('From Date'), { target: { value: '2026-03-10' } });
    fireEvent.change(screen.getByLabelText('To Date'), { target: { value: '2026-03-10' } });

    const from = new Date(2026, 2, 10).toISOString();
    const to = new Date(new Date(2026, 2, 11).getTime() - 1).toISOString().replace('999Z', '999999Z');
    await waitFor(() => expect(lastLog().get('to')).toBe(to));
    expect(lastLog().get('from')).toBe(from);
  });

  it('the export sends the same bounds as the list', async () => {
    mount();
    await openFilters();
    fireEvent.change(screen.getByLabelText('From Date'), { target: { value: '2026-03-10' } });
    fireEvent.change(screen.getByLabelText('To Date'), { target: { value: '2026-03-10' } });
    await waitFor(() => expect(lastLog().get('to')).toBeTruthy());

    await userEvent.click(screen.getByRole('button', { name: /Export/ }));

    await waitFor(() => expect(exportRequests()).toHaveLength(1));
    expect(exportRequests()[0].searchParams.get('from')).toBe(lastLog().get('from'));
    expect(exportRequests()[0].searchParams.get('to')).toBe(lastLog().get('to'));
  });
});

describe('<ActivitiesPage /> load errors (ACT-12)', () => {
  it('a failed load shows an error with Retry, not "No activities found"; Retry recovers', async () => {
    let fail = true;
    logHandler = () => { if (fail) throw new Error('500'); return { entries: [entry(1)], total: 1 }; };
    mount();

    expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't load activities");
    expect(screen.queryByText('No activities found')).not.toBeInTheDocument();

    fail = false;
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));

    expect(await screen.findByText('Person 1')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('a failed refresh keeps the entries already shown and says they may be out of date', async () => {
    let fail = false;
    logHandler = () => { if (fail) throw new Error('500'); return { entries: [entry(1)], total: 1 }; };
    const { client } = mount();
    await screen.findByText('Person 1');

    fail = true;
    await client.refetchQueries({ queryKey: ['audit-log'] });

    expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't refresh activities");
    expect(screen.getByText('Person 1')).toBeInTheDocument();
  });
});

describe('<ActivitiesPage /> freshness', () => {
  it('asks the server again when the page is reopened, even with a long default staleTime', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 60_000 } } });
    const ui = <QueryClientProvider client={client}><ActivitiesPage /></QueryClientProvider>;
    const first = render(ui);
    await screen.findByText('Person 1');
    first.unmount();
    logHandler = () => ({ entries: [entry(2)], total: 1 });

    render(ui);

    expect(await screen.findByText('Person 2')).toBeInTheDocument();
    expect(logRequests()).toHaveLength(2);
  });
});

describe('<ActivitiesPage /> active filters stay visible (ACT-13)', () => {
  it('counts active filters on the button after the panel is closed', async () => {
    mount();
    expect(screen.queryByTestId('active-filter-count')).not.toBeInTheDocument();
    await openFilters();
    await waitFor(() => expect(optionLabels('Action').length).toBeGreaterThan(1));
    await userEvent.selectOptions(screen.getByLabelText('Action'), 'group.deleted');
    fireEvent.change(screen.getByLabelText('From Date'), { target: { value: '2026-03-01' } });

    await openFilters(); // close

    expect(screen.queryByLabelText('Action')).not.toBeInTheDocument();
    expect(screen.getByTestId('active-filter-count')).toHaveTextContent('2');
    const button = screen.getByRole('button', { name: 'Filters (2 active)' });
    expect(button).toHaveAttribute('aria-expanded', 'false');
  });
});

describe('<ActivitiesPage /> export (ACT-04, ACT-14)', () => {
  it('sends the filters and no row limit of its own', async () => {
    mount();
    await openFilters();
    await waitFor(() => expect(optionLabels('Action').length).toBeGreaterThan(1));
    await userEvent.selectOptions(screen.getByLabelText('Action'), 'group.deleted');

    await userEvent.click(screen.getByRole('button', { name: /Export/ }));

    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Export downloaded'));
    const params = exportRequests()[0].searchParams;
    expect(params.get('action')).toBe('group.deleted');
    expect(params.has('limit')).toBe(false);
    expect(screen.queryByText(/This file holds only/)).not.toBeInTheDocument();
  });

  it('warns, and keeps warning on screen, when the file does not hold everything', async () => {
    exportHandler = () => csvResponse({ 'x-truncated': 'true', 'x-exported-count': '50000', 'x-total-count': '61200' });
    mount();

    await userEvent.click(screen.getByRole('button', { name: /Export/ }));

    expect(await screen.findByRole('status')).toHaveTextContent('only the newest 50,000 of 61,200');
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('a double click sends one request and the button is disabled while it runs', async () => {
    let release!: () => void;
    exportHandler = () => new Promise((resolve) => { release = () => resolve({ data: new Blob(['x']), headers: { 'x-truncated': 'false' } }); });
    mount();
    const button = screen.getByRole('button', { name: /Export/ });

    fireEvent.click(button);
    fireEvent.click(button);
    await userEvent.dblClick(button);

    expect(exportRequests()).toHaveLength(1);
    expect(button).toBeDisabled();
    release();
    await waitFor(() => expect(button).toBeEnabled());
    expect(HTMLAnchorElement.prototype.click).toHaveBeenCalledTimes(1);
  });

  it('a failed export says so and the button works again', async () => {
    exportHandler = () => Promise.reject(new Error('500'));
    mount();
    const button = screen.getByRole('button', { name: /Export/ });

    await userEvent.click(button);

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Failed to export'));
    expect(button).toBeEnabled();
    expect(HTMLAnchorElement.prototype.click).not.toHaveBeenCalled();
  });
});
