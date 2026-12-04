#![cfg_attr(not(test), deny(clippy::unwrap_used))]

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

    let mut builder = tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build());
    if std::env::var_os("NEXUSIRC_DATA_DIR").is_none() {
        builder = builder.plugin(tauri_plugin_window_state::Builder::default().build());
    }
    builder
        .setup(|app| {
            let state = tauri::async_runtime::block_on(state::AppState::initialize(app.handle()))?;
            let initial_theme = tauri::async_runtime::block_on(state.storage.get_preferences())
                .map(|preferences| preferences.theme)
                .unwrap_or_default();
            app.manage(state);
            apply_native_theme(app.handle(), initial_theme);
            if let Some(window) = app.get_webview_window("main") {
                let handle = window.clone();
                window.on_window_event(move |event| {
                    if let tauri::WindowEvent::ThemeChanged(_) = event {
                        paint_window_background(&handle, None);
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
            commands::export_workspace_file,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Nexus IRC");
}

pub(crate) fn apply_native_theme<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    theme: models::Theme,
) {
    let native_theme = match theme {
        models::Theme::Light => Some(tauri::Theme::Light),
        models::Theme::Dark => Some(tauri::Theme::Dark),
        models::Theme::System => None,
    };
    app.set_theme(native_theme);
    for label in ["main", "settings"] {
        if let Some(window) = app.get_webview_window(label) {
            paint_window_background(&window, native_theme);
        }
    }
}

/// Native window background matching the system appearance, so a dark-mode
/// launch does not flash white before the webview paints. Mirrors the
/// pre-CSS colours in index.html.
fn paint_window_background<R: tauri::Runtime>(
    window: &tauri::WebviewWindow<R>,
    explicit: Option<tauri::Theme>,
) {
    let resolved = explicit.or_else(|| window.theme().ok());
    let color = match resolved {
        Some(tauri::Theme::Dark) => tauri::window::Color(0x1a, 0x1a, 0x1c, 0xff),
        _ => tauri::window::Color(0xf1, 0xf1, 0xf3, 0xff),
    };
    if let Err(error) = window.set_background_color(Some(color)) {
        tracing::debug!(%error, "failed to set window background colour");
    }
}
