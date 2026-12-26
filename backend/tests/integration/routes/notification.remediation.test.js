// tests/integration/routes/notification.remediation.test.js
//
// Regression tests for the notifications remediation (audit F-01, F-02 server side,
// F-03, F-05, F-08). Real app, real Postgres (via PostgREST) and real Redis - the
// only thing faked is Supabase Auth's token check (tests/helpers/authHelper).

const request = require('supertest');
const crypto  = require('crypto');
const { getTestApp } = require('../../helpers/testApp');
const { supabaseAdmin } = require('../../../src/config/supabase');
const { mockAuthenticatedRequest } = require('../../helpers/authHelper');
const { seedWorkspaceWithAdmin, seedAdditionalMember, cleanupWorkspace } = require('../../helpers/dbHelper');
const { buildNotification } = require('../../fixtures/factories');
const notificationService = require('../../../src/services/notification.service');
const { getQueue } = require('../../../src/queues');
const { deliveryJobId } = require('../../../src/services/notification_outbox.service');

describe('notifications remediation — route level', () => {
  const app = getTestApp();
  const seededWorkspaceIds = [];
  const queuedJobIds = [];

  afterAll(async () => {
    const queue = getQueue('notification-queue');
    for (const id of queuedJobIds) {
      const job = await queue.getJob(id);
      if (job) await job.remove().catch(() => {});
    }
    for (const id of seededWorkspaceIds) await cleanupWorkspace(supabaseAdmin, id).catch(() => {});
  });

  const authFor = (user) =>
    mockAuthenticatedRequest({ supabaseAdmin, userId: user.id, email: user.email }).authHeader;

  /** One user in TWO workspaces; ws1 is the older membership, ws2 the newest. */
  async function seedMultiWorkspaceUser() {
    const first = await seedWorkspaceWithAdmin(supabaseAdmin);
    seededWorkspaceIds.push(first.workspace.id);
    const { user } = first;

    const { data: ws2 } = await supabaseAdmin.from('workspaces').insert({
      name: 'Newest WS', base_currency: 'USD', family_type: 'extended', created_by: user.id,
    }).select().single();
    seededWorkspaceIds.push(ws2.id);
    const { data: member2 } = await supabaseAdmin.from('workspace_members').insert({
      workspace_id: ws2.id, user_id: user.id, role: 'admin', display_name: 'Newest Member',
      invite_status: 'accepted', joined_at: new Date(Date.now() + 60_000).toISOString(),
    }).select().single();

    const olderNotif = buildNotification({ recipient_id: first.member.id, workspace_id: first.workspace.id, is_read: false, title: 'older workspace' });
    const newerNotif = buildNotification({ recipient_id: member2.id, workspace_id: ws2.id, is_read: false, title: 'newest workspace' });
    await supabaseAdmin.from('notifications').insert([olderNotif, newerNotif]);

    return {
      user, authHeader: authFor(user),
      ws1: first.workspace, member1: first.member, olderNotif,
      ws2, member2, newerNotif,
    };
  }

  const isRead = async (id) => (await supabaseAdmin.from('notifications').select('is_read').eq('id', id).single()).data.is_read;

  // ───────────────────────────── F-01 ─────────────────────────────
  describe('F-01 — PATCH /:id/read in a multi-workspace account', () => {
    it('marks a notification from the OLDER workspace read when the client sends that workspace_id', async () => {
      const t = await seedMultiWorkspaceUser();

      const res = await request(app)
        .patch(`/v1/notifications/${t.olderNotif.id}/read?workspace_id=${t.ws1.id}`)
        .set('Authorization', t.authHeader);

      expect(res.status).toBe(200);
      expect(res.body.data.notification.is_read).toBe(true);
      expect(await isRead(t.olderNotif.id)).toBe(true);
      expect(await isRead(t.newerNotif.id)).toBe(false); // nothing else touched
    });

    it('also works with NO workspace_id (defence in depth: membership is resolved from the notification)', async () => {
      const t = await seedMultiWorkspaceUser();

      const res = await request(app).patch(`/v1/notifications/${t.olderNotif.id}/read`).set('Authorization', t.authHeader);

      expect(res.status).toBe(200);
      expect(await isRead(t.olderNotif.id)).toBe(true);
    });

    it('marks a notification in the newest / currently active workspace read', async () => {
      const t = await seedMultiWorkspaceUser();

      const res = await request(app)
        .patch(`/v1/notifications/${t.newerNotif.id}/read?workspace_id=${t.ws2.id}`)
        .set('Authorization', t.authHeader);

      expect(res.status).toBe(200);
      expect(await isRead(t.newerNotif.id)).toBe(true);
    });

    it('a workspace_id that does not match the notification\'s workspace cannot be used to mark it (404, still unread)', async () => {
      const t = await seedMultiWorkspaceUser();

      const res = await request(app)
        .patch(`/v1/notifications/${t.olderNotif.id}/read?workspace_id=${t.ws2.id}`)
        .set('Authorization', t.authHeader);

      expect(res.status).toBe(404);
      expect(await isRead(t.olderNotif.id)).toBe(false);
    });

    it('another user\'s notification in a DIFFERENT workspace -> 404, untouched', async () => {
      const t = await seedMultiWorkspaceUser();
      const other = await seedWorkspaceWithAdmin(supabaseAdmin);
      seededWorkspaceIds.push(other.workspace.id);
      const theirs = buildNotification({ recipient_id: other.member.id, workspace_id: other.workspace.id, is_read: false });
      await supabaseAdmin.from('notifications').insert(theirs);

      const res = await request(app).patch(`/v1/notifications/${theirs.id}/read`).set('Authorization', t.authHeader);

      expect(res.status).toBe(404);
      expect(await isRead(theirs.id)).toBe(false);
    });

    it('another member\'s notification in the SAME workspace -> 404, untouched', async () => {
      const t = await seedMultiWorkspaceUser();
      const { member: colleague } = await seedAdditionalMember(supabaseAdmin, t.ws1.id);
      const theirs = buildNotification({ recipient_id: colleague.id, workspace_id: t.ws1.id, is_read: false });
      await supabaseAdmin.from('notifications').insert(theirs);

      const res = await request(app)
        .patch(`/v1/notifications/${theirs.id}/read?workspace_id=${t.ws1.id}`)
        .set('Authorization', t.authHeader);

      expect(res.status).toBe(404);
      expect(await isRead(theirs.id)).toBe(false);
    });

    it('a user\'s own workspace_id cannot be swapped for a workspace they are not in', async () => {
      const t = await seedMultiWorkspaceUser();
      const other = await seedWorkspaceWithAdmin(supabaseAdmin);
      seededWorkspaceIds.push(other.workspace.id);

      const res = await request(app)
        .patch(`/v1/notifications/${t.olderNotif.id}/read?workspace_id=${other.workspace.id}`)
        .set('Authorization', t.authHeader);

      expect(res.status).toBe(404);
      expect(await isRead(t.olderNotif.id)).toBe(false);
    });

    it.each([
      ['not-a-uuid', 404],
      ['12345', 404],
      [crypto.randomUUID(), 404],
    ])('notification id %s -> %i', async (id, status) => {
      const t = await seedMultiWorkspaceUser();
      const res = await request(app).patch(`/v1/notifications/${id}/read`).set('Authorization', t.authHeader);
      expect(res.status).toBe(status);
    });

    it('malformed workspace_id -> 400 (not a 500 from Postgres)', async () => {
      const t = await seedMultiWorkspaceUser();
      const res = await request(app)
        .patch(`/v1/notifications/${t.olderNotif.id}/read?workspace_id=nope`)
        .set('Authorization', t.authHeader);
      expect(res.status).toBe(400);
    });

    it('unauthenticated -> 401', async () => {
      const res = await request(app).patch(`/v1/notifications/${crypto.randomUUID()}/read`);
      expect(res.status).toBe(401);
    });
  });

  // ──────────────────────── F-02 (server side) ────────────────────────
  describe('F-02 — list and unread count are per workspace', () => {
    it('each workspace returns only its own notifications and its own unread count', async () => {
      const t = await seedMultiWorkspaceUser();
      await supabaseAdmin.from('notifications').insert(
        buildNotification({ recipient_id: t.member2.id, workspace_id: t.ws2.id, is_read: false, title: 'second in ws2' })
      );

      const list1 = await request(app).get(`/v1/notifications?workspace_id=${t.ws1.id}`).set('Authorization', t.authHeader);
      const list2 = await request(app).get(`/v1/notifications?workspace_id=${t.ws2.id}`).set('Authorization', t.authHeader);
      const count1 = await request(app).get(`/v1/notifications/count?workspace_id=${t.ws1.id}`).set('Authorization', t.authHeader);
      const count2 = await request(app).get(`/v1/notifications/count?workspace_id=${t.ws2.id}`).set('Authorization', t.authHeader);

      expect(list1.body.data.notifications.map((n) => n.id)).toEqual([t.olderNotif.id]);
      expect(list2.body.data.notifications).toHaveLength(2);
      expect(list2.body.data.notifications.every((n) => n.workspace_id === t.ws2.id)).toBe(true);
      expect(count1.body.data.unread_count).toBe(1);
      expect(count2.body.data.unread_count).toBe(2);
    });

    it('reading in ws1 changes only ws1\'s count', async () => {
      const t = await seedMultiWorkspaceUser();

      await request(app).patch(`/v1/notifications/${t.olderNotif.id}/read?workspace_id=${t.ws1.id}`).set('Authorization', t.authHeader);

      const c1 = await request(app).get(`/v1/notifications/count?workspace_id=${t.ws1.id}`).set('Authorization', t.authHeader);
      const c2 = await request(app).get(`/v1/notifications/count?workspace_id=${t.ws2.id}`).set('Authorization', t.authHeader);
      expect(c1.body.data.unread_count).toBe(0);
      expect(c2.body.data.unread_count).toBe(1);
    });
  });

  // ───────────────────────────── F-03 ─────────────────────────────
  describe('F-03 — removed members', () => {
    async function seedRemovedMember() {
      const t = await seedMultiWorkspaceUser();
      // A colleague in ws1 who is then removed, but who still belongs to another workspace.
      const { user: removedUser, member: removedMember } = await seedAdditionalMember(supabaseAdmin, t.ws1.id);
      const stillThere = await seedWorkspaceWithAdmin(supabaseAdmin);
      seededWorkspaceIds.push(stillThere.workspace.id);
      await supabaseAdmin.from('workspace_members').insert({
        workspace_id: stillThere.workspace.id, user_id: removedUser.id, role: 'member', display_name: 'Elsewhere',
        invite_status: 'accepted',
      });
      const preRemoval = buildNotification({ recipient_id: removedMember.id, workspace_id: t.ws1.id, is_read: false, title: 'workspace secret' });
      await supabaseAdmin.from('notifications').insert(preRemoval);

      await supabaseAdmin.from('workspace_members')
        .update({ is_active: false, deleted_at: new Date().toISOString() }).eq('id', removedMember.id);

      return { t, removedUser, removedMember, preRemoval, authHeader: authFor(removedUser) };
    }

    it('removed member cannot list, count, mark-all or mark-one in the workspace they were removed from', async () => {
      const { t, preRemoval, authHeader } = await seedRemovedMember();

      const list  = await request(app).get(`/v1/notifications?workspace_id=${t.ws1.id}`).set('Authorization', authHeader);
      const count = await request(app).get(`/v1/notifications/count?workspace_id=${t.ws1.id}`).set('Authorization', authHeader);
      const all   = await request(app).patch('/v1/notifications/read-all').set('Authorization', authHeader).send({ workspace_id: t.ws1.id });
      const one   = await request(app).patch(`/v1/notifications/${preRemoval.id}/read`).set('Authorization', authHeader);
      const oneScoped = await request(app).patch(`/v1/notifications/${preRemoval.id}/read?workspace_id=${t.ws1.id}`).set('Authorization', authHeader);

      expect([list.status, count.status, all.status, one.status, oneScoped.status]).toEqual([404, 404, 404, 404, 404]);
      expect(JSON.stringify([list.body, count.body, one.body])).not.toContain('workspace secret');
      expect(await isRead(preRemoval.id)).toBe(false);
    });

    it('removal does not damage the user\'s access to workspaces they are still in', async () => {
      const { removedUser, authHeader } = await seedRemovedMember();
      const { data: remaining } = await supabaseAdmin.from('workspace_members').select('workspace_id').eq('user_id', removedUser.id).eq('is_active', true);
      expect(remaining).toHaveLength(1);

      const res = await request(app).get(`/v1/notifications?workspace_id=${remaining[0].workspace_id}`).set('Authorization', authHeader);
      expect(res.status).toBe(200);
    });

    it('member_removed is delivered by push only: no in_app delivery, nothing in any inbox', async () => {
      const t = await seedMultiWorkspaceUser();
      const { user, member } = await seedAdditionalMember(supabaseAdmin, t.ws1.id);
      await supabaseAdmin.from('users').update({ push_token: 'tok-removed', push_enabled: true, push_token_platform: 'android' }).eq('id', user.id);

      await notificationService.send({
        type: 'member_removed', workspaceId: t.ws1.id, recipientIds: [member.id],
        referenceType: null, referenceId: null, variables: { workspace: 'Smith Family' },
      });

      const { data: notifs } = await supabaseAdmin.from('notifications').select('id, type, reference_type, reference_id').eq('recipient_id', member.id);
      expect(notifs).toHaveLength(1);
      expect(notifs[0]).toMatchObject({ type: 'member_removed', reference_type: null, reference_id: null });

      const { data: deliveries } = await supabaseAdmin.from('notification_deliveries').select('id, channel').eq('notification_id', notifs[0].id);
      expect(deliveries.map((d) => d.channel)).toEqual(['push']);
      deliveries.forEach((d) => queuedJobIds.push(deliveryJobId(d.id)));
    });
  });

  // ───────────────────────────── F-08 ─────────────────────────────
  describe('F-08 — is_read and other query parameters', () => {
    async function seedMixed() {
      const t = await seedMultiWorkspaceUser();
      await supabaseAdmin.from('notifications').insert(
        buildNotification({ recipient_id: t.member1.id, workspace_id: t.ws1.id, is_read: true, title: 'already read' })
      );
      return t;
    }
    const list = (t, qs) => request(app).get(`/v1/notifications?workspace_id=${t.ws1.id}${qs}`).set('Authorization', t.authHeader);

    it('is_read=false -> only unread', async () => {
      const t = await seedMixed();
      const res = await list(t, '&is_read=false');
      expect(res.status).toBe(200);
      expect(res.body.data.notifications.every((n) => n.is_read === false)).toBe(true);
      expect(res.body.data.notifications).toHaveLength(1);
    });

    it('is_read=true -> only read', async () => {
      const t = await seedMixed();
      const res = await list(t, '&is_read=true');
      expect(res.status).toBe(200);
      expect(res.body.data.notifications.every((n) => n.is_read === true)).toBe(true);
      expect(res.body.data.notifications).toHaveLength(1);
    });

    it('is_read missing -> everything', async () => {
      const t = await seedMixed();
      const res = await list(t, '');
      expect(res.body.data.notifications).toHaveLength(2);
    });

    it('is_read is case-insensitive for true/false', async () => {
      const t = await seedMixed();
      expect((await list(t, '&is_read=TRUE')).body.data.notifications).toHaveLength(1);
      expect((await list(t, '&is_read=False')).body.data.notifications).toHaveLength(1);
    });

    it.each(['banana', '', '1', '0', 'yes', 'null', 'true,false'])('is_read=%j -> 400', async (value) => {
      const t = await seedMixed();
      const res = await list(t, `&is_read=${encodeURIComponent(value)}`);
      expect(res.status).toBe(400);
      expect(res.body.error?.code || res.body.code).toBe('VALIDATION_FAILED');
    });

    it('repeated and bracketed is_read (array / object input) -> 400', async () => {
      const t = await seedMixed();
      expect((await list(t, '&is_read=true&is_read=false')).status).toBe(400);
      expect((await list(t, '&is_read[]=true')).status).toBe(400);
      expect((await list(t, '&is_read[x]=true')).status).toBe(400);
    });

    it.each(['page=0', 'page=-1', 'page=abc', 'per_page=0', 'per_page=1.5', 'per_page=', 'page=1e3'])('%s -> 400', async (qs) => {
      const t = await seedMixed();
      expect((await list(t, `&${qs}`)).status).toBe(400);
    });

    it('valid pagination still works and per_page above the cap is clamped, not rejected', async () => {
      const t = await seedMixed();
      const res = await list(t, '&page=1&per_page=1000');
      expect(res.status).toBe(200);
    });

    it('malformed workspace_id on list / count / read-all -> 400', async () => {
      const t = await seedMixed();
      expect((await request(app).get('/v1/notifications?workspace_id=zzz').set('Authorization', t.authHeader)).status).toBe(400);
      expect((await request(app).get('/v1/notifications/count?workspace_id=zzz').set('Authorization', t.authHeader)).status).toBe(400);
      expect((await request(app).patch('/v1/notifications/read-all').set('Authorization', t.authHeader).send({ workspace_id: 'zzz' })).status).toBe(400);
    });
  });

  // ───────────────────────── F-05 / F-09 through the DB ─────────────────────────
  describe('F-05 / F-09 — persisted notification content', () => {
    it('proof_uploaded is stored with the amount and container name and deduplicates per entry', async () => {
      const t = await seedMultiWorkspaceUser();
      const payload = {
        type: 'proof_uploaded', workspaceId: t.ws1.id, recipientIds: [t.member1.id],
        referenceType: 'container', referenceId: crypto.randomUUID(), dedupKey: `proof_uploaded:${crypto.randomUUID()}`,
        variables: { actor: 'Bob', amount: '75 USD', container: 'Family Rent' },
      };

      await notificationService.send(payload);
      await notificationService.send(payload); // retried request / double fire

      const { data } = await supabaseAdmin.from('notifications').select('type, body').eq('recipient_id', t.member1.id).eq('type', 'proof_uploaded');
      expect(data).toHaveLength(1);
      expect(data[0].body).toBe('Bob uploaded proof of payment for 75 USD in Family Rent');
      // everything the sender created for this event is the single proof_uploaded row
      const { data: forEvent } = await supabaseAdmin.from('notifications').select('type').eq('reference_id', payload.referenceId);
      expect(forEvent.map((n) => n.type)).toEqual(['proof_uploaded']);
    });

    it('a user-supplied value that looks like a placeholder is stored literally', async () => {
      const t = await seedMultiWorkspaceUser();
      await notificationService.send({
        type: 'proof_uploaded', workspaceId: t.ws1.id, recipientIds: [t.member1.id],
        referenceType: 'container', referenceId: crypto.randomUUID(), dedupKey: `proof_uploaded:${crypto.randomUUID()}`,
        variables: { actor: '{amount}', amount: '5 USD', container: '{actor}' },
      });

      const { data } = await supabaseAdmin.from('notifications').select('body').eq('recipient_id', t.member1.id).eq('type', 'proof_uploaded').single();
      expect(data.body).toBe('{amount} uploaded proof of payment for 5 USD in {actor}');
    });
  });
});
