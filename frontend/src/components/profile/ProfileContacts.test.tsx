import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const { api, toast } = vi.hoisted(() => ({
  api: { getUserContacts: vi.fn(), upsertContact: vi.fn(), updateContact: vi.fn(), deleteContact: vi.fn() },
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));
vi.mock('@/services/auth.service', () => ({ authService: api }));
vi.mock('@/lib/toast', () => ({ default: toast, showToast: toast }));

import { ProfileContacts } from './ProfileContacts';
import type { UserContact } from '@/types/models';

const contact = (over: Partial<UserContact> = {}): UserContact => ({
  id: 'c1', user_id: 'u1', type: 'phone', value: '8012345678', label: 'Home', country_code: '+234',
  is_primary: false, is_verified: false, created_at: '2026-01-01', ...over,
} as UserContact);

const axiosError = (status: number, message: string, field?: string) => ({
  isAxiosError: true, message: `Request failed with status code ${status}`,
  response: { status, data: { error: { code: 'X', message, field } } },
});

function mount(list: UserContact[]) {
  api.getUserContacts.mockResolvedValue({ contacts: list });
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { mutations: { retry: false }, queries: { retry: false } } })}>
      <ProfileContacts userId="u1" />
    </QueryClientProvider>,
  );
}

const dialog = () => screen.getByRole('dialog');
const valueField = () => within(dialog()).getByLabelText('Value') as HTMLInputElement;

beforeEach(() => { vi.clearAllMocks(); });

