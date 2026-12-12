CREATE TRIGGER anonymize_deleted_account
AFTER UPDATE OF status ON users
WHEN NEW.status = 'deleted' AND OLD.status <> 'deleted'
BEGIN
  DELETE FROM sessions WHERE user_id = NEW.id;

  UPDATE users
  SET discord_id = NULL, display_name = 'Deleted player', avatar = NULL
  WHERE id = NEW.id;

  UPDATE events
  SET revision = revision + 1, updated_at = unixepoch()
  WHERE id IN (
    SELECT e.id
    FROM events e
    JOIN entrants n ON n.event_id = e.id
    WHERE n.user_id = NEW.id
      AND n.status IN ('registered', 'checked_in')
      AND e.status NOT IN ('completed', 'cancelled')
  );

  UPDATE entrants
  SET status = CASE
        WHEN status IN ('registered', 'checked_in')
          AND EXISTS (
            SELECT 1 FROM events e
            WHERE e.id = entrants.event_id
              AND e.status NOT IN ('completed', 'cancelled')
          ) THEN 'withdrawn'
        ELSE status
      END,
      public_name = 'Deleted player',
      anonymized_at = COALESCE(anonymized_at, unixepoch())
  WHERE user_id = NEW.id;
END;
