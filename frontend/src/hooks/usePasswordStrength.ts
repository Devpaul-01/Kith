export type PasswordStrength='weak'|'medium'|'strong';
export function getPasswordStrength(pw:string):PasswordStrength{const hasUpper=/[A-Z]/.test(pw),hasNumber=/[0-9]/.test(pw),hasLength=pw.length>=8;if(hasLength&&hasUpper&&hasNumber)return'strong';if(hasLength&&(hasUpper||hasNumber))return'medium';return'weak';}
export function usePasswordStrength(pw:string){return getPasswordStrength(pw);}

// UX-005: the rules are shown up front, not only after a failed attempt.
// Keep in sync with backend/src/validators/auth.validator.js.
export interface PasswordRule { id: 'length' | 'upper' | 'number'; label: string; met: boolean; }
export function getPasswordRules(pw: string): PasswordRule[] {
  return [
    { id: 'length', label: 'At least 8 characters', met: pw.length >= 8 },
    { id: 'upper', label: 'One uppercase letter (A–Z)', met: /[A-Z]/.test(pw) },
    { id: 'number', label: 'One number (0–9)', met: /[0-9]/.test(pw) },
  ];
}
