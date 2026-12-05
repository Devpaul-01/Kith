/**
 * Helpers for the assistant tests. The model is the scripted stand-in (see
 * scripted-model.cjs); the browser, API, agent, database and Redis are real.
 */
import { expect, type Page } from '@playwright/test';
import { sql } from './env';

export interface ChatRequest {
  message?: string;
  conversation_id?: string;
  client_turn_id?: string;
  [field: string]: unknown;
}

/** Every body this page sends to the chat endpoint, in order. */
export function watchChat(page: Page): ChatRequest[] {
  const sent: ChatRequest[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().endsWith('/agent/chat')) sent.push(request.postDataJSON());
  });
  return sent;
}

export async function openAssistant(page: Page) {
  await page.goto('/app/assistant');
  await expect(page.getByTestId('assistant-page')).toBeVisible();
}

export async function say(page: Page, message: string) {
  await page.getByRole('textbox', { name: 'Message the assistant' }).fill(message);
  await page.getByRole('button', { name: 'Send message' }).click();
}

export const replies = (page: Page) => page.getByTestId('assistant-reply');
export const userMessages = (page: Page) => page.getByTestId('assistant-user-message');
export const proposal = (page: Page) => page.getByTestId('assistant-proposal');
export const problem = (page: Page) => page.getByTestId('assistant-turn-problem');

/** Saved conversations of a workspace: [id, title, saved turns]. */
export const conversations = (workspaceId: string) =>
  sql(`select id, title, turn_count from agent_conversations where workspace_id = :'w' order by created_at;`, { w: workspaceId });

/** Saved messages of a workspace, oldest first: [role, text, client_turn_id]. */
export const savedMessages = (workspaceId: string) =>
  sql(
    `select role, replace(coalesce(text, ''), E'\n', ' '), coalesce(client_turn_id::text, '')
       from agent_messages where workspace_id = :'w' order by seq;`,
    { w: workspaceId },
  );
