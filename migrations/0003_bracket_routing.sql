-- Preserve all existing match IDs and advancement paths.
ALTER TABLE events ADD COLUMN routing_version INTEGER NOT NULL DEFAULT 1 CHECK (routing_version IN (1, 2));
