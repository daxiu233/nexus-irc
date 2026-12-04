use super::common;
use crate::models::{ProviderCapabilities, ProviderConfig, ProviderKind};
use crate::translation::language;
use crate::translation::provider::{
    LanguageTag, ProviderMeta, TranslateError, TranslateRequest, TranslateResponse,
    TranslationProvider, Usage,
};
use async_trait::async_trait;
use serde::Deserialize;
use serde_json::{Value, json};
use std::time::Instant;
use url::Url;

pub struct LibreTranslateProvider {
    meta: ProviderMeta,
    http: reqwest::Client,
    translate_url: String,
    languages_url: String,
    detect_url: String,
    api_key: Option<String>,
}

impl LibreTranslateProvider {
    pub fn new(
        config: &ProviderConfig,
        secret: Option<String>,
        http: reqwest::Client,
    ) -> Result<Self, TranslateError> {
        let base = config
            .base_url
            .clone()
            .unwrap_or_else(|| "http://127.0.0.1:5000".to_string());
        let base = common::validate_base_url(&base, common::allows_insecure_http(&config.config))?;
        Ok(Self {
            meta: ProviderMeta::from_config(config),
            http,
            translate_url: common::libretranslate_translate_url(&base),
            languages_url: common::libretranslate_languages_url(&base),
            detect_url: common::libretranslate_detect_url(&base),
            api_key: secret.filter(|value| !value.trim().is_empty()),
        })
    }
}

#[derive(Debug, Deserialize)]
struct LibreTranslateResponse {
    #[serde(rename = "translatedText")]
    translated_text: String,
    #[serde(default, rename = "detectedLanguage")]
    detected_language: Option<Value>,
    #[serde(default)]
    error: Option<String>,
}

fn detected_language(value: Option<Value>) -> Option<LanguageTag> {
    match value? {
        Value::String(language) => Some(LanguageTag::new(language)),
        Value::Object(object) => object
            .get("language")
            .and_then(Value::as_str)
            .map(LanguageTag::new),
        _ => None,
    }
}

#[async_trait]
impl TranslationProvider for LibreTranslateProvider {
    fn kind(&self) -> ProviderKind {
        ProviderKind::LibreTranslate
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
        let mut body = json!({
            "q": request.text,
            "source": request
                .source_lang
                .as_ref()
                .map(language::libretranslate_code)
                .unwrap_or_else(|| "auto".to_string()),
            "target": language::libretranslate_code(&request.target_lang),
            "format": "text",
        });
        if let Some(api_key) = self.api_key.as_ref() {
            body["api_key"] = json!(api_key);
        }
        let response = self
            .http
            .post(&self.translate_url)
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
        let parsed: LibreTranslateResponse = serde_json::from_str(&body)
            .map_err(|error| TranslateError::Parse(error.to_string()))?;
        if let Some(error) = parsed.error {
            return Err(TranslateError::Unavailable(error));
        }
        Ok(TranslateResponse {
            translated_text: parsed.translated_text,
            detected_source_lang: detected_language(parsed.detected_language),
            provider_id: self.meta.id.clone(),
            model: self.meta.model.clone(),
            usage: Some(Usage {
                characters: Some(characters),
                prompt_tokens: None,
                completion_tokens: None,
            }),
            latency_ms: started.elapsed().as_millis() as u64,
        })
    }

    async fn detect(&self, text: &str) -> Result<Option<LanguageTag>, TranslateError> {
        let mut body = json!({ "q": text });
        if let Some(api_key) = self.api_key.as_ref() {
            body["api_key"] = json!(api_key);
        }
        let response = self
            .http
            .post(&self.detect_url)
            .timeout(common::request_timeout(10_000))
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
        let value: Value = serde_json::from_str(&body)
            .map_err(|error| TranslateError::Parse(error.to_string()))?;
        Ok(value
            .get("language")
            .and_then(Value::as_str)
            .map(LanguageTag::new))
    }

    async fn health_check(&self) -> Result<(), TranslateError> {
        let mut url = Url::parse(&self.languages_url)
            .map_err(|error| TranslateError::InvalidRequest(format!("invalid URL: {error}")))?;
        if let Some(api_key) = self.api_key.as_ref() {
            url.query_pairs_mut().append_pair("api_key", api_key);
        }
        let response = self
            .http
            .get(url)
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
