pub mod filters;
pub mod language;
pub mod protect;
pub mod provider;
pub mod providers;

#[cfg(test)]
mod tests;

use crate::error::{AppError, AppResult};
use crate::events::{AppEvent, EventBus};
use crate::models::{
    Conversation, DraftTranslationRequest, Message, MessageKind, ProviderConfig, ProviderHealth,
    ProviderHealthStatus, ProviderKind, ProviderModelsRequest, TranslateMessageRequest,
    TranslationResult, TranslationStatus, TranslationView, now_ms,
};
use crate::security::SecretStore;
use crate::storage::SharedStorage;
use crate::translation::filters::DEFAULT_TARGET_LANG;
use crate::translation::language::detect_language;
use crate::translation::protect::Protector;
use crate::translation::provider::{
    ContextMessage, LanguageTag, TranslateError, TranslateRequest, TranslateResponse,
    TranslationProvider,
};
use crate::translation::providers::common;
use futures_util::FutureExt;
use reqwest::header::{AUTHORIZATION, HeaderMap, HeaderName, HeaderValue};
use serde_json::Value;
use sha2::{Digest, Sha256};
use sqlx::Row;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::sync::{Semaphore, mpsc, watch};

pub const PROMPT_VERSION: &str = "nexus-translation-v1";

#[derive(Debug, Clone)]
pub struct TranslationConfig {
    pub queue_capacity: usize,
    pub global_concurrency: usize,
    pub per_provider_concurrency: usize,
    pub timeout_ms: u64,
    pub max_attempts: u32,
    pub retry_base_ms: u64,
    pub max_retry_delay_ms: u64,
}

impl Default for TranslationConfig {
    fn default() -> Self {
        Self {
            queue_capacity: 256,
            global_concurrency: 4,
            per_provider_concurrency: 2,
            timeout_ms: 30_000,
            max_attempts: 3,
            retry_base_ms: 500,
            max_retry_delay_ms: 30_000,
        }
    }
}

pub struct TranslationService {
    inner: Arc<TranslationInner>,
    queue: mpsc::Sender<TranslationJob>,
}

struct TranslationJob {
    message: Arc<Message>,
    conversation: Arc<Conversation>,
}

struct TranslationInner {
    storage: SharedStorage,
    credentials: Arc<dyn SecretStore>,
    http: reqwest::Client,
    events: EventBus,
    config: TranslationConfig,
    global_semaphore: Arc<Semaphore>,
    /// Bounds how many queued auto-translation jobs may run at once. The
    /// worker takes a slot *before* spawning, so a busy channel backs up in
    /// the bounded queue instead of spawning unbounded tasks.
    job_slots: Arc<Semaphore>,
    provider_semaphores: Mutex<HashMap<String, Arc<Semaphore>>>,
    in_flight: Arc<Mutex<HashMap<String, InFlightEntry>>>,
    /// Built providers by id (or `DEFAULT_PROVIDER_KEY`), so a busy channel
    /// does not hit the keychain (and its authorization prompt on unsigned
    /// builds) plus two database queries for every message.
    provider_cache: Mutex<HashMap<String, LoadedProvider>>,
    /// Bumped by `invalidate_providers`; an entry built under an older
    /// generation is not cached, so a concurrent save can't be undone.
    provider_generation: std::sync::atomic::AtomicU64,
}

const DEFAULT_PROVIDER_KEY: &str = "\0default";

struct InFlightEntry {
    tx: watch::Sender<bool>,
}

struct InFlightGuard {
    map: Arc<Mutex<HashMap<String, InFlightEntry>>>,
    key: String,
}

impl Drop for InFlightGuard {
    fn drop(&mut self) {
        let mut map = self
            .map
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(entry) = map.remove(&self.key) {
            let _ = entry.tx.send(true);
        }
    }
}

enum InFlightMode {
    Leader(InFlightGuard),
    Follower(watch::Receiver<bool>),
}

#[derive(Clone)]
struct LoadedProvider {
    config: ProviderConfig,
    provider: Arc<dyn TranslationProvider>,
}

#[derive(Debug, Clone)]
struct CachedTranslation {
    text: String,
    source_lang: Option<String>,
    model: Option<String>,
}

impl TranslationService {
    pub fn new(
        storage: SharedStorage,
        credentials: Arc<dyn SecretStore>,
        http: reqwest::Client,
        events: EventBus,
    ) -> Self {
        Self::with_config(
            storage,
            credentials,
            http,
            events,
            TranslationConfig::default(),
        )
    }

