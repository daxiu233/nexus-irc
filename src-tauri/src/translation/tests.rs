use super::protect::Protector;
use super::provider::{LanguageTag, TranslateError, TranslateRequest, TranslationProvider};
use super::*;
use crate::events::EventBus;
use crate::models::{
    Conversation, ConversationKind, DisplayMode, Message, MessageKind, ProviderConfig,
    ProviderHealthStatus, ProviderKind, ProviderModelsRequest, ServerConfig,
    TranslateMessageRequest, TranslationStatus, now_ms,
};
use crate::security::{MemorySecretStore, SecretStore};
use crate::storage::Storage;
use serde_json::{Value, json};
use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tempfile::TempDir;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::oneshot;

#[derive(Debug, Clone)]
struct RecordedRequest {
    method: String,
    path: String,
    headers: HashMap<String, String>,
    body: String,
}

impl RecordedRequest {
    fn header(&self, name: &str) -> Option<&str> {
        self.headers
            .get(&name.to_ascii_lowercase())
            .map(String::as_str)
    }

    fn path_only(&self) -> &str {
        self.path.split('?').next().unwrap_or(self.path.as_str())
    }

    fn body_json(&self) -> Value {
        serde_json::from_str(&self.body).expect("request body is JSON")
    }
}

#[derive(Debug, Clone)]
struct TestResponse {
    status: u16,
    body: String,
    headers: Vec<(String, String)>,
}

impl TestResponse {
    fn json(body: Value) -> Self {
        Self {
            status: 200,
            body: body.to_string(),
            headers: Vec::new(),
        }
    }

    fn error(status: u16, body: Value) -> Self {
        Self {
            status,
            body: body.to_string(),
            headers: Vec::new(),
        }
    }

    fn with_header(mut self, name: &str, value: &str) -> Self {
        self.headers.push((name.to_string(), value.to_string()));
        self
    }
}

struct TestServer {
    base_url: String,
    requests: Arc<Mutex<Vec<RecordedRequest>>>,
    shutdown: Option<oneshot::Sender<()>>,
    handle: tokio::task::JoinHandle<()>,
}

impl Drop for TestServer {
    fn drop(&mut self) {
        if let Some(shutdown) = self.shutdown.take() {
            let _ = shutdown.send(());
        }
        self.handle.abort();
    }
}

async fn start_server(responses: Vec<TestResponse>) -> TestServer {
    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .expect("bind test server");
    let address = listener.local_addr().expect("test server address");
    let queue = Arc::new(Mutex::new(VecDeque::from(responses)));
    let requests = Arc::new(Mutex::new(Vec::new()));
    let (shutdown_tx, mut shutdown_rx) = oneshot::channel();
    let worker_requests = Arc::clone(&requests);
    let handle = tokio::spawn(async move {
        loop {
            tokio::select! {
                _ = &mut shutdown_rx => break,
                accepted = listener.accept() => {
                    let Ok((socket, _)) = accepted else { break };
                    let queue = Arc::clone(&queue);
                    let requests = Arc::clone(&worker_requests);
                    tokio::spawn(async move {
                        let response = queue
                            .lock()
                            .unwrap_or_else(|poisoned| poisoned.into_inner())
                            .pop_front()
                            .unwrap_or_else(|| TestResponse {
                                status: 500,
                                body: "{\"error\":\"no response queued\"}".to_string(),
                                headers: Vec::new(),
                            });
                        handle_connection(socket, response, requests).await;
                    });
                }
            }
        }
    });
    TestServer {
        base_url: format!("http://{address}"),
        requests,
        shutdown: Some(shutdown_tx),
        handle,
    }
}

