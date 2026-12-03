use super::common;
use crate::models::{ProviderCapabilities, ProviderConfig, ProviderKind};
use crate::translation::language;
use crate::translation::provider::{
    LanguageTag, ProviderMeta, TranslateError, TranslateRequest, TranslateResponse,
    TranslationProvider, Usage,
};
use async_trait::async_trait;
use serde::Deserialize;
use serde_json::json;
use std::time::Instant;
use url::Url;

pub struct GoogleCloudProvider {
    meta: ProviderMeta,
    http: reqwest::Client,
    translate_url: String,
    languages_url: String,
    detect_url: String,
    secret: String,
}

pub type GoogleProvider = GoogleCloudProvider;

impl GoogleCloudProvider {
    pub fn new(
        config: &ProviderConfig,
        secret: Option<String>,
        http: reqwest::Client,
    ) -> Result<Self, TranslateError> {
        let secret = secret
            .filter(|value| !value.trim().is_empty())
            .ok_or(TranslateError::Auth)?;
        let base = config.base_url.clone().unwrap_or_else(|| {
            "https://translation.googleapis.com/language/translate/v2".to_string()
        });
        let base = common::validate_base_url(&base, false)?;
        Ok(Self {
            meta: ProviderMeta::from_config(config),
            http,
            translate_url: common::google_translate_url(&base),
            languages_url: common::google_languages_url(&base),
            detect_url: common::google_detect_url(&base),
            secret,
        })
    }

    fn with_key(&self, base: &str) -> Result<Url, TranslateError> {
        let mut url = Url::parse(base)
            .map_err(|error| TranslateError::InvalidRequest(format!("invalid URL: {error}")))?;
        url.query_pairs_mut().append_pair("key", &self.secret);
        Ok(url)
    }
}

#[derive(Debug, Deserialize)]
struct GoogleResponse {
    data: GoogleData,
}

#[derive(Debug, Deserialize)]
struct GoogleData {
    #[serde(default)]
    translations: Vec<GoogleTranslation>,
}

#[derive(Debug, Deserialize)]
struct GoogleTranslation {
    #[serde(rename = "translatedText")]
    translated_text: String,
    #[serde(default, rename = "detectedSourceLanguage")]
    detected_source_language: Option<String>,
}

#[derive(Debug, Deserialize)]
struct GoogleDetectResponse {
    data: GoogleDetectData,
}

#[derive(Debug, Deserialize)]
struct GoogleDetectData {
    #[serde(default)]
    detections: Vec<Vec<GoogleDetection>>,
}

#[derive(Debug, Deserialize)]
struct GoogleDetection {
    language: String,
}

#[async_trait]
impl TranslationProvider for GoogleCloudProvider {
    fn kind(&self) -> ProviderKind {
        ProviderKind::GoogleCloud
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
        let url = self.with_key(&self.translate_url)?;
        let mut body = json!({
            "q": request.text,
            "target": language::google_code(&request.target_lang),
            "format": "text",
        });
        if let Some(source) = request.source_lang.as_ref() {
            body["source"] = json!(language::google_code(source));
        }
        let response = self
            .http
            .post(url)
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
        let parsed: GoogleResponse = serde_json::from_str(&body)
            .map_err(|error| TranslateError::Parse(error.to_string()))?;
        let translation = parsed
            .data
            .translations
            .into_iter()
            .next()
            .ok_or_else(|| TranslateError::Parse("missing translations array".to_string()))?;
        Ok(TranslateResponse {
            translated_text: common::decode_html_entities(&translation.translated_text),
            detected_source_lang: translation.detected_source_language.map(LanguageTag::new),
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
        let url = self.with_key(&self.detect_url)?;
        let response = self
            .http
            .post(url)
            .timeout(common::request_timeout(10_000))
            .json(&json!({ "q": text }))
            .send()
            .await
            .map_err(common::map_transport_error)?;
        let status = response.status();
        let retry_after = common::retry_after_ms(response.headers());
        let body = response.text().await.map_err(common::map_transport_error)?;
        if !status.is_success() {
            return Err(common::status_error(status, &body, retry_after));
        }
        let parsed: GoogleDetectResponse = serde_json::from_str(&body)
            .map_err(|error| TranslateError::Parse(error.to_string()))?;
        Ok(parsed
            .data
            .detections
            .into_iter()
            .next()
            .and_then(|detections| detections.into_iter().next())
            .map(|detection| LanguageTag::new(detection.language)))
    }

    async fn health_check(&self) -> Result<(), TranslateError> {
        let mut url = self.with_key(&self.languages_url)?;
        url.query_pairs_mut().append_pair("target", "en");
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
