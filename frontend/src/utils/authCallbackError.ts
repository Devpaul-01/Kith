// When a sign-in link or Google sign-in fails, Supabase sends the person back to
// /auth/callback with the reason in the URL fragment (e-mail links) or the query
// string (OAuth), e.g.
//   #error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired

export type CallbackErrorKind = 'link_expired' | 'cancelled' | 'other';

export interface CallbackError {
  kind: CallbackErrorKind;
  message: string;
}

export function readCallbackError(hash: string, search: string): CallbackError | null {
  const params = new URLSearchParams(hash.replace(/^#/, ''));
  const query = new URLSearchParams(search);
  const get = (key: string) => params.get(key) ?? query.get(key);

  const error = get('error');
  const code = get('error_code');
  if (!error && !code) return null;

  if (code === 'otp_expired' || code === 'flow_state_expired') {
    return { kind: 'link_expired', message: 'That link has expired or was already used. Request a new one below.' };
  }
  if (error === 'access_denied' && !code) {
    return { kind: 'cancelled', message: 'Sign-in was cancelled. You can try again whenever you like.' };
  }
  return { kind: 'other', message: 'We couldn’t complete your sign-in. Please try again.' };
}
