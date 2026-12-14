import { describe, it, expect } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { PasswordInput } from './PasswordInput';
import { getPasswordRules } from '@/hooks/usePasswordStrength';

describe('PasswordInput rules (UX-005)', () => {
  it('shows every rule before the user has typed anything', () => {
    render(<PasswordInput label="Password" showRules value="" onChange={() => {}} />);
    const list = screen.getByRole('list', { name: /password requirements/i });
    expect(within(list).getAllByRole('listitem')).toHaveLength(3);
    expect(list.querySelectorAll('[data-met="true"]')).toHaveLength(0);
    expect(screen.getByLabelText('Password')).toHaveAttribute('aria-describedby', list.id);
  });
  it('ticks rules off as they are met', () => {
    render(<PasswordInput label="Password" showRules value="Abcdefg1" onChange={() => {}} />);
    const list = screen.getByRole('list', { name: /password requirements/i });
    expect(list.querySelectorAll('[data-met="true"]')).toHaveLength(3);
  });
  it('flags only the missing rules', () => {
    const met = getPasswordRules('abcdefgh').filter(r => r.met).map(r => r.id);
    expect(met).toEqual(['length']);
    expect(getPasswordRules('Ab1').filter(r => r.met).map(r => r.id)).toEqual(['upper', 'number']);
  });
  it('does not render the list unless asked', () => {
    render(<PasswordInput label="Password" value="" onChange={() => {}} />);
    expect(screen.queryByRole('list')).toBeNull();
  });
});