async fn handle_connection(
    mut socket: TcpStream,
    response: TestResponse,
    requests: Arc<Mutex<Vec<RecordedRequest>>>,
) {
    let mut buffer = Vec::new();
    let mut chunk = [0u8; 4096];
    let header_end = loop {
        let read = match socket.read(&mut chunk).await {
            Ok(0) | Err(_) => return,
            Ok(read) => read,
        };
        buffer.extend_from_slice(&chunk[..read]);
        if let Some(position) = find_bytes(&buffer, b"\r\n\r\n") {
            break position + 4;
        }
        if buffer.len() > 1_048_576 {
            return;
        }
    };
    let header_text = String::from_utf8_lossy(&buffer[..header_end]).to_string();
    let content_length = header_text
        .lines()
        .find_map(|line| {
            let (name, value) = line.split_once(':')?;
            name.eq_ignore_ascii_case("content-length")
                .then(|| value.trim().parse::<usize>().ok())
                .flatten()
        })
        .unwrap_or(0);
    while buffer.len() < header_end + content_length {
        let read = match socket.read(&mut chunk).await {
            Ok(0) | Err(_) => break,
            Ok(read) => read,
        };
        buffer.extend_from_slice(&chunk[..read]);
    }
    let body = String::from_utf8_lossy(
        &buffer[header_end..(header_end + content_length).min(buffer.len())],
    )
    .to_string();
    let mut lines = header_text.lines();
    let request_line = lines.next().unwrap_or_default();
    let mut request_parts = request_line.split_whitespace();
    let method = request_parts.next().unwrap_or_default().to_string();
    let path = request_parts.next().unwrap_or_default().to_string();
    let mut headers = HashMap::new();
    for line in lines {
        if let Some((name, value)) = line.split_once(':') {
            headers.insert(name.trim().to_ascii_lowercase(), value.trim().to_string());
        }
    }
    requests
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .push(RecordedRequest {
            method,
            path,
            headers,
            body,
        });

    let reason = match response.status {
        200 => "OK",
        400 => "Bad Request",
        401 => "Unauthorized",
        403 => "Forbidden",
        404 => "Not Found",
        429 => "Too Many Requests",
        500 => "Internal Server Error",
        502 => "Bad Gateway",
        503 => "Service Unavailable",
        _ => "Error",
    };
    let mut output = format!(
        "HTTP/1.1 {} {}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n",
        response.status,
        reason,
        response.body.len()
    );
    for (name, value) in response.headers {
        output.push_str(&name);
        output.push_str(": ");
        output.push_str(&value);
        output.push_str("\r\n");
    }
    output.push_str("\r\n");
    output.push_str(&response.body);
    let _ = socket.write_all(output.as_bytes()).await;
    let _ = socket.shutdown().await;
}

fn find_bytes(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    haystack
        .windows(needle.len())
        .position(|window| window == needle)
}

fn provider_config(
    kind: ProviderKind,
    base_url: &str,
    model: Option<&str>,
    has_secret: bool,
    config: Value,
) -> ProviderConfig {
    ProviderConfig {
        id: format!("provider-{}", kind as u8),
        kind,
        name: "Test provider".to_string(),
        base_url: Some(base_url.to_string()),
        model: model.map(str::to_string),
        enabled: true,
        is_default: true,
        is_fallback: false,
        has_secret,
        config,
        capabilities: crate::storage::capabilities_for_kind(kind),
    }
}

fn build_test_provider(
    config: &ProviderConfig,
    secret: Option<&str>,
) -> Arc<dyn TranslationProvider> {
    install_crypto_provider();
    providers::build_provider(config, secret.map(str::to_string), reqwest::Client::new())
        .expect("provider builds")
}

fn install_crypto_provider() {
    static ONCE: std::sync::Once = std::sync::Once::new();
    ONCE.call_once(|| {
        let _ = rustls::crypto::ring::default_provider().install_default();
    });
}

#[tokio::test]
async fn deepl_maps_request_response_and_usage() {
    let server = start_server(vec![TestResponse::json(json!({
        "translations": [{
            "detected_source_language": "EN",
            "text": "你好，世界",
            "billed_characters": 11
        }]
    }))])
    .await;
    let config = provider_config(ProviderKind::DeepL, &server.base_url, None, true, json!({}));
    let provider = build_test_provider(&config, Some("test-key"));
    let mut request = TranslateRequest::new("Hello world", LanguageTag::new("zh-CN"));
    request.source_lang = Some(LanguageTag::new("en"));
    let response = provider.translate(request).await.expect("deepl translate");

    assert_eq!(response.translated_text, "你好，世界");
    assert_eq!(
        response
            .detected_source_lang
            .as_ref()
            .map(LanguageTag::as_str),
        Some("en")
    );
    assert_eq!(response.usage.and_then(|usage| usage.characters), Some(11));
    let requests = server.requests.lock().expect("requests");
    assert_eq!(requests.len(), 1);
    assert_eq!(requests[0].method, "POST");
    assert_eq!(requests[0].path_only(), "/v2/translate");
    assert_eq!(
        requests[0].header("authorization"),
        Some("DeepL-Auth-Key test-key")
    );
    let body = requests[0].body_json();
    assert_eq!(body["text"][0], "Hello world");
    assert_eq!(body["target_lang"], "ZH-HANS");
    assert_eq!(body["source_lang"], "EN");
}