    pub fn with_config(
        storage: SharedStorage,
        credentials: Arc<dyn SecretStore>,
        http: reqwest::Client,
        events: EventBus,
        config: TranslationConfig,
    ) -> Self {
        let inner = Arc::new(TranslationInner {
            storage,
            credentials,
            http,
            events,
            global_semaphore: Arc::new(Semaphore::new(config.global_concurrency.max(1))),
            job_slots: Arc::new(Semaphore::new(config.global_concurrency.max(1))),
            provider_semaphores: Mutex::new(HashMap::new()),
            in_flight: Arc::new(Mutex::new(HashMap::new())),
            provider_cache: Mutex::new(HashMap::new()),
            provider_generation: std::sync::atomic::AtomicU64::new(0),
            config: config.clone(),
        });
        let (queue, receiver) = mpsc::channel(config.queue_capacity.max(1));
        let worker_inner = Arc::clone(&inner);
        tokio::spawn(async move {
            run_worker(worker_inner, receiver).await;
        });
        Self { inner, queue }
    }

    /// Drops every cached provider. Call after a provider, its secret, or the
    /// default/fallback choice changes.
    pub fn invalidate_providers(&self) {
        self.inner
            .provider_generation
            .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        self.inner
            .provider_cache
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clear();
    }

    pub fn enqueue_message(&self, message: &Message, conversation: &Conversation) {
        if !conversation.translation_enabled || filters::is_service_conversation(conversation) {
            return;
        }
        let target = target_for(conversation);
        if !filters::should_auto_translate(message, &target) {
            return;
        }
        let job = TranslationJob {
            message: Arc::new(message.clone()),
            conversation: Arc::new(conversation.clone()),
        };
        match self.queue.try_send(job) {
            Ok(()) => {}
            Err(mpsc::error::TrySendError::Full(_)) => {
                tracing::debug!("translation queue is full; dropping low-priority job");
            }
            Err(mpsc::error::TrySendError::Closed(_)) => {
                tracing::warn!("translation queue is closed");
            }
        }
    }

    pub async fn translate_message(
        &self,
        request: TranslateMessageRequest,
    ) -> AppResult<TranslationView> {
        let message = self
            .inner
            .storage
            .get_message(&request.message_id)
            .await?
            .ok_or_else(|| AppError::not_found("找不到消息"))?;
        if message.content.trim().is_empty() {
            return Err(AppError::invalid("消息内容为空"));
        }
        let conversation = match message.conversation_id.as_deref() {
            Some(conversation_id) => {
                self.inner
                    .storage
                    .get_conversation_light(conversation_id)
                    .await?
            }
            None => None,
        };
        let target = request
            .target_lang
            .as_deref()
            .map(LanguageTag::new)
            .filter(|tag| !tag.as_str().is_empty())
            .or_else(|| {
                conversation
                    .as_ref()
                    .and_then(|conversation| conversation.target_lang.as_deref())
                    .map(LanguageTag::new)
            })
            .unwrap_or_else(|| LanguageTag::new(DEFAULT_TARGET_LANG));
        let provider_id = request.provider_id.as_deref().or_else(|| {
            conversation
                .as_ref()
                .and_then(|conversation| conversation.provider_id.as_deref())
        });
        let provider = load_provider(&self.inner, provider_id).await?;
        if !request.force
            && let Some(existing) = message.translation.as_ref()
        {
            let same_target = existing
                .target_lang
                .as_deref()
                .map(LanguageTag::new)
                .is_some_and(|tag| tag.is_same_language(&target));
            let same_provider =
                existing.provider_id.as_deref() == Some(provider.config.id.as_str());
            if existing.status == TranslationStatus::Success && same_target && same_provider {
                return Ok(existing.clone());
            }
        }
        run_message_translation(
            &self.inner,
            &message,
            conversation.as_ref(),
            &provider,
            &target,
            request.force,
        )
        .await
    }

