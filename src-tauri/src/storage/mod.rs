use crate::error::{AppError, AppResult};
use crate::models::{
    AuthMethod, Conversation, ConversationKind, DisplayMode, Member, Message, MessageKind,
    MessagePage, Preferences, ProviderCapabilities, ProviderConfig, ProviderKind, ProxyConfig,
    ProxyKind, SearchHit, ServerConfig, TranslationStatus, TranslationView, default_encoding,
    now_ms, validate_proxy_fields,
};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use sqlx::sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePoolOptions, SqliteSynchronous};
use sqlx::{Row, SqlitePool};
use std::collections::HashMap;
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

const TRANSLATION_CACHE_TTL_MS: i64 = 30 * 24 * 60 * 60 * 1_000;

const MESSAGE_TRANSLATION_JOIN: &str = r#"
LEFT JOIN translations t ON t.id = (
    SELECT t2.id
    FROM translations t2
    WHERE t2.message_id = m.id
    ORDER BY
        CASE t2.status
            WHEN 'success' THEN 0
            WHEN 'pending' THEN 1
            WHEN 'error' THEN 2
            WHEN 'skipped' THEN 3
            ELSE 4
        END,
        t2.updated_at DESC
    LIMIT 1
)
"#;

/// Messages that count as unread: incoming chat lines received after the
/// conversation's read marker. Expects `m` (messages) and `c` (conversations).
const UNREAD_MESSAGE_FILTER: &str = "m.is_own = 0 AND m.is_deleted = 0 \
     AND m.kind IN ('privmsg', 'notice', 'action') \
     AND m.received_at > coalesce(c.last_read_at, 0)";

/// `unread_count` column for a query over `conversations c`.
const UNREAD_COUNT_COLUMN: &str = "(SELECT count(*) FROM messages m \
     WHERE m.conversation_id = c.id AND m.is_own = 0 AND m.is_deleted = 0 \
     AND m.kind IN ('privmsg', 'notice', 'action') \
     AND m.received_at > coalesce(c.last_read_at, 0)) AS unread_count";

/// Upper bound on unread rows scanned for mentions when listing conversations.
const MENTION_SCAN_LIMIT: u32 = 5_000;

const MESSAGE_COLUMNS: &str = r#"
m.id,
m.server_id,
m.conversation_id,
m.sender_nick,
m.sender_user,
m.sender_host,
m.kind,
m.content,
m.raw_line,
m.received_at,
m.server_msgid,
m.is_own,
t.status AS translation_status,
t.content AS translation_content,
t.provider_id AS translation_provider_id,
t.provider_name_snapshot AS translation_provider_name,
t.source_lang AS translation_source_lang,
t.target_lang AS translation_target_lang,
t.error_code AS translation_error,
t.model AS translation_model
"#;

#[derive(Clone)]
pub struct Storage {
    pool: SqlitePool,
}

#[derive(Debug, Clone, Default)]
pub struct ServerSecretRefs {
    pub server_password: Option<String>,
    pub nick_password: Option<String>,
    pub sasl_password: Option<String>,
}

#[derive(Debug, Clone)]
pub struct ProxyRecord {
    pub config: ProxyConfig,
    pub password_secret_ref: Option<String>,
}