#[tokio::test]
async fn google_maps_request_response_and_decodes_entities() {
    let server = start_server(vec![TestResponse::json(json!({
        "data": {
            "translations": [{
                "translatedText": "你好 &amp; 世界",
                "detectedSourceLanguage": "en"
            }]
        }
    }))])
    .await;
    let config = provider_config(
        ProviderKind::GoogleCloud,
        &server.base_url,
        None,
        true,
        json!({}),
    );
    let provider = build_test_provider(&config, Some("test-key"));
    let mut request = TranslateRequest::new("Hello & world", LanguageTag::new("zh-CN"));
    request.source_lang = Some(LanguageTag::new("en"));
    let response = provider.translate(request).await.expect("google translate");

    assert_eq!(response.translated_text, "你好 & 世界");
    let requests = server.requests.lock().expect("requests");
    assert_eq!(requests.len(), 1);
    assert_eq!(requests[0].path_only(), "/language/translate/v2");
    assert!(requests[0].path.contains("key=test-key"));
    let body = requests[0].body_json();
    assert_eq!(body["q"], "Hello & world");
    assert_eq!(body["target"], "zh-CN");
    assert_eq!(body["source"], "en");
    assert_eq!(body["format"], "text");
}

#[tokio::test]
async fn openai_maps_chat_request_response_and_usage() {
    let server = start_server(vec![TestResponse::json(json!({
        "choices": [{"message": {"content": "你好"}}],
        "model": "gpt-test",
        "usage": {"prompt_tokens": 5, "completion_tokens": 2}
    }))])
    .await;
    let config = provider_config(
        ProviderKind::OpenAi,
        &server.base_url,
        Some("gpt-test"),
        true,
        json!({}),
    );
    let provider = build_test_provider(&config, Some("test-key"));
    let response = provider
        .translate(TranslateRequest::new("Hello", LanguageTag::new("zh-CN")))
        .await
        .expect("openai translate");

    assert_eq!(response.translated_text, "你好");
    assert_eq!(response.model.as_deref(), Some("gpt-test"));
    let usage = response.usage.expect("usage");
    assert_eq!(usage.prompt_tokens, Some(5));
    assert_eq!(usage.completion_tokens, Some(2));
    assert_eq!(usage.characters, Some(5));

    let requests = server.requests.lock().expect("requests");
    assert_eq!(requests[0].path_only(), "/v1/chat/completions");
    assert_eq!(requests[0].header("authorization"), Some("Bearer test-key"));
    let body = requests[0].body_json();
    assert_eq!(body["model"], "gpt-test");
    assert_eq!(body["temperature"], 0.0);
    assert_eq!(body["stream"], false);
    assert!(
        body["messages"][0]["content"]
            .as_str()
            .expect("system prompt")
            .contains("You are a translation engine")
    );
    assert!(
        body["messages"][1]["content"]
            .as_str()
            .expect("user prompt")
            .contains("<text>")
    );
}

#[tokio::test]
async fn openai_compatible_applies_base_url_and_extra_headers() {
    let server = start_server(vec![TestResponse::json(json!({
        "choices": [{"message": {"content": "你好"}}],
        "usage": {"prompt_tokens": 3, "completion_tokens": 1}
    }))])
    .await;
    let base_url = format!("{}/v1", server.base_url);
    let config = provider_config(
        ProviderKind::OpenAiCompatible,
        &base_url,
        Some("local-model"),
        true,
        json!({"headers": {"X-Test": "yes"}}),
    );
    let provider = build_test_provider(&config, Some("compat-key"));
    let response = provider
        .translate(TranslateRequest::new("Hello", LanguageTag::new("zh-CN")))
        .await
        .expect("compatible translate");

    assert_eq!(response.translated_text, "你好");
    let requests = server.requests.lock().expect("requests");
    assert_eq!(requests[0].path_only(), "/v1/chat/completions");
    assert_eq!(requests[0].header("x-test"), Some("yes"));
    assert_eq!(
        requests[0].header("authorization"),
        Some("Bearer compat-key")
    );
    assert_eq!(requests[0].body_json()["model"], "local-model");
}

#[tokio::test]
async fn ollama_maps_chat_request_response_and_token_usage() {
    let server = start_server(vec![TestResponse::json(json!({
        "message": {"role": "assistant", "content": "你好"},
        "model": "llama-test",
        "prompt_eval_count": 4,
        "eval_count": 2
    }))])
    .await;
    let config = provider_config(
        ProviderKind::Ollama,
        &server.base_url,
        Some("llama-test"),
        false,
        json!({}),
    );
    let provider = build_test_provider(&config, None);
    let response = provider
        .translate(TranslateRequest::new("Hello", LanguageTag::new("zh-CN")))
        .await
        .expect("ollama translate");

    assert_eq!(response.translated_text, "你好");
    let usage = response.usage.expect("usage");
    assert_eq!(usage.prompt_tokens, Some(4));
    assert_eq!(usage.completion_tokens, Some(2));
    let requests = server.requests.lock().expect("requests");
    assert_eq!(requests[0].path_only(), "/api/chat");
    let body = requests[0].body_json();
    assert_eq!(body["model"], "llama-test");
    assert_eq!(body["stream"], false);
    assert_eq!(body["options"]["temperature"], 0.0);
}

