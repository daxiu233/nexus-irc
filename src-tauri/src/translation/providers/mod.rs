pub mod common;
pub mod deepl;
pub mod google;
pub mod libretranslate;
pub mod ollama;
pub mod openai;
pub mod openai_compatible;
pub mod prompt;

use crate::models::{ProviderConfig, ProviderKind};
use crate::translation::provider::{TranslateError, TranslationProvider};
use std::sync::Arc;

pub fn build_provider(
    config: &ProviderConfig,
    secret: Option<String>,
    http: reqwest::Client,
) -> Result<Arc<dyn TranslationProvider>, TranslateError> {
    match config.kind {
        ProviderKind::DeepL => Ok(Arc::new(deepl::DeepLProvider::new(config, secret, http)?)),
        ProviderKind::GoogleCloud => Ok(Arc::new(google::GoogleCloudProvider::new(
            config, secret, http,
        )?)),
        ProviderKind::OpenAi => Ok(Arc::new(openai::OpenAiProvider::new(config, secret, http)?)),
        ProviderKind::OpenAiCompatible => Ok(Arc::new(
            openai_compatible::OpenAiCompatibleProvider::new(config, secret, http)?,
        )),
        ProviderKind::Ollama => Ok(Arc::new(ollama::OllamaProvider::new(config, secret, http)?)),
        ProviderKind::LibreTranslate => Ok(Arc::new(libretranslate::LibreTranslateProvider::new(
            config, secret, http,
        )?)),
    }
}
