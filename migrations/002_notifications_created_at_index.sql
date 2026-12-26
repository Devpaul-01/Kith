-- Supports the notification retention scan (oldest-first, created_at < cutoff).
-- Safe on existing data; no rows are modified.
-- Rollback: DROP INDEX IF EXISTS public.idx_notifications_created_at;
CREATE INDEX IF NOT EXISTS idx_notifications_created_at ON public.notifications USING btree (created_at);
