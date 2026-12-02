-- Add per-note lock flag to prevent accidental edits until unlocked.
begin;

alter table public.pages add column if not exists is_locked boolean not null default false;

commit;
