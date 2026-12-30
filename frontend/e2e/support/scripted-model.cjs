// TEST ONLY. Stands in for the Gemini model while the E2E suite runs, so the
// browser, API, agent, database and Redis can all be real without a model key.
//
// Load it into the backend with:
//   NODE_OPTIONS="--require <repo>/frontend/e2e/support/scripted-model.cjs"
//
// Only requests to Gemini are answered here: chat from fixed rules on the
// conversation, and transcription with a fixed sentence. It chooses tools; every
// tool then runs for real. It says nothing about how the live model behaves.
if (process.env.NODE_ENV === 'production') {
  throw new Error('The scripted model must never be loaded in production');
}

const GEMINI_CHAT_URL = 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions';
const GEMINI_TRANSCRIBE_URL = /generativelanguage\.googleapis\.com\/v1beta\/models\/[\w.-]+:generateContent$/;
/** What every recording "says". The audio itself is only checked to have arrived. */
const TRANSCRIPT = 'Who has not paid yet?';
const realFetch = globalThis.fetch;
const usage = { prompt_tokens: 50, completion_tokens: 8, total_tokens: 58 };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const text = (content, extra = {}) => ({ content, ...extra });
const call = (name, args = {}) => ({ tool: { name, args } });

const json = (value) => {
  try { return JSON.parse(value); } catch { return {}; }
};

/** The parts of this turn the rules need. */
function readTurn(messages) {
  const start = messages.map((m) => m.role).lastIndexOf('user');
  const turn = messages.slice(start + 1);
  const names = new Map(turn.flatMap((m) => (m.tool_calls || []).map((c) => [c.id, c.function.name])));
  const results = turn.filter((m) => m.role === 'tool').map((m) => ({ name: names.get(m.tool_call_id), data: json(m.content) }));
  const context = results.find((r) => r.name === 'get_my_context')?.data ?? {};
  const earlier = messages.slice(0, start).filter((m) => m.role === 'user').map((m) => m.content);
  return { said: messages[start].content, context, results: results.filter((r) => r.name !== 'get_my_context'), earlier };
}

/** The context result may nest the selection under `data`. */
const find = (context, key) => context[key] ?? context.data?.[key];
const unwrap = (data) => data?.data ?? data;
const quoted = (value) => /"([^"]+)"/.exec(value)?.[1];
const amountIn = (value) => /\b(\d[\d,]*(?:\.\d+)?)\b/.exec(value)?.[1]?.replace(/,/g, '');

