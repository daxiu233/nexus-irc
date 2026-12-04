use crate::error::{AppError, AppResult};
use crate::events::{AppEvent, EventBus};
use crate::irc::cap::CapNegotiator;
use crate::irc::codec::{IrcLineCodec, encoding_for_label, validate_line_for_encoding};
use crate::irc::connection::{BoxedStream, Connector, establish_stream};
use crate::irc::message_split::{privmsg_payload_limit, split_message};
use crate::irc::parser::{
    TagMap, cap_frame, ctcp_action, parse_ctcp, parse_line, raw_command_params, sender_info,
};
use crate::irc::persistence::{SessionPersistence, StoragePersistence};
use crate::irc::sasl::{
    SaslMechanism, authenticate_chunks, external_authenticate, plain_payload_base64,
};
use crate::irc::state::{BatchRegistry, Isupport, MemberList};
use crate::irc::status::StatusSink;
use crate::models::{
    AuthMethod, ConnectionState, Conversation, ConversationKind, DisplayMode, Member,
    Message as ChatMessage, MessageKind, ServerConfig, now_ms,
};
use crate::security::SecretStore;
use crate::storage::SharedStorage;
use futures_util::stream::SplitSink;
use futures_util::{FutureExt, SinkExt, StreamExt};
use irc_proto::{BatchSubCommand, CapSubCommand, Command, Message as IrcMessage, Response};
use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::{mpsc, oneshot, watch};
use tokio::time::Instant;
use tokio_util::codec::Framed;
use uuid::Uuid;
use zeroize::Zeroizing;

const OUT_QUEUE_CAPACITY: usize = 256;
const CAP_LS_TIMEOUT: Duration = Duration::from_secs(15);
const CAP_REQ_TIMEOUT: Duration = Duration::from_secs(10);
const SASL_TIMEOUT: Duration = Duration::from_secs(30);
const REGISTRATION_TIMEOUT: Duration = Duration::from_secs(30);
const PING_INTERVAL: Duration = Duration::from_secs(90);
const PONG_TIMEOUT: Duration = Duration::from_secs(60);
const WRITE_TIMEOUT: Duration = Duration::from_secs(30);
const ECHO_WINDOW: Duration = Duration::from_secs(30);
const MAX_SEEN_MSGIDS: usize = 4096;
const STABLE_CONNECTION_DURATION: Duration = Duration::from_secs(30);

type IrcSink = SplitSink<Framed<BoxedStream, IrcLineCodec>, String>;

pub(crate) enum SessionCommand {
    SendMessage {
        target: String,
        text: String,
        reply: oneshot::Sender<AppResult<()>>,
    },
    SendRaw {
        line: String,
        reply: oneshot::Sender<AppResult<()>>,
    },
    Join {
        channel: String,
        reply: oneshot::Sender<AppResult<()>>,
    },
    Part {
        channel: String,
        reply: oneshot::Sender<AppResult<()>>,
    },
    Stop,
}

pub(crate) struct SessionHandle {
    server_id: String,
    status: Arc<StatusSink>,
    commands: mpsc::Sender<SessionCommand>,
    stop: watch::Sender<bool>,
    task: tokio::sync::Mutex<Option<tokio::task::JoinHandle<()>>>,
}

fn panic_payload_message(payload: Box<dyn std::any::Any + Send>) -> String {
    if let Some(msg) = payload.downcast_ref::<&str>() {
        (*msg).to_string()
    } else if let Some(msg) = payload.downcast_ref::<String>() {
        msg.clone()
    } else {
        "unknown panic".to_string()
    }
}

async fn run_supervised_session<F>(server_id: String, status: Arc<StatusSink>, future: F)
where
    F: std::future::Future<Output = ()>,
{
    if let Err(payload) = std::panic::AssertUnwindSafe(future).catch_unwind().await {
        let panic_msg = panic_payload_message(payload);
        tracing::error!(
            server_id = %server_id,
            panic = %panic_msg,
            "IRC session task panicked; isolating failure"
        );
        status.set(
            ConnectionState::Error,
            Some(format!("IRC 会话内部异常已隔离: {panic_msg}")),
        );
    }
}
impl SessionHandle {
    pub(crate) fn spawn(
        config: ServerConfig,
        storage: SharedStorage,
        credentials: Arc<dyn SecretStore>,
        events: EventBus,
        status: Arc<StatusSink>,
        connector: Arc<dyn Connector>,
    ) -> Arc<Self> {
        let (command_tx, command_rx) = mpsc::channel(OUT_QUEUE_CAPACITY);
        let (stop_tx, stop_rx) = watch::channel(false);
        let server_id = config.id.clone();
        let task_status = Arc::clone(&status);
        let panic_server_id = server_id.clone();
        let panic_status = Arc::clone(&status);
        let task = tokio::spawn(async move {
            let fut = async move {
                let runtime = SessionRuntime::new(
                    config,
                    storage,
                    credentials,
                    events,
                    task_status,
                    connector,
                )
                .await;
                runtime.run(command_rx, stop_rx).await;
            };
            run_supervised_session(panic_server_id, panic_status, fut).await;
        });

        Arc::new(Self {
            server_id,
            status,
            commands: command_tx,
            stop: stop_tx,
            task: tokio::sync::Mutex::new(Some(task)),
        })
    }

    pub(crate) fn snapshot(&self) -> crate::models::ConnectionStatus {
        self.status.snapshot()
    }

    pub(crate) async fn send_message(&self, target: &str, text: &str) -> AppResult<()> {
        self.ensure_connected()?;
        let (reply, result) = oneshot::channel();
        self.commands
            .send(SessionCommand::SendMessage {
                target: target.to_string(),
                text: text.to_string(),
                reply,
            })
            .await
            .map_err(|_| session_closed())?;
        result.await.map_err(|_| session_closed())?
    }

    pub(crate) async fn send_raw(&self, line: &str) -> AppResult<()> {
        self.ensure_connected()?;
        if line.is_empty()
            || line
                .chars()
                .any(|character| matches!(character, '\r' | '\n' | '\0'))
        {
            return Err(AppError::invalid(
                "IRC line is empty or contains a line break",
            ));
        }
        let (reply, result) = oneshot::channel();
        self.commands
            .send(SessionCommand::SendRaw {
                line: line.to_string(),
                reply,
            })
            .await
            .map_err(|_| session_closed())?;
        result.await.map_err(|_| session_closed())?
    }

    pub(crate) async fn join(&self, channel: &str) -> AppResult<()> {
        self.ensure_connected()?;
        let (reply, result) = oneshot::channel();
        self.commands
            .send(SessionCommand::Join {
                channel: channel.to_string(),
                reply,
            })
            .await
            .map_err(|_| session_closed())?;
        result.await.map_err(|_| session_closed())?
    }

    pub(crate) async fn part(&self, channel: &str) -> AppResult<()> {
        self.ensure_connected()?;
        let (reply, result) = oneshot::channel();
        self.commands
            .send(SessionCommand::Part {
                channel: channel.to_string(),
                reply,
            })
            .await
            .map_err(|_| session_closed())?;
        result.await.map_err(|_| session_closed())?
    }

    pub(crate) async fn stop(&self) {
        let _ = self.stop.send(true);
        let _ = self.commands.send(SessionCommand::Stop).await;

        let mut task = self.task.lock().await;
        if let Some(mut handle) = task.take()
            && tokio::time::timeout(Duration::from_secs(3), &mut handle)
                .await
                .is_err()
        {
            handle.abort();
        }

        if self.status.snapshot().state != ConnectionState::Disconnected {
            self.status.set(ConnectionState::Disconnected, None);
        }
    }

    fn ensure_connected(&self) -> AppResult<()> {
        let status = self.status.snapshot();
        if status.state == ConnectionState::Connected {
            return Ok(());
        }
        Err(AppError::unavailable(format!(
            "IRC server {} is {}",
            self.server_id,
            state_label(status.state)
        )))
    }
}

const MAX_FALLBACK_NICK_ATTEMPTS: usize = 50;

/// Generates the `attempt`-th automatic fallback nickname once every
/// configured alternate is in use: `nick_`, then `nick1`, `nick2`, ...
///
/// The result is kept no longer than `max(len(nick), 9)` characters (9 is
/// the RFC 1459 minimum NICKLEN) by trimming the base, so a nick that the
/// server accepted length-wise stays acceptable. Returns `None` after
/// `MAX_FALLBACK_NICK_ATTEMPTS` so registration cannot loop forever.
fn fallback_nick(base: &str, attempt: usize) -> Option<String> {
    if attempt >= MAX_FALLBACK_NICK_ATTEMPTS {
        return None;
    }
    let base = base.trim();
    if base.is_empty() {
        return None;
    }
    let suffix = if attempt == 0 {
        "_".to_string()
    } else {
        attempt.to_string()
    };
    let base_len = base.chars().count();
    let limit = base_len.max(9);
    let keep = limit.saturating_sub(suffix.len()).min(base_len).max(1);
    let mut candidate: String = base.chars().take(keep).collect();
    candidate.push_str(&suffix);
    Some(candidate)
}

fn state_label(state: ConnectionState) -> &'static str {
    match state {
        ConnectionState::Disconnected => "disconnected",
        ConnectionState::Connecting => "connecting",
        ConnectionState::Authenticating => "authenticating",
        ConnectionState::Connected => "connected",
        ConnectionState::Reconnecting => "reconnecting",
        ConnectionState::Error => "in an error state",
    }
}

fn session_closed() -> AppError {
    AppError::unavailable("IRC session is no longer running")
}

/// Passwords for the current connection, wiped from memory when dropped.
struct Secrets {
    server_password: Option<Zeroizing<String>>,
    nick_password: Option<Zeroizing<String>>,
    sasl_password: Option<Zeroizing<String>>,
}

enum SaslState {
    Idle,
    AwaitingChallenge {
        mechanism: SaslMechanism,
        payload: Option<String>,
    },
    AwaitingResult,
}

struct PendingEcho {
    target_key: String,
    kind: MessageKind,
    content: String,
    message: ChatMessage,
    sent_at: Instant,
}

/// Outbound flood control, modelled on irssi's defaults: a burst of 5 lines,
/// then one line per `ServerConfig::send_interval_ms` (2 s by default; a
/// faster sustained rate trips Excess Flood on Libera/OFTC when pasting).
const RATE_BURST: f64 = 5.0;

struct RateLimiter {
    tokens: f64,
    last: Instant,
    lines_per_sec: f64,
}

impl RateLimiter {
    fn new(interval: Duration) -> Self {
        Self {
            tokens: RATE_BURST,
            last: Instant::now(),
            lines_per_sec: 1.0 / interval.as_secs_f64().max(0.001),
        }
    }

    fn refill(&mut self, now: Instant) {
        let elapsed = now.duration_since(self.last).as_secs_f64();
        if elapsed > 0.0 {
            self.tokens = (self.tokens + elapsed * self.lines_per_sec).min(RATE_BURST);
            self.last = now;
        }
    }

    fn try_take(&mut self, now: Instant) -> bool {
        self.refill(now);
        if self.tokens >= 1.0 {
            self.tokens -= 1.0;
            true
        } else {
            false
        }
    }

    fn next_available(&mut self, now: Instant) -> Instant {
        self.refill(now);
        if self.tokens >= 1.0 {
            now
        } else {
            now + Duration::from_secs_f64((1.0 - self.tokens) / self.lines_per_sec)
        }
    }
}

const CTCP_WINDOW: Duration = Duration::from_secs(10);
const CTCP_PER_SENDER_LIMIT: usize = 2;
const CTCP_GLOBAL_LIMIT: usize = 4;

/// Sliding-window limiter for automatic CTCP replies, per sender and
/// globally, so a CTCP flood can neither fill the send queue (starving the
/// user's own messages) nor get us killed for Excess Flood.
#[derive(Default)]
struct CtcpLimiter {
    global: VecDeque<Instant>,
    per_sender: HashMap<String, VecDeque<Instant>>,
}

impl CtcpLimiter {
    fn allow(&mut self, sender_key: &str, now: Instant) -> bool {
        let expired = |stamps: &mut VecDeque<Instant>| {
            while stamps
                .front()
                .is_some_and(|stamp| now.duration_since(*stamp) >= CTCP_WINDOW)
            {
                stamps.pop_front();
            }
        };
        expired(&mut self.global);
        self.per_sender.retain(|_, stamps| {
            expired(stamps);
            !stamps.is_empty()
        });
        if self.global.len() >= CTCP_GLOBAL_LIMIT {
            return false;
        }
        let sender = self.per_sender.entry(sender_key.to_string()).or_default();
        if sender.len() >= CTCP_PER_SENDER_LIMIT {
            return false;
        }
        sender.push_back(now);
        self.global.push_back(now);
        true
    }
}

struct ConnectionCtx {
    isupport: Isupport,
    cap: CapNegotiator,
    encoding: &'static encoding_rs::Encoding,
    secrets: Secrets,
    nick: String,
    alt_nick_index: usize,
    registered: bool,
    registered_at: Option<Instant>,
    caps_finished: bool,
    sasl: SaslState,
    sasl_attempted: bool,
    sasl_succeeded: bool,
    cap_nak_retried: bool,
    cap_ls_deadline: Option<Instant>,
    cap_req_deadline: Option<Instant>,
    sasl_deadline: Option<Instant>,
    registration_deadline: Option<Instant>,
    ping_at: Instant,
    awaiting_pong_since: Option<Instant>,
    out_queue: VecDeque<String>,
    rate: RateLimiter,
    pending_echoes: VecDeque<PendingEcho>,
    seen_msgids: HashSet<String>,
    seen_msgid_order: VecDeque<String>,
    batches: BatchRegistry,
    /// Member lists being rebuilt from RPL_NAMREPLY, keyed by conversation
    /// id; swapped in on RPL_ENDOFNAMES.
    names_staging: HashMap<String, MemberList>,
    ctcp_limiter: CtcpLimiter,
}

