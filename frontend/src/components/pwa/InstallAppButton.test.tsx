import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const { pwa, fb } = vi.hoisted(() => ({
  pwa: { promptInstall: vi.fn() },
  fb: { isIosDevice: vi.fn(() => false), isStandalone: vi.fn(() => false) },
}));
vi.mock('@/services/firebase', () => ({ isIosDevice: () => fb.isIosDevice(), isStandalone: () => fb.isStandalone() }));
vi.mock('@/pwa/pwa', async () => {
  const actual = await vi.importActual<typeof import('@/pwa/pwa')>('@/pwa/pwa');
  return { ...actual, promptInstall: () => pwa.promptInstall() };
});

import { InstallAppButton } from './InstallAppButton';
import { usePwaStore } from '@/pwa/pwa';
import { writeDismissedAt } from '@/pwa/installPrompt';

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  fb.isIosDevice.mockReturnValue(false);
  fb.isStandalone.mockReturnValue(false);
  usePwaStore.setState({ updateAvailable: false, installEvent: null, installed: false });
});

describe('<InstallAppButton />', () => {
  it('renders nothing when the browser has not offered an install', () => {
    const { container } = render(<InstallAppButton />);
    expect(container).toBeEmptyDOMElement();
  });

  it('renders nothing inside the installed app', () => {
    usePwaStore.setState({ installEvent: {} as any });
    fb.isStandalone.mockReturnValue(true);
    const { container } = render(<InstallAppButton />);
    expect(container).toBeEmptyDOMElement();
  });

  it('Chromium: opens the browser install dialog', async () => {
    usePwaStore.setState({ installEvent: {} as any });
    pwa.promptInstall.mockResolvedValue('accepted');
    render(<InstallAppButton />);

    await userEvent.click(screen.getByRole('button', { name: /install app/i }));
    expect(pwa.promptInstall).toHaveBeenCalledTimes(1);
  });

  it('is still offered after the install banner was dismissed', () => {
    writeDismissedAt(Date.now());
    usePwaStore.setState({ installEvent: {} as any });
    render(<InstallAppButton />);
    expect(screen.getByRole('button', { name: /install app/i })).toBeInTheDocument();
  });

  it('iPhone/iPad: shows the Add to Home Screen steps instead of a native dialog', async () => {
    fb.isIosDevice.mockReturnValue(true);
    render(<InstallAppButton />);

    await userEvent.click(screen.getByRole('button', { name: /install app/i }));
    expect(pwa.promptInstall).not.toHaveBeenCalled();
    expect(await screen.findByText(/add to home screen/i, { selector: 'strong' })).toBeInTheDocument();
  });
});
