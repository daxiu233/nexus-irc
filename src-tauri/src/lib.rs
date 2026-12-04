mod commands;
mod error;
mod events;
mod irc;
mod models;
mod security;
mod state;
mod storage;
mod translation;

use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "nexusirc=info,tauri=warn".into()),
        )
        .init();

    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .setup(|app| {
            let state = tauri::async_runtime::block_on(state::AppState::initialize(&app.handle()))?;
            app.manage(state);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::bootstrap,
            commands::list_servers,
            commands::create_server,
            commands::update_server,
            commands::delete_server,
            commands::list_proxies,
            commands::save_proxy,
            commands::delete_proxy,
            commands::set_proxy_secret,
            commands::connect_server,
            commands::disconnect_server,
            commands::get_statuses,
            commands::join_channel,
            commands::part_channel,
            commands::send_message,
            commands::send_raw,
            commands::list_messages,
            commands::list_server_messages,
            commands::mark_read,
            commands::set_favorite,
            commands::search_messages,
            commands::list_members,
            commands::list_providers,
            commands::list_provider_health,
            commands::save_provider,
            commands::delete_provider,
            commands::set_provider_secret,
            commands::set_server_secret,
            commands::test_provider,
            commands::translate_message,
            commands::translate_draft,
            commands::get_preferences,
            commands::save_preferences,
            commands::set_preference,
            commands::set_conversation_translation,
            commands::list_conversations,
            commands::reorder_conversations,
            commands::open_settings_window,
            commands::import_workspace,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Nexus IRC");
}
