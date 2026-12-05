import type { LedgerEntry } from '@/types/models';

type EditedMoney = Pick<LedgerEntry, 'original_amount' | 'original_currency'>;

/**
 * The base-currency value to save when a contribution is edited. The API stores
 * it separately from the entered amount and sums totals from it.
 *
 * The app has no exchange-rate input, so a new amount is taken one-to-one, as it
 * is on creation. The exception is an entry already held in a foreign currency:
 * if that currency is unchanged, its existing rate is kept.
 */
export function editedBaseAmount(
  entry: Pick<LedgerEntry, 'original_amount' | 'original_currency' | 'base_amount'>,
  edited: EditedMoney,
  baseCurrency: string,
): number {
  const amount = Number(entry.original_amount);
  const base = Number(entry.base_amount);
  const sameCurrency = edited.original_currency === entry.original_currency;

  if (sameCurrency && Number(edited.original_amount) === amount) return base;
  if (sameCurrency && edited.original_currency !== baseCurrency && amount > 0) {
    return Math.round(Number(edited.original_amount) * (base / amount) * 100) / 100;
  }
  return Number(edited.original_amount);
}
