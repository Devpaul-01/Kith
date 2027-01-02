import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { IconButton } from './IconButton';
import { Switch } from './Switch';
import { Tabs } from './Tabs';
import { Modal } from './Modal';
import { Button } from './Button';
import { EmptyState } from './EmptyState';
import { ErrorState } from './ErrorState';
import { SkeletonList } from './Skeleton';
import { Page, PageHeader } from './Page';
import { RecordRow } from './RecordRow';
import { PasswordInput } from './PasswordInput';
import { getStatusStyle } from '@/utils/statusColor';

describe('IconButton', () => {
  it('is named by its label, shows it as a tooltip and does not submit forms', async () => {
    const onClick = vi.fn();
    render(<IconButton label="Delete entry" onClick={onClick}><svg /></IconButton>);
    const button = screen.getByRole('button', { name: 'Delete entry' });
    expect(button).toHaveAttribute('title', 'Delete entry');
    expect(button).toHaveAttribute('type', 'button');
    await userEvent.click(button);
    expect(onClick).toHaveBeenCalledOnce();
  });
});

describe('Switch', () => {
  it('reports the new value, by mouse and keyboard', async () => {
    const onChange = vi.fn();
    render(<Switch aria-label="Email digest" checked={false} onCheckedChange={onChange} />);
    const control = screen.getByRole('switch', { name: 'Email digest' });
    expect(control).toHaveAttribute('aria-checked', 'false');
    await userEvent.click(control);
    control.focus();
    await userEvent.keyboard(' ');
    expect(onChange.mock.calls).toEqual([[true], [true]]);
  });

  it('does nothing while disabled', async () => {
    const onChange = vi.fn();
    render(<Switch aria-label="Push" checked disabled onCheckedChange={onChange} />);
    await userEvent.click(screen.getByRole('switch'));
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe('Tabs', () => {
  it('marks the selected tab and reports a change', async () => {
    const onChange = vi.fn();
    render(<Tabs tabs={[{ id: 'a', label: 'General' }, { id: 'b', label: 'Danger Zone' }]} activeTab="a" onChange={onChange} />);
    expect(screen.getByRole('tab', { name: 'General' })).toHaveAttribute('aria-selected', 'true');
    await userEvent.click(screen.getByRole('tab', { name: 'Danger Zone' }));
    expect(onChange).toHaveBeenCalledWith('b');
  });
});

describe('Tabs keyboard', () => {
  it('moves with arrows and Home/End, with one tab stop', async () => {
    const onChange = vi.fn();
    render(<Tabs tabs={[{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }]} activeTab="a" onChange={onChange} />);
    expect(screen.getByRole('tab', { name: 'B' })).toHaveAttribute('tabindex', '-1');
    screen.getByRole('tab', { name: 'A' }).focus();
    await userEvent.keyboard('{ArrowLeft}');
    expect(onChange).toHaveBeenLastCalledWith('b');
    expect(screen.getByRole('tab', { name: 'B' })).toHaveFocus();
    await userEvent.keyboard('{Home}');
    expect(onChange).toHaveBeenLastCalledWith('a');
  });
});

describe('Modal', () => {
  it('closes with Escape and with its close button', async () => {
    const onClose = vi.fn();
    render(<Modal open onClose={onClose} title="Invite">body</Modal>);
    await userEvent.click(screen.getByRole('button', { name: 'Close' }));
    await userEvent.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});

describe('feedback states', () => {
  it('a loading button is disabled and says it is busy', () => {
    render(<Button loading>Save</Button>);
    const button = screen.getByRole('button', { name: 'Save' });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute('aria-busy', 'true');
  });

  it('a loading list announces what is loading', () => {
    render(<SkeletonList label="Loading members" rows={2} />);
    expect(screen.getByRole('status')).toHaveTextContent('Loading members');
  });

  it('an error offers a retry', async () => {
    const onRetry = vi.fn();
    render(<ErrorState title="Failed to load" message="Check your connection." onRetry={onRetry} />);
    expect(screen.getByRole('alert')).toHaveTextContent('Check your connection.');
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it('an empty state shows its next action', () => {
    render(<EmptyState title="No events yet" action={<button>New event</button>} />);
    expect(screen.getByRole('button', { name: 'New event' })).toBeInTheDocument();
  });

  it('a password error is tied to the field and announced', () => {
    render(<PasswordInput label="Password" error="Too short" />);
    expect(screen.getByLabelText('Password')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByLabelText('Password')).toHaveAccessibleDescription('Too short');
    expect(screen.getByRole('alert')).toHaveTextContent('Too short');
  });
});

describe('page and record layout', () => {
  it('renders one page heading with its actions', () => {
    render(<Page><PageHeader title="Members" actions={<button>Invite</button>} /></Page>);
    expect(screen.getByRole('heading', { level: 1, name: 'Members' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Invite' })).toBeInTheDocument();
  });

  it('shows who, how much, status and actions on one record', () => {
    render(<RecordRow title="Dami Balogun" meta="Today" amount="₦40,000" status={<span>pending</span>} actions={<button>Confirm</button>} />);
    expect(screen.getByText('₦40,000')).toHaveClass('tabular-nums');
    for (const text of ['Dami Balogun', 'Today', 'pending', 'Confirm']) expect(screen.getByText(text)).toBeInTheDocument();
  });
});

describe('status colours', () => {
  it('an open dispute stays red while an open cycle is blue', () => {
    expect(getStatusStyle('open')).toContain('red');
    expect(getStatusStyle('cycle_open')).toContain('blue');
  });
});
