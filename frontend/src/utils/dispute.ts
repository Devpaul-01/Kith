import type { Dispute } from '@/types/models';

export interface OutcomeDisplay { label: string; className: string }

/**
 * How a resolved dispute's decision is shown. Disputes resolved before outcomes
 * were recorded have `outcome: null`; say so rather than guess.
 */
export function outcomeDisplay(d: Pick<Dispute, 'status' | 'outcome'>): OutcomeDisplay | null {
  if (d.status !== 'resolved') return null;
  if (d.outcome === 'payment_invalid') return { label: 'Payment reversed', className: 'bg-red-100 text-red-700' };
  if (d.outcome === 'payment_valid') return { label: 'Payment upheld', className: 'bg-green-100 text-green-700' };
  return { label: 'Outcome not recorded', className: 'bg-gray-100 text-gray-600' };
}