impl ConnectionCtx {
    fn new(
        nick: String,
        encoding: &'static encoding_rs::Encoding,
        secrets: Secrets,
        send_interval: Duration,
    ) -> Self {
        Self {
            isupport: Isupport::default(),
            cap: CapNegotiator::default(),
            encoding,
            secrets,
            nick,
            alt_nick_index: 0,
            registered: false,
            registered_at: None,
            caps_finished: false,
            sasl: SaslState::Idle,
            sasl_attempted: false,
            sasl_succeeded: false,
            cap_nak_retried: false,
            cap_ls_deadline: None,
            cap_req_deadline: None,
            sasl_deadline: None,
            registration_deadline: None,
            ping_at: Instant::now() + PING_INTERVAL,
            awaiting_pong_since: None,
            out_queue: VecDeque::new(),
            rate: RateLimiter::new(send_interval),
            pending_echoes: VecDeque::new(),
            seen_msgids: HashSet::new(),
            seen_msgid_order: VecDeque::new(),
            batches: BatchRegistry::default(),
            names_staging: HashMap::new(),
            ctcp_limiter: CtcpLimiter::default(),
        }
    }

    fn is_stable(&self) -> bool {
        self.registered_at
            .is_some_and(|at| at.elapsed() >= STABLE_CONNECTION_DURATION)
    }

    fn prune_echoes(&mut self, now: Instant) {
        self.pending_echoes
            .retain(|echo| now.duration_since(echo.sent_at) <= ECHO_WINDOW);
    }

    fn take_pending_echo(
        &mut self,
        target_key: &str,
        kind: MessageKind,
        content: &str,
        now: Instant,
    ) -> Option<ChatMessage> {
        self.prune_echoes(now);
        let index = self.pending_echoes.iter().position(|echo| {
            echo.target_key == target_key && echo.kind == kind && echo.content == content
        })?;
        self.pending_echoes.remove(index).map(|echo| echo.message)
    }

    fn remember_msgid(&mut self, msgid: &str) {
        if self.seen_msgids.insert(msgid.to_string()) {
            self.seen_msgid_order.push_back(msgid.to_string());
            while self.seen_msgid_order.len() > MAX_SEEN_MSGIDS {
                if let Some(old) = self.seen_msgid_order.pop_front() {
                    self.seen_msgids.remove(&old);
                }
            }
        }
    }

    fn next_deadline(&mut self) -> Instant {
        let now = Instant::now();
        let mut deadline = now + Duration::from_secs(1);
        if !self.out_queue.is_empty() {
            deadline = deadline.min(self.rate.next_available(now));
        }
        for option in [
            self.cap_ls_deadline,
            self.cap_req_deadline,
            self.sasl_deadline,
            self.registration_deadline,
        ]
        .into_iter()
        .flatten()
        {
            deadline = deadline.min(option);
        }
        if self.registered {
            deadline = deadline.min(self.ping_at);
            if let Some(since) = self.awaiting_pong_since {
                deadline = deadline.min(since + PONG_TIMEOUT);
            }
        }
        deadline
    }
}

enum ConnectionOutcome {
    Stopped,
    Lost { message: String, stable: bool },
    AuthFailed(String),
    Fatal(String),
}

/// Jobs on the reliable, ordered persistence path. Chat messages and the
/// conversations they reference must never be dropped, so this queue is
/// unbounded; member-list snapshots go through `PendingMembers` instead.
enum PersistJob {
    Conversation(Box<Conversation>),
    /// `announce`: emit `MessagePersisted` once written so auto-translation
    /// only starts after the row exists (an instant cache hit could otherwise
    /// try to attach its result to a message that is not stored yet).
    Message {
        message: Box<ChatMessage>,
        announce: bool,
    },
    Flush(oneshot::Sender<()>),
}

/// Latest member-list snapshot per conversation, waiting to be written.
/// Repeated updates for the same channel (JOIN/PART floods) coalesce into a
/// single `replace_members` write instead of queueing one per event.
#[derive(Default)]
struct PendingMembers {
    snapshots: std::sync::Mutex<HashMap<String, Vec<Member>>>,
    notify: tokio::sync::Notify,
}

impl PendingMembers {
    fn set(&self, conversation_id: String, members: Vec<Member>) {
        self.snapshots
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .insert(conversation_id, members);
        self.notify.notify_one();
    }

    fn take_all(&self) -> HashMap<String, Vec<Member>> {
        std::mem::take(
            &mut *self
                .snapshots
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner()),
        )
    }
}

struct SessionRuntime {
    config: ServerConfig,
    storage: SharedStorage,
    persistence: Arc<dyn SessionPersistence>,
    credentials: Arc<dyn SecretStore>,
    events: EventBus,
    status: Arc<StatusSink>,
    connector: Arc<dyn Connector>,
    conversations: HashMap<String, Conversation>,
    channel_index: HashMap<String, String>,
    dm_index: HashMap<String, String>,
    joined_channels: HashMap<String, String>,
    members: HashMap<String, MemberList>,
    persist_tx: mpsc::UnboundedSender<PersistJob>,
    pending_members: Arc<PendingMembers>,
    /// Not aborted on drop: once the runtime (and so `persist_tx`) is gone the
    /// worker drains every queued message and exits on its own.
    _persist_task: tokio::task::JoinHandle<()>,
    own_nick: String,
    backoff_attempt: u32,
    auth_failures: u32,
}

impl SessionRuntime {
    async fn new(
        config: ServerConfig,
        storage: SharedStorage,
        credentials: Arc<dyn SecretStore>,
        events: EventBus,
        status: Arc<StatusSink>,
        connector: Arc<dyn Connector>,
    ) -> Self {
        let persistence: Arc<dyn SessionPersistence> =
            Arc::new(StoragePersistence::new(Arc::clone(&storage)));
        let (persist_tx, persist_rx) = mpsc::unbounded_channel();
        let pending_members = Arc::new(PendingMembers::default());
        let persist_task = tokio::spawn(persistence_worker(
            Arc::clone(&persistence),
            events.clone(),
            persist_rx,
            Arc::clone(&pending_members),
        ));
        let own_nick = config.nick.clone();
        let mut runtime = Self {
            config,
            storage,
            persistence,
            credentials,
            events,
            status,
            connector,
            conversations: HashMap::new(),
            channel_index: HashMap::new(),
            dm_index: HashMap::new(),
            joined_channels: HashMap::new(),
            members: HashMap::new(),
            persist_tx,
            pending_members,
            _persist_task: persist_task,
            own_nick,
            backoff_attempt: 0,
            auth_failures: 0,
        };
        runtime.load_persisted_state().await;
        runtime
    }

    async fn load_persisted_state(&mut self) {
        match self.persistence.load_conversations(&self.config.id).await {
            Ok(conversations) => {
                for conversation in conversations {
                    match conversation.kind {
                        ConversationKind::Channel => {
                            self.channel_index
                                .insert(conversation.name_key.clone(), conversation.id.clone());
                            if conversation.is_joined {
                                self.joined_channels.insert(
                                    conversation.name_key.clone(),
                                    conversation.name.clone(),
                                );
                            }
                            match self.persistence.load_members(&conversation.id).await {
                                Ok(members) if !members.is_empty() => {
                                    self.members.insert(
                                        conversation.id.clone(),
                                        MemberList::from_members(members),
                                    );
                                }
                                Ok(_) => {}
                                Err(error) => {
                                    tracing::debug!(%error, conversation_id = %conversation.id, "failed to load members");
                                }
                            }
                        }
                        ConversationKind::Dm => {
                            self.dm_index
                                .insert(conversation.name_key.clone(), conversation.id.clone());
                        }
                    }
                    self.conversations
                        .insert(conversation.id.clone(), conversation);
                }
            }
            Err(error) => {
                tracing::warn!(%error, server_id = %self.config.id, "failed to load IRC conversations");
            }
        }

        merge_auto_join_channels(&mut self.joined_channels, &self.config.auto_join_channels);
    }

    async fn run(
        mut self,
        mut commands: mpsc::Receiver<SessionCommand>,
        mut stop: watch::Receiver<bool>,
    ) {
        loop {
            if *stop.borrow() {
                self.status.set(ConnectionState::Disconnected, None);
                break;
            }

            self.status.set(ConnectionState::Connecting, None);
            let secrets = match load_secrets(&self.config, &self.storage, &self.credentials).await {
                Ok(secrets) => secrets,
                Err(error) => {
                    self.status.set(ConnectionState::Error, Some(error.message));
                    break;
                }
            };
            if let Some(message) = auth_config_error(&self.config, &secrets) {
                self.status.set(ConnectionState::Error, Some(message));
                break;
            }

            let connection = tokio::select! {
                _ = wait_for_stop(&mut stop) => {
                    self.status.set(ConnectionState::Disconnected, None);
                    break;
                }
                result = establish_stream(&self.config, self.connector.as_ref()) => result,
            };
            let stream = match connection {
                Ok(stream) => stream,
                Err(error) => {
                    if !self
                        .reconnect_wait(&error.message, &mut commands, &mut stop)
                        .await
                    {
                        self.status.set(ConnectionState::Disconnected, None);
                        break;
                    }
                    continue;
                }
            };

            self.status.set(ConnectionState::Authenticating, None);
            let outcome = self
                .run_connection(stream, secrets, &mut commands, &mut stop)
                .await;
            // Membership is unknown while disconnected; NAMES rebuilds it.
            self.clear_all_members();
            match outcome {
                ConnectionOutcome::Stopped => {
                    self.status.set(ConnectionState::Disconnected, None);
                    break;
                }
                ConnectionOutcome::Fatal(message) => {
                    self.status.set(ConnectionState::Error, Some(message));
                    break;
                }
                ConnectionOutcome::AuthFailed(message) => {
                    self.auth_failures = self.auth_failures.saturating_add(1);
                    if self.auth_failures >= 3 {
                        self.status.set(ConnectionState::Error, Some(message));
                        break;
                    }
                    if !self
                        .reconnect_wait(&message, &mut commands, &mut stop)
                        .await
                    {
                        self.status.set(ConnectionState::Disconnected, None);
                        break;
                    }
                }
                ConnectionOutcome::Lost { message, stable } => {
                    if stable {
                        self.auth_failures = 0;
                        self.backoff_attempt = 0;
                    }
                    if !self
                        .reconnect_wait(&message, &mut commands, &mut stop)
                        .await
                    {
                        self.status.set(ConnectionState::Disconnected, None);
                        break;
                    }
                }
            }
        }

        self.flush_persistence().await;
    }

    async fn reconnect_wait(
        &mut self,
        message: &str,
        commands: &mut mpsc::Receiver<SessionCommand>,
        stop: &mut watch::Receiver<bool>,
    ) -> bool {
        self.status
            .set(ConnectionState::Reconnecting, Some(message.to_string()));

        let exponent = self.backoff_attempt.min(6);
        self.backoff_attempt = self.backoff_attempt.saturating_add(1);
        let base_seconds = (1u64 << exponent).min(60);
        let jitter_ms = rand::random_range(0..=(base_seconds * 200));
        let delay = Duration::from_millis(base_seconds * 1_000 + jitter_ms);
        tracing::info!(
            server_id = %self.config.id,
            delay_ms = delay.as_millis() as u64,
            "waiting before IRC reconnect"
        );
        self.wait_backoff(delay, commands, stop).await
    }

    async fn wait_backoff(
        &self,
        delay: Duration,
        commands: &mut mpsc::Receiver<SessionCommand>,
        stop: &mut watch::Receiver<bool>,
    ) -> bool {
        let sleep = tokio::time::sleep(delay);
        tokio::pin!(sleep);
        loop {
            tokio::select! {
                _ = &mut sleep => return true,
                _ = wait_for_stop(stop) => return false,
                command = commands.recv() => {
                    match command {
                        None => return false,
                        Some(SessionCommand::Stop) => return false,
                        Some(command) => reply_not_connected(command),
                    }
                }
            }
        }
    }

    async fn run_connection(
        &mut self,
        stream: BoxedStream,
        secrets: Secrets,
        commands: &mut mpsc::Receiver<SessionCommand>,
        stop: &mut watch::Receiver<bool>,
    ) -> ConnectionOutcome {
        let encoding = match encoding_for_label(&self.config.encoding) {
            Ok(encoding) => encoding,
            Err(error) => {
                return ConnectionOutcome::Fatal(format!(
                    "invalid IRC encoding {:?}: {error}",
                    self.config.encoding
                ));
            }
        };
        let codec = match IrcLineCodec::new(&self.config.encoding) {
            Ok(codec) => codec,
            Err(error) => {
                return ConnectionOutcome::Fatal(format!(
                    "invalid IRC encoding {:?}: {error}",
                    self.config.encoding
                ));
            }
        };
        let framed = Framed::new(stream, codec);
        let (mut sink, mut stream) = framed.split();
        let (line_tx, mut line_rx) = mpsc::channel(OUT_QUEUE_CAPACITY);
        let reader = tokio::spawn(async move {
            while let Some(item) = stream.next().await {
                if line_tx.send(item).await.is_err() {
                    break;
                }
            }
        });

        let mut ctx = ConnectionCtx::new(
            self.config.nick.clone(),
            encoding,
            secrets,
            Duration::from_millis(u64::from(crate::models::clamp_send_interval_ms(
                self.config.send_interval_ms,
            ))),
        );
        let outcome = self
            .connection_loop(&mut ctx, &mut sink, &mut line_rx, commands, stop)
            .await;
        reader.abort();
        outcome
    }

