// tests/unit/services/cycle_totals.service.test.js
jest.mock('../../../src/config/supabase', () => {
  const { mockSupabase: createMock } = require('../../mocks/supabase.mock');
  const instance = createMock();
  return { supabaseAdmin: instance.client, supabase: instance.client, supabaseAuth: instance.client, __mockInstance: instance };
});

const { withCycleTotals } = require('../../../src/services/cycle_totals.service');
const mock = require('../../../src/config/supabase').__mockInstance;

const C1 = { id: 'c1', cycle_number: 1, total_expected: null, total_collected: '0.00' };
const C2 = { id: 'c2', cycle_number: 2, total_expected: null, total_collected: '0.00' };

describe('services/cycle_totals — withCycleTotals', () => {
  beforeEach(() => mock.reset());

  it('returns the input untouched when there are no cycles', async () => {
    expect(await withCycleTotals([])).toEqual([]);
    expect(await withCycleTotals(null)).toBeNull();
  });

  it('derives expected from current targets and collected from paid credits, per cycle', async () => {
    mock.mockNextResponse({ data: [{ cycle_id: 'c1', target_amount: 20000 }, { cycle_id: 'c1', target_amount: 20000 }, { cycle_id: 'c2', target_amount: 20000 }], error: null });
    mock.mockNextResponse({ data: [
      { cycle_id: 'c1', base_amount: 20000, entry_type: 'contribution' },
      { cycle_id: 'c1', base_amount: 12500.5, entry_type: 'contribution' },
      { cycle_id: 'c1', base_amount: 9999, entry_type: 'expense' },          // spend is never "collected"
      { cycle_id: 'c1', base_amount: -2500.5, entry_type: 'correction' },    // signed adjustment reduces credit
    ], error: null });
    const [a, b] = await withCycleTotals([C1, C2]);
    expect(a).toMatchObject({ id: 'c1', total_expected: 40000, total_collected: 30000 });
    expect(b).toMatchObject({ id: 'c2', total_expected: 20000, total_collected: 0 });
  });

  it('keeps null entries in place (dashboard passes null for pools without a current cycle)', async () => {
    mock.mockNextResponse({ data: [], error: null });
    mock.mockNextResponse({ data: [], error: null });
    const out = await withCycleTotals([null, C1]);
    expect(out[0]).toBeNull();
    expect(out[1]).toMatchObject({ id: 'c1', total_expected: 0, total_collected: 0 });
  });

  it('fails soft: a query error returns the stored cycles unchanged', async () => {
    mock.mockNextResponse({ data: null, error: { message: 'boom' } });
    mock.mockNextResponse({ data: [], error: null });
    expect(await withCycleTotals([C1])).toEqual([C1]);
  });
});