#[tokio::test]
async fn libretranslate_maps_request_response_and_optional_key() {
    let server = start_server(vec![TestResponse::json(json!({
        "translatedText": "你好",
        "detectedLanguage": {"language": "en", "confidence": 1.0}
    }))])
    .await;
    let config = provider_config(
        ProviderKind::LibreTranslate,
        &server.base_url,
        None,
        true,
        json!({}),
    );
    let provider = build_test_provider(&config, Some("libre-key"));
    let response = provider
        .translate(TranslateRequest::new("Hello", LanguageTag::new("zh-CN")))
        .await
        .expect("libretranslate translate");

    assert_eq!(response.translated_text, "你好");
    assert_eq!(
        response
            .detected_source_lang
            .as_ref()
            .map(LanguageTag::as_str),
        Some("en")
    );
    let requests = server.requests.lock().expect("requests");
    assert_eq!(requests[0].path_only(), "/translate");
    let body = requests[0].body_json();
    assert_eq!(body["q"], "Hello");
    assert_eq!(body["source"], "auto");
    assert_eq!(body["target"], "zh");
    assert_eq!(body["format"], "text");
    assert_eq!(body["api_key"], "libre-key");
}

async fn openai_error(status: u16, body: Value, headers: Vec<(&str, &str)>) -> TranslateError {
    let mut response = TestResponse::error(status, body);
    for (name, value) in headers {
        response = response.with_header(name, value);
    }
    let server = start_server(vec![response]).await;
    let config = provider_config(
        ProviderKind::OpenAi,
        &server.base_url,
        Some("gpt-test"),
        true,
        json!({}),
    );
    let provider = build_test_provider(&config, Some("test-key"));
    provider
        .translate(TranslateRequest::new("Hello", LanguageTag::new("zh-CN")))
        .await
        .expect_err("provider error")
}

#[tokio::test]
async fn provider_error_status_mapping_is_retry_aware() {
    let auth = openai_error(401, json!({"error": {"message": "bad key"}}), Vec::new()).await;
    assert_eq!(auth, TranslateError::Auth);

    let rate_limited = openai_error(
        429,
        json!({"error": {"message": "slow down"}}),
        vec![("Retry-After", "3")],
    )
    .await;
    assert_eq!(
        rate_limited,
        TranslateError::RateLimited {
            retry_after_ms: Some(3_000)
        }
    );
    assert!(rate_limited.retryable());
    assert_eq!(rate_limited.retry_after(), Some(Duration::from_secs(3)));

    let unavailable = openai_error(
        503,
        json!({"error": {"message": "maintenance"}}),
        Vec::new(),
    )
    .await;
    assert!(matches!(unavailable, TranslateError::Unavailable(_)));
    assert!(unavailable.retryable());

    let unsupported = openai_error(
        400,
        json!({"error": {"message": "target language not supported"}}),
        Vec::new(),
    )
    .await;
    assert_eq!(unsupported, TranslateError::UnsupportedLanguage);
    assert!(!unsupported.retryable());
}

#[tokio::test]
async fn provider_malformed_success_body_maps_to_parse_error() {
    let server = start_server(vec![TestResponse {
        status: 200,
        body: "not-json".to_string(),
        headers: Vec::new(),
    }])
    .await;
    let config = provider_config(
        ProviderKind::OpenAi,
        &server.base_url,
        Some("gpt-test"),
        true,
        json!({}),
    );
    let provider = build_test_provider(&config, Some("test-key"));
    let error = provider
        .translate(TranslateRequest::new("Hello", LanguageTag::new("zh-CN")))
        .await
        .expect_err("parse error");
    assert!(matches!(error, TranslateError::Parse(_)));
}

#[test]
fn cache_key_is_deterministic_and_scoped() {
    let source = LanguageTag::new("en");
    let target = LanguageTag::new("zh-CN");
    let base = translation_cache_key(
        "provider-1",
        Some("model-a"),
        Some(&source),
        &target,
        "context-a",
        PROMPT_VERSION,
        "hello",
    );
    let same = translation_cache_key(
        "provider-1",
        Some("model-a"),
        Some(&source),
        &target,
        "context-a",
        PROMPT_VERSION,
        "hello",
    );
    assert_eq!(base, same);
    assert_eq!(base.len(), 64);
    for different in [
        translation_cache_key(
            "provider-2",
            Some("model-a"),
            Some(&source),
            &target,
            "context-a",
            PROMPT_VERSION,
            "hello",
        ),
        translation_cache_key(
            "provider-1",
            Some("model-b"),
            Some(&source),
            &target,
            "context-a",
            PROMPT_VERSION,
            "hello",
        ),
        translation_cache_key(
            "provider-1",
            Some("model-a"),
            None,
            &target,
            "context-a",
            PROMPT_VERSION,
            "hello",
        ),
        translation_cache_key(
            "provider-1",
            Some("model-a"),
            Some(&source),
            &target,
            "context-b",
            PROMPT_VERSION,
            "hello",
        ),
        translation_cache_key(
            "provider-1",
            Some("model-a"),
            Some(&source),
            &target,
            "context-a",
            "v2",
            "hello",
        ),
        translation_cache_key(
            "provider-1",
            Some("model-a"),
            Some(&source),
            &target,
            "context-a",
            PROMPT_VERSION,
            "hello!",
        ),
    ] {
        assert_ne!(base, different);
    }
}