    async fn connection_loop(
        &mut self,
        ctx: &mut ConnectionCtx,
        sink: &mut IrcSink,
        line_rx: &mut mpsc::Receiver<Result<String, std::io::Error>>,
        commands: &mut mpsc::Receiver<SessionCommand>,
        stop: &mut watch::Receiver<bool>,
    ) -> ConnectionOutcome {
        if let Err(outcome) = self.send_initial(ctx, sink).await {
            return outcome;
        }

        loop {
            let deadline = ctx.next_deadline();
            tokio::select! {
                biased;
                _ = wait_for_stop(stop) => {
                    self.send_quit(ctx, sink).await;
                    return ConnectionOutcome::Stopped;
                }
                command = commands.recv() => {
                    match command {
                        None => {
                            self.send_quit(ctx, sink).await;
                            return ConnectionOutcome::Stopped;
                        }
                        Some(command) => {
                            if let Err(outcome) = self.handle_command(ctx, sink, command).await {
                                return outcome;
                            }
                        }
                    }
                }
                line = line_rx.recv() => {
                    match line {
                        None => {
                            return ConnectionOutcome::Lost {
                                message: "IRC server closed the connection".to_string(),
                                stable: ctx.is_stable(),
                            };
                        }
                        Some(Ok(line)) => {
                            if let Err(outcome) = self.handle_line(ctx, sink, &line).await {
                                return outcome;
                            }
                        }
                        Some(Err(error)) => {
                            return ConnectionOutcome::Lost {
                                message: format!("IRC read error: {error}"),
                                stable: ctx.is_stable(),
                            };
                        }
                    }
                }
                _ = tokio::time::sleep_until(deadline) => {
                    if let Err(outcome) = self.on_tick(ctx, sink).await {
                        return outcome;
                    }
                }
            }
        }
    }

    async fn send_initial(
        &mut self,
        ctx: &mut ConnectionCtx,
        sink: &mut IrcSink,
    ) -> Result<(), ConnectionOutcome> {
        ctx.cap.begin_ls();
        ctx.cap_ls_deadline = Some(Instant::now() + CAP_LS_TIMEOUT);
        send_immediate(sink, "CAP LS 302", false).await?;

        if let Some(password) = ctx.secrets.server_password.as_deref() {
            let line = Zeroizing::new(format!("PASS :{password}"));
            validate_outbound_line_for_encoding(ctx.encoding, &line)
                .map_err(|error| ConnectionOutcome::Fatal(error.message))?;
            send_immediate(sink, &line, false).await?;
        }

        let nick = ctx.nick.clone();
        let nick_line = format!("NICK {nick}");
        validate_outbound_line_for_encoding(ctx.encoding, &nick_line)
            .map_err(|error| ConnectionOutcome::Fatal(error.message))?;
        send_immediate(sink, &nick_line, false).await?;

        let user_line = format!(
            "USER {} 0 * :{}",
            self.config.username, self.config.realname
        );
        validate_outbound_line_for_encoding(ctx.encoding, &user_line)
            .map_err(|error| ConnectionOutcome::Fatal(error.message))?;
        send_immediate(sink, &user_line, false).await?;
        Ok(())
    }

    async fn send_quit(&self, ctx: &ConnectionCtx, sink: &mut IrcSink) {
        if ctx.registered {
            let _ = tokio::time::timeout(
                Duration::from_secs(3),
                sink.send("QUIT :Nexus IRC".to_string()),
            )
            .await;
        }
    }

    async fn on_tick(
        &mut self,
        ctx: &mut ConnectionCtx,
        sink: &mut IrcSink,
    ) -> Result<(), ConnectionOutcome> {
        self.flush_outbound(ctx, sink).await?;
        let now = Instant::now();

        if let Some(deadline) = ctx.cap_ls_deadline
            && now >= deadline
            && !ctx.registered
            && !ctx.cap.ls_complete()
        {
            ctx.cap_ls_deadline = None;
            self.finish_caps(ctx, sink).await?;
        }
        if let Some(deadline) = ctx.cap_req_deadline
            && now >= deadline
        {
            ctx.cap_req_deadline = None;
            if !ctx.registered && !ctx.sasl_attempted {
                self.finish_caps(ctx, sink).await?;
            }
        }
        if let Some(deadline) = ctx.sasl_deadline
            && now >= deadline
            && matches!(
                &ctx.sasl,
                SaslState::AwaitingChallenge { .. } | SaslState::AwaitingResult
            )
        {
            ctx.sasl_deadline = None;
            ctx.sasl = SaslState::Idle;
            self.finish_caps(ctx, sink).await?;
            return Err(ConnectionOutcome::AuthFailed(
                "SASL authentication timed out".to_string(),
            ));
        }
        if let Some(deadline) = ctx.registration_deadline
            && now >= deadline
            && !ctx.registered
        {
            return Err(ConnectionOutcome::Lost {
                message: "IRC registration timed out".to_string(),
                stable: false,
            });
        }

        if ctx.registered {
            if let Some(since) = ctx.awaiting_pong_since
                && now.duration_since(since) >= PONG_TIMEOUT
            {
                return Err(ConnectionOutcome::Lost {
                    message: "IRC PING timeout".to_string(),
                    stable: ctx.is_stable(),
                });
            }
            if now >= ctx.ping_at {
                let token = Uuid::now_v7().to_string();
                send_immediate(sink, &format!("PING :{token}"), ctx.is_stable()).await?;
                ctx.ping_at = now + PING_INTERVAL;
                ctx.awaiting_pong_since = Some(now);
            }
        }

        Ok(())
    }

    async fn flush_outbound(
        &mut self,
        ctx: &mut ConnectionCtx,
        sink: &mut IrcSink,
    ) -> Result<(), ConnectionOutcome> {
        loop {
            if ctx.out_queue.is_empty() {
                return Ok(());
            }
            if !ctx.rate.try_take(Instant::now()) {
                return Ok(());
            }
            let Some(line) = ctx.out_queue.pop_front() else {
                return Ok(());
            };
            send_immediate(sink, &line, ctx.is_stable()).await?;
        }
    }

    async fn handle_command(
        &mut self,
        ctx: &mut ConnectionCtx,
        sink: &mut IrcSink,
        command: SessionCommand,
    ) -> Result<(), ConnectionOutcome> {
        match command {
            SessionCommand::SendMessage {
                target,
                text,
                reply,
            } => {
                let result = if ctx.registered {
                    self.queue_privmsg(ctx, &target, &text)
                } else {
                    Err(AppError::unavailable("IRC session is not registered"))
                };
                let _ = reply.send(result);
                self.flush_outbound(ctx, sink).await?;
            }
            SessionCommand::SendRaw { line, reply } => {
                let verb = line.split_whitespace().next().unwrap_or("");
                if verb.eq_ignore_ascii_case("QUIT") {
                    let validation = validate_outbound_line_for_encoding(ctx.encoding, &line);
                    let valid = validation.is_ok();
                    if valid && ctx.registered {
                        let _ = send_immediate(sink, &line, false).await;
                    }
                    let _ = reply.send(validation);
                    if valid {
                        return Err(ConnectionOutcome::Stopped);
                    }
                    return Ok(());
                }
                let result = if ctx.registered {
                    validate_outbound_line_for_encoding(ctx.encoding, &line)
                        .and_then(|()| self.enqueue(ctx, line))
                } else {
                    Err(AppError::unavailable("IRC session is not registered"))
                };
                let _ = reply.send(result);
                self.flush_outbound(ctx, sink).await?;
            }
            SessionCommand::Join { channel, reply } => {
                let result = if !ctx.registered {
                    Err(AppError::unavailable("IRC session is not registered"))
                } else if !ctx.isupport.is_channel(&channel) {
                    Err(AppError::invalid("join target must be a channel"))
                } else {
                    self.enqueue(ctx, format!("JOIN {channel}"))
                };
                let _ = reply.send(result);
                self.flush_outbound(ctx, sink).await?;
            }
            SessionCommand::Part { channel, reply } => {
                let result = if !ctx.registered {
                    Err(AppError::unavailable("IRC session is not registered"))
                } else if !ctx.isupport.is_channel(&channel) {
                    Err(AppError::invalid("part target must be a channel"))
                } else {
                    self.enqueue(ctx, format!("PART {channel}"))
                };
                let _ = reply.send(result);
                self.flush_outbound(ctx, sink).await?;
            }
            SessionCommand::Stop => {
                self.send_quit(ctx, sink).await;
                return Err(ConnectionOutcome::Stopped);
            }
        }
        Ok(())
    }

    fn queue_privmsg(
        &mut self,
        ctx: &mut ConnectionCtx,
        target: &str,
        text: &str,
    ) -> AppResult<()> {
        let target = target.trim();
        if target.is_empty()
            || target.chars().any(|character| {
                character.is_whitespace() || matches!(character, '\r' | '\n' | '\0')
            })
        {
            return Err(AppError::invalid("invalid message target"));
        }

        let limit = privmsg_payload_limit(target);
        if limit == 0 {
            return Err(AppError::invalid(
                "message target leaves no room for content",
            ));
        }
        let action_body = ctcp_action(text);
        let is_action = action_body.is_some();
        let body = action_body.unwrap_or(text);
        let chunk_limit = if is_action {
            limit.saturating_sub("\u{1}ACTION \u{1}".len())
        } else {
            limit
        };
        if chunk_limit == 0 {
            return Err(AppError::invalid(
                "message target leaves no room for content",
            ));
        }
        let chunks = split_message(body, chunk_limit);
        if chunks.is_empty() {
            return Err(AppError::invalid("message text is empty"));
        }
        if ctx.out_queue.len() + chunks.len() > OUT_QUEUE_CAPACITY {
            return Err(AppError::new("irc_rate_limited", "IRC send queue is full"));
        }

        // Pre-validate every wire line against the connection's encoding and
        // byte limit BEFORE creating conversations, publishing local messages,
        // or touching out_queue so an unencodable character cannot drop the
        // connection or leave ghost messages behind.
        let mut prepared = Vec::with_capacity(chunks.len());
        for chunk in chunks {
            let wire_payload = if is_action {
                format!("\u{1}ACTION {chunk}\u{1}")
            } else {
                chunk.clone()
            };
            let line = format!("PRIVMSG {target} :{wire_payload}");
            validate_outbound_line_for_encoding(ctx.encoding, &line)?;
            prepared.push((line, chunk));
        }

        let clean_target = strip_status_prefix(&ctx.isupport, target);
        let conversation = if ctx.isupport.is_channel(clean_target) {
            let key = ctx.isupport.normalize_name(clean_target);
            let joined = self.joined_channels.contains_key(&key);
            self.ensure_channel(ctx, clean_target, joined)
        } else {
            self.ensure_dm(ctx, target)
        };
        let target_key = ctx.isupport.normalize_name(target);
        let kind = if is_action {
            MessageKind::Action
        } else {
            MessageKind::Privmsg
        };

        let total_chunks = prepared.len();
        let segment_id = (total_chunks > 1).then(|| Uuid::now_v7().to_string());
        for (index, (line, chunk)) in prepared.into_iter().enumerate() {
            let segment_msgid = segment_id
                .as_ref()
                .map(|id| format!("nexus-seg:{id}:{index}:{total_chunks}"));
            let mut message = self.build_message(
                Some(conversation.id.clone()),
                None,
                kind,
                chunk.clone(),
                None,
                now_ms(),
                segment_msgid,
                true,
                false,
            );
            message.sender = Some(self.own_nick.clone());
            message.sender_user = Some(self.config.username.clone());
            self.redact_service_secrets(&mut message);
            ctx.pending_echoes.push_back(PendingEcho {
                target_key: target_key.clone(),
                kind,
                content: chunk,
                message: message.clone(),
                sent_at: Instant::now(),
            });
            ctx.prune_echoes(Instant::now());
            self.publish_message(message);
            ctx.out_queue.push_back(line);
        }
        Ok(())
    }

    fn enqueue(&self, ctx: &mut ConnectionCtx, line: String) -> AppResult<()> {
        if ctx.out_queue.len() >= OUT_QUEUE_CAPACITY {
            return Err(AppError::new("irc_rate_limited", "IRC send queue is full"));
        }
        validate_outbound_line_for_encoding(ctx.encoding, &line)?;
        ctx.out_queue.push_back(line);
        Ok(())
    }

