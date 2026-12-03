pub mod provider;
pub mod providers;

use crate::error::AppResult;
use crate::events::EventBus;
use crate::models::{
    Conversation, DraftTranslationRequest, Message, ProviderHealth, TranslateMessageRequest,
    TranslationResult, TranslationView,
};
use crate::security::SecretStore;
use crate::storage::SharedStorage;
use std::sync::Arc;

pub struct TranslationService {
    _storage: SharedStorage,
    _credentials: Arc<dyn SecretStore>,
    _http: reqwest::Client,
    _events: EventBus,
}

impl TranslationService {
    pub fn new(
        storage: SharedStorage,
        credentials: Arc<dyn SecretStore>,
        http: reqwest::Client,
        events: EventBus,
    ) -> Self {
        Self {
            _storage: storage,
            _credentials: credentials,
            _http: http,
            _events: events,
        }
    }

    pub fn enqueue_message(&self, _message: &Message, _conversation: &Conversation) {
        todo!("translation agent implements queue")
    }

    pub async fn translate_message(
        &self,
        _request: TranslateMessageRequest,
    ) -> AppResult<TranslationView> {
        todo!()
    }

    pub async fn translate_draft(
        &self,
        _request: DraftTranslationRequest,
    ) -> AppResult<TranslationResult> {
        todo!()
    }

    pub async fn test_provider(&self, _provider_id: &str) -> AppResult<ProviderHealth> {
        todo!()
    }
}

pub type SharedTranslation = Arc<TranslationService>;
