import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const { pwa, fb } = vi.hoisted(() => ({
  pwa: { applyUpdate: vi.fn(), promptInstall: vi.fn() },
  fb: { isIosDevice: vi.fn(() => false), isStandalone: vi.fn(() => false) },
}));
vi.mock('@/services/firebase', () => ({ isIosDevice: () => fb.isIosDevice(), isStandalone: () => fb.isStandalone() }));
vi.mock('@/pwa/pwa', async () => {
  const actual = await vi.importActual<typeof import('@/pwa/pwa')>('@/pwa/pwa');
  return { ...actual, applyUpdate: () => pwa.applyUpdate(), promptInstall: () => pwa.promptInstall() };
});

import { PwaPrompts } from './PwaPrompts';
import { usePwaStore } from '@/pwa/pwa';
import { readDismissedAt } from '@/pwa/installPrompt';

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  fb.isIosDevice.mockReturnValue(false);
  fb.isStandalone.mockReturnValue(false);
  usePwaStore.setState({ updateAvailable: false, installEvent: null, installed: false });
});

describe('<PwaPrompts />', () => {
  it('renders nothing by default', () => {
    const { container } = render(<PwaPrompts />);
    expect(container).toBeEmptyDOMElement();
  });

  it('update ready: announces it politely and reloads only when the user taps', async () => {
    usePwaStore.setState({ updateAvailable: true });
    render(<PwaPrompts />);

    expect(screen.getByRole('status')).toHaveTextContent(/new version/i);
    expect(pwa.applyUpdate).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: /reload now/i }));
    expect(pwa.applyUpdate).toHaveBeenCalledTimes(1);
  });

  it('appears when the update arrives after mount', () => {
    render(<PwaPrompts />);
    act(() => usePwaStore.setState({ updateAvailable: true }));
    expect(screen.getByRole('status')).toBeInTheDocument();
  });

  it('install (Chromium): offers Install, which calls the browser prompt', async () => {
    usePwaStore.setState({ installEvent: {} as any });
    pwa.promptInstall.mockResolvedValue('accepted');
    render(<PwaPrompts />);

    await userEvent.click(screen.getByRole('button', { name: 'Install' }));
    expect(pwa.promptInstall).toHaveBeenCalledTimes(1);
    expect(readDismissedAt()).toBeNull(); // accepted: nothing to remember
  });

  it('declining the browser dialog counts as a dismissal (not nagged for 30 days)', async () => {
    usePwaStore.setState({ installEvent: {} as any });
    pwa.promptInstall.mockResolvedValue('dismissed');
    render(<PwaPrompts />);

    await userEvent.click(screen.getByRole('button', { name: 'Install' }));
    await vi.waitFor(() => expect(readDismissedAt()).not.toBeNull());
  });

  it('"Not now" hides the banner and remembers it', async () => {
    usePwaStore.setState({ installEvent: {} as any });
    render(<PwaPrompts />);

    await userEvent.click(screen.getByRole('button', { name: /not now/i }));

    expect(screen.queryByRole('region', { name: /install kith/i })).not.toBeInTheDocument();
    expect(readDismissedAt()).not.toBeNull();
  });

  it('stays hidden when it was dismissed recently', () => {
    localStorage.setItem('kith.pwa.installDismissedAt', String(Date.now() - 1000));
    usePwaStore.setState({ installEvent: {} as any });
    const { container } = render(<PwaPrompts />);
    expect(container).toBeEmptyDOMElement();
  });

  it('stays hidden inside the installed app', () => {
    fb.isStandalone.mockReturnValue(true);
    usePwaStore.setState({ installEvent: {} as any });
    const { container } = render(<PwaPrompts />);
    expect(container).toBeEmptyDOMElement();
  });

  it('iOS: shows Add to Home Screen instructions (there is no install API)', async () => {
    fb.isIosDevice.mockReturnValue(true);
    render(<PwaPrompts />);

    expect(screen.getByRole('region', { name: /install kith/i })).toHaveTextContent(/Add to Home Screen/);
    await userEvent.click(screen.getByRole('button', { name: /got it/i }));
    expect(screen.queryByRole('region')).not.toBeInTheDocument();
  });

  it('shows the update notice and the install offer together when both apply', () => {
    usePwaStore.setState({ updateAvailable: true, installEvent: {} as any });
    render(<PwaPrompts />);
    expect(screen.getByRole('status')).toBeInTheDocument();
    expect(screen.getByRole('region', { name: /install kith/i })).toBeInTheDocument();
  });
});
