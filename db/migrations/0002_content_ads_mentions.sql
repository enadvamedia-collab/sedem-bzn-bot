ALTER TABLE oauth_states ADD COLUMN purpose text NOT NULL DEFAULT 'page' CHECK (purpose IN ('page','ads'));
ALTER TABLE oauth_states ADD COLUMN token_expires_at timestamptz;
CREATE TABLE ad_connections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id text NOT NULL UNIQUE,
  name text NOT NULL,
  currency text NOT NULL,
  user_token_enc text NOT NULL,
  expires_at timestamptz,
  connected_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE posts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  connection_id uuid NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
  body text NOT NULL,
  image bytea,
  -- Naključen del javnega naslova slike; Meta sliko prebere s tega naslova.
  image_key uuid NOT NULL DEFAULT gen_random_uuid(),
  networks text[] NOT NULL,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','approved')),
  created_by text NOT NULL,
  approved_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE post_targets (
  post_id uuid NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  platform text NOT NULL CHECK (platform IN ('facebook','instagram')),
  state text NOT NULL CHECK (state IN ('publishing','published','failed','unknown')),
  external_id text,
  url text,
  error text,
  metrics jsonb,
  metrics_at timestamptz,
  started_at timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz,
  PRIMARY KEY (post_id, platform)
);
CREATE TABLE mention_keywords (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  word text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE mention_sources (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  url text NOT NULL UNIQUE,
  last_ok timestamptz,
  last_error text
);
CREATE TABLE mentions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source_id uuid NOT NULL REFERENCES mention_sources(id) ON DELETE CASCADE,
  url text NOT NULL UNIQUE,
  title text NOT NULL,
  summary text NOT NULL DEFAULT '',
  keyword text NOT NULL,
  tone text CHECK (tone IN ('positive','neutral','negative')),
  done boolean NOT NULL DEFAULT false,
  published_at timestamptz NOT NULL
);
CREATE INDEX mentions_recent ON mentions (published_at DESC);
