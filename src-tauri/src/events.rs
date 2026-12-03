use crate::models::{
    ConnectionStatus, Conversation, Member, Message, ProviderHealth, TranslationView,
};
use serde::Serialize;
use tauri::{AppHandle, Emitter};
use tokio::sync::broadcast;

pub const EVENT_NAME: &str = "nexus://event";

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum AppEvent {
    ServerStatus { status: ConnectionStatus },
    MessageCreated { message: Message },
    MessageUpdated { message: Message },
    TranslationUpdated {
        message_id: String,
        translation: TranslationView,
    },
    ConversationUpdated { conversation: Conversation },
    MembersUpdated {
        conversation_id: String,
        members: Vec<Member>,
    },
    ProviderHealthChanged { health: ProviderHealth },
    Notification {
        conversation_id: String,
        title: String,
        body: String,
    },
}

#[derive(Clone)]
pub struct EventBus {
    tx: broadcast::Sender<AppEvent>,
}

impl EventBus {
    pub fn new(capacity: usize) -> Self {
        let (tx, _) = broadcast::channel(capacity);
        Self { tx }
    }

    pub fn subscribe(&self) -> broadcast::Receiver<AppEvent> {
        self.tx.subscribe()
    }

    pub fn emit(&self, event: AppEvent) {
        let _ = self.tx.send(event);
    }
}

pub fn spawn_bridge(app: AppHandle, mut rx: broadcast::Receiver<AppEvent>) {
    tauri::async_runtime::spawn(async move {
        loop {
            match rx.recv().await {
                Ok(event) => {
                    if let Err(error) = app.emit(EVENT_NAME, event) {
                        tracing::warn!(%error, "failed to emit app event");
                    }
                }
                Err(broadcast::error::RecvError::Lagged(skipped)) => {
                    tracing::warn!(skipped, "app event listener lagged");
                }
                Err(broadcast::error::RecvError::Closed) => break,
            }
        }
    });
}