#[test]
fn placeholders_protect_urls_nicks_channels_and_code() {
    let text = "Hi @alice, see #rust and https://example.com/x plus `let x = 1;`";
    let (protected, tokens) = protect::protect_text(text);
    assert!(!protected.contains("@alice"));
    assert!(!protected.contains("#rust"));
    assert!(!protected.contains("https://"));
    assert!(!protected.contains("`let"));
    assert!(protected.contains("[[NEXUS_PROTECTED_0]]"));
    assert_eq!(tokens.restore(&protected).expect("restore"), text);
}

#[test]
fn placeholder_restore_rejects_missing_and_duplicate_tokens() {
    let (protected, tokens) = protect::protect_text("hello @alice");
    let missing = protected.replace("[[NEXUS_PROTECTED_0]]", "alice");
    assert!(tokens.restore(&missing).is_err());
    let duplicated = format!("{protected} [[NEXUS_PROTECTED_0]]");
    assert!(tokens.restore(&duplicated).is_err());
}

#[test]
fn context_placeholders_use_unique_indices_without_restoring_them() {
    let mut protector = Protector::new();
    let main = protector.protect("hello @alice");
    let context = protector.protect_context("see #rust");
    assert!(main.contains("[[NEXUS_PROTECTED_0]]"));
    assert!(context.contains("[[NEXUS_PROTECTED_1]]"));
    assert_eq!(
        protector.finish(&main).expect("restore main"),
        "hello @alice"
    );
}

fn sample_server() -> ServerConfig {
    ServerConfig {
        id: "server-1".to_string(),
        name: "Test server".to_string(),
        host: "irc.example.test".to_string(),
        port: 6697,
        tls: true,
        tls_server_name: None,
        nick: "tester".to_string(),
        alt_nicks: Vec::new(),
        auto_join_channels: Vec::new(),
        encoding: "utf-8".to_string(),
        username: "tester".to_string(),
        realname: "Tester".to_string(),
        auth_method: crate::models::AuthMethod::None,
        sasl_account: None,
        sasl_mechanism: None,
        has_nick_password: false,
        has_server_password: false,
        auto_connect: false,
        client_cert_path: None,
        proxy_id: None,
        send_interval_ms: crate::models::DEFAULT_SEND_INTERVAL_MS,
    }
}

fn sample_conversation(provider_id: &str) -> Conversation {
    Conversation {
        id: "conversation-1".to_string(),
        server_id: "server-1".to_string(),
        kind: ConversationKind::Channel,
        name: "#rust".to_string(),
        name_key: "#rust".to_string(),
        topic: None,
        is_joined: true,
        is_favorite: false,
        sort_order: 0,
        unread_count: 0,
        mention_count: 0,
        translation_enabled: true,
        target_lang: Some("zh-CN".to_string()),
        display_mode: DisplayMode::Bilingual,
        provider_id: Some(provider_id.to_string()),
        context_enabled: false,
    }
}

fn sample_message() -> Message {
    Message {
        id: "message-1".to_string(),
        server_id: "server-1".to_string(),
        conversation_id: Some("conversation-1".to_string()),
        sender: Some("alice".to_string()),
        sender_user: Some("alice".to_string()),
        sender_host: Some("example.test".to_string()),
        kind: MessageKind::Privmsg,
        content: "Hello there".to_string(),
        raw_line: None,
        timestamp: now_ms(),
        server_msgid: None,
        is_own: false,
        is_history: false,
        translation: None,
    }
}

