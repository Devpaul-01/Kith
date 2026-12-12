import type{ApiError}from'@/types/api';


// utils/errors.ts
export function parseApiError(error: unknown): ApiError {
  const e = error as { isAxiosError?: boolean; response?: { status: number; data: Record<string, unknown> }; message?: string };
  
  if (e?.isAxiosError) {
    const res = e.response;
    if (res) {
      const b = res.data as { error?: { code?: string; message?: string; field?: string; details?: unknown }; message?: string };
      
      // ✅ Extract from your error.error structure
      const errorObj = b?.error;
      
      return {
        status: res.status,
        code: errorObj?.code ?? 'UNKNOWN',
        message: errorObj?.message ?? b?.message ?? 'An error occurred',
        field: errorObj?.field,
        data: errorObj?.details,  // Store details separately
      };
    }
    return { status: 0, code: 'NETWORK_ERROR', message: 'Network error — please check your connection.' };
  }
  
  if (error instanceof Error) return { status: 500, code: 'CLIENT_ERROR', message: error.message };
  return { status: 500, code: 'UNKNOWN', message: 'An unexpected error occurred.' };
}


export function getErrorMessage(e:unknown):string{return parseApiError(e).message;}

/**
 * Message safe to show a person. Prefers the server's own sentence (it is
 * written for people: "This workspace records all amounts in NGN..."), and
 * falls back to `fallback` for anything that would otherwise read like a
 * stack trace ("Request failed with status code 400", "Network Error", 5xx).
 */
export function userMessage(e: unknown, fallback: string): string {
  const err = parseApiError(e);
  if (err.status === 0) return 'We could not reach the server. Check your connection and try again.';
  if (err.status >= 500) return fallback;
  if (!err.message || /status code \d+|^An error occurred$|^Network Error$/i.test(err.message)) return fallback;
  return err.message;
}
