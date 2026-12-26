// F-05 against the real database. The real ledger service and notification sender run; only the
// storage byte-check is stubbed (Supabase Storage is not part of this stack), so this proves the
// notification behaviour of confirmProof end to end through Postgres.
jest.mock('../../../src/services/storage.service', () => ({
  ...jest.requireActual('../../../src/services/storage.service'),
  verifyUploadedFile: jest.fn().mockResolvedValue(true),
}));

const { supabaseAdmin } = require('../../../src/config/supabase');
const ledgerService = require('../../../src/services/ledger.service');
const { seedWorkspaceWithAdmin, seedAdditionalMember, seedContainerWithParticipants, seedLedgerEntry, cleanupWorkspace } = require('../../helpers/dbHelper');

describe('confirmProof notifications (real database)', () => {
  let ws; let admin; let contributor; let container; let entry;

  beforeAll(async () => {
    const seeded = await seedWorkspaceWithAdmin(supabaseAdmin);
    ws = seeded.workspace; admin = seeded.member;
    contributor = (await seedAdditionalMember(supabaseAdmin, ws.id)).member;
    ({ container } = await seedContainerWithParticipants(supabaseAdmin, {
      workspaceId: ws.id, createdBy: admin.id, containerOverrides: { name: 'Family Rent' },
    }));
    entry = await seedLedgerEntry(supabaseAdmin, {
      workspace_id: ws.id, container_id: container.id, recorded_by: contributor.id,
      contributor_id: contributor.id, original_amount: 75, original_currency: 'USD', status: 'pending',
    });
  });
  afterAll(async () => { await cleanupWorkspace(supabaseAdmin, ws.id).catch(() => {}); });

  const proof = (n) => ({ file_path: `workspaces/${ws.id}/proofs/${entry.id}/proof-${n}.png`, name: `proof-${n}.png`, size: 70, mime_type: 'image/png' });
  const confirm = (n) => ledgerService.confirmProof({
    workspaceId: ws.id, containerId: container.id, entryId: entry.id, isAdmin: false, callerId: contributor.id,
    filePayload: proof(n), actorDisplayName: 'Tunde',
  });
  const adminNotifs = async () => (await supabaseAdmin.from('notifications').select('type, title, body, reference_type, reference_id').eq('recipient_id', admin.id)).data;

  it('notifies the admin with type proof_uploaded, the real amount and the container NAME (not its UUID)', async () => {
    await confirm(1);

    const rows = await adminNotifs();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      type: 'proof_uploaded', reference_type: 'container', reference_id: container.id,
      body: 'Tunde uploaded proof of payment for 75 USD in Family Rent',
    });
    expect(rows[0].body).not.toContain(container.id);
    expect(rows.map((r) => r.type)).not.toContain('contribution_submitted');
  });

  it('a second proof on the same entry (status already proof_uploaded) does not notify again', async () => {
    await confirm(2);

    expect(await adminNotifs()).toHaveLength(1);
    const { data } = await supabaseAdmin.from('ledger_entries').select('proofs').eq('id', entry.id).single();
    expect(data.proofs).toHaveLength(2);
  });

  it('the contributor is not notified about their own proof', async () => {
    const { data } = await supabaseAdmin.from('notifications').select('id').eq('recipient_id', contributor.id);
    expect(data).toHaveLength(0);
  });
});
