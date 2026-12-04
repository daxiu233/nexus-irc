use crate::error::{AppError, AppResult};
use crate::events::EventBus;
use crate::irc::codec::encoding_for_label;
use crate::irc::connection::{Connector, DirectConnector, ProxyConnector};
use crate::irc::session::SessionHandle;
use crate::irc::status::StatusSink;
use crate::models::{
    ConnectionState, ConnectionStatus, ConnectionTestResult, ServerConfig, default_encoding,
};
use crate::security::SecretStore;
use crate::storage::SharedStorage;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};

#[allow(dead_code)]
pub type SharedIrc = Arc<IrcManager>;

pub struct IrcManager {
    storage: SharedStorage,
    credentials: Arc<dyn SecretStore>,
    events: EventBus,
    sessions: Mutex<HashMap<String, Arc<SessionHandle>>>,
}

impl IrcManager {
    pub fn new(
        storage: SharedStorage,
        credentials: Arc<dyn SecretStore>,
        events: EventBus,
    ) -> Self {
        Self {
            storage,
            credentials,
            events,
            sessions: Mutex::new(HashMap::new()),
        }
    }

    pub async fn connect(&self, mut config: ServerConfig) -> AppResult<()> {
        normalize_config(&mut config)?;

        if self.storage.get_server(&config.id).await?.is_none() {
            self.storage.save_server(&config).await?;
        }

        let existing = self
            .sessions
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .get(&config.id)
            .cloned();
        if let Some(existing) = existing {
            if matches!(
                existing.snapshot().state,
                ConnectionState::Connecting
                    | ConnectionState::Authenticating
                    | ConnectionState::Connected
                    | ConnectionState::Reconnecting
            ) {
                return Ok(());
            }
            existing.stop().await;
            self.sessions
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .remove(&config.id);
        }

        let connector = self.connector_for(&config).await?;
        let status = StatusSink::new(config.id.clone(), self.events.clone());
        // Set before spawning: the session task owns the status from here on,
        // and setting it afterwards could overwrite an early Error/Disconnected.
        status.set(ConnectionState::Connecting, None);
        let handle = SessionHandle::spawn(
            config.clone(),
            Arc::clone(&self.storage),
            Arc::clone(&self.credentials),
            self.events.clone(),
            Arc::clone(&status),
            connector,
        );

        let duplicate = {
            let mut sessions = self
                .sessions
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            match sessions.entry(config.id) {
                std::collections::hash_map::Entry::Occupied(_) => Some(handle),
                std::collections::hash_map::Entry::Vacant(entry) => {
                    entry.insert(handle);
                    None
                }
            }
        };
        if let Some(handle) = duplicate {
            handle.stop().await;
            return Ok(());
        }
        Ok(())
    }

    async fn connector_for(&self, config: &ServerConfig) -> AppResult<Arc<dyn Connector>> {
        let Some(proxy_id) = config
            .proxy_id
            .as_deref()
            .map(str::trim)
            .filter(|proxy_id| !proxy_id.is_empty())
        else {
            return Ok(Arc::new(DirectConnector));
        };

        let record = self
            .storage
            .get_proxy_record(proxy_id)
            .await?
            .ok_or_else(|| AppError::not_found(format!("proxy {proxy_id} was not found")))?;
        if !record.config.enabled {
            return Err(AppError::new(
                "proxy_unavailable",
                format!("proxy {proxy_id} is disabled"),
            ));
        }

        let password = match record.secret_ref() {
            Some(secret_ref) => Some(self.credentials.get(secret_ref).await?.ok_or_else(|| {
                AppError::new(
                    "proxy_credentials_error",
                    format!("proxy {proxy_id} password is not available in the Keychain"),
                )
            })?),
            None => None,
        };

        Ok(Arc::new(ProxyConnector::new(record.config, password)))
    }

    /// Applies an edited server config to a running session: when anything the
    /// connection depends on changed, the session is restarted with the new
    /// config (`connect` alone returns early while already connected).
    /// Returns whether a reconnect happened.
    pub async fn apply_updated_config(
        &self,
        previous: &ServerConfig,
        updated: ServerConfig,
    ) -> AppResult<bool> {
        if !requires_reconnect(previous, &updated) {
            return Ok(false);
        }
        let running = self
            .sessions
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .get(&updated.id)
            .is_some_and(|session| {
                matches!(
                    session.snapshot().state,
                    ConnectionState::Connecting
                        | ConnectionState::Authenticating
                        | ConnectionState::Connected
                        | ConnectionState::Reconnecting
                )
            });
        if !running {
            return Ok(false);
        }
        self.disconnect(&updated.id).await?;
        self.connect(updated).await?;
        Ok(true)
    }

    pub async fn test_connection(&self, config: ServerConfig) -> AppResult<ConnectionTestResult> {
        let mut config = config;
        normalize_connection_config(&mut config)?;
        let connector = self.connector_for(&config).await?;
        let proxy = config
            .proxy_id
            .as_deref()
            .is_some_and(|proxy_id| !proxy_id.trim().is_empty());

        let started = std::time::Instant::now();
        let stream = crate::irc::connection::establish_stream(&config, connector.as_ref()).await?;
        drop(stream);

        Ok(ConnectionTestResult {
            latency_ms: u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX),
            tls: config.tls,
            proxy,
        })
    }

    pub async fn disconnect(&self, server_id: &str) -> AppResult<()> {
        let handle = self
            .sessions
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .remove(server_id);
        if let Some(handle) = handle {
            handle.stop().await;
        }
        Ok(())
    }

    pub async fn send_message(&self, server_id: &str, target: &str, text: &str) -> AppResult<()> {
        if target.trim().is_empty() {
            return Err(AppError::invalid("message target is required"));
        }
        if text.is_empty() {
            return Err(AppError::invalid("message text is required"));
        }
        self.handle(server_id)?.send_message(target, text).await
    }

    pub async fn send_raw(&self, server_id: &str, line: &str) -> AppResult<()> {
        if line.trim().is_empty() {
            return Err(AppError::invalid("raw IRC line is required"));
        }
        self.handle(server_id)?.send_raw(line).await
    }

    pub async fn join(&self, server_id: &str, channel: &str) -> AppResult<()> {
        if channel.trim().is_empty() {
            return Err(AppError::invalid("channel is required"));
        }
        self.handle(server_id)?.join(channel).await
    }

    pub async fn part(&self, server_id: &str, channel: &str) -> AppResult<()> {
        if channel.trim().is_empty() {
            return Err(AppError::invalid("channel is required"));
        }
        self.handle(server_id)?.part(channel).await
    }

    pub fn statuses(&self) -> Vec<ConnectionStatus> {
        let mut statuses = self
            .sessions
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .values()
            .map(|session| session.snapshot())
            .collect::<Vec<_>>();
        statuses.sort_by(|left, right| left.server_id.cmp(&right.server_id));
        statuses
    }

    fn handle(&self, server_id: &str) -> AppResult<Arc<SessionHandle>> {
        self.sessions
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .get(server_id)
            .cloned()
            .ok_or_else(|| AppError::not_found(format!("IRC server {server_id} is not connected")))
    }
}

