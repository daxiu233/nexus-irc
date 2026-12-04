use crate::models::{
    ConnectionStatus, Conversation, Member, Message, ProviderHealth, TranslationView,
};
use serde::Serialize;
use serde_json::json;
use tauri::{AppHandle, Emitter};
use tokio::sync::broadcast;

#[derive(Debug, Clone, Serialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum AppEvent {
    ServerStatus {
        status: ConnectionStatus,
    },
    MessageCreated {
        message: Message,
    },
    MessageUpdated {
        message: Message,
    },
    /// Internal: a freshly received message has been written to the database.
    /// Work that needs the stored row (auto-translation) listens for this
    /// instead of `MessageCreated`, which fires before the write. Not
    /// forwarded to the webview.
    MessagePersisted {
        message: Message,
    },
    TranslationUpdated {
        message_id: String,
        translation: TranslationView,
    },
    ConversationUpdated {
        conversation: Conversation,
    },
    /// Full member list: NAMES completed, own JOIN/PART/KICK, disconnect.
    MembersUpdated {
        conversation_id: String,
        members: Vec<Member>,
    },
    /// Incremental change from JOIN/PART/QUIT/KICK/NICK/MODE/AWAY/ACCOUNT.
    /// Apply `removed` (nick keys) first, then `upserted`, so a NICK change
    /// is a removal of the old key plus an upsert of the new one.
    MembersDelta {
        conversation_id: String,
        upserted: Vec<Member>,
        removed: Vec<String>,
    },
    ProviderHealthChanged {
        health: ProviderHealth,
    },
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
                    let result = match event {
                        AppEvent::ServerStatus { status } => {
                            app.emit("irc://status", json!({ "status": status }))
                        }
                        AppEvent::MessageCreated { message }
                        | AppEvent::MessageUpdated { message } => {
                            app.emit("irc://message", message)
                        }
                        AppEvent::TranslationUpdated {
                            message_id,
                            translation,
                        } => app.emit(
                            "irc://message-translation",
                            json!({ "messageId": message_id, "translation": translation }),
                        ),
                        AppEvent::ConversationUpdated { conversation } => {
                            app.emit("irc://conversation", conversation)
                        }
                        AppEvent::MembersUpdated {
                            conversation_id,
                            members,
                        } => app.emit(
                            "irc://members",
                            json!({ "conversationId": conversation_id, "members": members }),
                        ),
                        AppEvent::MessagePersisted { .. } => Ok(()),
                        AppEvent::MembersDelta {
                            conversation_id,
                            upserted,
                            removed,
                        } => app.emit(
                            "irc://members-delta",
                            json!({
                                "conversationId": conversation_id,
                                "upserted": upserted,
                                "removed": removed
                            }),
                        ),
                        AppEvent::ProviderHealthChanged { health } => {
                            app.emit("translation://provider-health", health)
                        }
                        AppEvent::Notification {
                            conversation_id,
                            title,
                            body,
                        } => app.emit(
                            "app://notification",
                            json!({
                                "conversationId": conversation_id,
                                "title": title,
                                "body": body
                            }),
                        ),
                    };
                    if let Err(error) = result {
                        tracing::warn!(%error, "failed to emit app event");
                    }
                }
                Err(broadcast::error::RecvError::Lagged(skipped)) => {
                    tracing::warn!(skipped, "app event listener lagged");
                    // Dropped member deltas would leave the UI's lists out of
                    // sync; ask it to reload them from the database.
                    if let Err(error) = app.emit("irc://members-resync", ()) {
                        tracing::warn!(%error, "failed to emit members resync");
                    }
                }
                Err(broadcast::error::RecvError::Closed) => break,
            }
        }
    });
}
