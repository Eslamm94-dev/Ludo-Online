-- Stands in for Supabase Realtime in local tests only.
create function public.t_notify() returns trigger language plpgsql as
  $$ begin perform pg_notify('room', new.id::text); return new; end $$;
create trigger t_notify after insert or update on public.rooms for each row execute function public.t_notify();
