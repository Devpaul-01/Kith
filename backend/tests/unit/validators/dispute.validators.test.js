// tests/unit/validators/dispute.validators.test.js
//
// Disputes audit F08: "Whitespace-only reason / note / resolution note accepted".
// The validators used z.string().min(n) with no trim, so "     " passed as a 5-char
// reason and was stored as blank text. Length rules must apply to the TRIMMED text,
// and what is stored must be the trimmed text.

const { ZodError } = require('zod');
const {
  createDisputeSchema,
  addDisputeNoteSchema,
  resolveDisputeSchema,
  listDisputesQuerySchema,
} = require('../../../src/validators/ledger.validator');

describe('createDisputeSchema (F08)', () => {
  it('rejects a whitespace-only reason even when it is longer than 5 characters', () => {
    expect(() => createDisputeSchema.parse({ reason: '        ' })).toThrow(ZodError);
  });

  it('rejects tabs / newlines / non-breaking spaces masquerading as a reason', () => {
    expect(() => createDisputeSchema.parse({ reason: '\t\t\n\n\t' })).toThrow(ZodError);
    expect(() => createDisputeSchema.parse({ reason: '\u00a0\u00a0\u00a0\u00a0\u00a0\u00a0' })).toThrow(ZodError);
  });

  it('counts only the trimmed text toward the 5-character minimum', () => {
    expect(() => createDisputeSchema.parse({ reason: '  abcd  ' })).toThrow(ZodError); // 4 real chars
    expect(createDisputeSchema.parse({ reason: '  abcde  ' }).reason).toBe('abcde'); // 5 real chars
  });

  it('returns the trimmed reason so that is what gets stored', () => {
    expect(createDisputeSchema.parse({ reason: '   The amount is wrong   ' }).reason).toBe('The amount is wrong');
  });

  it('enforces the 1000-character maximum on the trimmed text (boundary 1000 ok, 1001 rejected)', () => {
    expect(createDisputeSchema.parse({ reason: 'a'.repeat(1000) }).reason).toHaveLength(1000);
    expect(() => createDisputeSchema.parse({ reason: 'a'.repeat(1001) })).toThrow(ZodError);
    // surrounding whitespace does not count against the limit once trimmed
    expect(createDisputeSchema.parse({ reason: `  ${'a'.repeat(1000)}  ` }).reason).toHaveLength(1000);
  });

  it.each([[undefined], [null], [12345], [['a long reason']], [{ reason: 'x' }]])('rejects a non-string reason (%p)', (reason) => {
    expect(() => createDisputeSchema.parse({ reason })).toThrow(ZodError);
  });

  it('keeps HTML/script text verbatim (it is stored as inert text, never interpreted by the API)', () => {
    const payload = '<img src=x onerror=alert(1)> looks wrong';
    expect(createDisputeSchema.parse({ reason: payload }).reason).toBe(payload);
  });
});

describe('addDisputeNoteSchema (F08)', () => {
  it('rejects a whitespace-only note', () => {
    expect(() => addDisputeNoteSchema.parse({ note: '   ' })).toThrow(ZodError);
    expect(() => addDisputeNoteSchema.parse({ note: '\n\t ' })).toThrow(ZodError);
  });

  it('trims the stored note and accepts a single real character', () => {
    expect(addDisputeNoteSchema.parse({ note: '  ok  ' }).note).toBe('ok');
    expect(addDisputeNoteSchema.parse({ note: ' x ' }).note).toBe('x');
  });

  it('enforces the 1000-character maximum', () => {
    expect(addDisputeNoteSchema.parse({ note: 'n'.repeat(1000) }).note).toHaveLength(1000);
    expect(() => addDisputeNoteSchema.parse({ note: 'n'.repeat(1001) })).toThrow(ZodError);
  });

  it('rejects a missing or non-string note', () => {
    expect(() => addDisputeNoteSchema.parse({})).toThrow(ZodError);
    expect(() => addDisputeNoteSchema.parse({ note: 42 })).toThrow(ZodError);
  });
});

describe('resolveDisputeSchema (F08)', () => {
  const ok = { outcome: 'payment_valid' };

  it('rejects a resolution note that is only whitespace', () => {
    expect(() => resolveDisputeSchema.parse({ ...ok, resolution_note: ' '.repeat(10) })).toThrow(ZodError);
  });

  it('counts only trimmed characters toward the 10-character minimum', () => {
    expect(() => resolveDisputeSchema.parse({ ...ok, resolution_note: '  123456789  ' })).toThrow(ZodError); // 9
    expect(resolveDisputeSchema.parse({ ...ok, resolution_note: '  1234567890  ' }).resolution_note).toBe('1234567890');
  });

  it('still requires one of the two known outcomes', () => {
    expect(() => resolveDisputeSchema.parse({ resolution_note: '1234567890' })).toThrow(ZodError);
    expect(() => resolveDisputeSchema.parse({ outcome: 'maybe', resolution_note: '1234567890' })).toThrow(ZodError);
    expect(() => resolveDisputeSchema.parse({ outcome: 'PAYMENT_VALID', resolution_note: '1234567890' })).toThrow(ZodError);
    expect(() => resolveDisputeSchema.parse({ outcome: ['payment_valid'], resolution_note: '1234567890' })).toThrow(ZodError);
    expect(resolveDisputeSchema.parse({ outcome: 'payment_invalid', resolution_note: '1234567890' }).outcome).toBe('payment_invalid');
  });

  it('enforces the 1000-character maximum', () => {
    expect(() => resolveDisputeSchema.parse({ ...ok, resolution_note: 'r'.repeat(1001) })).toThrow(ZodError);
  });
});

describe('listDisputesQuerySchema (status filter must be a real status)', () => {
  it('accepts no filter, open and resolved', () => {
    expect(() => listDisputesQuerySchema.parse({})).not.toThrow();
    expect(listDisputesQuerySchema.parse({ status: 'open' }).status).toBe('open');
    expect(listDisputesQuerySchema.parse({ status: 'resolved' }).status).toBe('resolved');
  });

  it('treats an empty status as "no filter"', () => {
    expect(listDisputesQuerySchema.parse({ status: '' }).status).toBeUndefined();
  });

  it.each([['closed'], ['OPEN'], ["open' OR '1'='1"], ['open;drop table disputes'], [['open', 'resolved']]])(
    'rejects an unknown status (%p) instead of silently returning an empty list',
    (status) => {
      expect(() => listDisputesQuerySchema.parse({ status })).toThrow(ZodError);
    },
  );

  it('ignores unrelated query parameters such as page / per_page', () => {
    expect(() => listDisputesQuerySchema.parse({ page: '2', per_page: '50' })).not.toThrow();
  });
});