    pub async fn translate_draft(
        &self,
        request: DraftTranslationRequest,
    ) -> AppResult<TranslationResult> {
        if request.text.trim().is_empty() {
            return Err(AppError::invalid("草稿内容为空"));
        }
        let target = LanguageTag::new(request.target_lang);
        if target.as_str().is_empty() {
            return Err(AppError::invalid("目标语言不能为空"));
        }
        let source = request
            .source_lang
            .as_deref()
            .map(LanguageTag::new)
            .filter(|tag| !tag.as_str().is_empty());
        let provider = load_provider(&self.inner, request.provider_id.as_deref()).await?;
        if let Some(error) = content_too_large(&provider, &request.text) {
            return Err(AppError::from(error));
        }
        if source
            .as_ref()
            .is_some_and(|source| source.is_same_language(&target))
        {
            return Ok(TranslationResult {
                text: request.text,
                detected_source_lang: source.map(|tag| tag.as_str().to_string()),
                provider_id: provider.config.id.clone(),
                provider_name: provider.config.name.clone(),
                model: provider_model(&provider),
                latency_ms: 0,
            });
        }

        let started = Instant::now();
        let key = translation_cache_key(
            &provider.config.id,
            provider.provider.model(),
            source.as_ref(),
            &target,
            "",
            PROMPT_VERSION,
            &request.text,
        );
        if let Some(cached) = get_cached_details(&self.inner, &key).await? {
            return Ok(TranslationResult {
                text: cached.text,
                detected_source_lang: cached
                    .source_lang
                    .or_else(|| source.as_ref().map(|source| source.as_str().to_string())),
                provider_id: provider.config.id.clone(),
                provider_name: provider.config.name.clone(),
                model: cached.model.or_else(|| provider_model(&provider)),
                latency_ms: 0,
            });
        }

        let guard = loop {
            match acquire_in_flight(&self.inner.in_flight, &key) {
                InFlightMode::Leader(leader) => {
                    break leader;
                }
                InFlightMode::Follower(mut receiver) => {
                    let _ = receiver.changed().await;
                    if let Some(cached) = get_cached_details(&self.inner, &key).await? {
                        return Ok(TranslationResult {
                            text: cached.text,
                            detected_source_lang: cached.source_lang.or_else(|| {
                                source.as_ref().map(|source| source.as_str().to_string())
                            }),
                            provider_id: provider.config.id.clone(),
                            provider_name: provider.config.name.clone(),
                            model: cached.model.or_else(|| provider_model(&provider)),
                            latency_ms: 0,
                        });
                    }
                }
            }
        };
        let _guard = guard;

        let mut protector = Protector::new();
        let protected_text = protector.protect(&request.text);
        let mut translate_request = TranslateRequest::new(protected_text, target.clone());
        translate_request.source_lang = source.clone();
        translate_request.timeout_ms = self.inner.config.timeout_ms;
        translate_request.glossary_id = provider
            .config
            .config
            .get("glossary_id")
            .and_then(serde_json::Value::as_str)
            .map(str::to_string);
        let characters = request.text.chars().count() as u64;
        let response = call_with_retries(&self.inner, &provider, translate_request, characters)
            .await
            .map_err(AppError::from)?;
        let translated = protector
            .finish(&response.translated_text)
            .map_err(|message| AppError::new("translation_parse_error", message))?;
        let detected_source_lang = response
            .detected_source_lang
            .as_ref()
            .or(source.as_ref())
            .map(|tag| tag.as_str().to_string());
        let model = response.model.clone().or_else(|| provider_model(&provider));
        let _ = self
            .inner
            .storage
            .cache_translation(
                &key,
                &request.text,
                detected_source_lang.as_deref(),
                target.as_str(),
                &provider.config.id,
                model.as_deref(),
                &translated,
            )
            .await;
        Ok(TranslationResult {
            text: translated,
            detected_source_lang,
            provider_id: provider.config.id.clone(),
            provider_name: provider.config.name.clone(),
            model,
            latency_ms: started.elapsed().as_millis() as u64,
        })
    }

    pub async fn test_provider(&self, provider_id: &str) -> AppResult<ProviderHealth> {
        let provider = match load_provider(&self.inner, Some(provider_id)).await {
            Ok(provider) => provider,
            Err(error) if error.code == "not_found" => return Err(error),
            Err(error) => {
                let health = ProviderHealth {
                    provider_id: provider_id.to_string(),
                    status: ProviderHealthStatus::Error,
                    message: Some(error.message),
                    latency_ms: None,
                };
                self.inner.events.emit(AppEvent::ProviderHealthChanged {
                    health: health.clone(),
                });
                return Ok(health);
            }
        };
        let started = Instant::now();
        let result =
            tokio::time::timeout(Duration::from_secs(10), provider.provider.health_check()).await;
        let health = match result {
            Ok(Ok(())) => ProviderHealth {
                provider_id: provider.config.id.clone(),
                status: ProviderHealthStatus::Ok,
                message: None,
                latency_ms: Some(started.elapsed().as_millis() as u64),
            },
            Ok(Err(error)) => ProviderHealth {
                provider_id: provider.config.id.clone(),
                status: ProviderHealthStatus::Error,
                message: Some(error.to_string()),
                latency_ms: Some(started.elapsed().as_millis() as u64),
            },
            Err(_) => ProviderHealth {
                provider_id: provider.config.id.clone(),
                status: ProviderHealthStatus::Error,
                message: Some("健康检查超时".to_string()),
                latency_ms: Some(started.elapsed().as_millis() as u64),
            },
        };
        self.inner.events.emit(AppEvent::ProviderHealthChanged {
            health: health.clone(),
        });
        Ok(health)
    }

