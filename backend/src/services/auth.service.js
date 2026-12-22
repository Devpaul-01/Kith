// src/services/auth.service.js
//
// All Supabase Auth calls, DB reads/writes, and error mapping live here;
// the controller only parses req/cookies/headers, calls these functions,
// and shapes the HTTP response (including setting the refresh_token
// cookie, which stays in the controller since it's an HTTP-transport
// concern, not a business rule).

const { supabaseAdmin, supabaseAuth, createStatelessAuthClient } = require('../config/supabase');
const {
  AppError, ValidationError, UnauthorizedError, ForbiddenError, ConflictError, BusinessRuleError, NotFoundError,
} = require('../utils/errors');
const {
  generateUploadUrl, deleteFile, resolveAvatarUrl, verifyAvatarUpload, removeStaleAvatars,
} = require('./storage.service');
const { getQueue } = require('../queues');
const logger = require('../utils/logger');
const { toAuthProviderAppError } = require('../utils/authProviderError');

// ── Helpers ────────────────────────────────────────────────────────

// The only user columns any response may carry. Push tokens and lifecycle
// columns stay on the server.
const PUBLIC_USER_FIELDS = [
  'id', 'email', 'full_name', 'bio', 'country_of_residence', 'avatar_url', 'timezone',
  'preferred_language', 'auth_provider', 'push_enabled', 'email_digest_enabled', 'created_at', 'updated_at',
];

async function presentUser(user) {
  if (!user) return null;
  const out = {};
  for (const field of PUBLIC_USER_FIELDS) if (user[field] !== undefined) out[field] = user[field];
  if (out.avatar_url !== undefined) out.avatar_url = await resolveAvatarUrl(user.id, out.avatar_url);
  return out;
}

// Keeps the SQLSTATE so the error handler can answer 4xx, not 500.
function toDbError(error) {
  if (error.code === '23505') return new ConflictError('You already have this contact.');
  if (error.code === '23514') return new ValidationError('That contact is not valid.');
  return Object.assign(new Error(error.message), { code: error.code });
}

function getAuthClient() {
  if (!supabaseAuth) {
    throw new AppError(
      'SUPABASE_ANON_KEY is not configured. Auth endpoints are unavailable.',
      503,
      'SERVICE_UNAVAILABLE'
    );
  }
  return supabaseAuth;
}

// Prefers the stable `error.code` (and `error.status`) exposed by newer
// supabase-js/GoTrue versions over message-substring matching, which is
// brittle against SDK/API wording changes. Message-substring matching is
// kept as a fallback for older SDK versions / error shapes where `code`
// isn't populated.
function mapSupabaseAuthError(error) {
  const code = error?.code || '';
  const msg  = error?.message || '';

  if (code === 'user_already_exists' || msg.includes('already registered') || msg.includes('User already registered'))
    return new ConflictError('An account with this email already exists. Sign in instead.');

  if (code === 'email_not_confirmed' || msg.includes('Email not confirmed'))
    return new BusinessRuleError(
      'Please verify your email address before logging in. Check your inbox for a verification link.'
    );

  if (code === 'invalid_credentials' || msg.includes('Invalid login credentials') || msg.includes('invalid_grant'))
    return new UnauthorizedError('Invalid email or password.');

  if (code === 'over_email_send_rate_limit' || msg.includes('Email rate limit exceeded'))
    return new AppError('Too many emails sent. Please try again later.', 429, 'RATE_LIMITED');

  if (code === 'weak_password' || msg.includes('Password should be'))
    return new ValidationError(msg, 'password');

  return new AppError(msg || 'Authentication error', 400, 'AUTH_ERROR');
}

// ── Signup ────────────────────────────────────────────────────────

// A user created longer ago than this is not the account this sign-up just made.
const REPEAT_SIGNUP_AFTER_MS = 15 * 1000;

// Sends the confirmation e-mail again for a repeat sign-up. The caller must not be able to tell
// a repeat sign-up from a new one, so the only failure it may see is the same send limit a new
// sign-up can hit. For an address that is already confirmed this does nothing.
async function resendAfterRepeatSignup({ client, email }) {
  const { error } = await client.auth.resend({
    type: 'signup',
    email,
    options: { emailRedirectTo: `${process.env.FRONTEND_URL}/auth/callback` },
  });
  if (!error) return;

  const mapped = mapSupabaseAuthError(error);
  // "you can only request this once every 60 seconds": the sign-up call itself just sent one.
  const justSent = /once every \d+ seconds/i.test(error.message || '');
  if (mapped.statusCode === 429 && !justSent) throw mapped;
  if (!justSent) logger.warn('Confirmation e-mail was not re-sent on repeat sign-up', { code: error.code, status: error.status });
}

