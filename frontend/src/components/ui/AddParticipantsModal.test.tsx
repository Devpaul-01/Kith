import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AddParticipantsModal } from './AddParticipantsModal';

const members = [{ id: 'm1', display_name: 'Ada Obi', role: 'member' }] as any;

async function openAmountStep() {
  const onAdd = vi.fn();
  render(<AddParticipantsModal open onClose={() => {}} members={members} existingParticipantIds={[]} onAdd={onAdd} enableMoney />);
  await userEvent.click(screen.getByRole('checkbox'));
  await userEvent.click(screen.getByRole('button', { name: /configure/i }));
  const amount = screen.getByLabelText('Target Amount') as HTMLInputElement;
  return { onAdd, amount };
}

// jsdom blanks the number input's value for an intermediate "0." (real browsers report "0"),
// so decimals are entered as whole values via a change event; the first-keystroke bug
// (typing "0" cleared the field) does reproduce with real typing.
const change = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } });
const submit = () => userEvent.click(screen.getByRole('button', { name: /^next$/i })); // single member: the step button reads "Next"

describe('<AddParticipantsModal /> target amount field', () => {
  it('typing "0" keeps the 0 in the field (it used to clear on the first keystroke)', async () => {
    const { amount } = await openAmountStep();

    await userEvent.type(amount, '0');

    expect(amount.value).toBe('0');
  });

  it('an amount that starts with 0 is kept as typed, e.g. 0.50 and 0.05', async () => {
    const { amount } = await openAmountStep();

    change(amount, '0');    expect(amount.value).toBe('0');
    change(amount, '0.5');  expect(amount.value).toBe('0.5');
    change(amount, '0.50'); expect(amount.value).toBe('0.50');
    change(amount, '0.05'); expect(amount.value).toBe('0.05');
  });

  it('plain whole amounts still work', async () => {
    const { amount } = await openAmountStep();
    await userEvent.type(amount, '250');
    expect(amount.value).toBe('250');
  });

  it('submits a numeric target_amount and none of the UI-only text', async () => {
    const { amount, onAdd } = await openAmountStep();
    change(amount, '0.50');

    await submit();

    expect(onAdd).toHaveBeenCalledTimes(1);
    const [participants] = onAdd.mock.calls[0];
    // The API reads a nested target in the workspace currency, not flat UI fields.
    expect(participants[0]).toMatchObject({ workspace_member_id: 'm1', target: { amount: 0.5 } });
    expect(participants[0]).not.toHaveProperty('target_amount_text');
    expect(participants[0]).not.toHaveProperty('target_amount');
    expect(participants[0].target).not.toHaveProperty('currency');
  });

  it('an emptied field submits no target (never NaN, which would serialise to null)', async () => {
    const { amount, onAdd } = await openAmountStep();
    await userEvent.type(amount, '5');
    await userEvent.clear(amount);

    await submit();

    const [participants] = onAdd.mock.calls[0];
    expect(participants[0].target).toBeUndefined();
  });
});
