'use strict';
// Test runs only. Preloaded into the backend when it runs against the local
// database stand-in (@supabase/lite 0.11.0), to remove two places where the
// stand-in differs from PostgREST. The app's own code is not changed. Neither
// point has been confirmed against a real PostgREST server, so a passing run
// says nothing about them. local-db-adapter.sql covers a third.
//
// 1. Embeds. The stand-in treats any table holding foreign keys to both sides as
//    a many-to-many junction, so embedding `workspaces` from `workspace_members`
//    is refused as ambiguous. PostgREST only does that when those keys are part
//    of the junction's composite primary key, which no table in this schema has.
//    This names the one relationship PostgREST would use.
// 2. Timestamps. Table reads come back in Postgres text form
//    ("2026-01-02 03:04:05+00"); PostgREST returns ISO 8601, which the backend
//    validates. They are rewritten to ISO 8601.

if (process.env.NODE_ENV === 'production') {
  throw new Error('local-db-adapter is for end-to-end test runs only');
}

const target = new URL(process.env.SUPABASE_URL || 'http://127.0.0.1:54321');
if (!['127.0.0.1', 'localhost'].includes(target.hostname)) {
  throw new Error('local-db-adapter only runs against a local database stand-in');
}

const realFetch = globalThis.fetch;

function nameRelationship(href) {
  const url = new URL(href);
  if (url.origin !== target.origin || url.pathname !== '/rest/v1/workspace_members') return href;
  const select = url.searchParams.get('select');
  if (!select) return href;
  const named = select.replace(
    /(^|[,(:])workspaces(!inner)?\(/g,
    (_, before, inner = '') => `${before}workspaces!workspace_members_workspace_id_fkey${inner}(`,
  );
  if (named === select) return href;
  url.searchParams.set('select', named);
  return url.href;
}

const POSTGRES_TIMESTAMP = /"(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}(?:\.\d+)?)([+-]\d{2})(?::?(\d{2}))?"/g;

async function isoTimestamps(response) {
  if (!(response.headers.get('content-type') || '').includes('json')) return response;
  if ([101, 204, 205, 304].includes(response.status)) return response;
  const body = (await response.text()).replace(
    POSTGRES_TIMESTAMP,
    (_, date, time, hours, minutes = '00') => `"${date}T${time}${hours}:${minutes}"`,
  );
  const headers = new Headers(response.headers);
  headers.delete('content-length');
  headers.delete('content-encoding');
  return new Response(body, { status: response.status, statusText: response.statusText, headers });
}

globalThis.fetch = async function adaptedFetch(input, init) {
  const isHref = typeof input === 'string' || input instanceof URL;
  const href = isHref ? String(input) : input.url;
  if (new URL(href).origin !== target.origin) return realFetch(input, init);
  const response = await realFetch(isHref ? nameRelationship(href) : input, init);
  return new URL(href).pathname.startsWith('/rest/') ? isoTimestamps(response) : response;
};
