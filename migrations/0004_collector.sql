-- Counts what the collector spends each day, so the app can stay inside YouTube's free allowance.
CREATE TABLE collector_usage (
  day TEXT NOT NULL,
  kind TEXT NOT NULL,
  n INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, kind)
);