impl ProxyRecord {
    pub fn secret_ref(&self) -> Option<&str> {
        self.password_secret_ref.as_deref()
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MessageCursor {
    pub received_at: i64,
    pub id: String,
}

impl Storage {
    pub async fn connect(path: &Path) -> AppResult<Self> {
        if let Some(parent) = path
            .parent()
            .filter(|parent| !parent.as_os_str().is_empty())
        {
            tokio::fs::create_dir_all(parent).await?;
        }

        let options = SqliteConnectOptions::new()
            .filename(path)
            .create_if_missing(true)
            .journal_mode(SqliteJournalMode::Wal)
            .foreign_keys(true)
            .synchronous(SqliteSynchronous::Normal)
            .busy_timeout(Duration::from_secs(5));

        let pool = SqlitePoolOptions::new()
            .max_connections(5)
            .acquire_timeout(Duration::from_secs(10))
            .connect_with(options)
            .await?;

        static MIGRATOR: sqlx::migrate::Migrator = sqlx::migrate!("./migrations");
        MIGRATOR
            .run(&pool)
            .await
            .map_err(|error| AppError::new("migration_error", error.to_string()))?;

        let storage = Self { pool };
        storage.configure_fts().await?;
        Ok(storage)
    }

    pub fn pool(&self) -> &SqlitePool {
        &self.pool
    }

    async fn configure_fts(&self) -> AppResult<()> {
        let fts_available: i64 =
            sqlx::query_scalar("SELECT sqlite_compileoption_used('ENABLE_FTS5')")
                .fetch_one(&self.pool)
                .await
                .unwrap_or(0);
        if fts_available == 0 {
            tracing::warn!("SQLite FTS5 is unavailable; message search will use LIKE fallback");
            return Ok(());
        }

        let mut connection = self.pool.acquire().await?;
        let _ = sqlx::query("DROP TABLE IF EXISTS temp.nexus_fts_probe")
            .execute(&mut *connection)
            .await;
        let trigram_available = sqlx::query(
            "CREATE VIRTUAL TABLE temp.nexus_fts_probe USING fts5(content, tokenize='trigram')",
        )
        .execute(&mut *connection)
        .await
        .is_ok();
        let _ = sqlx::query("DROP TABLE IF EXISTS temp.nexus_fts_probe")
            .execute(&mut *connection)
            .await;
        drop(connection);

        if !trigram_available {
            return Ok(());
        }

        let current_sql: Option<String> =
            sqlx::query_scalar("SELECT sql FROM sqlite_master WHERE name = 'messages_fts'")
                .fetch_optional(&self.pool)
                .await?;
        let delete_trigger_sql: Option<String> = sqlx::query_scalar(
            "SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = 'messages_fts_delete'",
        )
        .fetch_optional(&self.pool)
        .await?;
        let update_trigger_sql: Option<String> = sqlx::query_scalar(
            "SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = 'messages_fts_update'",
        )
        .fetch_optional(&self.pool)
        .await?;
        if current_sql
            .as_deref()
            .is_some_and(|sql| sql.to_ascii_lowercase().contains("trigram"))
            && delete_trigger_sql
                .as_deref()
                .is_some_and(|sql| sql.to_ascii_lowercase().contains("rowid = old.rowid"))
            && update_trigger_sql
                .as_deref()
                .is_some_and(|sql| sql.to_ascii_lowercase().contains("when"))
        {
            return Ok(());
        }

        let mut tx = self.pool.begin().await?;
        sqlx::query("DROP TRIGGER IF EXISTS messages_fts_insert")
            .execute(&mut *tx)
            .await?;
        sqlx::query("DROP TRIGGER IF EXISTS messages_fts_delete")
            .execute(&mut *tx)
            .await?;
        sqlx::query("DROP TRIGGER IF EXISTS messages_fts_update")
            .execute(&mut *tx)
            .await?;
        sqlx::query("DROP TABLE IF EXISTS messages_fts")
            .execute(&mut *tx)
            .await?;
        sqlx::query(
            r#"
            CREATE VIRTUAL TABLE messages_fts USING fts5(
                content,
                sender_nick,
                message_id UNINDEXED,
                conversation_id UNINDEXED,
                tokenize = 'trigram'
            )
            "#,
        )
        .execute(&mut *tx)
        .await?;
        sqlx::query(
            r#"
            INSERT INTO messages_fts (rowid, content, sender_nick, message_id, conversation_id)
            SELECT rowid, content, coalesce(sender_nick, ''), id, coalesce(conversation_id, '')
            FROM messages
            "#,
        )
        .execute(&mut *tx)
        .await?;
        sqlx::query(
            r#"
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
            END
            "#,
        )
        .execute(&mut *tx)
        .await?;
        sqlx::query(
            r#"
            CREATE TRIGGER messages_fts_delete
            AFTER DELETE ON messages
            BEGIN
                DELETE FROM messages_fts WHERE rowid = old.rowid;
            END
            "#,
        )
        .execute(&mut *tx)
        .await?;
        sqlx::query(
            r#"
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
            END
            "#,
        )
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
        Ok(())
    }

    pub async fn list_servers(&self) -> AppResult<Vec<ServerConfig>> {
        let rows = sqlx::query_as!(
            ServerRow,
            r#"
            SELECT
                id AS "id!", name, host, port, tls_mode, tls_server_name, nick, alt_nicks_json,
                auto_join_channels_json, encoding, username, realname, auth_method, sasl_account,
                sasl_mechanism,
                nick_password_secret_ref, server_password_secret_ref, auto_connect,
                client_cert_path, proxy_id, send_interval_ms
            FROM servers
            ORDER BY name COLLATE NOCASE, id
            "#,
        )
        .fetch_all(&self.pool)
        .await?;
        rows.into_iter().map(ServerRow::into_config).collect()
    }

    pub async fn get_server(&self, id: &str) -> AppResult<Option<ServerConfig>> {
        let row = sqlx::query_as!(
            ServerRow,
            r#"
            SELECT
                id AS "id!", name, host, port, tls_mode, tls_server_name, nick, alt_nicks_json,
                auto_join_channels_json, encoding, username, realname, auth_method, sasl_account,
                sasl_mechanism,
                nick_password_secret_ref, server_password_secret_ref, auto_connect,
                client_cert_path, proxy_id, send_interval_ms
            FROM servers
            WHERE id = ?
            "#,
            id,
        )
        .fetch_optional(&self.pool)
        .await?;
        row.map(ServerRow::into_config).transpose()
    }

    pub async fn save_server(&self, server: &ServerConfig) -> AppResult<ServerConfig> {
        validate_server(server)?;
        upsert_server(&self.pool, server).await?;
        self.get_server(&server.id)
            .await?
            .ok_or_else(|| AppError::internal("server disappeared after save"))
    }

    pub async fn delete_server(&self, id: &str) -> AppResult<()> {
        sqlx::query!("DELETE FROM servers WHERE id = ?", id)
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    pub async fn list_proxies(&self) -> AppResult<Vec<ProxyConfig>> {
        let rows = sqlx::query_as!(
            ProxyRow,
            r#"
            SELECT id AS "id!", kind, host, port, username, password_secret_ref, enabled
            FROM proxy_configs
            ORDER BY host COLLATE NOCASE, port, id
            "#,
        )
        .fetch_all(&self.pool)
        .await?;
        rows.into_iter()
            .map(|row| row.into_record().map(|record| record.config))
            .collect()
    }

    pub async fn get_proxy(&self, id: &str) -> AppResult<Option<ProxyConfig>> {
        Ok(self.get_proxy_record(id).await?.map(|record| record.config))
    }

    pub async fn get_proxy_record(&self, id: &str) -> AppResult<Option<ProxyRecord>> {
        let row = sqlx::query_as!(
            ProxyRow,
            r#"
            SELECT id AS "id!", kind, host, port, username, password_secret_ref, enabled
            FROM proxy_configs
            WHERE id = ?
            "#,
            id,
        )
        .fetch_optional(&self.pool)
        .await?;
        row.map(ProxyRow::into_record).transpose()
    }

    pub async fn save_proxy(&self, proxy: &ProxyConfig) -> AppResult<ProxyConfig> {
        if proxy.id.trim().is_empty() {
            return Err(AppError::invalid("proxy id is required"));
        }
        validate_proxy_fields(&proxy.host, proxy.port)?;

        let existing_secret_ref = self.proxy_secret_ref_optional(&proxy.id).await?;
        let password_secret_ref = existing_secret_ref.or_else(|| {
            proxy
                .has_password
                .then(|| format!("proxy/{}/password", proxy.id))
        });
        let kind = proxy.kind.as_str();
        let host = proxy.host.trim();
        let port = i64::from(proxy.port);
        let enabled = i64::from(proxy.enabled);

        sqlx::query!(
            r#"
            INSERT INTO proxy_configs (
                id, kind, host, port, username, password_secret_ref, enabled
            )
            VALUES (?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
                kind = excluded.kind,
                host = excluded.host,
                port = excluded.port,
                username = excluded.username,
                password_secret_ref = coalesce(
                    proxy_configs.password_secret_ref,
                    excluded.password_secret_ref
                ),
                enabled = excluded.enabled
            "#,
            proxy.id,
            kind,
            host,
            port,
            proxy.username,
            password_secret_ref,
            enabled,
        )
        .execute(&self.pool)
        .await?;

        self.get_proxy(&proxy.id)
            .await?
            .ok_or_else(|| AppError::internal("proxy disappeared after save"))
    }

    pub async fn delete_proxy(&self, id: &str) -> AppResult<()> {
        sqlx::query!("DELETE FROM proxy_configs WHERE id = ?", id)
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    pub async fn set_proxy_secret_ref(
        &self,
        proxy_id: &str,
        secret_ref: Option<&str>,
    ) -> AppResult<()> {
        let result = sqlx::query!(
            "UPDATE proxy_configs SET password_secret_ref = ? WHERE id = ?",
            secret_ref,
            proxy_id
        )
        .execute(&self.pool)
        .await?;
        if result.rows_affected() == 0 {
            return Err(AppError::not_found("proxy not found"));
        }
        Ok(())
    }

    async fn proxy_secret_ref_optional(&self, id: &str) -> AppResult<Option<String>> {
        let row = sqlx::query_scalar!(
            "SELECT password_secret_ref FROM proxy_configs WHERE id = ?",
            id
        )
        .fetch_optional(&self.pool)
        .await?;
        Ok(row.flatten())
    }

    pub async fn server_secret_refs(&self, id: &str) -> AppResult<ServerSecretRefs> {
        self.server_secret_refs_optional(id)
            .await?
            .ok_or_else(|| AppError::not_found("server not found"))
    }

    pub async fn set_server_secret_ref(
        &self,
        server_id: &str,
        field: &str,
        secret_ref: Option<&str>,
    ) -> AppResult<()> {
        let now = now_ms();
        let result = match field {
            "server_password" => sqlx::query!(
                "UPDATE servers SET server_password_secret_ref = ?, updated_at = ? WHERE id = ?",
                secret_ref,
                now,
                server_id,
            )
            .execute(&self.pool)
            .await?,
            "nick_password" => {
                sqlx::query!(
                    "UPDATE servers SET nick_password_secret_ref = ?, updated_at = ? WHERE id = ?",
                    secret_ref,
                    now,
                    server_id,
                )
                .execute(&self.pool)
                .await?
            }
            "sasl_password" => {
                sqlx::query!(
                    "UPDATE servers SET sasl_password_secret_ref = ?, updated_at = ? WHERE id = ?",
                    secret_ref,
                    now,
                    server_id,
                )
                .execute(&self.pool)
                .await?
            }
            _ => {
                return Err(AppError::invalid(
                    "field must be server_password, nick_password, or sasl_password",
                ));
            }
        };
        if result.rows_affected() == 0 {
            return Err(AppError::not_found("server not found"));
        }
        Ok(())
    }

    async fn server_secret_refs_optional(&self, id: &str) -> AppResult<Option<ServerSecretRefs>> {
        let refs = sqlx::query_as!(
            ServerSecretRefs,
            r#"
            SELECT
                server_password_secret_ref AS server_password,
                nick_password_secret_ref AS nick_password,
                sasl_password_secret_ref AS sasl_password
            FROM servers
            WHERE id = ?
            "#,
            id,
        )
        .fetch_optional(&self.pool)
        .await?;
        Ok(refs)
    }

    pub async fn list_conversations(&self) -> AppResult<Vec<Conversation>> {
        let rows = sqlx::query(sqlx::AssertSqlSafe(format!(
            r#"
            SELECT
                c.id, c.server_id, c.kind, c.name, c.name_key, c.topic, c.is_joined,
                c.is_favorite, c.sort_order, c.translation_enabled, c.target_lang,
                c.display_mode, c.provider_id, c.context_enabled, {UNREAD_COUNT_COLUMN}
            FROM conversations c
            ORDER BY c.server_id, c.is_favorite DESC, c.sort_order, c.name_key
            "#
        )))
        .fetch_all(&self.pool)
        .await?;
        let mut conversations = rows
            .iter()
            .map(row_to_conversation)
            .collect::<AppResult<Vec<_>>>()?;
        self.fill_mention_counts(&mut conversations).await?;
        Ok(conversations)
    }

    /// Counts unread messages that mention the user's nick on that network,
    /// using the same whole-word rule as the frontend (`isMentioned`).
    async fn fill_mention_counts(&self, conversations: &mut [Conversation]) -> AppResult<()> {
        let ids: Vec<&str> = conversations
            .iter()
            .filter(|conversation| conversation.unread_count > 0)
            .map(|conversation| conversation.id.as_str())
            .collect();
        if ids.is_empty() {
            return Ok(());
        }
        let placeholders = vec!["?"; ids.len()].join(", ");
        let sql = format!(
            "SELECT m.conversation_id, m.content, s.nick
             FROM messages m
             JOIN conversations c ON c.id = m.conversation_id
             JOIN servers s ON s.id = c.server_id
             WHERE m.conversation_id IN ({placeholders}) AND {UNREAD_MESSAGE_FILTER}
             ORDER BY m.received_at DESC
             LIMIT {MENTION_SCAN_LIMIT}"
        );
        let mut query = sqlx::query(sqlx::AssertSqlSafe(sql));
        for id in &ids {
            query = query.bind(*id);
        }
        let rows = query.fetch_all(&self.pool).await?;
        let mut counts: HashMap<String, u32> = HashMap::new();
        for row in &rows {
            let content: String = row.try_get("content")?;
            let nick: String = row.try_get("nick")?;
            if is_mentioned(&content, &nick) {
                let conversation_id: String = row.try_get("conversation_id")?;
                *counts.entry(conversation_id).or_default() += 1;
            }
        }
        for conversation in conversations.iter_mut() {
            conversation.mention_count = counts.get(&conversation.id).copied().unwrap_or(0);
        }
        Ok(())
    }

    /// Marks a conversation read up to `read_at` (ms; now when omitted). The
    /// read marker only moves forward.
    pub async fn mark_conversation_read(&self, id: &str, read_at: Option<i64>) -> AppResult<()> {
        let read_at = read_at.unwrap_or_else(now_ms);
        let result = sqlx::query!(
            r#"
            UPDATE conversations
            SET last_read_at = max(coalesce(last_read_at, 0), ?)
            WHERE id = ?
            "#,
            read_at,
            id,
        )
        .execute(&self.pool)
        .await?;
        if result.rows_affected() == 0 {
            return Err(AppError::not_found("conversation not found"));
        }
        Ok(())
    }

    pub async fn set_conversation_favorite(
        &self,
        id: &str,
        favorite: bool,
    ) -> AppResult<Conversation> {
        let favorite_flag = i64::from(favorite);
        let now = now_ms();
        let result = sqlx::query!(
            "UPDATE conversations SET is_favorite = ?, updated_at = ? WHERE id = ?",
            favorite_flag,
            now,
            id,
        )
        .execute(&self.pool)
        .await?;
        if result.rows_affected() == 0 {
            return Err(AppError::not_found("conversation not found"));
        }
        self.get_conversation(id)
            .await?
            .ok_or_else(|| AppError::not_found("conversation not found"))
    }

    /// Lightweight conversation lookup without unread/mention count queries,
    /// suitable for hot paths such as incoming message auto-translation.
    pub async fn get_conversation_light(&self, id: &str) -> AppResult<Option<Conversation>> {
        let row = sqlx::query_as!(
            ConversationLightRow,
            r#"
            SELECT
                c.id AS "id!", c.server_id, c.kind, c.name, c.name_key, c.topic, c.is_joined,
                c.is_favorite, c.sort_order, c.translation_enabled, c.target_lang,
                c.display_mode, c.provider_id, c.context_enabled
            FROM conversations c
            WHERE c.id = ?
            "#,
            id,
        )
        .fetch_optional(&self.pool)
        .await?;
        Ok(row.map(ConversationLightRow::into_conversation))
    }

    pub async fn get_conversation(&self, id: &str) -> AppResult<Option<Conversation>> {
        let row = sqlx::query(sqlx::AssertSqlSafe(format!(
            r#"
            SELECT
                c.id, c.server_id, c.kind, c.name, c.name_key, c.topic, c.is_joined,
                c.is_favorite, c.sort_order, c.translation_enabled, c.target_lang,
                c.display_mode, c.provider_id, c.context_enabled, {UNREAD_COUNT_COLUMN}
            FROM conversations c
            WHERE c.id = ?
            "#
        )))
        .bind(id)
        .fetch_optional(&self.pool)
        .await?;
        let Some(conversation) = row.as_ref().map(row_to_conversation).transpose()? else {
            return Ok(None);
        };
        let mut conversations = [conversation];
        self.fill_mention_counts(&mut conversations).await?;
        let [conversation] = conversations;
        Ok(Some(conversation))
    }

    #[cfg(test)]
    pub async fn save_conversation(&self, conversation: &Conversation) -> AppResult<Conversation> {
        validate_conversation(conversation)?;
        upsert_conversation(&self.pool, conversation).await?;
        self.get_conversation(&conversation.id)
            .await?
            .ok_or_else(|| AppError::internal("conversation disappeared after save"))
    }

    /// Writes an imported workspace in one transaction: either every server
    /// and conversation lands, or (on any error, e.g. a UNIQUE conflict
    /// half-way through) nothing does.
    pub async fn import_workspace(
        &self,
        servers: &[ServerConfig],
        conversations: &[Conversation],
    ) -> AppResult<()> {
        for server in servers {
            validate_server(server)?;
        }
        for conversation in conversations {
            validate_conversation(conversation)?;
        }
        let mut tx = self.pool.begin().await?;
        for server in servers {
            upsert_server(&mut *tx, server).await?;
        }
        for conversation in conversations {
            upsert_conversation(&mut *tx, conversation).await?;
        }
        tx.commit().await?;
        Ok(())
    }

    /// Upserts a conversation from the IRC session, touching only the fields
    /// the protocol owns (name, name_key, topic, is_joined).
    ///
    /// The session keeps its own in-memory copy of each conversation; user
    /// settings (translation, display mode, provider, favorite, sort order)
    /// are written by commands directly to the database, so a session save
    /// must never overwrite them with its stale copy. A brand-new row is
    /// inserted with all columns. Returns the row as stored.
    pub async fn save_conversation_protocol_fields(
        &self,
        conversation: &Conversation,
    ) -> AppResult<Conversation> {
        if conversation.id.trim().is_empty() {
            return Err(AppError::invalid("conversation id is required"));
        }
        if conversation.server_id.trim().is_empty() {
            return Err(AppError::invalid("conversation server id is required"));
        }
        let now = now_ms();
        let kind = conversation_kind_str(conversation.kind);
        let is_joined = i64::from(conversation.is_joined);
        let is_favorite = i64::from(conversation.is_favorite);
        let translation_enabled = i64::from(conversation.translation_enabled);
        let display_mode = display_mode_str(conversation.display_mode);
        let context_enabled = i64::from(conversation.context_enabled);
        sqlx::query!(
            r#"
            INSERT INTO conversations (
                id, server_id, kind, name, name_key, topic, is_joined, is_favorite,
                sort_order, translation_enabled, target_lang, display_mode, provider_id,
                context_enabled, created_at, updated_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
                name = excluded.name,
                name_key = excluded.name_key,
                topic = excluded.topic,
                is_joined = excluded.is_joined,
                updated_at = excluded.updated_at
            "#,
            conversation.id,
            conversation.server_id,
            kind,
            conversation.name,
            conversation.name_key,
            conversation.topic,
            is_joined,
            is_favorite,
            conversation.sort_order,
            translation_enabled,
            conversation.target_lang,
            display_mode,
            conversation.provider_id,
            context_enabled,
            now,
            now,
        )
        .execute(&self.pool)
        .await?;

        self.get_conversation(&conversation.id)
            .await?
            .ok_or_else(|| AppError::internal("conversation disappeared after save"))
    }

    pub async fn update_conversation_translation(
        &self,
        id: &str,
        enabled: bool,
        target_lang: Option<&str>,
        display_mode: &str,
        provider_id: Option<&str>,
        context_enabled: bool,
    ) -> AppResult<()> {
        if !matches!(
            display_mode,
            "original" | "translated" | "bilingual" | "hover"
        ) {
            return Err(AppError::invalid("invalid display mode"));
        }
        let enabled_flag = i64::from(enabled);
        let context_flag = i64::from(context_enabled);
        let now = now_ms();
        let result = sqlx::query!(
            r#"
            UPDATE conversations
            SET
                translation_enabled = ?,
                target_lang = ?,
                display_mode = ?,
                provider_id = ?,
                context_enabled = ?,
                updated_at = ?
            WHERE id = ?
            "#,
            enabled_flag,
            target_lang,
            display_mode,
            provider_id,
            context_flag,
            now,
            id,
        )
        .execute(&self.pool)
        .await?;
        if result.rows_affected() == 0 {
            return Err(AppError::not_found("conversation not found"));
        }
        Ok(())
    }

    pub async fn reorder_conversations(
        &self,
        server_id: &str,
        ordered_ids: &[String],
    ) -> AppResult<()> {
        let mut tx = self.pool.begin().await?;
        let now = now_ms();
        for (index, conversation_id) in ordered_ids.iter().enumerate() {
            let sort_order = index as i64;
            let result = sqlx::query!(
                "UPDATE conversations SET sort_order = ?, updated_at = ?
                 WHERE id = ? AND server_id = ?",
                sort_order,
                now,
                conversation_id,
                server_id,
            )
            .execute(&mut *tx)
            .await?;
            if result.rows_affected() == 0 {
                return Err(AppError::not_found(format!(
                    "conversation {conversation_id} does not belong to server {server_id}"
                )));
            }
        }
        tx.commit().await?;
        Ok(())
    }

    pub async fn insert_message(&self, message: &Message) -> AppResult<()> {
        if message.id.trim().is_empty() {
            return Err(AppError::invalid("message id is required"));
        }
        if message.server_id.trim().is_empty() {
            return Err(AppError::invalid("message server id is required"));
        }
        if let Some(server_msgid) = message
            .server_msgid
            .as_deref()
            .filter(|msgid| !msgid.trim().is_empty())
        {
            let existing_id = sqlx::query_scalar!(
                r#"
                SELECT id AS "id!"
                FROM messages
                WHERE server_id = ? AND server_msgid = ?
                "#,
                message.server_id,
                server_msgid,
            )
            .fetch_optional(&self.pool)
            .await?;
            if let Some(existing_id) = existing_id
                && existing_id != message.id
            {
                return Ok(());
            }
        }
        let tags_json = message
            .raw_line
            .as_deref()
            .and_then(tags_json_from_raw_line);
        let kind = message_kind_str(message.kind);
        let is_own = i64::from(message.is_own);
        sqlx::query!(
            r#"
            INSERT INTO messages (
                id, server_id, conversation_id, sender_nick, sender_user, sender_host,
                kind, content, raw_line, tags_json, server_timestamp, received_at,
                server_msgid, reply_to_id, is_own, is_deleted
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, NULL, ?, 0)
            ON CONFLICT(id) DO UPDATE SET
                server_id = excluded.server_id,
                conversation_id = excluded.conversation_id,
                sender_nick = excluded.sender_nick,
                sender_user = excluded.sender_user,
                sender_host = excluded.sender_host,
                kind = excluded.kind,
                content = excluded.content,
                raw_line = coalesce(excluded.raw_line, messages.raw_line),
                tags_json = coalesce(excluded.tags_json, messages.tags_json),
                received_at = excluded.received_at,
                server_msgid = coalesce(excluded.server_msgid, messages.server_msgid),
                is_own = excluded.is_own
            "#,
            message.id,
            message.server_id,
            message.conversation_id,
            message.sender,
            message.sender_user,
            message.sender_host,
            kind,
            message.content,
            message.raw_line,
            tags_json,
            message.timestamp,
            message.server_msgid,
            is_own,
        )
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    pub async fn get_message(&self, id: &str) -> AppResult<Option<Message>> {
        let sql = format!(
            "SELECT {MESSAGE_COLUMNS} FROM messages m {MESSAGE_TRANSLATION_JOIN} WHERE m.id = ?"
        );
        let row = sqlx::query(sqlx::AssertSqlSafe(sql))
            .bind(id)
            .fetch_optional(&self.pool)
            .await?;
        row.as_ref().map(row_to_message).transpose()
    }

    pub async fn list_messages(
        &self,
        conversation_id: &str,
        limit: u32,
        before: Option<i64>,
    ) -> AppResult<MessagePage> {
        self.list_messages_inner(
            MessageScope::Conversation(conversation_id),
            limit,
            before,
            None,
        )
        .await
    }

    /// The server buffer: messages that belong to no conversation (server
    /// notices, MOTD and other numerics, server errors).
    pub async fn list_server_messages(
        &self,
        server_id: &str,
        limit: u32,
        before: Option<i64>,
    ) -> AppResult<MessagePage> {
        self.list_messages_inner(MessageScope::ServerBuffer(server_id), limit, before, None)
            .await
    }

    #[cfg(test)]
    pub async fn list_messages_with_cursor(
        &self,
        conversation_id: &str,
        limit: u32,
        cursor: Option<&MessageCursor>,
    ) -> AppResult<MessagePage> {
        self.list_messages_inner(
            MessageScope::Conversation(conversation_id),
            limit,
            None,
            cursor,
        )
        .await
    }

    async fn list_messages_inner(
        &self,
        scope: MessageScope<'_>,
        limit: u32,
        before: Option<i64>,
        cursor: Option<&MessageCursor>,
    ) -> AppResult<MessagePage> {
        let limit = limit.clamp(1, 500);
        let (scope_filter, scope_id) = match scope {
            MessageScope::Conversation(id) => ("m.conversation_id = ?", id),
            MessageScope::ServerBuffer(id) => ("m.server_id = ? AND m.conversation_id IS NULL", id),
        };
        let mut sql = format!(
            "SELECT {MESSAGE_COLUMNS} FROM messages m {MESSAGE_TRANSLATION_JOIN}
             WHERE {scope_filter} AND m.is_deleted = 0"
        );
        if cursor.is_some() {
            sql.push_str(" AND (m.received_at < ? OR (m.received_at = ? AND m.id < ?))");
        } else if before.is_some() {
            sql.push_str(" AND m.received_at < ?");
        }
        sql.push_str(" ORDER BY m.received_at DESC, m.id DESC LIMIT ?");

        let mut query = sqlx::query(sqlx::AssertSqlSafe(sql)).bind(scope_id);
        if let Some(cursor) = cursor {
            query = query
                .bind(cursor.received_at)
                .bind(cursor.received_at)
                .bind(&cursor.id);
        } else if let Some(before) = before {
            query = query.bind(before);
        }
        let rows = query
            .bind(i64::from(limit) + 1)
            .fetch_all(&self.pool)
            .await?;

        let has_more = rows.len() > limit as usize;
        let messages = rows
            .iter()
            .take(limit as usize)
            .map(row_to_message)
            .collect::<AppResult<Vec<_>>>()?;
        Ok(MessagePage { messages, has_more })
    }

    /// Full-text search, optionally restricted to one conversation. The
    /// conversation filter is applied in SQL, before LIMIT, so a scoped
    /// search returns up to `limit` hits from that conversation.
    pub async fn search_messages_in(
        &self,
        query: &str,
        conversation_id: Option<&str>,
        limit: u32,
    ) -> AppResult<Vec<SearchHit>> {
        let query = query.trim();
        if query.is_empty() {
            return Ok(Vec::new());
        }
        let limit = limit.clamp(1, 200);

        if query.chars().count() >= 3 {
            let fts_query = format!("\"{}\"", query.replace('"', "\"\""));
            let sql = format!(
                r#"
                SELECT {MESSAGE_COLUMNS}, c.name AS conversation_name, s.name AS server_name
                FROM messages_fts f
                JOIN messages m ON m.rowid = f.rowid
                LEFT JOIN conversations c ON c.id = m.conversation_id
                JOIN servers s ON s.id = m.server_id
                {MESSAGE_TRANSLATION_JOIN}
                WHERE messages_fts MATCH ? AND m.is_deleted = 0
                  AND (? IS NULL OR m.conversation_id = ?)
                ORDER BY m.received_at DESC, m.id DESC
                LIMIT ?
                "#
            );
            match sqlx::query(sqlx::AssertSqlSafe(sql))
                .bind(fts_query)
                .bind(conversation_id)
                .bind(conversation_id)
                .bind(i64::from(limit))
                .fetch_all(&self.pool)
                .await
            {
                Ok(rows) if !rows.is_empty() => {
                    return rows.iter().map(row_to_search_hit).collect();
                }
                Ok(_) => {}
                Err(error) => {
                    tracing::debug!(%error, "FTS search failed; using LIKE fallback");
                }
            }
        }

        self.search_messages_like(query, conversation_id, limit)
            .await
    }

    async fn search_messages_like(
        &self,
        query: &str,
        conversation_id: Option<&str>,
        limit: u32,
    ) -> AppResult<Vec<SearchHit>> {
        let sql = format!(
            r#"
            SELECT {MESSAGE_COLUMNS}, c.name AS conversation_name, s.name AS server_name
            FROM messages m
            LEFT JOIN conversations c ON c.id = m.conversation_id
            JOIN servers s ON s.id = m.server_id
            {MESSAGE_TRANSLATION_JOIN}
            WHERE m.is_deleted = 0
              AND (
                instr(lower(m.content), lower(?)) > 0
                OR instr(lower(coalesce(m.sender_nick, '')), lower(?)) > 0
              )
              AND (? IS NULL OR m.conversation_id = ?)
            ORDER BY m.received_at DESC, m.id DESC
            LIMIT ?
            "#
        );
        let rows = sqlx::query(sqlx::AssertSqlSafe(sql))
            .bind(query)
            .bind(query)
            .bind(conversation_id)
            .bind(conversation_id)
            .bind(i64::from(limit))
            .fetch_all(&self.pool)
            .await?;
        rows.iter().map(row_to_search_hit).collect()
    }

    pub async fn update_message_translation(
        &self,
        message_id: &str,
        translation: &TranslationView,
    ) -> AppResult<()> {
        let exists = sqlx::query_scalar!(
            r#"SELECT 1 AS "exists!: i64" FROM messages WHERE id = ?"#,
            message_id,
        )
        .fetch_optional(&self.pool)
        .await?;
        if exists.is_none() {
            return Err(AppError::not_found("message not found"));
        }

        let id = uuid::Uuid::now_v7().to_string();
        let provider_id = translation.provider_id.as_deref();
        let provider_key = provider_id
            .or(translation.provider_name.as_deref())
            .unwrap_or("none");
        let target_lang = translation.target_lang.as_deref().unwrap_or("");
        let status = translation_status_str(translation.status);
        let error = translation.error.as_deref().map(truncate);
        let now = now_ms();
        sqlx::query!(
            r#"
            INSERT INTO translations (
                id, message_id, provider_id, provider_key, provider_name_snapshot,
                source_lang, target_lang, content, status, error_code, model,
                context_hash, attempts, next_retry_at, created_at, updated_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', 1, NULL, ?, ?)
            ON CONFLICT(message_id, provider_key, target_lang, context_hash) DO UPDATE SET
                provider_id = excluded.provider_id,
                provider_name_snapshot = excluded.provider_name_snapshot,
                source_lang = excluded.source_lang,
                content = excluded.content,
                status = excluded.status,
                error_code = excluded.error_code,
                model = excluded.model,
                attempts = translations.attempts + 1,
                next_retry_at = NULL,
                updated_at = excluded.updated_at
            "#,
            id,
            message_id,
            provider_id,
            provider_key,
            translation.provider_name,
            translation.source_lang,
            target_lang,
            translation.content,
            status,
            error,
            translation.model,
            now,
            now,
        )
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    pub async fn list_members(&self, conversation_id: &str) -> AppResult<Vec<Member>> {
        let rows = sqlx::query!(
            r#"
            SELECT nick, nick_key, prefix, account, away
            FROM conversation_members
            WHERE conversation_id = ?
            ORDER BY nick_key
            "#,
            conversation_id,
        )
        .fetch_all(&self.pool)
        .await?;
        Ok(rows
            .into_iter()
            .map(|row| Member {
                nick: row.nick,
                nick_key: row.nick_key,
                prefix: row.prefix,
                account: row.account,
                away: row.away.map(|value| value != 0),
            })
            .collect())
    }

    pub async fn replace_members(
        &self,
        conversation_id: &str,
        members: &[Member],
    ) -> AppResult<()> {
        let mut tx = self.pool.begin().await?;
        sqlx::query!(
            "DELETE FROM conversation_members WHERE conversation_id = ?",
            conversation_id,
        )
        .execute(&mut *tx)
        .await?;
        let now = now_ms();
        for member in members {
            let away = member.away.map(i64::from);
            sqlx::query!(
                r#"
                INSERT INTO conversation_members (
                    conversation_id, nick, nick_key, prefix, account, away, last_seen
                )
                VALUES (?, ?, ?, ?, ?, ?, ?)
                "#,
                conversation_id,
                member.nick,
                member.nick_key,
                member.prefix,
                member.account,
                away,
                now,
            )
            .execute(&mut *tx)
            .await?;
        }
        tx.commit().await?;
        Ok(())
    }

    pub async fn list_providers(&self) -> AppResult<Vec<ProviderConfig>> {
        let rows = sqlx::query_as!(
            ProviderRow,
            r#"
            SELECT
                id AS "id!", kind, name, base_url, model, enabled, is_default, is_fallback,
                config_json, secret_ref
            FROM translation_providers
            ORDER BY is_default DESC, is_fallback DESC, name COLLATE NOCASE, id
            "#,
        )
        .fetch_all(&self.pool)
        .await?;
        Ok(rows.into_iter().map(ProviderRow::into_config).collect())
    }

    pub async fn get_provider(&self, id: &str) -> AppResult<Option<ProviderConfig>> {
        let row = sqlx::query_as!(
            ProviderRow,
            r#"
            SELECT
                id AS "id!", kind, name, base_url, model, enabled, is_default, is_fallback,
                config_json, secret_ref
            FROM translation_providers
            WHERE id = ?
            "#,
            id,
        )
        .fetch_optional(&self.pool)
        .await?;
        Ok(row.map(ProviderRow::into_config))
    }

    pub async fn save_provider(&self, provider: &ProviderConfig) -> AppResult<ProviderConfig> {
        if provider.id.trim().is_empty() {
            return Err(AppError::invalid("provider id is required"));
        }
        if provider.name.trim().is_empty() {
            return Err(AppError::invalid("provider name is required"));
        }
        let existing_secret = self.provider_secret_ref_optional(&provider.id).await?;
        let secret_ref = existing_secret.or_else(|| {
            provider
                .has_secret
                .then(|| format!("provider/{}/api_key", provider.id))
        });
        let now = now_ms();
        let config_json = serde_json::to_string(&provider.config)?;
        let kind = provider_kind_str(provider.kind);
        let enabled = i64::from(provider.enabled);
        let is_default = i64::from(provider.is_default);
        let is_fallback = i64::from(provider.is_fallback);
        sqlx::query!(
            r#"
            INSERT INTO translation_providers (
                id, kind, name, base_url, model, enabled, is_default, is_fallback,
                config_json, secret_ref, created_at, updated_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
                kind = excluded.kind,
                name = excluded.name,
                base_url = excluded.base_url,
                model = excluded.model,
                enabled = excluded.enabled,
                is_default = excluded.is_default,
                is_fallback = excluded.is_fallback,
                config_json = excluded.config_json,
                secret_ref = coalesce(
                    translation_providers.secret_ref,
                    excluded.secret_ref
                ),
                updated_at = excluded.updated_at
            "#,
            provider.id,
            kind,
            provider.name,
            provider.base_url,
            provider.model,
            enabled,
            is_default,
            is_fallback,
            config_json,
            secret_ref,
            now,
            now,
        )
        .execute(&self.pool)
        .await?;

        self.get_provider(&provider.id)
            .await?
            .ok_or_else(|| AppError::internal("provider disappeared after save"))
    }

    pub async fn delete_provider(&self, id: &str) -> AppResult<()> {
        sqlx::query!("DELETE FROM translation_providers WHERE id = ?", id)
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    pub async fn provider_secret_ref(&self, id: &str) -> AppResult<Option<String>> {
        let row = sqlx::query_scalar!(
            "SELECT secret_ref FROM translation_providers WHERE id = ?",
            id,
        )
        .fetch_optional(&self.pool)
        .await?;
        row.ok_or_else(|| AppError::not_found("provider not found"))
    }

    pub async fn set_provider_secret_ref(
        &self,
        provider_id: &str,
        secret_ref: Option<&str>,
    ) -> AppResult<()> {
        let now = now_ms();
        let result = sqlx::query!(
            "UPDATE translation_providers SET secret_ref = ?, updated_at = ? WHERE id = ?",
            secret_ref,
            now,
            provider_id,
        )
        .execute(&self.pool)
        .await?;
        if result.rows_affected() == 0 {
            return Err(AppError::not_found("provider not found"));
        }
        Ok(())
    }

    async fn provider_secret_ref_optional(&self, id: &str) -> AppResult<Option<String>> {
        let row = sqlx::query_scalar!(
            "SELECT secret_ref FROM translation_providers WHERE id = ?",
            id,
        )
        .fetch_optional(&self.pool)
        .await?;
        Ok(row.flatten())
    }

    pub async fn get_preferences(&self) -> AppResult<Preferences> {
        let default = serde_json::to_value(Preferences::default())?;
        let mut object = default
            .as_object()
            .cloned()
            .ok_or_else(|| AppError::internal("preferences defaults are not an object"))?;
        let rows = sqlx::query!(r#"SELECT key AS "key!", value_json FROM preferences"#)
            .fetch_all(&self.pool)
            .await?;
        for row in rows {
            let value: Value = serde_json::from_str(&row.value_json)?;
            object.insert(row.key, value);
        }
        Ok(serde_json::from_value(Value::Object(object))?)
    }

    pub async fn save_preferences(&self, preferences: &Preferences) -> AppResult<()> {
        let value = serde_json::to_value(preferences)?;
        let object = value
            .as_object()
            .ok_or_else(|| AppError::internal("preferences are not an object"))?;
        let now = now_ms();
        let mut tx = self.pool.begin().await?;
        for (key, value) in object {
            let value_json = serde_json::to_string(value)?;
            sqlx::query!(
                r#"
                INSERT INTO preferences (key, value_json, updated_at)
                VALUES (?, ?, ?)
                ON CONFLICT(key) DO UPDATE SET
                    value_json = excluded.value_json,
                    updated_at = excluded.updated_at
                "#,
                key,
                value_json,
                now,
            )
            .execute(&mut *tx)
            .await?;
        }
        tx.commit().await?;
        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn cache_translation(
        &self,
        cache_key: &str,
        source_text: &str,
        source_lang: Option<&str>,
        target_lang: &str,
        provider_id: &str,
        model: Option<&str>,
        translated_text: &str,
    ) -> AppResult<()> {
        let now = now_ms();
        let expires_at = now.saturating_add(TRANSLATION_CACHE_TTL_MS);
        sqlx::query!(
            r#"
            INSERT INTO translation_cache (
                cache_key, provider_id, source_text, source_lang, target_lang,
                model, translated_text, created_at, expires_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(cache_key) DO UPDATE SET
                source_text = excluded.source_text,
                source_lang = excluded.source_lang,
                target_lang = excluded.target_lang,
                provider_id = excluded.provider_id,
                model = excluded.model,
                translated_text = excluded.translated_text,
                expires_at = excluded.expires_at
            "#,
            cache_key,
            provider_id,
            source_text,
            source_lang,
            target_lang,
            model,
            translated_text,
            now,
            expires_at,
        )
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    #[cfg(test)]
    pub async fn get_cached_translation(&self, cache_key: &str) -> AppResult<Option<String>> {
        let now = now_ms();
        let row = sqlx::query_scalar!(
            r#"
            SELECT translated_text
            FROM translation_cache
            WHERE cache_key = ?
              AND (expires_at IS NULL OR expires_at > ?)
            "#,
            cache_key,
            now,
        )
        .fetch_optional(&self.pool)
        .await?;
        Ok(row)
    }

    pub async fn prune_expired_translation_cache(&self) -> AppResult<u64> {
        let now = now_ms();
        let result = sqlx::query!(
            r#"
            DELETE FROM translation_cache
            WHERE expires_at IS NOT NULL AND expires_at <= ?
            "#,
            now,
        )
        .execute(&self.pool)
        .await?;
        Ok(result.rows_affected())
    }

    pub async fn record_provider_usage(
        &self,
        provider_id: &str,
        characters: u64,
        requests: u64,
        errors: u64,
    ) -> AppResult<()> {
        let characters = characters.min(i64::MAX as u64) as i64;
        let requests = requests.min(i64::MAX as u64) as i64;
        let errors = errors.min(i64::MAX as u64) as i64;
        sqlx::query!(
            r#"
            INSERT INTO provider_usage (
                provider_id, day, characters, requests, errors
            )
            VALUES (?, date('now'), ?, ?, ?)
            ON CONFLICT(provider_id, day) DO UPDATE SET
                characters = provider_usage.characters + excluded.characters,
                requests = provider_usage.requests + excluded.requests,
                errors = provider_usage.errors + excluded.errors
            "#,
            provider_id,
            characters,
            requests,
            errors,
        )
        .execute(&self.pool)
        .await?;
        Ok(())
    }
}

pub fn capabilities_for_kind(kind: ProviderKind) -> ProviderCapabilities {
    match kind {
        ProviderKind::DeepL => ProviderCapabilities {
            detection: true,
            glossary: true,
            context: true,
            max_chars_per_request: Some(128_000),
            max_requests_per_minute: None,
        },
        ProviderKind::GoogleCloud => ProviderCapabilities {
            detection: true,
            glossary: false,
            context: false,
            max_chars_per_request: Some(30_000),
            max_requests_per_minute: None,
        },
        ProviderKind::OpenAi => ProviderCapabilities {
            detection: false,
            glossary: false,
            context: true,
            max_chars_per_request: Some(32_000),
            max_requests_per_minute: None,
        },
        ProviderKind::OpenAiCompatible => ProviderCapabilities {
            detection: false,
            glossary: false,
            context: true,
            max_chars_per_request: Some(32_000),
            max_requests_per_minute: None,
        },
        ProviderKind::Ollama => ProviderCapabilities {
            detection: false,
            glossary: false,
            context: true,
            max_chars_per_request: None,
            max_requests_per_minute: None,
        },
        ProviderKind::LibreTranslate => ProviderCapabilities {
            detection: true,
            glossary: false,
            context: false,
            max_chars_per_request: None,
            max_requests_per_minute: None,
        },
    }
}

#[derive(Clone, Copy)]
enum MessageScope<'a> {
    Conversation(&'a str),
    ServerBuffer(&'a str),
}

fn validate_server(server: &ServerConfig) -> AppResult<()> {
    if server.id.trim().is_empty() {
        return Err(AppError::invalid("server id is required"));
    }
    if server.host.trim().is_empty() {
        return Err(AppError::invalid("server host is required"));
    }
    if server.nick.trim().is_empty() {
        return Err(AppError::invalid("server nick is required"));
    }
    Ok(())
}

async fn upsert_server<'c, E>(executor: E, server: &ServerConfig) -> AppResult<()>
where
    E: sqlx::Executor<'c, Database = sqlx::Sqlite>,
{
    // Existing secret refs always win (coalesce in the upsert), so only the
    // default refs for a new row are computed here.
    let nick_password_ref = server
        .has_nick_password
        .then(|| format!("server/{}/nick_password", server.id));
    let server_password_ref = server
        .has_server_password
        .then(|| format!("server/{}/server_password", server.id));
    let sasl_password_ref: Option<String> = None;

    let now = now_ms();
    let port = i64::from(server.port);
    let alt_nicks = serde_json::to_string(&server.alt_nicks)?;
    let auto_join_channels = serde_json::to_string(&server.auto_join_channels)?;
    let encoding = match server.encoding.trim() {
        "" => default_encoding(),
        encoding => encoding.to_string(),
    };
    let tls_mode = if server.tls { "tls" } else { "none" };
    let auth_method = auth_method_str(server.auth_method);
    let auto_connect = i64::from(server.auto_connect);
    let send_interval_ms = i64::from(crate::models::clamp_send_interval_ms(
        server.send_interval_ms,
    ));
    sqlx::query!(
        r#"
        INSERT INTO servers (
            id, name, host, port, tls_mode, tls_server_name, nick, alt_nicks_json,
            auto_join_channels_json, encoding, username, realname, auth_method,
            sasl_account, sasl_mechanism,
            sasl_password_secret_ref, nick_password_secret_ref,
            server_password_secret_ref, client_cert_path, proxy_id, auto_connect,
            send_interval_ms, reconnect_policy_json, created_at, updated_at
        )
        VALUES (
            ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '{}', ?, ?
        )
        ON CONFLICT(id) DO UPDATE SET
            name = excluded.name,
            host = excluded.host,
            port = excluded.port,
            tls_mode = excluded.tls_mode,
            tls_server_name = excluded.tls_server_name,
            nick = excluded.nick,
            alt_nicks_json = excluded.alt_nicks_json,
            auto_join_channels_json = excluded.auto_join_channels_json,
            encoding = excluded.encoding,
            username = excluded.username,
            realname = excluded.realname,
            auth_method = excluded.auth_method,
            sasl_account = excluded.sasl_account,
            sasl_mechanism = excluded.sasl_mechanism,
            sasl_password_secret_ref = coalesce(
                servers.sasl_password_secret_ref,
                excluded.sasl_password_secret_ref
            ),
            nick_password_secret_ref = coalesce(
                servers.nick_password_secret_ref,
                excluded.nick_password_secret_ref
            ),
            server_password_secret_ref = coalesce(
                servers.server_password_secret_ref,
                excluded.server_password_secret_ref
            ),
            client_cert_path = excluded.client_cert_path,
            proxy_id = excluded.proxy_id,
            auto_connect = excluded.auto_connect,
            send_interval_ms = excluded.send_interval_ms,
            updated_at = excluded.updated_at
        "#,
        server.id,
        server.name,
        server.host,
        port,
        tls_mode,
        server.tls_server_name,
        server.nick,
        alt_nicks,
        auto_join_channels,
        encoding,
        server.username,
        server.realname,
        auth_method,
        server.sasl_account,
        server.sasl_mechanism,
        sasl_password_ref,
        nick_password_ref,
        server_password_ref,
        server.client_cert_path,
        server.proxy_id,
        auto_connect,
        send_interval_ms,
        now,
        now,
    )
    .execute(executor)
    .await?;
    Ok(())
}

fn validate_conversation(conversation: &Conversation) -> AppResult<()> {
    if conversation.id.trim().is_empty() {
        return Err(AppError::invalid("conversation id is required"));
    }
    if conversation.server_id.trim().is_empty() {
        return Err(AppError::invalid("conversation server id is required"));
    }
    Ok(())
}

async fn upsert_conversation<'c, E>(executor: E, conversation: &Conversation) -> AppResult<()>
where
    E: sqlx::Executor<'c, Database = sqlx::Sqlite>,
{
    let now = now_ms();
    let kind = conversation_kind_str(conversation.kind);
    let is_joined = i64::from(conversation.is_joined);
    let is_favorite = i64::from(conversation.is_favorite);
    let translation_enabled = i64::from(conversation.translation_enabled);
    let display_mode = display_mode_str(conversation.display_mode);
    let context_enabled = i64::from(conversation.context_enabled);
    sqlx::query!(
        r#"
        INSERT INTO conversations (
            id, server_id, kind, name, name_key, topic, is_joined, is_favorite,
            sort_order, translation_enabled, target_lang, display_mode, provider_id,
            context_enabled, created_at, updated_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
            server_id = excluded.server_id,
            kind = excluded.kind,
            name = excluded.name,
            name_key = excluded.name_key,
            topic = excluded.topic,
            is_joined = excluded.is_joined,
            is_favorite = excluded.is_favorite,
            sort_order = excluded.sort_order,
            translation_enabled = excluded.translation_enabled,
            target_lang = excluded.target_lang,
            display_mode = excluded.display_mode,
            provider_id = excluded.provider_id,
            context_enabled = excluded.context_enabled,
            updated_at = excluded.updated_at
        "#,
        conversation.id,
        conversation.server_id,
        kind,
        conversation.name,
        conversation.name_key,
        conversation.topic,
        is_joined,
        is_favorite,
        conversation.sort_order,
        translation_enabled,
        conversation.target_lang,
        display_mode,
        conversation.provider_id,
        context_enabled,
        now,
        now,
    )
    .execute(executor)
    .await?;
    Ok(())
}

struct ServerRow {
    id: String,
    name: String,
    host: String,
    port: i64,
    tls_mode: String,
    tls_server_name: Option<String>,
    nick: String,
    alt_nicks_json: String,
    auto_join_channels_json: String,
    encoding: String,
    username: String,
    realname: String,
    auth_method: String,
    sasl_account: Option<String>,
    sasl_mechanism: Option<String>,
    nick_password_secret_ref: Option<String>,
    server_password_secret_ref: Option<String>,
    auto_connect: i64,
    client_cert_path: Option<String>,
    proxy_id: Option<String>,
    send_interval_ms: i64,
}

impl ServerRow {
    fn into_config(self) -> AppResult<ServerConfig> {
        let alt_nicks: Vec<String> = serde_json::from_str(&self.alt_nicks_json)?;
        let auto_join_channels: Vec<String> = serde_json::from_str(&self.auto_join_channels_json)?;
        Ok(ServerConfig {
            id: self.id,
            name: self.name,
            host: self.host,
            port: self.port.try_into().unwrap_or(0),
            tls: self.tls_mode != "none",
            tls_server_name: self.tls_server_name,
            nick: self.nick,
            alt_nicks,
            auto_join_channels,
            encoding: self.encoding,
            username: self.username,
            realname: self.realname,
            auth_method: auth_method_from_str(&self.auth_method),
            sasl_account: self.sasl_account,
            sasl_mechanism: self.sasl_mechanism,
            has_nick_password: self.nick_password_secret_ref.is_some(),
            has_server_password: self.server_password_secret_ref.is_some(),
            auto_connect: self.auto_connect != 0,
            client_cert_path: self.client_cert_path,
            proxy_id: self.proxy_id,
            send_interval_ms: crate::models::clamp_send_interval_ms(
                self.send_interval_ms.try_into().unwrap_or(0),
            ),
        })
    }
}

struct ProxyRow {
    id: String,
    kind: String,
    host: String,
    port: i64,
    username: Option<String>,
    password_secret_ref: Option<String>,
    enabled: i64,
}

impl ProxyRow {
    fn into_record(self) -> AppResult<ProxyRecord> {
        let has_password = self.password_secret_ref.is_some();
        Ok(ProxyRecord {
            config: ProxyConfig {
                id: self.id,
                kind: ProxyKind::from_db_str(&self.kind)?,
                host: self.host,
                port: self.port.try_into().unwrap_or(0),
                username: self.username,
                has_password,
                enabled: self.enabled != 0,
            },
            password_secret_ref: self.password_secret_ref,
        })
    }
}

struct ConversationLightRow {
    id: String,
    server_id: String,
    kind: String,
    name: String,
    name_key: String,
    topic: Option<String>,
    is_joined: i64,
    is_favorite: i64,
    sort_order: i64,
    translation_enabled: i64,
    target_lang: Option<String>,
    display_mode: String,
    provider_id: Option<String>,
    context_enabled: i64,
}

impl ConversationLightRow {
    fn into_conversation(self) -> Conversation {
        Conversation {
            id: self.id,
            server_id: self.server_id,
            kind: conversation_kind_from_str(&self.kind),
            name: self.name,
            name_key: self.name_key,
            topic: self.topic,
            is_joined: self.is_joined != 0,
            is_favorite: self.is_favorite != 0,
            sort_order: self.sort_order,
            unread_count: 0,
            mention_count: 0,
            translation_enabled: self.translation_enabled != 0,
            target_lang: self.target_lang,
            display_mode: display_mode_from_str(&self.display_mode),
            provider_id: self.provider_id,
            context_enabled: self.context_enabled != 0,
        }
    }
}

/// RFC 1459 case folding for one character.
fn irc_fold(ch: char) -> char {
    match ch {
        '[' => '{',
        ']' => '}',
        '\\' => '|',
        '~' => '^',
        other => other.to_ascii_lowercase(),
    }
}

fn is_nick_char(ch: char) -> bool {
    ch.is_ascii_alphanumeric() || "_-[]\\`^{}|".contains(ch)
}

/// Whether `content` mentions `nick` as a whole word (mirrors `isMentioned`
/// in src/lib/irc.ts): the match may not touch another nickname character.
pub(crate) fn is_mentioned(content: &str, nick: &str) -> bool {
    if nick.is_empty() || content.is_empty() {
        return false;
    }
    let haystack: Vec<char> = content.chars().map(irc_fold).collect();
    let needle: Vec<char> = nick.chars().map(irc_fold).collect();
    if needle.len() > haystack.len() {
        return false;
    }
    (0..=haystack.len() - needle.len()).any(|start| {
        haystack[start..start + needle.len()] == needle[..]
            && (start == 0 || !is_nick_char(haystack[start - 1]))
            && haystack
                .get(start + needle.len())
                .is_none_or(|&next| !is_nick_char(next))
    })
}

struct ProviderRow {
    id: String,
    kind: String,
    name: String,
    base_url: Option<String>,
    model: Option<String>,
    enabled: i64,
    is_default: i64,
    is_fallback: i64,
    config_json: String,
    secret_ref: Option<String>,
}

impl ProviderRow {
    fn into_config(self) -> ProviderConfig {
        let kind = provider_kind_from_str(&self.kind);
        let config =
            serde_json::from_str(&self.config_json).unwrap_or_else(|_| Value::Object(Map::new()));
        ProviderConfig {
            id: self.id,
            kind,
            name: self.name,
            base_url: self.base_url,
            model: self.model,
            enabled: self.enabled != 0,
            is_default: self.is_default != 0,
            is_fallback: self.is_fallback != 0,
            has_secret: self.secret_ref.is_some(),
            config,
            capabilities: capabilities_for_kind(kind),
        }
    }
}

fn row_to_conversation(row: &sqlx::sqlite::SqliteRow) -> AppResult<Conversation> {
    let kind: String = row.try_get("kind")?;
    let display_mode: String = row.try_get("display_mode")?;
    Ok(Conversation {
        id: row.try_get("id")?,
        server_id: row.try_get("server_id")?,
        kind: conversation_kind_from_str(&kind),
        name: row.try_get("name")?,
        name_key: row.try_get("name_key")?,
        topic: row.try_get("topic")?,
        is_joined: row.try_get::<i64, _>("is_joined")? != 0,
        is_favorite: row.try_get::<i64, _>("is_favorite")? != 0,
        sort_order: row.try_get("sort_order")?,
        unread_count: row
            .try_get::<Option<i64>, _>("unread_count")
            .ok()
            .flatten()
            .and_then(|count| u32::try_from(count).ok())
            .unwrap_or(0),
        mention_count: 0,
        translation_enabled: row.try_get::<i64, _>("translation_enabled")? != 0,
        target_lang: row.try_get("target_lang")?,
        display_mode: display_mode_from_str(&display_mode),
        provider_id: row.try_get("provider_id")?,
        context_enabled: row.try_get::<i64, _>("context_enabled")? != 0,
    })
}

fn row_to_message(row: &sqlx::sqlite::SqliteRow) -> AppResult<Message> {
    let kind: String = row.try_get("kind")?;
    let translation_status: Option<String> = row.try_get("translation_status")?;
    let translation = translation_status
        .map(|status| {
            Ok::<_, sqlx::Error>(TranslationView {
                status: translation_status_from_str(&status),
                content: row.try_get("translation_content")?,
                provider_id: row.try_get("translation_provider_id")?,
                provider_name: row.try_get("translation_provider_name")?,
                source_lang: row.try_get("translation_source_lang")?,
                target_lang: row.try_get("translation_target_lang")?,
                error: row.try_get("translation_error")?,
                model: row.try_get("translation_model")?,
            })
        })
        .transpose()?;

    Ok(Message {
        id: row.try_get("id")?,
        server_id: row.try_get("server_id")?,
        conversation_id: row.try_get("conversation_id")?,
        sender: row.try_get("sender_nick")?,
        sender_user: row.try_get("sender_user")?,
        sender_host: row.try_get("sender_host")?,
        kind: message_kind_from_str(&kind),
        content: row.try_get("content")?,
        raw_line: row.try_get("raw_line")?,
        timestamp: row.try_get("received_at")?,
        server_msgid: row.try_get("server_msgid")?,
        is_own: row.try_get::<i64, _>("is_own")? != 0,
        is_history: false,
        translation,
    })
}

fn row_to_search_hit(row: &sqlx::sqlite::SqliteRow) -> AppResult<SearchHit> {
    Ok(SearchHit {
        message: row_to_message(row)?,
        conversation_name: row
            .try_get::<Option<String>, _>("conversation_name")?
            .unwrap_or_default(),
        server_name: row.try_get("server_name")?,
    })
}

fn auth_method_str(value: AuthMethod) -> &'static str {
    match value {
        AuthMethod::None => "none",
        AuthMethod::SaslPlain => "sasl_plain",
        AuthMethod::SaslExternal => "sasl_external",
        AuthMethod::NickServ => "nickserv",
        AuthMethod::ServerPass => "server_pass",
    }
}

fn auth_method_from_str(value: &str) -> AuthMethod {
    match value {
        "sasl_plain" => AuthMethod::SaslPlain,
        "sasl_external" => AuthMethod::SaslExternal,
        "nickserv" => AuthMethod::NickServ,
        "server_pass" => AuthMethod::ServerPass,
        _ => AuthMethod::None,
    }
}

fn conversation_kind_str(value: ConversationKind) -> &'static str {
    match value {
        ConversationKind::Channel => "channel",
        ConversationKind::Dm => "dm",
    }
}

fn conversation_kind_from_str(value: &str) -> ConversationKind {
    match value {
        "dm" => ConversationKind::Dm,
        _ => ConversationKind::Channel,
    }
}

fn display_mode_str(value: DisplayMode) -> &'static str {
    match value {
        DisplayMode::Original => "original",
        DisplayMode::Translated => "translated",
        DisplayMode::Bilingual => "bilingual",
        DisplayMode::Hover => "hover",
    }
}

fn display_mode_from_str(value: &str) -> DisplayMode {
    match value {
        "original" => DisplayMode::Original,
        "translated" => DisplayMode::Translated,
        "hover" => DisplayMode::Hover,
        _ => DisplayMode::Bilingual,
    }
}

fn message_kind_str(value: MessageKind) -> &'static str {
    match value {
        MessageKind::Privmsg => "privmsg",
        MessageKind::Notice => "notice",
        MessageKind::Action => "action",
        MessageKind::Join => "join",
        MessageKind::Part => "part",
        MessageKind::Quit => "quit",
        MessageKind::Nick => "nick",
        MessageKind::Mode => "mode",
        MessageKind::Topic => "topic",
        MessageKind::Kick => "kick",
        MessageKind::Server => "server",
        MessageKind::Error => "error",
        MessageKind::Ctcp => "ctcp",
    }
}

fn message_kind_from_str(value: &str) -> MessageKind {
    match value {
        "notice" => MessageKind::Notice,
        "action" => MessageKind::Action,
        "join" => MessageKind::Join,
        "part" => MessageKind::Part,
        "quit" => MessageKind::Quit,
        "nick" => MessageKind::Nick,
        "mode" => MessageKind::Mode,
        "topic" => MessageKind::Topic,
        "kick" => MessageKind::Kick,
        "server" => MessageKind::Server,
        "error" => MessageKind::Error,
        "ctcp" => MessageKind::Ctcp,
        _ => MessageKind::Privmsg,
    }
}

fn translation_status_str(value: TranslationStatus) -> &'static str {
    match value {
        TranslationStatus::Pending => "pending",
        TranslationStatus::Success => "success",
        TranslationStatus::Error => "error",
        TranslationStatus::Cancelled => "cancelled",
        TranslationStatus::Skipped => "skipped",
    }
}

fn translation_status_from_str(value: &str) -> TranslationStatus {
    match value {
        "success" => TranslationStatus::Success,
        "error" => TranslationStatus::Error,
        "cancelled" => TranslationStatus::Cancelled,
        "skipped" => TranslationStatus::Skipped,
        _ => TranslationStatus::Pending,
    }
}

fn provider_kind_str(value: ProviderKind) -> &'static str {
    match value {
        ProviderKind::DeepL => "deepl",
        ProviderKind::GoogleCloud => "google_cloud",
        ProviderKind::OpenAi => "openai",
        ProviderKind::OpenAiCompatible => "openai_compatible",
        ProviderKind::Ollama => "ollama",
        ProviderKind::LibreTranslate => "libretranslate",
    }
}

fn provider_kind_from_str(value: &str) -> ProviderKind {
    match value {
        "google_cloud" => ProviderKind::GoogleCloud,
        "openai" => ProviderKind::OpenAi,
        "openai_compatible" => ProviderKind::OpenAiCompatible,
        "ollama" => ProviderKind::Ollama,
        "libretranslate" => ProviderKind::LibreTranslate,
        _ => ProviderKind::DeepL,
    }
}

fn truncate(value: &str) -> String {
    value.chars().take(1_000).collect()
}

fn tags_json_from_raw_line(raw_line: &str) -> Option<String> {
    let tags = raw_line.trim_start().strip_prefix('@')?;
    let tags = tags.split_whitespace().next()?;
    if tags.is_empty() {
        return None;
    }
    let mut object = Map::new();
    for tag in tags.split(';') {
        if tag.is_empty() {
            continue;
        }
        let (key, value) = match tag.split_once('=') {
            Some((key, value)) => (key, unescape_tag_value(value)),
            None => (tag, String::new()),
        };
        if !key.is_empty() {
            object.insert(key.to_string(), Value::String(value));
        }
    }
    serde_json::to_string(&Value::Object(object)).ok()
}

fn unescape_tag_value(value: &str) -> String {
    let mut output = String::with_capacity(value.len());
    let mut chars = value.chars();
    while let Some(character) = chars.next() {
        if character != '\\' {
            output.push(character);
            continue;
        }
        match chars.next() {
            Some(':') => output.push(';'),
            Some('s') => output.push(' '),
            Some('\\') => output.push('\\'),
            Some('r') => output.push('\r'),
            Some('n') => output.push('\n'),
            Some(other) => {
                output.push('\\');
                output.push(other);
            }
            None => output.push('\\'),
        }
    }
    output
}

pub type SharedStorage = Arc<Storage>;

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    async fn test_storage() -> (TempDir, Storage) {
        let directory = tempfile::tempdir().expect("temp dir");
        let storage = Storage::connect(&directory.path().join("nexusirc.db"))
            .await
            .expect("storage");
        (directory, storage)
    }

    fn sample_server(id: &str) -> ServerConfig {
        ServerConfig {
            id: id.to_string(),
            name: "Test server".to_string(),
            host: "irc.example.test".to_string(),
            port: 6697,
            tls: true,
            tls_server_name: Some("irc.example.test".to_string()),
            nick: "tester".to_string(),
            alt_nicks: vec!["tester_".to_string(), "tester__".to_string()],
            auto_join_channels: Vec::new(),
            encoding: default_encoding(),
            username: "tester".to_string(),
            realname: "Nexus Tester".to_string(),
            auth_method: AuthMethod::SaslPlain,
            sasl_account: Some("tester".to_string()),
            sasl_mechanism: Some("PLAIN".to_string()),
            has_nick_password: false,
            has_server_password: false,
            auto_connect: true,
            client_cert_path: None,
            proxy_id: None,
            send_interval_ms: crate::models::DEFAULT_SEND_INTERVAL_MS,
        }
    }

    fn sample_provider(id: &str) -> ProviderConfig {
        ProviderConfig {
            id: id.to_string(),
            kind: ProviderKind::OpenAiCompatible,
            name: "Local model".to_string(),
            base_url: Some("http://127.0.0.1:11434/v1".to_string()),
            model: Some("test-model".to_string()),
            enabled: true,
            is_default: true,
            is_fallback: false,
            has_secret: false,
            config: serde_json::json!({"headers": {"X-Test": "yes"}}),
            capabilities: ProviderCapabilities::default(),
        }
    }

    fn sample_proxy(id: &str) -> ProxyConfig {
        ProxyConfig {
            id: id.to_string(),
            kind: ProxyKind::Socks5,
            host: "proxy.example.test".to_string(),
            port: 1080,
            username: Some("proxy-user".to_string()),
            has_password: true,
            enabled: true,
        }
    }

    fn sample_conversation(server_id: &str, provider_id: Option<&str>) -> Conversation {
        Conversation {
            id: "conversation-1".to_string(),
            server_id: server_id.to_string(),
            kind: ConversationKind::Channel,
            name: "#rust".to_string(),
            name_key: "#rust".to_string(),
            topic: Some("Rust".to_string()),
            is_joined: true,
            is_favorite: false,
            sort_order: 0,
            unread_count: 0,
            mention_count: 0,
            translation_enabled: true,
            target_lang: Some("en".to_string()),
            display_mode: DisplayMode::Bilingual,
            provider_id: provider_id.map(str::to_string),
            context_enabled: false,
        }
    }

    fn sample_message(id: &str, timestamp: i64, content: &str) -> Message {
        Message {
            id: id.to_string(),
            server_id: "server-1".to_string(),
            conversation_id: Some("conversation-1".to_string()),
            sender: Some("alice".to_string()),
            sender_user: Some("alice".to_string()),
            sender_host: Some("example.test".to_string()),
            kind: MessageKind::Privmsg,
            content: content.to_string(),
            raw_line: Some(format!(
                "@msgid=abc;+draft/reply=parent :alice!alice@example.test PRIVMSG #rust :{content}"
            )),
            timestamp,
            server_msgid: Some(format!("msgid-{id}")),
            is_own: false,
            is_history: false,
            translation: None,
        }
    }

    #[tokio::test]
    async fn migrations_create_schema_and_preferences_defaults() {
        let (_directory, storage) = test_storage().await;
        let tables: Vec<String> =
            sqlx::query_scalar("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
                .fetch_all(storage.pool())
                .await
                .expect("tables");
        for expected in [
            "proxy_configs",
            "translation_providers",
            "servers",
            "conversations",
            "conversation_members",
            "messages",
            "translations",
            "translation_cache",
            "preferences",
            "notification_rules",
            "provider_usage",
            "messages_fts",
        ] {
            assert!(tables.iter().any(|table| table == expected), "{expected}");
        }

        let preferences = storage.get_preferences().await.expect("preferences");
        assert_eq!(preferences.ui_language, "zh-CN");
        assert!(preferences.send_on_enter);
    }

    #[tokio::test]
    async fn server_and_provider_secret_roundtrip() {
        let (_directory, storage) = test_storage().await;
        let mut server = sample_server("server-1");
        server.has_server_password = true;
        server.has_nick_password = true;
        let saved = storage.save_server(&server).await.expect("save server");
        assert!(saved.has_server_password);
        assert!(saved.has_nick_password);
        assert_eq!(saved.alt_nicks, vec!["tester_", "tester__"]);

        let refs = storage
            .server_secret_refs("server-1")
            .await
            .expect("secret refs");
        assert_eq!(
            refs.server_password.as_deref(),
            Some("server/server-1/server_password")
        );
        assert_eq!(
            refs.nick_password.as_deref(),
            Some("server/server-1/nick_password")
        );

        let mut updated = saved.clone();
        updated.name = "Renamed".to_string();
        updated.has_server_password = false;
        updated.has_nick_password = false;
        let updated = storage.save_server(&updated).await.expect("update server");
        assert!(updated.has_server_password);
        assert!(updated.has_nick_password);
        assert_eq!(updated.name, "Renamed");

        storage
            .set_server_secret_ref("server-1", "sasl_password", Some("keyring://sasl"))
            .await
            .expect("set sasl ref");
        let refs = storage
            .server_secret_refs("server-1")
            .await
            .expect("secret refs");
        assert_eq!(refs.sasl_password.as_deref(), Some("keyring://sasl"));

        storage
            .set_server_secret_ref("server-1", "server_password", None)
            .await
            .expect("clear server password");
        let loaded = storage
            .get_server("server-1")
            .await
            .expect("get server")
            .expect("server");
        assert!(!loaded.has_server_password);

        let mut provider = sample_provider("provider-1");
        provider.has_secret = true;
        let saved = storage
            .save_provider(&provider)
            .await
            .expect("save provider");
        assert!(saved.has_secret);
        assert_eq!(
            storage
                .provider_secret_ref("provider-1")
                .await
                .expect("provider ref")
                .as_deref(),
            Some("provider/provider-1/api_key")
        );
        assert_eq!(saved.capabilities.max_chars_per_request, Some(32_000));
        assert!(saved.capabilities.context);

        let mut updated = saved.clone();
        updated.has_secret = false;
        updated.name = "Updated provider".to_string();
        let updated = storage
            .save_provider(&updated)
            .await
            .expect("update provider");
        assert!(updated.has_secret);
        storage
            .set_provider_secret_ref("provider-1", None)
            .await
            .expect("clear provider secret");
        let loaded = storage
            .get_provider("provider-1")
            .await
            .expect("get provider")
            .expect("provider");
        assert!(!loaded.has_secret);
        assert_eq!(loaded.name, "Updated provider");
    }

    #[tokio::test]
    async fn server_identity_fields_roundtrip() {
        let (_directory, storage) = test_storage().await;
        let mut server = sample_server("server-identity");
        server.auto_join_channels = vec![
            "#rust".to_string(),
            "#中文".to_string(),
            "#general".to_string(),
        ];
        server.encoding = "GBK".to_string();

        storage.save_server(&server).await.expect("save server");

        let loaded = storage
            .get_server("server-identity")
            .await
            .expect("get server")
            .expect("server");
        assert_eq!(loaded.auto_join_channels, server.auto_join_channels);
        assert_eq!(loaded.encoding, "GBK");

        let listed = storage.list_servers().await.expect("list servers");
        let listed = listed
            .into_iter()
            .find(|candidate| candidate.id == "server-identity")
            .expect("listed server");
        assert_eq!(listed.auto_join_channels, server.auto_join_channels);
        assert_eq!(listed.encoding, "GBK");

        let mut updated = loaded;
        updated.auto_join_channels = vec!["#updated".to_string()];
        updated.encoding = "windows-1252".to_string();
        let updated = storage.save_server(&updated).await.expect("update server");
        assert_eq!(updated.auto_join_channels, vec!["#updated"]);
        assert_eq!(updated.encoding, "windows-1252");

        let mut empty_encoding = sample_server("server-empty-encoding");
        empty_encoding.encoding = "   ".to_string();
        let saved = storage
            .save_server(&empty_encoding)
            .await
            .expect("save empty encoding");
        assert_eq!(saved.encoding, "utf-8");
    }

    #[tokio::test]
    async fn proxies_crud_secret_refs_and_server_detach_on_delete() {
        let (_directory, storage) = test_storage().await;
        let saved = storage
            .save_proxy(&sample_proxy("proxy-1"))
            .await
            .expect("save proxy");
        assert!(saved.has_password);
        assert_eq!(saved.username.as_deref(), Some("proxy-user"));

        let record = storage
            .get_proxy_record("proxy-1")
            .await
            .expect("get proxy record")
            .expect("proxy record");
        let expected_secret_ref = ["proxy", "proxy-1", "password"].join("/");
        assert_eq!(
            record.password_secret_ref.as_deref(),
            Some(expected_secret_ref.as_str())
        );
        assert_eq!(storage.list_proxies().await.expect("list proxies").len(), 1);

        let mut updated = saved.clone();
        updated.host = "proxy2.example.test".to_string();
        updated.port = 1081;
        updated.has_password = false;
        let updated = storage.save_proxy(&updated).await.expect("update proxy");
        assert!(
            updated.has_password,
            "existing secret ref must be preserved"
        );
        assert_eq!(updated.host, "proxy2.example.test");

        let mut server = sample_server("server-1");
        server.proxy_id = Some("proxy-1".to_string());
        storage.save_server(&server).await.expect("save server");
        assert_eq!(
            storage
                .get_server("server-1")
                .await
                .expect("get server")
                .expect("server")
                .proxy_id
                .as_deref(),
            Some("proxy-1")
        );

        storage
            .set_proxy_secret_ref("proxy-1", None)
            .await
            .expect("clear proxy secret");
        assert!(
            !storage
                .get_proxy("proxy-1")
                .await
                .expect("get proxy")
                .expect("proxy")
                .has_password
        );
        assert!(
            storage
                .set_proxy_secret_ref("missing-proxy", Some("proxy/missing/password"))
                .await
                .is_err()
        );

        storage.delete_proxy("proxy-1").await.expect("delete proxy");
        assert!(
            storage
                .get_proxy("proxy-1")
                .await
                .expect("get deleted proxy")
                .is_none()
        );
        assert!(
            storage
                .get_server("server-1")
                .await
                .expect("get server")
                .expect("server")
                .proxy_id
                .is_none()
        );
    }

    #[tokio::test]
    async fn messages_paginate_search_and_keep_translation_separate() {
        let (_directory, storage) = test_storage().await;
        storage
            .save_server(&sample_server("server-1"))
            .await
            .expect("server");
        storage
            .save_conversation(&sample_conversation("server-1", None))
            .await
            .expect("conversation");

        storage
            .insert_message(&sample_message("message-1", 100, "hello world"))
            .await
            .expect("message 1");
        storage
            .insert_message(&sample_message("message-2", 200, "你好，世界"))
            .await
            .expect("message 2");
        storage
            .insert_message(&sample_message("message-3", 300, "another hello"))
            .await
            .expect("message 3");

        let page = storage
            .list_messages("conversation-1", 2, None)
            .await
            .expect("page");
        assert_eq!(page.messages.len(), 2);
        assert!(page.has_more);
        assert_eq!(page.messages[0].id, "message-3");
        assert_eq!(page.messages[1].id, "message-2");
        assert!(
            page.messages[0]
                .raw_line
                .as_deref()
                .unwrap()
                .contains("@msgid=abc")
        );

        let tags_json: String =
            sqlx::query_scalar("SELECT tags_json FROM messages WHERE id = 'message-1'")
                .fetch_one(storage.pool())
                .await
                .expect("tags");
        assert!(tags_json.contains("draft/reply"));

        let next = storage
            .list_messages("conversation-1", 2, Some(200))
            .await
            .expect("next page");
        assert_eq!(next.messages.len(), 1);
        assert_eq!(next.messages[0].id, "message-1");

        let cursor = MessageCursor {
            received_at: 200,
            id: "message-2".to_string(),
        };
        let cursor_page = storage
            .list_messages_with_cursor("conversation-1", 2, Some(&cursor))
            .await
            .expect("cursor page");
        assert_eq!(cursor_page.messages.len(), 1);
        assert_eq!(cursor_page.messages[0].id, "message-1");

        let english = storage
            .search_messages_in("hello", None, 10)
            .await
            .expect("search");
        assert_eq!(english.len(), 2);
        let chinese = storage
            .search_messages_in("世界", None, 10)
            .await
            .expect("search zh");
        assert_eq!(chinese.len(), 1);
        assert_eq!(chinese[0].message.id, "message-2");
        assert_eq!(chinese[0].conversation_name, "#rust");

        // Conversation-scoped search filters in SQL (FTS and LIKE paths).
        let scoped = storage
            .search_messages_in("hello", Some("conversation-1"), 1)
            .await
            .expect("scoped search");
        assert_eq!(scoped.len(), 1);
        let elsewhere = storage
            .search_messages_in("hello", Some("other-conversation"), 10)
            .await
            .expect("scoped search elsewhere");
        assert!(elsewhere.is_empty());
        let scoped_like = storage
            .search_messages_in("世界", Some("conversation-1"), 10)
            .await
            .expect("scoped like search");
        assert_eq!(scoped_like.len(), 1);
        assert!(
            storage
                .search_messages_in("世界", Some("other-conversation"), 10)
                .await
                .expect("scoped like elsewhere")
                .is_empty()
        );

        let translation = TranslationView {
            status: TranslationStatus::Success,
            content: Some("Hello, world".to_string()),
            provider_id: None,
            provider_name: Some("Manual".to_string()),
            source_lang: Some("zh".to_string()),
            target_lang: Some("en".to_string()),
            error: None,
            model: Some("test-model".to_string()),
        };
        storage
            .update_message_translation("message-2", &translation)
            .await
            .expect("translation");
        let message = storage
            .get_message("message-2")
            .await
            .expect("get message")
            .expect("message");
        assert_eq!(message.content, "你好，世界");
        assert_eq!(
            message.translation.expect("translation").content.as_deref(),
            Some("Hello, world")
        );
    }

    #[tokio::test]
    async fn translation_cache_expiry_and_usage_upsert() {
        let (_directory, storage) = test_storage().await;
        storage
            .save_provider(&sample_provider("provider-1"))
            .await
            .expect("provider");
        storage
            .cache_translation(
                "cache-key",
                "hello",
                Some("en"),
                "zh-CN",
                "provider-1",
                Some("model"),
                "你好",
            )
            .await
            .expect("cache");
        assert_eq!(
            storage
                .get_cached_translation("cache-key")
                .await
                .expect("cache get")
                .as_deref(),
            Some("你好")
        );

        sqlx::query("UPDATE translation_cache SET expires_at = 1 WHERE cache_key = 'cache-key'")
            .execute(storage.pool())
            .await
            .expect("expire");
        assert!(
            storage
                .get_cached_translation("cache-key")
                .await
                .expect("cache get")
                .is_none()
        );

        storage
            .record_provider_usage("provider-1", 10, 1, 0)
            .await
            .expect("usage");
        storage
            .record_provider_usage("provider-1", 5, 1, 1)
            .await
            .expect("usage");
        let (characters, requests, errors): (i64, i64, i64) = sqlx::query_as(
            "SELECT characters, requests, errors FROM provider_usage WHERE provider_id = ?",
        )
        .bind("provider-1")
        .fetch_one(storage.pool())
        .await
        .expect("usage row");
        assert_eq!((characters, requests, errors), (15, 2, 1));
    }

    #[tokio::test]
    async fn server_buffer_lists_only_conversationless_messages_of_that_server() {
        let (_directory, storage) = test_storage().await;
        storage
            .save_server(&sample_server("server-a"))
            .await
            .expect("server a");
        storage
            .save_server(&sample_server("server-b"))
            .await
            .expect("server b");
        storage
            .save_conversation(&sample_conversation("server-a", None))
            .await
            .expect("conversation");
        let mut in_channel = sample_message("in-channel", 100, "channel text");
        in_channel.server_id = "server-a".to_string();
        in_channel.conversation_id = Some("conversation-1".to_string());
        storage
            .insert_message(&in_channel)
            .await
            .expect("channel msg");
        for (id, server, timestamp) in [
            ("motd-1", "server-a", 110),
            ("motd-2", "server-a", 120),
            ("other", "server-b", 130),
        ] {
            let mut message = sample_message(id, timestamp, id);
            message.server_id = server.to_string();
            message.conversation_id = None;
            message.kind = MessageKind::Server;
            storage.insert_message(&message).await.expect("server msg");
        }

        let page = storage
            .list_server_messages("server-a", 10, None)
            .await
            .expect("server buffer");
        let ids = page
            .messages
            .iter()
            .map(|message| message.id.as_str())
            .collect::<Vec<_>>();
        assert_eq!(ids, vec!["motd-2", "motd-1"]);
        assert!(!page.has_more);

        let older = storage
            .list_server_messages("server-a", 1, Some(120))
            .await
            .expect("older page");
        assert_eq!(older.messages.len(), 1);
        assert_eq!(older.messages[0].id, "motd-1");
    }

    #[tokio::test]
    async fn unread_and_mention_counts_follow_the_persisted_read_marker() {
        let (_directory, storage) = test_storage().await;
        storage
            .save_server(&sample_server("server-1"))
            .await
            .expect("server");
        storage
            .save_conversation(&sample_conversation("server-1", None))
            .await
            .expect("conversation");
        for (id, timestamp, content, own) in [
            ("m1", 100, "hello", false),
            ("m2", 200, "tester: ping", false),
            ("m3", 300, "kebabtester is not a mention", false),
            ("m4", 400, "my own line", true),
        ] {
            let mut message = sample_message(id, timestamp, content);
            message.is_own = own;
            message.server_msgid = None;
            storage.insert_message(&message).await.expect("message");
        }

        let conversation = storage
            .get_conversation("conversation-1")
            .await
            .expect("get")
            .expect("exists");
        assert_eq!(conversation.unread_count, 3, "own lines never count");
        assert_eq!(conversation.mention_count, 1);

        storage
            .mark_conversation_read("conversation-1", Some(200))
            .await
            .expect("mark read");
        let listed = storage.list_conversations().await.expect("list");
        assert_eq!(listed[0].unread_count, 1);
        assert_eq!(listed[0].mention_count, 0);

        // The marker never moves backwards.
        storage
            .mark_conversation_read("conversation-1", Some(50))
            .await
            .expect("stale mark");
        let listed = storage.list_conversations().await.expect("list");
        assert_eq!(listed[0].unread_count, 1);

        storage
            .mark_conversation_read("conversation-1", None)
            .await
            .expect("mark all read");
        let listed = storage.list_conversations().await.expect("list");
        assert_eq!(listed[0].unread_count, 0);

        let missing = storage.mark_conversation_read("nope", None).await;
        assert!(missing.is_err());
    }

    #[tokio::test]
    async fn favorite_is_persisted_and_survives_protocol_upserts() {
        let (_directory, storage) = test_storage().await;
        storage
            .save_server(&sample_server("server-1"))
            .await
            .expect("server");
        let conversation = sample_conversation("server-1", None);
        storage
            .save_conversation(&conversation)
            .await
            .expect("conversation");

        let updated = storage
            .set_conversation_favorite("conversation-1", true)
            .await
            .expect("favorite");
        assert!(updated.is_favorite);
        assert!(
            storage
                .set_conversation_favorite("missing", true)
                .await
                .is_err()
        );

        // A session save of its stale in-memory copy keeps the favorite.
        storage
            .save_conversation_protocol_fields(&conversation)
            .await
            .expect("protocol save");
        let listed = storage.list_conversations().await.expect("list");
        assert!(listed[0].is_favorite);
    }

    #[test]
    fn mention_matching_uses_whole_nick_words_and_irc_case_folding() {
        assert!(is_mentioned("thanks bob.", "bob"));
        assert!(is_mentioned("BOB: hi", "bob"));
        assert!(is_mentioned("bob's turn", "bob"));
        assert!(!is_mentioned("kebob", "bob"));
        assert!(!is_mentioned("bobby", "bob"));
        assert!(is_mentioned("hi {away}", "[Away]"));
        assert!(!is_mentioned("", "bob"));
        assert!(!is_mentioned("bob", ""));
    }

    #[tokio::test]
    async fn workspace_import_is_all_or_nothing() {
        let (_directory, storage) = test_storage().await;
        let first = sample_conversation("server-a", None);
        let mut clash = sample_conversation("server-a", None);
        clash.id = "conversation-2".to_string();
        // Same (server, kind, name_key) as `first`: violates UNIQUE.
        let error = storage
            .import_workspace(&[sample_server("server-a")], &[first.clone(), clash])
            .await
            .expect_err("conflicting conversations must fail");
        assert!(!error.message.is_empty());
        assert!(storage.list_servers().await.expect("servers").is_empty());
        assert!(
            storage
                .list_conversations()
                .await
                .expect("conversations")
                .is_empty()
        );

        storage
            .import_workspace(&[sample_server("server-a")], &[first])
            .await
            .expect("clean import");
        assert_eq!(storage.list_servers().await.expect("servers").len(), 1);
        assert_eq!(
            storage
                .list_conversations()
                .await
                .expect("conversations")
                .len(),
            1
        );
    }

    #[tokio::test]
    async fn session_protocol_save_keeps_user_settings() {
        let (_directory, storage) = test_storage().await;
        storage
            .save_server(&sample_server("server-1"))
            .await
            .expect("server");
        // Session creates the row (inserts every column).
        let stale = sample_conversation("server-1", None);
        storage
            .save_conversation_protocol_fields(&stale)
            .await
            .expect("insert");

        // The user changes settings via commands.
        storage
            .update_conversation_translation(
                "conversation-1",
                false,
                Some("ja"),
                "translated",
                None,
                true,
            )
            .await
            .expect("update translation");
        storage
            .reorder_conversations("server-1", &["conversation-1".to_string()])
            .await
            .expect("reorder");

        // The session later saves its stale copy with a new topic / joined flag.
        let mut update = stale.clone();
        update.topic = Some("New topic".to_string());
        update.is_joined = false;
        update.sort_order = 42;
        let stored = storage
            .save_conversation_protocol_fields(&update)
            .await
            .expect("protocol save");

        assert_eq!(stored.topic.as_deref(), Some("New topic"));
        assert!(!stored.is_joined);
        assert!(!stored.translation_enabled);
        assert_eq!(stored.target_lang.as_deref(), Some("ja"));
        assert_eq!(stored.display_mode, DisplayMode::Translated);
        assert!(stored.context_enabled);
        assert_eq!(stored.sort_order, 0);
    }

    #[tokio::test]
    async fn members_replace_and_preferences_roundtrip() {
        let (_directory, storage) = test_storage().await;
        storage
            .save_server(&sample_server("server-1"))
            .await
            .expect("server");
        storage
            .save_conversation(&sample_conversation("server-1", None))
            .await
            .expect("conversation");
        storage
            .replace_members(
                "conversation-1",
                &[
                    Member {
                        nick: "alice".to_string(),
                        nick_key: "alice".to_string(),
                        prefix: "@".to_string(),
                        account: Some("alice".to_string()),
                        away: Some(false),
                    },
                    Member {
                        nick: "bob".to_string(),
                        nick_key: "bob".to_string(),
                        prefix: String::new(),
                        account: None,
                        away: None,
                    },
                ],
            )
            .await
            .expect("members");
        let members = storage
            .list_members("conversation-1")
            .await
            .expect("list members");
        assert_eq!(members.len(), 2);
        assert_eq!(members[0].nick, "alice");
        assert_eq!(members[0].away, Some(false));

        let mut preferences = storage.get_preferences().await.expect("preferences");
        preferences.theme = crate::models::Theme::Dark;
        preferences.channel_width = 333;
        storage
            .save_preferences(&preferences)
            .await
            .expect("save preferences");
        let loaded = storage.get_preferences().await.expect("load preferences");
        assert_eq!(loaded.theme, crate::models::Theme::Dark);
        assert_eq!(loaded.channel_width, 333);
    }

    #[tokio::test]
    async fn fts_rowid_triggers_handle_updates_deletes_and_cache_pruning() {
        let (_directory, storage) = test_storage().await;
        storage
            .save_server(&sample_server("server-1"))
            .await
            .expect("server");
        storage
            .save_conversation(&sample_conversation("server-1", None))
            .await
            .expect("conversation");

        let delete_sql: String = sqlx::query_scalar(
            "SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = 'messages_fts_delete'",
        )
        .fetch_one(storage.pool())
        .await
        .expect("delete trigger");
        assert!(
            delete_sql
                .to_ascii_lowercase()
                .contains("rowid = old.rowid")
        );

        let mut msg = sample_message("m-fts", 100, "alpha phrase");
        storage.insert_message(&msg).await.expect("insert");
        assert_eq!(
            storage
                .search_messages_in("alpha", None, 10)
                .await
                .expect("search alpha")
                .len(),
            1
        );

        msg.content = "beta phrase".to_string();
        storage.insert_message(&msg).await.expect("upsert");
        assert!(
            storage
                .search_messages_in("alpha", None, 10)
                .await
                .expect("search old")
                .is_empty()
        );
        assert_eq!(
            storage
                .search_messages_in("beta", None, 10)
                .await
                .expect("search beta")
                .len(),
            1
        );

        sqlx::query("DELETE FROM messages WHERE id = ?")
            .bind("m-fts")
            .execute(storage.pool())
            .await
            .expect("delete message");
        assert!(
            storage
                .search_messages_in("beta", None, 10)
                .await
                .expect("search after delete")
                .is_empty()
        );

        let light = storage
            .get_conversation_light("conversation-1")
            .await
            .expect("light")
            .expect("exists");
        assert_eq!(light.unread_count, 0);

        sqlx::query(
            "INSERT INTO translation_cache (cache_key, source_text, target_lang, provider_id, translated_text, created_at, expires_at)
             VALUES ('expired', 'hi', 'zh-CN', 'p1', '嗨', 1, 2),
                    ('fresh', 'bye', 'zh-CN', 'p1', '再见', 1, ?)",
        )
        .bind(now_ms() + 60_000)
        .execute(storage.pool())
        .await
        .expect("seed cache");
        let pruned = storage
            .prune_expired_translation_cache()
            .await
            .expect("prune");
        assert_eq!(pruned, 1);
        assert!(
            storage
                .get_cached_translation("expired")
                .await
                .expect("get expired")
                .is_none()
        );
        assert_eq!(
            storage
                .get_cached_translation("fresh")
                .await
                .expect("get fresh")
                .as_deref(),
            Some("再见")
        );
    }

    #[tokio::test]
    async fn insert_message_ignores_duplicate_server_msgid_across_sessions() {
        let (_directory, storage) = test_storage().await;
        storage
            .save_server(&sample_server("server-1"))
            .await
            .expect("server");
        storage
            .save_conversation(&sample_conversation("server-1", None))
            .await
            .expect("conversation");

        let mut first = sample_message("m-first", 1_000, "hello world");
        first.server_msgid = Some("shared-msgid-1".to_string());
        storage.insert_message(&first).await.expect("first insert");

        let mut replay = sample_message("m-replay", 1_000, "hello world");
        replay.server_msgid = Some("shared-msgid-1".to_string());
        storage
            .insert_message(&replay)
            .await
            .expect("duplicate server_msgid replay should succeed cleanly");

        let page = storage
            .list_messages("conversation-1", 20, None)
            .await
            .expect("list messages");
        assert_eq!(page.messages.len(), 1);
        assert_eq!(page.messages[0].id, "m-first");
    }
}