async function signup(data) {
  const client = getAuthClient();

  const { data: authData, error } = await client.auth.signUp({
    email:    data.email,
    password: data.password,
    options: {
      emailRedirectTo: `${process.env.FRONTEND_URL}/auth/callback`,
      data: {
        full_name: data.full_name,
        provider:  'email',
      },
    },
  });

  if (error) throw mapSupabaseAuthError(error);

  let profileCreated = true;

  // With e-mail confirmation on, signing up an address that already has a
  // confirmed account returns a made-up user with no identities instead of an
  // error. It has no real auth row, so there is nothing to write a profile
  // for, and the caller must see exactly what a brand-new sign-up sees.
  const isObfuscatedExistingUser = Array.isArray(authData?.user?.identities) && authData.user.identities.length === 0;

  // Someone signing up again with an address whose confirmation link they never used.
  // GoTrue answers exactly as it does for a new account (same user, no session) and, depending
  // on its settings, may not send another e-mail, which leaves the person waiting for one that
  // never comes. Make sure a link goes out (see resendAfterRepeatSignup).
  const createdAt = Date.parse(authData?.user?.created_at ?? '');
  const isRepeatSignup = !authData?.session && (
    isObfuscatedExistingUser ||
    (Number.isFinite(createdAt) && Date.now() - createdAt > REPEAT_SIGNUP_AFTER_MS)
  );
  if (isRepeatSignup) await resendAfterRepeatSignup({ client, email: data.email });

  if (authData?.user?.id && !isObfuscatedExistingUser) {
    // Insert-only (ignoreDuplicates): a repeat sign-up for an address that is
    // still unconfirmed returns the same user id, and must not rewrite the
    // name and country already stored for that account.
    const { error: dbError } = await supabaseAdmin
      .from('users')
      .upsert(
        {
          id:                   authData.user.id,
          email:                data.email,
          full_name:            data.full_name,
          country_of_residence: data.country_of_residence,
          timezone:             data.timezone,
          preferred_language:   data.preferred_language || 'en',
          auth_provider:        'email',
        },
        { onConflict: 'id', ignoreDuplicates: true }
      );

    if (dbError) {
      // Does not silently return 201 success when the profile row fails
      // to write — flags it in the response instead so the client can
      // prompt an immediate retry of POST /auth/register, which exists
      // specifically to repair exactly this state.
      logger.error('Failed to create user profile on signup — auth user exists without a profile row', {
        userId: authData.user.id,
        error:  dbError.message,
      });
      profileCreated = false;
    }
  }

  if (authData?.session) {
    return {
      status: 'session',
      body: {
        message:       profileCreated
          ? 'Account created successfully.'
          : 'Account created, but profile setup is incomplete. Please call /auth/register to finish setting up your profile.',
        profile_setup_required: !profileCreated,
        access_token:  authData.session.access_token,
        refresh_token: authData.session.refresh_token,
        expires_in:    authData.session.expires_in,
        token_type:    'Bearer',
        user: {
          id:        authData.user.id,
          email:     authData.user.email,
          full_name: data.full_name,
        },
      },
    };
  }

  return {
    status: 'pending_verification',
    body: {
      message: 'Account created. Please check your email and click the verification link before logging in.',
      email:   data.email,
      profile_setup_required: !profileCreated,
    },
  };
}

// ── Login ─────────────────────────────────────────────────────────