function decide(messages) {
  const { said, context, results, earlier } = readTurn(messages);
  const intent = [...earlier, said].reverse().find((m) => m !== 'That one.') ?? said;
  const lower = intent.toLowerCase();
  const last = results[results.length - 1];

  // Behaviour switches used by the failure tests.
  if (/provider outage/.test(lower)) return { status: 503 };
  if (/broken tool/.test(lower)) return call('delete_everything');
  if (/stream slowly/.test(lower)) {
    return text(`${Array.from({ length: 30 }, (_, i) => `Line ${i + 1} of a slow reply.`).join('\n')}\n`, { delay: 350 });
  }
  // Token-sized pieces, like a live model, for the streaming presentation tests.
  if (/long answer/.test(lower)) return text(LONG_ANSWER, { delay: 18, tokens: true });
  if (/fail midway/.test(lower)) {
    return text('Here is the start of a reply that will not finish.\n\nThe connection to the model drops after this', { delay: 120, tokens: true, breakAfter: true });
  }
  if (/plan a detailed event/.test(lower)) {
    return call('create_container', {
      name: quoted(intent) ?? 'Detailed event',
      subtitle: 'Saturday lunch and evening programme at the family house in Ibadan',
      description: 'Lunch for about sixty guests, a short thanksgiving service, photographs with each branch of the family, '
        + 'and a dinner for close relatives. Contributions cover catering, chairs, canopies and the photographer. '
        + 'Each household should confirm numbers by the end of the month so the caterer can be booked.',
      event_date: '2027-03-20',
      enable_money: true,
      enable_tasks: true,
    });
  }
  if (/show formatting/.test(lower)) {
    return text([
      '## Summary', '', '- **First** item', '- Second item', '', '| Member | Amount |', '|---|---|', '| Ada | 5,000 |', '',
      '```', 'const total = 5000;', '```', '',
      '<img src="https://evil.example/pixel.png" onerror="window.__injected=1">', '<script>window.__injected=1</script>', '',
      '![tracker](https://evil.example/t.png) [unsafe](javascript:window.__injected=1) [safe](https://example.com/help)', '',
    ].join('\n'));
  }

  // A target chosen on a card, or resolved by the server, in this turn.
  const resolved = last?.name === 'select_target' ? unwrap(last.data) : null;
  const resolvedTool = resolved?.status === 'target_selected' ? resolved.tool : null;
  const has = (key, tool) => resolvedTool === tool || (said === 'That one.' && find(context, key));

  if (has('selected_task', 'update_task')) return call('update_task', { status: 'completed', completion_note: 'Done, via the assistant' });
  if (has('selected_task_confirmation', 'admin_confirm_task')) return call('admin_confirm_task');
  if (has('selected_dispute_entry', 'raise_dispute')) return call('raise_dispute', { reason: 'This contribution was recorded twice by mistake' });
  if (has('selected_dispute_resolution', 'resolve_dispute')) return call('resolve_dispute', { resolution_note: 'Checked against the bank statement and settled' });
  if (has('selected_ledger_entry', 'confirm_ledger_entry')) return call('confirm_ledger_entry');
  if (has('selected_container_archive', 'archive_container')) return call('archive_container');
  if (has('selected_ledger_container', 'create_ledger_entry')) {
    const currency = JSON.stringify(context).match(/"base_currency":"([A-Z]{3})"/)?.[1] ?? 'USD';
    return call('create_ledger_entry', { original_amount: amountIn(intent), original_currency: currency, note: 'Recorded via the assistant' });
  }
  // The shared reviewed actions all arrive as selected_action.
  if (resolvedTool === 'restore_container' || (said === 'That one.' && find(context, 'selected_action')?.tool === 'restore_container')) {
    return call('restore_container');
  }
  if (resolvedTool === 'confirm_pending_payments' || (said === 'That one.' && find(context, 'selected_action')?.tool === 'confirm_pending_payments')) {
    return call('confirm_pending_payments');
  }
  if (resolved) return text(`I couldn't pick that out (${resolved.status}). Which one do you mean?\n`);

  const target = (purpose) => call('select_target', { purpose, ...(quoted(intent) ? { query: quoted(intent) } : {}) });
  if (!last) {
    if (/needs my attention/.test(lower)) return call('get_attention_items');
    if (/confirm the pending payments/.test(lower)) return target('confirm_pending_payments');
    if (/mark all my notifications/.test(lower)) return call('mark_all_notifications_read');
    if (/announce/.test(lower)) return call('announce_to_workspace', { title: 'Family meeting', body: quoted(intent) ?? 'See you there' });
    if (/restore the event/.test(lower)) return target('restore_container');
    if (/add a milestone/.test(lower)) return call('create_milestone', { title: quoted(intent) ?? 'Milestone', milestone_date: '2026-03-01' });
    if (/create an event/.test(lower)) return call('create_container', { name: quoted(intent) ?? 'Assistant event' });
    if (/complete the task/.test(lower)) return target('update_task');
    if (/resolve the dispute/.test(lower)) return target('resolve_dispute');
    if (/dispute my contribution/.test(lower)) return call('select_target', { purpose: 'raise_dispute', query: amountIn(intent) });
    if (/confirm the contribution/.test(lower)) return call('select_target', { purpose: 'confirm_ledger_entry', query: amountIn(intent) });
    if (/record my contribution/.test(lower)) return target('create_ledger_entry');
    if (/tasks/.test(lower)) return call('list_containers', {});
    return text('Hello from the scripted test model.\n');
  }

  if (last.name === 'get_attention_items') {
    const found = unwrap(last.data) ?? {};
    return text(`Payments waiting: ${found.payments_awaiting_confirmation?.count}. Overdue tasks: ${found.overdue_tasks?.count}.\n`);
  }
  if (last.name === 'list_containers') {
    const containers = unwrap(last.data)?.containers ?? [];
    if (containers.length === 0) return text('There are no events or pools yet.\n');
    return call('list_tasks', { container_id: containers[0].id });
  }
  if (last.name === 'list_tasks') {
    const tasks = unwrap(last.data)?.tasks ?? [];
    return text(tasks.length
      ? `You have ${tasks.length} task(s):\n\n${tasks.map((t) => `- ${t.title} (${t.status})`).join('\n')}\n`
      : 'You have no tasks there.\n');
  }
  return text('Done.\n');
}

