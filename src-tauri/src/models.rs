use crate::error::{AppError, AppResult};
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "snake_case")]
pub enum ConnectionState {
    #[default]
    Disconnected,
    Connecting,
    Authenticating,
    Connected,
    Reconnecting,
    Error,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "snake_case")]
pub enum AuthMethod {
    #[default]
    None,
    SaslPlain,
    SaslExternal,
    NickServ,
    ServerPass,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "snake_case")]
pub enum ConversationKind {
    #[default]
    Channel,
    Dm,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "snake_case")]
pub enum DisplayMode {
    Original,
    Translated,
    #[default]
    Bilingual,
    Hover,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "snake_case")]
pub enum MessageKind {
    #[default]
    Privmsg,
    Notice,
    Action,
    Join,
    Part,
    Quit,
    Nick,
    Mode,
    Topic,
    Kick,
    Server,
    Error,
    Ctcp,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "snake_case")]
pub enum TranslationStatus {
    #[default]
    Pending,
    Success,
    Error,
    Cancelled,
    Skipped,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "snake_case")]
pub enum ProviderKind {
    #[default]
    DeepL,
    GoogleCloud,
    OpenAi,
    OpenAiCompatible,
    Ollama,
    LibreTranslate,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "snake_case")]
pub enum ProviderHealthStatus {
    #[default]
    Unknown,
    Ok,
    Error,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "snake_case")]
pub enum Theme {
    Light,
    Dark,
    #[default]
    System,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "snake_case")]
pub enum Density {
    Compact,
    #[default]
    Comfortable,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "snake_case")]
pub enum ProxyKind {
    #[default]
    Socks5,
    HttpConnect,
}