async function login({ data, requestId }) {
  const startTime = Date.now();

  const client = getAuthClient();

  const { data: authData, error } = await client.auth.signInWithPassword({
    email: data.email,
    password: data.password,
  });

  if (error) {
    logger.warn('Login failed', {
      requestId,
      error: error.message,
      status: error.status,
      elapsed: `${Date.now() - startTime}ms`,
    });
    throw mapSupabaseAuthError(error);
  }

  const userId = authData.user.id;

  const [userResult, membershipsResult] = await Promise.all([
    supabaseAdmin
      .from('users')
      .select('*')
      .eq('id', userId)
      .is('deleted_at', null)
      .maybeSingle(),
    supabaseAdmin
      .from('workspace_members')
      .select('id, role, workspace_id, display_name, workspaces!workspace_members_workspace_id_fkey(name, base_currency)')
      .eq('user_id', userId)
      .eq('is_active', true)
      .is('deleted_at', null),
  ]);

  // A failed lookup is not "no profile" or "no workspaces": treating it that way
  // sends an existing family member to "Create workspace" and can split their
  // data across a second, empty workspace. Fail the login so it can be retried.
  if (userResult.error || membershipsResult.error) {
    logger.error('Login lookups failed after a successful sign-in', {
      requestId,
      userId,
      userError: userResult.error?.message,
      membershipsError: membershipsResult.error?.message,
    });
    throw new AppError('We could not load your account right now. Please try again.', 503, 'SERVICE_UNAVAILABLE');
  }

  const userData = userResult.data;
  const membershipsData = membershipsResult.data || [];

  const shapedMemberships = membershipsData.map((m) => ({
    member_id: m.id,
    role: m.role,
    workspace_id: m.workspace_id,
    display_name: m.display_name,
    workspace_name: m.workspaces?.name,
    base_currency: m.workspaces?.base_currency,
  }));

  const responsePayload = {
    access_token: authData.session.access_token,
    expires_in: authData.session.expires_in,
    token_type: 'Bearer',
    user: await presentUser(userData),
    memberships: shapedMemberships,
    profile_setup_required: !userData,
    refresh_token: authData.session.refresh_token, // controller sets cookie, then strips this
  };

  logger.info('Login succeeded', {
    requestId,
    userId,
    membershipsCount: shapedMemberships.length,
    elapsed: `${Date.now() - startTime}ms`,
  });

  return responsePayload;
}

// ── Refresh ───────────────────────────────────────────────────────

async function refreshToken({ refresh_token }) {
  if (!refresh_token) {
    throw new UnauthorizedError('No refresh token provided');
  }

  // A client per call (see createStatelessAuthClient): the shared one queues
  // every user's refresh behind whichever call is slowest.
  getAuthClient(); // keeps the "auth is not configured" 503 for a missing anon key
  const client = createStatelessAuthClient();
  const { data: refreshData, error } = await client.auth.refreshSession({ refresh_token });

  // Only a rejected token ends the session (401). A provider outage or rate
  // limit must surface as 503/429 so the web client keeps the user signed in.
  if (error) {
    const mapped = toAuthProviderAppError(error, 'Invalid or expired refresh token.');
    if (mapped.statusCode !== 401) {
      logger.warn('Auth provider unavailable during token refresh', { status: error.status, code: error.code, name: error.name });
    }
    throw mapped;
  }

  return {
    access_token:  refreshData.session.access_token,
    expires_in:    refreshData.session.expires_in,
    token_type:    'Bearer',
    refresh_token: refreshData.session.refresh_token, // controller sets cookie, then strips this
  };
}

// ── Logout ────────────────────────────────────────────────────────

// auth.admin.signOut takes the user's ACCESS TOKEN (JWT), not a user id. It
// used to be called with the user id, which GoTrue rejected (only logged as a
// warning), so "log out" cleared the cookie but left the session — and the
// access token — valid until it expired (SEC-002).
async function logout({ accessToken, userId, pushToken }) {
  // A phone that signs out should stop receiving this account's notifications.
  // The model keeps one token per user, so only clear it when the request names
  // the token of the device that is signing out (another device may own it now).
  if (userId && pushToken) {
    await unregisterPushToken({ userId, token: pushToken }).catch((err) => {
      logger.warn('Could not release push token on logout', { userId, error: err.message });
    });
  }

  const { error } = await supabaseAdmin.auth.admin.signOut(accessToken, 'local');
  if (error) {
    logger.warn('Supabase signOut error', { error: error.message });
    throw new Error('Could not end the session. Please try again.');
  }
}

