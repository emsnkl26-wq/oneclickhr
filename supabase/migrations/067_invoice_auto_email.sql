-- ============================================================================
-- 067_invoice_auto_email.sql
--
-- Workspace-level opt-in for emailing invoices to the Bill To contact at the
-- moment they are created. Off by default: an org that was not opting in
-- before should not start sending email on upgrade. Each invoice form has a
-- per-invoice override so one invoice can be held back, or an invoice can be
-- sent from a workspace that normally does not auto-email.
-- ============================================================================

alter table public.tenants
  add column if not exists auto_email_invoices boolean not null default false;

comment on column public.tenants.auto_email_invoices is
  'When true, a newly created invoice is emailed to its Bill To contact (or '
  'the vendor fallback) unless the invoice form overrides it off.';

-- signed_at / signatures on generated documents (067 also covers the signing
-- feature) go in the next migration — this one stays focused on auto-email.
