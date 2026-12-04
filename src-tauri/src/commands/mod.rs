use crate::error::{AppError, AppResult};
use crate::models::{
    Bootstrap, ConnectionStatus, ConnectionTestResult, Conversation, DraftTranslationRequest,
    ImportSummary, JoinPartRequest, Member, MessagePage, Preferences, ProviderConfig,
    ProviderHealth, ProviderHealthStatus, ProviderInput, ProviderModelsRequest,
    ProviderSecretInput, ProxyConfig, ProxyInput, SearchHit, SendMessageRequest, ServerConfig,
    ServerView, TranslateMessageRequest, TranslationResult, TranslationView, WorkspaceImport,
};
use crate::state::AppState;
use std::collections::{HashMap, HashSet};
use tauri::{AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindowBuilder};
use uuid::Uuid;

#[tauri::command]
pub async fn bootstrap(state: State<'_, AppState>) -> AppResult<Bootstrap> {
    let servers = state.storage.list_servers().await?;
    let conversations = state.storage.list_conversations().await?;
    let providers = state.storage.list_providers().await?;
    let preferences = state.storage.get_preferences().await?;
    let statuses: HashMap<String, ConnectionStatus> = state
        .irc
        .statuses()
        .into_iter()
        .map(|status| (status.server_id.clone(), status))
        .collect();

    let views = servers
        .into_iter()
        .map(|config| {
            let server_id = config.id.clone();
            let unread_count = conversations
                .iter()
                .filter(|conversation| conversation.server_id == server_id)
                .map(|conversation| conversation.unread_count)
                .sum();
            let mention_count = conversations
                .iter()
                .filter(|conversation| conversation.server_id == server_id)
                .map(|conversation| conversation.mention_count)
                .sum();
            ServerView {
                status: statuses
                    .get(&server_id)
                    .cloned()
                    .unwrap_or_else(|| ConnectionStatus::disconnected(server_id)),
                config,
                unread_count,
                mention_count,
            }
        })
        .collect();

    Ok(Bootstrap {
        servers: views,
        conversations,
        providers,
        preferences,
    })
}

#[tauri::command]
pub async fn list_servers(state: State<'_, AppState>) -> AppResult<Vec<ServerView>> {
    Ok(bootstrap(state).await?.servers)
}

#[tauri::command]
pub async fn create_server(
    state: State<'_, AppState>,
    mut server: ServerConfig,
) -> AppResult<ServerConfig> {
    if server.id.trim().is_empty() {
        server.id = Uuid::now_v7().to_string();
    }
    if server.nick.trim().is_empty() {
        return Err(AppError::invalid("nickname is required"));
    }
    if server.host.trim().is_empty() {
        return Err(AppError::invalid("host is required"));
    }
    let saved = state.storage.save_server(&server).await?;
    if saved.auto_connect {
        let irc = state.irc.clone();
        let connect_server = saved.clone();
        let server_id = saved.id.clone();
        tauri::async_runtime::spawn(async move {
            if let Err(error) = irc.connect(connect_server).await {
                tracing::warn!(%error, server_id = %server_id, "auto-connect failed");
            }
        });
    }
    Ok(saved)
}

#[tauri::command]
pub async fn update_server(
    state: State<'_, AppState>,
    server: ServerConfig,
) -> AppResult<ServerConfig> {
    if server.id.trim().is_empty() {
        return Err(AppError::invalid("server id is required"));
    }
    let previous = state.storage.get_server(&server.id).await?;
    let saved = state.storage.save_server(&server).await?;
    // A running session keeps its old config otherwise (review #24).
    if let Some(previous) = previous
        && let Err(error) = state
            .irc
            .apply_updated_config(&previous, saved.clone())
            .await
    {
        tracing::warn!(%error, server_id = %saved.id, "failed to apply server config");
    }
    Ok(saved)
}

