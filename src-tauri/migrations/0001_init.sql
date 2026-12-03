CREATE TABLE proxy_configs (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN ('socks5', 'http_connect')),
    host TEXT NOT NULL,
    port INTEGER NOT NULL,
    username TEXT,
    password_secret_ref TEXT,
    enabled INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE translation_providers (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN (
        'deepl', 'google_cloud', 'openai',
        'openai_compatible', 'ollama', 'libretranslate'
    )),
    name TEXT NOT NULL,
    base_url TEXT,
    model TEXT,
    enabled INTEGER NOT NULL DEFAULT 1,
    is_default INTEGER NOT NULL DEFAULT 0,
    is_fallback INTEGER NOT NULL DEFAULT 0,
    config_json TEXT NOT NULL DEFAULT '{}',
    secret_ref TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);

CREATE TABLE servers (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    host TEXT NOT NULL,
    port INTEGER NOT NULL,
    tls_mode TEXT NOT NULL CHECK (tls_mode IN ('none', 'starttls', 'tls')),
    tls_server_name TEXT,
    nick TEXT NOT NULL,
    alt_nicks_json TEXT NOT NULL DEFAULT '[]',
    username TEXT NOT NULL,
    realname TEXT NOT NULL,
    auth_method TEXT NOT NULL CHECK (auth_method IN (
        'none', 'sasl_plain', 'sasl_external', 'nickserv', 'server_pass'
    )),
    sasl_account TEXT,
    sasl_mechanism TEXT,
    sasl_password_secret_ref TEXT,
    nick_password_secret_ref TEXT,
    server_password_secret_ref TEXT,
    client_cert_path TEXT,
    proxy_id TEXT REFERENCES proxy_configs(id) ON DELETE SET NULL,
    auto_connect INTEGER NOT NULL DEFAULT 0,
    reconnect_policy_json TEXT NOT NULL DEFAULT '{}',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);

CREATE TABLE conversations (
    id TEXT PRIMARY KEY,
    server_id TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('channel', 'dm')),
    name TEXT NOT NULL,
    name_key TEXT NOT NULL,
    topic TEXT,
    is_joined INTEGER NOT NULL DEFAULT 0,
    is_favorite INTEGER NOT NULL DEFAULT 0,
    sort_order INTEGER NOT NULL DEFAULT 0,
    translation_enabled INTEGER NOT NULL DEFAULT 1,
    target_lang TEXT,
    display_mode TEXT NOT NULL DEFAULT 'bilingual' CHECK (display_mode IN (
        'original', 'translated', 'bilingual', 'hover'
    )),
    provider_id TEXT REFERENCES translation_providers(id) ON DELETE SET NULL,
    context_enabled INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    UNIQUE (server_id, kind, name_key)
);

CREATE TABLE conversation_members (
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    nick TEXT NOT NULL,
    nick_key TEXT NOT NULL,
    prefix TEXT NOT NULL DEFAULT '',
    account TEXT,
    away INTEGER,
    last_seen INTEGER,
    PRIMARY KEY (conversation_id, nick_key)
);

CREATE TABLE messages (
    id TEXT PRIMARY KEY,
    server_id TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
    conversation_id TEXT REFERENCES conversations(id) ON DELETE CASCADE,
    sender_nick TEXT,
    sender_user TEXT,
    sender_host TEXT,
    kind TEXT NOT NULL CHECK (kind IN (
        'privmsg', 'notice', 'action', 'join', 'part', 'quit', 'nick',
        'mode', 'topic', 'kick', 'server', 'error', 'ctcp'
    )),
    content TEXT NOT NULL,
    raw_line TEXT,
    tags_json TEXT,
    server_timestamp INTEGER,
    received_at INTEGER NOT NULL,
    server_msgid TEXT,
    reply_to_id TEXT REFERENCES messages(id) ON DELETE SET NULL,
    is_own INTEGER NOT NULL DEFAULT 0,
    is_deleted INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX idx_messages_conversation_time
    ON messages (conversation_id, received_at DESC, id DESC);

CREATE INDEX idx_messages_server_time
    ON messages (server_id, received_at DESC);

CREATE UNIQUE INDEX idx_messages_server_msgid
    ON messages (server_id, server_msgid)
    WHERE server_msgid IS NOT NULL;

CREATE TABLE translations (
    id TEXT PRIMARY KEY,
    message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    provider_id TEXT REFERENCES translation_providers(id) ON DELETE SET NULL,
    provider_key TEXT NOT NULL,
    provider_name_snapshot TEXT,
    source_lang TEXT,
    target_lang TEXT NOT NULL,
    content TEXT,
    status TEXT NOT NULL CHECK (status IN (
        'pending', 'success', 'error', 'cancelled', 'skipped'
    )),
    error_code TEXT,
    model TEXT,
    context_hash TEXT NOT NULL DEFAULT '',
    attempts INTEGER NOT NULL DEFAULT 0,
    next_retry_at INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    UNIQUE (message_id, provider_key, target_lang, context_hash)
);

CREATE INDEX idx_translations_message
    ON translations (message_id, updated_at DESC);

CREATE TABLE translation_cache (
    cache_key TEXT PRIMARY KEY,
    provider_id TEXT NOT NULL,
    source_text TEXT NOT NULL,
    source_lang TEXT,
    target_lang TEXT NOT NULL,
    model TEXT,
    translated_text TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER
);

CREATE INDEX idx_translation_cache_expiry
    ON translation_cache (expires_at);

CREATE TABLE preferences (
    key TEXT PRIMARY KEY,
    value_json TEXT NOT NULL,
    updated_at INTEGER NOT NULL
);

CREATE TABLE notification_rules (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN ('dm', 'mention', 'keyword')),
    pattern TEXT,
    server_id TEXT REFERENCES servers(id) ON DELETE CASCADE,
    conversation_id TEXT REFERENCES conversations(id) ON DELETE CASCADE,
    enabled INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL
);

CREATE TABLE provider_usage (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    provider_id TEXT NOT NULL REFERENCES translation_providers(id) ON DELETE CASCADE,
    day TEXT NOT NULL,
    characters INTEGER NOT NULL DEFAULT 0,
    requests INTEGER NOT NULL DEFAULT 0,
    errors INTEGER NOT NULL DEFAULT 0,
    UNIQUE (provider_id, day)
);

CREATE INDEX idx_provider_usage_day
    ON provider_usage (day);

-- Storage::connect upgrades this FTS5 table to the trigram tokenizer when the
-- bundled SQLite supports it, then rebuilds the index. The default tokenizer is
-- the portable fallback.
CREATE VIRTUAL TABLE messages_fts USING fts5(
    content,
    sender_nick,
    message_id UNINDEXED,
    conversation_id UNINDEXED
);

CREATE TRIGGER messages_fts_insert
AFTER INSERT ON messages
BEGIN
    INSERT INTO messages_fts (content, sender_nick, message_id, conversation_id)
    VALUES (new.content, coalesce(new.sender_nick, ''), new.id, coalesce(new.conversation_id, ''));
END;

CREATE TRIGGER messages_fts_delete
AFTER DELETE ON messages
BEGIN
    DELETE FROM messages_fts WHERE message_id = old.id;
END;

CREATE TRIGGER messages_fts_update
AFTER UPDATE OF content, sender_nick, conversation_id ON messages
BEGIN
    DELETE FROM messages_fts WHERE message_id = old.id;
    INSERT INTO messages_fts (content, sender_nick, message_id, conversation_id)
    VALUES (new.content, coalesce(new.sender_nick, ''), new.id, coalesce(new.conversation_id, ''));
END;