async function logoutAllDevices({ accessToken, userId }) {
  // "Log out of all devices" is what someone does after losing a phone, so the
  // stored push token must go too or that phone keeps getting notifications.
  if (userId) {
    const { error: pushErr } = await supabaseAdmin
      .from('users')
      .update({ push_token: null, push_token_platform: null, updated_at: new Date().toISOString() })
      .eq('id', userId);
    if (pushErr) logger.warn('Could not clear push token on logout-all', { userId, error: pushErr.message });
  }

  // 'global' scope revokes all sessions for the user, not just the current one
  const { error } = await supabaseAdmin.auth.admin.signOut(accessToken, 'global');
  if (error) {
    logger.warn('Supabase global signOut error', { error: error.message });
    throw new Error('Could not end your sessions. Please try again.');
  }
}

// ── Forgot password ───────────────────────────────────────────────

async function forgotPassword({ email, requestId }) {
  const client = getAuthClient();

  const { error } = await client.auth.resetPasswordForEmail(email, {
    redirectTo: `${process.env.FRONTEND_URL}/auth/reset-password`,
  });

  // The caller still gets the same answer for every outcome (so the endpoint
  // cannot be used to find out which addresses have accounts), but a failure to
  // send must not be invisible to us: a rising rate of these is the signal that
  // mail delivery is down and nobody can reset their password.
  if (error) {
    logger.error('Password reset email was not sent', {
      requestId, code: error.code, status: error.status, message: error.message,
    });
  }
}

// ── Resend verification email ─────────────────────────────────────
//
// Sends the signup confirmation email again. This is deliberately separate
// from forgotPassword: that one sends a password-reset email, which is the
// wrong message for someone who has not confirmed their address yet.
//
// Like forgotPassword it never reveals whether an account exists, so every
// outcome looks the same to the caller. The one exception is Supabase's own
// send rate limit, which is surfaced as a 429 so the person knows to wait
// instead of waiting for an email that will not arrive.

async function resendVerification({ email, requestId }) {
  const client = getAuthClient();

  const { error } = await client.auth.resend({
    type: 'signup',
    email,
    options: { emailRedirectTo: `${process.env.FRONTEND_URL}/auth/callback` },
  });

  if (!error) return;

  const mapped = mapSupabaseAuthError(error);
  if (mapped.statusCode === 429) throw mapped;

  logger.error('Resend verification email did not send', { requestId, code: error.code, status: error.status });
}

// ── Reset password (recovery-link flow only) ────────────────────────
//
// Only a session created by a password-recovery e-mail may call this, not
// any currently-valid access token. The proof is the JWT's `amr`
// (Authentication Methods Reference) claim.
//
// GoTrue labels the session created by an e-mailed recovery link with the
// method `otp` (the `recovery` method only appears in the PKCE flow, which
// this app does not use). So `recovery` is accepted as-is, and `otp` is
// accepted only while it is fresh: a session that came from an e-mail
// verification link some time ago must not be able to change the password.
// The amr timestamp is used (not `iat`) because `iat` is renewed on every
// token refresh, while the amr entry keeps the time the link was used.

const RECOVERY_OTP_MAX_AGE_SECONDS = 15 * 60;

function isRecoverySession(authorizationHeader, nowSeconds = Math.floor(Date.now() / 1000)) {
  try {
    const header = authorizationHeader || '';
    const token  = header.slice(7);
    const payloadSegment = token.split('.')[1];
    if (!payloadSegment) return false;
    const payload = JSON.parse(Buffer.from(payloadSegment, 'base64url').toString('utf8'));
    const amr = Array.isArray(payload.amr) ? payload.amr : [];

    if (amr.some((entry) => entry?.method === 'recovery')) return true;

    return amr.some((entry) => {
      if (entry?.method !== 'otp') return false;
      const ts = Number(entry.timestamp);
      if (!Number.isFinite(ts) || ts <= 0) return false;
      const age = nowSeconds - ts;
      return age >= -60 && age <= RECOVERY_OTP_MAX_AGE_SECONDS;
    });
  } catch (err) {
    logger.warn('Failed to decode JWT for recovery-session check', { error: err.message });
    return false;
  }
}

async function resetPassword({ authorizationHeader, password, userId }) {
  if (!isRecoverySession(authorizationHeader)) {
    throw new ForbiddenError(
      'This endpoint can only be used with a password-recovery link. ' +
      'To change your password while logged in, use /auth/change-password instead.'
    );
  }

  const { error } = await supabaseAdmin.auth.admin.updateUserById(userId, { password });
  if (error) throw mapSupabaseAuthError(error);
}

