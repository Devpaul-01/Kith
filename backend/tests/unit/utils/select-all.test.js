const { selectAll } = require('../../../src/utils/select-all');

// SE-1: PostgREST truncates at db-max-rows; a SUM over a truncated read is silently wrong.
describe('utils/select-all', () => {
  const rows = (n, start = 0) => Array.from({ length: n }, (_, i) => ({ id: start + i }));
  const fake = (pages) => {
    const ranges = [];
    const build = () => {
      const q = { order: () => q, range: (a, b) => { ranges.push([a, b]); return Promise.resolve(pages.shift()); } };
      return q;
    };
    return { build, ranges };
  };

  it('keeps reading until a page comes back short, so nothing past the first page is lost', async () => {
    const { build, ranges } = fake([
      { data: rows(1000), error: null }, { data: rows(1000, 1000), error: null }, { data: rows(37, 2000), error: null },
    ]);
    const { data, error } = await selectAll(build);
    expect(error).toBeNull();
    expect(data).toHaveLength(2037);
    expect(ranges).toEqual([[0, 999], [1000, 1999], [2000, 2999]]);
  });

  it('makes one request for a small result and for an empty one', async () => {
    const a = fake([{ data: rows(3), error: null }]);
    expect((await selectAll(a.build)).data).toHaveLength(3);
    expect(a.ranges).toHaveLength(1);
    const b = fake([{ data: null, error: null }]);
    expect((await selectAll(b.build)).data).toEqual([]);
  });

  it('returns the error and no partial rows when any page fails', async () => {
    const { build } = fake([{ data: rows(1000), error: null }, { data: null, error: { message: 'boom' } }]);
    expect(await selectAll(build)).toEqual({ data: null, error: { message: 'boom' } });
  });
});
