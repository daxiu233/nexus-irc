-- Key messages_fts on messages.rowid so deletes and updates touch a single FTS
-- row instead of scanning the UNINDEXED message_id column across all history.
DROP TRIGGER IF EXISTS messages_fts_insert;
DROP TRIGGER IF EXISTS messages_fts_delete;
DROP TRIGGER IF EXISTS messages_fts_update;
DROP TABLE IF EXISTS messages_fts;

CREATE VIRTUAL TABLE messages_fts USING fts5(
    content,
    sender_nick,
    message_id UNINDEXED,
    conversation_id UNINDEXED
);

INSERT INTO messages_fts (rowid, content, sender_nick, message_id, conversation_id)
SELECT rowid, content, coalesce(sender_nick, ''), id, coalesce(conversation_id, '')
FROM messages;

CREATE TRIGGER messages_fts_insert
AFTER INSERT ON messages
BEGIN
    INSERT INTO messages_fts (rowid, content, sender_nick, message_id, conversation_id)
    VALUES (
        new.rowid,
        new.content,
        coalesce(new.sender_nick, ''),
        new.id,
        coalesce(new.conversation_id, '')
    );
END;

CREATE TRIGGER messages_fts_delete
AFTER DELETE ON messages
BEGIN
    DELETE FROM messages_fts WHERE rowid = old.rowid;
END;

CREATE TRIGGER messages_fts_update
AFTER UPDATE OF content, sender_nick, conversation_id ON messages
WHEN old.content IS NOT new.content
  OR old.sender_nick IS NOT new.sender_nick
  OR old.conversation_id IS NOT new.conversation_id
BEGIN
    DELETE FROM messages_fts WHERE rowid = old.rowid;
    INSERT INTO messages_fts (rowid, content, sender_nick, message_id, conversation_id)
    VALUES (
        new.rowid,
        new.content,
        coalesce(new.sender_nick, ''),
        new.id,
        coalesce(new.conversation_id, '')
    );
END;
