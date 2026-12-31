// Every write tool, end to end: chat -> (picker) -> card -> approve (-> typed
// confirmation) -> read the database. A tool passes only if the row changed the
// way the card said it would.
const fs = require('fs');
const path = require('path');
const { getTestApp } = require('../helpers/testApp');
const { auditHarness } = require('./world');
const { CASES } = require('./cases');

describe('write tool sweep', () => {
  const h = auditHarness(getTestApp());
  const results = [];
  afterAll(() => {
    fs.writeFileSync(process.env.SWEEP_OUT || path.join(__dirname, '.write-sweep.json'), JSON.stringify(results, null, 1));
  });

  it.each(CASES)('%s changes the database only after approval', async (tool, spec) => {
    const w = await h.world();
    const s = spec(w);
    const outcome = { tool, stage: 'setup' };
    results.push(outcome);
    if (s.before) await s.before(h);
    expect(await s.check(h)).toBe(false);

    outcome.stage = 'propose';
    const res = await h.proposeWrite(w, { tool, ...s });
    const proposal = h.proposalOf(res);
    if (!proposal) {
      outcome.status = res.status;
      outcome.detail = JSON.stringify(res.body).slice(0, 600);
      outcome.toldModel = JSON.stringify(h.toolResults().slice(1)).slice(0, 900);
    }
    expect({ status: res.status, error: res.body.error, hasProposal: Boolean(proposal) })
      .toEqual({ status: 200, error: undefined, hasProposal: true });
    outcome.tier = proposal.tier;
    outcome.summary = proposal.summary;
    expect(await s.check(h)).toBe(false); // nothing before approval

    outcome.stage = 'execute';
    const done = await h.execute(w, proposal);
    outcome.status = done.status;
    outcome.detail = JSON.stringify(done.body).slice(0, 600);
    expect({ status: done.status, state: done.body?.data?.status }).toEqual({ status: 200, state: 'executed' });

    outcome.stage = 'verify';
    expect(await s.check(h)).toBe(true);
    outcome.stage = 'passed';
    delete outcome.detail;
  });
});
