-- Ludo Party: database, game rules and security for Supabase.
-- Run this whole file once in the Supabase SQL Editor. It is safe to run again.
--
-- Security model: players never write to a table. Every action is a function
-- below, which locks the room, checks who is calling, and applies the rules.
-- Dice are rolled here, never in the browser.

---------------------------------------------------------------- tables
create table if not exists public.rooms (
  id          uuid primary key default gen_random_uuid(),
  code        text not null unique,
  host        uuid not null,
  status      text not null default 'lobby' check (status in ('lobby','playing','finished')),
  max_players int  not null default 4 check (max_players between 2 and 4),
  is_public   boolean not null default false,
  game        int not null default 0,
  state       jsonb,
  turn_at     timestamptz,
  version     bigint not null default 1,
  updated_at  timestamptz not null default now()
);

create table if not exists public.players (
  room_id   uuid not null references public.rooms(id) on delete cascade,
  user_id   uuid not null,
  seat      int  not null check (seat between 0 and 3),
  nickname  text not null,
  avatar    text not null,
  ready     boolean not null default false,
  rematch   boolean not null default false,
  has_left  boolean not null default false,
  last_seen timestamptz not null default now(),
  primary key (room_id, user_id),
  unique (room_id, seat)
);

create table if not exists public.messages (
  id       bigint generated always as identity primary key,
  room_id  uuid not null references public.rooms(id) on delete cascade,
  user_id  uuid not null,
  seat     int not null,
  nickname text not null,
  avatar   text not null,
  body     text not null,
  at       timestamptz not null default now()
);
create index if not exists messages_room on public.messages(room_id, id);

create table if not exists public.reactions (
  id       bigint generated always as identity primary key,
  room_id  uuid not null references public.rooms(id) on delete cascade,
  user_id  uuid not null,
  seat     int not null,
  nickname text not null,
  emoji    text not null,
  at       timestamptz not null default now()
);
create index if not exists reactions_room on public.reactions(room_id, id);

---------------------------------------------------------------- pure rules
-- Token progress: -1 yard, 0..50 shared track, 51..55 home column, 56 home.
-- These mirror js/rules.js exactly (tests/parity.mjs compares them).

create or replace function public.ludo_new_state(p_seats int[]) returns jsonb
language sql immutable as $$
  select jsonb_build_object(
    'seats', to_jsonb(p_seats),
    'tokens', '[[-1,-1,-1,-1],[-1,-1,-1,-1],[-1,-1,-1,-1],[-1,-1,-1,-1]]'::jsonb,
    'turn', p_seats[1], 'phase', 'roll', 'die', null, 'sixes', 0,
    'valid', '[]'::jsonb, 'rankings', '[]'::jsonb, 'left', '[]'::jsonb,
    'seq', 0, 'events', '[]'::jsonb)
$$;

create or replace function public.ludo_event(s jsonb, ev jsonb) returns jsonb
language plpgsql immutable as $$
declare n int := (s->>'seq')::int + 1; evs jsonb;
begin
  evs := (s->'events') || jsonb_build_array(ev || jsonb_build_object('seq', n));
  while jsonb_array_length(evs) > 12 loop evs := evs - 0; end loop;
  return s || jsonb_build_object('seq', n, 'events', evs);
end $$;

create or replace function public.ludo_valid(s jsonb, p_seat int, p_die int) returns jsonb
language sql immutable as $$
  select coalesce(jsonb_agg(i - 1 order by i), '[]'::jsonb)
  from jsonb_array_elements_text(s->'tokens'->p_seat) with ordinality as t(v, i)
  where (v::int = -1 and p_die = 6) or (v::int >= 0 and v::int < 56 and v::int + p_die <= 56)
$$;

create or replace function public.ludo_active(s jsonb) returns int[]
language sql immutable as $$
  select coalesce(array_agg(v::int order by v::int), '{}')
  from jsonb_array_elements_text(s->'seats') v
  where not (s->'rankings') @> to_jsonb(v::int) and not (s->'left') @> to_jsonb(v::int)
$$;

