-- Hand-written (screenshots design §2.3), outside the Drizzle snapshot like 0001/0002.
-- Every deleted attachment row, whether deleted directly or reached by a foreign-key cascade
-- (comment, project, organization delete, expiry), tombstones its storage key inside the
-- deleting transaction: a rollback drops the tombstone with it, a commit makes it durable
-- before any file is touched. pg_notify is delivered only on commit, so the GC worker never
-- deletes a file whose row is still there.
CREATE FUNCTION overmark_attachment_deleted() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO storage_deletion (storage_key) VALUES (OLD.storage_key)
  ON CONFLICT (storage_key) DO UPDATE SET next_attempt_at = now();
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER attachment_deleted AFTER DELETE ON attachment
  FOR EACH ROW EXECUTE FUNCTION overmark_attachment_deleted();
--> statement-breakpoint
-- Only when the statement deleted rows: a DELETE that matched nothing (the worker's own sweep
-- of expired uploads, most of the time) must not wake the worker again.
CREATE FUNCTION overmark_attachment_notify() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM gone) THEN
    PERFORM pg_notify('overmark_storage_gc', '');
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER attachment_deleted_notify AFTER DELETE ON attachment
  REFERENCING OLD TABLE AS gone
  FOR EACH STATEMENT EXECUTE FUNCTION overmark_attachment_notify();
