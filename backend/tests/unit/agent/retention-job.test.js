const mockInvite = jest.fn();
const mockPurge = jest.fn();

jest.mock('bullmq', () => ({ Worker: jest.fn() }));
jest.mock('../../../src/config/redis', () => ({ getRedis: jest.fn() }));
jest.mock('../../../src/services/reminder.service', () => ({ runReminderScan: jest.fn() }));
jest.mock('../../../src/services/cycle_generation.service', () => ({ processCycleGenerationJob: jest.fn() }));
jest.mock('../../../src/services/cycle_lifecycle.service', () => ({ runCycleLifecycle: jest.fn() }));
jest.mock('../../../src/services/task_overdue.service', () => ({ runTaskOverdueCheck: jest.fn() }));
jest.mock('../../../src/services/engagement_check.service', () => ({ runEngagementCheck: jest.fn() }));
jest.mock('../../../src/services/notification_outbox.service', () => ({ runNotificationOutboxScan: jest.fn() }));
jest.mock('../../../src/services/invite_cleanup.service', () => ({ runInviteCleanup: (...args) => mockInvite(...args) }));
jest.mock('../../../src/agent/services/failure-log.service', () => ({ purgeExpiredFailures: async () => ({}) }));
jest.mock('../../../src/agent/services/retention.service', () => ({ purgeExpiredConversations: (...args) => mockPurge(...args) }));

const { Worker } = require('bullmq');
const { runDailyCleanup, createInviteCleanupWorker } = require('../../../src/workers/background.workers');

describe('daily cleanup job', () => {
  beforeEach(() => { mockInvite.mockReset(); mockPurge.mockReset(); });

  it('runs invite cleanup and the conversation purge', async () => {
    mockInvite.mockResolvedValue(undefined);
    mockPurge.mockResolvedValue({ deleted: 0 });
    await runDailyCleanup();
    expect(mockInvite).toHaveBeenCalledTimes(1);
    expect(mockPurge).toHaveBeenCalledTimes(1);
  });

  it('still purges conversations when invite cleanup fails, then reports the failure', async () => {
    mockInvite.mockRejectedValue(new Error('invites down'));
    mockPurge.mockResolvedValue({ deleted: 3 });
    await expect(runDailyCleanup()).rejects.toThrow('invites down');
    expect(mockPurge).toHaveBeenCalledTimes(1);
  });

  it('still cleans invites when the purge fails, then reports the failure', async () => {
    mockInvite.mockResolvedValue(undefined);
    mockPurge.mockRejectedValue(new Error('purge down'));
    await expect(runDailyCleanup()).rejects.toThrow('purge down');
    expect(mockInvite).toHaveBeenCalledTimes(1);
  });

  it('is what the daily invite-cleanup queue worker runs', async () => {
    mockInvite.mockResolvedValue(undefined);
    mockPurge.mockResolvedValue({ deleted: 0 });
    createInviteCleanupWorker();
    expect(Worker.mock.calls[0][0]).toBe('invite-cleanup-queue');
    await Worker.mock.calls[0][1]();
    expect(mockPurge).toHaveBeenCalledTimes(1);
  });
});
