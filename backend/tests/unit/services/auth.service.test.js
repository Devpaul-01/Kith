// tests/unit/services/auth.service.test.js
jest.mock('../../../src/config/supabase', () => {
  const { mockSupabase: createMock } = require('../../mocks/supabase.mock');
  const instance = createMock();
  return {
    supabaseAdmin: instance.client,
    supabase: instance.client,
    supabaseAuth: instance.client,
    createStatelessAuthClient: jest.fn(() => instance.client),
    __mockInstance: instance,
  };
});
jest.mock('../../../src/config/redis', () => require('../../mocks/redis.mock'));
jest.mock('../../../src/utils/logger', () => ({
  info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(),
}));
jest.mock('../../../src/services/storage.service');
jest.mock('../../../src/queues');

const authService = require('../../../src/services/auth.service');
const { getQueue } = require('../../../src/queues');
const {
  ValidationError, UnauthorizedError, ForbiddenError, ConflictError, BusinessRuleError, NotFoundError,
} = require('../../../src/utils/errors');
const { mintTestJWT } = require('../../helpers/authHelper');
const mockSupabaseInstance = require('../../../src/config/supabase').__mockInstance;
const { createStatelessAuthClient } = require('../../../src/config/supabase');

const ORIGINAL_ENV = { ...process.env };

