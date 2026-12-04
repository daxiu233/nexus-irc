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
            if let Some(window) = app.get_webview_window("main") {
                paint_window_background(&window);
                let handle = window.clone();
                window.on_window_event(move |event| {
                    if let tauri::WindowEvent::ThemeChanged(_) = event {
                        paint_window_background(&handle);
                    }
                });
            }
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
            commands::test_server_connection,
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
            commands::list_provider_models,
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

/// Native window background matching the system appearance, so a dark-mode
/// launch does not flash white before the webview paints. Mirrors the
/// pre-CSS colours in index.html.
fn paint_window_background<R: tauri::Runtime>(window: &tauri::WebviewWindow<R>) {
    let color = match window.theme() {
        Ok(tauri::Theme::Dark) => tauri::window::Color(0x1a, 0x1a, 0x1c, 0xff),
        _ => tauri::window::Color(0xf1, 0xf1, 0xf3, 0xff),
    };
    if let Err(error) = window.set_background_color(Some(color)) {
        tracing::debug!(%error, "failed to set window background colour");
    }
}
