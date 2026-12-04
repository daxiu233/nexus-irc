use super::{common, prompt};
use crate::models::{ProviderCapabilities, ProviderConfig, ProviderKind};
use crate::translation::provider::{
    LanguageTag, ProviderMeta, TranslateError, TranslateRequest, TranslateResponse,
    TranslationProvider, Usage,
};
use async_trait::async_trait;
use serde::Deserialize;
use serde_json::{Value, json};
use std::time::Instant;

pub struct OllamaProvider {
    meta: ProviderMeta,
    http: reqwest::Client,
    chat_url: String,
    tags_url: String,
    temperature: f64,
}

impl OllamaProvider {
    pub fn new(
        config: &ProviderConfig,
        _secret: Option<String>,
        http: reqwest::Client,
    ) -> Result<Self, TranslateError> {
        let base = config
            .base_url
            .clone()
            .unwrap_or_else(|| "http://127.0.0.1:11434".to_string());
        let base = common::validate_base_url(&base, common::allows_insecure_http(&config.config))?;
        let mut meta = ProviderMeta::from_config(config);
        if meta.model.is_none() {
            meta.model = Some("llama3.1".to_string());
        }
        let temperature = config
            .config
            .get("temperature")
            .and_then(Value::as_f64)
            .unwrap_or(0.0);
        Ok(Self {
            meta,
            http,
            chat_url: common::ollama_chat_url(&base),
            tags_url: common::ollama_tags_url(&base),
            temperature,
        })
    }
}

#[derive(Debug, Deserialize)]
struct OllamaResponse {
    #[serde(default)]
    message: Option<OllamaMessage>,
    #[serde(default)]
    model: Option<String>,
    #[serde(default)]
    prompt_eval_count: Option<u64>,
    #[serde(default)]
    eval_count: Option<u64>,
    #[serde(default)]
    error: Option<String>,
}

#[derive(Debug, Deserialize)]
struct OllamaMessage {
    content: String,
}

#[async_trait]
impl TranslationProvider for OllamaProvider {
    fn kind(&self) -> ProviderKind {
        ProviderKind::Ollama
    }

    fn capabilities(&self) -> ProviderCapabilities {
        self.meta.capabilities.clone()
    }

    fn id(&self) -> &str {
        &self.meta.id
    }

    fn name(&self) -> &str {
        &self.meta.name
    }

    fn model(&self) -> Option<&str> {
        self.meta.model.as_deref()
    }

    async fn translate(
        &self,
        request: TranslateRequest,
    ) -> Result<TranslateResponse, TranslateError> {
        let started = Instant::now();
        let characters = common::char_count(&request.text);
        let body = json!({
            "model": self.meta.model.clone(),
            "messages": prompt::chat_messages(&request),
            "stream": false,
            "options": { "temperature": self.temperature },
        });
        let response = self
            .http
            .post(&self.chat_url)
            .timeout(common::request_timeout(request.timeout_ms))
            .json(&body)
            .send()
            .await
            .map_err(common::map_transport_error)?;
        let status = response.status();
        let retry_after = common::retry_after_ms(response.headers());
        let body = response.text().await.map_err(common::map_transport_error)?;
        if !status.is_success() {
            return Err(common::status_error(status, &body, retry_after));
        }
        let parsed: OllamaResponse = serde_json::from_str(&body)
            .map_err(|error| TranslateError::Parse(error.to_string()))?;
        if let Some(error) = parsed.error {
            return Err(TranslateError::Unavailable(error));
        }
        let message = parsed
            .message
            .ok_or_else(|| TranslateError::Parse("missing message content".to_string()))?;
        Ok(TranslateResponse {
            translated_text: message.content,
            detected_source_lang: None,
            provider_id: self.meta.id.clone(),
            model: parsed.model.or_else(|| self.meta.model.clone()),
            usage: Some(Usage {
                characters: Some(characters),
                prompt_tokens: parsed.prompt_eval_count,
                completion_tokens: parsed.eval_count,
            }),
            latency_ms: started.elapsed().as_millis() as u64,
        })
    }

    async fn detect(&self, _text: &str) -> Result<Option<LanguageTag>, TranslateError> {
        Ok(None)
    }

    async fn health_check(&self) -> Result<(), TranslateError> {
        let response = self
            .http
            .get(&self.tags_url)
            .timeout(common::request_timeout(10_000))
            .send()
            .await
            .map_err(common::map_transport_error)?;
        let status = response.status();
        let retry_after = common::retry_after_ms(response.headers());
        let body = response.text().await.map_err(common::map_transport_error)?;
        if status.is_success() {
            Ok(())
        } else {
            Err(common::status_error(status, &body, retry_after))
        }
    }
}
