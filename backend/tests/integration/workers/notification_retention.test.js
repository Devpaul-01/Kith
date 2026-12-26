// F-07 against real Postgres: old notifications go (cascading their deliveries), recent ones and
// ones with a retriable delivery stay, and the call is idempotent.
const { runNotificationRetention } = require('../../../src/services/notification_retention.service');
const { supabaseAdmin } = require('../../../src/config/supabase');
const { seedWorkspaceWithAdmin, cleanupWorkspace } = require('../../helpers/dbHelper');
const { buildNotification, buildNotificationDelivery } = require('../../fixtures/factories');

const daysAgo = (d) => new Date(Date.now() - d * 86400000).toISOString();

describe('notification retention — real database', () => {
  let ws; let member;
  beforeAll(async () => { const s = await seedWorkspaceWithAdmin(supabaseAdmin); ws = s.workspace; member = s.member; });
  afterAll(async () => { await cleanupWorkspace(supabaseAdmin, ws.id).catch(() => {}); });

  async function add(ageDays, deliveries = []) {
    const n = buildNotification({ recipient_id: member.id, workspace_id: ws.id, created_at: daysAgo(ageDays) });
    await supabaseAdmin.from('notifications').insert(n);
    for (const d of deliveries) {
      await supabaseAdmin.from('notification_deliveries').insert(buildNotificationDelivery({ notification_id: n.id, ...d }));
    }
    return n.id;
  }
  const exists = async (id) => !!(await supabaseAdmin.from('notifications').select('id').eq('id', id).maybeSingle()).data;
  const deliveryCount = async (id) => (await supabaseAdmin.from('notification_deliveries').select('id', { count: 'exact', head: true }).eq('notification_id', id)).count;

  it('deletes expired notifications and cascades their deliveries; keeps recent and still-retriable ones', async () => {
    const oldDone    = await add(200, [{ channel: 'in_app', status: 'delivered' }, { channel: 'push', status: 'delivered' }]);
    const oldSkipped = await add(200, [{ channel: 'email', status: 'skipped' }]);
    const oldNoDeliv = await add(200);
    const recent     = await add(5,   [{ channel: 'push', status: 'delivered' }]);
    const oldPending = await add(200, [{ channel: 'push', status: 'pending' }]);
    const oldRetry   = await add(200, [{ channel: 'email', status: 'failed', retry_count: 2 }]);
    const oldGaveUp  = await add(200, [{ channel: 'email', status: 'failed', retry_count: 9 }]);

    const result = await runNotificationRetention({ retentionDays: 90 });

    expect(result.deleted).toBeGreaterThanOrEqual(4);
    for (const id of [oldDone, oldSkipped, oldNoDeliv, oldGaveUp]) expect(await exists(id)).toBe(false);
    expect(await deliveryCount(oldDone)).toBe(0); // cascaded, not orphaned
    for (const id of [recent, oldPending, oldRetry]) expect(await exists(id)).toBe(true);
    expect(await deliveryCount(oldPending)).toBe(1);
    expect(await deliveryCount(oldRetry)).toBe(1);
  });

  it('is idempotent', async () => {
    const again = await runNotificationRetention({ retentionDays: 90 });
    expect(again.deleted).toBe(0);
  });

  it('disabled (no retention configured) deletes nothing', async () => {
    const id = await add(500);
    expect(await runNotificationRetention({ retentionDays: null })).toEqual({ skipped: 'disabled', deleted: 0 });
    expect(await exists(id)).toBe(true);
  });

  it('does not keep a notification alive for a delivery the outbox will never retry', async () => {
    // The outbox only re-sends external channels with retry_count below the cap.
    const stuckInApp = await add(200, [{ channel: 'in_app', status: 'pending' }]);
    const exhausted  = await add(200, [{ channel: 'push', status: 'pending', retry_count: 9 }]);

    await runNotificationRetention({ retentionDays: 90 });

    expect(await exists(stuckInApp)).toBe(false);
    expect(await exists(exhausted)).toBe(false);
  });

  it('reaches expired rows that sit behind a full batch of protected ones', async () => {
    const blockers = Array.from({ length: 500 }, () =>
      buildNotification({ recipient_id: member.id, workspace_id: ws.id, created_at: daysAgo(400) }));
    const { error: nErr } = await supabaseAdmin.from('notifications').insert(blockers);
    expect(nErr).toBeNull();
    const { error: dErr } = await supabaseAdmin.from('notification_deliveries').insert(
      blockers.map((n) => buildNotificationDelivery({ notification_id: n.id, channel: 'push', status: 'pending' })));
    expect(dErr).toBeNull();
    const behind = await add(200);

    await runNotificationRetention({ retentionDays: 90 });

    expect(await exists(behind)).toBe(false);
    expect(await exists(blockers[0].id)).toBe(true);
  });

});