    pub async fn list_models(&self, request: ProviderModelsRequest) -> AppResult<Vec<String>> {
        let existing = match request
            .id
            .as_deref()
            .map(str::trim)
            .filter(|id| !id.is_empty())
        {
            Some(id) => self.inner.storage.get_provider(id).await?,
            None => None,
        };
        let config = if request
            .config
            .as_object()
            .is_some_and(|object| !object.is_empty())
        {
            request.config
        } else {
            existing
                .as_ref()
                .map(|provider| provider.config.clone())
                .unwrap_or(Value::Null)
        };
        let requested_base_url = request
            .base_url
            .map(|value| value.trim().to_string())
            .filter(|value| !value.is_empty());
        let base_url = requested_base_url.clone().or_else(|| {
            existing
                .as_ref()
                .and_then(|provider| provider.base_url.clone())
        });
        let secret = match request
            .secret
            .map(|value| value.trim().to_string())
            .filter(|value| !value.is_empty())
        {
            Some(secret) => Some(secret),
            None => match existing.as_ref() {
                Some(provider) => {
                    let default_base = |kind: ProviderKind| match kind {
                        ProviderKind::OpenAi => Some("https://api.openai.com"),
                        ProviderKind::Ollama => Some("http://127.0.0.1:11434"),
                        _ => None,
                    };
                    let effective_req = base_url.as_deref().or_else(|| default_base(request.kind));
                    let effective_existing = provider
                        .base_url
                        .as_deref()
                        .or_else(|| default_base(provider.kind));
                    if provider.kind == request.kind
                        && common::same_origin(effective_req, effective_existing)
                    {
                        self.load_provider_secret(&provider.id).await?
                    } else {
                        None
                    }
                }
                None => None,
            },
        };
        let allow_insecure = common::allows_insecure_http(&config);

        match request.kind {
            ProviderKind::OpenAi => {
                let secret = secret.ok_or_else(|| {
                    AppError::new("translation_auth", "获取 OpenAI 模型需要接口密钥")
                })?;
                let base = base_url.unwrap_or_else(|| "https://api.openai.com".to_string());
                let base = common::validate_base_url(&base, false).map_err(AppError::from)?;
                let headers = model_headers(Some(&secret), &config)?;
                fetch_model_ids(&self.inner.http, &common::openai_models_url(&base), headers).await
            }
            ProviderKind::OpenAiCompatible => {
                let base =
                    base_url.ok_or_else(|| AppError::invalid("OpenAI 兼容服务需要接口地址"))?;
                let base =
                    common::validate_base_url(&base, allow_insecure).map_err(AppError::from)?;
                let headers = model_headers(secret.as_deref(), &config)?;
                fetch_model_ids(&self.inner.http, &common::openai_models_url(&base), headers).await
            }
            ProviderKind::Ollama => {
                let base = base_url.unwrap_or_else(|| "http://127.0.0.1:11434".to_string());
                let base =
                    common::validate_base_url(&base, allow_insecure).map_err(AppError::from)?;
                let headers = model_headers(None, &config)?;
                fetch_model_ids(&self.inner.http, &common::ollama_tags_url(&base), headers).await
            }
            _ => Err(AppError::invalid("该翻译服务商不提供模型列表")),
        }
    }

    async fn load_provider_secret(&self, provider_id: &str) -> AppResult<Option<String>> {
        let Some(secret_ref) = self.inner.storage.provider_secret_ref(provider_id).await? else {
            return Ok(None);
        };
        let key = resolve_secret_ref(&secret_ref);
        self.inner.credentials.get(&key).await
    }
}

async fn run_worker(inner: Arc<TranslationInner>, mut receiver: mpsc::Receiver<TranslationJob>) {
    while let Some(job) = receiver.recv().await {
        let Ok(slot) = Arc::clone(&inner.job_slots).acquire_owned().await else {
            break;
        };
        let inner = Arc::clone(&inner);
        tokio::spawn(async move {
            let _slot = slot;
            match std::panic::AssertUnwindSafe(process_job(inner, job))
                .catch_unwind()
                .await
            {
                Ok(Ok(())) => {}
                Ok(Err(error)) => {
                    tracing::warn!(%error, "translation job failed");
                }
                Err(payload) => {
                    let message = if let Some(msg) = payload.downcast_ref::<&str>() {
                        (*msg).to_string()
                    } else if let Some(msg) = payload.downcast_ref::<String>() {
                        msg.clone()
                    } else {
                        "unknown panic".to_string()
                    };
                    tracing::error!(panic = %message, "translation worker panicked; isolating failure");
                }
            }
        });
    }
}

async fn process_job(inner: Arc<TranslationInner>, job: TranslationJob) -> AppResult<()> {
    let target = target_for(&job.conversation);
    if filters::is_service_conversation(&job.conversation)
        || !filters::should_auto_translate(&job.message, &target)
    {
        return Ok(());
    }
    let provider = match load_provider(&inner, job.conversation.provider_id.as_deref()).await {
        Ok(provider) => provider,
        Err(error)
            if error.code == "unavailable"
                || error.code == "not_found"
                || error.code == "translation_auth" =>
        {
            tracing::debug!(%error, "translation skipped");
            return Ok(());
        }
        Err(error) => return Err(error),
    };
    if content_too_large(&provider, &job.message.content).is_some() {
        return Ok(());
    }
    run_message_translation(
        &inner,
        &job.message,
        Some(&job.conversation),
        &provider,
        &target,
        false,
    )
    .await
    .map(|_| ())
}

