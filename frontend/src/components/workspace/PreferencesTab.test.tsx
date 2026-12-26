import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { PreferencesTab, parseDayList } from './PreferencesTab';

describe('parseDayList', () => {
  it('parses comma-separated days, tolerating spaces', () => {
    expect(parseDayList('3,1')).toEqual([3, 1]);
    expect(parseDayList(' 3 , 7 ')).toEqual([3, 7]);
  });
  it('drops anything that is not a number (as before), and empty input yields []', () => {
    expect(parseDayList('3,x,1')).toEqual([3, 1]);
    expect(parseDayList('')).toEqual([]);
    expect(parseDayList(',,')).toEqual([]);
  });
});

describe('<PreferencesTab />', () => {
  const settings = { notification_prefs: { reminder_days_before: [3, 1], overdue_notify_after_days: [3, 7], weekly_digest_enabled: true }, reminder_templates: {}, invite_message: {} } as any;

  it('shows the help text under each field (it was passed as an unsupported helpText prop and never rendered)', () => {
    render(<PreferencesTab settings={settings} onUpdate={vi.fn()} isUpdating={false} />);
    expect(screen.getByText(/this many days before due date/i)).toBeVisible();
    expect(screen.getByText(/this many days after due date/i)).toBeVisible();
  });

  it('shows the saved lists as text and submits them back as number arrays', async () => {
    const onUpdate = vi.fn();
    render(<PreferencesTab settings={settings} onUpdate={onUpdate} isUpdating={false} />);
    const reminder = screen.getByLabelText(/Reminder Days Before/i) as HTMLInputElement;
    expect(reminder.value).toBe('3,1');

    await userEvent.clear(reminder);
    await userEvent.type(reminder, '5, 2');
    await userEvent.click(screen.getByRole('button', { name: /save/i }));

    await waitFor(() => expect(onUpdate).toHaveBeenCalled());
    expect(onUpdate.mock.calls[0][0].notification_prefs).toEqual({ reminder_days_before: [5, 2], overdue_notify_after_days: [3, 7] });
  });

  it('does not offer a weekly digest (none exists) and never submits one (F-06)', async () => {
    render(<PreferencesTab settings={settings} onUpdate={vi.fn()} isUpdating={false} />);
    expect(screen.queryByText(/weekly digest/i)).toBeNull();
    expect(screen.queryByRole('checkbox')).toBeNull();
  });
});
