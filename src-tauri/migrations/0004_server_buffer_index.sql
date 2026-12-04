-- The server buffer reads a server's messages that belong to no conversation
-- (MOTD, numerics, server notices and errors), newest first.
CREATE INDEX idx_messages_server_buffer
    ON messages (server_id, received_at DESC, id DESC)
    WHERE conversation_id IS NULL;
