-- Removing a question hides it; its past results stay, so history is never rewritten.
ALTER TABLE questions ADD COLUMN deleted_at TEXT;
-- The name a mention matched at the time, so a later competitor that reuses an id cannot inherit its history.
ALTER TABLE mentions ADD COLUMN entity_name TEXT;