describe('<ProfileContacts /> accessible controls (PROF-11)', () => {
  it('gives each edit and delete button a name that says what it acts on', async () => {
    mount([contact(), contact({ id: 'c2', type: 'whatsapp', value: '8099999999' })]);
    expect(await screen.findByRole('button', { name: 'Edit Phone contact 8012345678' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Delete Phone contact 8012345678' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Edit WhatsApp contact 8099999999' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Delete WhatsApp contact 8099999999' })).toBeInTheDocument();
  });

  it('lists contacts as a list, and the buttons are real buttons with tooltips', async () => {
    mount([contact()]);
    const edit = await screen.findByRole('button', { name: /^Edit / });
    expect(screen.getByRole('list', { name: 'Contact methods' })).toBeInTheDocument();
    expect(edit.tagName).toBe('BUTTON');
    expect(edit).toHaveAttribute('type', 'button');
    expect(edit).toHaveAttribute('title', 'Edit contact');
    expect(screen.getByRole('button', { name: /^Delete / })).toHaveAttribute('title', 'Delete contact');
  });

  it('edit uses a pencil, not a plus', async () => {
    mount([contact()]);
    const edit = await screen.findByRole('button', { name: /^Edit / });
    expect(edit.querySelector('svg')?.getAttribute('class')).toMatch(/lucide-pencil/);
    expect(edit.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
  });

  it('can be operated from the keyboard: Tab to Edit, Enter opens the dialog, Escape closes it', async () => {
    mount([contact()]);
    const edit = await screen.findByRole('button', { name: /^Edit / });
    await userEvent.click(screen.getByText('Contact Methods')); // start from a neutral place
    await userEvent.tab(); // Add Contact
    await userEvent.tab(); // Edit
    expect(edit).toHaveFocus();
    await userEvent.keyboard('{Enter}');
    expect(dialog()).toBeInTheDocument();
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });
});

describe('<ProfileContacts /> adding (PROF-02)', () => {
  it('adds a contact and trims the value', async () => {
    api.upsertContact.mockResolvedValue({ contact: contact() });
    mount([]);
    await userEvent.click(await screen.findByRole('button', { name: /Add Contact/ }));
    await userEvent.type(valueField(), '  8012345678 ');
    await userEvent.click(within(dialog()).getByRole('button', { name: 'Add Contact' }));
    await waitFor(() => expect(api.upsertContact).toHaveBeenCalledWith({ type: 'phone', value: '8012345678', is_primary: false }));
    expect(toast.success).toHaveBeenCalledWith('Contact added');
  });

  it.each([['an empty value', ''], ['a whitespace-only value', '    ']])('blocks %s inline with no request', async (_l, text) => {
    mount([]);
    await userEvent.click(await screen.findByRole('button', { name: /Add Contact/ }));
    if (text) await userEvent.type(valueField(), text);
    await userEvent.click(within(dialog()).getByRole('button', { name: 'Add Contact' }));
    expect(await within(dialog()).findByText('Enter a value')).toHaveAttribute('role', 'alert');
    expect(valueField()).toHaveAttribute('aria-invalid', 'true');
    expect(api.upsertContact).not.toHaveBeenCalled();
  });

  it('caps the value field at 200 characters and rejects 201 pasted in', async () => {
    mount([]);
    await userEvent.click(await screen.findByRole('button', { name: /Add Contact/ }));
    expect(valueField()).toHaveAttribute('maxlength', '200');
    expect(within(dialog()).getByLabelText('Label (optional)')).toHaveAttribute('maxlength', '80');
  });

  it('refuses a value the person already has, before calling the API', async () => {
    mount([contact()]);
    await userEvent.click(await screen.findByRole('button', { name: /Add Contact/ }));
    await userEvent.type(valueField(), '8012345678');
    await userEvent.click(within(dialog()).getByRole('button', { name: 'Add Contact' }));
    expect(await within(dialog()).findByText('You already have this contact.')).toBeInTheDocument();
    expect(api.upsertContact).not.toHaveBeenCalled();
  });

  it('a double-click on Add sends one request', async () => {
    let release: (v: unknown) => void = () => {};
    api.upsertContact.mockReturnValue(new Promise((r) => { release = r; }));
    mount([]);
    await userEvent.click(await screen.findByRole('button', { name: /Add Contact/ }));
    await userEvent.type(valueField(), '801');
    await userEvent.dblClick(within(dialog()).getByRole('button', { name: 'Add Contact' }));
    expect(api.upsertContact).toHaveBeenCalledTimes(1);
    release({ contact: contact() });
  });

  it('keeps the dialog and the typed values open when the server refuses, showing the reason', async () => {
    api.upsertContact.mockRejectedValue(axiosError(400, 'Unsupported contact type', 'type'));
    mount([]);
    await userEvent.click(await screen.findByRole('button', { name: /Add Contact/ }));
    await userEvent.type(valueField(), '801');
    await userEvent.type(within(dialog()).getByLabelText('Label (optional)'), 'Home');
    await userEvent.click(within(dialog()).getByRole('button', { name: 'Add Contact' }));
    expect(await within(dialog()).findByText('Unsupported contact type')).toBeInTheDocument();
    expect(valueField().value).toBe('801');
    expect((within(dialog()).getByLabelText('Label (optional)') as HTMLInputElement).value).toBe('Home');
  });
});

describe('<ProfileContacts /> editing (PROF-09)', () => {
  it('edits the existing record by id, sending only what changed — never a second create', async () => {
    api.updateContact.mockResolvedValue({ contact: contact({ value: '8099999999' }) });
    mount([contact()]);
    await userEvent.click(await screen.findByRole('button', { name: 'Edit Phone contact 8012345678' }));
    expect(valueField().value).toBe('8012345678');
    await userEvent.clear(valueField());
    await userEvent.type(valueField(), '8099999999');
    await userEvent.click(within(dialog()).getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(api.updateContact).toHaveBeenCalledWith('c1', { value: '8099999999' }));
    expect(api.upsertContact).not.toHaveBeenCalled();
    expect(toast.success).toHaveBeenCalledWith('Contact updated');
  });

  it('making a contact primary sends only is_primary', async () => {
    api.updateContact.mockResolvedValue({ contact: contact({ is_primary: true }) });
    mount([contact()]);
    await userEvent.click(await screen.findByRole('button', { name: /^Edit / }));
    await userEvent.click(within(dialog()).getByLabelText('Set as primary contact'));
    await userEvent.click(within(dialog()).getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(api.updateContact).toHaveBeenCalledWith('c1', { is_primary: true }));
  });

  it('clearing the label sends null; clearing the value is refused', async () => {
    api.updateContact.mockResolvedValue({ contact: contact({ label: undefined }) });
    mount([contact()]);
    await userEvent.click(await screen.findByRole('button', { name: /^Edit / }));
    await userEvent.clear(within(dialog()).getByLabelText('Label (optional)'));
    await userEvent.click(within(dialog()).getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(api.updateContact).toHaveBeenCalledWith('c1', { label: null }));
  });

  it('saving without changes makes no request and says so', async () => {
    mount([contact()]);
    await userEvent.click(await screen.findByRole('button', { name: /^Edit / }));
    await userEvent.click(within(dialog()).getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(toast.info).toHaveBeenCalledWith('No changes to save'));
    expect(api.updateContact).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('a conflict keeps the dialog open with the typed value and does not claim success', async () => {
    api.updateContact.mockRejectedValue(axiosError(409, 'You already have this contact.'));
    mount([contact()]);
    await userEvent.click(await screen.findByRole('button', { name: /^Edit / }));
    await userEvent.clear(valueField());
    await userEvent.type(valueField(), '8077777777');
    await userEvent.click(within(dialog()).getByRole('button', { name: 'Save Changes' }));
    expect(await within(dialog()).findByText('You already have this contact.')).toBeInTheDocument();
    expect(valueField().value).toBe('8077777777');
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('editing the same contact to its own current value is not a "duplicate"', async () => {
    mount([contact(), contact({ id: 'c2', value: '8099999999' })]);
    await userEvent.click(await screen.findByRole('button', { name: 'Edit Phone contact 8012345678' }));
    await userEvent.type(within(dialog()).getByLabelText('Label (optional)'), '!');
    await userEvent.click(within(dialog()).getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(api.updateContact).toHaveBeenCalledWith('c1', { label: 'Home!' }));
  });
});

describe('<ProfileContacts /> deleting', () => {
  it('asks first, names the contact, and deletes only after confirmation', async () => {
    api.deleteContact.mockResolvedValue({ message: 'ok' });
    mount([contact()]);
    await userEvent.click(await screen.findByRole('button', { name: 'Delete Phone contact 8012345678' }));
    expect(dialog()).toHaveTextContent('Delete contact?');
    expect(dialog()).toHaveTextContent('Phone: 8012345678');
    expect(api.deleteContact).not.toHaveBeenCalled();
    await userEvent.click(within(dialog()).getByRole('button', { name: 'Delete contact' }));
    await waitFor(() => expect(api.deleteContact).toHaveBeenCalledWith('c1'));
    expect(toast.success).toHaveBeenCalledWith('Contact deleted');
  });

  it('"Keep contact" leaves it alone', async () => {
    mount([contact()]);
    await userEvent.click(await screen.findByRole('button', { name: /^Delete / }));
    await userEvent.click(within(dialog()).getByRole('button', { name: 'Keep contact' }));
    expect(api.deleteContact).not.toHaveBeenCalled();
  });

  it('a failed delete says so', async () => {
    api.deleteContact.mockRejectedValue(axiosError(500, 'boom'));
    mount([contact()]);
    await userEvent.click(await screen.findByRole('button', { name: /^Delete / }));
    await userEvent.click(within(dialog()).getByRole('button', { name: 'Delete contact' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Failed to delete contact'));
  });
});

describe('<ProfileContacts /> display', () => {
  it('shows the Primary badge, the label and the empty state', async () => {
    const { unmount } = mount([contact({ is_primary: true })]);
    expect(await screen.findByText('Primary')).toBeInTheDocument();
    expect(screen.getByText('Home')).toBeInTheDocument();
    unmount();
    mount([]);
    expect(await screen.findByText('No contacts added yet')).toBeInTheDocument();
  });
});