create or replace function public.ludo_pass_turn(s jsonb) returns jsonb
language plpgsql immutable as $$
declare cur int := (s->>'turn')::int; act int[] := public.ludo_active(s); k int;
begin
  for k in 1..4 loop
    if ((cur + k) % 4) = any(act) then
      return s || jsonb_build_object('turn', (cur + k) % 4, 'phase', 'roll', 'die', null,
                                     'sixes', 0, 'valid', '[]'::jsonb);
    end if;
  end loop;
  return s;
end $$;

create or replace function public.ludo_again(s jsonb) returns jsonb
language sql immutable as $$
  select s || jsonb_build_object('phase', 'roll', 'die', null, 'valid', '[]'::jsonb)
$$;

-- Ends the game once at most one player is still racing.
create or replace function public.ludo_check_over(s jsonb) returns jsonb
language plpgsql immutable as $$
declare act int[] := public.ludo_active(s); r jsonb := s->'rankings'; i int;
begin
  if s->>'phase' = 'over' or coalesce(array_length(act, 1), 0) > 1 then return s; end if;
  if array_length(act, 1) = 1 then r := r || to_jsonb(act[1]); end if;
  for i in reverse jsonb_array_length(s->'left') - 1 .. 0 loop
    if not r @> (s->'left'->i) then r := r || jsonb_build_array(s->'left'->i); end if;
  end loop;
  s := s || jsonb_build_object('rankings', r, 'phase', 'over', 'die', null, 'valid', '[]'::jsonb);
  return public.ludo_event(s, jsonb_build_object('type', 'over'));
end $$;

create or replace function public.ludo_roll(s jsonb, p_die int) returns jsonb
language plpgsql immutable as $$
declare seat int := (s->>'turn')::int; sixes int; v jsonb;
begin
  sixes := case when p_die = 6 then (s->>'sixes')::int + 1 else 0 end;
  s := s || jsonb_build_object('sixes', sixes);
  s := public.ludo_event(s, jsonb_build_object('type','roll','seat',seat,'die',p_die));
  if sixes >= 3 then
    s := public.ludo_event(s, jsonb_build_object('type','forfeit','seat',seat));
    return public.ludo_pass_turn(s);
  end if;
  v := public.ludo_valid(s, seat, p_die);
  if jsonb_array_length(v) = 0 then
    s := public.ludo_event(s, jsonb_build_object('type','pass','seat',seat,'die',p_die));
    if p_die = 6 then return public.ludo_again(s); end if;
    return public.ludo_pass_turn(s);
  end if;
  return s || jsonb_build_object('phase','move','die',p_die,'valid',v);
end $$;

create or replace function public.ludo_move(s jsonb, p_token int) returns jsonb
language plpgsql immutable as $$
declare
  seat int := (s->>'turn')::int; die int := (s->>'die')::int;
  starts int[] := array[0,13,26,39]; safe int[] := array[0,8,13,21,26,34,39,47];
  old_p int; new_p int; sq int; o int; i int; p int; caps jsonb := '[]';
  done boolean;
begin
  old_p := (s->'tokens'->seat->>p_token)::int;
  new_p := case when old_p = -1 then 0 else old_p + die end;
  s := jsonb_set(s, array['tokens', seat::text, p_token::text], to_jsonb(new_p));
  if new_p <= 50 then
    sq := (starts[seat+1] + new_p) % 52;
    if not sq = any(safe) then
      foreach o in array public.ludo_active(s) loop
        continue when o = seat;
        for i in 0..3 loop
          p := (s->'tokens'->o->>i)::int;
          if p between 0 and 50 and (starts[o+1] + p) % 52 = sq then
            s := jsonb_set(s, array['tokens', o::text, i::text], '-1');
            caps := caps || jsonb_build_object('seat',o,'token',i,'from',p);
          end if;
        end loop;
      end loop;
    end if;
  end if;
  s := public.ludo_event(s, jsonb_build_object('type','move','seat',seat,'token',p_token,
         'die',die,'from',old_p,'to',new_p,'captures',caps,'home',new_p = 56));
  select bool_and(v::int = 56) into done from jsonb_array_elements_text(s->'tokens'->seat) v;
  if done then
    s := jsonb_set(s, '{rankings}', (s->'rankings') || to_jsonb(seat));
    s := public.ludo_event(s, jsonb_build_object('type','finish','seat',seat,
           'place', jsonb_array_length(s->'rankings')));
    s := public.ludo_check_over(s);
    if s->>'phase' = 'over' then return s; end if;
    return public.ludo_pass_turn(s);
  end if;
  if die = 6 then return public.ludo_again(s); end if;
  return public.ludo_pass_turn(s);