// ── Change password (logged-in user, requires current password) ────
//
// Verifies current_password by attempting a real sign-in before allowing
// the change — an attacker holding a stolen access token but not the
// account password cannot use this to lock the real owner out.

async function changePassword({ userEmail, userId, current_password, new_password }) {
  const client = getAuthClient();

  const { error: verifyErr } = await client.auth.signInWithPassword({
    email:    userEmail,
    password: current_password,
  });
  if (verifyErr) throw new UnauthorizedError('Current password is incorrect.');

  const { error } = await supabaseAdmin.auth.admin.updateUserById(userId, { password: new_password });
  if (error) throw mapSupabaseAuthError(error);

  // Updating the password revokes every session, including the one that made the
  // request, which used to sign the user out right after "Password updated". Sign
  // in again with the new password so this device keeps a session and only the
  // other devices are signed out. Returns null if that fails; the caller then
  // tells the user to sign in again.
  try {
    const { data, error: reSignInErr } = await createStatelessAuthClient().auth.signInWithPassword({
      email:    userEmail,
      password: new_password,
    });
    if (reSignInErr || !data?.session) {
      logger.warn('Could not start a new session after password change', { userId, error: reSignInErr?.message });
      return null;
    }
    return {
      access_token:  data.session.access_token,
      expires_in:    data.session.expires_in,
      token_type:    'Bearer',
      refresh_token: data.session.refresh_token, // controller sets cookie, then strips this
    };
  } catch (err) {
    logger.warn('Could not start a new session after password change', { userId, error: err.message });
    return null;
  }
}

// ── Google OAuth URL ──────────────────────────────────────────────
//
// `redirect_to` is only honored if it starts with our own FRONTEND_URL
// origin, or matches an explicitly configured mobile deep-link scheme —
// otherwise it's a textbook OAuth open-redirect.

function isAllowedGoogleRedirect(url) {
  if (!url) return false;
  let parsed;
  try { parsed = new URL(url); } catch { return false; }

  // Compare parsed origins, not string prefixes: startsWith(FRONTEND_URL) accepts
  // https://app.example.com.evil.com when FRONTEND_URL is https://app.example.com.
  try {
    if (parsed.origin === new URL(process.env.FRONTEND_URL).origin) return true;
  } catch { /* FRONTEND_URL unparsable: fall through to deep-link schemes */ }

  const allowedSchemes = (process.env.ALLOWED_DEEPLINK_SCHEMES || '')
    .split(',').map((s) => s.trim()).filter(Boolean)
    .map((s) => { const p = s.replace(/\/.*$/, ''); return p.endsWith(':') ? p : `${p}:`; });
  return allowedSchemes.includes(parsed.protocol);
}

async function getGoogleAuthUrl({ requestedRedirect, requestIp }) {
  const defaultRedirect = `${process.env.FRONTEND_URL}/auth/callback`;
  const redirectTo      = isAllowedGoogleRedirect(requestedRedirect) ? requestedRedirect : defaultRedirect;

  if (requestedRedirect && redirectTo !== requestedRedirect) {
    logger.warn('Rejected disallowed redirect_to on /auth/google/url', { requestedRedirect, ip: requestIp });
  }

  const url = new URL(`${process.env.SUPABASE_URL}/auth/v1/authorize`);
  url.searchParams.set('provider', 'google');
  url.searchParams.set('redirect_to', redirectTo);
  // Without this, Google silently reuses whichever account the browser is
  // already signed into, so after logging out the user is signed straight back
  // in and never gets to choose (or switch) accounts.
  url.searchParams.set('prompt', 'select_account');

  return { url: url.toString(), provider: 'google' };
}

// ── Google OAuth callback ─────────────────────────────────────────

async function googleCallback({ code }) {
  if (!code) throw new ValidationError('code is required', 'code');

  const client = getAuthClient();
  const { data, error } = await client.auth.exchangeCodeForSession(code);
  if (error) throw mapSupabaseAuthError(error);

  const session = data.session;
  const user    = data.user;

  if (user?.id) {
    const { error: dbError } = await supabaseAdmin.from('users').upsert({
      id:            user.id,
      email:         user.email,
      full_name:     user.user_metadata?.full_name || user.user_metadata?.name || null,
      avatar_url:    user.user_metadata?.avatar_url || user.user_metadata?.picture || null,
      auth_provider: 'google',
    }, { onConflict: 'id' });

    if (dbError) {
      // Same orphaned-profile risk as email signup.
      logger.error('Failed to upsert user profile on Google OAuth callback', { userId: user.id, error: dbError.message });
    }
  }

  return {
    access_token:  session.access_token,
    expires_in:    session.expires_in,
    token_type:    'Bearer',
    user: { id: user.id, email: user.email },
    refresh_token: session.refresh_token, // controller sets cookie, then strips this
  };
}