async fn run_message_translation(
    inner: &Arc<TranslationInner>,
    message: &Message,
    conversation: Option<&Conversation>,
    provider: &LoadedProvider,
    target: &LanguageTag,
    force: bool,
) -> AppResult<TranslationView> {
    let detected = detect_language(&message.content);
    if let Some(error) = content_too_large(provider, &message.content) {
        let view = error_view(provider, target, detected, &error);
        persist_and_emit(inner, &message.id, &view).await;
        return Ok(view);
    }
    let context = match conversation.filter(|conversation| conversation.context_enabled) {
        Some(conversation) => load_context(inner, conversation, message).await?,
        None => Vec::new(),
    };
    let context_hash = context_hash(&context);
    let key = translation_cache_key(
        &provider.config.id,
        provider.provider.model(),
        None,
        target,
        &context_hash,
        PROMPT_VERSION,
        &message.content,
    );

    if !force && let Some(cached) = get_cached_details(inner, &key).await? {
        let view = cached_view(provider, target, detected.clone(), cached);
        persist_and_emit(inner, &message.id, &view).await;
        return Ok(view);
    }

    let guard = if force {
        None
    } else {
        Some(loop {
            match acquire_in_flight(&inner.in_flight, &key) {
                InFlightMode::Leader(leader) => {
                    break leader;
                }
                InFlightMode::Follower(mut receiver) => {
                    let _ = receiver.changed().await;
                    if let Some(cached) = get_cached_details(inner, &key).await? {
                        let view = cached_view(provider, target, detected.clone(), cached);
                        persist_and_emit(inner, &message.id, &view).await;
                        return Ok(view);
                    }
                }
            }
        })
    };
    let _guard = guard;

    let mut protector = Protector::new();
    let protected_text = protector.protect(&message.content);
    let protected_context = context
        .iter()
        .map(|context_message| ContextMessage {
            sender: context_message.sender.clone(),
            text: protector.protect_context(&context_message.text),
        })
        .collect::<Vec<_>>();
    let mut translate_request = TranslateRequest::new(protected_text, target.clone());
    translate_request.context = protected_context;
    translate_request.timeout_ms = inner.config.timeout_ms;
    translate_request.glossary_id = provider
        .config
        .config
        .get("glossary_id")
        .and_then(serde_json::Value::as_str)
        .map(str::to_string);
    let characters = message.content.chars().count() as u64;

    let response = match call_with_retries(inner, provider, translate_request, characters).await {
        Ok(response) => response,
        Err(error) => {
            let view = error_view(provider, target, detected, &error);
            persist_and_emit(inner, &message.id, &view).await;
            return Ok(view);
        }
    };
    let translated = match protector.finish(&response.translated_text) {
        Ok(translated) => translated,
        Err(reason) => {
            let error = TranslateError::Parse(reason);
            let view = error_view(provider, target, detected, &error);
            persist_and_emit(inner, &message.id, &view).await;
            return Ok(view);
        }
    };
    let source_lang = response
        .detected_source_lang
        .as_ref()
        .or(detected.as_ref())
        .map(|tag| tag.as_str().to_string());
    let model = response.model.clone().or_else(|| provider_model(provider));
    let view = TranslationView {
        status: TranslationStatus::Success,
        content: Some(translated.clone()),
        provider_id: Some(provider.config.id.clone()),
        provider_name: Some(provider.config.name.clone()),
        source_lang: source_lang.clone(),
        target_lang: Some(target.as_str().to_string()),
        error: None,
        model: model.clone(),
    };
    if let Err(error) = inner
        .storage
        .cache_translation(
            &key,
            &message.content,
            source_lang.as_deref(),
            target.as_str(),
            &provider.config.id,
            model.as_deref(),
            &translated,
        )
        .await
    {
        tracing::warn!(%error, "failed to cache translation");
    }
    persist_and_emit(inner, &message.id, &view).await;
    Ok(view)
}

