-- Action Encyclopedia schema, from SPEC.md section 4.
-- Times are unix seconds. Ids are UUID text.

CREATE TABLE users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  signin_method TEXT NOT NULL CHECK (signin_method IN ('email', 'google')),
  role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'super_user', 'team', 'admin')),
  tier TEXT NOT NULL DEFAULT 'student_film' CHECK (tier IN ('student_film', 'indie', 'blockbuster')),
  stripe_customer_id TEXT,
  credit_balance INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE login_tokens (
  token_hash TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX login_tokens_email ON login_tokens(email, created_at);

CREATE TABLE titles (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('film', 'short_film', 'show')),
  name TEXT NOT NULL,
  year INTEGER,
  original_language TEXT,
  stunt_coordinator TEXT,
  fight_choreographer TEXT,
  second_unit_director TEXT,
  budget_amount REAL,
  budget_currency TEXT,
  budget_year INTEGER,
  budget_source TEXT,
  budget_status TEXT NOT NULL DEFAULT 'unknown' CHECK (budget_status IN ('confirmed', 'estimate', 'at_least', 'unknown')),
  wikidata_id TEXT UNIQUE,
  created_at INTEGER NOT NULL
);
CREATE TABLE title_genres (title_id TEXT NOT NULL REFERENCES titles(id) ON DELETE CASCADE, genre TEXT NOT NULL, PRIMARY KEY (title_id, genre));
CREATE TABLE title_countries (title_id TEXT NOT NULL REFERENCES titles(id) ON DELETE CASCADE, country TEXT NOT NULL, PRIMARY KEY (title_id, country));
CREATE TABLE title_directors (title_id TEXT NOT NULL REFERENCES titles(id) ON DELETE CASCADE, director TEXT NOT NULL, PRIMARY KEY (title_id, director));

CREATE TABLE tags (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('action_type', 'style')),
  name TEXT NOT NULL,
  grp TEXT NOT NULL,
  position INTEGER NOT NULL DEFAULT 0,
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  UNIQUE (kind, name)
);

