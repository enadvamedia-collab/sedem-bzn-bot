CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  username text NOT NULL UNIQUE,
  display_name text NOT NULL,
  password_hash text NOT NULL,
  role text NOT NULL CHECK (role IN ('viewer','editor','owner')),
  disabled boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE sessions (
  token_hash text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  csrf_token text NOT NULL,
  expires_at timestamptz NOT NULL
);
CREATE TABLE oauth_states (
  state_hash text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  user_token_enc text,
  expires_at timestamptz NOT NULL
);
CREATE TABLE connections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  page_id text NOT NULL UNIQUE,
  page_name text NOT NULL,
  page_token_enc text NOT NULL,
  ig_id text UNIQUE,
  ig_username text,
  last_error text,
  connected_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE contacts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  connection_id uuid NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
  platform text NOT NULL CHECK (platform IN ('facebook','instagram')),
  external_id text NOT NULL,
  name text,
  username text,
  avatar_url text,
  last_seen_at timestamptz NOT NULL,
  UNIQUE (connection_id, platform, external_id)
);
CREATE TABLE conversations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  connection_id uuid NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
  platform text NOT NULL CHECK (platform IN ('facebook','instagram')),
  kind text NOT NULL CHECK (kind IN ('comment','dm')),
  -- komentar: ID prvega komentarja v niti; zasebno sporočilo: ID osebe
  thread_key text NOT NULL,
  status text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting','answered','closed')),
  post_id text,
  post_text text,
  post_url text,
  last_message_at timestamptz NOT NULL,
  UNIQUE (connection_id, platform, kind, thread_key)
);
CREATE INDEX conversations_recent ON conversations (last_message_at DESC);
CREATE TABLE messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  contact_id uuid REFERENCES contacts(id) ON DELETE CASCADE,
  direction text NOT NULL CHECK (direction IN ('in','out')),
  external_id text,
  body text NOT NULL,
  has_attachment boolean NOT NULL DEFAULT false,
  deleted boolean NOT NULL DEFAULT false,
  state text NOT NULL CHECK (state IN ('received','sending','sent','failed','unknown')),
  error text,
  request_id uuid UNIQUE,
  reply_to uuid REFERENCES messages(id) ON DELETE CASCADE,
  sent_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL
);
CREATE UNIQUE INDEX messages_external ON messages (conversation_id, external_id) WHERE external_id IS NOT NULL;
CREATE INDEX messages_thread ON messages (conversation_id, created_at);
CREATE TABLE suggestions (
  message_id uuid PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
  body text NOT NULL,
  confidence int NOT NULL CHECK (confidence BETWEEN 0 AND 100),
  note text,
  sources jsonb NOT NULL DEFAULT '[]',
  provider text NOT NULL,
  dismissed boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE knowledge (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title text NOT NULL,
  section text NOT NULL DEFAULT '',
  body text NOT NULL,
  active boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  body text NOT NULL,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE seen_events (
  dedupe_key text PRIMARY KEY,
  seen_at timestamptz NOT NULL DEFAULT now()
);
-- Dnevnik nikoli ne vsebuje besedila sporočil ali imen strank.
CREATE TABLE audit_log (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  at timestamptz NOT NULL DEFAULT now(),
  actor text NOT NULL,
  area text NOT NULL,
  action text NOT NULL
);
CREATE TABLE job_runs (
  name text PRIMARY KEY,
  last_run timestamptz NOT NULL,
  detail text NOT NULL
);
