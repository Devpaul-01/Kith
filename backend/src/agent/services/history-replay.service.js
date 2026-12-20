/**
 * What the model is shown of earlier turns.
 *
 * The saved conversation keeps every tool exchange in full (receipts and the
 * display history read it), but the model is told earlier results are not
 * current facts and must be re-read, so resending them every model call only
 * costs tokens. For replay, older turns keep what the person said, what the
 * assistant answered, which lookups were made, and any proposal or target
 * exchange; other tool results are replaced by a stub, and the per-turn
 * get_my_context read is dropped (it is run again every turn and carries that
 * turn's selections). The most recent turn is replayed whole so a direct
 * follow-up still sees what was just read.
 *
 * Pure: the saved turns are never changed.
 */
const STUB_RESULT = JSON.stringify({ kind: 'untrusted_tool_result', data: 'omitted' });

function compactTurn(turn, keepFull) {
  const out = [turn[0]];
  let index = 1;
  while (index < turn.length - 1) {
    const assistant = turn[index++];
    const results = assistant.tool_calls.map(() => turn[index++]);
    const names = assistant.tool_calls.map((call) => call.function.name);
    if (names.length === 1 && names[0] === 'get_my_context') continue;
    out.push(assistant);
    const whole = names.some((name) => keepFull.has(name));
    for (const result of results) out.push(whole ? result : { ...result, content: STUB_RESULT });
  }
  out.push(turn.at(-1));
  return out;
}

function compactTurnsForReplay(turns, { keepFull }) {
  return turns.map((turn, index) => (index === turns.length - 1 ? turn : compactTurn(turn, keepFull)));
}

module.exports = { compactTurnsForReplay, STUB_RESULT };