    async fn handle_line(
        &mut self,
        ctx: &mut ConnectionCtx,
        sink: &mut IrcSink,
        raw: &str,
    ) -> Result<(), ConnectionOutcome> {
        let message = match parse_line(raw) {
            Ok(message) => message,
            Err(error) => {
                tracing::debug!(%error, server_id = %self.config.id, "ignoring malformed IRC line");
                return Ok(());
            }
        };

        match &message.command {
            Command::PING(token, _) => {
                let line = format!("PONG :{token}");
                if validate_outbound_line_for_encoding(ctx.encoding, &line).is_ok() {
                    send_immediate(sink, &line, ctx.is_stable()).await?;
                }
            }
            Command::PONG(_, _) => {
                ctx.awaiting_pong_since = None;
            }
            Command::CAP(_, _, _, _) => {
                if let Some(frame) = cap_frame(&message.command) {
                    self.handle_cap(ctx, sink, frame).await?;
                }
            }
            Command::AUTHENTICATE(data) => {
                self.handle_authenticate(ctx, sink, data).await?;
            }
            Command::ERROR(text) => {
                return Err(ConnectionOutcome::Lost {
                    message: format!("IRC server error: {text}"),
                    stable: ctx.is_stable(),
                });
            }
            Command::PRIVMSG(target, text) => {
                self.handle_privmsg(ctx, sink, raw, &message, target, text)
                    .await?;
            }
            Command::NOTICE(target, text) => {
                self.handle_notice(ctx, raw, &message, target, text);
            }
            Command::JOIN(channel, second, third) => {
                self.handle_join(
                    ctx,
                    raw,
                    &message,
                    channel,
                    second.as_deref(),
                    third.as_deref(),
                );
            }
            Command::PART(channel, reason) => {
                self.handle_part(ctx, raw, &message, channel, reason.as_deref());
            }
            Command::QUIT(reason) => {
                self.handle_quit(ctx, raw, &message, reason.as_deref());
            }
            Command::NICK(new_nick) => {
                self.handle_nick(ctx, raw, &message, new_nick);
            }
            Command::ChannelMODE(channel, _) => {
                self.handle_mode(ctx, raw, &message, channel);
            }
            Command::TOPIC(channel, topic) => {
                self.handle_topic(ctx, raw, &message, channel, topic.clone());
            }
            Command::KICK(channel, target, reason) => {
                self.handle_kick(ctx, raw, &message, channel, target, reason.as_deref());
            }
            Command::ACCOUNT(account) => {
                self.handle_account(ctx, &message, account);
            }
            Command::AWAY(away) => {
                self.handle_away(ctx, &message, away.is_some());
            }
            Command::BATCH(reference, subcommand, _) => {
                self.handle_batch(ctx, reference, subcommand.as_ref());
            }
            Command::Response(response, args) => {
                self.handle_response(ctx, sink, raw, &message, *response, args)
                    .await?;
            }
            Command::Raw(command, args) => {
                if command.eq_ignore_ascii_case("MODE")
                    && args
                        .first()
                        .is_some_and(|target| ctx.isupport.is_channel(target))
                {
                    self.handle_mode(ctx, raw, &message, &args[0]);
                } else if command.chars().all(|character| character.is_ascii_digit()) {
                    if let Ok(code) = command.parse::<u16>()
                        && code >= 400
                    {
                        self.publish_server_error(raw, &message, code, args);
                    }
                } else {
                    tracing::debug!(
                        server_id = %self.config.id,
                        command = %command,
                        "ignoring unhandled IRC command"
                    );
                }
            }
            _ => {
                tracing::debug!(
                    server_id = %self.config.id,
                    command = ?message.command,
                    "ignoring unhandled IRC command"
                );
            }
        }
        Ok(())
    }

    async fn handle_cap(
        &mut self,
        ctx: &mut ConnectionCtx,
        sink: &mut IrcSink,
        frame: crate::irc::parser::CapFrame,
    ) -> Result<(), ConnectionOutcome> {
        match frame.subcommand {
            CapSubCommand::LS => {
                ctx.cap.receive_ls(&frame.capabilities, frame.more);
                if ctx.cap.ls_complete() && !ctx.registered {
                    ctx.cap_ls_deadline = None;
                    self.negotiate_caps(ctx, sink).await?;
                }
            }
            CapSubCommand::ACK => {
                ctx.cap.acknowledge(&frame.capabilities);
                if !ctx.cap.has_pending_request() {
                    ctx.cap_req_deadline = None;
                }
                if !ctx.registered
                    && ctx.cap.is_negotiated("sasl")
                    && self.wants_sasl()
                    && !ctx.sasl_attempted
                {
                    self.start_sasl(ctx, sink).await?;
                } else if !ctx.cap.has_pending_request() && !ctx.sasl_attempted {
                    self.finish_caps(ctx, sink).await?;
                }
            }
            CapSubCommand::NAK => {
                ctx.cap.reject(&frame.capabilities);
                let rejected_many = frame.capabilities.split_whitespace().nth(1).is_some();
                if !ctx.registered && !ctx.cap_nak_retried && rejected_many {
                    // CAP REQ is atomic: one unknown capability NAKs the whole
                    // list (including sasl). Retry each capability alone once.
                    ctx.cap_nak_retried = true;
                    let lines = ctx.cap.request_individually(&frame.capabilities);
                    if !lines.is_empty() {
                        for line in lines {
                            send_immediate(sink, &line, false).await?;
                        }
                        ctx.cap_req_deadline = Some(Instant::now() + CAP_REQ_TIMEOUT);
                        return Ok(());
                    }
                }
                if !ctx.cap.has_pending_request() {
                    ctx.cap_req_deadline = None;
                }
                if !ctx.cap.has_pending_request() && !ctx.sasl_attempted {
                    self.finish_caps(ctx, sink).await?;
                }
            }
            CapSubCommand::NEW => {
                ctx.cap.receive_new(&frame.capabilities);
                if ctx.registered {
                    self.request_new_caps(ctx, sink).await?;
                }
            }
            CapSubCommand::DEL => {
                ctx.cap.receive_del(&frame.capabilities);
            }
            CapSubCommand::END => {
                ctx.cap.mark_ended();
            }
            CapSubCommand::REQ | CapSubCommand::LIST => {}
        }
        Ok(())
    }

    async fn negotiate_caps(
        &mut self,
        ctx: &mut ConnectionCtx,
        sink: &mut IrcSink,
    ) -> Result<(), ConnectionOutcome> {
        if ctx.registered || ctx.caps_finished {
            return Ok(());
        }
        if self.wants_sasl() && !ctx.cap.supports("sasl") {
            tracing::warn!(
                server_id = %self.config.id,
                "IRC server does not offer SASL; refusing to register unauthenticated"
            );
        }
        let desired = ctx.cap.desired_capabilities(
            self.config.auth_method,
            self.has_client_cert(),
            ctx.secrets.sasl_password.is_some(),
        );
        if let Some(request) = ctx.cap.build_request(&desired) {
            send_immediate(sink, &request, false).await?;
            ctx.cap_req_deadline = Some(Instant::now() + CAP_REQ_TIMEOUT);
        } else {
            self.finish_caps(ctx, sink).await?;
        }
        Ok(())
    }

    async fn request_new_caps(
        &mut self,
        ctx: &mut ConnectionCtx,
        sink: &mut IrcSink,
    ) -> Result<(), ConnectionOutcome> {
        let desired = ctx.cap.desired_capabilities(
            self.config.auth_method,
            self.has_client_cert(),
            ctx.secrets.sasl_password.is_some(),
        );
        let missing = desired
            .into_iter()
            .filter(|capability| !ctx.cap.is_negotiated(capability))
            .filter(|capability| !(ctx.registered && capability == "sasl"))
            .collect::<Vec<_>>();
        if missing.is_empty() {
            return Ok(());
        }
        let line = format!("CAP REQ :{}", missing.join(" "));
        validate_outbound_line_for_encoding(ctx.encoding, &line)
            .map_err(|error| ConnectionOutcome::Fatal(error.message))?;
        send_immediate(sink, &line, ctx.is_stable()).await?;
        ctx.cap_req_deadline = Some(Instant::now() + CAP_REQ_TIMEOUT);
        Ok(())
    }

    async fn start_sasl(
        &mut self,
        ctx: &mut ConnectionCtx,
        sink: &mut IrcSink,
    ) -> Result<(), ConnectionOutcome> {
        if ctx.sasl_attempted || !ctx.cap.is_negotiated("sasl") {
            return Ok(());
        }
        ctx.sasl_attempted = true;
        ctx.cap_req_deadline = None;

        match self.config.auth_method {
            AuthMethod::SaslPlain => {
                let Some(password) = ctx.secrets.sasl_password.as_deref() else {
                    return Err(ConnectionOutcome::Fatal(
                        "SASL PLAIN is enabled but no password is stored".to_string(),
                    ));
                };
                let account = self
                    .config
                    .sasl_account
                    .as_deref()
                    .filter(|value| !value.trim().is_empty())
                    .unwrap_or(&ctx.nick);
                let payload = plain_payload_base64(account, password);
                send_immediate(sink, "AUTHENTICATE PLAIN", false).await?;
                ctx.sasl = SaslState::AwaitingChallenge {
                    mechanism: SaslMechanism::Plain,
                    payload: Some(payload),
                };
            }
            AuthMethod::SaslExternal => {
                send_immediate(sink, "AUTHENTICATE EXTERNAL", false).await?;
                ctx.sasl = SaslState::AwaitingChallenge {
                    mechanism: SaslMechanism::External,
                    payload: None,
                };
            }
            _ => return Ok(()),
        }
        ctx.sasl_deadline = Some(Instant::now() + SASL_TIMEOUT);
        Ok(())
    }

    async fn handle_authenticate(
        &mut self,
        ctx: &mut ConnectionCtx,
        sink: &mut IrcSink,
        data: &str,
    ) -> Result<(), ConnectionOutcome> {
        if data != "+" {
            tracing::debug!(
                server_id = %self.config.id,
                "unexpected SASL challenge; waiting for completion"
            );
            return Ok(());
        }

        let commands = match std::mem::replace(&mut ctx.sasl, SaslState::Idle) {
            SaslState::AwaitingChallenge { mechanism, payload } => match mechanism {
                SaslMechanism::Plain => authenticate_chunks(payload.as_deref().unwrap_or_default()),
                SaslMechanism::External => external_authenticate(),
            },
            state => {
                ctx.sasl = state;
                return Ok(());
            }
        };
        for command in commands {
            send_immediate(sink, &command, ctx.is_stable()).await?;
        }
        ctx.sasl = SaslState::AwaitingResult;
        ctx.sasl_deadline = Some(Instant::now() + SASL_TIMEOUT);
        Ok(())
    }

    async fn finish_caps(
        &mut self,
        ctx: &mut ConnectionCtx,
        sink: &mut IrcSink,
    ) -> Result<(), ConnectionOutcome> {
        if ctx.caps_finished {
            return Ok(());
        }
        if !ctx.registered && self.wants_sasl() && !ctx.sasl_attempted {
            // SASL is configured but never started (not offered, mechanism
            // missing, REQ NAKed, or no CAP support at all). Registering
            // anyway would silently leave the user unauthenticated.
            ctx.caps_finished = true;
            ctx.cap.mark_ended();
            ctx.cap_ls_deadline = None;
            ctx.cap_req_deadline = None;
            return Err(ConnectionOutcome::AuthFailed(format!(
                "SASL is configured but could not be used: {}",
                self.sasl_unavailable_reason(ctx)
            )));
        }
        ctx.caps_finished = true;
        ctx.cap.mark_ended();
        ctx.cap_ls_deadline = None;
        ctx.cap_req_deadline = None;
        if !ctx.registered {
            send_immediate(sink, "CAP END", false).await?;
            ctx.registration_deadline = Some(Instant::now() + REGISTRATION_TIMEOUT);
        }
        Ok(())
    }