async fn call_with_retries(
    inner: &Arc<TranslationInner>,
    provider: &LoadedProvider,
    request: TranslateRequest,
    characters: u64,
) -> Result<TranslateResponse, TranslateError> {
    let max_attempts = inner.config.max_attempts.max(1);
    let mut last_error = None;
    let provider_semaphore = provider_semaphore(inner, &provider.config.id);
    for attempt in 1..=max_attempts {
        // Permits are held only for the provider call itself and released
        // before any retry back-off, so a sleeping retry never blocks others.
        let result = {
            let _global = inner
                .global_semaphore
                .acquire()
                .await
                .map_err(|error| TranslateError::Unavailable(error.to_string()))?;
            let _provider_permit = provider_semaphore
                .acquire()
                .await
                .map_err(|error| TranslateError::Unavailable(error.to_string()))?;
            tokio::time::timeout(
                Duration::from_millis(request.timeout_ms.max(1)),
                provider.provider.translate(request.clone()),
            )
            .await
        };
        let error = match result {
            Ok(Ok(response)) if !response.translated_text.trim().is_empty() => {
                let used_characters = response
                    .usage
                    .as_ref()
                    .and_then(|usage| usage.characters)
                    .unwrap_or(characters);
                if let Err(error) = inner
                    .storage
                    .record_provider_usage(&provider.config.id, used_characters, 1, 0)
                    .await
                {
                    tracing::warn!(%error, "failed to record provider usage");
                }
                return Ok(response);
            }
            Ok(Ok(_)) => TranslateError::Parse("服务商返回了空译文".to_string()),
            Ok(Err(error)) => error,
            Err(_) => TranslateError::Timeout,
        };
        if let Err(record_error) = inner
            .storage
            .record_provider_usage(&provider.config.id, 0, 1, 1)
            .await
        {
            tracing::warn!(%record_error, "failed to record provider usage");
        }
        tracing::debug!(
            provider_id = %provider.config.id,
            attempt,
            %error,
            "translation attempt failed"
        );
        last_error = Some(error);
        let error = last_error.as_ref().expect("error was set");
        if !error.retryable() || attempt >= max_attempts {
            break;
        }
        let delay = error
            .retry_after()
            .unwrap_or_else(|| backoff(inner.config.retry_base_ms, attempt))
            .min(Duration::from_millis(inner.config.max_retry_delay_ms));
        tokio::time::sleep(delay).await;
    }
    Err(last_error.unwrap_or_else(|| TranslateError::Unavailable("翻译失败".to_string())))
}

fn backoff(base_ms: u64, attempt: u32) -> Duration {
    let shift = attempt.saturating_sub(1).min(10);
    Duration::from_millis(base_ms.saturating_mul(1u64 << shift))
}

async fn load_provider(
    inner: &TranslationInner,
    provider_id: Option<&str>,
) -> AppResult<LoadedProvider> {
    let cache_key = provider_id.unwrap_or(DEFAULT_PROVIDER_KEY).to_string();
    if let Some(cached) = inner
        .provider_cache
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .get(&cache_key)
        .cloned()
    {
        return Ok(cached);
    }
    let generation = inner
        .provider_generation
        .load(std::sync::atomic::Ordering::SeqCst);
    let loaded = build_loaded_provider(inner, provider_id).await?;
    let mut cache = inner
        .provider_cache
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    if inner
        .provider_generation
        .load(std::sync::atomic::Ordering::SeqCst)
        == generation
    {
        cache.insert(cache_key, loaded.clone());
    }
    Ok(loaded)
}

async fn build_loaded_provider(
    inner: &TranslationInner,
    provider_id: Option<&str>,
) -> AppResult<LoadedProvider> {
    let config = match provider_id {
        Some(provider_id) => inner
            .storage
            .get_provider(provider_id)
            .await?
            .ok_or_else(|| AppError::not_found("找不到翻译服务商"))?,
        None => {
            let providers = inner.storage.list_providers().await?;
            providers
                .into_iter()
                .filter(|provider| {
                    provider.enabled && (provider.is_default || provider.is_fallback)
                })
                .min_by_key(|provider| if provider.is_default { 0 } else { 1 })
                .ok_or_else(|| AppError::unavailable("没有启用可用的默认或备选翻译服务商"))?
        }
    };
    if !config.enabled {
        return Err(AppError::unavailable("翻译服务商已禁用"));
    }
    let preferences = inner.storage.get_preferences().await?;
    if !preferences.allow_cloud_translation
        && common::is_cloud_provider(config.kind, config.base_url.as_deref())
    {
        return Err(AppError::new(
            "translation_privacy",
            "云端翻译已在隐私设置中关闭",
        ));
    }
    let secret_ref = inner.storage.provider_secret_ref(&config.id).await?;
    let secret = match secret_ref {
        Some(secret_ref) => {
            let key = resolve_secret_ref(&secret_ref);
            inner.credentials.get(&key).await?
        }
        None => None,
    };
    if config.has_secret && secret.is_none() {
        return Err(AppError::new(
            "translation_auth",
            "系统钥匙串中缺少服务商密钥",
        ));
    }
    let provider =
        providers::build_provider(&config, secret, inner.http.clone()).map_err(AppError::from)?;
    Ok(LoadedProvider { config, provider })
}

fn resolve_secret_ref(reference: &str) -> String {
    let reference = reference.trim();
    let reference = reference.strip_prefix("keyring://").unwrap_or(reference);
    let reference = reference.strip_prefix("nexusirc/").unwrap_or(reference);
    reference
        .strip_prefix("com.nexusirc.app/")
        .unwrap_or(reference)
        .to_string()
}

