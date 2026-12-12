ALTER TABLE submissions ADD COLUMN verify_token_hash TEXT
  CHECK (verify_token_hash IS NULL OR (
    length(verify_token_hash) = 64 AND verify_token_hash NOT GLOB '*[^0-9a-f]*'
  ));
CREATE UNIQUE INDEX submissions_verify_token_hash ON submissions(verify_token_hash);
