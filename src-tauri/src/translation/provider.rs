use crate::error::AppError;
use crate::models::{ProviderConfig, ProviderKind};
use async_trait::async_trait;
use serde::{Deserialize, Serialize};
use std::time::Duration;
use uuid::Uuid;

pub type ProviderId = String;

#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct LanguageTag(pub String);

impl LanguageTag {
    pub fn new(value: impl Into<String>) -> Self {
        Self(value.into().trim().replace('_', "-"))
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }

    pub fn normalized(&self) -> String {
        crate::translation::language::normalize_code(&self.0)
    }

    pub fn base_code(&self) -> &str {
        self.0
            .split(['-', '_'])
            .next()
            .filter(|value| !value.is_empty())
            .unwrap_or(self.0.as_str())
    }

    pub fn is_same_language(&self, other: &Self) -> bool {
        self.base_code().eq_ignore_ascii_case(other.base_code())
    }

    pub fn display_name(&self) -> String {
        crate::translation::language::display_name(self.as_str())
    }
}

impl std::fmt::Display for LanguageTag {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(self.as_str())
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TextFormat {
    Plain,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContextMessage {
    pub sender: String,
    pub text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TranslateRequest {
    pub request_id: Uuid,
    pub text: String,
    pub source_lang: Option<LanguageTag>,
    pub target_lang: LanguageTag,
    pub format: TextFormat,
    pub context: Vec<ContextMessage>,
    pub glossary_id: Option<String>,
    pub timeout_ms: u64,
}

impl TranslateRequest {
    pub fn new(text: impl Into<String>, target_lang: LanguageTag) -> Self {
        Self {
            request_id: Uuid::now_v7(),
            text: text.into(),
            source_lang: None,
            target_lang,
            format: TextFormat::Plain,
            context: Vec::new(),
            glossary_id: None,
            timeout_ms: 30_000,
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Usage {
    pub characters: Option<u64>,
    pub prompt_tokens: Option<u64>,
    pub completion_tokens: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TranslateResponse {
    pub translated_text: String,
    pub detected_source_lang: Option<LanguageTag>,
    pub provider_id: ProviderId,
    pub model: Option<String>,
    pub usage: Option<Usage>,
    pub latency_ms: u64,
}

pub use crate::models::ProviderCapabilities;

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum TranslateError {
    #[error("provider authentication failed")]
    Auth,
    #[error("provider rate limited")]
    RateLimited { retry_after_ms: Option<u64> },
    #[error("provider request timed out")]
    Timeout,
    #[error("provider network error: {0}")]
    Network(String),
    #[error("invalid provider request: {0}")]
    InvalidRequest(String),
    #[error("unsupported language pair")]
    UnsupportedLanguage,
    #[error("content too large")]
    ContentTooLarge,
    #[error("provider unavailable: {0}")]
    Unavailable(String),
    #[error("response parse error: {0}")]
    Parse(String),
    #[error("request cancelled")]
    Cancelled,
}

impl TranslateError {
    pub fn retryable(&self) -> bool {
        matches!(
            self,
            Self::RateLimited { .. } | Self::Timeout | Self::Network(_) | Self::Unavailable(_)
        )
    }

    pub fn retry_after(&self) -> Option<Duration> {
        self.retry_after_ms().map(Duration::from_millis)
    }

    pub fn retry_after_ms(&self) -> Option<u64> {
        match self {
            Self::RateLimited { retry_after_ms } => *retry_after_ms,
            _ => None,
        }
    }

    pub fn code(&self) -> &'static str {
        match self {
            Self::Auth => "translation_auth",
            Self::RateLimited { .. } => "translation_rate_limited",
            Self::Timeout => "translation_timeout",
            Self::Network(_) => "translation_network",
            Self::InvalidRequest(_) => "translation_invalid_request",
            Self::UnsupportedLanguage => "translation_unsupported_language",
            Self::ContentTooLarge => "translation_content_too_large",
            Self::Unavailable(_) => "translation_unavailable",
            Self::Parse(_) => "translation_parse_error",
            Self::Cancelled => "translation_cancelled",
        }
    }
}

impl From<TranslateError> for AppError {
    fn from(error: TranslateError) -> Self {
        AppError::new(error.code(), error.to_string())
    }
}

#[derive(Debug, Clone)]
pub struct ProviderMeta {
    pub id: String,
    pub name: String,
    pub kind: ProviderKind,
    pub model: Option<String>,
    pub capabilities: ProviderCapabilities,
}

impl ProviderMeta {
    pub fn from_config(config: &ProviderConfig) -> Self {
        Self {
            id: config.id.clone(),
            name: config.name.clone(),
            kind: config.kind,
            model: config.model.clone(),
            capabilities: config.capabilities.clone(),
        }
    }
}

#[async_trait]
pub trait TranslationProvider: Send + Sync {
    fn kind(&self) -> ProviderKind;

    fn capabilities(&self) -> ProviderCapabilities;

    fn id(&self) -> &str {
        ""
    }

    fn name(&self) -> &str {
        ""
    }

    fn model(&self) -> Option<&str> {
        None
    }

    async fn translate(
        &self,
        request: TranslateRequest,
    ) -> Result<TranslateResponse, TranslateError>;

    async fn detect(&self, text: &str) -> Result<Option<LanguageTag>, TranslateError>;

    async fn health_check(&self) -> Result<(), TranslateError>;
}
