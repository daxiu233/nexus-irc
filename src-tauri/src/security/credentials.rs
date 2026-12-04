use crate::error::{AppError, AppResult};
use async_trait::async_trait;
#[cfg(test)]
use std::collections::HashMap;
#[cfg(test)]
use std::sync::RwLock;

pub const KEYCHAIN_SERVICE: &str = "com.nexusirc.app";

#[async_trait]
pub trait SecretStore: Send + Sync {
    async fn set(&self, key: &str, value: &str) -> AppResult<()>;
    async fn get(&self, key: &str) -> AppResult<Option<String>>;
    async fn delete(&self, key: &str) -> AppResult<()>;
}

pub struct KeychainStore {
    service: String,
}

impl KeychainStore {
    pub fn new() -> Self {
        Self {
            service: KEYCHAIN_SERVICE.to_string(),
        }
    }
}

impl Default for KeychainStore {
    fn default() -> Self {
        Self::new()
    }
}

#[async_trait]
impl SecretStore for KeychainStore {
    async fn set(&self, key: &str, value: &str) -> AppResult<()> {
        let service = self.service.clone();
        let key = key.to_string();
        let value = value.to_string();
        tokio::task::spawn_blocking(move || {
            let entry = keyring::Entry::new(&service, &key)?;
            entry.set_password(&value)?;
            Ok::<(), keyring::Error>(())
        })
        .await
        .map_err(AppError::from)??;
        Ok(())
    }

    async fn get(&self, key: &str) -> AppResult<Option<String>> {
        let service = self.service.clone();
        let key = key.to_string();
        let result = tokio::task::spawn_blocking(move || {
            let entry = keyring::Entry::new(&service, &key)?;
            match entry.get_password() {
                Ok(value) => Ok(Some(value)),
                Err(keyring::Error::NoEntry) => Ok(None),
                Err(error) => Err(error),
            }
        })
        .await
        .map_err(AppError::from)?;

        result.map_err(AppError::from)
    }

    async fn delete(&self, key: &str) -> AppResult<()> {
        let service = self.service.clone();
        let key = key.to_string();
        let result = tokio::task::spawn_blocking(move || {
            let entry = keyring::Entry::new(&service, &key)?;
            match entry.delete_credential() {
                Ok(()) => Ok(()),
                Err(keyring::Error::NoEntry) => Ok(()),
                Err(error) => Err(error),
            }
        })
        .await
        .map_err(AppError::from)?;

        result.map_err(AppError::from)
    }
}

#[cfg(test)]
#[derive(Default)]
pub struct MemorySecretStore {
    values: RwLock<HashMap<String, String>>,
}

#[cfg(test)]
impl MemorySecretStore {
    pub fn new() -> Self {
        Self::default()
    }
}

#[cfg(test)]
#[async_trait]
impl SecretStore for MemorySecretStore {
    async fn set(&self, key: &str, value: &str) -> AppResult<()> {
        self.values
            .write()
            .map_err(|_| AppError::internal("secret store lock poisoned"))?
            .insert(key.to_string(), value.to_string());
        Ok(())
    }

    async fn get(&self, key: &str) -> AppResult<Option<String>> {
        Ok(self
            .values
            .read()
            .map_err(|_| AppError::internal("secret store lock poisoned"))?
            .get(key)
            .cloned())
    }

    async fn delete(&self, key: &str) -> AppResult<()> {
        self.values
            .write()
            .map_err(|_| AppError::internal("secret store lock poisoned"))?
            .remove(key);
        Ok(())
    }
}