// ── Verify email ─────────────────────────────────────────────────

async function verifyEmail({ token_hash, type }) {
  if (!token_hash) throw new ValidationError('token_hash is required', 'token_hash');

  const client = getAuthClient();
  const { data, error } = await client.auth.verifyOtp({ token_hash, type: type || 'email' });
  if (error) throw mapSupabaseAuthError(error);

  return {
    message:       'Email verified successfully.',
    access_token:  data.session?.access_token,
    refresh_token: data.session?.refresh_token,
    expires_in:    data.session?.expires_in,
    token_type:    'Bearer',
  };
}

// ── Register / upsert profile ─────────────────────────────────────

async function register({ userId, email, bodyRaw, parseRegisterSchema }) {
  // Idempotent: this is called as "make sure a profile exists" after every
  // e-mail-link and Google sign-in. An existing profile belongs to the user
  // (they may have edited it since), so it is returned untouched; the upsert
  // below only runs to create a missing row.
  const { data: existing, error: existingErr } = await supabaseAdmin
    .from('users')
    .select('*')
    .eq('id', userId)
    .is('deleted_at', null)
    .maybeSingle();
  if (existingErr) throw new Error(existingErr.message);
  if (existing) return presentUser(existing);

  const { data: { user: sbUser }, error: sbErr } =
    await supabaseAdmin.auth.admin.getUserById(userId);
  if (sbErr) logger.warn('Could not fetch Supabase user metadata', { userId });

  const userMeta = sbUser?.user_metadata || {};
  const appMeta  = sbUser?.app_metadata  || {};
  const provider = appMeta.provider || userMeta.provider || 'email';
  const isOAuth  = provider !== 'email';

  let bodyData = {};
  try {
    bodyData = parseRegisterSchema(bodyRaw);
  } catch (validationErr) {
    if (!isOAuth) throw validationErr;
  }

  const fullName = bodyData.full_name || userMeta.full_name || userMeta.name || null;
  if (!fullName && !isOAuth) throw new ValidationError('full_name is required', 'full_name');

  const countryOfResidence = bodyData.country_of_residence || null;
  const timezone           = bodyData.timezone             || null;
  const preferredLanguage  = bodyData.preferred_language   || 'en';
  const avatarUrl          = userMeta.avatar_url || userMeta.picture || null;
  const dbProvider         = isOAuth && provider === 'google' ? 'google' : 'email';

  const { data, error } = await supabaseAdmin
    .from('users')
    .upsert(
      {
        id:                   userId,
        email,
        full_name:            fullName,
        country_of_residence: countryOfResidence,
        timezone,
        preferred_language:   preferredLanguage,
        avatar_url:           avatarUrl,
        auth_provider:        dbProvider,
      },
      { onConflict: 'id' }
    )
    .select()
    .single();

  if (error) throw new Error(error.message);
  return presentUser(data);
}

// ── Get current user ──────────────────────────────────────────────

async function getMe({ userId, dbUser }) {
  const { data: membershipsData, error: mErr } = await supabaseAdmin
    .from('workspace_members')
    .select('id, role, workspace_id, display_name, workspaces!workspace_members_workspace_id_fkey(name, base_currency)')
    .eq('user_id', userId)
    .eq('is_active', true)
    .is('deleted_at', null);

  if (mErr) throw new Error(mErr.message);

  const shapedMemberships = (membershipsData || []).map((m) => ({
    member_id:      m.id,
    role:           m.role,
    workspace_id:   m.workspace_id,
    display_name:   m.display_name,
    workspace_name: m.workspaces?.name,
    base_currency:  m.workspaces?.base_currency,
  }));

  return { user: await presentUser(dbUser), memberships: shapedMemberships };
}

// ── Update profile ─────────────────────────────────────────────────