async fn test_service(server: &TestServer) -> (TempDir, Arc<Storage>, TranslationService) {
    install_crypto_provider();
    let directory = tempfile::tempdir().expect("temp dir");
    let storage = Arc::new(
        Storage::connect(&directory.path().join("nexusirc.db"))
            .await
            .expect("storage"),
    );
    storage
        .save_server(&sample_server())
        .await
        .expect("save server");
    let provider = provider_config(
        ProviderKind::Ollama,
        &server.base_url,
        Some("llama-test"),
        false,
        json!({}),
    );
    storage
        .save_provider(&provider)
        .await
        .expect("save provider");
    storage
        .save_conversation(&sample_conversation(&provider.id))
        .await
        .expect("save conversation");
    storage
        .insert_message(&sample_message())
        .await
        .expect("save message");
    let credentials: Arc<dyn SecretStore> = Arc::new(MemorySecretStore::new());
    let service = TranslationService::with_config(
        Arc::clone(&storage),
        credentials,
        reqwest::Client::new(),
        EventBus::new(32),
        TranslationConfig {
            retry_base_ms: 10,
            ..TranslationConfig::default()
        },
    );
    (directory, storage, service)
}

#[tokio::test]
async fn concurrent_identical_translations_dedupe_in_flight() {
    let server = start_server(vec![
        TestResponse::json(json!({
            "message": {"role": "assistant", "content": "你好"},
            "model": "llama-test",
            "prompt_eval_count": 3,
            "eval_count": 1
        })),
        TestResponse::json(json!({
            "message": {"role": "assistant", "content": "你好"},
            "model": "llama-test",
            "prompt_eval_count": 3,
            "eval_count": 1
        })),
    ])
    .await;
    let (_directory, storage, service) = test_service(&server).await;
    let provider_id = storage
        .list_providers()
        .await
        .expect("providers")
        .into_iter()
        .next()
        .expect("provider")
        .id;
    let request = TranslateMessageRequest {
        message_id: "message-1".to_string(),
        provider_id: None,
        target_lang: Some("zh-CN".to_string()),
        force: false,
    };
    let (left, right) = tokio::join!(
        service.translate_message(request.clone()),
        service.translate_message(request)
    );
    let left = left.expect("left translation");
    let right = right.expect("right translation");
    assert_eq!(left.status, TranslationStatus::Success);
    assert_eq!(right.status, TranslationStatus::Success);
    assert_eq!(left.content.as_deref(), Some("你好"));
    assert_eq!(right.content.as_deref(), Some("你好"));
    assert_eq!(server.requests.lock().expect("requests").len(), 1);

    let (usage_requests, usage_errors): (i64, i64) =
        sqlx::query_as("SELECT requests, errors FROM provider_usage WHERE provider_id = ?")
            .bind(&provider_id)
            .fetch_one(storage.pool())
            .await
            .expect("usage row");
    assert_eq!((usage_requests, usage_errors), (1, 0));
    let cached: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM translation_cache")
        .fetch_one(storage.pool())
        .await
        .expect("cache rows");
    assert_eq!(cached, 1);

    let stored = storage
        .get_message("message-1")
        .await
        .expect("get message")
        .expect("message");
    assert_eq!(stored.content, "Hello there");
    assert_eq!(
        stored.translation.expect("translation").content.as_deref(),
        Some("你好")
    );
}

#[tokio::test]
async fn test_provider_health_check_uses_ollama_tags_endpoint() {
    let server = start_server(vec![TestResponse::json(json!({"models": []}))]).await;
    let (_directory, storage, service) = test_service(&server).await;
    let provider_id = storage
        .list_providers()
        .await
        .expect("providers")
        .into_iter()
        .next()
        .expect("provider")
        .id;
    let health = service
        .test_provider(&provider_id)
        .await
        .expect("provider health");
    assert_eq!(health.status, ProviderHealthStatus::Ok);
    assert_eq!(health.provider_id, provider_id);
    let requests = server.requests.lock().expect("requests");
    assert_eq!(requests.len(), 1);
    assert_eq!(requests[0].path_only(), "/api/tags");
}

struct CountingSecretStore {
    inner: MemorySecretStore,
    gets: std::sync::atomic::AtomicUsize,
}

#[async_trait::async_trait]
impl SecretStore for CountingSecretStore {
    async fn set(&self, key: &str, value: &str) -> crate::error::AppResult<()> {
        self.inner.set(key, value).await
    }

    async fn get(&self, key: &str) -> crate::error::AppResult<Option<String>> {
        self.gets.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        self.inner.get(key).await
    }

    async fn delete(&self, key: &str) -> crate::error::AppResult<()> {
        self.inner.delete(key).await
    }
}