/// Whether a config edit affects the live connection. The display name and
/// the auto-connect flag do not; every other field (address, TLS, identity,
/// auth, proxy, flood control, and any field added later) does.
fn requires_reconnect(previous: &ServerConfig, updated: &ServerConfig) -> bool {
    let comparable = |config: &ServerConfig| {
        let mut config = config.clone();
        config.name = String::new();
        config.auto_connect = false;
        serde_json::to_value(config).ok()
    };
    comparable(previous) != comparable(updated)
}

fn normalize_config(config: &mut ServerConfig) -> AppResult<()> {
    if config.id.trim().is_empty() {
        return Err(AppError::invalid("server id is required"));
    }
    normalize_connection_config(config)?;

    if config.nick.trim().is_empty() {
        return Err(AppError::invalid("nickname is required"));
    }

    validate_token("nickname", &config.nick)?;
    for alt_nick in &config.alt_nicks {
        if !alt_nick.trim().is_empty() {
            validate_token("alternate nickname", alt_nick)?;
        }
    }

    if config.username.trim().is_empty() {
        config.username = config.nick.clone();
    }
    validate_token("username", &config.username)?;
    if config.realname.trim().is_empty() {
        config.realname = config.nick.clone();
    }
    if config.realname.contains(['\r', '\n', '\0']) {
        return Err(AppError::invalid("real name contains an invalid character"));
    }
    config.send_interval_ms = crate::models::clamp_send_interval_ms(config.send_interval_ms);

    Ok(())
}

fn normalize_connection_config(config: &mut ServerConfig) -> AppResult<()> {
    if config.host.trim().is_empty() {
        return Err(AppError::invalid("server host is required"));
    }
    if config
        .host
        .chars()
        .any(|character| character.is_whitespace() || matches!(character, '\r' | '\n' | '\0'))
    {
        return Err(AppError::invalid(
            "server host contains an invalid character",
        ));
    }
    if config.port == 0 {
        return Err(AppError::invalid("server port must be greater than zero"));
    }

    let encoding = config.encoding.trim();
    config.encoding = if encoding.is_empty() {
        default_encoding()
    } else {
        encoding.to_string()
    };
    encoding_for_label(&config.encoding).map_err(|error| AppError::invalid(error.to_string()))?;
    validate_auto_join_channels(&config.auto_join_channels)?;

    Ok(())
}

fn validate_auto_join_channels(channels: &[String]) -> AppResult<()> {
    for channel in channels {
        if channel.trim().is_empty() {
            continue;
        }
        if channel
            .chars()
            .any(|character| character.is_whitespace() || character.is_control())
        {
            return Err(AppError::invalid(
                "auto-join channels cannot contain whitespace or control characters",
            ));
        }
    }
    Ok(())
}

