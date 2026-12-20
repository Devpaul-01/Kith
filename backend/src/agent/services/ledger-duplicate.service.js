const { BusinessRuleError } = require('../../utils/errors');

/**
 * The ledger refuses a second, separate recording of the same amount for the same member and
 * container within ten minutes, and the agent can never override that. Asking at proposal time
 * keeps the user from approving a card that is certain to fail, and from believing a re-asked
 * payment was recorded twice. The domain check still runs at approval, so a race is still caught.
 */
async function assertNoRecentDuplicate({ containerId, contributorId, amount, own }) {
  const ledger = require('../../services/ledger.service');
  try {
    await ledger.assertNoRecentDuplicate({ containerId, contributorId, amount });
  } catch (err) {
    if (err.code !== 'CONFLICT') throw err;
    throw new BusinessRuleError(own
      ? 'You already submitted this amount to this container in the last 10 minutes, so no new request was prepared. If it is a separate payment, try again in a few minutes.'
      : 'This amount was already recorded for this member and container in the last 10 minutes, so no new request was prepared. If it is a separate payment, try again in a few minutes.');
  }
}

module.exports = { assertNoRecentDuplicate };