    async fn handle_response(
        &mut self,
        ctx: &mut ConnectionCtx,
        sink: &mut IrcSink,
        raw: &str,
        message: &IrcMessage,
        response: Response,
        args: &[String],
    ) -> Result<(), ConnectionOutcome> {
        match response {
            Response::RPL_WELCOME => {
                if self.wants_sasl() && !ctx.sasl_succeeded {
                    ctx.caps_finished = true;
                    ctx.cap.mark_ended();
                    ctx.cap_ls_deadline = None;
                    ctx.cap_req_deadline = None;
                    ctx.registration_deadline = None;
                    ctx.sasl_deadline = None;
                    return Err(ConnectionOutcome::AuthFailed(format!(
                        "server completed registration without SASL authentication: {}",
                        self.sasl_unavailable_reason(ctx)
                    )));
                }
                ctx.registered = true;
                ctx.registered_at = Some(Instant::now());
                ctx.caps_finished = true;
                ctx.cap.mark_ended();
                ctx.cap_ls_deadline = None;
                ctx.cap_req_deadline = None;
                ctx.registration_deadline = None;
                ctx.sasl_deadline = None;
                if !ctx.sasl_succeeded {
                    ctx.sasl = SaslState::Idle;
                }
                if let Some(nick) = args.first().filter(|value| !value.trim().is_empty()) {
                    ctx.nick = nick.clone();
                    self.own_nick = nick.clone();
                }
                self.auth_failures = 0;
                ctx.ping_at = Instant::now() + PING_INTERVAL;
                ctx.awaiting_pong_since = None;
                self.status.set(ConnectionState::Connected, None);
                self.send_nickserv_identify(ctx, sink).await?;
                self.rejoin_channels(ctx);
            }
            Response::RPL_ISUPPORT => {
                for token in args.iter().skip(1) {
                    if !token.chars().any(|character| character.is_whitespace()) {
                        ctx.isupport.apply_token(token);
                    }
                }
                self.reindex_isupport(&ctx.isupport);
            }
            Response::RPL_NAMREPLY => {
                let channel = args
                    .iter()
                    .skip(1)
                    .find(|value| ctx.isupport.is_channel(value))
                    .or_else(|| args.get(2))
                    .cloned();
                let Some(channel) = channel else {
                    return Ok(());
                };
                let names = args.last().cloned().unwrap_or_default();
                let joined = self
                    .joined_channels
                    .contains_key(&ctx.isupport.normalize_name(&channel));
                let conversation = self.ensure_channel(ctx, &channel, joined);
                // The first 353 of a reply starts a fresh list; it replaces the
                // current one on 366 so departed users don't linger.
                let list = ctx
                    .names_staging
                    .entry(conversation.id.clone())
                    .or_default();
                for token in names.split_whitespace() {
                    if let Some(member) = MemberList::parse_names_token(token, &ctx.isupport) {
                        list.upsert(member);
                    }
                }
            }
            Response::RPL_ENDOFNAMES => {
                let channel = args
                    .iter()
                    .skip(1)
                    .find(|value| ctx.isupport.is_channel(value))
                    .or_else(|| args.get(1))
                    .cloned();
                if let Some(channel) = channel {
                    let joined = self
                        .joined_channels
                        .contains_key(&ctx.isupport.normalize_name(&channel));
                    let conversation = self.ensure_channel(ctx, &channel, joined);
                    match ctx.names_staging.remove(&conversation.id) {
                        Some(mut fresh) => {
                            if let Some(previous) = self.members.get(&conversation.id) {
                                fresh.carry_over_metadata(previous);
                            }
                            self.members.insert(conversation.id.clone(), fresh);
                        }
                        None => {
                            self.members.entry(conversation.id.clone()).or_default();
                        }
                    }
                    self.publish_members(&conversation);
                }
            }
            Response::RPL_TOPIC => {
                if let (Some(channel), Some(topic)) = (args.get(1), args.get(2)) {
                    self.set_topic(ctx, channel, Some(topic.clone()));
                }
            }
            Response::RPL_NOTOPIC => {
                if let Some(channel) = args.get(1) {
                    self.set_topic(ctx, channel, None);
                }
            }
            Response::ERR_NICKNAMEINUSE
            | Response::ERR_ERRONEOUSNICKNAME
            | Response::ERR_UNAVAILRESOURCE => {
                if ctx.registered {
                    // A user-initiated NICK was rejected. We keep our current
                    // nick (the server never confirmed a change) and just
                    // surface the error instead of tearing down the session.
                    self.publish_server_error(raw, message, response as u16, args);
                } else {
                    self.try_alternate_nick(ctx, sink).await?;
                }
            }
            Response::ERR_NONICKNAMEGIVEN => {
                return Err(ConnectionOutcome::Fatal(
                    "IRC server rejected the nickname request".to_string(),
                ));
            }
            Response::ERR_PASSWDMISMATCH => {
                return Err(ConnectionOutcome::Fatal(
                    "IRC server rejected the server password".to_string(),
                ));
            }
            Response::ERR_YOUREBANNEDCREEP => {
                return Err(ConnectionOutcome::Fatal(
                    "This client is banned from the IRC server".to_string(),
                ));
            }
            Response::RPL_SASLSUCCESS => {
                ctx.sasl_succeeded = true;
                ctx.sasl = SaslState::Idle;
                ctx.sasl_deadline = None;
                self.finish_caps(ctx, sink).await?;
            }
            Response::ERR_SASLALREADY => {
                ctx.sasl_succeeded = true;
                ctx.sasl = SaslState::Idle;
                ctx.sasl_deadline = None;
                self.finish_caps(ctx, sink).await?;
            }
            Response::ERR_SASLFAIL | Response::ERR_SASLTOOLONG | Response::ERR_SASLABORT => {
                let text = args
                    .last()
                    .cloned()
                    .unwrap_or_else(|| "SASL authentication failed".to_string());
                ctx.sasl = SaslState::Idle;
                ctx.sasl_deadline = None;
                self.finish_caps(ctx, sink).await?;
                return Err(ConnectionOutcome::AuthFailed(text));
            }
            Response::ERR_NICKLOCKED => {
                return Err(ConnectionOutcome::AuthFailed(
                    "The server requires a nick assigned by SASL".to_string(),
                ));
            }
            Response::RPL_SASLMECHS => {
                tracing::debug!(
                    server_id = %self.config.id,
                    mechanisms = args.last().map(String::as_str).unwrap_or_default(),
                    "server reported SASL mechanisms"
                );
            }
            Response::ERR_UNKNOWNCOMMAND => {
                if args
                    .get(1)
                    .is_some_and(|value| value.eq_ignore_ascii_case("CAP"))
                {
                    ctx.caps_finished = true;
                    ctx.cap.mark_ended();
                    ctx.cap_ls_deadline = None;
                    ctx.cap_req_deadline = None;
                    if !ctx.registered && self.wants_sasl() && !ctx.sasl_attempted {
                        return Err(ConnectionOutcome::AuthFailed(
                            "SASL is configured but the server does not support CAP".to_string(),
                        ));
                    }
                    if !ctx.registered {
                        ctx.registration_deadline = Some(Instant::now() + REGISTRATION_TIMEOUT);
                    }
                } else {
                    self.publish_server_error(raw, message, response as u16, args);
                }
            }
            other if matches!(other as u16, 730..=733 | 760..=769 | 900 | 901) => {}
            other if other.is_error() => {
                self.publish_server_error(raw, message, other as u16, args);
            }
            // Channel metadata already reflected in the conversation.
            other if matches!(other as u16, 328 | 329 | 333) => {}
            other => {
                // MOTD, LUSERS, WHOIS, LIST and every other informational
                // numeric goes to the server buffer instead of being dropped.
                self.publish_server_info(raw, message, other as u16, args);
            }
        }
        Ok(())
    }

    async fn try_alternate_nick(
        &mut self,
        ctx: &mut ConnectionCtx,
        sink: &mut IrcSink,
    ) -> Result<(), ConnectionOutcome> {
        loop {
            let index = ctx.alt_nick_index;
            let candidate = match self.config.alt_nicks.get(index).cloned() {
                Some(candidate) => candidate,
                None => {
                    // Configured alternates exhausted: generate nick_, nick1, ...
                    let attempt = index - self.config.alt_nicks.len();
                    match fallback_nick(&self.config.nick, attempt) {
                        Some(candidate) => candidate,
                        None => {
                            return Err(ConnectionOutcome::Fatal(
                                "All configured nicknames are in use".to_string(),
                            ));
                        }
                    }
                }
            };
            ctx.alt_nick_index = ctx.alt_nick_index.saturating_add(1);
            if candidate.trim().is_empty()
                || candidate.chars().any(|character| {
                    character.is_whitespace() || matches!(character, '\r' | '\n' | '\0')
                })
            {
                continue;
            }
            // Only reached before registration; RPL_WELCOME confirms the nick.
            ctx.nick = candidate.clone();
            self.own_nick = candidate.clone();
            let line = format!("NICK {candidate}");
            send_immediate(sink, &line, ctx.is_stable()).await?;
            return Ok(());
        }
    }

    async fn send_nickserv_identify(
        &mut self,
        ctx: &mut ConnectionCtx,
        sink: &mut IrcSink,
    ) -> Result<(), ConnectionOutcome> {
        let should_identify = !ctx.sasl_succeeded
            && ctx.secrets.nick_password.is_some()
            && (self.config.auth_method == AuthMethod::NickServ || !ctx.sasl_attempted);
        if !should_identify {
            return Ok(());
        }
        let Some(password) = ctx.secrets.nick_password.as_deref() else {
            return Ok(());
        };
        let line = Zeroizing::new(format!("PRIVMSG NickServ :IDENTIFY {password}"));
        validate_outbound_line_for_encoding(ctx.encoding, &line).map_err(|_| {
            ConnectionOutcome::Fatal("NickServ password contains an invalid character".to_string())
        })?;
        send_immediate(sink, &line, ctx.is_stable()).await?;
        Ok(())
    }

    fn rejoin_channels(&mut self, ctx: &mut ConnectionCtx) {
        let channels = self.joined_channels.values().cloned().collect::<Vec<_>>();
        for channel in channels {
            if let Err(error) = self.enqueue(ctx, format!("JOIN {channel}")) {
                tracing::warn!(%error, server_id = %self.config.id, "failed to queue channel rejoin");
            }
        }
    }

    async fn handle_privmsg(
        &mut self,
        ctx: &mut ConnectionCtx,
        _sink: &mut IrcSink,
        raw: &str,
        message: &IrcMessage,
        target: &str,
        text: &str,
    ) -> Result<(), ConnectionOutcome> {
        let sender = sender_info(message);
        let tags = TagMap::from_message(message);
        let sender_nick = sender.as_ref().map(|sender| sender.nick);
        let is_own = sender_nick.is_some_and(|nick| {
            ctx.isupport.normalize_name(nick) == ctx.isupport.normalize_name(&ctx.nick)
        });
        let target_key = ctx.isupport.normalize_name(target);

        if let Some(msgid) = tags.msgid()
            && ctx.seen_msgids.contains(msgid)
        {
            return Ok(());
        }

        let is_history = tags
            .batch()
            .is_some_and(|reference| ctx.batches.is_chathistory(reference));

        let (kind, content) = if let Some(action) = ctcp_action(text) {
            (MessageKind::Action, action.to_string())
        } else if let Some(ctcp) = parse_ctcp(text) {
            if !is_own && !is_history {
                self.handle_ctcp(ctx, sender_nick, ctcp.command, ctcp.arguments);
            }
            (MessageKind::Ctcp, ctcp.command.to_string())
        } else {
            (MessageKind::Privmsg, text.to_string())
        };

        if is_own {
            // Match the echo against our locally shown copy by target+kind+content
            // first: servers may negotiate echo-message without message-tags
            // or omit msgid, and the echo must still not show up twice.
            if let Some(mut pending) =
                ctx.take_pending_echo(&target_key, kind, &content, Instant::now())
            {
                if let Some(msgid) = tags.msgid() {
                    pending.server_msgid = Some(msgid.to_string());
                    pending.raw_line = Some(raw.to_string());
                    self.redact_service_secrets(&mut pending);
                    self.persist(PersistJob::Message {
                        message: Box::new(pending),
                        announce: false,
                    });
                    ctx.remember_msgid(msgid);
                }
                return Ok(());
            }
        }

        let conversation = self.conversation_for_target(ctx, target, sender_nick);
        if let (Some(account), Some(conversation)) = (tags.account(), conversation.as_ref()) {
            self.update_member_account(ctx, Some(conversation.id.as_str()), sender_nick, account);
        }
        let timestamp = tags.time_ms().unwrap_or_else(now_ms);
        let server_msgid = tags.msgid().map(str::to_string);
        let chat_message = self.build_message(
            conversation
                .as_ref()
                .map(|conversation| conversation.id.clone()),
            sender.as_ref(),
            kind,
            content,
            Some(raw.to_string()),
            timestamp,
            server_msgid.clone(),
            is_own,
            is_history,
        );
        if let Some(msgid) = server_msgid {
            ctx.remember_msgid(&msgid);
        }
        self.publish_message(chat_message);
        Ok(())
    }

    fn handle_ctcp(
        &self,
        ctx: &mut ConnectionCtx,
        sender_nick: Option<&str>,
        command: &str,
        arguments: Option<&str>,
    ) {
        let Some(nick) = sender_nick else {
            return;
        };
        let reply = if command.eq_ignore_ascii_case("VERSION") {
            Some(format!("NOTICE {nick} :\u{1}VERSION Nexus IRC 0.1.0\u{1}"))
        } else if command.eq_ignore_ascii_case("TIME") {
            Some(format!(
                "NOTICE {nick} :\u{1}TIME {}\u{1}",
                jiff::Timestamp::now()
            ))
        } else if command.eq_ignore_ascii_case("PING") {
            Some(format!(
                "NOTICE {nick} :\u{1}PING {}\u{1}",
                arguments.unwrap_or_default()
            ))
        } else {
            None
        };
        if let Some(reply) = reply {
            let sender_key = ctx.isupport.normalize_name(nick);
            if !ctx.ctcp_limiter.allow(&sender_key, Instant::now()) {
                tracing::debug!(%nick, command, "CTCP reply rate-limited");
                return;
            }
            if validate_outbound_line_for_encoding(ctx.encoding, &reply).is_ok()
                && let Err(error) = self.enqueue(ctx, reply)
            {
                tracing::debug!(%error, "failed to queue CTCP reply");
            }
        }
    }

    fn handle_notice(
        &mut self,
        ctx: &ConnectionCtx,
        raw: &str,
        message: &IrcMessage,
        target: &str,
        text: &str,
    ) {
        let sender = sender_info(message);
        let sender_nick = sender.as_ref().map(|sender| sender.nick);
        let tags = TagMap::from_message(message);
        let is_own = sender_nick.is_some_and(|nick| {
            ctx.isupport.normalize_name(nick) == ctx.isupport.normalize_name(&ctx.nick)
        });
        let to_channel = ctx
            .isupport
            .is_channel(strip_status_prefix(&ctx.isupport, target));
        let to_us = ctx.isupport.normalize_name(target) == ctx.isupport.normalize_name(&ctx.nick);
        // Server notices (no nick prefix) and notices addressed to `*`/`AUTH`
        // or anything other than us (e.g. before registration) belong to the
        // server buffer, not to a private conversation named after the target.
        let conversation = if !to_channel && (sender_nick.is_none() || (!is_own && !to_us)) {
            None
        } else {
            self.conversation_for_target(ctx, target, sender_nick)
        };
        let is_history = tags
            .batch()
            .is_some_and(|reference| ctx.batches.is_chathistory(reference));
        let content = parse_ctcp(text)
            .map(ctcp_reply_text)
            .unwrap_or_else(|| text.to_string());
        let chat_message = self.build_message(
            conversation.map(|conversation| conversation.id),
            sender.as_ref(),
            MessageKind::Notice,
            content,
            Some(raw.to_string()),
            tags.time_ms().unwrap_or_else(now_ms),
            tags.msgid().map(str::to_string),
            is_own,
            is_history,
        );
        self.publish_message(chat_message);
    }

