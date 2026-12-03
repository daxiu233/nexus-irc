use super::common;
use crate::models::{ProviderCapabilities, ProviderConfig, ProviderKind};
use crate::translation::language;
use crate::translation::provider::{
    LanguageTag, ProviderMeta, TranslateError, TranslateRequest, TranslateResponse,
    TranslationProvider, Usage,
};
use async_trait::async_trait;
use reqwest::header::{AUTHORIZATION, HeaderValue};
use serde::Deserialize;
use serde_json::{Value, json};
use std::time::Instant;

pub struct DeepLProvider {
    meta: ProviderMeta,
    http: reqwest::Client,
    translate_url: String,
    usage_url: String,
    secret: String,
    preserve_formatting: bool,
}

impl DeepLProvider {
    pub fn new(
        config: &ProviderConfig,
        secret: Option<String>,
        http: reqwest::Client,
    ) -> Result<Self, TranslateError> {
        let secret = secret
            .filter(|value| !value.trim().is_empty())
            .ok_or(TranslateError::Auth)?;
        let pro = config
            .config
            .get("tier")
            .or_else(|| config.config.get("api_tier"))
            .and_then(Value::as_str)
            .is_some_and(|tier| tier.eq_ignore_ascii_case("pro"))
            || config.config.get("use_free_api").and_then(Value::as_bool) == Some(false);
        let base = config.base_url.clone().unwrap_or_else(|| {
            if pro {
                "https://api.deepl.com".to_string()
            } else {
                "https://api-free.deepl.com".to_string()
            }
        });
        let base = common::validate_base_url(&base, false)?;
        let translate_url = common::deepl_translate_url(&base);
        let usage_url = common::deepl_usage_url(&base);
        let preserve_formatting = config
            .config
            .get("preserve_formatting")
            .and_then(Value::as_bool)
            .unwrap_or(true);
        Ok(Self {
            meta: ProviderMeta::from_config(config),
            http,
            translate_url,
            usage_url,
            secret,
            preserve_formatting,
        })
    }

    fn auth_header(&self) -> Result<HeaderValue, TranslateError> {
        HeaderValue::from_str(&format!("DeepL-Auth-Key {}", self.secret))
            .map_err(|_| TranslateError::Auth)
    }
}

#[derive(Debug, Deserialize)]
struct DeepLResponse {
    #[serde(default)]
    translations: Vec<DeepLTranslation>,
}

#[derive(Debug, Deserialize)]
struct DeepLTranslation {
    text: String,
    #[serde(default)]
    detected_source_language: Option<String>,
    #[serde(default)]
    billed_characters: Option<u64>,
}

#[async_trait]
impl TranslationProvider for DeepLProvider {
    fn kind(&self) -> ProviderKind {
        ProviderKind::DeepL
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
            "text": [request.text],
            "target_lang": language::deepl_target(&request.target_lang),
            "preserve_formatting": self.preserve_formatting,
        });
        if let Some(source) = request.source_lang.as_ref() {
            body["source_lang"] = json!(language::deepl_source(source));
        }
        if !request.context.is_empty() {
            let context = request
                .context
                .iter()
                .map(|message| format!("{}: {}", message.sender, message.text))
                .collect::<Vec<_>>()
                .join("\n");
            body["context"] = json!(context);
        }
        if let Some(glossary_id) = request.glossary_id.as_ref() {
            body["glossary_id"] = json!(glossary_id);
        }

        let response = self
            .http
            .post(&self.translate_url)
            .header(AUTHORIZATION, self.auth_header()?)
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
        let parsed: DeepLResponse = serde_json::from_str(&body)
            .map_err(|error| TranslateError::Parse(error.to_string()))?;
        let translation = parsed
            .translations
            .into_iter()
            .next()
            .ok_or_else(|| TranslateError::Parse("missing translations array".to_string()))?;
        let detected_source_lang = translation
            .detected_source_language
            .map(|language| LanguageTag::new(language.to_ascii_lowercase()));
        Ok(TranslateResponse {
            translated_text: translation.text,
            detected_source_lang,
            provider_id: self.meta.id.clone(),
            model: self.meta.model.clone(),
            usage: Some(Usage {
                characters: Some(translation.billed_characters.unwrap_or(characters)),
                prompt_tokens: None,
                completion_tokens: None,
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
            .get(&self.usage_url)
            .header(AUTHORIZATION, self.auth_header()?)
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
