// src/workers/background.workers.js
//
// Business logic (DB reads/writes, notification orchestration, cycle
// math, carry-forward, batching) lives in per-concern services
// (services/reminder.service.js, services/cycle_generation.service.js,
// services/cycle_lifecycle.service.js, services/task_overdue.service.js,
// services/invite_cleanup.service.js, services/engagement_check.service.js,
// services/notification_outbox.service.js). This file only wires each
// BullMQ Worker to its matching service call.

const { Worker }   = require('bullmq');
const { getRedis } = require('../config/redis');

const { runReminderScan }          = require('../services/reminder.service');
const { processCycleGenerationJob } = require('../services/cycle_generation.service');
const { runCycleLifecycle }        = require('../services/cycle_lifecycle.service');
const { runTaskOverdueCheck }      = require('../services/task_overdue.service');
const { runInviteCleanup }         = require('../services/invite_cleanup.service');
const { purgeExpiredConversations } = require('../agent/services/retention.service');
const { purgeExpiredFailures }      = require('../agent/services/failure-log.service');
const { runEngagementCheck }       = require('../services/engagement_check.service');
const { runNotificationOutboxScan } = require('../services/notification_outbox.service');

function createReminderWorker() {
  return new Worker(
    'reminder-queue',
    async () => runReminderScan(),
    { connection: getRedis(), concurrency: 1 }
  );
}

function createCycleGenerationWorker() {
  return new Worker(
    'cycle-generation-queue',
    async (job) => processCycleGenerationJob(job.data),
    { connection: getRedis(), concurrency: 5 }
  );
}

function createCycleLifecycleWorker() {
  return new Worker(
    'cycle-lifecycle-queue',
    async () => runCycleLifecycle(),
    { connection: getRedis(), concurrency: 1 }
  );
}

function createTaskOverdueWorker() {
  return new Worker(
    'task-overdue-queue',
    async () => runTaskOverdueCheck(),
    { connection: getRedis(), concurrency: 1 }
  );
}

// Daily housekeeping: expired invites and idle assistant conversations. Each task runs
// even if the other fails, and the job still fails so the error is visible and retried.
async function runDailyCleanup() {
  const results = await Promise.allSettled([runInviteCleanup(), purgeExpiredConversations(), purgeExpiredFailures()]);
  const failed = results.find((result) => result.status === 'rejected');
  if (failed) throw failed.reason;
}

function createInviteCleanupWorker() {
  return new Worker(
    'invite-cleanup-queue',
    async () => runDailyCleanup(),
    { connection: getRedis(), concurrency: 1 }
  );
}

function createEngagementCheckWorker() {
  return new Worker(
    'engagement-check-queue',
    async () => runEngagementCheck(),
    { connection: getRedis(), concurrency: 1 }
  );
}

function createNotificationOutboxWorker() {
  return new Worker(
    'notification-outbox-queue',
    async () => runNotificationOutboxScan(),
    { connection: getRedis(), concurrency: 1 }
  );
}

module.exports = {
  createReminderWorker,
  createCycleGenerationWorker,
  createCycleLifecycleWorker,
  createTaskOverdueWorker,
  createInviteCleanupWorker,
  createEngagementCheckWorker,
  createNotificationOutboxWorker,
  runDailyCleanup,
};