const PROFILE_UPDATE_ALLOWED_FIELDS = [
  'full_name', 'bio', 'country_of_residence', 'timezone',
  'avatar_url', 'push_enabled', 'email_digest_enabled', 'preferred_language',
];

async function updateProfile({ userId, data }) {
  const updates = {};
  for (const field of PROFILE_UPDATE_ALLOWED_FIELDS) {
    if (data[field] !== undefined) updates[field] = data[field];
  }

  if (!Object.keys(updates).length) {
    const { data: user } = await supabaseAdmin
      .from('users').select('*').eq('id', userId).single();
    return presentUser(user);
  }

  const newAvatar = updates.avatar_url;
  let previousAvatar = null;
  if (newAvatar !== undefined) {
    // Nothing is changed or deleted until the new file is known to be good.
    await verifyAvatarUpload(userId, newAvatar);
    const { data: current, error: readError } = await supabaseAdmin
      .from('users').select('avatar_url').eq('id', userId).single();
    if (readError) throw new Error(readError.message);
    previousAvatar = current?.avatar_url;
  }

  updates.updated_at = new Date().toISOString();
  const { data: user, error } = await supabaseAdmin
    .from('users')
    .update(updates)
    .eq('id', userId)
    .select()
    .single();

  if (error) {
    if (newAvatar !== undefined) await discardUnsavedAvatar(userId, newAvatar);
    throw toDbError(error);
  }

  if (newAvatar !== undefined) await removeStaleAvatars(userId, { keep: newAvatar, previous: previousAvatar });
  return presentUser(user);
}

// Delete an upload whose save failed, but only once the row is confirmed not to
// point at it (a lost response can hide a successful write).
async function discardUnsavedAvatar(userId, filePath) {
  try {
    const { data, error } = await supabaseAdmin.from('users').select('avatar_url').eq('id', userId).single();
    if (error || data?.avatar_url === filePath) return;
    await deleteFile(filePath);
  } catch (err) {
    logger.warn('Could not remove unsaved avatar', { userId, error: err.message });
  }
}

// ── Avatar upload URL ─────────────────────────────────────────────

async function getAvatarUploadUrl({ userId, filename, contentType, fileSize }) {
  return generateUploadUrl({
    userId,
    folder:      'avatars',
    filename,
    contentType,
    fileSize,
    fileType:    'avatar',
  });
}

// ── Contacts ─────────────────────────────────────────────────────

async function getUserContacts({ userId }) {
  const { data, error } = await supabaseAdmin
    .from('user_contacts')
    .select('*')
    .eq('user_id', userId)
    .order('created_at', { ascending: false });

  if (error) throw new Error(error.message);
  return data || [];
}

// upsert_primary_contact runs the is_primary=false demotion and the
// upsert atomically, so two concurrent calls can't both end up with
// is_primary=true for the same contact type.
async function upsertContact({ userId, type, value, label, country_code, is_primary }) {
  const { data, error } = await supabaseAdmin.rpc('upsert_primary_contact', {
    p_user_id:      userId,
    p_type:         type,
    p_value:        value,
    p_label:        label        || null,
    p_country_code: country_code || null,
    p_is_primary:   is_primary   || false,
  });

  if (error) throw toDbError(error);
  return data;
}

async function updateContact({ userId, contactId, changes }) {
  const { data, error } = await supabaseAdmin.rpc('update_user_contact', {
    p_user_id:    userId,
    p_contact_id: contactId,
    // null means "clear" for label and country_code; the function stores '' as NULL.
    p_changes:    Object.fromEntries(
      Object.entries(changes).filter(([, v]) => v !== undefined).map(([k, v]) => [k, v === null ? '' : v])
    ),
  });

  if (error) throw toDbError(error);
  if (!data) throw new NotFoundError('Contact not found');
  return data;
}
// .select('id').maybeSingle() detects a no-op delete (nothing matched) so
// a non-existent contactId returns 404 instead of a false-positive 200.
async function deleteContact({ userId, contactId }) {
  const { data, error } = await supabaseAdmin
    .from('user_contacts')
    .delete()
    .eq('id', contactId)
    .eq('user_id', userId)
    .select('id')
    .maybeSingle();

  if (error) throw new Error(error.message);
  if (!data) throw new NotFoundError('Contact not found');
}

