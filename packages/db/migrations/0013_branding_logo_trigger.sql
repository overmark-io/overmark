-- Hand-written (notifications design §6.1), outside the Drizzle snapshot like 0001/0002/0011.
-- A logo file goes when its branding row stops pointing at it: replaced, removed, or the row
-- deleted (directly, or by the cascade of a project or organization delete). The old key is
-- tombstoned inside that transaction, so a rollback keeps the file and a commit hands it to the
-- storage GC, which pg_notify wakes only on commit.
CREATE FUNCTION overmark_branding_logo_gone() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.logo_storage_key IS NOT NULL AND (TG_OP = 'DELETE' OR NEW.logo_storage_key IS DISTINCT FROM OLD.logo_storage_key) THEN
    INSERT INTO storage_deletion (storage_key) VALUES (OLD.logo_storage_key)
    ON CONFLICT (storage_key) DO UPDATE SET next_attempt_at = now();
    PERFORM pg_notify('overmark_storage_gc', '');
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER branding_logo_gone AFTER UPDATE OF logo_storage_key OR DELETE ON branding
  FOR EACH ROW EXECUTE FUNCTION overmark_branding_logo_gone();
