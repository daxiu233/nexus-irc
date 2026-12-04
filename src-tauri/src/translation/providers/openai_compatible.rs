use super::{common, openai, prompt};
use crate::models::{ProviderCapabilities, ProviderConfig, ProviderKind};
use crate::translation::provider::{
    LanguageTag, ProviderMeta, TranslateError, TranslateRequest, TranslateResponse,
    TranslationProvider, Usage,
};
use async_trait::async_trait;
use reqwest::header::{AUTHORIZATION, HeaderMap, HeaderName, HeaderValue};
use serde_json::{Value, json};
use std::time::Instant;

pub struct OpenAiCompatibleProvider {
    meta: ProviderMeta,
    http: reqwest::Client,
    chat_url: String,
    models_url: String,
    headers: HeaderMap,
    temperature: f64,
}

pub type OpenAICompatibleProvider = OpenAiCompatibleProvider;

impl OpenAiCompatibleProvider {
    pub fn new(
        config: &ProviderConfig,
        secret: Option<String>,
        http: reqwest::Client,
    ) -> Result<Self, TranslateError> {
        let base = config
            .base_url
            .clone()
            .ok_or_else(|| TranslateError::InvalidRequest("base URL is required".to_string()))?;
        let base = common::validate_base_url(&base, common::allows_insecure_http(&config.config))?;
        let mut meta = ProviderMeta::from_config(config);
        if meta.model.is_none() {
            return Err(TranslateError::InvalidRequest(
                "model is required".to_string(),
            ));
        }
        let secret = secret.filter(|value| !value.trim().is_empty());
        let mut headers = HeaderMap::new();
        if let Some(secret) = secret.as_ref() {
            let value = common::sensitive_header(&format!("Bearer {secret}"))?;
            headers.insert(AUTHORIZATION, value);
        }
        if let Some(extra) = config.config.get("headers") {
            let object = extra.as_object().ok_or_else(|| {
                TranslateError::InvalidRequest("headers must be an object".to_string())
            })?;
            for (name, value) in object {
                let name = HeaderName::from_bytes(name.as_bytes()).map_err(|_| {
                    TranslateError::InvalidRequest(format!("invalid header name: {name}"))
                })?;
                let value = value.as_str().ok_or_else(|| {
                    TranslateError::InvalidRequest(format!(
                        "header value for {name} must be a string"
                    ))
                })?;
                // Extra headers usually carry credentials (api-key, x-api-key).
                let mut value = HeaderValue::from_str(value).map_err(|_| {
                    TranslateError::InvalidRequest(format!("invalid header value for {name}"))
                })?;
                value.set_sensitive(true);
                headers.insert(name, value);
            }
        }
        let temperature = config
            .config
            .get("temperature")
            .and_then(Value::as_f64)
            .unwrap_or(0.0);
        meta.model = config.model.clone();
        Ok(Self {
            meta,
            http,
            chat_url: common::openai_chat_url(&base),
            models_url: common::openai_models_url(&base),
            headers,
            temperature,
        })
    }

    fn request_body(&self, request: &TranslateRequest) -> Value {
        json!({
            "model": self.meta.model.clone(),
            "messages": prompt::chat_messages(request),
            "temperature": self.temperature,
            "stream": false,
        })
    }
}

#[async_trait]
impl TranslationProvider for OpenAiCompatibleProvider {
    fn kind(&self) -> ProviderKind {
        ProviderKind::OpenAiCompatible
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
        let response = self
            .http
            .post(&self.chat_url)
            .headers(self.headers.clone())
            .timeout(common::request_timeout(request.timeout_ms))
            .json(&self.request_body(&request))
            .send()
            .await
            .map_err(common::map_transport_error)?;
        let status = response.status();
        let retry_after = common::retry_after_ms(response.headers());
        let body = response.text().await.map_err(common::map_transport_error)?;
        if !status.is_success() {
            return Err(common::status_error(status, &body, retry_after));
        }
        let (translated_text, model, usage) = openai::parse_chat_response(&body)?;
        Ok(TranslateResponse {
            translated_text,
            detected_source_lang: None,
            provider_id: self.meta.id.clone(),
            model: model.or_else(|| self.meta.model.clone()),
            usage: Some(Usage {
                characters: Some(characters),
                ..usage.unwrap_or_default()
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
            .get(&self.models_url)
            .headers(self.headers.clone())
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
