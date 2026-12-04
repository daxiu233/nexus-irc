use crate::error::{AppError, AppResult};
use crate::events::{AppEvent, EventBus, spawn_bridge};
use crate::irc::IrcManager;
use crate::models::MessageKind;
use crate::security::{KeychainStore, SecretStore};
use crate::storage::Storage;
use crate::translation::TranslationService;
use std::sync::Arc;
use tauri::Manager;

pub struct AppState {
    pub storage: Arc<Storage>,
    pub irc: Arc<IrcManager>,
    pub translation: Arc<TranslationService>,
    pub credentials: Arc<dyn SecretStore>,
}

impl AppState {
    pub async fn initialize(app: &tauri::AppHandle) -> AppResult<Self> {
        let _ = rustls::crypto::ring::default_provider().install_default();

        let app_dir = match std::env::var_os("NEXUSIRC_DATA_DIR").filter(|value| !value.is_empty())
        {
            Some(path) => std::path::PathBuf::from(path),
            None => app
                .path()
                .app_data_dir()
                .map_err(|error| AppError::internal(error.to_string()))?,
        };
        std::fs::create_dir_all(&app_dir)?;

        let storage = Arc::new(Storage::connect(&app_dir.join("nexusirc.db")).await?);
        let credentials: Arc<dyn SecretStore> = Arc::new(KeychainStore::new());
        let events = EventBus::new(1024);
        spawn_bridge(app.clone(), events.subscribe());

        let http = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(30))
            .build()
            .map_err(AppError::from)?;

        let irc = Arc::new(IrcManager::new(
            Arc::clone(&storage),
            Arc::clone(&credentials),
            events.clone(),
        ));
        for server in storage
            .list_servers()
            .await?
            .into_iter()
            .filter(|server| server.auto_connect)
        {
            let irc = Arc::clone(&irc);
            tauri::async_runtime::spawn(async move {
                if let Err(error) = irc.connect(server).await {
                    tracing::warn!(%error, "auto-connect on startup failed");
                }
            });
        }
        let translation = Arc::new(TranslationService::new(
            Arc::clone(&storage),
            Arc::clone(&credentials),
            http.clone(),
            events.clone(),
        ));

        let prune_storage = Arc::clone(&storage);
        tauri::async_runtime::spawn(async move {
            match prune_storage.prune_expired_translation_cache().await {
                Ok(pruned) if pruned > 0 => {
                    tracing::debug!(pruned, "pruned expired translation cache rows");
                }
                Ok(_) => {}
                Err(error) => {
                    tracing::debug!(%error, "failed to prune expired translation cache");
                }
            }
        });

        let mut translation_rx = events.subscribe();
        let translation_storage = Arc::clone(&storage);
        let translation_service = Arc::clone(&translation);
        tauri::async_runtime::spawn(async move {
            loop {
                let event = match translation_rx.recv().await {
                    Ok(event) => event,
                    Err(tokio::sync::broadcast::error::RecvError::Lagged(skipped)) => {
                        tracing::warn!(skipped, "auto-translation listener lagged; continuing");
                        continue;
                    }
                    Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
                };
                // Wait for the row to be stored: translations reference it.
                if let AppEvent::MessagePersisted { message } = event
                    && !message.is_history
                    && !message.is_own
                    && matches!(
                        message.kind,
                        MessageKind::Privmsg | MessageKind::Notice | MessageKind::Action
                    )
                    && let Some(conversation_id) = message.conversation_id.as_deref()
                    && let Ok(Some(conversation)) = translation_storage
                        .get_conversation_light(conversation_id)
                        .await
                {
                    translation_service.enqueue_message(&message, &conversation);
                }
            }
        });

        Ok(Self {
            storage,
            irc,
            translation,
            credentials,
        })
    }
}
