-- ============================================================
-- NextMovie – Datenbank-Struktur für Supabase
-- In Supabase: SQL Editor -> New query -> diese Datei komplett
-- einfügen -> Run. Danach genauso seed.sql ausführen.
-- Kann gefahrlos erneut laufen (ändert keine Nutzerdaten).
-- ============================================================

-- Alle Filme/Serien (nur Fakten: Titel, Jahr, Genre, Plattformen).
create table if not exists public.titles (
  id bigint generated always as identity primary key,
  name text not null unique,
  german_title text,
  kind text not null check (kind in ('film', 'serie')),
  genre text not null default 'Sonstiges',
  year integer,
  platforms jsonb not null default '[]'::jsonb,
  extra_offers jsonb not null default '{"channels":[],"services":[],"free":[],"rent":null,"buy":null}'::jsonb,
  tags jsonb not null default '[]'::jsonb,
  de_trailer_youtube_id text,
  en_trailer_youtube_id text,
  -- Mini-Bild: YouTube-Video-ID des Trailers, Bild lädt direkt von
  -- YouTube (i.ytimg.com), kein kopiertes Poster wird gespeichert.
  thumb_youtube_id text,
  justwatch_id text,
  availability_checked_at timestamptz,
  created_at timestamptz not null default now()
);

-- Falls die Tabelle schon ohne Mini-Bild-Spalte existiert:
alter table public.titles add column if not exists thumb_youtube_id text;

-- Entscheidungen pro Nutzer (Geguckt / Noch gucken / Gefällt mir ...).
-- Passwörter stehen hier NICHT – die verwaltet Supabase Auth sicher.
create table if not exists public.decisions (
  user_id uuid not null references auth.users (id) on delete cascade,
  title_id bigint not null references public.titles (id) on delete cascade,
  status text not null default 'offen'
    check (status in ('offen', 'will', 'geguckt', 'nein', 'interessant')),
  favorite boolean not null default false,
  updated_at timestamptz not null default now(),
  primary key (user_id, title_id)
);

-- Sicherheit (Row Level Security):
-- Titel darf jeder lesen (öffentliche Website), schreiben darf nur
-- die nächtliche Prüfung mit dem geheimen service_role-Schlüssel.
-- Entscheidungen darf jeder nur seine eigenen sehen und ändern.
alter table public.titles enable row level security;
alter table public.decisions enable row level security;

drop policy if exists "titles public read" on public.titles;
create policy "titles public read" on public.titles
  for select using (true);

drop policy if exists "own decisions select" on public.decisions;
create policy "own decisions select" on public.decisions
  for select using (auth.uid() = user_id);

drop policy if exists "own decisions insert" on public.decisions;
create policy "own decisions insert" on public.decisions
  for insert with check (auth.uid() = user_id);

drop policy if exists "own decisions update" on public.decisions;
create policy "own decisions update" on public.decisions
  for update using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop policy if exists "own decisions delete" on public.decisions;
create policy "own decisions delete" on public.decisions
  for delete using (auth.uid() = user_id);

create index if not exists decisions_user_idx on public.decisions (user_id);
create index if not exists titles_german_title_idx on public.titles (german_title);

-- ============================================================
-- Registrierungs-Benachrichtigung an den Betreiber
-- (Malik, 2026-12-29: „Ich will über jede E-Mail-Adresse, die
-- registriert wird, eine Benachrichtigung erhalten. Natürlich
-- nicht über das Passwort.")
--
-- So läuft es: Erst wenn die Person ihre E-Mail-Adresse per
-- Bestätigungs-Link bestätigt hat (auth.users.email_confirmed_at
-- wird gesetzt, „Confirm email" muss in Supabase AN sein), wird
-- die E-Mail-Adresse + Zeitpunkt in public.registrations vermerkt
-- (nur im Supabase-Dashboard sichtbar, keine öffentlichen
-- Regeln) und per E-Mail an den Betreiber geschickt. In der
-- Mail steht NUR die E-Mail-Adresse und der Zeitpunkt – das
-- Passwort steht nirgends im Klartext (Supabase Auth speichert
-- nur einen Hash) und wird hier gar nicht erst gelesen.
--
-- Voraussetzung (Anleitung Schritt 2b): kostenloser Resend-
-- Account + zwei geheime Werte im Supabase-Vault:
--   resend_api_key            = API-Schlüssel von resend.com
--   owner_notification_email  = deine E-Mail für Benachrich-
--                               tigungen (dieselbe wie bei
--                               Resend, solange der Absender
--                               onboarding@resend.dev ist)
-- Fehlen die Werte, wird nur vermerkt und keine Mail geschickt;
-- die Registrierung funktioniert trotzdem immer.
-- ============================================================

create extension if not exists pg_net;

create table if not exists public.registrations (
  id bigint generated always as identity primary key,
  user_id uuid not null unique references auth.users (id) on delete cascade,
  email text not null,
  created_at timestamptz not null default now(),
  notified_at timestamptz
);

-- Keine Regeln = niemand kommt über die Website an diese Tabelle,
-- nur du im Supabase-Dashboard (Table Editor -> registrations).
alter table public.registrations enable row level security;

create or replace function public.notify_new_registration()
returns trigger
language plpgsql
security definer
set search_path = public, vault, net
as $$
declare
  resend_key text;
  owner_email text;
begin
  insert into public.registrations (user_id, email)
  values (new.id, new.email)
  on conflict (user_id) do nothing;

  begin
    select decrypted_secret into resend_key
      from vault.decrypted_secrets where name = 'resend_api_key';
    select decrypted_secret into owner_email
      from vault.decrypted_secrets where name = 'owner_notification_email';

    if resend_key is not null and owner_email is not null
       and new.email not like '%@example.%' then
      perform net.http_post(
        url := 'https://api.resend.com/emails',
        headers := jsonb_build_object(
          'Authorization', 'Bearer ' || resend_key,
          'Content-Type', 'application/json'
        ),
        body := jsonb_build_object(
          'from', 'NextMovie <onboarding@resend.dev>',
          'to', jsonb_build_array(owner_email),
          'subject', 'NextMovie: Neue Registrierung',
          'text',
            'Neue Registrierung bei NextMovie (E-Mail-Adresse per Bestätigungs-Link bestätigt, Account freigeschaltet, startet frisch mit allen Titeln offen).' || chr(10) || chr(10) ||
            'E-Mail-Adresse: ' || new.email || chr(10) ||
            'Zeitpunkt: ' || to_char(now() at time zone 'Europe/Berlin', 'DD.MM.YYYY HH24:MI') || ' Uhr' || chr(10) || chr(10) ||
            'Das Passwort ist für niemanden sichtbar, auch nicht für dich – es wird nur als Hash gespeichert.'
        )
      );
      update public.registrations
        set notified_at = now()
        where user_id = new.id;
    end if;
  exception when others then
    -- Benachrichtigung darf eine Registrierung niemals blockieren.
    null;
  end;

  return new;
end;
$$;

drop trigger if exists on_auth_user_created_notify on auth.users;
drop trigger if exists on_auth_user_confirmed_notify on auth.users;
create trigger on_auth_user_confirmed_notify
  after update of email_confirmed_at on auth.users
  for each row
  when (old.email_confirmed_at is null and new.email_confirmed_at is not null)
  execute function public.notify_new_registration();
