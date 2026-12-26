import { describe, it, expect } from 'vitest';
import { resolveNotificationLink as link } from './notificationLink';

const ID = '3f9c1c0e-8a55-4d7e-9b5c-0d1f2a3b4c5d';
const n = (type: string, reference_type?: any, reference_id?: string) => ({ type, reference_type, reference_id });

describe('resolveNotificationLink', () => {
  it('task notifications open the container\'s tasks page', () => {
    for (const t of ['task_assigned', 'task_completed', 'task_confirmed', 'task_overdue']) {
      expect(link(n(t, 'container', ID))).toBe(`/app/containers/${ID}/tasks`);
    }
  });

  it('contribution notifications open the container\'s ledger', () => {
    for (const t of ['contribution_submitted', 'contribution_confirmed']) {
      expect(link(n(t, 'container', ID))).toBe(`/app/containers/${ID}/ledger`);
    }
  });

  it('proof_uploaded opens the ledger, where the proof is reviewed (F-05)', () => {
    expect(link(n('proof_uploaded', 'container', ID))).toBe(`/app/containers/${ID}/ledger`);
  });

  it('other container notifications open the container', () => {
    expect(link(n('container_completed', 'container', ID))).toBe(`/app/containers/${ID}`);
  });

  it('dispute and member notifications open their pages', () => {
    expect(link(n('dispute_raised', 'dispute', ID))).toBe(`/app/disputes/${ID}`);
    expect(link(n('member_joined', 'member', ID))).toBe(`/app/members/${ID}`);
  });

  it('LEGACY rows (entry/task id stored) go to the notification list, never to a URL built from the wrong kind of id', () => {
    const entry = link(n('contribution_submitted', 'ledger_entry', ID));
    const task = link(n('task_assigned', 'task', ID));
    expect(entry).toBe('/app/notifications');
    expect(task).toBe('/app/notifications');
    expect(`${entry}${task}`).not.toContain(ID);
  });

  it('falls back to the dashboard for no reference, an unknown type, or a missing/malformed id', () => {
    expect(link(n('x'))).toBe('/app/dashboard');
    expect(link(n('x', 'workspace', ID))).toBe('/app/dashboard');
    expect(link(n('task_assigned', 'container', undefined))).toBe('/app/dashboard');
    expect(link(n('task_assigned', 'container', ''))).toBe('/app/dashboard');
    expect(link(n('dispute_raised', 'dispute', ''))).toBe('/app/dashboard');
  });

  it('never lets a malformed id shape the path', () => {
    for (const bad of ['../../login', 'a/b', 'x?y=1', 'https://evil.example']) {
      expect(link(n('task_assigned', 'container', bad))).toBe('/app/dashboard');
    }
  });
});