end $$;

create or replace function public.ludo_leave(s jsonb, p_seat int) returns jsonb
language plpgsql immutable as $$
begin
  if s->>'phase' = 'over' or (s->'left') @> to_jsonb(p_seat)
     or (s->'rankings') @> to_jsonb(p_seat) then return s; end if;
  s := jsonb_set(s, '{left}', (s->'left') || to_jsonb(p_seat));
  s := jsonb_set(s, array['tokens', p_seat::text], '[-1,-1,-1,-1]');
  s := public.ludo_event(s, jsonb_build_object('type','left','seat',p_seat));
  s := public.ludo_check_over(s);
  if s->>'phase' <> 'over' and (s->>'turn')::int = p_seat then s := public.ludo_pass_turn(s); end if;
  return s;
end $$;

-- Which token to play for someone who ran out of time.
create or replace function public.ludo_auto(s jsonb) returns int
language plpgsql immutable as $$
declare i int; best int; best_score int := -1; score int; p int; after jsonb; ev jsonb;
begin
  for i in select v::int from jsonb_array_elements_text(s->'valid') v loop
    p := (s->'tokens'->((s->>'turn')::int)->>i)::int;
    after := public.ludo_move(s, i);
    select e into ev from jsonb_array_elements(after->'events') e
      where e->>'type' = 'move' order by (e->>'seq')::int desc limit 1;
    score := case when jsonb_array_length(ev->'captures') > 0 then 1000
                  when (ev->>'home')::boolean then 900
                  when p = -1 then 800 else p end;
    if score > best_score then best := i; best_score := score; end if;
  end loop;
  return best;
end $$;

---------------------------------------------------------------- helpers
create or replace function public.ludo_uid() returns uuid
language plpgsql stable as $$
begin
  if auth.uid() is null then raise exception 'Please sign in first'; end if;
  return auth.uid();
end $$;

create or replace function public.ludo_die() returns int
language plpgsql volatile as $$
declare n bigint;
begin
  loop -- rejection sampling keeps all six faces equally likely
    n := ('x' || substr(replace(gen_random_uuid()::text,'-',''),1,7))::bit(28)::bigint;
    exit when n < 268435452;
  end loop;
  return (n % 6)::int + 1;
end $$;

create or replace function public.ludo_clean_name(p text) returns text
language sql immutable as $$
  select coalesce(nullif(left(btrim(regexp_replace(coalesce(p,''), '[[:cntrl:]<>]', '', 'g')), 16), ''), 'Player')
$$;

