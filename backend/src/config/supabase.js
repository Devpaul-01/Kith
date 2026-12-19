// src/config/supabase.js
const { createClient } = require('@supabase/supabase-js');
const logger = require('../utils/logger');

const supabaseUrl      = process.env.SUPABASE_URL;
const serviceRoleKey   = process.env.SUPABASE_SERVICE_ROLE_KEY;
const anonKey          = process.env.SUPABASE_ANON_KEY;

if (!supabaseUrl || !serviceRoleKey) {
  logger.error('Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY');
  process.exit(1);
}

if (!anonKey) {
  logger.warn('SUPABASE_ANON_KEY not set — auth endpoints (login, signup) will not work');
}

// ── Service-role client (admin) ────────────────────────────────────
// Bypasses RLS. NEVER expose this key to clients.
const supabaseAdmin = createClient(supabaseUrl, serviceRoleKey, {
  auth: { persistSession: false, autoRefreshToken: false },
  db:   { schema: 'public' },
});

// ── Anon client ────────────────────────────────────────────────────
// Safe for user-facing auth operations (signIn, signUp, resetPassword).
const supabaseAuth = anonKey
  ? createClient(supabaseUrl, anonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    })
  : null;

// ── Per-call anon client ───────────────────────────────────────────
// The shared client above serialises calls like refreshSession() through an
// internal lock, so one slow refresh made every other user's refresh wait.
// A throw-away client per call has no shared lock, and the fetch timeout
// stops a hung auth server from holding the request open indefinitely.
const AUTH_REQUEST_TIMEOUT_MS = 10 * 1000;

function createStatelessAuthClient() {
  if (!anonKey) return null;
  return createClient(supabaseUrl, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: {
      fetch: (input, init = {}) =>
        fetch(input, { ...init, signal: init.signal || AbortSignal.timeout(AUTH_REQUEST_TIMEOUT_MS) }),
    },
  });
}

// Backward-compat alias
const supabase = supabaseAdmin;

module.exports = { supabase, supabaseAdmin, supabaseAuth, createStatelessAuthClient };