    fn handle_join(
        &mut self,
        ctx: &mut ConnectionCtx,
        raw: &str,
        message: &IrcMessage,
        channel: &str,
        second: Option<&str>,
        third: Option<&str>,
    ) {
        let sender = sender_info(message);
        let Some(sender) = sender else {
            return;
        };
        let tags = TagMap::from_message(message);
        let nick_key = ctx.isupport.normalize_name(sender.nick);
        let is_self = nick_key == ctx.isupport.normalize_name(&ctx.nick);
        let account = third
            .and(second)
            .filter(|value| !value.is_empty() && *value != "*")
            .map(str::to_string);

        let joined = is_self
            || self
                .joined_channels
                .contains_key(&ctx.isupport.normalize_name(channel));
        let conversation = self.ensure_channel(ctx, channel, joined);
        if is_self {
            self.joined_channels
                .insert(ctx.isupport.normalize_name(channel), channel.to_string());
            self.ensure_channel(ctx, channel, true);
            // Start from an empty list; the NAMES reply that follows fills it.
            self.members
                .insert(conversation.id.clone(), MemberList::default());
            if ctx.cap.is_negotiated("chathistory") || ctx.cap.is_negotiated("draft/chathistory") {
                let history_cmd = format!("CHATHISTORY LATEST {channel} * 50");
                if validate_outbound_line_for_encoding(ctx.encoding, &history_cmd).is_ok()
                    && let Err(error) = self.enqueue(ctx, history_cmd)
                {
                    tracing::debug!(%error, channel, "failed to request CHATHISTORY");
                }
            }
        }

        let prefix = self
            .members
            .get(&conversation.id)
            .and_then(|list| list.get(&nick_key))
            .map(|member| member.prefix.clone())
            .unwrap_or_default();
        let member = Member {
            nick: sender.nick.to_string(),
            nick_key: nick_key.clone(),
            prefix,
            account: account.clone(),
            away: None,
        };
        self.members
            .entry(conversation.id.clone())
            .or_default()
            .upsert(member.clone());
        if is_self {
            self.publish_members(&conversation);
        } else {
            self.publish_member_delta(&conversation, vec![member], Vec::new());
        }

        let content = account
            .as_deref()
            .map(|account| format!("joined as {account}"))
            .unwrap_or_else(|| "joined".to_string());
        let chat_message = self.build_message(
            Some(conversation.id),
            Some(&sender),
            MessageKind::Join,
            content,
            Some(raw.to_string()),
            tags.time_ms().unwrap_or_else(now_ms),
            tags.msgid().map(str::to_string),
            is_self,
            false,
        );
        self.publish_message(chat_message);
    }

    fn handle_part(
        &mut self,
        ctx: &mut ConnectionCtx,
        raw: &str,
        message: &IrcMessage,
        channel: &str,
        reason: Option<&str>,
    ) {
        let Some(sender) = sender_info(message) else {
            return;
        };
        let tags = TagMap::from_message(message);
        let nick_key = ctx.isupport.normalize_name(sender.nick);
        let is_self = nick_key == ctx.isupport.normalize_name(&ctx.nick);
        let conversation = match self.find_channel(ctx, channel) {
            Some(conversation) => conversation,
            None => self.ensure_channel(ctx, channel, false),
        };

        if is_self {
            self.joined_channels
                .remove(&ctx.isupport.normalize_name(channel));
            self.ensure_channel(ctx, channel, false);
            self.members
                .insert(conversation.id.clone(), MemberList::default());
        }
        if let Some(list) = self.members.get_mut(&conversation.id) {
            list.remove(&nick_key);
        }
        if is_self {
            self.publish_members(&conversation);
        } else {
            self.publish_member_delta(&conversation, Vec::new(), vec![nick_key.clone()]);
        }

        let chat_message = self.build_message(
            Some(conversation.id),
            Some(&sender),
            MessageKind::Part,
            reason.unwrap_or("left").to_string(),
            Some(raw.to_string()),
            tags.time_ms().unwrap_or_else(now_ms),
            tags.msgid().map(str::to_string),
            is_self,
            false,
        );
        self.publish_message(chat_message);
    }

    fn handle_quit(
        &mut self,
        ctx: &mut ConnectionCtx,
        raw: &str,
        message: &IrcMessage,
        reason: Option<&str>,
    ) {
        let Some(sender) = sender_info(message) else {
            return;
        };
        let tags = TagMap::from_message(message);
        let nick_key = ctx.isupport.normalize_name(sender.nick);
        let is_self = nick_key == ctx.isupport.normalize_name(&ctx.nick);
        let conversation_ids = self
            .conversations
            .values()
            .filter(|conversation| conversation.kind == ConversationKind::Channel)
            .filter(|conversation| {
                self.members
                    .get(&conversation.id)
                    .and_then(|list| list.get(&nick_key))
                    .is_some()
            })
            .map(|conversation| conversation.id.clone())
            .collect::<Vec<_>>();

        if is_self {
            self.joined_channels.clear();
        }

        for conversation_id in conversation_ids {
            let Some(conversation) = self.conversations.get(&conversation_id).cloned() else {
                continue;
            };
            if let Some(list) = self.members.get_mut(&conversation_id) {
                list.remove(&nick_key);
            }
            if is_self {
                self.ensure_channel(ctx, &conversation.name, false);
            }
            self.publish_member_delta(&conversation, Vec::new(), vec![nick_key.clone()]);
            let chat_message = self.build_message(
                Some(conversation_id),
                Some(&sender),
                MessageKind::Quit,
                reason.unwrap_or("quit").to_string(),
                Some(raw.to_string()),
                tags.time_ms().unwrap_or_else(now_ms),
                tags.msgid().map(str::to_string),
                is_self,
                false,
            );
            self.publish_message(chat_message);
        }
    }

    fn handle_nick(
        &mut self,
        ctx: &mut ConnectionCtx,
        raw: &str,
        message: &IrcMessage,
        new_nick: &str,
    ) {
        let Some(sender) = sender_info(message) else {
            return;
        };
        let tags = TagMap::from_message(message);
        let old_key = ctx.isupport.normalize_name(sender.nick);
        let new_key = ctx.isupport.normalize_name(new_nick);
        let is_self = old_key == ctx.isupport.normalize_name(&ctx.nick);
        if is_self {
            ctx.nick = new_nick.to_string();
            self.own_nick = new_nick.to_string();
        }

        let conversation_ids = self
            .conversations
            .values()
            .filter(|conversation| conversation.kind == ConversationKind::Channel)
            .filter(|conversation| {
                self.members
                    .get(&conversation.id)
                    .and_then(|list| list.get(&old_key))
                    .is_some()
            })
            .map(|conversation| conversation.id.clone())
            .collect::<Vec<_>>();

        for conversation_id in conversation_ids {
            let Some(conversation) = self.conversations.get(&conversation_id).cloned() else {
                continue;
            };
            let mut renamed = None;
            if let Some(list) = self.members.get_mut(&conversation_id)
                && let Some(mut member) = list.remove(&old_key)
            {
                member.nick = new_nick.to_string();
                member.nick_key = new_key.clone();
                list.upsert(member.clone());
                renamed = Some(member);
            }
            if let Some(member) = renamed {
                // Same key on a case-only rename: the upsert replaces it.
                let removed = if old_key == new_key {
                    Vec::new()
                } else {
                    vec![old_key.clone()]
                };
                self.publish_member_delta(&conversation, vec![member], removed);
            }
            let chat_message = self.build_message(
                Some(conversation_id),
                Some(&sender),
                MessageKind::Nick,
                new_nick.to_string(),
                Some(raw.to_string()),
                tags.time_ms().unwrap_or_else(now_ms),
                tags.msgid().map(str::to_string),
                is_self,
                false,
            );
            self.publish_message(chat_message);
        }

        if let Some(conversation_id) = self.dm_index.remove(&old_key) {
            let updated = if let Some(conversation) = self.conversations.get_mut(&conversation_id) {
                conversation.name = new_nick.to_string();
                conversation.name_key = new_key.clone();
                Some(conversation.clone())
            } else {
                None
            };
            if let Some(conversation) = updated {
                self.dm_index.insert(new_key, conversation_id);
                // The persistence worker emits the stored row (with current
                // user settings) once the protocol fields are saved.
                self.persist(PersistJob::Conversation(Box::new(conversation)));
            }
        }
    }

    fn handle_mode(
        &mut self,
        ctx: &mut ConnectionCtx,
        raw: &str,
        message: &IrcMessage,
        channel: &str,
    ) {
        let Some(sender) = sender_info(message) else {
            return;
        };
        let tags = TagMap::from_message(message);
        let Some(conversation) = self.find_channel(ctx, channel) else {
            return;
        };
        let params = raw_command_params(raw);
        let modes = if params.len() > 1 {
            ctx.isupport.parse_channel_modes(&params[1..])
        } else {
            Vec::new()
        };
        if modes.is_empty() {
            return;
        }
        let is_own =
            ctx.isupport.normalize_name(sender.nick) == ctx.isupport.normalize_name(&ctx.nick);
        let mut descriptions = Vec::new();
        let changed = {
            let list = self.members.entry(conversation.id.clone()).or_default();
            let mut changed: Vec<Member> = Vec::new();
            for mode in modes {
                if ctx.isupport.prefix_for_mode(mode.mode).is_some()
                    && let Some(nick) = mode.argument.as_deref()
                    && let Some(member) =
                        list.apply_mode(&ctx.isupport, nick, mode.mode, mode.adding)
                {
                    let member = member.clone();
                    changed.retain(|existing| existing.nick_key != member.nick_key);
                    changed.push(member);
                }
                descriptions.push(format!(
                    "{}{}{}",
                    if mode.adding { "+" } else { "-" },
                    mode.mode,
                    mode.argument
                        .as_deref()
                        .map(|argument| format!(" {argument}"))
                        .unwrap_or_default()
                ));
            }
            changed
        };

        if !changed.is_empty() {
            self.publish_member_delta(&conversation, changed, Vec::new());
        }
        let chat_message = self.build_message(
            Some(conversation.id),
            Some(&sender),
            MessageKind::Mode,
            descriptions.join(" "),
            Some(raw.to_string()),
            tags.time_ms().unwrap_or_else(now_ms),
            tags.msgid().map(str::to_string),
            is_own,
            false,
        );
        self.publish_message(chat_message);
    }

    fn handle_topic(
        &mut self,
        ctx: &mut ConnectionCtx,
        raw: &str,
        message: &IrcMessage,
        channel: &str,
        topic: Option<String>,
    ) {
        let Some(sender) = sender_info(message) else {
            return;
        };
        let tags = TagMap::from_message(message);
        let Some(conversation) = self.set_topic(ctx, channel, topic.clone()) else {
            return;
        };
        let is_own =
            ctx.isupport.normalize_name(sender.nick) == ctx.isupport.normalize_name(&ctx.nick);
        let chat_message = self.build_message(
            Some(conversation.id),
            Some(&sender),
            MessageKind::Topic,
            topic.unwrap_or_default(),
            Some(raw.to_string()),
            tags.time_ms().unwrap_or_else(now_ms),
            tags.msgid().map(str::to_string),
            is_own,
            false,
        );
        self.publish_message(chat_message);
    }

    fn handle_kick(
        &mut self,
        ctx: &mut ConnectionCtx,
        raw: &str,
        message: &IrcMessage,
        channel: &str,
        target: &str,
        reason: Option<&str>,
    ) {
        let Some(sender) = sender_info(message) else {
            return;
        };
        let tags = TagMap::from_message(message);
        let Some(conversation) = self.find_channel(ctx, channel) else {
            return;
        };
        let target_key = ctx.isupport.normalize_name(target);
        if let Some(list) = self.members.get_mut(&conversation.id) {
            list.remove(&target_key);
        }
        let is_self = target_key == ctx.isupport.normalize_name(&ctx.nick);
        if is_self {
            self.joined_channels
                .remove(&ctx.isupport.normalize_name(channel));
            self.ensure_channel(ctx, channel, false);
            self.members
                .insert(conversation.id.clone(), MemberList::default());
            self.publish_members(&conversation);
        } else {
            self.publish_member_delta(&conversation, Vec::new(), vec![target_key.clone()]);
        }
        let content = reason
            .map(|reason| format!("{target} ({reason})"))
            .unwrap_or_else(|| target.to_string());
        let chat_message = self.build_message(
            Some(conversation.id),
            Some(&sender),
            MessageKind::Kick,
            content,
            Some(raw.to_string()),
            tags.time_ms().unwrap_or_else(now_ms),
            tags.msgid().map(str::to_string),
            is_self,
            false,
        );
        self.publish_message(chat_message);
    }

    fn handle_account(&mut self, ctx: &ConnectionCtx, message: &IrcMessage, account: &str) {
        let Some(sender) = sender_info(message) else {
            return;
        };
        let account = if account == "*" {
            None
        } else {
            Some(account.to_string())
        };
        self.update_member_account(
            ctx,
            None,
            Some(sender.nick),
            account.as_deref().unwrap_or(""),
        );
    }

    fn handle_away(&mut self, ctx: &ConnectionCtx, message: &IrcMessage, away: bool) {
        let Some(sender) = sender_info(message) else {
            return;
        };
        let nick_key = ctx.isupport.normalize_name(sender.nick);
        let conversation_ids = self
            .conversations
            .values()
            .filter(|conversation| conversation.kind == ConversationKind::Channel)
            .filter(|conversation| {
                self.members
                    .get(&conversation.id)
                    .and_then(|list| list.get(&nick_key))
                    .is_some()
            })
            .map(|conversation| conversation.id.clone())
            .collect::<Vec<_>>();
        for conversation_id in conversation_ids {
            let mut updated = None;
            if let Some(list) = self.members.get_mut(&conversation_id)
                && let Some(mut member) = list.get(&nick_key).cloned()
                && member.away != Some(away)
            {
                member.away = Some(away);
                list.upsert(member.clone());
                updated = Some(member);
            }
            if let (Some(member), Some(conversation)) =
                (updated, self.conversations.get(&conversation_id).cloned())
            {
                self.publish_member_delta(&conversation, vec![member], Vec::new());
            }
        }
    }

    fn handle_batch(
        &self,
        ctx: &mut ConnectionCtx,
        reference: &str,
        subcommand: Option<&BatchSubCommand>,
    ) {
        if let Some(reference) = reference.strip_prefix('+') {
            let kind = subcommand.map(BatchSubCommand::to_str).unwrap_or("");
            ctx.batches.begin(reference, kind);
        } else if let Some(reference) = reference.strip_prefix('-') {
            ctx.batches.end(reference);
        }
    }

