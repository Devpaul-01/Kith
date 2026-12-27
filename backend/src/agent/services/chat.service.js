const { assertAgentContext } = require('./context.service');
const { ValidationError } = require('../../utils/errors');
const { chatInputSchema } = require('../validators/read-turn.validator');
const { runReadTurn, runReadTurnWithHistory } = require('./read-loop.service');
const { runConversationTurn } = require('./conversation.service');
const { createAgentProvider } = require('../providers');
const { createAgentBudget } = require('./usage.service');
const { markAllNotificationsReadDefinition } = require('./notification-proposal.service');
const { updateMyProfileDefinition } = require('./profile-proposal.service');
const { createContainerDefinition } = require('./container-creation-proposal.service');
const { createMemberDefinition } = require('./member-creation-proposal.service');
const { createProposal, getProposalReceipts } = require('./proposal.service');
const reviewedActions = require('./action-proposal.service');
const { byName: actionsByName } = require('../actions');
const { resolveTarget } = require('./target-resolution.service');
const { getDefinition } = require('./proposal-registry.service');
const { extractProposalReferences } = require('./proposal-history.service');
const { SELECTIONS, loadSelections, selectionFor, readSelection } = require('./selection-registry.service');

/** Compose the read loop with server-owned provider configuration per turn. */
async function runChatTurn({ data, context, onEvent, signal, actorCtx } = {}) {
  assertAgentContext(context);
  const input = chatInputSchema.safeParse(data);
  if (!input.success) throw new ValidationError('Invalid agent message', null, input.error.issues);
  // Freeze identity before awaiting Redis, not only when the model loop starts.
  const actorContext = Object.freeze({
    userId: context.userId, requestId: context.requestId,
    member: Object.freeze({ ...context.member }), workspace: Object.freeze({ ...context.workspace }),
  });
  // Initialize lazily: an unconfigured provider must not prevent API startup.
  const budget = createAgentBudget(actorContext);
  const provider = createAgentProvider({ budget });
  const turnData = { message: input.data.message };
  // Selection is explicit client input, validated through domain services. It
  // is scoped to this request and never restored from conversation history.
  async function buildProposalSupport() {
    const loaded = await loadSelections({ context: actorContext, input: input.data });
    const targeted = SELECTIONS.filter((selection) => selection.definition && readSelection(loaded, selection))
      .map((selection) => selection.definition);
    const [notificationTools, otherTools] = [targeted.slice(0, loaded.selection ? 1 : 0), targeted.slice(loaded.selection ? 1 : 0)];
    return {
      definitions: Object.freeze([
        ...notificationTools,
        markAllNotificationsReadDefinition,
        updateMyProfileDefinition,
        ...otherTools,
        createContainerDefinition,
        createMemberDefinition,
        // An action with no target to pick is always offered; the others only once one is selected.
        ...reviewedActions.definitions.filter((definition) => !actionsByName.get(definition.name).ids
          || loaded.actionSelection?.tool === definition.name),
      ].filter((definition) => definition.minRole === 'member'
        || (definition.minRole === 'admin' && actorContext.member.role === 'admin'))),
      ...loaded,
      resolveTarget: ({ purpose, query, member_query: memberQuery }) => resolveTarget({ context: actorContext, purpose, query, memberQuery }),
      create: ({ name, args, turnId, selection: resolved }) => createProposal({
        context: actorContext, tool: name,
        selection: resolved !== undefined ? resolved : selectionOf(loaded, name),
        args, turnId, actorCtx, signal,
        // Every sensitive (tier 4) action records the conversation it came from in its audit trail.
        ...(getDefinition(name)?.tier === 4 ? { conversationId: proposalConversationId } : {}),
      }),
    };
  }
  function selectionOf(loaded, name) {
    if ([createContainerDefinition.name, createMemberDefinition.name].includes(name)) return undefined;
    if (actionsByName.has(name)) return loaded.actionSelection?.tool === name ? loaded.actionSelection : undefined;
    // Tools without a target of their own are given the selected notification, if any.
    return selectionFor(loaded, name) ?? loaded.selection;
  }
  let proposalConversationId = null;
  const loadActionReceipts = ({ history }) => getProposalReceipts({
    context: actorContext, proposals: extractProposalReferences(history), signal,
  });
  let proposalSupport;
  const prepareProposalSupport = async () => { proposalSupport = await buildProposalSupport(); };
  // A retry of a saved turn must replay it even if its selection no longer
  // resolves, so a retryable turn checks selections only once it is admitted.
  const deferSelections = input.data.conversation_id !== undefined && input.data.client_turn_id !== undefined;
  if (!deferSelections) await prepareProposalSupport();
  if (input.data.conversation_id === undefined) {
    return runReadTurn({ data: turnData, context: actorContext, provider, onEvent, signal, proposalSupport, loadActionReceipts });
  }
  const selectionInput = Object.fromEntries(Object.entries(input.data)
    .filter(([key, value]) => key.startsWith('selected_') && value !== undefined));
  return runConversationTurn({
    context: actorContext, conversationId: input.data.conversation_id,
    clientTurnId: input.data.client_turn_id, message: input.data.message, selectionInput,
    onEvent, signal,
    ...(deferSelections ? { resolveSelections: prepareProposalSupport } : {}),
    runTurn: ({ history, conversationId, turnId }) => {
      proposalConversationId = conversationId;
      return runReadTurnWithHistory({ data: turnData, context: actorContext, provider, history, onEvent, signal, proposalSupport, loadActionReceipts, turnId });
    },
  });
}

module.exports = { runChatTurn };
