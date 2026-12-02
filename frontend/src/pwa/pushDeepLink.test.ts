import { describe, it, expect, vi } from 'vitest';
import { consumePushWorkspaceParam } from './pushDeepLink';

const WS = '7a1b2c3d-1111-4222-8333-444455556666';
const OTHER = '99999999-1111-4222-8333-444455556666';
const loc = (href: string) => ({ href }) as Location;
const hist = () => ({ state: { idx: 1 }, replaceState: vi.fn() }) as unknown as History & { replaceState: ReturnType<typeof vi.fn> };

describe('consumePushWorkspaceParam', () => {
  it('switches to the workspace when the user is a member, and strips the param', () => {
    const setActive = vi.fn(); const h = hist();
    const applied = consumePushWorkspaceParam([{ workspace_id: WS }], setActive, loc(`https://a.test/app/containers/c1?ws=${WS}`), h);

    expect(applied).toBe(WS);
    expect(setActive).toHaveBeenCalledWith(WS);
    expect(h.replaceState).toHaveBeenCalledWith({ idx: 1 }, '', '/app/containers/c1');
  });

  it('does NOT switch to a workspace the user does not belong to, but still strips the param', () => {
    const setActive = vi.fn(); const h = hist();
    const applied = consumePushWorkspaceParam([{ workspace_id: OTHER }], setActive, loc(`https://a.test/app/dashboard?ws=${WS}`), h);

    expect(applied).toBeNull();
    expect(setActive).not.toHaveBeenCalled();
    expect(h.replaceState).toHaveBeenCalledWith({ idx: 1 }, '', '/app/dashboard');
  });

  it('keeps other query params and the hash', () => {
    const h = hist();
    consumePushWorkspaceParam([{ workspace_id: WS }], vi.fn(), loc(`https://a.test/app/x?tab=2&ws=${WS}#top`), h);
    expect(h.replaceState).toHaveBeenCalledWith({ idx: 1 }, '', '/app/x?tab=2#top');
  });

  it('is a complete no-op (no history write) when there is no param', () => {
    const setActive = vi.fn(); const h = hist();
    expect(consumePushWorkspaceParam([{ workspace_id: WS }], setActive, loc('https://a.test/app/dashboard'), h)).toBeNull();
    expect(setActive).not.toHaveBeenCalled();
    expect(h.replaceState).not.toHaveBeenCalled();
  });

  it('works with no memberships', () => {
    const setActive = vi.fn();
    expect(consumePushWorkspaceParam([], setActive, loc(`https://a.test/app/x?ws=${WS}`), hist())).toBeNull();
    expect(setActive).not.toHaveBeenCalled();
  });
});
