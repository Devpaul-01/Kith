import { describe, it, expect } from 'vitest';
import {
  resolvePushTarget, toPushUrl, isPushNavigateMessage, PUSH_NAVIGATE_MESSAGE, NOTIFICATIONS_PATH,
} from './pushRoute';
import { resolveNotificationLink } from '@/utils/notificationLink';

const UUID = '3f9c1c0e-8a55-4d7e-9b5c-0d1f2a3b4c5d';
const WS = '7a1b2c3d-1111-4222-8333-444455556666';

describe('pwa/pushRoute — resolvePushTarget', () => {
  it('routes container notifications to the container', () => {
    expect(resolvePushTarget({ reference_type: 'container', reference_id: UUID, workspace_id: WS }))
      .toEqual({ path: `/app/containers/${UUID}`, workspaceId: WS });
  });

  it('opens the tasks page for task notifications, like the in-app list', () => {
    for (const type of ['task_assigned', 'task_overdue', 'task_completed', 'task_confirmed']) {
      expect(resolvePushTarget({ type, reference_type: 'container', reference_id: UUID, workspace_id: WS }))
        .toEqual({ path: `/app/containers/${UUID}/tasks`, workspaceId: WS });
    }
  });

  it('opens the ledger for contribution notifications, like the in-app list', () => {
    for (const type of ['contribution_submitted', 'contribution_confirmed', 'contribution_rejected', 'contribution_disputed']) {
      expect(resolvePushTarget({ type, reference_type: 'container', reference_id: UUID }).path)
        .toBe(`/app/containers/${UUID}/ledger`);
    }
  });

  it('keeps the container page for other types, and for pushes sent before type existed', () => {
    expect(resolvePushTarget({ type: 'container_completed', reference_type: 'container', reference_id: UUID }).path)
      .toBe(`/app/containers/${UUID}`);
    expect(resolvePushTarget({ type: '', reference_type: 'container', reference_id: UUID }).path).toBe(`/app/containers/${UUID}`);
    expect(resolvePushTarget({ reference_type: 'container', reference_id: UUID }).path).toBe(`/app/containers/${UUID}`);
  });

  it('push and in-app links agree for every container notification type', () => {
    for (const type of ['task_assigned', 'task_overdue', 'contribution_confirmed', 'payment_reminder', 'cycle_closing_soon', 'container_completed']) {
      expect(resolvePushTarget({ type, reference_type: 'container', reference_id: UUID }).path)
        .toBe(resolveNotificationLink({ type, reference_type: 'container', reference_id: UUID } as never));
    }
  });

  it('routes dispute and member notifications', () => {
    expect(resolvePushTarget({ reference_type: 'dispute', reference_id: UUID }).path).toBe(`/app/disputes/${UUID}`);
    expect(resolvePushTarget({ reference_type: 'member', reference_id: UUID }).path).toBe(`/app/members/${UUID}`);
  });

  it('routes workspace notifications to the dashboard', () => {
    expect(resolvePushTarget({ reference_type: 'workspace', reference_id: WS }).path).toBe('/app/dashboard');
  });

  it('sends ledger_entry and task notifications to the inbox (their ids are not container ids)', () => {
    expect(resolvePushTarget({ reference_type: 'ledger_entry', reference_id: UUID }).path).toBe(NOTIFICATIONS_PATH);
    expect(resolvePushTarget({ reference_type: 'task', reference_id: UUID }).path).toBe(NOTIFICATIONS_PATH);
  });

  it('falls back to the inbox for missing, empty or unknown payloads', () => {
    expect(resolvePushTarget(undefined)).toEqual({ path: NOTIFICATIONS_PATH });
    expect(resolvePushTarget(null)).toEqual({ path: NOTIFICATIONS_PATH });
    expect(resolvePushTarget({})).toEqual({ path: NOTIFICATIONS_PATH });
    // The backend sends '' (not undefined) for absent fields.
    expect(resolvePushTarget({ reference_type: '', reference_id: '', workspace_id: '' })).toEqual({ path: NOTIFICATIONS_PATH });
    expect(resolvePushTarget({ reference_type: 'bogus', reference_id: UUID }).path).toBe(NOTIFICATIONS_PATH);
    expect(resolvePushTarget({ reference_type: 'container', reference_id: '' }).path).toBe(NOTIFICATIONS_PATH);
  });

  it('never lets a malformed id shape the path (path traversal / injection)', () => {
    for (const bad of ['../../login', 'a/b', 'x?y=1', 'x#frag', 'a b', 'https://evil.example', '<script>', 'a'.repeat(65)]) {
      expect(resolvePushTarget({ reference_type: 'container', reference_id: bad }).path).toBe(NOTIFICATIONS_PATH);
    }
  });

  it('drops a malformed workspace id but still resolves the path', () => {
    expect(resolvePushTarget({ reference_type: 'container', reference_id: UUID, workspace_id: '../x' }))
      .toEqual({ path: `/app/containers/${UUID}` });
  });
});

describe('pwa/pushRoute — toPushUrl', () => {
  it('appends the workspace as ?ws= when known', () => {
    expect(toPushUrl({ path: '/app/dashboard', workspaceId: WS })).toBe(`/app/dashboard?ws=${WS}`);
  });
  it('is just the path otherwise', () => {
    expect(toPushUrl({ path: '/app/notifications' })).toBe('/app/notifications');
  });
});

describe('pwa/pushRoute — isPushNavigateMessage', () => {
  it('accepts a well-formed message', () => {
    expect(isPushNavigateMessage({ type: PUSH_NAVIGATE_MESSAGE, target: { path: '/app/dashboard' } })).toBe(true);
  });
  it('rejects other messages and non-app paths', () => {
    expect(isPushNavigateMessage(null)).toBe(false);
    expect(isPushNavigateMessage('x')).toBe(false);
    expect(isPushNavigateMessage({ type: 'OTHER', target: { path: '/app/x' } })).toBe(false);
    expect(isPushNavigateMessage({ type: PUSH_NAVIGATE_MESSAGE, target: { path: 'https://evil.example' } })).toBe(false);
    expect(isPushNavigateMessage({ type: PUSH_NAVIGATE_MESSAGE, target: { path: '/login' } })).toBe(false);
    expect(isPushNavigateMessage({ type: PUSH_NAVIGATE_MESSAGE })).toBe(false);
  });
});
