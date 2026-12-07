CREATE TABLE IF NOT EXISTS zerana_accounts (
  id uuid PRIMARY KEY,
  email text UNIQUE NOT NULL
);

CREATE TABLE IF NOT EXISTS zerana_login_links (
  token_hash text PRIMARY KEY,
  email text NOT NULL,
  expires_at timestamptz NOT NULL DEFAULT now() + interval '20 minutes'
);
CREATE INDEX IF NOT EXISTS zerana_login_links_expiry ON zerana_login_links (expires_at);

CREATE TABLE IF NOT EXISTS zerana_sessions (
  token_hash text PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES zerana_accounts (id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT now() + interval '30 days'
);
CREATE INDEX IF NOT EXISTS zerana_sessions_account ON zerana_sessions (account_id);
CREATE INDEX IF NOT EXISTS zerana_sessions_expiry ON zerana_sessions (expires_at);

CREATE TABLE IF NOT EXISTS zerana_orders (
  id uuid PRIMARY KEY,
  account_id uuid UNIQUE REFERENCES zerana_accounts (id) ON DELETE SET NULL,
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'paid', 'revoked')),
  checkout_id text UNIQUE,
  checkout_attempt uuid,
  payment_intent text UNIQUE,
  email_sent_at timestamptz,
  activated_at timestamptz
);

CREATE TABLE IF NOT EXISTS zerana_rate_limits (
  id text PRIMARY KEY,
  count integer NOT NULL,
  expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS zerana_rate_limits_expiry ON zerana_rate_limits (expires_at);