const LONG_ANSWER = [
  '## Contributions this month', '',
  'Here is where things stand for **Grandma\'s 80th**. Most households have contributed, and two payments are still waiting for an admin to confirm them.', '',
  '### What has been received', '',
  '1. **Adebayo household** sent ₦120,000 by bank transfer on 3 March.',
  '2. **Okafor household** sent ₦85,000 in two parts:',
  '   - ₦50,000 on 4 March',
  '   - ₦35,000 on 9 March',
  '3. **Bola** recorded ₦40,000 in cash, which is still `pending` confirmation.', '',
  '| Household | Pledged | Paid | Outstanding |', '|---|---:|---:|---:|',
  '| Adebayo | ₦120,000 | ₦120,000 | ₦0 |', '| Okafor | ₦100,000 | ₦85,000 | ₦15,000 |',
  '| Bola | ₦60,000 | ₦40,000 | ₦20,000 |', '| Chukwu | ₦80,000 | ₦0 | ₦80,000 |', '',
  '> The Chukwu household said they will pay after the end of the month, so that one is expected rather than late.', '',
  'If you want to send the payment details again, this is the shared note people have been using:', '',
  '```', 'Account name: Kith Family Pool', 'Reference: GRANDMA80-<your household name>-MARCH-2027-CONTRIBUTION-FOR-CATERING-AND-CHAIRS', '```', '',
  'The full record is at https://kith.example.com/app/workspaces/family/containers/grandma-80th/ledger?filter=pending&sort=newest&view=detailed, and the [contribution guide](https://example.com/help/contributions) explains how confirmations work.', '',
  'Want me to remind the two households with outstanding balances?', '',
].join('\n');

const chunk = (delta, finish = null) => ({ choices: [{ index: 0, delta, finish_reason: finish }] });

/** Word-sized pieces with their trailing space, the way a live model streams. */
const tokensOf = (content) => content.match(/\S+\s*|\s+/g) ?? [];

function respond(decision, streaming, signal) {
  if (decision.status) return new Response('{}', { status: decision.status, headers: { 'Content-Type': 'application/json' } });
  const toolCalls = decision.tool ? [{
    id: `call_${Date.now()}_${Math.floor(Math.random() * 1e6)}`, type: 'function',
    function: { name: decision.tool.name, arguments: JSON.stringify(decision.tool.args) },
  }] : undefined;
  const finish = toolCalls ? 'tool_calls' : 'stop';
  if (!streaming) {
    return new Response(JSON.stringify({
      choices: [{ index: 0, finish_reason: finish, message: { role: 'assistant', content: decision.content ?? null, ...(toolCalls ? { tool_calls: toolCalls } : {}) } }],
      usage,
    }), { headers: { 'Content-Type': 'application/json' } });
  }
  const pieces = toolCalls
    ? [chunk({ role: 'assistant', tool_calls: toolCalls.map((c, index) => ({ index, ...c })) })]
    : (decision.tokens ? tokensOf(decision.content) : decision.content.split(/(?<=\n)/))
      .map((line, i) => chunk({ ...(i ? {} : { role: 'assistant' }), content: line }));
  const events = [...pieces, { ...chunk({}, finish), usage }, '[DONE]'];
  const encoder = new TextEncoder();
  let next = 0;
  return new Response(new ReadableStream({
    async pull(controller) {
      if (signal?.aborted || next >= events.length) { controller.close(); return; }
      if (decision.delay) await sleep(decision.delay);
      // The upstream connection drops part way through the reply.
      if (decision.breakAfter && next === pieces.length) { controller.error(new Error('upstream connection reset')); return; }
      const event = events[next];
      next += 1;
      controller.enqueue(encoder.encode(`data: ${typeof event === 'string' ? event : JSON.stringify(event)}\n\n`));
    },
  }), { headers: { 'Content-Type': 'text/event-stream' } });
}

function transcription(init) {
  const audio = JSON.parse(init.body).contents[0].parts[1].inline_data;
  if (!audio.data) return new Response('{}', { status: 400 });
  return new Response(JSON.stringify({
    candidates: [{ content: { parts: [{ text: TRANSCRIPT }] } }],
    usageMetadata: { promptTokenCount: 90, totalTokenCount: 98 },
  }), { headers: { 'Content-Type': 'application/json' } });
}

globalThis.fetch = async function fetchWithScriptedModel(input, init) {
  if (GEMINI_TRANSCRIBE_URL.test(String(input?.url ?? input))) {
    await sleep(300);
    return transcription(init);
  }
  if (String(input?.url ?? input) !== GEMINI_CHAT_URL) return realFetch(input, init);
  const body = JSON.parse(init.body);
  // A short think, so the working state is visible in the browser.
  await sleep(120);
  const decision = decide(body.messages);
  if (process.env.E2E_MODEL_LOG) {
    require('node:fs').appendFileSync(process.env.E2E_MODEL_LOG,
      `${JSON.stringify({ said: body.messages.filter((m) => m.role === 'user').pop()?.content, offered: (body.tools || []).map((t) => t.function.name), decided: decision.tool?.name ?? decision.status ?? 'text' })}\n`);
  }
  return respond(decision, body.stream, init.signal);
};

process.stderr.write('[TEST] Scripted model loaded: Gemini requests are answered locally.\n');
