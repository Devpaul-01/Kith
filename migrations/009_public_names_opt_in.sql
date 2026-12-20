-- 009_public_names_opt_in.sql
--
-- Audit EP-19 (specification discrepancy): PRODUCT_OVERVIEW.md §12 says contributor names
-- on the public page are opt-in, but containers.public_show_names defaulted to TRUE.
-- The default was harmless only because the contributor list was always empty (EP-18). Now
-- that the list works, a default of TRUE would publish member names for every new container
-- whose admin never opened the setting.
--
-- This changes the DEFAULT for NEW containers only. Existing rows are NOT modified: whether
-- a past TRUE was a deliberate choice cannot be known from the data. See REMEDIATION_REPORT.md
-- ("Deploy requirements") for the query that lists containers that already have a public
-- link and show names, so an admin or the product owner can decide whether to reset them.
--
-- Idempotent. Rollback: ALTER TABLE public.containers ALTER COLUMN public_show_names SET DEFAULT true;

ALTER TABLE public.containers ALTER COLUMN public_show_names SET DEFAULT false;
