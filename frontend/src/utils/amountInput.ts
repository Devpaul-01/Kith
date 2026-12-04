/**
 * Turns what a person has typed into a money amount field into a number.
 *
 * Returns undefined while the text is empty or not (yet) a valid amount, so
 * callers never store NaN (which JSON-serialises to null). Intermediate text
 * such as "0", "0.", ".5" or "12." is valid or becomes valid as typing
 * continues, which is why a form field must keep the RAW text for display
 * and only use this for the numeric value.
 */
export function parseAmountInput(raw: string): number | undefined {
  const text = raw.trim();
  if (text === '' || !/^\d*\.?\d*$/.test(text) || text === '.') return undefined;
  const n = Number(text);
  return Number.isFinite(n) ? n : undefined;
}