#[tauri::command]
pub async fn delete_server(state: State<'_, AppState>, server_id: String) -> AppResult<()> {
    let _ = state.irc.disconnect(&server_id).await;
    // Every key this server may own: the default names, the legacy
    // `server/{id}/sasl` key, and any custom key its refs point to.
    let mut keys: HashSet<String> = ["server_password", "nick_password", "sasl_password", "sasl"]
        .iter()
        .map(|kind| format!("server/{server_id}/{kind}"))
        .collect();
    if let Ok(refs) = state.storage.server_secret_refs(&server_id).await {
        keys.extend(
            [refs.server_password, refs.nick_password, refs.sasl_password]
                .into_iter()
                .flatten(),
        );
    }
    state.storage.delete_server(&server_id).await?;
    for key in keys {
        if let Err(error) = state.credentials.delete(&key).await {
            tracing::debug!(%error, "failed to delete server secret");
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn list_proxies(state: State<'_, AppState>) -> AppResult<Vec<ProxyConfig>> {
    state.storage.list_proxies().await
}

#[tauri::command]
pub async fn save_proxy(state: State<'_, AppState>, input: ProxyInput) -> AppResult<ProxyConfig> {
    input.validate()?;

    let id = input
        .id
        .as_deref()
        .map(str::trim)
        .filter(|id| !id.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| Uuid::now_v7().to_string());
    let existing = state.storage.get_proxy_record(&id).await?;
    let username = input
        .username
        .map(|username| username.trim().to_string())
        .filter(|username| !username.is_empty());
    let proxy = ProxyConfig {
        id,
        kind: input.kind,
        host: input.host.trim().to_string(),
        port: input.port,
        username,
        has_password: existing
            .as_ref()
            .is_some_and(|record| record.config.has_password),
        enabled: input.enabled,
    };
    state.storage.save_proxy(&proxy).await
}

#[tauri::command]
pub async fn delete_proxy(state: State<'_, AppState>, proxy_id: String) -> AppResult<()> {
    if state.storage.get_proxy(&proxy_id).await?.is_none() {
        return Err(AppError::not_found("proxy not found"));
    }
    let _ = state
        .credentials
        .delete(&format!("proxy/{proxy_id}/password"))
        .await;
    state.storage.delete_proxy(&proxy_id).await
}

#[tauri::command]
pub async fn set_proxy_secret(
    state: State<'_, AppState>,
    proxy_id: String,
    secret: String,
) -> AppResult<()> {
    if state.storage.get_proxy(&proxy_id).await?.is_none() {
        return Err(AppError::not_found("proxy not found"));
    }
    let key = format!("proxy/{proxy_id}/password");
    state.credentials.set(&key, &secret).await?;
    state
        .storage
        .set_proxy_secret_ref(&proxy_id, Some(&key))
        .await
}

#[tauri::command]
pub async fn connect_server(state: State<'_, AppState>, server_id: String) -> AppResult<()> {
    let server = state
        .storage
        .get_server(&server_id)
        .await?
        .ok_or_else(|| AppError::not_found("server not found"))?;
    state.irc.connect(server).await
}

#[tauri::command]
pub async fn disconnect_server(state: State<'_, AppState>, server_id: String) -> AppResult<()> {
    state.irc.disconnect(&server_id).await
}

#[tauri::command]
pub async fn test_server_connection(
    state: State<'_, AppState>,
    server: ServerConfig,
) -> AppResult<ConnectionTestResult> {
    state.irc.test_connection(server).await
}

#[tauri::command]
pub async fn get_statuses(state: State<'_, AppState>) -> AppResult<Vec<ConnectionStatus>> {
    Ok(state.irc.statuses())
}

#[tauri::command]
pub async fn join_channel(state: State<'_, AppState>, request: JoinPartRequest) -> AppResult<()> {
    state.irc.join(&request.server_id, &request.channel).await
}

#[tauri::command]
pub async fn part_channel(state: State<'_, AppState>, request: JoinPartRequest) -> AppResult<()> {
    state.irc.part(&request.server_id, &request.channel).await
}

#[tauri::command]
pub async fn send_message(
    state: State<'_, AppState>,
    request: SendMessageRequest,
) -> AppResult<()> {
    state
        .irc
        .send_message(&request.server_id, &request.target, &request.text)
        .await
}

#[tauri::command]
pub async fn send_raw(
    state: State<'_, AppState>,
    server_id: String,
    line: String,
) -> AppResult<()> {
    state.irc.send_raw(&server_id, &line).await
}

#[tauri::command]
pub async fn list_messages(
    state: State<'_, AppState>,
    conversation_id: String,
    limit: Option<u32>,
    before: Option<i64>,
) -> AppResult<MessagePage> {
    state
        .storage
        .list_messages(&conversation_id, limit.unwrap_or(100), before)
        .await
}

#[tauri::command]
pub async fn list_server_messages(
    state: State<'_, AppState>,
    server_id: String,
    limit: Option<u32>,
    before: Option<i64>,
) -> AppResult<MessagePage> {
    state
        .storage
        .list_server_messages(&server_id, limit.unwrap_or(100), before)
        .await
}

#[tauri::command]
pub async fn search_messages(
    state: State<'_, AppState>,
    query: String,
    conversation_id: Option<String>,
    limit: Option<u32>,
) -> AppResult<Vec<SearchHit>> {
    if query.trim().is_empty() {
        return Ok(Vec::new());
    }
    state
        .storage
        .search_messages_in(
            query.trim(),
            conversation_id.as_deref(),
            limit.unwrap_or(50),
        )
        .await
}

#[tauri::command]
pub async fn list_members(
    state: State<'_, AppState>,
    conversation_id: String,
) -> AppResult<Vec<Member>> {
    state.storage.list_members(&conversation_id).await
}

#[tauri::command]
pub async fn list_providers(state: State<'_, AppState>) -> AppResult<Vec<ProviderConfig>> {
    state.storage.list_providers().await
}

#[tauri::command]
pub async fn list_provider_health(state: State<'_, AppState>) -> AppResult<Vec<ProviderHealth>> {
    Ok(state
        .storage
        .list_providers()
        .await?
        .into_iter()
        .map(|provider| ProviderHealth {
            provider_id: provider.id,
            status: ProviderHealthStatus::Unknown,
            message: None,
            latency_ms: None,
        })
        .collect())
}

#[tauri::command]
pub async fn save_provider(
    state: State<'_, AppState>,
    input: ProviderInput,
) -> AppResult<ProviderConfig> {
    let existing = match input.id.as_deref() {
        Some(id) => state.storage.get_provider(id).await?,
        None => None,
    };
    let id = input
        .id
        .clone()
        .filter(|value| !value.trim().is_empty())
        .or_else(|| existing.as_ref().map(|provider| provider.id.clone()))
        .unwrap_or_else(|| Uuid::now_v7().to_string());
    let provider = ProviderConfig {
        id: id.clone(),
        kind: input.kind,
        name: input.name,
        base_url: input.base_url,
        model: input.model,
        enabled: input.enabled,
        is_default: input.is_default,
        is_fallback: input.is_fallback,
        has_secret: existing
            .as_ref()
            .map(|value| value.has_secret)
            .unwrap_or(false),
        config: input.config,
        capabilities: existing
            .as_ref()
            .map(|value| value.capabilities.clone())
            .unwrap_or_default(),
    };
    let endpoint_changed = existing.as_ref().is_some_and(|prev| {
        let default_base = |kind: crate::models::ProviderKind| match kind {
            crate::models::ProviderKind::OpenAi => Some("https://api.openai.com"),
            crate::models::ProviderKind::Ollama => Some("http://127.0.0.1:11434"),
            _ => None,
        };
        let prev_url = prev.base_url.as_deref().or_else(|| default_base(prev.kind));
        let next_url = provider
            .base_url
            .as_deref()
            .or_else(|| default_base(provider.kind));
        prev.kind != provider.kind
            || !crate::translation::providers::common::same_origin(prev_url, next_url)
    });
    let mut saved = state.storage.save_provider(&provider).await?;
    if endpoint_changed {
        let key = format!("provider/{}/api_key", saved.id);
        let _ = state.credentials.delete(&key).await;
        state
            .storage
            .set_provider_secret_ref(&saved.id, None)
            .await?;
        saved.has_secret = false;
    }

    if saved.is_default || saved.is_fallback {
        for mut other in state.storage.list_providers().await? {
            if other.id == saved.id {
                continue;
            }
            let mut changed = false;
            if saved.is_default && other.is_default {
                other.is_default = false;
                changed = true;
            }
            if saved.is_fallback && other.is_fallback {
                other.is_fallback = false;
                changed = true;
            }
            if changed {
                let _ = state.storage.save_provider(&other).await;
            }
        }
    }
    state.translation.invalidate_providers();
    Ok(saved)
}

#[tauri::command]
pub async fn delete_provider(state: State<'_, AppState>, provider_id: String) -> AppResult<()> {
    let _ = state
        .credentials
        .delete(&format!("provider/{provider_id}/api_key"))
        .await;
    let result = state.storage.delete_provider(&provider_id).await;
    state.translation.invalidate_providers();
    result
}

#[tauri::command]
pub async fn set_provider_secret(
    state: State<'_, AppState>,
    input: ProviderSecretInput,
) -> AppResult<()> {
    // Refuse before touching the keychain, so an unknown id leaves no orphan.
    if state
        .storage
        .get_provider(&input.provider_id)
        .await?
        .is_none()
    {
        return Err(AppError::not_found("provider not found"));
    }
    let key = format!("provider/{}/api_key", input.provider_id);
    state.credentials.set(&key, &input.secret).await?;
    if let Err(error) = state
        .storage
        .set_provider_secret_ref(&input.provider_id, Some(&key))
        .await
    {
        // Provider deleted in the meantime: do not leave the secret behind.
        let _ = state.credentials.delete(&key).await;
        return Err(error);
    }
    state.translation.invalidate_providers();
    Ok(())
}

#[tauri::command]
pub async fn set_server_secret(
    state: State<'_, AppState>,
    server_id: String,
    kind: String,
    secret: String,
) -> AppResult<()> {
    match kind.as_str() {
        "server_password" | "nick_password" | "sasl_password" => {}
        other => {
            return Err(AppError::invalid(format!(
                "unsupported secret kind: {other}"
            )));
        }
    }
    if state.storage.get_server(&server_id).await?.is_none() {
        return Err(AppError::not_found("server not found"));
    }
    let key = format!("server/{server_id}/{kind}");
    state.credentials.set(&key, &secret).await?;
    if let Err(error) = state
        .storage
        .set_server_secret_ref(&server_id, &kind, Some(&key))
        .await
    {
        let _ = state.credentials.delete(&key).await;
        return Err(error);
    }
    Ok(())
}

#[tauri::command]
pub async fn test_provider(
    state: State<'_, AppState>,
    provider_id: String,
) -> AppResult<ProviderHealth> {
    state.translation.test_provider(&provider_id).await
}

#[tauri::command]
pub async fn list_provider_models(
    state: State<'_, AppState>,
    request: ProviderModelsRequest,
) -> AppResult<Vec<String>> {
    state.translation.list_models(request).await
}

#[tauri::command]
pub async fn translate_message(
    state: State<'_, AppState>,
    request: TranslateMessageRequest,
) -> AppResult<TranslationView> {
    state.translation.translate_message(request).await
}

#[tauri::command]
pub async fn translate_draft(
    state: State<'_, AppState>,
    request: DraftTranslationRequest,
) -> AppResult<TranslationResult> {
    state.translation.translate_draft(request).await
}

#[tauri::command]
pub async fn get_preferences(state: State<'_, AppState>) -> AppResult<Preferences> {
    state.storage.get_preferences().await
}

#[tauri::command]
pub async fn save_preferences(
    app: AppHandle,
    state: State<'_, AppState>,
    preferences: Preferences,
) -> AppResult<()> {
    state.storage.save_preferences(&preferences).await?;
    crate::apply_native_theme(&app, preferences.theme);
    Ok(())
}

#[tauri::command]
pub async fn set_preference(
    app: AppHandle,
    state: State<'_, AppState>,
    key: String,
    value: serde_json::Value,
) -> AppResult<()> {
    let preferences = state.storage.get_preferences().await?;
    let mut json = serde_json::to_value(&preferences)?;
    let object = json
        .as_object_mut()
        .ok_or_else(|| AppError::internal("preferences are not an object"))?;
    let key_copy = key.clone();
    object.insert(key, value);
    let preferences: Preferences = serde_json::from_value(json)
        .map_err(|error| AppError::invalid(format!("invalid preference value: {error}")))?;
    state.storage.save_preferences(&preferences).await?;
    if key_copy == "allowCloudTranslation" {
        state.translation.invalidate_providers();
    } else if key_copy == "theme" {
        crate::apply_native_theme(&app, preferences.theme);
    }
    Ok(())
}

#[tauri::command]
pub async fn set_conversation_translation(
    state: State<'_, AppState>,
    conversation_id: String,
    enabled: bool,
    target_lang: Option<String>,
    display_mode: String,
    provider_id: Option<String>,
    context_enabled: bool,
) -> AppResult<()> {
    state
        .storage
        .update_conversation_translation(
            &conversation_id,
            enabled,
            target_lang.as_deref(),
            &display_mode,
            provider_id.as_deref(),
            context_enabled,
        )
        .await
}

/// Persists the read marker so unread counts survive a restart. `read_at` is
/// the timestamp (ms) of the newest message seen; defaults to now.
#[tauri::command]
pub async fn mark_read(
    state: State<'_, AppState>,
    conversation_id: String,
    read_at: Option<i64>,
) -> AppResult<()> {
    state
        .storage
        .mark_conversation_read(&conversation_id, read_at)
        .await
}

#[tauri::command]
pub async fn set_favorite(
    state: State<'_, AppState>,
    conversation_id: String,
    favorite: bool,
) -> AppResult<Conversation> {
    state
        .storage
        .set_conversation_favorite(&conversation_id, favorite)
        .await
}

#[tauri::command]
pub async fn list_conversations(state: State<'_, AppState>) -> AppResult<Vec<Conversation>> {
    state.storage.list_conversations().await
}

#[tauri::command]
pub async fn reorder_conversations(
    state: State<'_, AppState>,
    server_id: String,
    ordered_ids: Vec<String>,
) -> AppResult<()> {
    state
        .storage
        .reorder_conversations(&server_id, &ordered_ids)
        .await
}

#[tauri::command]
pub async fn open_settings_window(app: AppHandle, section: Option<String>) -> AppResult<()> {
    let section = match section.as_deref().unwrap_or("general") {
        "general" | "appearance" | "networks" | "translation" | "providers" | "notifications"
        | "privacy" | "data" | "shortcuts" | "about" => {
            section.unwrap_or_else(|| "general".to_string())
        }
        _ => "general".to_string(),
    };

    if let Some(window) = app.get_webview_window("settings") {
        let _ = window.emit("settings://section", &section);
        window.set_focus()?;
        return Ok(());
    }

    let url = WebviewUrl::App(format!("index.html?window=settings&section={section}").into());
    let window = WebviewWindowBuilder::new(&app, "settings", url)
        .title("Nexus IRC 设置")
        .inner_size(980.0, 720.0)
        .min_inner_size(820.0, 600.0)
        .resizable(true)
        .center()
        .build()?;
    window.set_focus()?;
    Ok(())
}

#[tauri::command]
pub async fn import_workspace(
    state: State<'_, AppState>,
    payload: String,
) -> AppResult<ImportSummary> {
    let import: WorkspaceImport = serde_json::from_str(&payload)
        .map_err(|error| AppError::invalid(format!("invalid workspace file: {error}")))?;
    if import.format != "nexus-irc-workspace" {
        return Err(AppError::invalid("not a Nexus IRC workspace file"));
    }
    if import.version != 1 {
        return Err(AppError::invalid(format!(
            "unsupported workspace version: {}",
            import.version
        )));
    }

    let existing_servers = state.storage.list_servers().await?;
    let existing_conversations = state.storage.list_conversations().await?;
    let mut server_ids = existing_servers
        .iter()
        .map(|server| server.id.clone())
        .collect::<HashSet<_>>();
    let normalize_opt = |value: &Option<String>| {
        value
            .as_deref()
            .map(str::trim)
            .filter(|item| !item.is_empty())
            .map(str::to_ascii_lowercase)
    };
    for server in &import.servers {
        // Saved secret references survive save_server, so re-pointing an
        // existing server at another endpoint would hand its stored
        // passwords to whoever runs that endpoint.
        if let Some(existing) = existing_servers.iter().find(|item| item.id == server.id)
            && (!existing.host.eq_ignore_ascii_case(server.host.trim())
                || existing.port != server.port
                || existing.tls != server.tls
                || normalize_opt(&existing.tls_server_name)
                    != normalize_opt(&server.tls_server_name))
        {
            return Err(AppError::invalid(format!(
                "workspace would change the address of existing server {}; \
                 remove it first or edit it manually",
                existing.name
            )));
        }
        if server.id.trim().is_empty() {
            return Err(AppError::invalid(
                "workspace contains a server without an id",
            ));
        }
        if server.host.trim().is_empty() || server.nick.trim().is_empty() {
            return Err(AppError::invalid(format!(
                "server {} is missing host or nickname",
                server.id
            )));
        }
        server_ids.insert(server.id.clone());
    }
    for conversation in &import.conversations {
        if conversation.id.trim().is_empty() || conversation.name.trim().is_empty() {
            return Err(AppError::invalid(
                "workspace contains a conversation without id or name",
            ));
        }
        if !server_ids.contains(&conversation.server_id) {
            return Err(AppError::invalid(format!(
                "conversation {} references an unknown server",
                conversation.id
            )));
        }
        if let Some(existing) = existing_conversations
            .iter()
            .find(|item| item.id == conversation.id)
            && existing.server_id != conversation.server_id
        {
            return Err(AppError::invalid(format!(
                "workspace would move existing conversation {} to another server",
                conversation.id
            )));
        }
    }

    let servers = import
        .servers
        .iter()
        .map(|server| {
            let existing = existing_servers.iter().find(|item| item.id == server.id);
            let mut server = server.clone();
            server.has_nick_password = false;
            server.has_server_password = false;
            // Preserve an existing server's proxy and client cert so importing
            // never silently drops Tor/SOCKS routing; strip them for new servers.
            server.proxy_id = existing.and_then(|item| item.proxy_id.clone());
            server.client_cert_path = existing.and_then(|item| item.client_cert_path.clone());
            server.auto_connect = false;
            server
        })
        .collect::<Vec<_>>();
    let conversations = import
        .conversations
        .iter()
        .map(|conversation| {
            let mut conversation = conversation.clone();
            conversation.provider_id = None;
            conversation
        })
        .collect::<Vec<_>>();
    // One transaction: a failure half-way (e.g. a UNIQUE conflict) must not
    // leave a partially imported workspace behind.
    state
        .storage
        .import_workspace(&servers, &conversations)
        .await?;
    let server_count = servers.len();
    let conversation_count = conversations.len();

    Ok(ImportSummary {
        servers: server_count,
        conversations: conversation_count,
    })
}

#[tauri::command]
pub async fn export_workspace_file(path: String, payload: String) -> AppResult<()> {
    let trimmed_path = path.trim();
    if trimmed_path.is_empty() {
        return Err(AppError::invalid("export path is required"));
    }
    let is_json = std::path::Path::new(trimmed_path)
        .extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case("json"));
    if !is_json {
        return Err(AppError::invalid("export path must end with .json"));
    }
    let import: WorkspaceImport = serde_json::from_str(&payload)
        .map_err(|error| AppError::invalid(format!("invalid workspace payload: {error}")))?;
    if import.format != "nexus-irc-workspace" {
        return Err(AppError::invalid("not a Nexus IRC workspace payload"));
    }
    tokio::fs::write(trimmed_path, payload.as_bytes()).await?;
    Ok(())
}