fn model_headers(secret: Option<&str>, config: &Value) -> AppResult<HeaderMap> {
    let mut headers = HeaderMap::new();
    if let Some(secret) = secret.filter(|value| !value.trim().is_empty()) {
        let value =
            common::sensitive_header(&format!("Bearer {secret}")).map_err(AppError::from)?;
        headers.insert(AUTHORIZATION, value);
    }
    if let Some(organization) = config.get("organization").and_then(Value::as_str) {
        let value = HeaderValue::from_str(organization)
            .map_err(|_| AppError::invalid("服务商组织名称包含无效的请求头字符"))?;
        headers.insert("OpenAI-Organization", value);
    }
    if let Some(extra) = config.get("headers") {
        let object = extra
            .as_object()
            .ok_or_else(|| AppError::invalid("服务商请求头必须是对象"))?;
        for (name, value) in object {
            let name = HeaderName::from_bytes(name.as_bytes())
                .map_err(|_| AppError::invalid(format!("服务商请求头名称无效：{name}")))?;
            let value = value
                .as_str()
                .ok_or_else(|| AppError::invalid(format!("服务商请求头 {name} 必须是字符串")))?;
            let mut value = HeaderValue::from_str(value)
                .map_err(|_| AppError::invalid(format!("服务商请求头 {name} 的值无效")))?;
            value.set_sensitive(true);
            headers.insert(name, value);
        }
    }
    Ok(headers)
}

async fn fetch_model_ids(
    http: &reqwest::Client,
    url: &str,
    headers: HeaderMap,
) -> AppResult<Vec<String>> {
    let response = http
        .get(url)
        .headers(headers)
        .timeout(Duration::from_secs(10))
        .send()
        .await
        .map_err(common::map_transport_error)
        .map_err(AppError::from)?;
    let status = response.status();
    let retry_after = common::retry_after_ms(response.headers());
    let body = response
        .text()
        .await
        .map_err(common::map_transport_error)
        .map_err(AppError::from)?;
    if !status.is_success() {
        return Err(AppError::from(common::status_error(
            status,
            &body,
            retry_after,
        )));
    }
    parse_model_ids(&body).map_err(AppError::from)
}

fn parse_model_ids(body: &str) -> Result<Vec<String>, TranslateError> {
    let value: Value =
        serde_json::from_str(body).map_err(|error| TranslateError::Parse(error.to_string()))?;
    let items = value
        .get("data")
        .and_then(Value::as_array)
        .or_else(|| value.get("models").and_then(Value::as_array))
        .or_else(|| value.as_array());
    let mut models = Vec::new();
    if let Some(items) = items {
        for item in items {
            let name = match item {
                Value::String(name) => Some(name.as_str()),
                Value::Object(object) => ["id", "name", "model"]
                    .into_iter()
                    .find_map(|key| object.get(key).and_then(Value::as_str)),
                _ => None,
            };
            if let Some(name) = name.map(str::trim).filter(|name| !name.is_empty()) {
                models.push(name.to_string());
            }
            if models.len() >= 500 {
                break;
            }
        }
    }
    models.sort_by_key(|model| model.to_ascii_lowercase());
    models.dedup_by(|left, right| left.eq_ignore_ascii_case(right));
    if models.is_empty() {
        return Err(TranslateError::Parse("服务商没有返回任何模型".to_string()));
    }
    Ok(models)
}

async fn load_context(
    inner: &TranslationInner,
    conversation: &Conversation,
    message: &Message,
) -> AppResult<Vec<ContextMessage>> {
    let page = inner
        .storage
        .list_messages(&conversation.id, 8, Some(message.timestamp))
        .await?;
    let mut context = Vec::new();
    let mut total = 0usize;
    for prior in page.messages {
        if prior.id == message.id
            || !matches!(
                prior.kind,
                MessageKind::Privmsg | MessageKind::Notice | MessageKind::Action
            )
            || prior.content.trim().is_empty()
        {
            continue;
        }
        let text = truncate_chars(prior.content.trim(), 500);
        let sender = prior.sender.unwrap_or_else(|| "unknown".to_string());
        let size = sender.chars().count() + text.chars().count();
        if total + size > 2_000 {
            break;
        }
        total += size;
        context.push(ContextMessage { sender, text });
        if context.len() == 3 {
            break;
        }
    }
    context.reverse();
    Ok(context)
}

fn truncate_chars(value: &str, max_chars: usize) -> String {
    value.chars().take(max_chars).collect()
}

pub fn context_hash(context: &[ContextMessage]) -> String {
    if context.is_empty() {
        return String::new();
    }
    let mut hasher = Sha256::new();
    for message in context {
        hasher.update(message.sender.as_bytes());
        hasher.update([0]);
        hasher.update(message.text.as_bytes());
        hasher.update([0]);
    }
    hex(&hasher.finalize())
}

