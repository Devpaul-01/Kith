import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { test, expect } from './support/fixtures';
import { addMember, call, createEvent, createTask, createWorkspace, recordContribution } from './support/api';
import { sql, sqlValue } from './support/env';
import {
  conversations, openAssistant, problem, proposal, replies, savedMessages, say, userMessages, watchChat,
} from './support/assistant';

async function expectNoSeriousViolations(page: Page, where: string) {
  const { violations } = await new AxeBuilder({ page }).include('[data-testid="assistant-page"]').analyze();
  const serious = violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  expect(serious.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`), where).toEqual([]);
}

const taskStatus = (id: string) => sqlValue(`select status from container_tasks where id = :'id';`, { id });
const containersNamed = (workspaceId: string, name: string) =>
  sql(`select id from containers where workspace_id = :'w' and name = :'n';`, { w: workspaceId, n: name }).length;

test.describe('Assistant: conversations', () => {
  test('a member opens it from the sidebar, uses a starter prompt, sees the steps and the reply', async ({ signIn }) => {
    const ws = await createWorkspace();
    const member = await addMember(ws);
    const event = await createEvent(ws, { participants: [ws.admin, member] });
    await createTask(ws, event.id, 'Book the caterer', member);
    const page = await signIn(member);
    const sent = watchChat(page);

    await page.getByRole('navigation').getByRole('link', { name: 'Assistant' }).click();
    await expect(page.getByTestId('assistant-empty')).toBeVisible();
    await expect(page.getByRole('button', { name: "Which members haven't contributed this cycle?" })).toHaveCount(0);
    await expectNoSeriousViolations(page, 'empty state');

    // A starter that needs the member's own details opens the composer instead of sending.
    await page.getByRole('button', { name: 'I paid … for …' }).click();
    await expect(page.getByLabel('Message the assistant')).toHaveValue('I paid ');
    await expect(page.getByLabel('Message the assistant')).toBeFocused();
    expect(sent).toHaveLength(0);
    await page.getByLabel('Message the assistant').fill('');

    // Steps are only shown while the reply is being written, so record them as they appear.
    await page.evaluate(() => {
      const seen: string[] = [];
      (window as unknown as { __activity: string[] }).__activity = seen;
      new MutationObserver(() => {
        const text = document.querySelector('[data-testid="assistant-activity"]')?.textContent;
        if (text && seen[seen.length - 1] !== text) seen.push(text);
      }).observe(document.body, { subtree: true, childList: true, characterData: true });
    });
    await page.getByRole('button', { name: 'How many tasks do I have open or overdue?' }).click();

    await expect(replies(page)).toContainText('Book the caterer (pending)');
    await expect(page).toHaveURL(/\/app\/assistant\/[0-9a-f-]{36}$/);
    const activity = await page.evaluate(() => (window as unknown as { __activity: string[] }).__activity);
    expect(activity.join(' | ')).toMatch(/task/i);
    await expect(page.getByTestId('assistant-history-item')).toHaveText(/How many tasks do I have open or overdue\?/);

    const [[id, title, turns]] = conversations(ws.id);
    expect([title, turns]).toEqual(['How many tasks do I have open or overdue?', '1']);
    expect(page.url()).toContain(id);
    expect(savedMessages(ws.id).map((m) => m[0])).toEqual(['user', 'assistant']);

    await page.reload();
    await expect(userMessages(page)).toHaveCount(1);
    await expect(replies(page)).toHaveCount(1);
    await expect(replies(page)).toContainText('Book the caterer (pending)');
    expect(sent).toHaveLength(1);
    expect(sent[0]).not.toHaveProperty('viewed_container_id');
  });

  test('a conversation is renamed and deleted', async ({ signIn }) => {
    const ws = await createWorkspace();
    const page = await signIn(ws.admin);
    await openAssistant(page);
    await say(page, 'Good morning');
    await expect(replies(page)).toContainText('Hello from the scripted test model.');

    await page.getByRole('button', { name: 'Options for Good morning' }).click();
    await page.getByRole('menuitem', { name: 'Rename' }).click();
    const field = page.getByRole('textbox', { name: 'Conversation title' });
    await field.fill('   ');
    await field.press('Enter');
    await expect(page.getByText('Enter a title.')).toBeVisible();
    await field.fill('Morning check-in');
    await field.press('Enter');
    await expect(page.getByRole('heading', { name: 'Morning check-in' })).toBeVisible();
    await expect.poll(() => conversations(ws.id)[0][1]).toBe('Morning check-in');

    await page.getByRole('button', { name: 'Options for Morning check-in' }).click();
    await page.getByRole('menuitem', { name: 'Delete' }).click();
    const dialog = page.getByRole('dialog', { name: 'Delete this conversation?' });
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    expect(conversations(ws.id)).toHaveLength(1);

    await page.getByRole('button', { name: 'Options for Morning check-in' }).click();
    await page.getByRole('menuitem', { name: 'Delete' }).click();
    await dialog.getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(page).toHaveURL(/\/app\/assistant$/);
    await expect(page.getByTestId('assistant-history-item')).toHaveCount(0);
    expect(conversations(ws.id)).toEqual([]);
    expect(savedMessages(ws.id)).toEqual([]);
  });

  test('a stopped reply is not saved, and Retry sends the same turn once', async ({ signIn }) => {
    const ws = await createWorkspace();
    const page = await signIn(ws.admin);
    await openAssistant(page);
    const sent = watchChat(page);

    await say(page, 'Please stream slowly');
    await expect(page.getByTestId('assistant-live-turn')).toContainText('Line 2 of a slow reply.');
    await page.getByRole('button', { name: 'Stop reply' }).click();

    await expect(problem(page)).toContainText("Stopped. This message wasn't saved.");
    await page.waitForTimeout(1500);
    expect(savedMessages(ws.id)).toEqual([]);

    await problem(page).getByRole('button', { name: 'Retry' }).click();
    await expect(replies(page)).toContainText('Line 30 of a slow reply.', { timeout: 30_000 });
    await expect(userMessages(page)).toHaveCount(1);
    await expect(problem(page)).toHaveCount(0);
    expect(sent).toHaveLength(2);
    expect(sent[1].client_turn_id).toBe(sent[0].client_turn_id);
    expect(savedMessages(ws.id).map((m) => m[0])).toEqual(['user', 'assistant']);
  });

  test('refreshing during a reply offers the message again without duplicating it', async ({ signIn }) => {
    const ws = await createWorkspace();
    const page = await signIn(ws.admin);
    await openAssistant(page);
    const sent = watchChat(page);

    await say(page, 'Please stream slowly');
    await expect(page.getByTestId('assistant-live-turn')).toContainText('Line 2 of a slow reply.');
    await page.reload();

    await expect(problem(page)).toContainText('Your last message may not have been sent.');
    await page.waitForTimeout(1500);
    await problem(page).getByRole('button', { name: 'Resend' }).click();
    await expect(replies(page)).toContainText('Line 30 of a slow reply.', { timeout: 30_000 });
    await expect(userMessages(page)).toHaveCount(1);
    expect(sent[1].client_turn_id).toBe(sent[0].client_turn_id);
    expect(savedMessages(ws.id).map((m) => m[0])).toEqual(['user', 'assistant']);
  });

  test('a model outage and an unusable model request are explained, and nothing is saved', async ({ signIn }) => {
    const ws = await createWorkspace();
    const page = await signIn(ws.admin);
    await openAssistant(page);

    await say(page, 'Simulate a provider outage');
    await expect(problem(page)).toContainText('The assistant is busy right now. Try again in a moment.', { timeout: 30_000 });
    await expect(problem(page).getByRole('button', { name: 'Retry' })).toBeVisible();
    await problem(page).getByRole('button', { name: 'Edit message' }).click();
    await expect(page.getByRole('textbox', { name: 'Message the assistant' })).toHaveValue('Simulate a provider outage');

    await say(page, 'Use a broken tool');
    await expect(problem(page)).toContainText("The assistant couldn't complete that. Try rephrasing.");
    await expect(problem(page)).not.toContainText('permission');
    expect(savedMessages(ws.id)).toEqual([]);
  });

  test('losing the connection is reported, and the message can be retried', async ({ signIn }) => {
    const ws = await createWorkspace();
    const page = await signIn(ws.admin);
    await openAssistant(page);

    await page.context().setOffline(true);
    await say(page, 'Good evening');
    await expect(problem(page)).toContainText("You're offline or the connection dropped.");
    await expect(problem(page).getByRole('button', { name: 'Retry' })).toBeDisabled();
    expect(savedMessages(ws.id)).toEqual([]);

    await page.context().setOffline(false);
    await problem(page).getByRole('button', { name: 'Retry' }).click();
    await expect(replies(page)).toContainText('Hello from the scripted test model.');
    expect(savedMessages(ws.id).map((m) => m[0])).toEqual(['user', 'assistant']);
  });

  test('text from the model cannot add HTML, images or script links to the page', async ({ signIn }) => {
    const ws = await createWorkspace();
    const page = await signIn(ws.admin);
    const outside: string[] = [];
    page.on('request', (r) => r.url().includes('evil.example') && outside.push(r.url()));
    await openAssistant(page);

    await say(page, 'show formatting');
    const reply = replies(page);
    await expect(reply.getByRole('table')).toContainText('5,000');
    await expect(reply.getByRole('link', { name: 'safe', exact: true })).toHaveAttribute('href', 'https://example.com/help');
    await expect(reply.getByRole('link', { name: 'safe', exact: true })).toHaveAttribute('rel', /noopener/);
    await expect(reply.getByRole('link')).toHaveCount(1);
    await expect(reply.locator('img, script')).toHaveCount(0);
    expect(await page.evaluate(() => (window as unknown as { __injected?: number }).__injected)).toBeUndefined();
    expect(outside).toEqual([]);
  });

  test('an expired access token is refreshed while sending, without losing the message', async ({ signIn }) => {
    const ws = await createWorkspace();
    const page = await signIn(ws.admin);
    await openAssistant(page);
    // The first send leaves the browser with an unusable token; the real server rejects it.
    let spoiled = false;
    await page.route('**/agent/chat', async (route) => {
      if (spoiled || route.request().method() !== 'POST') return route.continue();
      spoiled = true;
      await route.continue({ headers: { ...route.request().headers(), authorization: 'Bearer expired.invalid.token' } });
    });
    const statuses: number[] = [];
    page.on('response', (r) => r.request().method() === 'POST' && /agent\/chat$|auth\/refresh$/.test(r.url()) && statuses.push(r.status()));

    await say(page, 'Good morning');

    await expect(replies(page)).toContainText('Hello from the scripted test model.');
    expect(statuses).toEqual([401, 200, 200]);
    expect(savedMessages(ws.id).map((m) => m[0])).toEqual(['user', 'assistant']);
  });

  test('signing out leaves nothing of the conversation for the next person', async ({ signIn }) => {
    const ws = await createWorkspace();
    const member = await addMember(ws);
    const page = await signIn(ws.admin);
    await openAssistant(page);
    await say(page, 'Private note about the loan');
    await expect(replies(page)).toBeVisible();
    const [[id]] = conversations(ws.id);

    await page.getByRole('button', { name: 'Logout' }).click();
    await expect(page).toHaveURL(/\/login/);
    const stored = await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }));
    expect(stored).not.toContain('Private note');
    expect(stored).not.toContain(id);

    // Same tab, next person.
    await page.getByLabel('Email').fill(member.email);
    await page.getByLabel('Password', { exact: true }).fill(member.password);
    await page.getByRole('button', { name: /sign in|log in/i }).click();
    await expect(page).toHaveURL(/\/app\/dashboard/);
    await page.getByRole('navigation').getByRole('link', { name: 'Assistant' }).click();
    await expect(page.getByTestId('assistant-empty')).toBeVisible();
    await expect(page.getByText('Private note')).toHaveCount(0);
    await expect(page.getByTestId('assistant-history-item')).toHaveCount(0);

    await page.goto(`/app/assistant/${id}`);
    await expect(page.getByText('That conversation was deleted.')).toBeVisible();
    await expect(page.getByText('Private note')).toHaveCount(0);
    const read = await call('GET', `/v1/workspaces/${ws.id}/agent/conversations/${id}`, { token: member.token });
    expect(read.status).toBe(404);
  });

  test('there is no assistant on other pages beyond the sidebar link', async ({ signIn }) => {
    const ws = await createWorkspace();
    const event = await createEvent(ws);
    const page = await signIn(ws.admin);
    for (const path of [
      '/app/dashboard', '/app/containers', `/app/containers/${event.id}`,
      `/app/containers/${event.id}/ledger`, `/app/containers/${event.id}/tasks`,
    ]) {
      await page.goto(path);
      await expect(page.getByRole('navigation').getByRole('link', { name: 'Assistant' })).toBeVisible();
      await expect(page.locator('main').getByRole('heading').first()).toBeVisible();
      // The sidebar link is the one entry point there is meant to be.
      await expect(page.locator('[data-testid^="assistant-"]:not([data-testid="assistant-nav"])'), path).toHaveCount(0);
    }
  });
});

test.describe('Assistant: changes need approval', () => {
  test('an ambiguous request offers a choice, then a card, and approving it changes the record', async ({ signIn }) => {
    const ws = await createWorkspace();
    const event = await createEvent(ws);
    const order = await createTask(ws, event.id, 'Order chairs', ws.admin);
    const paint = await createTask(ws, event.id, 'Paint chairs', ws.admin);
    const page = await signIn(ws.admin);
    await openAssistant(page);
    const sent = watchChat(page);

    await say(page, 'Please complete the task "chairs"');
    const choices = page.getByTestId('assistant-selection').getByRole('radio');
    await expect(choices).toHaveCount(2);
    await choices.filter({ hasText: 'Paint chairs' }).click();

    await expect(proposal(page)).toHaveAttribute('data-status', 'pending');
    await expect(proposal(page)).toContainText('Paint chairs');
    expect(taskStatus(paint.id)).toBe('pending');
    await expectNoSeriousViolations(page, 'conversation with cards');

    await proposal(page).getByRole('button', { name: 'Approve' }).click();
    await expect(proposal(page)).toHaveAttribute('data-status', 'executed');
    await expect(proposal(page)).toContainText('Done.');
    expect(taskStatus(paint.id)).toBe('completed');
    expect(taskStatus(order.id)).toBe('pending');
    expect(sent).toHaveLength(2);
    expect(sent[1]).toHaveProperty('selected_task');
    expect(sent.some((body) => 'viewed_container_id' in body)).toBe(false);

    await page.reload();
    await expect(proposal(page)).toHaveAttribute('data-status', 'executed');
    await expect(proposal(page).getByRole('button', { name: 'Approve' })).toHaveCount(0);
  });

  test('rejecting a card changes nothing, and it stays rejected after a reload', async ({ signIn }) => {
    const ws = await createWorkspace();
    const page = await signIn(ws.admin);
    await openAssistant(page);

    await say(page, 'Please create an event "Picnic"');
    await expect(proposal(page)).toHaveAttribute('data-status', 'pending');
    await proposal(page).getByRole('button', { name: 'Reject' }).click();

    await expect(proposal(page)).toContainText('Rejected. Nothing was changed.');
    await page.reload();
    await expect(proposal(page)).toHaveAttribute('data-status', 'rejected');
    expect(containersNamed(ws.id, 'Picnic')).toBe(0);
  });

  test('approving a card can be done from the keyboard', async ({ signIn }) => {
    const ws = await createWorkspace();
    const page = await signIn(ws.admin);
    await openAssistant(page);
    const composer = page.getByRole('textbox', { name: 'Message the assistant' });
    await expect(composer).toBeFocused();

    await page.keyboard.type('Please create an event "Harvest Day"');
    await page.keyboard.press('Enter');
    await expect(proposal(page)).toHaveAttribute('data-status', 'pending');
    const approve = proposal(page).getByRole('button', { name: 'Approve' });
    for (let presses = 0; presses < 40 && !(await approve.evaluate((el) => el === document.activeElement)); presses += 1) {
      await page.keyboard.press('Shift+Tab');
    }
    await expect(approve).toBeFocused();
    await page.keyboard.press('Enter');

    await expect(proposal(page)).toHaveAttribute('data-status', 'executed');
    expect(containersNamed(ws.id, 'Harvest Day')).toBe(1);
  });

  test('a sensitive action also needs the word confirm typed exactly', async ({ signIn }) => {
    const ws = await createWorkspace();
    const event = await createEvent(ws);
    const entry = await recordContribution(ws, event.id, ws.admin, 6400);
    const raised = await call('POST', `/v1/workspaces/${ws.id}/containers/${event.id}/ledger/${entry.id}/dispute`, {
      token: ws.admin.token, body: { reason: 'The amount does not match the transfer' },
    });
    expect(raised.status).toBe(201);
    const dispute = () => sql(`select status from disputes where workspace_id = :'w';`, { w: ws.id });
    const page = await signIn(ws.admin);
    await openAssistant(page);

    await say(page, 'Please resolve the dispute "does not match"');
    // The server never picks a dispute to resolve on its own: the user taps it.
    const choice = page.getByTestId('assistant-selection').getByRole('radio');
    await expect(choice).toHaveCount(1);
    expect(dispute()).toEqual([['open']]);
    await choice.click();

    await expect(proposal(page)).toContainText('Sensitive action');
    await proposal(page).getByRole('button', { name: 'Approve, then confirm' }).click();
    await expect(proposal(page)).toHaveAttribute('data-status', 'awaiting_confirmation');
    const phrase = proposal(page).getByRole('textbox');
    const confirm = proposal(page).getByRole('button', { name: 'Confirm', exact: true });
    await expect(confirm).toBeDisabled();
    for (const wrong of ['Confirm', 'confirm ', 'yes']) {
      await phrase.fill(wrong);
      await expect(confirm, `"${wrong}"`).toBeDisabled();
      await phrase.press('Enter');
    }
    expect(dispute()).toEqual([['open']]);

    await phrase.fill('confirm');
    await confirm.click();
    await expect(proposal(page)).toHaveAttribute('data-status', 'executed');
    expect(dispute()).toEqual([['resolved']]);
    expect(sqlValue(`select status from ledger_entries where id = :'e';`, { e: entry.id })).not.toBe('disputed');
  });

  test('a member cannot get an admin action out of the assistant', async ({ signIn }) => {
    const ws = await createWorkspace();
    const member = await addMember(ws);
    const page = await signIn(member);
    await openAssistant(page);

    await say(page, 'Please create an event "Takeover"');

    await expect(problem(page)).toContainText("The assistant couldn't complete that. Try rephrasing.");
    await expect(proposal(page)).toHaveCount(0);
    expect(containersNamed(ws.id, 'Takeover')).toBe(0);
    expect(savedMessages(ws.id)).toEqual([]);
  });

  test("someone else cannot approve a member's card", async ({ signIn }) => {
    const ws = await createWorkspace();
    const member = await addMember(ws);
    const page = await signIn(ws.admin);
    await openAssistant(page);
    await say(page, 'Please create an event "Mine Only"');
    await expect(proposal(page)).toHaveAttribute('data-status', 'pending');
    const id = sqlValue(`select proposal->>'id' from agent_messages where workspace_id = :'w' and proposal is not null;`, { w: ws.id });
    expect(id).toBeTruthy();

    const attempt = await call('POST', `/v1/workspaces/${ws.id}/agent/proposals/${id}/approve`, { token: member.token, body: {} });

    expect([403, 404]).toContain(attempt.status);
    expect(containersNamed(ws.id, 'Mine Only')).toBe(0);
    await expect(proposal(page)).toHaveAttribute('data-status', 'pending');
  });
});

test.describe('Assistant: allowance use', () => {
  test('an admin sees who used the allowance and a member does not', async ({ signIn }) => {
    const ws = await createWorkspace();
    const member = await addMember(ws);
    const memberPage = await signIn(member);
    await openAssistant(memberPage);
    await say(memberPage, 'Good morning');
    await expect(replies(memberPage)).toHaveCount(1);
    await expect(memberPage.getByRole('button', { name: 'Assistant usage' })).toHaveCount(0);

    const adminPage = await signIn(ws.admin);
    await openAssistant(adminPage);
    await adminPage.getByRole('button', { name: 'Assistant usage' }).click();
    const panel = adminPage.getByTestId('assistant-usage-panel');
    await expect(panel).toContainText("of today's allowance used");
    await expect(panel.getByTestId('assistant-usage-member')).toHaveText(/Bola Member/);
    await expectNoSeriousViolations(adminPage, 'usage panel');
    await adminPage.keyboard.press('Escape');
    await expect(panel).toHaveCount(0);
  });
});

test.describe('Assistant: more admin actions', () => {
  test('an announcement shows its exact text and count, and is sent only after approval', async ({ signIn }) => {
    const ws = await createWorkspace();
    await addMember(ws);
    const page = await signIn(ws.admin);
    await openAssistant(page);
    const sent = () => sqlValue(`select count(*) from notifications where workspace_id = :'id' and type = 'admin_announcement';`, { id: ws.id });

    await say(page, 'Please announce "Sunday at 4pm"');

    await expect(proposal(page)).toContainText('Sunday at 4pm');
    await expect(proposal(page)).toContainText('2');
    expect(Number(sent())).toBe(0);
    await expectNoSeriousViolations(page, 'announcement card');
    await proposal(page).getByRole('button', { name: 'Approve' }).click();
    await expect(proposal(page)).toHaveAttribute('data-status', 'executed');
    expect(Number(sent())).toBe(2);
  });

  test('a deleted event is chosen from the list and restored', async ({ signIn }) => {
    const ws = await createWorkspace();
    const event = await createEvent(ws);
    await call('DELETE', `/v1/workspaces/${ws.id}/containers/${event.id}`, { token: ws.admin.token });
    const name = sqlValue(`select name from containers where id = :'id';`, { id: event.id });
    const page = await signIn(ws.admin);
    await openAssistant(page);

    await say(page, `Please restore the event "${name}"`);
    await page.getByTestId('assistant-selection').getByRole('radio').filter({ hasText: name }).click();
    await expect(proposal(page)).toHaveAttribute('data-status', 'pending');
    await proposal(page).getByRole('button', { name: 'Approve' }).click();

    await expect(proposal(page)).toHaveAttribute('data-status', 'executed');
    expect(sqlValue(`select coalesce(deleted_at::text, 'live') from containers where id = :'id';`, { id: event.id })).toBe('live');
  });
});