describe('services/auth.service', () => {
  let queueAddMock;

  beforeEach(() => {
    mockSupabaseInstance.reset();
    jest.clearAllMocks();
    process.env.FRONTEND_URL = 'https://app.test.local';
    process.env.SUPABASE_URL = 'https://test.supabase.local';
    process.env.ALLOWED_DEEPLINK_SCHEMES = 'kithapp://';
    queueAddMock = jest.fn().mockResolvedValue({ id: 'job-1' });
    getQueue.mockReturnValue({ add: queueAddMock });
  });

  afterAll(() => {
    process.env = ORIGINAL_ENV;
  });

  describe('mapSupabaseAuthError — code-based AND message-substring-based matching', () => {
    it('user_already_exists via code -> ConflictError', () => {
      const err = authService.mapSupabaseAuthError({ code: 'user_already_exists', message: 'x' });
      expect(err).toBeInstanceOf(ConflictError);
    });

    it('user_already_exists via message substring (no code) -> ConflictError', () => {
      const err = authService.mapSupabaseAuthError({ message: 'User already registered' });
      expect(err).toBeInstanceOf(ConflictError);
    });

    it('email_not_confirmed via code -> BusinessRuleError', () => {
      const err = authService.mapSupabaseAuthError({ code: 'email_not_confirmed', message: 'x' });
      expect(err).toBeInstanceOf(BusinessRuleError);
    });

    it('email_not_confirmed via message substring -> BusinessRuleError', () => {
      const err = authService.mapSupabaseAuthError({ message: 'Email not confirmed' });
      expect(err).toBeInstanceOf(BusinessRuleError);
    });

    it('invalid_credentials via code -> UnauthorizedError', () => {
      const err = authService.mapSupabaseAuthError({ code: 'invalid_credentials', message: 'x' });
      expect(err).toBeInstanceOf(UnauthorizedError);
    });

    it('invalid_credentials via message substring -> UnauthorizedError', () => {
      const err = authService.mapSupabaseAuthError({ message: 'Invalid login credentials' });
      expect(err).toBeInstanceOf(UnauthorizedError);
    });

    it('over_email_send_rate_limit -> 429 AppError', () => {
      const err = authService.mapSupabaseAuthError({ code: 'over_email_send_rate_limit', message: 'x' });
      expect(err.statusCode).toBe(429);
    });

    it('weak_password -> ValidationError with field "password"', () => {
      const err = authService.mapSupabaseAuthError({ code: 'weak_password', message: 'Password should be stronger' });
      expect(err).toBeInstanceOf(ValidationError);
      expect(err.field).toBe('password');
    });

    it('unmapped error -> generic 400 AUTH_ERROR', () => {
      const err = authService.mapSupabaseAuthError({ message: 'some unknown thing' });
      expect(err.statusCode).toBe(400);
      expect(err.code).toBe('AUTH_ERROR');
    });

    it('handles a completely empty error object without throwing', () => {
      expect(() => authService.mapSupabaseAuthError({})).not.toThrow();
    });
  });

  describe('signup', () => {
    const signupData = { email: 'a@b.com', password: 'Abcdefg1', full_name: 'Bob', country_of_residence: 'US' };

    it('duplicate email -> ConflictError via mapSupabaseAuthError', async () => {
      mockSupabaseInstance.client.auth.signUp.mockResolvedValueOnce({ data: {}, error: { code: 'user_already_exists', message: 'x' } });

      await expect(authService.signup(signupData)).rejects.toBeInstanceOf(ConflictError);
    });

    it('immediate session (email confirmation disabled) -> status "session" with tokens', async () => {
      mockSupabaseInstance.client.auth.signUp.mockResolvedValueOnce({
        data: { user: { id: 'user-1' }, session: { access_token: 'at', refresh_token: 'rt', expires_in: 3600 } },
        error: null,
      });
      mockSupabaseInstance.mockNextResponse({ data: null, error: null });

      const result = await authService.signup(signupData);

      expect(result.status).toBe('session');
      expect(result.body.access_token).toBe('at');
      expect(result.body.profile_setup_required).toBe(false);
    });

    it('no immediate session (confirmation required) -> status "pending_verification"', async () => {
      mockSupabaseInstance.client.auth.signUp.mockResolvedValueOnce({
        data: { user: { id: 'user-1' }, session: null },
        error: null,
      });
      mockSupabaseInstance.mockNextResponse({ data: null, error: null });

      const result = await authService.signup(signupData);

      expect(result.status).toBe('pending_verification');
      expect(result.body.email).toBe(signupData.email);
    });

    // AUTH-09: a repeat sign-up for an unconfirmed address must not rewrite its profile row.
    it('writes the profile insert-only, so a repeat sign-up cannot overwrite an existing row', async () => {
      mockSupabaseInstance.client.auth.signUp.mockResolvedValueOnce({
        data: { user: { id: 'user-1', identities: [{ id: 'i1' }] }, session: null }, error: null,
      });
      mockSupabaseInstance.mockNextResponse({ data: null, error: null });

      await authService.signup(signupData);

      const upsert = mockSupabaseInstance.getCalls().find((c) => c.method === 'upsert');
      expect(upsert.args[1]).toEqual(expect.objectContaining({ onConflict: 'id', ignoreDuplicates: true }));
    });

    // AUTH-07: an address with a confirmed account must look exactly like a new sign-up.
    it('an address that already has a confirmed account gets the same response as a new one, and no profile write', async () => {
      const signUp = mockSupabaseInstance.client.auth.signUp;

      // A brand-new address
      signUp.mockResolvedValueOnce({ data: { user: { id: 'user-2', identities: [{ id: 'i2' }] }, session: null }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: null, error: null });
      const fresh = await authService.signup({ ...signupData, email: 'new@b.com' });

      // An address with a confirmed account: GoTrue answers with a made-up user and no identities
      mockSupabaseInstance.getCalls().length = 0;
      signUp.mockResolvedValueOnce({ data: { user: { id: 'fake-id', identities: [] }, session: null }, error: null });
      const existing = await authService.signup({ ...signupData, email: 'new@b.com' });

      expect(existing).toEqual(fresh);
      expect(existing.body.profile_setup_required).toBe(false);
      expect(mockSupabaseInstance.getCalls().some((c) => c.method === 'upsert')).toBe(false);
    });

    // Signing up again with an address whose confirmation link was never used must send a link.
    describe('repeat sign-up for an address that was never confirmed', () => {
      const resend = () => mockSupabaseInstance.client.auth.resend;
      const longAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString();

      beforeEach(() => resend().mockClear());

      it('sends the confirmation e-mail again', async () => {
        mockSupabaseInstance.client.auth.signUp.mockResolvedValueOnce({
          data: { user: { id: 'user-1', created_at: longAgo, identities: [{ id: 'i1' }] }, session: null }, error: null,
        });
        mockSupabaseInstance.mockNextResponse({ data: null, error: null });

        const result = await authService.signup(signupData);

        expect(resend()).toHaveBeenCalledWith(expect.objectContaining({ type: 'signup', email: signupData.email }));
        expect(result.status).toBe('pending_verification');
      });

      it('does not send a second e-mail for a brand-new account', async () => {
        mockSupabaseInstance.client.auth.signUp.mockResolvedValueOnce({
          data: { user: { id: 'user-1', created_at: new Date().toISOString(), identities: [{ id: 'i1' }] }, session: null }, error: null,
        });
        mockSupabaseInstance.mockNextResponse({ data: null, error: null });

        await authService.signup(signupData);

        expect(resend()).not.toHaveBeenCalled();
      });

      it('also re-sends when GoTrue answers with a made-up user, and the answer looks the same as for a new account', async () => {
        mockSupabaseInstance.client.auth.signUp.mockResolvedValueOnce({
          data: { user: { id: 'fake-id', identities: [] }, session: null }, error: null,
        });

        const result = await authService.signup(signupData);

        expect(resend()).toHaveBeenCalledTimes(1);
        expect(result.status).toBe('pending_verification');
      });

      it('treats "once every 60 seconds" as already sent, not as an error', async () => {
        mockSupabaseInstance.client.auth.signUp.mockResolvedValueOnce({
          data: { user: { id: 'user-1', created_at: longAgo, identities: [{ id: 'i1' }] }, session: null }, error: null,
        });
        mockSupabaseInstance.mockNextResponse({ data: null, error: null });
        resend().mockResolvedValueOnce({ data: {}, error: { code: 'over_email_send_rate_limit', status: 429, message: 'For security purposes, you can only request this once every 60 seconds' } });

        await expect(authService.signup(signupData)).resolves.toMatchObject({ status: 'pending_verification' });
      });

      it('tells the person when the project-wide e-mail limit is hit', async () => {
        mockSupabaseInstance.client.auth.signUp.mockResolvedValueOnce({
          data: { user: { id: 'user-1', created_at: longAgo, identities: [{ id: 'i1' }] }, session: null }, error: null,
        });
        resend().mockResolvedValueOnce({ data: {}, error: { code: 'over_email_send_rate_limit', status: 429, message: 'email rate limit exceeded' } });

        await expect(authService.signup(signupData)).rejects.toMatchObject({ statusCode: 429 });
      });
    });

    it('REGRESSION (Issue H3): profile row insert fails -> signup still succeeds, flags profile_setup_required:true', async () => {
      mockSupabaseInstance.client.auth.signUp.mockResolvedValueOnce({
        data: { user: { id: 'user-1' }, session: { access_token: 'at', refresh_token: 'rt', expires_in: 3600 } },
        error: null,
      });
      mockSupabaseInstance.mockNextResponse({ data: null, error: { message: 'db write failed' } });

      const result = await authService.signup(signupData);

      expect(result.status).toBe('session');
      expect(result.body.profile_setup_required).toBe(true);
      expect(result.body.message).toContain('profile setup is incomplete');
    });
  });

  describe('login', () => {
    it('wrong password -> mapped to UnauthorizedError', async () => {
      mockSupabaseInstance.client.auth.signInWithPassword.mockResolvedValueOnce({
        data: {}, error: { code: 'invalid_credentials', message: 'x' },
      });

      await expect(
        authService.login({ data: { email: 'a@b.com', password: 'wrong' }, requestId: 'r1', clientIp: '1.2.3.4', userAgent: 'ua' })
      ).rejects.toBeInstanceOf(UnauthorizedError);
    });

    it('unconfirmed email -> BusinessRuleError (422)', async () => {
      mockSupabaseInstance.client.auth.signInWithPassword.mockResolvedValueOnce({
        data: {}, error: { code: 'email_not_confirmed', message: 'x' },
      });

      await expect(
        authService.login({ data: { email: 'a@b.com', password: 'x' }, requestId: 'r1' })
      ).rejects.toBeInstanceOf(BusinessRuleError);
    });

    it('login succeeds but no users row exists -> profile_setup_required:true, user:null', async () => {
      mockSupabaseInstance.client.auth.signInWithPassword.mockResolvedValueOnce({
        data: { user: { id: 'user-1' }, session: { access_token: 'at', refresh_token: 'rt', expires_in: 3600 } },
        error: null,
      });
      mockSupabaseInstance.mockNextResponse({ data: null, error: null });
      mockSupabaseInstance.mockNextResponse({ data: [], error: null });

      const result = await authService.login({ data: { email: 'a@b.com', password: 'x' }, requestId: 'r1' });

      expect(result.profile_setup_required).toBe(true);
      expect(result.user).toBeNull();
    });

    // AUTH-12: a failed lookup must fail the login, not read as "no workspaces".
    it('a failed memberships lookup fails the login with a 503 instead of returning no workspaces', async () => {
      mockSupabaseInstance.client.auth.signInWithPassword.mockResolvedValueOnce({
        data: { user: { id: 'user-1' }, session: { access_token: 'at', refresh_token: 'rt', expires_in: 3600 } },
        error: null,
      });
      mockSupabaseInstance.mockNextResponse({ data: { id: 'user-1', email: 'a@b.com' }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: null, error: { message: 'connection reset' } });

      await expect(
        authService.login({ data: { email: 'a@b.com', password: 'x' }, requestId: 'r1' })
      ).rejects.toMatchObject({ statusCode: 503, code: 'SERVICE_UNAVAILABLE' });
    });

    it('a failed profile lookup fails the login with a 503 instead of claiming profile setup is needed', async () => {
      mockSupabaseInstance.client.auth.signInWithPassword.mockResolvedValueOnce({
        data: { user: { id: 'user-1' }, session: { access_token: 'at', refresh_token: 'rt', expires_in: 3600 } },
        error: null,
      });
      mockSupabaseInstance.mockNextResponse({ data: null, error: { message: 'timeout' } });
      mockSupabaseInstance.mockNextResponse({ data: [], error: null });

      await expect(
        authService.login({ data: { email: 'a@b.com', password: 'x' }, requestId: 'r1' })
      ).rejects.toMatchObject({ statusCode: 503 });
    });

    it('flattens multiple workspace memberships correctly', async () => {
      mockSupabaseInstance.client.auth.signInWithPassword.mockResolvedValueOnce({
        data: { user: { id: 'user-1' }, session: { access_token: 'at', refresh_token: 'rt', expires_in: 3600 } },
        error: null,
      });
      mockSupabaseInstance.mockNextResponse({ data: { id: 'user-1', email: 'a@b.com' }, error: null });
      mockSupabaseInstance.mockNextResponse({
        data: [
          { id: 'm1', role: 'admin', workspace_id: 'ws-1', display_name: 'Bob', workspaces: { name: 'Home', base_currency: 'USD' } },
          { id: 'm2', role: 'member', workspace_id: 'ws-2', display_name: 'Bob', workspaces: { name: 'Work', base_currency: 'EUR' } },
        ],
        error: null,
      });

      const result = await authService.login({ data: { email: 'a@b.com', password: 'x' }, requestId: 'r1' });

      expect(result.memberships).toHaveLength(2);
      expect(result.memberships[0].workspace_name).toBe('Home');
      expect(result.memberships[1].base_currency).toBe('EUR');
    });
  });

  describe('refreshToken', () => {
    it('no refresh_token provided -> UnauthorizedError', async () => {
      await expect(authService.refreshToken({})).rejects.toBeInstanceOf(UnauthorizedError);
    });

    it('invalid/expired token -> UnauthorizedError', async () => {
      mockSupabaseInstance.client.auth.refreshSession.mockResolvedValueOnce({ data: {}, error: { message: 'expired' } });

      await expect(authService.refreshToken({ refresh_token: 'stale' })).rejects.toBeInstanceOf(UnauthorizedError);
    });

    // AUTH-05: only a rejected token may end the session.
    it.each([
      ['a 400 rejection', { status: 400, code: 'refresh_token_not_found', message: 'x' }],
      ['a 401 rejection', { status: 401, message: 'x' }],
      ['a 403 rejection', { status: 403, code: 'session_not_found', message: 'x' }],
    ])('%s from the auth server -> 401', async (_label, error) => {
      mockSupabaseInstance.client.auth.refreshSession.mockResolvedValueOnce({ data: {}, error });

      await expect(authService.refreshToken({ refresh_token: 'rt' })).rejects.toMatchObject({ statusCode: 401 });
    });

    it('auth server 429 -> 429 with a retry hint, not a sign-out', async () => {
      mockSupabaseInstance.client.auth.refreshSession.mockResolvedValueOnce({ data: {}, error: { status: 429, message: 'rate limited' } });

      await expect(authService.refreshToken({ refresh_token: 'rt' })).rejects.toMatchObject({
        statusCode: 429, code: 'RATE_LIMITED', retryAfterSeconds: 30,
      });
    });

    it.each([
      ['a 500', { status: 500, message: 'boom' }],
      ['a 503', { status: 503, message: 'down' }],
      ['an unreachable server (status 0)', { status: 0, name: 'AuthRetryableFetchError', message: 'fetch failed' }],
    ])('%s from the auth server -> 503, not a sign-out', async (_label, error) => {
      mockSupabaseInstance.client.auth.refreshSession.mockResolvedValueOnce({ data: {}, error });

      await expect(authService.refreshToken({ refresh_token: 'rt' })).rejects.toMatchObject({
        statusCode: 503, code: 'SERVICE_UNAVAILABLE',
      });
    });

    // AUTH-23: refreshes must not queue behind one shared client.
    it('uses a fresh stateless auth client for every refresh', async () => {
      const ok = { data: { session: { access_token: 'at', refresh_token: 'rt', expires_in: 3600 } }, error: null };
      mockSupabaseInstance.client.auth.refreshSession.mockResolvedValue(ok);
      createStatelessAuthClient.mockClear();

      await authService.refreshToken({ refresh_token: 'a' });
      await authService.refreshToken({ refresh_token: 'b' });

      expect(createStatelessAuthClient).toHaveBeenCalledTimes(2);
    });

    it('success returns new tokens', async () => {
      mockSupabaseInstance.client.auth.refreshSession.mockResolvedValueOnce({
        data: { session: { access_token: 'new-at', refresh_token: 'new-rt', expires_in: 3600 } },
        error: null,
      });

      const result = await authService.refreshToken({ refresh_token: 'valid' });

      expect(result.access_token).toBe('new-at');
    });
  });

  describe('logout / logoutAllDevices — revoke by ACCESS TOKEN (SEC-002)', () => {
    it("logout revokes only the current session: admin.signOut(jwt, 'local')", async () => {
      mockSupabaseInstance.client.auth.admin.signOut.mockResolvedValueOnce({ error: null });

      await authService.logout({ accessToken: 'jwt-abc' });

      expect(mockSupabaseInstance.client.auth.admin.signOut).toHaveBeenCalledWith('jwt-abc', 'local');
    });

    it("logoutAllDevices calls admin.signOut(jwt, 'global')", async () => {
      mockSupabaseInstance.client.auth.admin.signOut.mockResolvedValueOnce({ error: null });

      await authService.logoutAllDevices({ accessToken: 'jwt-abc' });

      expect(mockSupabaseInstance.client.auth.admin.signOut).toHaveBeenCalledWith('jwt-abc', 'global');
    });

    // AUTH-25
    it('logoutAllDevices clears the account push token', async () => {
      mockSupabaseInstance.mockNextResponse({ data: null, error: null });
      mockSupabaseInstance.client.auth.admin.signOut.mockResolvedValueOnce({ error: null });

      await authService.logoutAllDevices({ accessToken: 'jwt-abc', userId: 'user-1' });

      const update = mockSupabaseInstance.getCalls().find((c) => c.method === 'update');
      expect(update.args[0]).toEqual(expect.objectContaining({ push_token: null, push_token_platform: null }));
      expect(mockSupabaseInstance.getCalls().find((c) => c.method === 'eq' && c.args[0] === 'id' && c.args[1] === 'user-1')).toBeDefined();
    });

    it('logoutAllDevices still revokes the sessions when clearing the push token fails', async () => {
      mockSupabaseInstance.mockNextResponse({ data: null, error: { message: 'db down' } });
      mockSupabaseInstance.client.auth.admin.signOut.mockResolvedValueOnce({ error: null });

      await expect(authService.logoutAllDevices({ accessToken: 'jwt-abc', userId: 'user-1' })).resolves.toBeUndefined();
      expect(mockSupabaseInstance.client.auth.admin.signOut).toHaveBeenCalledWith('jwt-abc', 'global');
    });

    it('logout releases the push token only when the request names the device token', async () => {
      mockSupabaseInstance.mockNextResponse({ data: [{ id: 'user-1' }], error: null });
      mockSupabaseInstance.client.auth.admin.signOut.mockResolvedValueOnce({ error: null });

      await authService.logout({ accessToken: 'jwt-abc', userId: 'user-1', pushToken: 'fcm-token-abcdefghij' });

      const eqs = mockSupabaseInstance.getCalls().filter((c) => c.method === 'eq').map((c) => [c.args[0], c.args[1]]);
      expect(eqs).toEqual(expect.arrayContaining([['id', 'user-1'], ['push_token', 'fcm-token-abcdefghij']]));
    });

    it('logout without a push token leaves the stored token alone', async () => {
      mockSupabaseInstance.client.auth.admin.signOut.mockResolvedValueOnce({ error: null });

      await authService.logout({ accessToken: 'jwt-abc', userId: 'user-1' });

      expect(mockSupabaseInstance.getCalls().some((c) => c.method === 'update')).toBe(false);
    });

    it('fails loudly if the session could not be revoked (it used to be swallowed as a warning)', async () => {
      mockSupabaseInstance.client.auth.admin.signOut.mockResolvedValueOnce({ error: { message: 'boom' } });
      await expect(authService.logout({ accessToken: 'jwt-abc' })).rejects.toThrow(/Could not end the session/);
    });
  });

  describe('forgotPassword — always succeeds (anti-enumeration)', () => {
    // AUTH-27
    it('logs an error (with the request id) when the reset email could not be sent, but still resolves', async () => {
      const logger = require('../../../src/utils/logger');
      mockSupabaseInstance.client.auth.resetPasswordForEmail.mockResolvedValueOnce({
        data: null, error: { code: 'unexpected_failure', status: 500, message: 'SMTP rejected' },
      });

      await expect(authService.forgotPassword({ email: 'a@b.com', requestId: 'req-9' })).resolves.toBeUndefined();

      expect(logger.error).toHaveBeenCalledWith(
        'Password reset email was not sent',
        expect.objectContaining({ requestId: 'req-9', status: 500 })
      );
    });

    it('does not throw for any email, real or fake', async () => {
      mockSupabaseInstance.client.auth.resetPasswordForEmail.mockResolvedValueOnce({ data: {}, error: null });

      await expect(authService.forgotPassword({ email: 'nonexistent@example.com' })).resolves.toBeUndefined();
    });
  });

  describe('resendVerification', () => {
    it('re-sends the SIGNUP confirmation email, never a password reset', async () => {
      // Regression: the "Resend verification email" button used to call
      // forgotPassword, so people who had just signed up received a password
      // reset email instead of the verification link.
      await expect(authService.resendVerification({ email: 'new@example.com' })).resolves.toBeUndefined();

      expect(mockSupabaseInstance.client.auth.resend).toHaveBeenCalledWith({
        type: 'signup',
        email: 'new@example.com',
        options: { emailRedirectTo: 'https://app.test.local/auth/callback' },
      });
      expect(mockSupabaseInstance.client.auth.resetPasswordForEmail).not.toHaveBeenCalled();
    });

    it('does not reveal whether the account exists (other errors are swallowed)', async () => {
      mockSupabaseInstance.client.auth.resend.mockResolvedValueOnce({ data: {}, error: { code: 'user_not_found', message: 'User not found', status: 400 } });

      await expect(authService.resendVerification({ email: 'ghost@example.com' })).resolves.toBeUndefined();
    });

    it('surfaces the email send rate limit as a 429 so the person knows to wait', async () => {
      mockSupabaseInstance.client.auth.resend.mockResolvedValueOnce({ data: {}, error: { code: 'over_email_send_rate_limit', message: 'rate limited', status: 429 } });

      await expect(authService.resendVerification({ email: 'new@example.com' })).rejects.toMatchObject({ statusCode: 429, code: 'RATE_LIMITED' });
    });
  });

  describe('isRecoverySession / resetPassword', () => {
    it('isRecoverySession: true for a JWT with amr containing recovery', () => {
      const token = mintTestJWT('user-1', { amr: [{ method: 'recovery', timestamp: 123 }] });
      expect(authService.isRecoverySession(`Bearer ${token}`)).toBe(true);
    });

    // AUTH-01: a real reset e-mail link produces a session whose amr method
    // is `otp`, not `recovery`.
    it('isRecoverySession: true for a fresh otp session (what a real reset e-mail produces)', () => {
      const now = Math.floor(Date.now() / 1000);
      const token = mintTestJWT('user-1', { amr: [{ method: 'otp', timestamp: now - 30 }] });
      expect(authService.isRecoverySession(`Bearer ${token}`)).toBe(true);
    });

    it('isRecoverySession: false for an otp session older than 15 minutes', () => {
      const now = Math.floor(Date.now() / 1000);
      const token = mintTestJWT('user-1', { amr: [{ method: 'otp', timestamp: now - 16 * 60 }] });
      expect(authService.isRecoverySession(`Bearer ${token}`)).toBe(false);
    });

    it('isRecoverySession: false for an otp entry without a usable timestamp', () => {
      const token = mintTestJWT('user-1', { amr: [{ method: 'otp' }] });
      expect(authService.isRecoverySession(`Bearer ${token}`)).toBe(false);
    });

    it('resetPassword: a fresh otp session from a real reset e-mail succeeds', async () => {
      const now = Math.floor(Date.now() / 1000);
      const token = mintTestJWT('user-1', { amr: [{ method: 'otp', timestamp: now - 10 }] });
      mockSupabaseInstance.client.auth.admin.updateUserById.mockResolvedValueOnce({ data: {}, error: null });

      await expect(
        authService.resetPassword({ authorizationHeader: `Bearer ${token}`, password: 'NewPass1', userId: 'user-1' })
      ).resolves.toBeUndefined();
    });

    it('resetPassword: a stale otp session -> ForbiddenError', async () => {
      const now = Math.floor(Date.now() / 1000);
      const token = mintTestJWT('user-1', { amr: [{ method: 'otp', timestamp: now - 3600 }] });

      await expect(
        authService.resetPassword({ authorizationHeader: `Bearer ${token}`, password: 'NewPass1', userId: 'user-1' })
      ).rejects.toBeInstanceOf(ForbiddenError);
    });

    it('isRecoverySession: false for a non-recovery JWT', () => {
      const token = mintTestJWT('user-1', { amr: [{ method: 'password', timestamp: 123 }] });
      expect(authService.isRecoverySession(`Bearer ${token}`)).toBe(false);
    });

    it('isRecoverySession: false (not throwing) for a malformed/unparseable token', () => {
      expect(authService.isRecoverySession('Bearer not.a.jwt')).toBe(false);
    });

    it('resetPassword: non-recovery session -> ForbiddenError', async () => {
      const token = mintTestJWT('user-1', { amr: [{ method: 'password' }] });

      await expect(
        authService.resetPassword({ authorizationHeader: `Bearer ${token}`, password: 'NewPass1', userId: 'user-1' })
      ).rejects.toBeInstanceOf(ForbiddenError);
    });

    it('resetPassword: recovery session -> succeeds', async () => {
      const token = mintTestJWT('user-1', { amr: [{ method: 'recovery' }] });
      mockSupabaseInstance.client.auth.admin.updateUserById.mockResolvedValueOnce({ data: {}, error: null });

      await expect(
        authService.resetPassword({ authorizationHeader: `Bearer ${token}`, password: 'NewPass1', userId: 'user-1' })
      ).resolves.toBeUndefined();
    });
  });

  describe('changePassword — verifies current password via real sign-in (Issue H2)', () => {
    it('wrong current_password -> UnauthorizedError (stolen-token protection)', async () => {
      mockSupabaseInstance.client.auth.signInWithPassword.mockResolvedValueOnce({ data: {}, error: { message: 'invalid' } });

      await expect(
        authService.changePassword({ userEmail: 'a@b.com', userId: 'user-1', current_password: 'wrong', new_password: 'NewPass1' })
      ).rejects.toBeInstanceOf(UnauthorizedError);
    });

    it('correct current_password -> succeeds and returns a fresh session for the caller (AUTH-08)', async () => {
      const signIn = mockSupabaseInstance.client.auth.signInWithPassword;
      signIn.mockResolvedValueOnce({ data: {}, error: null }); // verifies the current password
      mockSupabaseInstance.client.auth.admin.updateUserById.mockResolvedValueOnce({ data: {}, error: null });
      signIn.mockResolvedValueOnce({
        data: { session: { access_token: 'new-at', refresh_token: 'new-rt', expires_in: 3600 } }, error: null,
      }); // signs in again with the new password

      const session = await authService.changePassword({
        userEmail: 'a@b.com', userId: 'user-1', current_password: 'correct', new_password: 'NewPass1',
      });

      expect(session).toMatchObject({ access_token: 'new-at', refresh_token: 'new-rt', expires_in: 3600 });
      expect(signIn).toHaveBeenLastCalledWith({ email: 'a@b.com', password: 'NewPass1' });
    });

    it('still succeeds, returning null, when the new session cannot be started', async () => {
      const signIn = mockSupabaseInstance.client.auth.signInWithPassword;
      signIn.mockResolvedValueOnce({ data: {}, error: null });
      mockSupabaseInstance.client.auth.admin.updateUserById.mockResolvedValueOnce({ data: {}, error: null });
      signIn.mockResolvedValueOnce({ data: {}, error: { message: 'down', status: 503 } });

      await expect(
        authService.changePassword({ userEmail: 'a@b.com', userId: 'user-1', current_password: 'correct', new_password: 'NewPass1' })
      ).resolves.toBeNull();
    });

    it('does not start a new session when the password update itself fails', async () => {
      const signIn = mockSupabaseInstance.client.auth.signInWithPassword;
      signIn.mockResolvedValueOnce({ data: {}, error: null });
      mockSupabaseInstance.client.auth.admin.updateUserById.mockResolvedValueOnce({ data: {}, error: { code: 'weak_password', message: 'Password should be stronger' } });

      await expect(
        authService.changePassword({ userEmail: 'a@b.com', userId: 'user-1', current_password: 'correct', new_password: 'NewPass1' })
      ).rejects.toBeInstanceOf(ValidationError);
      expect(signIn).toHaveBeenCalledTimes(1);
    });
  });

  describe('isAllowedGoogleRedirect / getGoogleAuthUrl — open-redirect adversarial cases (Issue C2)', () => {
    it('a redirect within FRONTEND_URL origin is allowed', () => {
      expect(authService.isAllowedGoogleRedirect('https://app.test.local/callback')).toBe(true);
    });

    it('an arbitrary external domain is REJECTED', () => {
      expect(authService.isAllowedGoogleRedirect('https://evil.com')).toBe(false);
    });

    it('a configured deep-link scheme is allowed', () => {
      expect(authService.isAllowedGoogleRedirect('kithapp://callback')).toBe(true);
    });

    it('ADVERSARIAL: a domain-suffix bypass attempt is REJECTED by origin comparison', () => {
      const bypassAttempt = 'https://app.test.local.evil.com';
      const result = authService.isAllowedGoogleRedirect(bypassAttempt);
      expect(result).toBe(false);
    });

    it('getGoogleAuthUrl falls back to the default redirect when requestedRedirect is disallowed', async () => {
      const result = await authService.getGoogleAuthUrl({ requestedRedirect: 'https://evil.com', requestIp: '1.2.3.4' });

      expect(result.url).toContain(encodeURIComponent('https://app.test.local/auth/callback'));
    });

    it('getGoogleAuthUrl honors an allowed requestedRedirect', async () => {
      const result = await authService.getGoogleAuthUrl({ requestedRedirect: 'https://app.test.local/custom', requestIp: '1.2.3.4' });

      expect(result.url).toContain(encodeURIComponent('https://app.test.local/custom'));
    });

    it('getGoogleAuthUrl always asks Google to show the account chooser', async () => {
      const result = await authService.getGoogleAuthUrl({ requestedRedirect: undefined, requestIp: '1.2.3.4' });

      expect(new URL(result.url).searchParams.get('prompt')).toBe('select_account');
    });
  });

  describe('googleCallback', () => {
    it('missing code -> ValidationError', async () => {
      await expect(authService.googleCallback({ code: null })).rejects.toBeInstanceOf(ValidationError);
    });

    it('new user (first Google login) upserts with auth_provider google, avatar_url from metadata', async () => {
      mockSupabaseInstance.client.auth.exchangeCodeForSession.mockResolvedValueOnce({
        data: {
          session: { access_token: 'at', refresh_token: 'rt', expires_in: 3600 },
          user: { id: 'user-1', email: 'a@b.com', user_metadata: { full_name: 'Bob', avatar_url: 'https://x/pic.png' } },
        },
        error: null,
      });
      mockSupabaseInstance.mockNextResponse({ data: null, error: null });

      const result = await authService.googleCallback({ code: 'valid-code' });

      const upsertCall = mockSupabaseInstance.getCalls().find((c) => c.method === 'upsert');
      expect(upsertCall.args[0].avatar_url).toBe('https://x/pic.png');
      expect(upsertCall.args[0].auth_provider).toBe('google');
      expect(result.access_token).toBe('at');
    });

    it('avatar_url falls back to metadata.picture when avatar_url is absent', async () => {
      mockSupabaseInstance.client.auth.exchangeCodeForSession.mockResolvedValueOnce({
        data: {
          session: { access_token: 'at', refresh_token: 'rt', expires_in: 3600 },
          user: { id: 'user-1', email: 'a@b.com', user_metadata: { name: 'Bob', picture: 'https://x/pic2.png' } },
        },
        error: null,
      });
      mockSupabaseInstance.mockNextResponse({ data: null, error: null });

      await authService.googleCallback({ code: 'valid-code' });

      const upsertCall = mockSupabaseInstance.getCalls().find((c) => c.method === 'upsert');
      expect(upsertCall.args[0].avatar_url).toBe('https://x/pic2.png');
      expect(upsertCall.args[0].full_name).toBe('Bob');
    });

    it('upsert failure does not fail the callback (degraded-but-succeeds pattern)', async () => {
      mockSupabaseInstance.client.auth.exchangeCodeForSession.mockResolvedValueOnce({
        data: { session: { access_token: 'at', refresh_token: 'rt', expires_in: 3600 }, user: { id: 'user-1', email: 'a@b.com', user_metadata: {} } },
        error: null,
      });
      mockSupabaseInstance.mockNextResponse({ data: null, error: { message: 'db down' } });

      await expect(authService.googleCallback({ code: 'valid-code' })).resolves.toHaveProperty('access_token', 'at');
    });
  });

  describe('verifyEmail', () => {
    it('missing token_hash -> ValidationError', async () => {
      await expect(authService.verifyEmail({ token_hash: null })).rejects.toBeInstanceOf(ValidationError);
    });

    it('type defaults to "email" when omitted', async () => {
      mockSupabaseInstance.client.auth.verifyOtp.mockResolvedValueOnce({ data: { session: null }, error: null });

      await authService.verifyEmail({ token_hash: 'tok' });

      expect(mockSupabaseInstance.client.auth.verifyOtp).toHaveBeenCalledWith({ token_hash: 'tok', type: 'email' });
    });

    it('honors an explicit type', async () => {
      mockSupabaseInstance.client.auth.verifyOtp.mockResolvedValueOnce({ data: { session: null }, error: null });

      await authService.verifyEmail({ token_hash: 'tok', type: 'recovery' });

      expect(mockSupabaseInstance.client.auth.verifyOtp).toHaveBeenCalledWith({ token_hash: 'tok', type: 'recovery' });
    });

    it('invalid/expired token -> mapped error', async () => {
      mockSupabaseInstance.client.auth.verifyOtp.mockResolvedValueOnce({ data: {}, error: { code: 'invalid_credentials', message: 'x' } });

      await expect(authService.verifyEmail({ token_hash: 'bad' })).rejects.toBeInstanceOf(UnauthorizedError);
    });
  });

  describe('register', () => {
    const parseRegisterSchema = (body) => {
      if (!body.full_name) throw new ValidationError('full_name is required', 'full_name');
      return body;
    };

    it('OAuth user with no body -> succeeds using metadata-derived full_name', async () => {
      mockSupabaseInstance.client.auth.admin.getUserById.mockResolvedValueOnce({
        data: { user: { user_metadata: { full_name: 'Bob' }, app_metadata: { provider: 'google' } } },
        error: null,
      });
      mockSupabaseInstance.mockNextResponse({ data: null, error: null }); // no profile yet
      mockSupabaseInstance.mockNextResponse({ data: { id: 'user-1', full_name: 'Bob' }, error: null });

      const result = await authService.register({ userId: 'user-1', email: 'a@b.com', bodyRaw: {}, parseRegisterSchema });

      expect(result.full_name).toBe('Bob');
    });

    // AUTH-03: register is "make sure a profile exists", not "overwrite it".
    it('an existing profile is returned untouched and never upserted', async () => {
      const edited = {
        id: 'user-1', full_name: 'Chef Grace', country_of_residence: 'Ghana', timezone: 'Africa/Accra', preferred_language: 'fr',
      };
      mockSupabaseInstance.mockNextResponse({ data: edited, error: null });

      const result = await authService.register({ userId: 'user-1', email: 'a@b.com', bodyRaw: {}, parseRegisterSchema });

      expect(result).toEqual(edited);
      expect(mockSupabaseInstance.getCalls().some((c) => c.method === 'upsert')).toBe(false);
      expect(mockSupabaseInstance.client.auth.admin.getUserById).not.toHaveBeenCalled();
    });

    it('a failed profile lookup is an error, not a reason to overwrite', async () => {
      mockSupabaseInstance.mockNextResponse({ data: null, error: { message: 'db down' } });

      await expect(
        authService.register({ userId: 'user-1', email: 'a@b.com', bodyRaw: {}, parseRegisterSchema })
      ).rejects.toThrow('db down');
      expect(mockSupabaseInstance.getCalls().some((c) => c.method === 'upsert')).toBe(false);
    });

    it('creates the profile when none exists (repairs a missing row)', async () => {
      mockSupabaseInstance.client.auth.admin.getUserById.mockResolvedValueOnce({
        data: { user: { user_metadata: { full_name: 'Bob' }, app_metadata: { provider: 'email' } } }, error: null,
      });
      mockSupabaseInstance.mockNextResponse({ data: null, error: null });
      mockSupabaseInstance.mockNextResponse({ data: { id: 'user-1', full_name: 'Bob' }, error: null });

      await authService.register({ userId: 'user-1', email: 'a@b.com', bodyRaw: { full_name: 'Bob' }, parseRegisterSchema });

      expect(mockSupabaseInstance.getCalls().some((c) => c.method === 'upsert')).toBe(true);
    });

    it('non-OAuth user with invalid body -> DOES throw', async () => {
      mockSupabaseInstance.client.auth.admin.getUserById.mockResolvedValueOnce({
        data: { user: { user_metadata: {}, app_metadata: { provider: 'email' } } },
        error: null,
      });

      await expect(
        authService.register({ userId: 'user-1', email: 'a@b.com', bodyRaw: {}, parseRegisterSchema })
      ).rejects.toBeInstanceOf(ValidationError);
    });

    it('non-OAuth user with no full_name anywhere -> ValidationError', async () => {
      mockSupabaseInstance.client.auth.admin.getUserById.mockResolvedValueOnce({
        data: { user: { user_metadata: {}, app_metadata: { provider: 'email' } } },
        error: null,
      });
      const noThrowParse = () => ({});

      await expect(
        authService.register({ userId: 'user-1', email: 'a@b.com', bodyRaw: {}, parseRegisterSchema: noThrowParse })
      ).rejects.toBeInstanceOf(ValidationError);
    });
  });

  describe('getMe', () => {
    it('zero memberships -> memberships: [], not an error', async () => {
      mockSupabaseInstance.mockNextResponse({ data: [], error: null });

      const result = await authService.getMe({ userId: 'user-1', dbUser: { id: 'user-1' } });

      expect(result.memberships).toEqual([]);
    });
  });

  describe('updateProfile — mass-assignment protection', () => {
    it('only whitelisted fields are applied; extra fields silently ignored', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { id: 'user-1', full_name: 'New Name' }, error: null });

      await authService.updateProfile({ userId: 'user-1', data: { full_name: 'New Name', id: 'attacker-id', auth_provider: 'hacked' } });

      const updateCall = mockSupabaseInstance.getCalls().find((c) => c.method === 'update');
      expect(updateCall.args[0]).not.toHaveProperty('id');
      expect(updateCall.args[0]).not.toHaveProperty('auth_provider');
      expect(updateCall.args[0].full_name).toBe('New Name');
    });

    it('empty body -> returns current user, no DB write attempted', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { id: 'user-1', full_name: 'Unchanged' }, error: null });

      const result = await authService.updateProfile({ userId: 'user-1', data: {} });

      expect(result).toEqual({ id: 'user-1', full_name: 'Unchanged' });
      expect(mockSupabaseInstance.getCalls().filter((c) => c.method === 'update').length).toBe(0);
    });
  });

  describe('registerPushToken — a token belongs to exactly one account', () => {
    const TOKEN = 'fcm-token-abcdefghij';

    it('releases the token from any OTHER user before assigning it (shared-device privacy)', async () => {
      mockSupabaseInstance.mockNextResponse({ data: null, error: null }); // release from others
      mockSupabaseInstance.mockNextResponse({ data: null, error: null }); // assign to caller

      await authService.registerPushToken({ userId: 'user-b', token: TOKEN, platform: 'web' });

      const updates = mockSupabaseInstance.getCalls().filter((c) => c.method === 'update');
      expect(updates).toHaveLength(2);
      // 1st: null out the token wherever else it is, never touching the caller
      expect(updates[0].args[0]).toEqual(expect.objectContaining({ push_token: null, push_token_platform: null }));
      const calls = mockSupabaseInstance.getCalls();
      expect(calls.find((c) => c.method === 'eq' && c.args[0] === 'push_token' && c.args[1] === TOKEN)).toBeDefined();
      expect(calls.find((c) => c.method === 'neq' && c.args[0] === 'id' && c.args[1] === 'user-b')).toBeDefined();
      // 2nd: assign to the caller and enable
      expect(updates[1].args[0]).toEqual(expect.objectContaining({ push_token: TOKEN, push_token_platform: 'web', push_enabled: true }));
    });

    it('a failure releasing the token from others aborts before assigning', async () => {
      mockSupabaseInstance.mockNextResponse({ data: null, error: { message: 'db down' } });

      await expect(authService.registerPushToken({ userId: 'user-b', token: TOKEN, platform: 'web' })).rejects.toThrow('db down');
      expect(mockSupabaseInstance.getCalls().filter((c) => c.method === 'update')).toHaveLength(1);
    });
  });

  describe('unregisterPushToken', () => {
    const TOKEN = 'fcm-token-abcdefghij';

    it('clears the token only when it still matches (user AND token), leaving push_enabled alone', async () => {
      mockSupabaseInstance.mockNextResponse({ data: [{ id: 'user-1' }], error: null });

      const removed = await authService.unregisterPushToken({ userId: 'user-1', token: TOKEN });

      expect(removed).toBe(true);
      const update = mockSupabaseInstance.getCalls().find((c) => c.method === 'update');
      expect(update.args[0]).toEqual(expect.objectContaining({ push_token: null, push_token_platform: null }));
      expect(update.args[0]).not.toHaveProperty('push_enabled');
      const eqs = mockSupabaseInstance.getCalls().filter((c) => c.method === 'eq').map((c) => [c.args[0], c.args[1]]);
      expect(eqs).toEqual(expect.arrayContaining([['id', 'user-1'], ['push_token', TOKEN]]));
    });

    it('returns false (no-op) when another device has since replaced the token', async () => {
      mockSupabaseInstance.mockNextResponse({ data: [], error: null });

      await expect(authService.unregisterPushToken({ userId: 'user-1', token: TOKEN })).resolves.toBe(false);
    });

    it('surfaces database errors', async () => {
      mockSupabaseInstance.mockNextResponse({ data: null, error: { message: 'boom' } });

      await expect(authService.unregisterPushToken({ userId: 'user-1', token: TOKEN })).rejects.toThrow('boom');
    });
  });

  describe('deleteContact', () => {
    it('non-existent contactId -> NotFoundError (via .maybeSingle() no-op detection)', async () => {
      mockSupabaseInstance.mockNextResponse({ data: null, error: null });

      await expect(authService.deleteContact({ userId: 'user-1', contactId: 'missing' })).rejects.toBeInstanceOf(NotFoundError);
    });
  });

  describe('requestDataExport', () => {
    it('derives workspaceIds from active memberships and enqueues the export job', async () => {
      mockSupabaseInstance.mockNextResponse({ data: [{ workspace_id: 'ws-1' }, { workspace_id: 'ws-2' }], error: null });

      await authService.requestDataExport({ userId: 'user-1', userEmail: 'a@b.com' });

      expect(queueAddMock).toHaveBeenCalledWith(
        'export-user-data',
        expect.objectContaining({ userId: 'user-1', workspaceIds: ['ws-1', 'ws-2'] }),
        expect.objectContaining({ attempts: 2 })
      );
    });
  });
});
