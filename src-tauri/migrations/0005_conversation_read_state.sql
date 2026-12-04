-- Read state is persisted so unread counts survive a restart. Unread counts
-- are derived in SQL from messages received after last_read_at.
ALTER TABLE conversations ADD COLUMN last_read_at INTEGER;

-- Existing history counts as read: without this every upgraded install would
-- show its whole backlog as unread.
UPDATE conversations
SET last_read_at = (
    SELECT max(m.received_at) FROM messages m WHERE m.conversation_id = conversations.id
);
