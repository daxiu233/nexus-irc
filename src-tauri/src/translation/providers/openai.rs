use super::{common, prompt};
use crate::models::{ProviderCapabilities, ProviderConfig, ProviderKind};
use crate::translation::provider::{
    LanguageTag, ProviderMeta, TranslateError, TranslateRequest, TranslateResponse,
    TranslationProvider, Usage,
};
use async_trait::async_trait;
use reqwest::header::{AUTHORIZATION, HeaderMap, HeaderValue};
use serde::Deserialize;
use serde_json::{Value, json};
use std::time::Instant;

pub struct OpenAiProvider {
    meta: ProviderMeta,
    http: reqwest::Client,
    chat_url: String,
    models_url: String,
    secret: String,
    temperature: f64,
    max_tokens: Option<u64>,
    organization: Option<String>,
}

pub type OpenAIProvider = OpenAiProvider;

impl OpenAiProvider {
    pub fn new(
        config: &ProviderConfig,
        secret: Option<String>,
        http: reqwest::Client,
    ) -> Result<Self, TranslateError> {
        let secret = secret
            .filter(|value| !value.trim().is_empty())
            .ok_or(TranslateError::Auth)?;
        let base = config
            .base_url
            .clone()
            .unwrap_or_else(|| "https://api.openai.com".to_string());
        let base = common::validate_base_url(&base, false)?;
        let mut meta = ProviderMeta::from_config(config);
        if meta.model.is_none() {
            meta.model = Some("gpt-4o-mini".to_string());
        }
        let temperature = config
            .config
            .get("temperature")
            .and_then(Value::as_f64)
            .unwrap_or(0.0);
        let max_tokens = config
            .config
            .get("max_tokens")
            .and_then(Value::as_u64)
            .filter(|value| *value > 0);
        let organization = config
            .config
            .get("organization")
            .and_then(Value::as_str)
            .map(str::to_string);
        Ok(Self {
            meta,
            http,
            chat_url: common::openai_chat_url(&base),
            models_url: common::openai_models_url(&base),
            secret,
            temperature,
            max_tokens,
            organization,
        })
    }

    fn headers(&self) -> Result<HeaderMap, TranslateError> {
        let mut headers = HeaderMap::new();
        let value = HeaderValue::from_str(&format!("Bearer {}", self.secret))
            .map_err(|_| TranslateError::Auth)?;
        headers.insert(AUTHORIZATION, value);
        if let Some(organization) = self.organization.as_ref() {
            let value = HeaderValue::from_str(organization)
                .map_err(|_| TranslateError::InvalidRequest("invalid organization".to_string()))?;
            headers.insert("OpenAI-Organization", value);
        }
        Ok(headers)
    }

    fn request_body(&self, request: &TranslateRequest) -> Value {
        let mut body = json!({
            "model": self.meta.model.clone().unwrap_or_else(|| "gpt-4o-mini".to_string()),
            "messages": prompt::chat_messages(request),
            "temperature": self.temperature,
            "stream": false,
        });
        if let Some(max_tokens) = self.max_tokens {
            body["max_tokens"] = json!(max_tokens);
        }
        body
    }
}

#[derive(Debug, Deserialize)]
struct ChatResponse {
    #[serde(default)]
    choices: Vec<ChatChoice>,
    #[serde(default)]
    model: Option<String>,
    #[serde(default)]
    usage: Option<ChatUsage>,
}

#[derive(Debug, Deserialize)]
struct ChatChoice {
    #[serde(default)]
    message: Option<ChatMessage>,
    #[serde(default)]
    text: Option<String>,
}

#[derive(Debug, Deserialize)]
struct ChatMessage {
    #[serde(default)]
    content: Option<Value>,
}

#[derive(Debug, Deserialize)]
struct ChatUsage {
    #[serde(default)]
    prompt_tokens: Option<u64>,
    #[serde(default)]
    completion_tokens: Option<u64>,
}

pub(crate) fn parse_chat_response(
    body: &str,
) -> Result<(String, Option<String>, Option<Usage>), TranslateError> {
    let parsed: ChatResponse =
        serde_json::from_str(body).map_err(|error| TranslateError::Parse(error.to_string()))?;
    let choice = parsed
        .choices
        .into_iter()
        .next()
        .ok_or_else(|| TranslateError::Parse("missing choices array".to_string()))?;
    let text = choice
        .message
        .as_ref()
        .and_then(|message| message.content.as_ref())
        .and_then(content_to_text)
        .or(choice.text)
        .filter(|value| !value.trim().is_empty())
        .ok_or_else(|| TranslateError::Parse("missing translated content".to_string()))?;
    let usage = parsed.usage.map(|usage| Usage {
        characters: None,
        prompt_tokens: usage.prompt_tokens,
        completion_tokens: usage.completion_tokens,
    });
    Ok((text, parsed.model, usage))
}

fn content_to_text(value: &Value) -> Option<String> {
    match value {
        Value::String(text) => Some(text.clone()),
        Value::Array(parts) => {
            let text = parts
                .iter()
                .filter_map(|part| match part {
                    Value::String(text) => Some(text.as_str()),
                    Value::Object(object) => object.get("text").and_then(Value::as_str),
                    _ => None,
                })
                .collect::<Vec<_>>()
                .join("");
            (!text.is_empty()).then_some(text)
        }
        Value::Object(object) => object
            .get("text")
            .and_then(Value::as_str)
            .map(str::to_string),
        _ => None,
    }
}

#[async_trait]
impl TranslationProvider for OpenAiProvider {
    fn kind(&self) -> ProviderKind {
        ProviderKind::OpenAi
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
            .headers(self.headers()?)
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
        let (translated_text, model, usage) = parse_chat_response(&body)?;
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
            .headers(self.headers()?)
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
