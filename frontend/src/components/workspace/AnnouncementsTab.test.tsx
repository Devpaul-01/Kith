import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AnnouncementsTab } from './AnnouncementsTab';

async function fillAndSend(opts?: { audience?: string }) {
  await userEvent.type(screen.getByLabelText(/title/i), 'Rent due this Friday');
  await userEvent.type(screen.getByLabelText(/message/i), 'Please pay before Friday.');
  if (opts?.audience) {
    await userEvent.selectOptions(screen.getByRole('combobox'), opts.audience);
  }
  await userEvent.click(screen.getByRole('button', { name: /send announcement/i }));
}

describe('<AnnouncementsTab />', () => {
  it('sends to everyone by default, with target_role left out', async () => {
    // Regression: the "Everyone" option has an empty value, which used to fail
    // the zod enum silently, so the form never submitted at all.
    const onSend = vi.fn();
    render(<AnnouncementsTab onSend={onSend} isSending={false} />);

    await fillAndSend();

    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
    const payload = onSend.mock.calls[0][0];
    expect(payload.title).toBe('Rent due this Friday');
    expect(payload.body).toBe('Please pay before Friday.');
    expect(payload.target_role).toBeUndefined();
  });

  it('sends the chosen audience when one is selected', async () => {
    const onSend = vi.fn();
    render(<AnnouncementsTab onSend={onSend} isSending={false} />);

    await fillAndSend({ audience: 'admin' });

    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
    expect(onSend.mock.calls[0][0].target_role).toBe('admin');
  });
});