#[tokio::test]
async fn loaded_providers_are_cached_until_invalidated() {
    let directory = tempfile::tempdir().expect("temp dir");
    let storage = Arc::new(
        Storage::connect(&directory.path().join("nexusirc.db"))
            .await
            .expect("storage"),
    );
    let provider = provider_config(
        ProviderKind::Ollama,
        "http://127.0.0.1:9",
        Some("llama-test"),
        false,
        json!({}),
    );
    storage
        .save_provider(&provider)
        .await
        .expect("save provider");
    let key = format!("provider/{}/api_key", provider.id);
    storage
        .set_provider_secret_ref(&provider.id, Some(&key))
        .await
        .expect("secret ref");
    let credentials = Arc::new(CountingSecretStore {
        inner: MemorySecretStore::new(),
        gets: std::sync::atomic::AtomicUsize::new(0),
    });
    credentials.set(&key, "secret").await.expect("set secret");
    let service = TranslationService::new(
        Arc::clone(&storage),
        Arc::clone(&credentials) as Arc<dyn SecretStore>,
        reqwest::Client::new(),
        EventBus::new(8),
    );
    let gets = || credentials.gets.load(std::sync::atomic::Ordering::SeqCst);

    load_provider(&service.inner, Some(&provider.id))
        .await
        .expect("first load");
    load_provider(&service.inner, Some(&provider.id))
        .await
        .expect("cached load");
    assert_eq!(gets(), 1, "second load must not touch the keychain");

    load_provider(&service.inner, None).await.expect("default");
    load_provider(&service.inner, None)
        .await
        .expect("default cached");
    assert_eq!(gets(), 2);

    service.invalidate_providers();
    load_provider(&service.inner, Some(&provider.id))
        .await
        .expect("reload after invalidation");
    assert_eq!(gets(), 3);
}

async fn empty_translation_service() -> (TempDir, TranslationService) {
    install_crypto_provider();
    let directory = tempfile::tempdir().expect("temp dir");
    let storage = Arc::new(
        Storage::connect(&directory.path().join("nexusirc.db"))
            .await
            .expect("storage"),
    );
    let credentials: Arc<dyn SecretStore> = Arc::new(MemorySecretStore::new());
    let service = TranslationService::new(
        storage,
        credentials,
        reqwest::Client::new(),
        EventBus::new(8),
    );
    (directory, service)
}