    fn publish_server_info(&self, raw: &str, message: &IrcMessage, code: u16, args: &[String]) {
        let tags = TagMap::from_message(message);
        let chat_message = self.build_message(
            None,
            None,
            MessageKind::Server,
            server_info_text(code, args),
            Some(raw.to_string()),
            tags.time_ms().unwrap_or_else(now_ms),
            tags.msgid().map(str::to_string),
            false,
            false,
        );
        self.publish_message(chat_message);
    }

    fn publish_server_error(&self, raw: &str, message: &IrcMessage, code: u16, args: &[String]) {
        let tags = TagMap::from_message(message);
        let content = format!("{code:03} {}", args.join(" "));
        let chat_message = self.build_message(
            None,
            None,
            MessageKind::Error,
            content,
            Some(raw.to_string()),
            tags.time_ms().unwrap_or_else(now_ms),
            tags.msgid().map(str::to_string),
            false,
            false,
        );
        self.publish_message(chat_message);
    }

    fn set_topic(
        &mut self,
        ctx: &ConnectionCtx,
        channel: &str,
        topic: Option<String>,
    ) -> Option<Conversation> {
        let joined = self
            .joined_channels
            .contains_key(&ctx.isupport.normalize_name(channel));
        let mut conversation = self.ensure_channel(ctx, channel, joined);
        if conversation.topic == topic {
            return Some(conversation);
        }
        conversation.topic = topic;
        self.conversations
            .insert(conversation.id.clone(), conversation.clone());
        self.persist(PersistJob::Conversation(Box::new(conversation.clone())));
        Some(conversation)
    }

    fn conversation_for_target(
        &mut self,
        ctx: &ConnectionCtx,
        target: &str,
        sender_nick: Option<&str>,
    ) -> Option<Conversation> {
        let target = strip_status_prefix(&ctx.isupport, target);
        if ctx.isupport.is_channel(target) {
            let joined = self
                .joined_channels
                .contains_key(&ctx.isupport.normalize_name(target));
            return Some(self.ensure_channel(ctx, target, joined));
        }
        if ctx.isupport.normalize_name(target) == ctx.isupport.normalize_name(&ctx.nick) {
            return sender_nick.map(|nick| self.ensure_dm(ctx, nick));
        }
        Some(self.ensure_dm(ctx, target))
    }

    fn ensure_channel(&mut self, ctx: &ConnectionCtx, name: &str, joined: bool) -> Conversation {
        let key = ctx.isupport.normalize_name(name);
        if let Some(conversation_id) = self.channel_index.get(&key).cloned()
            && let Some(conversation) = self.conversations.get_mut(&conversation_id)
        {
            let mut changed = false;
            if conversation.name != name {
                conversation.name = name.to_string();
                changed = true;
            }
            if conversation.name_key != key {
                conversation.name_key = key;
                changed = true;
            }
            if conversation.is_joined != joined {
                conversation.is_joined = joined;
                changed = true;
            }
            let conversation = conversation.clone();
            if changed {
                self.persist(PersistJob::Conversation(Box::new(conversation.clone())));
            }
            return conversation;
        }

        let conversation = Conversation {
            id: Uuid::now_v7().to_string(),
            server_id: self.config.id.clone(),
            kind: ConversationKind::Channel,
            name: name.to_string(),
            name_key: key.clone(),
            topic: None,
            is_joined: joined,
            is_favorite: false,
            sort_order: 0,
            unread_count: 0,
            mention_count: 0,
            translation_enabled: false,
            target_lang: None,
            display_mode: DisplayMode::Bilingual,
            provider_id: None,
            context_enabled: false,
        };
        self.channel_index.insert(key, conversation.id.clone());
        self.conversations
            .insert(conversation.id.clone(), conversation.clone());
        self.persist(PersistJob::Conversation(Box::new(conversation.clone())));
        self.events.emit(AppEvent::ConversationUpdated {
            conversation: conversation.clone(),
        });
        conversation
    }

    fn ensure_dm(&mut self, ctx: &ConnectionCtx, peer: &str) -> Conversation {
        let key = ctx.isupport.normalize_name(peer);
        if let Some(conversation_id) = self.dm_index.get(&key).cloned()
            && let Some(conversation) = self.conversations.get_mut(&conversation_id)
        {
            let mut changed = false;
            if conversation.name != peer {
                conversation.name = peer.to_string();
                changed = true;
            }
            if conversation.name_key != key {
                conversation.name_key = key;
                changed = true;
            }
            let conversation = conversation.clone();
            if changed {
                self.persist(PersistJob::Conversation(Box::new(conversation.clone())));
            }
            return conversation;
        }

        let conversation = Conversation {
            id: Uuid::now_v7().to_string(),
            server_id: self.config.id.clone(),
            kind: ConversationKind::Dm,
            name: peer.to_string(),
            name_key: key.clone(),
            topic: None,
            is_joined: true,
            is_favorite: false,
            sort_order: 0,
            unread_count: 0,
            mention_count: 0,
            translation_enabled: false,
            target_lang: None,
            display_mode: DisplayMode::Bilingual,
            provider_id: None,
            context_enabled: false,
        };
        self.dm_index.insert(key, conversation.id.clone());
        self.conversations
            .insert(conversation.id.clone(), conversation.clone());
        self.persist(PersistJob::Conversation(Box::new(conversation.clone())));
        self.events.emit(AppEvent::ConversationUpdated {
            conversation: conversation.clone(),
        });
        conversation
    }

    fn find_channel(&self, ctx: &ConnectionCtx, name: &str) -> Option<Conversation> {
        self.channel_index
            .get(&ctx.isupport.normalize_name(name))
            .and_then(|conversation_id| self.conversations.get(conversation_id))
            .cloned()
    }

    fn publish_members(&self, conversation: &Conversation) {
        if conversation.kind != ConversationKind::Channel {
            return;
        }
        let Some(list) = self.members.get(&conversation.id) else {
            return;
        };
        let members = list.sorted();
        self.events.emit(AppEvent::MembersUpdated {
            conversation_id: conversation.id.clone(),
            members: members.clone(),
        });
        self.pending_members.set(conversation.id.clone(), members);
    }

    /// Sends only what changed to the UI; persistence still gets the full
    /// (coalesced) snapshot.
    fn publish_member_delta(
        &self,
        conversation: &Conversation,
        upserted: Vec<Member>,
        removed: Vec<String>,
    ) {
        if conversation.kind != ConversationKind::Channel
            || (upserted.is_empty() && removed.is_empty())
        {
            return;
        }
        let Some(list) = self.members.get(&conversation.id) else {
            return;
        };
        self.events.emit(AppEvent::MembersDelta {
            conversation_id: conversation.id.clone(),
            upserted,
            removed,
        });
        self.pending_members
            .set(conversation.id.clone(), list.sorted());
    }

    fn clear_all_members(&mut self) {
        let channels = self
            .conversations
            .values()
            .filter(|conversation| conversation.kind == ConversationKind::Channel)
            .filter(|conversation| {
                self.members
                    .get(&conversation.id)
                    .is_some_and(|list| !list.is_empty())
            })
            .cloned()
            .collect::<Vec<_>>();
        for conversation in channels {
            self.members
                .insert(conversation.id.clone(), MemberList::default());
            self.publish_members(&conversation);
        }
    }

    fn update_member_account(
        &mut self,
        ctx: &ConnectionCtx,
        conversation_id: Option<&str>,
        nick: Option<&str>,
        account: &str,
    ) {
        let Some(nick) = nick else {
            return;
        };
        let nick_key = ctx.isupport.normalize_name(nick);
        let account = if account.is_empty() || account == "*" {
            None
        } else {
            Some(account.to_string())
        };
        let conversation_ids = match conversation_id {
            Some(conversation_id) => vec![conversation_id.to_string()],
            None => self
                .conversations
                .values()
                .filter(|conversation| conversation.kind == ConversationKind::Channel)
                .filter(|conversation| {
                    self.members
                        .get(&conversation.id)
                        .and_then(|list| list.get(&nick_key))
                        .is_some()
                })
                .map(|conversation| conversation.id.clone())
                .collect(),
        };
        for conversation_id in conversation_ids {
            if let Some(list) = self.members.get_mut(&conversation_id)
                && let Some(mut member) = list.get(&nick_key).cloned()
                && member.account != account
            {
                member.account = account.clone();
                list.upsert(member.clone());
                if let Some(conversation) = self.conversations.get(&conversation_id).cloned() {
                    self.publish_member_delta(&conversation, vec![member], Vec::new());
                }
            }
        }
    }