create or replace function public.ludo_is_member(p_room uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists(select 1 from players where room_id = p_room and user_id = auth.uid() and not has_left)
$$;

-- Locks the room for the rest of the transaction and checks membership.
create or replace function public.ludo_lock(p_room uuid) returns public.rooms
language plpgsql security definer set search_path = public as $$
declare r rooms;
begin
  perform ludo_uid();
  select * into r from rooms where id = p_room for update;
  if not found or not ludo_is_member(p_room) then raise exception 'You are not in this room'; end if;
  return r;
end $$;

create or replace function public.ludo_bump(p_room uuid) returns void
language sql security definer set search_path = public as $$
  update rooms set version = version + 1, updated_at = now() where id = p_room
$$;

create or replace function public.ludo_save(p_room uuid, s jsonb) returns void
language sql security definer set search_path = public as $$
  update rooms set state = s, turn_at = now(),
    status = case when s->>'phase' = 'over' then 'finished' else status end,
    version = version + 1, updated_at = now()
  where id = p_room
$$;

create or replace function public.ludo_begin(p_room uuid) returns void
language plpgsql security definer set search_path = public as $$
declare seats int[];
begin
  delete from players where room_id = p_room and has_left;
  select array_agg(seat order by seat) into seats from players where room_id = p_room;
  update players set ready = false, rematch = false where room_id = p_room;
  update rooms set status = 'playing', game = game + 1, state = ludo_new_state(seats),
    turn_at = now(), version = version + 1, updated_at = now() where id = p_room;
end $$;

create or replace function public.ludo_add_player(p_room uuid, p_nick text, p_avatar text) returns void
language plpgsql security definer set search_path = public as $$
declare s int;
begin
  select x into s from unnest(array[0,2,1,3]) with ordinality as u(x, o)
    where not exists(select 1 from players where room_id = p_room and seat = x)
    order by o limit 1;
  insert into players(room_id, user_id, seat, nickname, avatar)
    values (p_room, auth.uid(), s, ludo_clean_name(p_nick), left(coalesce(p_avatar,'🦊'), 8));
  perform ludo_bump(p_room);
end $$;

---------------------------------------------------------------- actions
create or replace function public.create_room(p_nickname text, p_avatar text, p_max int default 4, p_public boolean default false)
returns uuid language plpgsql security definer set search_path = public as $$
declare uid uuid := ludo_uid(); rid uuid; c text; chars text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
begin
  delete from rooms where updated_at < now() - interval '24 hours';
  if (select count(*) from rooms where host = uid and updated_at > now() - interval '10 minutes') >= 8 then
    raise exception 'Too many new rooms, wait a few minutes';
  end if;
  loop
    select string_agg(substr(chars, 1 + floor(random()*length(chars))::int, 1), '') into c
      from generate_series(1,5);
    exit when not exists(select 1 from rooms where code = c);
  end loop;
  insert into rooms(code, host, max_players, is_public)
    values (c, uid, greatest(2, least(4, p_max)), p_public) returning id into rid;
  perform ludo_add_player(rid, p_nickname, p_avatar);
  return rid;
end $$;

create or replace function public.join_room(p_code text, p_nickname text, p_avatar text)
returns uuid language plpgsql security definer set search_path = public as $$
declare uid uuid := ludo_uid(); r rooms; n int;
begin
  select * into r from rooms where code = upper(btrim(p_code)) for update;
  if not found then raise exception 'No room has that code'; end if;
  if exists(select 1 from players where room_id = r.id and user_id = uid and not has_left) then
    update players set last_seen = now() where room_id = r.id and user_id = uid;
    return r.id;
  end if;
  if r.status <> 'lobby' then raise exception 'That game has already started'; end if;
  delete from players where room_id = r.id and (has_left or user_id = uid);
  select count(*) into n from players where room_id = r.id;
  if n >= r.max_players then raise exception 'That room is full'; end if;
  perform ludo_add_player(r.id, p_nickname, p_avatar);
  if r.is_public and n + 1 = r.max_players then perform ludo_begin(r.id); end if;
  return r.id;
end $$;

create or replace function public.quick_match(p_nickname text, p_avatar text, p_size int default 2)
returns uuid language plpgsql security definer set search_path = public as $$
declare uid uuid := ludo_uid(); c text; sz int := greatest(2, least(4, p_size));
begin
  -- one matchmaker at a time per room size, so two searchers cannot miss each other
  perform pg_advisory_xact_lock(727000 + sz);
  select r.code into c from rooms r
    where r.is_public and r.status = 'lobby' and r.max_players = sz
      and exists(select 1 from players p where p.room_id = r.id and p.user_id = r.host
                 and p.last_seen > now() - interval '12 seconds')
      and (select count(*) from players p where p.room_id = r.id) < sz
    order by r.updated_at limit 1;
  if c is null then return create_room(p_nickname, p_avatar, sz, true); end if;
  return join_room(c, p_nickname, p_avatar);
end $$;

create or replace function public.my_room() returns uuid
language sql stable security definer set search_path = public as $$
  select r.id from rooms r join players p on p.room_id = r.id
  where p.user_id = auth.uid() and not p.has_left
    and (r.status = 'playing' or (r.status = 'lobby' and p.last_seen > now() - interval '30 minutes'))
  order by r.updated_at desc limit 1
$$;

create or replace function public.set_ready(p_room uuid, p_ready boolean) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform ludo_lock(p_room);
  update players set ready = p_ready where room_id = p_room and user_id = auth.uid();
  perform ludo_bump(p_room);
end $$;

create or replace function public.set_seat(p_room uuid, p_seat int) returns void
language plpgsql security definer set search_path = public as $$
declare r rooms := ludo_lock(p_room);
begin
  if r.status <> 'lobby' then raise exception 'Colors are locked once the game starts'; end if;
  if p_seat not between 0 and 3 or exists(select 1 from players where room_id = p_room and seat = p_seat) then
    raise exception 'That color is taken';
  end if;
  update players set seat = p_seat where room_id = p_room and user_id = auth.uid();
  perform ludo_bump(p_room);
end $$;

create or replace function public.start_game(p_room uuid) returns void
language plpgsql security definer set search_path = public as $$
declare r rooms := ludo_lock(p_room);
begin
  if r.status <> 'lobby' then return; end if;
  if r.host <> auth.uid() then raise exception 'Only the host can start'; end if;
  if (select count(*) from players where room_id = p_room) < 2 then
    raise exception 'You need at least 2 players'; end if;
  if exists(select 1 from players where room_id = p_room and user_id <> r.host and not ready) then
    raise exception 'Everyone needs to be ready'; end if;
  perform ludo_begin(p_room);
end $$;

create or replace function public.ludo_check_turn(r public.rooms, p_seq int) returns void
language plpgsql security definer set search_path = public as $$
begin
  if r.status <> 'playing' then raise exception 'The game is not running'; end if;
  if (r.state->>'seq')::int <> p_seq then raise exception 'STALE'; end if;
  if not exists(select 1 from players where room_id = r.id and user_id = auth.uid()
                and seat = (r.state->>'turn')::int) then raise exception 'It is not your turn'; end if;
end $$;

create or replace function public.roll_dice(p_room uuid, p_seq int) returns void
language plpgsql security definer set search_path = public as $$
declare r rooms := ludo_lock(p_room);
begin
  perform ludo_check_turn(r, p_seq);
  if r.state->>'phase' <> 'roll' then raise exception 'You already rolled'; end if;
  perform ludo_save(p_room, ludo_roll(r.state, ludo_die()));
end $$;

create or replace function public.move_token(p_room uuid, p_token int, p_seq int) returns void
language plpgsql security definer set search_path = public as $$
declare r rooms := ludo_lock(p_room);
begin
  perform ludo_check_turn(r, p_seq);
  if r.state->>'phase' <> 'move' or p_token is null or not (r.state->'valid') @> to_jsonb(p_token) then
    raise exception 'That token cannot move'; end if;
  perform ludo_save(p_room, ludo_move(r.state, p_token));
end $$;

create or replace function public.send_chat(p_room uuid, p_body text) returns void
language plpgsql security definer set search_path = public as $$
declare uid uuid := ludo_uid(); b text; me players; recent int;
begin
  perform ludo_lock(p_room);
  select * into me from players where room_id = p_room and user_id = uid;
  b := left(btrim(regexp_replace(coalesce(p_body,''), '[[:cntrl:]]', ' ', 'g')), 200);
  if b = '' then return; end if;
  select count(*) into recent from messages where room_id = p_room and user_id = uid
    and at > clock_timestamp() - interval '10 seconds';
  if recent >= 6 or exists(select 1 from messages where room_id = p_room and user_id = uid
       and (at > clock_timestamp() - interval '600 milliseconds'
            or (body = b and at > clock_timestamp() - interval '4 seconds'))) then
    raise exception 'Slow down a little';
  end if;
  insert into messages(room_id,user_id,seat,nickname,avatar,body,at)
    values (p_room, uid, me.seat, me.nickname, me.avatar, b, clock_timestamp());
  delete from messages where room_id = p_room and id not in
    (select id from messages where room_id = p_room order by id desc limit 100);
  perform ludo_bump(p_room);
end $$;

create or replace function public.send_reaction(p_room uuid, p_emoji text) returns void
language plpgsql security definer set search_path = public as $$
declare uid uuid := ludo_uid(); me players;
begin
  perform ludo_lock(p_room);
  if not p_emoji = any(array['😂','🤣','😎','😭','❤️','😘','🤦🏻‍♀️','💃🏻','🔥','💀','👀','🎉','😡','🤯','👏']) then
    raise exception 'Unknown reaction'; end if;
  if exists(select 1 from reactions where room_id = p_room and user_id = uid
            and at > clock_timestamp() - interval '1200 milliseconds') then
    raise exception 'Slow down a little'; end if;
  select * into me from players where room_id = p_room and user_id = uid;
  insert into reactions(room_id,user_id,seat,nickname,emoji,at)
    values (p_room, uid, me.seat, me.nickname, p_emoji, clock_timestamp());
  delete from reactions where room_id = p_room and at < now() - interval '1 minute';
  perform ludo_bump(p_room);
end $$;

-- Starts a new game once every connected player has asked for one.
create or replace function public.ludo_try_rematch(p_room uuid) returns void
language plpgsql security definer set search_path = public as $$
declare n int; yes int;
begin
  select count(*), count(*) filter (where rematch) into n, yes from players
    where room_id = p_room and not has_left and last_seen > now() - interval '12 seconds';
  if n >= 2 and yes = n then
    delete from players where room_id = p_room and last_seen <= now() - interval '12 seconds';
    perform ludo_begin(p_room);
  end if;
end $$;

create or replace function public.rematch(p_room uuid) returns void
language plpgsql security definer set search_path = public as $$
declare r rooms := ludo_lock(p_room);
begin
  if r.status <> 'finished' then return; end if;
  update players set rematch = true, last_seen = now() where room_id = p_room and user_id = auth.uid();
  perform ludo_bump(p_room);
  perform ludo_try_rematch(p_room);
end $$;

create or replace function public.leave_room(p_room uuid) returns void
language plpgsql security definer set search_path = public as $$
declare r rooms := ludo_lock(p_room); me players; nh uuid;
begin
  select * into me from players where room_id = p_room and user_id = auth.uid();
  if r.status = 'lobby' then
    delete from players where room_id = p_room and user_id = me.user_id;
  else
    update players set has_left = true, rematch = false where room_id = p_room and user_id = me.user_id;
    if r.status = 'playing' then perform ludo_save(p_room, ludo_leave(r.state, me.seat)); end if;
  end if;
  select user_id into nh from players where room_id = p_room and not has_left order by last_seen desc limit 1;
  if nh is null then delete from rooms where id = p_room; return; end if;
  if r.host = me.user_id then update rooms set host = nh where id = p_room; end if;
  perform ludo_bump(p_room);
end $$;

-- Heartbeat + full picture of the room. Also moves the game along when the
-- current player has run out of time (30s, or 8s if they are disconnected).
create or replace function public.sync_room(p_room uuid, p_after_msg bigint default 0, p_after_reaction bigint default 0)
returns jsonb language plpgsql security definer set search_path = public as $$
declare uid uuid := ludo_uid(); r rooms; cur players; waited interval; nh uuid;
begin
  if not ludo_is_member(p_room) then raise exception 'You are not in this room'; end if;
  -- skip locked: a heartbeat must never wait on (or deadlock with) a game action
  update players set last_seen = now() where ctid in
    (select ctid from players where room_id = p_room and user_id = uid for update skip locked);
  select * into r from rooms where id = p_room;

  if r.status = 'playing' then
    select * into cur from players where room_id = p_room and seat = (r.state->>'turn')::int;
    waited := now() - r.turn_at;
    if waited > interval '30 seconds'
       or (waited > interval '8 seconds' and cur.last_seen < now() - interval '12 seconds') then
      select * into r from rooms where id = p_room for update skip locked;
      if found and r.status = 'playing' and now() - r.turn_at >= waited then
        if r.state->>'phase' = 'roll' then perform ludo_save(p_room, ludo_roll(r.state, ludo_die()));
        else perform ludo_save(p_room, ludo_move(r.state, ludo_auto(r.state))); end if;
      end if;
    end if;
  elsif exists(select 1 from rooms where id = p_room for update skip locked) then
   select * into r from rooms where id = p_room;
   if r.status = 'lobby' then
    if exists(select 1 from players where room_id = p_room and last_seen < now() - interval '30 minutes') then
      delete from players where room_id = p_room and last_seen < now() - interval '30 minutes';
      perform ludo_bump(p_room);
    end if;
    if not exists(select 1 from players where room_id = p_room and user_id = r.host
                  and last_seen > now() - interval '15 seconds') then
      select user_id into nh from players where room_id = p_room order by last_seen desc limit 1;
      if nh <> r.host then update rooms set host = nh where id = p_room; perform ludo_bump(p_room); end if;
    end if;
   elsif r.status = 'finished' and exists(select 1 from players where room_id = p_room and rematch) then
    perform ludo_try_rematch(p_room);
   end if;
  end if;

  select * into r from rooms where id = p_room;
  return jsonb_build_object(
    'me', uid,
    'room', jsonb_build_object('id', r.id, 'code', r.code, 'status', r.status, 'host', r.host,
      'maxPlayers', r.max_players, 'isPublic', r.is_public, 'game', r.game, 'state', r.state,
      'version', r.version, 'turnAge', extract(epoch from now() - r.turn_at), 'turnLimit', 30),
    'players', (select coalesce(jsonb_agg(jsonb_build_object('userId', user_id, 'seat', seat,
        'nickname', nickname, 'avatar', avatar, 'ready', ready, 'rematch', rematch, 'left', has_left,
        'online', last_seen > now() - interval '12 seconds') order by seat), '[]')
      from players where room_id = p_room),
    'messages', (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'seat', seat, 'userId', user_id,
        'nickname', nickname, 'avatar', avatar, 'body', body,
        'at', (extract(epoch from at)*1000)::bigint) order by id), '[]')
      from messages where room_id = p_room and id > p_after_msg),
    'reactions', (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'seat', seat,
        'nickname', nickname, 'emoji', emoji) order by id), '[]')
      from reactions where room_id = p_room and id > p_after_reaction
        and at > now() - interval '8 seconds'));