fn validate_token(label: &str, value: &str) -> AppResult<()> {
    if value
        .chars()
        .any(|character| character.is_whitespace() || matches!(character, '\r' | '\n' | '\0'))
    {
        return Err(AppError::invalid(format!(
            "{label} contains whitespace or a control character"
        )));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::events::AppEvent;
    use crate::models::{
        AuthMethod, ConnectionState, Message as ChatMessage, MessageKind, ProxyConfig, ProxyKind,
        ServerConfig,
    };
    use crate::security::MemorySecretStore;
    use crate::storage::Storage;
    use base64::Engine as _;
    use base64::engine::general_purpose::STANDARD as BASE64_STANDARD;
    use std::time::Duration;
    use tokio::io::{
        AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader, BufWriter, copy_bidirectional,
    };
    use tokio::net::{TcpListener, TcpStream};
    use tokio::sync::{broadcast, mpsc};
    use tokio::time::timeout;

    fn test_config(port: u16) -> ServerConfig {
        ServerConfig {
            id: "test-server".to_string(),
            name: "Mock IRC".to_string(),
            host: "127.0.0.1".to_string(),
            port,
            tls: false,
            tls_server_name: None,
            nick: "tester".to_string(),
            alt_nicks: vec!["tester_".to_string(), "tester__".to_string()],
            auto_join_channels: Vec::new(),
            encoding: "utf-8".to_string(),
            username: "tester".to_string(),
            realname: "Nexus Tester".to_string(),
            auth_method: AuthMethod::None,
            sasl_account: None,
            sasl_mechanism: None,
            has_nick_password: false,
            has_server_password: false,
            auto_connect: true,
            client_cert_path: None,
            proxy_id: None,
            send_interval_ms: crate::models::DEFAULT_SEND_INTERVAL_MS,
        }
    }

    #[test]
    fn connection_test_normalization_does_not_require_identity_fields() {
        let mut config = test_config(6697);
        config.id.clear();
        config.nick.clear();
        config.username.clear();
        config.realname.clear();

        normalize_connection_config(&mut config).expect("connection test config");
    }

    #[test]
    fn normalize_config_defaults_and_validates_encoding() {
        let mut config = test_config(6697);
        config.encoding = " GBK ".to_string();
        normalize_config(&mut config).expect("supported encoding");
        assert_eq!(config.encoding, "GBK");

        config.encoding = "   ".to_string();
        normalize_config(&mut config).expect("empty encoding defaults");
        assert_eq!(config.encoding, "utf-8");

        config.encoding = "KOI8-R".to_string();
        assert!(normalize_config(&mut config).is_err());
    }

    #[test]
    fn normalize_config_rejects_auto_join_injection() {
        let mut config = test_config(6697);
        config.auto_join_channels = vec!["#ok".to_string(), "   ".to_string()];
        normalize_config(&mut config).expect("valid auto-join channels");

        config.auto_join_channels = vec!["#bad\r\nQUIT".to_string()];
        assert!(normalize_config(&mut config).is_err());

        config.auto_join_channels = vec!["#bad channel".to_string()];
        assert!(normalize_config(&mut config).is_err());
    }

    async fn start_mock_server() -> (
        u16,
        mpsc::UnboundedReceiver<String>,
        mpsc::UnboundedSender<String>,
        tokio::task::JoinHandle<()>,
    ) {
        let listener = TcpListener::bind(("127.0.0.1", 0))
            .await
            .expect("bind mock IRC listener");
        let port = listener.local_addr().expect("mock address").port();
        let (line_tx, line_rx) = mpsc::unbounded_channel();
        let (inject_tx, inject_rx) = mpsc::unbounded_channel::<String>();
        let task_inject: mpsc::UnboundedSender<String> = inject_tx.clone();

        let task = tokio::spawn(async move {
            let Ok((stream, _)) = listener.accept().await else {
                return;
            };
            let (read_half, write_half) = stream.into_split();
            let writer = tokio::spawn(async move {
                let mut inject_rx = inject_rx;
                let mut writer = BufWriter::new(write_half);
                while let Some(line) = inject_rx.recv().await {
                    if writer.write_all(line.as_bytes()).await.is_err()
                        || writer.write_all(b"\r\n").await.is_err()
                        || writer.flush().await.is_err()
                    {
                        break;
                    }
                }
            });

            let mut lines = BufReader::new(read_half).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                let _ = line_tx.send(line.clone());
                let upper = line.to_ascii_uppercase();
                if upper.starts_with("CAP LS") {
                    let _ =
                        task_inject.send(":mock CAP * LS * :multi-prefix server-time".to_string());
                    let _ =
                        task_inject.send(":mock CAP * LS :message-tags echo-message".to_string());
                } else if upper.starts_with("CAP REQ") {
                    let capabilities = line
                        .split_once(':')
                        .map(|(_, value)| value)
                        .unwrap_or_default();
                    let _ = task_inject.send(format!(":mock CAP * ACK :{capabilities}"));
                } else if upper.starts_with("CAP END") {
                    let _ = task_inject.send(":mock 001 tester :Welcome".to_string());
                    let _ = task_inject.send(
                        ":mock 005 tester PREFIX=(ov)@+ CHANTYPES=# CASEMAPPING=ascii NETWORK=MockNet :are supported by this server"
                            .to_string(),
                    );
                } else if upper.starts_with("PING ") {
                    let token = line
                        .split_once(' ')
                        .map(|(_, value)| value)
                        .unwrap_or_default()
                        .trim_start_matches(':');
                    let _ = task_inject.send(format!("PONG :{token}"));
                }
            }
            writer.abort();
        });

        (port, line_rx, inject_tx, task)
    }

    async fn start_http_connect_proxy() -> (
        u16,
        mpsc::UnboundedReceiver<String>,
        tokio::task::JoinHandle<()>,
    ) {
        let listener = TcpListener::bind(("127.0.0.1", 0))
            .await
            .expect("bind mock HTTP proxy");
        let port = listener.local_addr().expect("proxy address").port();
        let (request_tx, request_rx) = mpsc::unbounded_channel();

        let task = tokio::spawn(async move {
            let Ok((mut client, _)) = listener.accept().await else {
                return;
            };
            let mut request = Vec::new();
            let mut buffer = [0u8; 1024];
            let header_end = loop {
                let Ok(read) = client.read(&mut buffer).await else {
                    return;
                };
                if read == 0 {
                    return;
                }
                request.extend_from_slice(&buffer[..read]);
                if let Some(position) = request.windows(4).position(|window| window == b"\r\n\r\n")
                {
                    break position + 4;
                }
            };
            let header = String::from_utf8_lossy(&request[..header_end]).to_string();
            let authority = header
                .lines()
                .next()
                .and_then(|line| line.split_whitespace().nth(1))
                .unwrap_or_default()
                .to_string();
            let _ = request_tx.send(header);

            let Ok(mut upstream) = TcpStream::connect(&authority).await else {
                let _ = client.write_all(b"HTTP/1.1 502 Bad Gateway\r\n\r\n").await;
                return;
            };
            if client
                .write_all(b"HTTP/1.1 200 Connection Established\r\n\r\n")
                .await
                .is_err()
            {
                return;
            }
            if header_end < request.len()
                && upstream.write_all(&request[header_end..]).await.is_err()
            {
                return;
            }
            let _ = copy_bidirectional(&mut client, &mut upstream).await;
        });

        (port, request_rx, task)
    }

    async fn recv_until(
        receiver: &mut mpsc::UnboundedReceiver<String>,
        needle: &str,
        duration: Duration,
    ) -> String {
        timeout(duration, async {
            loop {
                match receiver.recv().await {
                    Some(line) if line.contains(needle) => return line,
                    Some(_) => {}
                    None => panic!("mock IRC connection closed while waiting for {needle}"),
                }
            }
        })
        .await
        .unwrap_or_else(|_| panic!("timed out waiting for {needle}"))
    }

    async fn wait_for_status(
        receiver: &mut broadcast::Receiver<AppEvent>,
        expected: ConnectionState,
        duration: Duration,
    ) -> bool {
        timeout(duration, async {
            loop {
                match receiver.recv().await {
                    Ok(AppEvent::ServerStatus { status }) if status.state == expected => {
                        return true;
                    }
                    Ok(_) => {}
                    Err(broadcast::error::RecvError::Lagged(_)) => {}
                    Err(broadcast::error::RecvError::Closed) => return false,
                }
            }
        })
        .await
        .unwrap_or(false)
    }

    async fn wait_for_message(
        receiver: &mut broadcast::Receiver<AppEvent>,
        content: &str,
        duration: Duration,
    ) -> Option<ChatMessage> {
        timeout(duration, async {
            loop {
                match receiver.recv().await {
                    Ok(AppEvent::MessageCreated { message }) if message.content == content => {
                        return message;
                    }
                    Ok(_) => {}
                    Err(broadcast::error::RecvError::Lagged(_)) => {}
                    Err(broadcast::error::RecvError::Closed) => {
                        panic!("event bus closed while waiting for message")
                    }
                }
            }
        })
        .await
        .ok()
    }

    async fn message_count(storage: &Storage, conversation_id: &str, content: &str) -> i64 {
        sqlx::query_scalar(
            "SELECT COUNT(*) FROM messages WHERE conversation_id = ? AND content = ?",
        )
        .bind(conversation_id)
        .bind(content)
        .fetch_one(storage.pool())
        .await
        .expect("count messages")
    }

    async fn wait_for_server_msgid(
        storage: &Storage,
        conversation_id: &str,
        content: &str,
        duration: Duration,
    ) -> Option<String> {
        timeout(duration, async {
            loop {
                let msgid: Option<String> = sqlx::query_scalar(
                    "SELECT server_msgid FROM messages
                     WHERE conversation_id = ? AND content = ? AND server_msgid IS NOT NULL
                     LIMIT 1",
                )
                .bind(conversation_id)
                .bind(content)
                .fetch_optional(storage.pool())
                .await
                .expect("read server msgid");
                if let Some(msgid) = msgid {
                    return msgid;
                }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .ok()
    }

    #[tokio::test]
    async fn registers_and_exchanges_privmsg_with_local_mock_server() {
        let directory = tempfile::tempdir().expect("temp dir");
        let storage = Storage::connect(&directory.path().join("nexusirc.db"))
            .await
            .expect("storage");
        let (port, mut client_lines, inject, mock_task) = start_mock_server().await;
        let config = test_config(port);
        storage.save_server(&config).await.expect("save server");

        let storage = Arc::new(storage);
        let events = EventBus::new(256);
        let mut event_rx = events.subscribe();
        let manager = IrcManager::new(
            Arc::clone(&storage),
            Arc::new(MemorySecretStore::new()),
            events,
        );

        manager.connect(config).await.expect("connect");

        let cap_request = recv_until(&mut client_lines, "CAP REQ", Duration::from_secs(5)).await;
        assert!(cap_request.contains("echo-message"), "{cap_request}");
        recv_until(&mut client_lines, "CAP END", Duration::from_secs(5)).await;
        assert!(
            wait_for_status(
                &mut event_rx,
                ConnectionState::Connected,
                Duration::from_secs(5)
            )
            .await
        );

        inject
            .send("PING :mock-token".to_string())
            .expect("inject ping");
        recv_until(
            &mut client_lines,
            "PONG :mock-token",
            Duration::from_secs(5),
        )
        .await;

        inject
            .send(
                "@time=2026-12-04T10:11:12.345Z;msgid=in-1;account=alice \
                 :alice!a@example.test PRIVMSG #test :hello"
                    .to_string(),
            )
            .expect("inject privmsg");
        let inbound = wait_for_message(&mut event_rx, "hello", Duration::from_secs(5))
            .await
            .expect("inbound message");
        assert_eq!(inbound.sender.as_deref(), Some("alice"));
        assert_eq!(inbound.kind, MessageKind::Privmsg);
        assert!(!inbound.is_own);
        assert_eq!(inbound.timestamp, 1_796_379_072_345);
        let conversation_id = inbound.conversation_id.expect("conversation");

        manager
            .send_message("test-server", "#test", "hi")
            .await
            .expect("send message");
        let local = wait_for_message(&mut event_rx, "hi", Duration::from_secs(5))
            .await
            .expect("local echo");
        assert!(local.is_own);
        recv_until(
            &mut client_lines,
            "PRIVMSG #test :hi",
            Duration::from_secs(5),
        )
        .await;
        timeout(Duration::from_secs(5), async {
            loop {
                if message_count(&storage, &conversation_id, "hi").await == 1 {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .expect("local message persisted");

        inject
            .send("@msgid=echo-1;account=tester :tester!u@h PRIVMSG #test :hi".to_string())
            .expect("inject echo");
        let msgid = wait_for_server_msgid(&storage, &conversation_id, "hi", Duration::from_secs(5))
            .await
            .expect("echo msgid persisted");
        assert_eq!(msgid, "echo-1");
        tokio::time::sleep(Duration::from_millis(200)).await;
        assert_eq!(
            message_count(&storage, &conversation_id, "hi").await,
            1,
            "echo-message must dedupe the local message"
        );

        manager.disconnect("test-server").await.expect("disconnect");
        mock_task.abort();
    }

    async fn connect_mock(
        event_capacity: usize,
    ) -> (
        tempfile::TempDir,
        Arc<Storage>,
        IrcManager,
        broadcast::Receiver<AppEvent>,
        mpsc::UnboundedReceiver<String>,
        mpsc::UnboundedSender<String>,
        tokio::task::JoinHandle<()>,
    ) {
        let directory = tempfile::tempdir().expect("temp dir");
        let storage = Storage::connect(&directory.path().join("nexusirc.db"))
            .await
            .expect("storage");
        let (port, mut client_lines, inject, mock_task) = start_mock_server().await;
        let config = test_config(port);
        storage.save_server(&config).await.expect("save server");
        let storage = Arc::new(storage);
        let events = EventBus::new(event_capacity);
        let mut event_rx = events.subscribe();
        let manager = IrcManager::new(
            Arc::clone(&storage),
            Arc::new(MemorySecretStore::new()),
            events,
        );
        manager.connect(config).await.expect("connect");
        recv_until(&mut client_lines, "CAP END", Duration::from_secs(5)).await;
        assert!(
            wait_for_status(
                &mut event_rx,
                ConnectionState::Connected,
                Duration::from_secs(5)
            )
            .await
        );
        (
            directory,
            storage,
            manager,
            event_rx,
            client_lines,
            inject,
            mock_task,
        )
    }

    #[tokio::test]
    async fn nick_in_use_after_registration_keeps_session_and_nick() {
        let (_directory, _storage, manager, mut event_rx, mut client_lines, inject, mock_task) =
            connect_mock(256).await;

        manager
            .send_raw("test-server", "NICK taken")
            .await
            .expect("send nick");
        recv_until(&mut client_lines, "NICK taken", Duration::from_secs(5)).await;
        inject
            .send(":mock 433 tester taken :Nickname is already in use".to_string())
            .expect("inject 433");
        let error = wait_for_message(
            &mut event_rx,
            "433 tester taken Nickname is already in use",
            Duration::from_secs(5),
        )
        .await
        .expect("433 surfaced as an error message");
        assert_eq!(error.kind, MessageKind::Error);

        // The session must still be alive and must not have tried an alternate.
        inject.send("PING :still-here".to_string()).expect("ping");
        let pong = recv_until(&mut client_lines, "PONG", Duration::from_secs(5)).await;
        assert!(pong.contains("still-here"), "{pong}");
        assert_eq!(manager.statuses()[0].state, ConnectionState::Connected);
        while let Ok(line) = client_lines.try_recv() {
            assert!(!line.starts_with("NICK "), "unexpected nick retry: {line}");
        }

        // Our own nick is unchanged: a PRIVMSG from "tester" is our own.
        inject
            .send(":tester!u@h PRIVMSG #test :mine".to_string())
            .expect("inject own");
        let own = wait_for_message(&mut event_rx, "mine", Duration::from_secs(5))
            .await
            .expect("own message");
        assert!(own.is_own);

        manager.disconnect("test-server").await.expect("disconnect");
        mock_task.abort();
    }

    async fn wait_for_members(
        receiver: &mut broadcast::Receiver<AppEvent>,
        expected: &[&str],
        duration: Duration,
    ) -> bool {
        timeout(duration, async {
            loop {
                match receiver.recv().await {
                    Ok(AppEvent::MembersUpdated { members, .. }) => {
                        let mut nicks = members
                            .iter()
                            .map(|member| member.nick.as_str())
                            .collect::<Vec<_>>();
                        nicks.sort_unstable();
                        if nicks == expected {
                            return true;
                        }
                    }
                    Ok(_) | Err(broadcast::error::RecvError::Lagged(_)) => {}
                    Err(broadcast::error::RecvError::Closed) => return false,
                }
            }
        })
        .await
        .unwrap_or(false)
    }

    #[tokio::test]
    async fn names_reply_rebuilds_member_list_and_disconnect_clears_it() {
        let (_directory, storage, manager, mut event_rx, _client_lines, inject, mock_task) =
            connect_mock(1024).await;

        for line in [
            ":tester!u@h JOIN #test",
            ":mock 353 tester = #test :@tester alice bob",
            ":mock 353 tester = #test :carol",
            ":mock 366 tester #test :End of /NAMES list.",
        ] {
            inject.send(line.to_string()).expect("inject");
        }
        assert!(
            wait_for_members(
                &mut event_rx,
                &["alice", "bob", "carol", "tester"],
                Duration::from_secs(5)
            )
            .await
        );

        // bob and carol left while we weren't looking; a fresh NAMES must drop them.
        for line in [
            ":mock 353 tester = #test :@tester alice",
            ":mock 366 tester #test :End of /NAMES list.",
        ] {
            inject.send(line.to_string()).expect("inject");
        }
        assert!(
            wait_for_members(&mut event_rx, &["alice", "tester"], Duration::from_secs(5)).await,
            "stale members survived a NAMES refresh"
        );

        manager.disconnect("test-server").await.expect("disconnect");
        assert!(
            wait_for_members(&mut event_rx, &[], Duration::from_secs(5)).await,
            "members not cleared on disconnect"
        );
        let conversation_id: String =
            sqlx::query_scalar("SELECT id FROM conversations WHERE name = '#test'")
                .fetch_one(storage.pool())
                .await
                .expect("conversation");
        timeout(Duration::from_secs(5), async {
            while !storage
                .list_members(&conversation_id)
                .await
                .expect("members")
                .is_empty()
            {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .expect("persisted member list cleared");
        mock_task.abort();
    }

    #[tokio::test]
    async fn server_notices_do_not_create_private_conversations() {
        let (_directory, storage, manager, mut event_rx, _client_lines, inject, mock_task) =
            connect_mock(256).await;

        for line in [
            ":irc.mock.test NOTICE * :*** Looking up your hostname...",
            ":irc.mock.test NOTICE AUTH :*** Checking Ident",
            ":irc.mock.test NOTICE tester :server says hi",
            ":NickServ!NickServ@services.mock NOTICE tester :This nickname is registered",
        ] {
            inject.send(line.to_string()).expect("inject notice");
        }
        let service = wait_for_message(
            &mut event_rx,
            "This nickname is registered",
            Duration::from_secs(5),
        )
        .await
        .expect("service notice");
        assert!(service.conversation_id.is_some());

        // Persistence is asynchronous; wait for the NickServ row, then check
        // that it is the only private conversation.
        let names = timeout(Duration::from_secs(5), async {
            loop {
                let names: Vec<String> = sqlx::query_scalar(
                    "SELECT name FROM conversations WHERE kind = 'dm' ORDER BY name",
                )
                .fetch_all(storage.pool())
                .await
                .expect("dm names");
                if names.iter().any(|name| name == "NickServ") {
                    return names;
                }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .expect("NickServ conversation persisted");
        assert_eq!(names, vec!["NickServ".to_string()]);

        manager.disconnect("test-server").await.expect("disconnect");
        mock_task.abort();
    }

    #[tokio::test]
    async fn echo_without_msgid_does_not_duplicate_own_message() {
        let (_directory, storage, manager, mut event_rx, mut client_lines, inject, mock_task) =
            connect_mock(256).await;

        manager
            .send_message("test-server", "#test", "no tags here")
            .await
            .expect("send");
        let local = wait_for_message(&mut event_rx, "no tags here", Duration::from_secs(5))
            .await
            .expect("local copy");
        let conversation_id = local.conversation_id.expect("conversation");
        recv_until(
            &mut client_lines,
            "PRIVMSG #test :no tags here",
            Duration::from_secs(5),
        )
        .await;

        inject
            .send(":tester!u@h PRIVMSG #test :no tags here".to_string())
            .expect("inject echo");
        assert!(
            wait_for_message(&mut event_rx, "no tags here", Duration::from_millis(500))
                .await
                .is_none(),
            "echo without msgid must not be shown again"
        );
        // A later, genuinely new own message from another client still shows.
        inject
            .send(":tester!u@h PRIVMSG #test :no tags here".to_string())
            .expect("inject second");
        assert!(
            wait_for_message(&mut event_rx, "no tags here", Duration::from_secs(5))
                .await
                .is_some()
        );
        timeout(Duration::from_secs(5), async {
            while message_count(&storage, &conversation_id, "no tags here").await != 2 {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .expect("exactly one local copy plus the second message");

        manager.disconnect("test-server").await.expect("disconnect");
        mock_task.abort();
    }

    #[tokio::test]
    async fn services_passwords_are_redacted_before_storage() {
        let (_directory, storage, manager, mut event_rx, mut client_lines, inject, mock_task) =
            connect_mock(256).await;

        manager
            .send_message("test-server", "NickServ", "IDENTIFY hunter2")
            .await
            .expect("send identify");
        let local = wait_for_message(&mut event_rx, "IDENTIFY ********", Duration::from_secs(5))
            .await
            .expect("redacted local message");
        assert!(local.raw_line.is_none());
        let conversation_id = local.conversation_id.expect("conversation");
        // The real line still goes to the server.
        recv_until(
            &mut client_lines,
            "PRIVMSG NickServ :IDENTIFY hunter2",
            Duration::from_secs(5),
        )
        .await;

        inject
            .send("@msgid=echo-pw :tester!u@h PRIVMSG NickServ :IDENTIFY hunter2".to_string())
            .expect("inject echo");
        wait_for_server_msgid(
            &storage,
            &conversation_id,
            "IDENTIFY ********",
            Duration::from_secs(5),
        )
        .await
        .expect("echo matched the redacted message");
        let leaked: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM messages
             WHERE content LIKE '%hunter2%' OR raw_line LIKE '%hunter2%'",
        )
        .fetch_one(storage.pool())
        .await
        .expect("count leaks");
        assert_eq!(leaked, 0);

        manager.disconnect("test-server").await.expect("disconnect");
        mock_task.abort();
    }

    #[tokio::test]
    async fn sasl_configured_but_not_offered_does_not_register_unauthenticated() {
        let directory = tempfile::tempdir().expect("temp dir");
        let storage = Storage::connect(&directory.path().join("nexusirc.db"))
            .await
            .expect("storage");
        let (port, mut client_lines, _inject, mock_task) = start_mock_server().await;
        let mut config = test_config(port);
        config.auth_method = AuthMethod::SaslPlain;
        config.sasl_account = Some("tester".to_string());
        storage.save_server(&config).await.expect("save server");
        let credentials = Arc::new(MemorySecretStore::new());
        credentials
            .set("server/test-server/sasl_password", "secret")
            .await
            .expect("store sasl password");

        let events = EventBus::new(256);
        let mut event_rx = events.subscribe();
        let manager = IrcManager::new(Arc::new(storage), credentials, events);
        manager.connect(config).await.expect("connect");

        let request = recv_until(&mut client_lines, "CAP REQ", Duration::from_secs(5)).await;
        assert!(!request.contains("sasl"), "{request}");
        let reason = timeout(Duration::from_secs(5), async {
            loop {
                match event_rx.recv().await {
                    Ok(AppEvent::ServerStatus { status })
                        if matches!(
                            status.state,
                            ConnectionState::Reconnecting | ConnectionState::Error
                        ) =>
                    {
                        return status.message.unwrap_or_default();
                    }
                    Ok(AppEvent::ServerStatus { status })
                        if status.state == ConnectionState::Connected =>
                    {
                        panic!("registered without SASL");
                    }
                    Ok(_) | Err(broadcast::error::RecvError::Lagged(_)) => {}
                    Err(broadcast::error::RecvError::Closed) => panic!("bus closed"),
                }
            }
        })
        .await
        .expect("SASL failure status");
        assert!(reason.contains("SASL"), "{reason}");
        assert!(reason.contains("does not offer SASL"), "{reason}");
        while let Ok(line) = client_lines.try_recv() {
            assert!(!line.starts_with("CAP END"), "registered anyway: {line}");
        }

        manager.disconnect("test-server").await.expect("disconnect");
        mock_task.abort();
    }

    #[tokio::test]
    async fn registers_through_stored_http_connect_proxy_with_keychain_password() {
        let directory = tempfile::tempdir().expect("temp dir");
        let storage = Storage::connect(&directory.path().join("nexusirc.db"))
            .await
            .expect("storage");
        let (irc_port, mut client_lines, _inject, mock_task) = start_mock_server().await;
        let (proxy_port, mut proxy_requests, proxy_task) = start_http_connect_proxy().await;

        let proxy = ProxyConfig {
            id: "proxy-1".to_string(),
            kind: ProxyKind::HttpConnect,
            host: "127.0.0.1".to_string(),
            port: proxy_port,
            username: Some("proxy-user".to_string()),
            has_password: true,
            enabled: true,
        };
        storage.save_proxy(&proxy).await.expect("save proxy");
        let secret_key = ["proxy", "proxy-1", "password"].join("/");
        let credentials = Arc::new(MemorySecretStore::new());
        credentials
            .set(&secret_key, "proxy-pass")
            .await
            .expect("store proxy password");

        let mut config = test_config(irc_port);
        config.proxy_id = Some("proxy-1".to_string());
        storage.save_server(&config).await.expect("save server");

        let storage = Arc::new(storage);
        let events = EventBus::new(256);
        let mut event_rx = events.subscribe();
        let manager = IrcManager::new(storage, credentials, events);
        manager
            .connect(config)
            .await
            .expect("connect through proxy");

        let request = timeout(Duration::from_secs(5), proxy_requests.recv())
            .await
            .expect("proxy request timed out")
            .expect("proxy request");
        assert!(
            request.starts_with(&format!("CONNECT 127.0.0.1:{irc_port} HTTP/1.1\r\n")),
            "{request}"
        );
        let expected_auth = BASE64_STANDARD.encode("proxy-user:proxy-pass");
        assert!(request.contains(&format!("Proxy-Authorization: Basic {expected_auth}\r\n")));

        recv_until(&mut client_lines, "CAP REQ", Duration::from_secs(5)).await;
        recv_until(&mut client_lines, "CAP END", Duration::from_secs(5)).await;
        assert!(
            wait_for_status(
                &mut event_rx,
                ConnectionState::Connected,
                Duration::from_secs(5)
            )
            .await
        );

        manager.disconnect("test-server").await.expect("disconnect");
        proxy_task.abort();
        mock_task.abort();
    }

    #[test]
    fn only_connection_relevant_edits_require_a_reconnect() {
        let base = test_config(6667);
        let mut renamed = base.clone();
        renamed.name = "Renamed".to_string();
        renamed.auto_connect = !base.auto_connect;
        assert!(!requires_reconnect(&base, &renamed));
        let mut new_nick = base.clone();
        new_nick.nick = "someone_else".to_string();
        assert!(requires_reconnect(&base, &new_nick));
        let mut slower = base.clone();
        slower.send_interval_ms = 5_000;
        assert!(requires_reconnect(&base, &slower));
    }

    #[tokio::test]
    async fn message_persisted_event_fires_only_after_the_row_is_stored() {
        let (_directory, storage, manager, mut event_rx, _client_lines, inject, mock_task) =
            connect_mock(1024).await;

        inject
            .send(":alice!a@h PRIVMSG #test :translate me".to_string())
            .expect("inject privmsg");
        let persisted = timeout(Duration::from_secs(5), async {
            loop {
                match event_rx.recv().await {
                    Ok(AppEvent::MessagePersisted { message })
                        if message.content == "translate me" =>
                    {
                        return message;
                    }
                    Ok(_) | Err(broadcast::error::RecvError::Lagged(_)) => {}
                    Err(broadcast::error::RecvError::Closed) => panic!("event bus closed"),
                }
            }
        })
        .await
        .expect("MessagePersisted emitted");
        // The translation listener reacts to this event, so the row must
        // already be readable when it arrives.
        assert!(
            storage
                .get_message(&persisted.id)
                .await
                .expect("read message")
                .is_some()
        );

        manager.disconnect("test-server").await.expect("disconnect");
        mock_task.abort();
    }

    async fn next_member_event(
        receiver: &mut broadcast::Receiver<AppEvent>,
        duration: Duration,
    ) -> AppEvent {
        timeout(duration, async {
            loop {
                match receiver.recv().await {
                    Ok(event @ AppEvent::MembersDelta { .. })
                    | Ok(event @ AppEvent::MembersUpdated { .. }) => return event,
                    Ok(_) | Err(broadcast::error::RecvError::Lagged(_)) => {}
                    Err(broadcast::error::RecvError::Closed) => panic!("event bus closed"),
                }
            }
        })
        .await
        .expect("member event")
    }

    fn expect_delta(event: AppEvent) -> (Vec<(String, String)>, Vec<String>) {
        match event {
            AppEvent::MembersDelta {
                upserted, removed, ..
            } => (
                upserted
                    .into_iter()
                    .map(|member| (member.nick, member.prefix))
                    .collect(),
                removed,
            ),
            other => panic!("expected a member delta, got {other:?}"),
        }
    }

    #[tokio::test]
    async fn member_changes_are_sent_as_deltas() {
        let (_directory, _storage, _manager, mut event_rx, _client_lines, inject, _mock_task) =
            connect_mock(1024).await;

        for line in [
            ":tester!u@h JOIN #test",
            ":mock 353 tester = #test :@tester bob",
            ":mock 366 tester #test :End of /NAMES list.",
        ] {
            inject.send(line.to_string()).expect("inject");
        }
        assert!(wait_for_members(&mut event_rx, &["bob", "tester"], Duration::from_secs(5)).await);

        let wait = Duration::from_secs(5);
        inject
            .send(":alice!a@h JOIN #test".to_string())
            .expect("join");
        assert_eq!(
            expect_delta(next_member_event(&mut event_rx, wait).await),
            (vec![("alice".to_string(), String::new())], Vec::new())
        );

        inject
            .send(":alice!a@h NICK alicia".to_string())
            .expect("nick");
        assert_eq!(
            expect_delta(next_member_event(&mut event_rx, wait).await),
            (
                vec![("alicia".to_string(), String::new())],
                vec!["alice".to_string()]
            )
        );

        inject
            .send(":tester!u@h MODE #test +o alicia".to_string())
            .expect("mode");
        assert_eq!(
            expect_delta(next_member_event(&mut event_rx, wait).await),
            (vec![("alicia".to_string(), "@".to_string())], Vec::new())
        );

        inject
            .send(":alicia!a@h PART #test :bye".to_string())
            .expect("part");
        assert_eq!(
            expect_delta(next_member_event(&mut event_rx, wait).await),
            (Vec::new(), vec!["alicia".to_string()])
        );

        inject
            .send(":bob!b@h QUIT :gone".to_string())
            .expect("quit");
        assert_eq!(
            expect_delta(next_member_event(&mut event_rx, wait).await),
            (Vec::new(), vec!["bob".to_string()])
        );
    }

    #[tokio::test]
    async fn connection_test_reaches_server_without_saved_identity() {
        let directory = tempfile::tempdir().expect("temp dir");
        let storage = Storage::connect(&directory.path().join("nexusirc.db"))
            .await
            .expect("storage");
        let (port, _client_lines, _inject, mock_task) = start_mock_server().await;
        let manager = IrcManager::new(
            Arc::new(storage),
            Arc::new(MemorySecretStore::new()),
            EventBus::new(32),
        );
        let mut config = test_config(port);
        config.id.clear();
        config.nick.clear();
        config.username.clear();
        config.realname.clear();

        let result = manager
            .test_connection(config)
            .await
            .expect("connection test");
        assert!(!result.tls);
        assert!(!result.proxy);
        mock_task.abort();
    }

    #[tokio::test]
    async fn auto_join_channels_are_sent_after_welcome() {
        let directory = tempfile::tempdir().expect("temp dir");
        let storage = Storage::connect(&directory.path().join("nexusirc.db"))
            .await
            .expect("storage");
        let (port, mut client_lines, _inject, mock_task) = start_mock_server().await;
        let manager = IrcManager::new(
            Arc::new(storage),
            Arc::new(MemorySecretStore::new()),
            EventBus::new(32),
        );
        let mut config = test_config(port);
        config.auto_join_channels =
            vec!["#auto".to_string(), "#AUTO".to_string(), "   ".to_string()];

        manager.connect(config).await.expect("connect");
        recv_until(&mut client_lines, "CAP REQ", Duration::from_secs(5)).await;
        recv_until(&mut client_lines, "CAP END", Duration::from_secs(5)).await;
        recv_until(&mut client_lines, "JOIN #auto", Duration::from_secs(5)).await;

        manager.disconnect("test-server").await.expect("disconnect");
        mock_task.abort();
    }

    #[tokio::test]
    async fn action_messages_use_action_kind_and_dedupe_echo() {
        let (_directory, storage, manager, mut event_rx, mut client_lines, inject, mock_task) =
            connect_mock(256).await;

        manager
            .send_message("test-server", "#test", "\u{1}ACTION waves hello\u{1}")
            .await
            .expect("send action");
        let local = wait_for_message(&mut event_rx, "waves hello", Duration::from_secs(5))
            .await
            .expect("local action");
        assert_eq!(local.kind, MessageKind::Action);
        let conversation_id = local.conversation_id.expect("conversation");

        recv_until(
            &mut client_lines,
            "PRIVMSG #test :\u{1}ACTION waves hello\u{1}",
            Duration::from_secs(5),
        )
        .await;

        inject
            .send(
                "@msgid=act-1 :tester!u@h PRIVMSG #test :\u{1}ACTION waves hello\u{1}".to_string(),
            )
            .expect("inject echo");
        assert!(
            wait_for_message(&mut event_rx, "waves hello", Duration::from_millis(400))
                .await
                .is_none(),
            "action echo must not duplicate"
        );
        wait_for_server_msgid(
            &storage,
            &conversation_id,
            "waves hello",
            Duration::from_secs(5),
        )
        .await
        .expect("action echo reconciled");

        manager.disconnect("test-server").await.expect("disconnect");
        mock_task.abort();
    }

    #[tokio::test]
    async fn unencodable_gbk_character_is_rejected_without_dropping_connection() {
        let directory = tempfile::tempdir().expect("temp dir");
        let storage = Arc::new(
            Storage::connect(&directory.path().join("nexusirc.db"))
                .await
                .expect("storage"),
        );
        let (port, mut client_lines, _inject, mock_task) = start_mock_server().await;
        let events = EventBus::new(256);
        let mut event_rx = events.subscribe();
        let manager = IrcManager::new(
            Arc::clone(&storage),
            Arc::new(MemorySecretStore::new()),
            events,
        );
        let mut config = test_config(port);
        config.encoding = "GBK".to_string();
        manager.connect(config).await.expect("connect");

        timeout(Duration::from_secs(5), async {
            loop {
                match event_rx.recv().await {
                    Ok(AppEvent::ServerStatus { status })
                        if status.state == ConnectionState::Connected =>
                    {
                        return;
                    }
                    Ok(_) | Err(broadcast::error::RecvError::Lagged(_)) => {}
                    Err(broadcast::error::RecvError::Closed) => panic!("closed"),
                }
            }
        })
        .await
        .expect("connected");

        let error = manager
            .send_message("test-server", "#test", "hello 🙂")
            .await
            .expect_err("emoji must fail GBK validation");
        assert_eq!(error.code, "invalid_request");
        assert!(
            wait_for_message(&mut event_rx, "hello 🙂", Duration::from_millis(250))
                .await
                .is_none(),
            "failed send must not publish a ghost message"
        );
        manager
            .send_message("test-server", "#test", "hello gbk ok")
            .await
            .expect("valid GBK text still sends on the live connection");
        recv_until(
            &mut client_lines,
            "PRIVMSG #test :hello gbk ok",
            Duration::from_secs(5),
        )
        .await;

        manager.disconnect("test-server").await.expect("disconnect");
        mock_task.abort();
    }

    #[tokio::test]
    async fn mode_with_minus_l_and_custom_chanmodes_updates_correct_member() {
        let (_directory, _storage, manager, mut event_rx, _client_lines, inject, mock_task) =
            connect_mock(1024).await;

        for line in [
            ":mock 005 tester CHANMODES=beI,kfL,lj,psmntir PREFIX=(ov)@+ :are supported",
            ":tester!u@h JOIN #test",
            ":mock 353 tester = #test :@tester bob",
            ":mock 366 tester #test :End of /NAMES list.",
        ] {
            inject.send(line.to_string()).expect("inject");
        }
        assert!(wait_for_members(&mut event_rx, &["bob", "tester"], Duration::from_secs(5)).await);

        inject
            .send(":tester!u@h MODE #test -l+v bob".to_string())
            .expect("inject mode");
        assert_eq!(
            expect_delta(next_member_event(&mut event_rx, Duration::from_secs(5)).await),
            (vec![("bob".to_string(), "+".to_string())], Vec::new())
        );

        manager.disconnect("test-server").await.expect("disconnect");
        mock_task.abort();
    }

    #[tokio::test]
    async fn join_requests_chathistory_when_negotiated() {
        let listener = TcpListener::bind(("127.0.0.1", 0))
            .await
            .expect("bind mock irc");
        let port = listener.local_addr().expect("local addr").port();
        let (line_tx, mut client_lines) = mpsc::unbounded_channel::<String>();
        let (inject_tx, mut inject_rx) = mpsc::unbounded_channel::<String>();

        let mock_task = tokio::spawn(async move {
            let Ok((socket, _)) = listener.accept().await else {
                return;
            };
            let (read_half, write_half) = socket.into_split();
            let writer = tokio::spawn(async move {
                let mut writer = BufWriter::new(write_half);
                while let Some(line) = inject_rx.recv().await {
                    if writer.write_all(line.as_bytes()).await.is_err()
                        || writer.write_all(b"\r\n").await.is_err()
                        || writer.flush().await.is_err()
                    {
                        break;
                    }
                }
            });

            let mut lines = BufReader::new(read_half).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                let _ = line_tx.send(line.clone());
                let upper = line.to_ascii_uppercase();
                if upper.starts_with("CAP LS") {
                    let _ = inject_tx.send(
                        ":mock CAP * LS :multi-prefix batch server-time draft/chathistory"
                            .to_string(),
                    );
                } else if upper.starts_with("CAP REQ") {
                    let caps = line.split_once(':').map(|(_, v)| v).unwrap_or_default();
                    let _ = inject_tx.send(format!(":mock CAP * ACK :{caps}"));
                } else if upper.starts_with("CAP END") {
                    let _ = inject_tx.send(":mock 001 tester :Welcome".to_string());
                    let _ = inject_tx.send(":tester!u@h JOIN #test".to_string());
                }
            }
            writer.abort();
        });

        let directory = tempfile::tempdir().expect("temp dir");
        let storage = Storage::connect(&directory.path().join("nexusirc.db"))
            .await
            .expect("storage");
        let config = test_config(port);
        storage.save_server(&config).await.expect("save server");

        let storage = Arc::new(storage);
        let credentials = Arc::new(MemorySecretStore::new());
        let events = EventBus::new(128);
        let manager = IrcManager::new(storage, credentials, events);
        manager.connect(config).await.expect("connect");

        let cmd = recv_until(
            &mut client_lines,
            "CHATHISTORY LATEST #test * 50",
            Duration::from_secs(5),
        )
        .await;
        assert_eq!(cmd, "CHATHISTORY LATEST #test * 50");

        manager.disconnect("test-server").await.expect("disconnect");
        mock_task.abort();
    }

    #[tokio::test]
    async fn send_raw_quit_stops_session_without_reconnecting() {
        let (_directory, _storage, manager, mut event_rx, mut client_lines, _inject, mock_task) =
            connect_mock(128).await;

        manager
            .send_raw("test-server", "QUIT :manual exit")
            .await
            .expect("send raw QUIT");
        let quit_line = recv_until(
            &mut client_lines,
            "QUIT :manual exit",
            Duration::from_secs(5),
        )
        .await;
        assert_eq!(quit_line, "QUIT :manual exit");
        assert!(
            wait_for_status(
                &mut event_rx,
                ConnectionState::Disconnected,
                Duration::from_secs(5)
            )
            .await
        );

        tokio::time::sleep(Duration::from_millis(300)).await;
        assert_eq!(manager.statuses().len(), 1);
        assert_eq!(manager.statuses()[0].state, ConnectionState::Disconnected);
        mock_task.abort();
    }
}