CREATE TABLE scenes (
  id TEXT PRIMARY KEY,
  title_id TEXT NOT NULL REFERENCES titles(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  primary_action_tag_id TEXT REFERENCES tags(id),
  violence_estimate INTEGER CHECK (violence_estimate BETWEEN 1 AND 5),
  season INTEGER,
  episode INTEGER,
  episode_director TEXT,
  status TEXT NOT NULL DEFAULT 'in_review' CHECK (status IN ('published', 'in_review', 'hidden')),
  created_at INTEGER NOT NULL
);
CREATE INDEX scenes_title ON scenes(title_id);
CREATE INDEX scenes_status ON scenes(status, created_at);

CREATE TABLE uploads (
  id TEXT PRIMARY KEY,
  scene_id TEXT NOT NULL REFERENCES scenes(id) ON DELETE CASCADE,
  platform TEXT NOT NULL CHECK (platform IN ('youtube', 'vimeo')),
  video_id TEXT NOT NULL,
  channel_id TEXT,
  channel_name TEXT,
  duration_seconds INTEGER,
  rank INTEGER NOT NULL DEFAULT 0,
  playable INTEGER NOT NULL DEFAULT 1,
  refreshed_at INTEGER NOT NULL,
  added_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  UNIQUE (platform, video_id)
);
CREATE INDEX uploads_scene ON uploads(scene_id, rank);
CREATE INDEX uploads_refreshed ON uploads(refreshed_at);

CREATE TABLE scene_tags (
  scene_id TEXT NOT NULL REFERENCES scenes(id) ON DELETE CASCADE,
  tag_id TEXT NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  -- '' means the collector applied it.
  applied_by TEXT NOT NULL DEFAULT '',
  state TEXT NOT NULL CHECK (state IN ('private', 'queued', 'published', 'suggested')),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (scene_id, tag_id, applied_by)
);

CREATE TABLE key_moments (
  id TEXT PRIMARY KEY,
  scene_id TEXT NOT NULL REFERENCES scenes(id) ON DELETE CASCADE,
  time_seconds INTEGER NOT NULL,
  label TEXT,
  added_by TEXT REFERENCES users(id) ON DELETE CASCADE,
  state TEXT NOT NULL CHECK (state IN ('private', 'queued', 'published')),
  created_at INTEGER NOT NULL
);
CREATE INDEX key_moments_scene ON key_moments(scene_id, time_seconds);

CREATE TABLE comments (
  id TEXT PRIMARY KEY,
  scene_id TEXT NOT NULL REFERENCES scenes(id) ON DELETE CASCADE,
  author_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  time_seconds INTEGER,
  kind TEXT NOT NULL CHECK (kind IN ('public', 'team_note')),
  hidden INTEGER NOT NULL DEFAULT 0,
  report_count INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX comments_scene ON comments(scene_id, kind);

CREATE TABLE ratings (
  scene_id TEXT NOT NULL REFERENCES scenes(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  scale TEXT NOT NULL CHECK (scale IN ('violence', 'realism', 'clarity', 'overall')),
  score INTEGER NOT NULL CHECK (score BETWEEN 1 AND 5),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (scene_id, user_id, scale)
);

CREATE TABLE label_checks (
  scene_id TEXT NOT NULL REFERENCES scenes(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  tag_id TEXT NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  answer INTEGER NOT NULL CHECK (answer IN (0, 1)),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (scene_id, user_id, tag_id)
);

CREATE TABLE screenshots (
  id TEXT PRIMARY KEY,
  scene_id TEXT NOT NULL REFERENCES scenes(id) ON DELETE CASCADE,
  upload_id TEXT REFERENCES uploads(id) ON DELETE SET NULL,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  time_seconds INTEGER NOT NULL,
  r2_key TEXT NOT NULL,
  note TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX screenshots_owner ON screenshots(owner_id, created_at);

CREATE TABLE lists (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  visibility TEXT NOT NULL DEFAULT 'private' CHECK (visibility IN ('private', 'shared')),
  featured INTEGER NOT NULL DEFAULT 0,
  last_used_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE list_entries (
  list_id TEXT NOT NULL REFERENCES lists(id) ON DELETE CASCADE,
  scene_id TEXT NOT NULL REFERENCES scenes(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  note TEXT,
  PRIMARY KEY (list_id, scene_id)
);

CREATE TABLE credit_entries (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  amount INTEGER NOT NULL,
  reason TEXT NOT NULL CHECK (reason IN ('monthly_grant', 'tag', 'accepted_video', 'video_watched')),
  scene_id TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX credit_entries_user ON credit_entries(user_id, created_at);

CREATE TABLE views (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  scene_id TEXT NOT NULL REFERENCES scenes(id) ON DELETE CASCADE,
  -- 'YYYY-MM'
  month TEXT NOT NULL,
  counted INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, scene_id, month)
);

CREATE TABLE review_items (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('new_find', 'user_video', 'super_user_tag', 'super_user_moment', 'correction')),
  payload TEXT NOT NULL,
  proposed_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  outcome TEXT CHECK (outcome IN ('confirmed', 'corrected', 'rejected')),
  decided_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  decided_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX review_items_open ON review_items(outcome, created_at);

CREATE TABLE approved_channels (
  platform TEXT NOT NULL CHECK (platform IN ('youtube', 'vimeo')),
  channel_id TEXT NOT NULL,
  name TEXT NOT NULL,
  PRIMARY KEY (platform, channel_id)
);

CREATE TABLE themes (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  searched_at INTEGER NOT NULL
);

CREATE TABLE inflation (year INTEGER PRIMARY KEY, us_cpi REAL NOT NULL);
CREATE TABLE exchange_rates (year INTEGER NOT NULL, currency TEXT NOT NULL, usd_rate REAL NOT NULL, PRIMARY KEY (year, currency));