end $$;

---------------------------------------------------------------- security
alter table public.rooms     enable row level security;
alter table public.players   enable row level security;
alter table public.messages  enable row level security;
alter table public.reactions enable row level security;

revoke all on public.rooms, public.players, public.messages, public.reactions from anon, authenticated;
-- Members may read their own room row: that is all Realtime needs to say "something changed".
grant select on public.rooms to authenticated;
drop policy if exists "members read their room" on public.rooms;
create policy "members read their room" on public.rooms
  for select to authenticated using (public.ludo_is_member(id));

-- Lock every function down, then open only the player actions.
do $$
declare f record;
begin
  for f in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and (p.proname like 'ludo\_%' or p.proname in
      ('create_room','join_room','quick_match','my_room','set_ready','set_seat','start_game','roll_dice',
       'move_token','send_chat','send_reaction','rematch','leave_room','sync_room'))
  loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
  end loop;
end $$;

grant execute on function
  public.ludo_is_member(uuid),
  public.create_room(text,text,int,boolean), public.join_room(text,text,text),
  public.quick_match(text,text,int), public.my_room(), public.set_ready(uuid,boolean),
  public.set_seat(uuid,int), public.start_game(uuid), public.roll_dice(uuid,int),
  public.move_token(uuid,int,int), public.send_chat(uuid,text), public.send_reaction(uuid,text),
  public.rematch(uuid), public.leave_room(uuid), public.sync_room(uuid,bigint,bigint)
to authenticated;

---------------------------------------------------------------- realtime
do $$
begin
  if not exists(select 1 from pg_publication_tables where pubname = 'supabase_realtime'
                and schemaname = 'public' and tablename = 'rooms') then
    alter publication supabase_realtime add table public.rooms;
  end if;
end $$;
