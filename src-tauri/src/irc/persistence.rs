use crate::error::AppResult;
use crate::models::{Conversation, Member, Message};
use crate::storage::SharedStorage;
use async_trait::async_trait;

#[async_trait]
pub trait SessionPersistence: Send + Sync {
    async fn load_conversations(&self, server_id: &str) -> AppResult<Vec<Conversation>>;
    async fn load_members(&self, conversation_id: &str) -> AppResult<Vec<Member>>;
    async fn save_conversation(&self, conversation: &Conversation) -> AppResult<Conversation>;
    async fn insert_message(&self, message: &Message) -> AppResult<()>;
    async fn replace_members(&self, conversation_id: &str, members: &[Member]) -> AppResult<()>;
}

pub struct StoragePersistence {
    storage: SharedStorage,
}

impl StoragePersistence {
    pub fn new(storage: SharedStorage) -> Self {
        Self { storage }
    }
}

#[async_trait]
impl SessionPersistence for StoragePersistence {
    async fn load_conversations(&self, server_id: &str) -> AppResult<Vec<Conversation>> {
        let conversations = self.storage.list_conversations().await?;
        Ok(conversations
            .into_iter()
            .filter(|conversation| conversation.server_id == server_id)
            .collect())
    }

    async fn load_members(&self, conversation_id: &str) -> AppResult<Vec<Member>> {
        self.storage.list_members(conversation_id).await
    }

    async fn save_conversation(&self, conversation: &Conversation) -> AppResult<Conversation> {
        // The session only owns protocol fields; never clobber user settings.
        self.storage
            .save_conversation_protocol_fields(conversation)
            .await
    }

    async fn insert_message(&self, message: &Message) -> AppResult<()> {
        self.storage.insert_message(message).await
    }

    async fn replace_members(&self, conversation_id: &str, members: &[Member]) -> AppResult<()> {
        self.storage.replace_members(conversation_id, members).await
    }
}