// Single atomic RPC (replace_user_contacts_atomic) instead of a separate
// DELETE-by-type followed by a batch UPSERT, closing the window where a
// failed upsert after a successful delete could lose contact methods
// with no rollback.
async function updateContacts({ userId, contacts }) {
  const types = [...new Set(contacts.map((c) => c.type))];

  const { data: resultContacts, error } = await supabaseAdmin.rpc('replace_user_contacts_atomic', {
    p_user_id:  userId,
    p_types:    types,
    p_contacts: contacts.map((contact) => ({
      type:         contact.type,
      label:        contact.label        || null,
      value:        contact.value,
      country_code: contact.country_code || null,
      is_primary:   contact.is_primary   ?? false,
    })),
  });

  if (error) throw toDbError(error);
  return resultContacts || [];
}

// ── Push token / notification prefs ───────────────────────────────

async function registerPushToken({ userId, token, platform }) {
  const now = new Date().toISOString();

  // A push token identifies one browser/app install, not a person. If a
  // different account registered this same token earlier on a shared
  // device (and never unregistered), release it first, otherwise that
  // account's notifications would keep arriving on this user's screen.
  const { error: releaseError } = await supabaseAdmin
    .from('users')
    .update({ push_token: null, push_token_platform: null, updated_at: now })
    .eq('push_token', token)
    .neq('id', userId);

  if (releaseError) throw new Error(releaseError.message);

  const { error } = await supabaseAdmin
    .from('users')
    .update({
      push_token:          token,
      push_token_platform: platform,
      push_enabled:        true,
      updated_at:          now,
    })
    .eq('id', userId);

  if (error) throw new Error(error.message);
}

/**
 * Detach a device's push token (logout, or turning push off on this
 * device). Matches on BOTH user and token, so a device that was already
 * superseded by another one cannot unregister the newer device's token.
 * push_enabled (the preference) is deliberately left alone; use
 * updateNotificationPrefs for that.
 * @returns {Promise<boolean>} whether a token was actually removed
 */
async function unregisterPushToken({ userId, token }) {
  const { data, error } = await supabaseAdmin
    .from('users')
    .update({ push_token: null, push_token_platform: null, updated_at: new Date().toISOString() })
    .eq('id', userId)
    .eq('push_token', token)
    .select('id');

  if (error) throw new Error(error.message);
  return (data || []).length > 0;
}

async function updateNotificationPrefs({ userId, push_enabled, email_digest_enabled }) {
  const updates = {};
  if (push_enabled         !== undefined) updates.push_enabled         = push_enabled;
  if (email_digest_enabled !== undefined) updates.email_digest_enabled = email_digest_enabled;

  if (Object.keys(updates).length) {
    updates.updated_at = new Date().toISOString();
    const { error } = await supabaseAdmin
      .from('users').update(updates).eq('id', userId);
    if (error) throw new Error(error.message);
  }

  const { data: prefs, error } = await supabaseAdmin
    .from('users')
    .select('push_enabled, email_digest_enabled')
    .eq('id', userId)
    .single();

  if (error) throw new Error(error.message);
  return prefs;
}

// ── Request data export (GDPR) ───────────────────────────────────

async function requestDataExport({ userId, userEmail }) {
  const { data: memberships } = await supabaseAdmin
    .from('workspace_members')
    .select('workspace_id')
    .eq('user_id', userId)
    .eq('is_active', true)
    .is('deleted_at', null);

  const workspaceIds = (memberships || []).map((m) => m.workspace_id);

  await getQueue('data-export-queue').add(
    'export-user-data',
    { userId, userEmail, workspaceIds },
    { attempts: 2, backoff: { type: 'exponential', delay: 10000 } }
  );
}

module.exports = {
  mapSupabaseAuthError,
  isRecoverySession,
  isAllowedGoogleRedirect,
  signup,
  login,
  refreshToken,
  logout,
  logoutAllDevices,
  forgotPassword,
  resendVerification,
  resetPassword,
  changePassword,
  getGoogleAuthUrl,
  googleCallback,
  verifyEmail,
  register,
  getMe,
  updateProfile,
  getAvatarUploadUrl,
  getUserContacts,
  upsertContact,
  updateContact,
  deleteContact,
  updateContacts,
  registerPushToken,
  unregisterPushToken,
  updateNotificationPrefs,
  requestDataExport,
};
