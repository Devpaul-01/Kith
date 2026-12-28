import { execFileSync } from 'node:child_process';
import { test, expect } from './support/fixtures';
import { addMember, createEvent, createWorkspace, recordContribution } from './support/api';
import { sql, sqlValue } from './support/env';
import { openAssistant, proposal, replies, say, watchChat } from './support/assistant';

const redis = (...args: string[]) => execFileSync('redis-cli',
  ['-u', process.env.E2E_REDIS_URL || 'redis://127.0.0.1:6379', ...args], { encoding: 'utf8' }).trim();
const statuses = (containerId: string) =>
  sql(`select status from ledger_entries where container_id = :'c' order by status;`, { c: containerId }).map((row) => row[0]);

test.describe('Assistant: follow-up features', () => {
  test('an admin asks what needs attention from the starter prompt; a member is not offered it', async ({ signIn }) => {
    const ws = await createWorkspace();
    const member = await addMember(ws);
    const event = await createEvent(ws, { participants: [ws.admin, member] });
    await recordContribution(ws, event.id, member, 500);

    const page = await signIn(ws.admin);
    await openAssistant(page);
    await page.getByRole('button', { name: 'What needs my attention?' }).click();
    await expect(replies(page)).toContainText('Payments waiting: 1. Overdue tasks: 0.');

    const other = await signIn(member);
    await openAssistant(other);
    await expect(other.getByTestId('assistant-empty')).toBeVisible();
    await expect(other.getByRole('button', { name: 'What needs my attention?' })).toHaveCount(0);
  });

  test('pending payments are confirmed together only after the typed word, and stay confirmed', async ({ signIn }) => {
    const ws = await createWorkspace();
    const bola = await addMember(ws, 'Bola Member');
    const chi = await addMember(ws, 'Chi Member');
    const event = await createEvent(ws, { participants: [ws.admin, bola, chi] });
    await recordContribution(ws, event.id, bola, 500);
    await recordContribution(ws, event.id, chi, 750);
    const page = await signIn(ws.admin);
    await openAssistant(page);

    await say(page, `Please confirm the pending payments in "${event.name}"`);
    await page.getByTestId('assistant-selection').getByRole('radio').filter({ hasText: event.name }).click();
    await expect(proposal(page)).toContainText('Bola Member');
    await expect(proposal(page)).toContainText('Chi Member');
    await expect(proposal(page)).toContainText('no proof');
    await expect(proposal(page)).toContainText('1,250');

    await proposal(page).getByRole('button', { name: 'Approve, then confirm' }).click();
    await expect(proposal(page)).toHaveAttribute('data-status', 'awaiting_confirmation');
    expect(statuses(event.id)).toEqual(['pending', 'pending']);
    await proposal(page).getByRole('textbox').fill('confirm');
    await proposal(page).getByRole('button', { name: 'Confirm', exact: true }).click();

    await expect(proposal(page)).toHaveAttribute('data-status', 'executed');
    await expect(proposal(page)).toContainText('Done.');
    expect(statuses(event.id)).toEqual(['confirmed', 'confirmed']);
    await page.reload();
    await expect(proposal(page)).toHaveAttribute('data-status', 'executed');
  });

  test('after an event is created the next steps start a message without sending it', async ({ signIn }) => {
    const ws = await createWorkspace();
    const page = await signIn(ws.admin);
    const sent = watchChat(page);
    await openAssistant(page);
    await say(page, 'Please create an event "Retreat"');
    await proposal(page).getByRole('button', { name: 'Approve' }).click();
    await expect(proposal(page)).toHaveAttribute('data-status', 'executed');

    await proposal(page).getByRole('button', { name: 'Add participants' }).click();
    const composer = page.getByRole('textbox', { name: 'Message the assistant' });
    await expect(composer).toHaveValue('Add these participants to "Retreat": ');
    await expect(composer).toBeFocused();
    expect(sent).toHaveLength(1);
  });

  test('a card whose outcome was never recorded is checked and shows done, without creating twice', async ({ signIn }) => {
    const ws = await createWorkspace();
    const page = await signIn(ws.admin);
    await openAssistant(page);
    await say(page, 'Please create an event "Harvest"');
    await proposal(page).getByRole('button', { name: 'Approve' }).click();
    await expect(proposal(page)).toHaveAttribute('data-status', 'executed');

    // Put the card back as if the server stopped after the write, before recording it.
    const id = sqlValue(`select id from containers where workspace_id = :'w' and name = 'Harvest';`, { w: ws.id });
    const key = redis('--scan', '--pattern', `*${id}*`).split('\n').filter((k) => k.includes('proposal'))[0];
    const record = JSON.parse(redis('GET', key));
    delete record.result;
    redis('SET', key, JSON.stringify({ ...record, state: 'executing' }), 'KEEPTTL');

    const checked = page.waitForResponse((r) => r.url().endsWith(`/proposals/${id}/check`));
    await page.reload();
    expect((await checked).status()).toBe(200);
    await expect(proposal(page)).toHaveAttribute('data-status', 'executed');
    expect(sql(`select id from containers where workspace_id = :'w' and name = 'Harvest';`, { w: ws.id })).toHaveLength(1);
  });

  test('a conversation with damaged saved history carries on', async ({ signIn }) => {
    const ws = await createWorkspace();
    const page = await signIn(ws.admin);
    await openAssistant(page);
    await say(page, 'Good morning');
    await expect(replies(page)).toHaveCount(1);
    sql(`update agent_conversations set model_history = '[[{"role":"nonsense"}]]'::jsonb where workspace_id = :'w';`, { w: ws.id });

    await say(page, 'Good afternoon');
    await expect(replies(page)).toHaveCount(2);
    await expect(page.getByTestId('assistant-turn-problem')).toHaveCount(0);
  });
});