impl ProxyKind {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Socks5 => "socks5",
            Self::HttpConnect => "http_connect",
        }
    }

    pub fn from_db_str(value: &str) -> AppResult<Self> {
        match value.trim() {
            "socks5" => Ok(Self::Socks5),
            "http_connect" => Ok(Self::HttpConnect),
            other => Err(AppError::invalid(format!(
                "unsupported proxy kind: {other}"
            ))),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct ProxyConfig {
    pub id: String,
    pub kind: ProxyKind,
    pub host: String,
    pub port: u16,
    pub username: Option<String>,
    pub has_password: bool,
    pub enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct ProxyInput {
    pub id: Option<String>,
    pub kind: ProxyKind,
    pub host: String,
    pub port: u16,
    pub username: Option<String>,
    pub enabled: bool,
}

impl ProxyInput {
    pub fn validate(&self) -> AppResult<()> {
        validate_proxy_fields(&self.host, self.port)
    }
}

pub fn validate_proxy_fields(host: &str, port: u16) -> AppResult<()> {
    if host.trim().is_empty() {
        return Err(AppError::invalid("proxy host is required"));
    }
    if host
        .chars()
        .any(|character| character.is_whitespace() || matches!(character, '\r' | '\n' | '\0'))
    {
        return Err(AppError::invalid(
            "proxy host contains an invalid character",
        ));
    }
    if port == 0 {
        return Err(AppError::invalid("proxy port must be greater than zero"));
    }
    Ok(())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct ServerConfig {
    pub id: String,
    pub name: String,
    pub host: String,
    pub port: u16,
    pub tls: bool,
    pub tls_server_name: Option<String>,
    pub nick: String,
    pub alt_nicks: Vec<String>,
    #[serde(default)]
    #[cfg_attr(test, ts(optional = false))]
    pub auto_join_channels: Vec<String>,
    #[serde(default = "default_encoding")]
    #[cfg_attr(test, ts(optional = false))]
    pub encoding: String,
    pub username: String,
    pub realname: String,
    pub auth_method: AuthMethod,
    pub sasl_account: Option<String>,
    pub sasl_mechanism: Option<String>,
    pub has_nick_password: bool,
    pub has_server_password: bool,
    pub auto_connect: bool,
    pub client_cert_path: Option<String>,
    pub proxy_id: Option<String>,
    /// Sustained interval between outbound lines once the initial burst is
    /// spent (flood control). Clamped to `SEND_INTERVAL_RANGE_MS`.
    #[serde(default = "default_send_interval_ms")]
    #[cfg_attr(test, ts(optional = false))]
    pub send_interval_ms: u32,
}

pub const DEFAULT_SEND_INTERVAL_MS: u32 = 2_000;
pub const SEND_INTERVAL_RANGE_MS: std::ops::RangeInclusive<u32> = 200..=10_000;

fn default_send_interval_ms() -> u32 {
    DEFAULT_SEND_INTERVAL_MS
}

/// Clamps a user-supplied send interval into the supported range; 0 means
/// "use the default".
pub fn clamp_send_interval_ms(value: u32) -> u32 {
    if value == 0 {
        DEFAULT_SEND_INTERVAL_MS
    } else {
        value.clamp(
            *SEND_INTERVAL_RANGE_MS.start(),
            *SEND_INTERVAL_RANGE_MS.end(),
        )
    }
}

impl Default for ServerConfig {
    fn default() -> Self {
        Self {
            id: String::new(),
            name: String::new(),
            host: String::new(),
            port: 6697,
            tls: true,
            tls_server_name: None,
            nick: String::new(),
            alt_nicks: Vec::new(),
            auto_join_channels: Vec::new(),
            encoding: default_encoding(),
            username: String::new(),
            realname: String::new(),
            auth_method: AuthMethod::None,
            sasl_account: None,
            sasl_mechanism: None,
            has_nick_password: false,
            has_server_password: false,
            auto_connect: true,
            client_cert_path: None,
            proxy_id: None,
            send_interval_ms: DEFAULT_SEND_INTERVAL_MS,
        }
    }
}

pub fn default_encoding() -> String {
    "utf-8".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct ConnectionTestResult {
    pub latency_ms: u64,
    pub tls: bool,
    pub proxy: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct ConnectionStatus {
    pub server_id: String,
    pub state: ConnectionState,
    pub message: Option<String>,
    pub since: i64,
}

impl ConnectionStatus {
    pub fn disconnected(server_id: impl Into<String>) -> Self {
        Self {
            server_id: server_id.into(),
            state: ConnectionState::Disconnected,
            message: None,
            since: now_ms(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct ServerView {
    pub config: ServerConfig,
    pub status: ConnectionStatus,
    pub unread_count: u32,
    pub mention_count: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct Conversation {
    pub id: String,
    pub server_id: String,
    pub kind: ConversationKind,
    pub name: String,
    pub name_key: String,
    pub topic: Option<String>,
    pub is_joined: bool,
    pub is_favorite: bool,
    pub sort_order: i64,
    pub unread_count: u32,
    pub mention_count: u32,
    pub translation_enabled: bool,
    pub target_lang: Option<String>,
    pub display_mode: DisplayMode,
    pub provider_id: Option<String>,
    pub context_enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct Member {
    pub nick: String,
    pub nick_key: String,
    pub prefix: String,
    pub account: Option<String>,
    pub away: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct TranslationView {
    pub status: TranslationStatus,
    pub content: Option<String>,
    pub provider_id: Option<String>,
    pub provider_name: Option<String>,
    pub source_lang: Option<String>,
    pub target_lang: Option<String>,
    pub error: Option<String>,
    pub model: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct Message {
    pub id: String,
    pub server_id: String,
    pub conversation_id: Option<String>,
    pub sender: Option<String>,
    pub sender_user: Option<String>,
    pub sender_host: Option<String>,
    pub kind: MessageKind,
    pub content: String,
    pub raw_line: Option<String>,
    pub timestamp: i64,
    pub server_msgid: Option<String>,
    pub is_own: bool,
    pub is_history: bool,
    pub translation: Option<TranslationView>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct MessagePage {
    pub messages: Vec<Message>,
    pub has_more: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct SearchHit {
    pub message: Message,
    pub conversation_name: String,
    pub server_name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct ProviderCapabilities {
    pub detection: bool,
    pub glossary: bool,
    pub context: bool,
    pub max_chars_per_request: Option<u32>,
    pub max_requests_per_minute: Option<u32>,
}

impl Default for ProviderCapabilities {
    fn default() -> Self {
        Self {
            detection: true,
            glossary: false,
            context: false,
            max_chars_per_request: None,
            max_requests_per_minute: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct ProviderConfig {
    pub id: String,
    pub kind: ProviderKind,
    pub name: String,
    pub base_url: Option<String>,
    pub model: Option<String>,
    pub enabled: bool,
    pub is_default: bool,
    pub is_fallback: bool,
    pub has_secret: bool,
    #[cfg_attr(test, ts(type = "Record<string, unknown>"))]
    pub config: Value,
    pub capabilities: ProviderCapabilities,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct ProviderHealth {
    pub provider_id: String,
    pub status: ProviderHealthStatus,
    pub message: Option<String>,
    pub latency_ms: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct Preferences {
    pub theme: Theme,
    pub density: Density,
    pub ui_language: String,
    pub member_panel_visible: bool,
    pub show_system_messages: bool,
    pub send_on_enter: bool,
    pub default_display_mode: DisplayMode,
    pub onboarding_completed: bool,
    pub last_server_id: Option<String>,
    pub last_conversation_id: Option<String>,
    pub channel_width: u32,
    pub member_width: u32,
    pub notifications_enabled: bool,
    #[serde(default = "default_true")]
    #[cfg_attr(test, ts(optional = false))]
    pub allow_cloud_translation: bool,
}

fn default_true() -> bool {
    true
}

impl Default for Preferences {
    fn default() -> Self {
        Self {
            theme: Theme::System,
            density: Density::Comfortable,
            ui_language: "zh-CN".to_string(),
            member_panel_visible: true,
            show_system_messages: true,
            send_on_enter: true,
            default_display_mode: DisplayMode::Bilingual,
            onboarding_completed: false,
            last_server_id: None,
            last_conversation_id: None,
            channel_width: 264,
            member_width: 244,
            notifications_enabled: true,
            allow_cloud_translation: true,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct Bootstrap {
    pub servers: Vec<ServerView>,
    pub conversations: Vec<Conversation>,
    pub providers: Vec<ProviderConfig>,
    pub preferences: Preferences,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct DraftTranslationRequest {
    pub text: String,
    pub source_lang: Option<String>,
    pub target_lang: String,
    pub provider_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct TranslateMessageRequest {
    pub message_id: String,
    pub provider_id: Option<String>,
    pub target_lang: Option<String>,
    pub force: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct SendMessageRequest {
    pub server_id: String,
    pub target: String,
    pub text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct JoinPartRequest {
    pub server_id: String,
    pub channel: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct ProviderInput {
    pub id: Option<String>,
    pub kind: ProviderKind,
    pub name: String,
    pub base_url: Option<String>,
    pub model: Option<String>,
    pub enabled: bool,
    pub is_default: bool,
    pub is_fallback: bool,
    #[cfg_attr(test, ts(type = "Record<string, unknown>"))]
    pub config: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct ProviderSecretInput {
    pub provider_id: String,
    pub secret: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct ProviderModelsRequest {
    pub id: Option<String>,
    pub kind: ProviderKind,
    pub base_url: Option<String>,
    pub secret: Option<String>,
    #[serde(default)]
    #[cfg_attr(test, ts(optional = false, type = "Record<string, unknown>"))]
    pub config: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct TranslationResult {
    pub text: String,
    pub detected_source_lang: Option<String>,
    pub provider_id: String,
    pub provider_name: String,
    pub model: Option<String>,
    pub latency_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceImport {
    pub format: String,
    pub version: u32,
    #[serde(default)]
    pub servers: Vec<ServerConfig>,
    #[serde(default)]
    pub conversations: Vec<Conversation>,
    #[serde(default)]
    pub preferences: Option<Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct ImportSummary {
    pub servers: usize,
    pub conversations: usize,
}

pub fn now_ms() -> i64 {
    jiff::Timestamp::now().as_millisecond()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn proxy_input(kind: ProxyKind, host: &str, port: u16) -> ProxyInput {
        ProxyInput {
            id: None,
            kind,
            host: host.to_string(),
            port,
            username: None,
            enabled: true,
        }
    }

    #[test]
    fn proxy_input_accepts_supported_kinds() {
        proxy_input(ProxyKind::Socks5, "127.0.0.1", 1080)
            .validate()
            .expect("socks5 proxy");
        proxy_input(ProxyKind::HttpConnect, "proxy.example.test", 8080)
            .validate()
            .expect("http connect proxy");
    }

    #[test]
    fn proxy_input_rejects_invalid_values() {
        assert!(
            serde_json::from_value::<ProxyInput>(serde_json::json!({
                "id": null,
                "kind": "http",
                "host": "127.0.0.1",
                "port": 8080,
                "username": null,
                "enabled": true
            }))
            .is_err()
        );
        assert!(
            proxy_input(ProxyKind::Socks5, "   ", 1080)
                .validate()
                .is_err()
        );
        assert!(
            proxy_input(ProxyKind::Socks5, "proxy host", 1080)
                .validate()
                .is_err()
        );
        assert!(
            proxy_input(ProxyKind::Socks5, "127.0.0.1", 0)
                .validate()
                .is_err()
        );
    }

    #[test]
    fn send_interval_is_clamped_and_defaults_when_missing() {
        assert_eq!(clamp_send_interval_ms(0), DEFAULT_SEND_INTERVAL_MS);
        assert_eq!(clamp_send_interval_ms(50), 200);
        assert_eq!(clamp_send_interval_ms(1_500), 1_500);
        assert_eq!(clamp_send_interval_ms(60_000), 10_000);

        let mut json = serde_json::to_value(ServerConfig::default()).expect("serialize");
        assert_eq!(json["sendIntervalMs"], DEFAULT_SEND_INTERVAL_MS);
        json.as_object_mut()
            .expect("object")
            .remove("sendIntervalMs");
        let parsed: ServerConfig = serde_json::from_value(json).expect("old config parses");
        assert_eq!(parsed.send_interval_ms, DEFAULT_SEND_INTERVAL_MS);
    }

    #[test]
    fn proxy_input_uses_camel_case_fields() {
        let json = serde_json::to_value(proxy_input(ProxyKind::Socks5, "127.0.0.1", 1080))
            .expect("serialize proxy input");
        assert_eq!(json["kind"], "socks5");
        assert!(json.get("username").is_some());
        assert_eq!(json["port"], 1080);
    }

    #[test]
    fn server_config_defaults_identity_fields_for_legacy_json() {
        let mut value =
            serde_json::to_value(ServerConfig::default()).expect("serialize server config");
        let object = value.as_object_mut().expect("server config object");
        object.remove("autoJoinChannels");
        object.remove("encoding");

        let config: ServerConfig = serde_json::from_value(value).expect("legacy server config");
        assert!(config.auto_join_channels.is_empty());
        assert_eq!(config.encoding, "utf-8");
    }

    #[test]
    fn connection_test_result_uses_camel_case_fields() {
        let json = serde_json::to_value(ConnectionTestResult {
            latency_ms: 42,
            tls: true,
            proxy: false,
        })
        .expect("serialize connection test result");
        assert_eq!(json["latencyMs"], 42);
        assert_eq!(json["tls"], true);
        assert_eq!(json["proxy"], false);
    }

    #[test]
    fn ipc_typescript_bindings_are_up_to_date() {
        use ts_rs::TS;

        let cfg = ts_rs::Config::new().with_large_int("number");
        let decls = [
            ConnectionState::decl(&cfg),
            AuthMethod::decl(&cfg),
            ConversationKind::decl(&cfg),
            DisplayMode::decl(&cfg),
            MessageKind::decl(&cfg),
            TranslationStatus::decl(&cfg),
            ProviderKind::decl(&cfg),
            ProviderHealthStatus::decl(&cfg),
            Theme::decl(&cfg),
            Density::decl(&cfg),
            ProxyKind::decl(&cfg),
            ProxyConfig::decl(&cfg),
            ProxyInput::decl(&cfg),
            ServerConfig::decl(&cfg),
            ConnectionTestResult::decl(&cfg),
            ConnectionStatus::decl(&cfg),
            ServerView::decl(&cfg),
            Conversation::decl(&cfg),
            Member::decl(&cfg),
            TranslationView::decl(&cfg),
            Message::decl(&cfg),
            MessagePage::decl(&cfg),
            SearchHit::decl(&cfg),
            ProviderCapabilities::decl(&cfg),
            ProviderConfig::decl(&cfg),
            ProviderModelsRequest::decl(&cfg),
            ProviderHealth::decl(&cfg),
            Preferences::decl(&cfg),
            Bootstrap::decl(&cfg),
            ImportSummary::decl(&cfg),
            DraftTranslationRequest::decl(&cfg),
            TranslateMessageRequest::decl(&cfg),
            SendMessageRequest::decl(&cfg),
            JoinPartRequest::decl(&cfg),
            ProviderInput::decl(&cfg),
            ProviderSecretInput::decl(&cfg),
            TranslationResult::decl(&cfg),
            AppError::decl(&cfg),
            crate::events::StatusEventPayload::decl(&cfg),
            crate::events::TranslationEventPayload::decl(&cfg),
            crate::events::MembersEventPayload::decl(&cfg),
            crate::events::MembersDeltaEventPayload::decl(&cfg),
        ];

        let mut generated = String::from(
            "// Auto-generated from Rust IPC definitions via `ts-rs`.\n\
             // Run `pnpm gen:types` (or `UPDATE_TS_BINDINGS=1 cargo test ipc_typescript_bindings_are_up_to_date`) to regenerate.\n\n",
        );
        for decl in decls {
            generated.push_str("export ");
            generated.push_str(decl.trim());
            generated.push_str("\n\n");
        }
        generated.push_str(
            "export interface LayoutPreferences {\n\
             \x20 channelWidth: number;\n\
             \x20 memberWidth: number;\n\
             \x20 memberPanelVisible: boolean;\n\
             \x20 channelSidebarVisible: boolean;\n\
             }\n",
        );

        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../src/types/ipc.ts");
        if std::env::var_os("UPDATE_TS_BINDINGS").is_some() {
            std::fs::write(&path, &generated).expect("write src/types/ipc.ts");
        }

        let current = std::fs::read_to_string(&path).expect("read src/types/ipc.ts");
        assert_eq!(
            current, generated,
            "src/types/ipc.ts is out of sync with Rust IPC models; run `pnpm gen:types`"
        );
    }
}
