DROP TRIGGER anonymize_deleted_account;
ALTER TABLE event_players DROP COLUMN public_name;

CREATE TRIGGER anonymize_deleted_account
AFTER UPDATE OF status ON users
WHEN NEW.status = 'deleted' AND OLD.status <> 'deleted'
BEGIN
  DELETE FROM sessions WHERE user_id = NEW.id;
  UPDATE users
  SET discord_id = NULL, display_name = 'Deleted player', avatar = NULL
  WHERE id = NEW.id;
  DELETE FROM event_players
  WHERE user_id = NEW.id
    AND EXISTS (SELECT 1 FROM events e WHERE e.id = event_players.event_id AND e.status = 'open');
END;
