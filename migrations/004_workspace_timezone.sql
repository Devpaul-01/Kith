-- 004_workspace_timezone.sql
--
-- Recurring cycles are calendar dates ("1 Jan to 31 Jan"), but "today" was
-- always the server's UTC date. For a workspace in Lagos (UTC+1) or Los Angeles
-- (UTC-8) the cycle therefore opened/closed hours away from local midnight, and a
-- payment recorded late in the evening could be filed under the wrong cycle.
--
-- Each workspace now has an IANA timezone ('Africa/Lagos', 'America/New_York'...).
-- Existing workspaces default to 'UTC', which is exactly the old behaviour, so
-- nothing changes until an admin picks a timezone. Additive and idempotent.

alter table public.workspaces
  add column if not exists timezone text not null default 'UTC';

comment on column public.workspaces.timezone is
  'IANA timezone used to decide which calendar day it is for cycle open/close, payment-to-cycle linking and overdue checks. Validated by the API.';