    fn reindex_isupport(&mut self, isupport: &Isupport) {
        self.channel_index.clear();
        self.dm_index.clear();
        self.joined_channels.clear();
        let conversations = self.conversations.values().cloned().collect::<Vec<_>>();
        for mut conversation in conversations {
            let key = isupport.normalize_name(&conversation.name);
            if conversation.name_key != key {
                conversation.name_key = key.clone();
                self.conversations
                    .insert(conversation.id.clone(), conversation.clone());
                self.persist(PersistJob::Conversation(Box::new(conversation.clone())));
            }
            match conversation.kind {
                ConversationKind::Channel => {
                    if conversation.is_joined {
                        self.joined_channels
                            .insert(key.clone(), conversation.name.clone());
                    }
                    self.channel_index.insert(key, conversation.id);
                }
                ConversationKind::Dm => {
                    self.dm_index.insert(key, conversation.id);
                }
            }
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn build_message(
        &self,
        conversation_id: Option<String>,
        sender: Option<&crate::irc::parser::SenderInfo<'_>>,
        kind: MessageKind,
        content: String,
        raw_line: Option<String>,
        timestamp: i64,
        server_msgid: Option<String>,
        is_own: bool,
        is_history: bool,
    ) -> ChatMessage {
        ChatMessage {
            id: Uuid::now_v7().to_string(),
            server_id: self.config.id.clone(),
            conversation_id,
            sender: sender.map(|sender| sender.nick.to_string()),
            sender_user: sender.and_then(|sender| sender.user.map(str::to_string)),
            sender_host: sender.and_then(|sender| sender.host.map(str::to_string)),
            kind,
            content,
            raw_line,
            timestamp,
            server_msgid,
            is_own,
            is_history,
            translation: None,
        }
    }

    /// Strips passwords from services commands (`IDENTIFY`, `REGISTER`,
    /// `SET PASSWORD`, ...) exchanged with a `*Serv` peer before the message
    /// is stored, shown, or considered for translation.
    fn redact_service_secrets(&self, message: &mut ChatMessage) {
        let peer_is_service = message
            .conversation_id
            .as_deref()
            .and_then(|id| self.conversations.get(id))
            .is_some_and(crate::translation::filters::is_service_conversation)
            || message
                .sender
                .as_deref()
                .is_some_and(crate::translation::filters::is_service_nick);
        if !peer_is_service {
            return;
        }
        if let Some(redacted) =
            crate::translation::filters::redact_service_command(&message.content)
        {
            message.content = redacted;
            message.raw_line = None;
        }
    }

    fn publish_message(&self, mut message: ChatMessage) {
        self.redact_service_secrets(&mut message);
        self.persist(PersistJob::Message {
            message: Box::new(message.clone()),
            announce: true,
        });
        self.events.emit(AppEvent::MessageCreated { message });
    }

    fn persist(&self, job: PersistJob) {
        if self.persist_tx.send(job).is_err() {
            tracing::debug!(server_id = %self.config.id, "IRC persistence worker stopped");
        }
    }

    async fn flush_persistence(&self) {
        let (tx, rx) = oneshot::channel();
        if self.persist_tx.send(PersistJob::Flush(tx)).is_ok() {
            let _ = tokio::time::timeout(Duration::from_secs(2), rx).await;
        }
    }

    fn sasl_unavailable_reason(&self, ctx: &ConnectionCtx) -> String {
        let mechanism = match self.config.auth_method {
            AuthMethod::SaslExternal => "EXTERNAL",
            _ => "PLAIN",
        };
        if !ctx.cap.ls_complete() {
            "the server did not answer capability negotiation (CAP LS)".to_string()
        } else if !ctx.cap.supports("sasl") {
            "the server does not offer SASL".to_string()
        } else if !ctx.cap.sasl_mechanisms().is_empty()
            && !ctx.cap.sasl_mechanisms().contains(mechanism)
        {
            format!("the server does not offer SASL {mechanism}")
        } else {
            "the server refused the SASL capability".to_string()
        }
    }

    fn wants_sasl(&self) -> bool {
        matches!(
            self.config.auth_method,
            AuthMethod::SaslPlain | AuthMethod::SaslExternal
        )
    }

    fn has_client_cert(&self) -> bool {
        self.config
            .client_cert_path
            .as_deref()
            .is_some_and(|path| !path.trim().is_empty())
    }
}

async fn persistence_worker(
    persistence: Arc<dyn SessionPersistence>,
    events: EventBus,
    mut receiver: mpsc::UnboundedReceiver<PersistJob>,
    pending_members: Arc<PendingMembers>,
) {
    loop {
        // `biased`: ordered jobs first, so a channel's conversation row is
        // always written before a member snapshot that references it.
        tokio::select! {
            biased;
            job = receiver.recv() => {
                let Some(job) = job else {
                    write_pending_members(persistence.as_ref(), &pending_members).await;
                    break;
                };
                match job {
                    PersistJob::Conversation(conversation) => {
                        // Only protocol fields are written; the returned row
                        // carries the user's current settings for the UI.
                        match persistence.save_conversation(&conversation).await {
                            Ok(stored) => events.emit(AppEvent::ConversationUpdated {
                                conversation: stored,
                            }),
                            Err(error) => tracing::warn!(
                                %error,
                                conversation_id = %conversation.id,
                                "failed to persist IRC conversation"
                            ),
                        }
                    }
                    PersistJob::Message { message, announce } => {
                        match persistence.insert_message(&message).await {
                            Ok(()) if announce => {
                                events.emit(AppEvent::MessagePersisted { message: *message });
                            }
                            Ok(()) => {}
                            Err(error) => tracing::debug!(
                                %error,
                                message_id = %message.id,
                                "failed to persist IRC message"
                            ),
                        }
                    }
                    PersistJob::Flush(reply) => {
                        write_pending_members(persistence.as_ref(), &pending_members).await;
                        let _ = reply.send(());
                    }
                }
            }
            _ = pending_members.notify.notified() => {
                write_pending_members(persistence.as_ref(), &pending_members).await;
            }
        }
    }
}

async fn write_pending_members(persistence: &dyn SessionPersistence, pending: &PendingMembers) {
    for (conversation_id, members) in pending.take_all() {
        if let Err(error) = persistence
            .replace_members(&conversation_id, &members)
            .await
        {
            tracing::warn!(
                %error,
                conversation_id = %conversation_id,
                "failed to persist IRC members"
            );
        }
    }
}

async fn load_secrets(
    config: &ServerConfig,
    storage: &SharedStorage,
    credentials: &Arc<dyn SecretStore>,
) -> AppResult<Secrets> {
    let refs = storage.server_secret_refs(&config.id).await?;

    let server_password =
        if config.has_server_password || config.auth_method == AuthMethod::ServerPass {
            let primary = refs
                .server_password
                .clone()
                .unwrap_or_else(|| format!("server/{}/server_password", config.id));
            credentials.get(&primary).await?
        } else {
            None
        };

    let nick_password = if config.has_nick_password || config.auth_method == AuthMethod::NickServ {
        let primary = refs
            .nick_password
            .clone()
            .unwrap_or_else(|| format!("server/{}/nick_password", config.id));
        credentials.get(&primary).await?
    } else {
        None
    };

    let sasl_password = if config.auth_method == AuthMethod::SaslPlain {
        let primary = refs
            .sasl_password
            .clone()
            .unwrap_or_else(|| format!("server/{}/sasl_password", config.id));
        match credentials.get(&primary).await? {
            Some(password) => Some(password),
            None => {
                credentials
                    .get(&format!("server/{}/sasl", config.id))
                    .await?
            }
        }
    } else {
        None
    };

    Ok(Secrets {
        server_password: server_password.map(Zeroizing::new),
        nick_password: nick_password.map(Zeroizing::new),
        sasl_password: sasl_password.map(Zeroizing::new),
    })
}

fn auth_config_error(config: &ServerConfig, secrets: &Secrets) -> Option<String> {
    match config.auth_method {
        AuthMethod::ServerPass if secrets.server_password.is_none() => {
            Some("Server password authentication is enabled but no password is stored".to_string())
        }
        AuthMethod::NickServ if secrets.nick_password.is_none() => {
            Some("NickServ authentication is enabled but no password is stored".to_string())
        }
        AuthMethod::SaslPlain if secrets.sasl_password.is_none() => {
            Some("SASL PLAIN is enabled but no SASL password is stored".to_string())
        }
        AuthMethod::SaslExternal
            if config
                .client_cert_path
                .as_deref()
                .is_none_or(|path| path.trim().is_empty()) =>
        {
            Some("SASL EXTERNAL requires a client certificate".to_string())
        }
        _ if config.has_server_password && secrets.server_password.is_none() => {
            Some("A server password is configured but no password is stored".to_string())
        }
        _ if config.has_nick_password
            && secrets.nick_password.is_none()
            && !matches!(
                config.auth_method,
                AuthMethod::SaslPlain | AuthMethod::SaslExternal
            ) =>
        {
            Some("A NickServ password is configured but no password is stored".to_string())
        }
        _ => None,
    }
}

async fn send_immediate(
    sink: &mut IrcSink,
    line: &str,
    stable: bool,
) -> Result<(), ConnectionOutcome> {
    // A stalled peer or proxy can leave the TCP send buffer full forever;
    // without a bound the whole session loop (and PING timeout detection)
    // would hang here.
    match tokio::time::timeout(WRITE_TIMEOUT, sink.send(line.to_string())).await {
        Ok(Ok(())) => Ok(()),
        Ok(Err(error)) => Err(ConnectionOutcome::Lost {
            message: format!("IRC write error: {error}"),
            stable,
        }),
        Err(_) => Err(ConnectionOutcome::Lost {
            message: format!(
                "IRC write timed out after {} seconds",
                WRITE_TIMEOUT.as_secs()
            ),
            stable,
        }),
    }
}

async fn wait_for_stop(stop: &mut watch::Receiver<bool>) {
    if *stop.borrow() {
        return;
    }
    while stop.changed().await.is_ok() {
        if *stop.borrow() {
            return;
        }
    }
}

fn reply_not_connected(command: SessionCommand) {
    match command {
        SessionCommand::SendMessage { reply, .. }
        | SessionCommand::SendRaw { reply, .. }
        | SessionCommand::Join { reply, .. }
        | SessionCommand::Part { reply, .. } => {
            let _ = reply.send(Err(AppError::unavailable("IRC session is not connected")));
        }
        SessionCommand::Stop => {}
    }
}

/// Display text of a CTCP reply (NOTICE): the command plus its arguments,
/// so VERSION/PING/TIME answers are visible. PING replies also show the
/// round-trip time when the argument is our millisecond timestamp.
fn ctcp_reply_text(ctcp: crate::irc::parser::CtcpMessage<'_>) -> String {
    let Some(arguments) = ctcp
        .arguments
        .map(str::trim)
        .filter(|value| !value.is_empty())
    else {
        return ctcp.command.to_string();
    };
    if ctcp.command.eq_ignore_ascii_case("PING")
        && let Ok(sent) = arguments.parse::<i64>()
    {
        let elapsed = now_ms() - sent;
        if (0..600_000).contains(&elapsed) {
            return format!("{} {arguments} ({elapsed} ms)", ctcp.command);
        }
    }
    format!("{} {arguments}", ctcp.command)
}

/// Server-buffer text for an informational numeric: the arguments without
/// our own nick (always first), or the bare code when nothing is left.
fn server_info_text(code: u16, args: &[String]) -> String {
    let text = args
        .iter()
        .skip(1)
        .map(String::as_str)
        .collect::<Vec<_>>()
        .join(" ");
    if text.trim().is_empty() {
        format!("{code:03}")
    } else {
        text
    }
}

fn strip_status_prefix<'a>(isupport: &Isupport, target: &'a str) -> &'a str {
    let stripped = target.trim_start_matches(|character| isupport.statusmsg.contains(character));
    if isupport.is_channel(stripped) {
        stripped
    } else {
        target
    }
}

fn merge_auto_join_channels(
    joined_channels: &mut HashMap<String, String>,
    configured_channels: &[String],
) {
    let normalize = |channel: &str| Isupport::default().normalize_name(channel);
    let mut seen = joined_channels
        .values()
        .map(|channel| normalize(channel))
        .collect::<HashSet<_>>();
    for channel in configured_channels {
        let channel = channel.trim();
        if channel.is_empty() {
            continue;
        }
        let key = normalize(channel);
        if !seen.insert(key.clone()) {
            continue;
        }
        joined_channels
            .entry(key)
            .or_insert_with(|| channel.to_string());
    }
}

fn validate_outbound_line_for_encoding(
    encoding: &'static encoding_rs::Encoding,
    line: &str,
) -> AppResult<()> {
    validate_line_for_encoding(encoding, line).map_err(AppError::invalid)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fallback_nick_appends_underscore_then_numbers() {
        assert_eq!(fallback_nick("tester", 0).as_deref(), Some("tester_"));
        assert_eq!(fallback_nick("tester", 1).as_deref(), Some("tester1"));
        assert_eq!(fallback_nick("tester", 12).as_deref(), Some("tester12"));
    }

    #[test]
    fn fallback_nick_keeps_long_nicks_within_their_length() {
        assert_eq!(
            fallback_nick("averylongnick", 0).as_deref(),
            Some("averylongnic_")
        );
        assert_eq!(
            fallback_nick("averylongnick", 7).as_deref(),
            Some("averylongnic7")
        );
        assert_eq!(fallback_nick("ninechars", 15).as_deref(), Some("ninecha15"));
    }

    #[test]
    fn rate_limiter_allows_burst_then_one_line_every_two_seconds() {
        let mut rate = RateLimiter::new(Duration::from_secs(2));
        let start = rate.last;
        for _ in 0..5 {
            assert!(rate.try_take(start));
        }
        assert!(!rate.try_take(start));
        assert_eq!(rate.next_available(start), start + Duration::from_secs(2));
        assert!(!rate.try_take(start + Duration::from_millis(1500)));
        assert!(rate.try_take(start + Duration::from_secs(2)));
    }

    #[test]
    fn rate_limiter_follows_the_configured_interval() {
        let mut rate = RateLimiter::new(Duration::from_millis(500));
        let start = rate.last;
        for _ in 0..5 {
            assert!(rate.try_take(start));
        }
        assert!(!rate.try_take(start));
        assert_eq!(
            rate.next_available(start),
            start + Duration::from_millis(500)
        );
        assert!(rate.try_take(start + Duration::from_millis(500)));
    }

    #[test]
    fn ctcp_limiter_caps_per_sender_and_globally() {
        let start = Instant::now();
        let mut limiter = CtcpLimiter::default();
        assert!(limiter.allow("alice", start));
        assert!(limiter.allow("alice", start));
        assert!(!limiter.allow("alice", start), "per-sender limit");
        assert!(limiter.allow("bob", start));
        assert!(limiter.allow("carol", start));
        assert!(!limiter.allow("dave", start), "global limit");
        let later = start + CTCP_WINDOW;
        assert!(limiter.allow("alice", later), "window slides");
    }

    #[test]
    fn ctcp_reply_text_keeps_arguments() {
        let version = crate::irc::parser::parse_ctcp("\u{1}VERSION HexChat 2.16\u{1}").unwrap();
        assert_eq!(ctcp_reply_text(version), "VERSION HexChat 2.16");
        let bare = crate::irc::parser::parse_ctcp("\u{1}FINGER\u{1}").unwrap();
        assert_eq!(ctcp_reply_text(bare), "FINGER");
        let sent = (now_ms() - 42).to_string();
        let line = format!("\u{1}PING {sent}\u{1}");
        let ping = crate::irc::parser::parse_ctcp(&line).unwrap();
        assert!(ctcp_reply_text(ping).starts_with(&format!("PING {sent} (")));
    }

    #[test]
    fn server_info_text_drops_our_nick() {
        let args = ["tester", "- Welcome to MockNet -"].map(str::to_string);
        assert_eq!(server_info_text(372, &args), "- Welcome to MockNet -");
        assert_eq!(server_info_text(5, &["tester".to_string()]), "005");
    }

    #[test]
    fn fallback_nick_gives_up_eventually() {
        assert!(fallback_nick("tester", MAX_FALLBACK_NICK_ATTEMPTS).is_none());
        assert!(fallback_nick("   ", 0).is_none());
    }

    #[test]
    fn auto_join_channels_merge_case_insensitively_and_ignore_blanks() {
        let mut joined = HashMap::from([("#rust".to_string(), "#Rust".to_string())]);
        merge_auto_join_channels(
            &mut joined,
            &[
                "#RUST".to_string(),
                " #Python ".to_string(),
                "   ".to_string(),
                "#python".to_string(),
            ],
        );

        assert_eq!(joined.len(), 2);
        assert_eq!(joined.get("#rust").map(String::as_str), Some("#Rust"));
        assert_eq!(joined.get("#python").map(String::as_str), Some("#Python"));
    }

    #[test]
    fn preflight_encoding_rejects_unrepresentable_characters() {
        let err = validate_outbound_line_for_encoding(encoding_rs::GBK, "PRIVMSG #test :hello 🙂")
            .unwrap_err();
        assert_eq!(err.code, "invalid_request");
        assert!(
            validate_outbound_line_for_encoding(encoding_rs::GBK, "PRIVMSG #test :你好").is_ok()
        );
    }

    #[test]
    fn pending_echo_matches_kind_for_actions() {
        let mut ctx = ConnectionCtx::new(
            "tester".to_string(),
            encoding_rs::UTF_8,
            Secrets {
                server_password: None,
                nick_password: None,
                sasl_password: None,
            },
            Duration::from_secs(2),
        );
        let now = Instant::now();
        let action_msg = ChatMessage {
            id: "m1".to_string(),
            server_id: "s1".to_string(),
            conversation_id: Some("c1".to_string()),
            sender: Some("tester".to_string()),
            sender_user: None,
            sender_host: None,
            kind: MessageKind::Action,
            content: "waves".to_string(),
            raw_line: None,
            timestamp: 1,
            server_msgid: None,
            is_own: true,
            is_history: false,
            translation: None,
        };
        ctx.pending_echoes.push_back(PendingEcho {
            target_key: "#rust".to_string(),
            kind: MessageKind::Action,
            content: "waves".to_string(),
            message: action_msg,
            sent_at: now,
        });

        assert!(
            ctx.take_pending_echo("#rust", MessageKind::Privmsg, "waves", now)
                .is_none()
        );
        let matched = ctx
            .take_pending_echo("#rust", MessageKind::Action, "waves", now)
            .expect("action echo matches");
        assert_eq!(matched.kind, MessageKind::Action);
        assert_eq!(matched.content, "waves");
        assert!(!ctx.is_stable());
    }

    #[tokio::test]
    async fn session_panic_is_isolated_into_error_status() {
        let events = EventBus::new(16);
        let status = StatusSink::new("s-panic", events);
        run_supervised_session("s-panic".to_string(), Arc::clone(&status), async {
            panic!("boom in irc session");
        })
        .await;

        let snapshot = status.snapshot();
        assert_eq!(snapshot.state, ConnectionState::Error);
        assert!(
            snapshot
                .message
                .as_deref()
                .is_some_and(|message| message.contains("boom in irc session"))
        );
    }
}