#[test]
fn parses_openai_and_ollama_model_lists() {
    assert_eq!(
        parse_model_ids(r#"{"data":[{"id":"gpt-b"},{"id":"gpt-a"},{"id":"gpt-a"}]}"#)
            .expect("openai models"),
        vec!["gpt-a", "gpt-b"]
    );
    assert_eq!(
        parse_model_ids(
            r#"{"models":[{"name":"llama3.1:latest"},{"model":"qwen2.5"},{"name":""}]}"#
        )
        .expect("ollama models"),
        vec!["llama3.1:latest", "qwen2.5"]
    );
    assert!(parse_model_ids(r#"{"data":[]}"#).is_err());
}

#[tokio::test]
async fn lists_openai_compatible_models_with_current_secret() {
    let server = start_server(vec![TestResponse::json(json!({
        "data": [{"id": "gpt-b"}, {"id": "gpt-a"}]
    }))])
    .await;
    let (_directory, service) = empty_translation_service().await;
    let models = service
        .list_models(ProviderModelsRequest {
            id: None,
            kind: ProviderKind::OpenAiCompatible,
            base_url: Some(server.base_url.clone()),
            secret: Some("test-key".to_string()),
            config: json!({}),
        })
        .await
        .expect("list models");
    assert_eq!(models, vec!["gpt-a", "gpt-b"]);

    let requests = server
        .requests
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    assert_eq!(requests[0].path_only(), "/v1/models");
    assert_eq!(requests[0].header("authorization"), Some("Bearer test-key"));
}

#[tokio::test]
async fn lists_ollama_models_from_tags_endpoint() {
    let server = start_server(vec![TestResponse::json(json!({
        "models": [{"name": "llama3.1:latest"}, {"model": "qwen2.5"}]
    }))])
    .await;
    let (_directory, service) = empty_translation_service().await;
    let models = service
        .list_models(ProviderModelsRequest {
            id: None,
            kind: ProviderKind::Ollama,
            base_url: Some(server.base_url.clone()),
            secret: None,
            config: json!({}),
        })
        .await
        .expect("list models");
    assert_eq!(models, vec!["llama3.1:latest", "qwen2.5"]);

    let requests = server
        .requests
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    assert_eq!(requests[0].path_only(), "/api/tags");
}

#[tokio::test]
async fn model_discovery_reuses_saved_provider_secret() {
    let server = start_server(vec![TestResponse::json(json!({
        "data": [{"id": "gpt-saved"}]
    }))])
    .await;
    let directory = tempfile::tempdir().expect("temp dir");
    let storage = Arc::new(
        Storage::connect(&directory.path().join("nexusirc.db"))
            .await
            .expect("storage"),
    );
    let provider = provider_config(
        ProviderKind::OpenAiCompatible,
        &server.base_url,
        Some("model-a"),
        true,
        json!({}),
    );
    storage
        .save_provider(&provider)
        .await
        .expect("save provider");
    let key = format!("provider/{}/api_key", provider.id);
    storage
        .set_provider_secret_ref(&provider.id, Some(&key))
        .await
        .expect("secret ref");
    let credentials = Arc::new(MemorySecretStore::new());
    credentials
        .set(&key, "stored-key")
        .await
        .expect("set secret");
    let service = TranslationService::new(
        storage,
        credentials as Arc<dyn SecretStore>,
        reqwest::Client::new(),
        EventBus::new(8),
    );

    let models = service
        .list_models(ProviderModelsRequest {
            id: Some(provider.id),
            kind: ProviderKind::OpenAiCompatible,
            base_url: None,
            secret: None,
            config: json!({}),
        })
        .await
        .expect("list models");
    assert_eq!(models, vec!["gpt-saved"]);
    let requests = server
        .requests
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    assert_eq!(
        requests[0].header("authorization"),
        Some("Bearer stored-key")
    );
}

#[tokio::test]
async fn default_provider_selection_requires_default_or_fallback_flag() {
    let server = start_server(vec![TestResponse::json(json!({"models": []}))]).await;
    let (_directory, service) = empty_translation_service().await;
    let mut provider = provider_config(
        ProviderKind::Ollama,
        &server.base_url,
        Some("llama-test"),
        false,
        json!({}),
    );
    provider.is_default = false;
    provider.is_fallback = false;
    service
        .inner
        .storage
        .save_provider(&provider)
        .await
        .expect("save provider");

    let error = match load_provider(&service.inner, None).await {
        Ok(_) => panic!("non-default provider must not be auto-selected"),
        Err(error) => error,
    };
    assert_eq!(error.code, "unavailable");
}

#[tokio::test]
async fn allow_cloud_translation_false_blocks_cloud_but_allows_local_ollama() {
    let (_directory, service) = empty_translation_service().await;
    let mut prefs = service
        .inner
        .storage
        .get_preferences()
        .await
        .expect("preferences");
    prefs.allow_cloud_translation = false;
    service
        .inner
        .storage
        .save_preferences(&prefs)
        .await
        .expect("save preferences");

    let cloud = provider_config(
        ProviderKind::OpenAi,
        "https://api.openai.com",
        Some("gpt-4o-mini"),
        false,
        json!({}),
    );
    service
        .inner
        .storage
        .save_provider(&cloud)
        .await
        .expect("save cloud");
    let err = match load_provider(&service.inner, Some(&cloud.id)).await {
        Ok(_) => panic!("cloud provider should be blocked"),
        Err(error) => error,
    };
    assert_eq!(err.code, "translation_privacy");

    let local = provider_config(
        ProviderKind::Ollama,
        "http://127.0.0.1:11434",
        Some("qwen2.5"),
        false,
        json!({}),
    );
    service
        .inner
        .storage
        .save_provider(&local)
        .await
        .expect("save local");
    assert!(load_provider(&service.inner, Some(&local.id)).await.is_ok());
}

#[tokio::test]
async fn model_discovery_does_not_send_saved_secret_to_changed_origin() {
    let original_server = start_server(vec![]).await;
    let other_server = start_server(vec![TestResponse::json(json!({
        "data": [{"id": "gpt-other"}]
    }))])
    .await;
    let directory = tempfile::tempdir().expect("temp dir");
    let storage = Arc::new(
        Storage::connect(&directory.path().join("nexusirc.db"))
            .await
            .expect("storage"),
    );
    let provider = provider_config(
        ProviderKind::OpenAiCompatible,
        &original_server.base_url,
        Some("model-a"),
        true,
        json!({}),
    );
    storage
        .save_provider(&provider)
        .await
        .expect("save provider");
    let key = format!("provider/{}/api_key", provider.id);
    storage
        .set_provider_secret_ref(&provider.id, Some(&key))
        .await
        .expect("secret ref");
    let credentials = Arc::new(MemorySecretStore::new());
    credentials
        .set(&key, "stored-key")
        .await
        .expect("set secret");
    let service = TranslationService::new(
        storage,
        credentials as Arc<dyn SecretStore>,
        reqwest::Client::new(),
        EventBus::new(8),
    );

    let models = service
        .list_models(ProviderModelsRequest {
            id: Some(provider.id),
            kind: ProviderKind::OpenAiCompatible,
            base_url: Some(other_server.base_url.clone()),
            secret: None,
            config: json!({}),
        })
        .await
        .expect("list models");
    assert_eq!(models, vec!["gpt-other"]);
    let requests = other_server
        .requests
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    assert_eq!(requests[0].header("authorization"), None);
}
