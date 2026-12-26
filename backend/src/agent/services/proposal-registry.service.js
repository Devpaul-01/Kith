const { AppError } = require('../../utils/errors');
const notification = require('./notification-proposal.service');
const profile = require('./profile-proposal.service');
const contact = require('./contact-proposal.service');
const task = require('./task-proposal.service');
const taskConfirmation = require('./task-confirmation-proposal.service');
const taskCreation = require('./task-creation-proposal.service');
const disputeRaise = require('./dispute-raise-proposal.service');
const disputeResolve = require('./dispute-resolve-proposal.service');
const disputeNote = require('./dispute-note-proposal.service');
const containerArchive = require('./container-archive-proposal.service');
const containerUpdate = require('./container-update-proposal.service');
const memberUpdate = require('./member-update-proposal.service');
const participantBatch = require('./participant-batch-proposal.service');
const participantUpdate = require('./participant-update-proposal.service');
const participantTarget = require('./participant-target-proposal.service');
const cycleOverride = require('./cycle-override-proposal.service');
const taskStatusOverride = require('./task-status-override-proposal.service');
const containerCompletion = require('./container-completion-proposal.service');
const containerDeletion = require('./container-deletion-proposal.service');
const participantRemoval = require('./participant-removal-proposal.service');
const memberDeletion = require('./member-deletion-proposal.service');
const taskDeletion = require('./task-deletion-proposal.service');
const milestoneDeletion = require('./milestone-deletion-proposal.service');
const taskReassign = require('./task-reassign-proposal.service');
const taskBulkCreation = require('./task-bulk-creation-proposal.service');
const ledger = require('./ledger-proposal.service');
const ledgerConfirmation = require('./ledger-confirmation-proposal.service');
const ledgerCorrection = require('./ledger-correction-proposal.service');
const ledgerDeletion = require('./ledger-deletion-proposal.service');
const ledgerProofDeletion = require('./ledger-proof-deletion-proposal.service');
const groupProposals = require('./group-proposal.service');
const inviteProposals = require('./invite-proposal.service');
const groupDeletion = require('./group-deletion-proposal.service');
const ledgerOnBehalf = require('./ledger-on-behalf-proposal.service');
const inviteCreation = require('./invite-creation-proposal.service');
const containerCreation = require('./container-creation-proposal.service');
const memberCreation = require('./member-creation-proposal.service');
const participantAddition = require('./participant-addition-proposal.service');
const reviewedActions = require('./action-proposal.service');

const domains = Object.freeze([notification, profile, contact, task, taskConfirmation, taskCreation, disputeRaise, disputeResolve, disputeNote, containerArchive, containerUpdate, taskReassign, taskBulkCreation, ledger, ledgerConfirmation, ledgerCorrection, ledgerDeletion, ledgerProofDeletion, groupProposals, inviteProposals, groupDeletion, ledgerOnBehalf, inviteCreation, containerCreation, memberCreation, participantAddition, memberUpdate, participantBatch, participantUpdate, participantTarget, cycleOverride, taskStatusOverride, containerCompletion, containerDeletion, participantRemoval, memberDeletion, taskDeletion, milestoneDeletion, reviewedActions]);
const definitions = Object.freeze(domains.flatMap((domain) => domain.definitions));
const entries = new Map();
for (const domain of domains) {
  for (const definition of domain.definitions) {
    if (entries.has(definition.name)) {
      throw new AppError(`Duplicate proposal tool: ${definition.name}`, 500, 'AGENT_CONFIGURATION_ERROR');
    }
    entries.set(definition.name, Object.freeze({ definition, domain }));
  }
}

function getDefinition(name) {
  return entries.get(name)?.definition;
}

function getDomain(name) {
  return entries.get(name)?.domain;
}

module.exports = { definitions, getDefinition, getDomain };
