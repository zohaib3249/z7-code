CREATE TABLE awards (
  id bigserial PRIMARY KEY,
  user_id text NOT NULL,
  reason text NOT NULL,
  points integer NOT NULL,
  at timestamptz NOT NULL DEFAULT now()
);