pub fn translation_cache_key(
    provider_id: &str,
    model: Option<&str>,
    source: Option<&LanguageTag>,
    target: &LanguageTag,
    context_hash: &str,
    prompt_version: &str,
    text: &str,
) -> String {
    let mut hasher = Sha256::new();
    let source = source
        .map(LanguageTag::normalized)
        .unwrap_or_else(|| "auto".to_string());
    let target = target.normalized();
    for part in [
        provider_id,
        model.unwrap_or(""),
        source.as_str(),
        target.as_str(),
        context_hash,
        prompt_version,
        text,
    ] {
        hasher.update(part.as_bytes());
        hasher.update([0]);
    }
    hex(&hasher.finalize())
}

fn hex(bytes: &[u8]) -> String {
    let mut output = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        use std::fmt::Write;
        let _ = write!(output, "{byte:02x}");
    }
    output
}

async fn get_cached_details(
    inner: &TranslationInner,
    cache_key: &str,
) -> AppResult<Option<CachedTranslation>> {
    let row = sqlx::query(
        r#"
        SELECT translated_text, source_lang, model
        FROM translation_cache
        WHERE cache_key = ?
          AND (expires_at IS NULL OR expires_at > ?)
        "#,
    )
    .bind(cache_key)
    .bind(now_ms())
    .fetch_optional(inner.storage.pool())
    .await?;
    let cached = row
        .map(|row| {
            Ok::<_, sqlx::Error>(CachedTranslation {
                text: row.try_get("translated_text")?,
                source_lang: row.try_get("source_lang")?,
                model: row.try_get("model")?,
            })
        })
        .transpose()?;
    Ok(cached)
}

fn acquire_in_flight(map: &Arc<Mutex<HashMap<String, InFlightEntry>>>, key: &str) -> InFlightMode {
    let mut entries = map.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    if let Some(entry) = entries.get(key) {
        return InFlightMode::Follower(entry.tx.subscribe());
    }
    let (tx, _) = watch::channel(false);
    entries.insert(key.to_string(), InFlightEntry { tx });
    InFlightMode::Leader(InFlightGuard {
        map: Arc::clone(map),
        key: key.to_string(),
    })
}

fn provider_semaphore(inner: &TranslationInner, provider_id: &str) -> Arc<Semaphore> {
    let mut semaphores = inner
        .provider_semaphores
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    Arc::clone(
        semaphores
            .entry(provider_id.to_string())
            .or_insert_with(|| {
                Arc::new(Semaphore::new(inner.config.per_provider_concurrency.max(1)))
            }),
    )
}

fn target_for(conversation: &Conversation) -> LanguageTag {
    conversation
        .target_lang
        .as_deref()
        .map(LanguageTag::new)
        .filter(|tag| !tag.as_str().is_empty())
        .unwrap_or_else(|| LanguageTag::new(DEFAULT_TARGET_LANG))
}

fn content_too_large(provider: &LoadedProvider, text: &str) -> Option<TranslateError> {
    let max = provider.provider.capabilities().max_chars_per_request? as usize;
    (text.chars().count() > max).then_some(TranslateError::ContentTooLarge)
}

fn provider_model(provider: &LoadedProvider) -> Option<String> {
    provider
        .provider
        .model()
        .map(str::to_string)
        .or_else(|| provider.config.model.clone())
}

fn cached_view(
    provider: &LoadedProvider,
    target: &LanguageTag,
    detected: Option<LanguageTag>,
    cached: CachedTranslation,
) -> TranslationView {
    TranslationView {
        status: TranslationStatus::Success,
        content: Some(cached.text),
        provider_id: Some(provider.config.id.clone()),
        provider_name: Some(provider.config.name.clone()),
        source_lang: cached
            .source_lang
            .or_else(|| detected.map(|tag| tag.as_str().to_string())),
        target_lang: Some(target.as_str().to_string()),
        error: None,
        model: cached.model.or_else(|| provider_model(provider)),
    }
}

fn error_view(
    provider: &LoadedProvider,
    target: &LanguageTag,
    detected: Option<LanguageTag>,
    error: &TranslateError,
) -> TranslationView {
    TranslationView {
        status: TranslationStatus::Error,
        content: None,
        provider_id: Some(provider.config.id.clone()),
        provider_name: Some(provider.config.name.clone()),
        source_lang: detected.map(|tag| tag.as_str().to_string()),
        target_lang: Some(target.as_str().to_string()),
        error: Some(error.to_string()),
        model: provider_model(provider),
    }
}

async fn persist_and_emit(inner: &TranslationInner, message_id: &str, view: &TranslationView) {
    if let Err(error) = inner
        .storage
        .update_message_translation(message_id, view)
        .await
    {
        tracing::warn!(%error, "failed to persist translation");
    }
    inner.events.emit(AppEvent::TranslationUpdated {
        message_id: message_id.to_string(),
        translation: view.clone(),
    });
}
