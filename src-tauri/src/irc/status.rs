use crate::events::{AppEvent, EventBus};
use crate::models::{ConnectionState, ConnectionStatus, now_ms};
use std::sync::{Arc, RwLock};

#[derive(Clone)]
pub struct StatusSink {
    server_id: String,
    status: Arc<RwLock<ConnectionStatus>>,
    events: EventBus,
}

impl StatusSink {
    pub fn new(server_id: impl Into<String>, events: EventBus) -> Arc<Self> {
        let server_id = server_id.into();
        Arc::new(Self {
            status: Arc::new(RwLock::new(ConnectionStatus {
                server_id: server_id.clone(),
                state: ConnectionState::Disconnected,
                message: None,
                since: now_ms(),
            })),
            server_id,
            events,
        })
    }

    pub fn server_id(&self) -> &str {
        &self.server_id
    }

    pub fn set(&self, state: ConnectionState, message: Option<String>) {
        let status = {
            let mut guard = self
                .status
                .write()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            guard.state = state;
            guard.message = message;
            guard.since = now_ms();
            guard.clone()
        };
        self.events.emit(AppEvent::ServerStatus { status });
    }

    pub fn snapshot(&self) -> ConnectionStatus {
        self.status
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone()
    }
}
