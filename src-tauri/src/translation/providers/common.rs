use crate::translation::provider::TranslateError;
use reqwest::StatusCode;
use reqwest::header::{HeaderMap, RETRY_AFTER};
use serde_json::Value;
use std::time::Duration;
use url::Url;

pub fn request_timeout(timeout_ms: u64) -> Duration {
    Duration::from_millis(timeout_ms.max(1))
}

pub fn map_transport_error(error: reqwest::Error) -> TranslateError {
    if error.is_timeout() {
        TranslateError::Timeout
    } else if error.is_connect() {
        TranslateError::Network("connection failed".to_string())
    } else if error.is_decode() {
        TranslateError::Parse("invalid response body".to_string())
    } else {
        TranslateError::Network("request failed".to_string())
    }
}

pub fn retry_after_ms(headers: &HeaderMap) -> Option<u64> {
    headers
        .get(RETRY_AFTER)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.trim().parse::<u64>().ok())
        .map(|seconds| seconds.saturating_mul(1_000))
}

pub fn status_error(status: StatusCode, body: &str, retry_after_ms: Option<u64>) -> TranslateError {
    let message = error_message(body);
    match status.as_u16() {
        401 | 403 => TranslateError::Auth,
        408 | 504 => TranslateError::Timeout,
        413 => TranslateError::ContentTooLarge,
        429 => TranslateError::RateLimited { retry_after_ms },
        400 | 422 => {
            if looks_like_language_error(&message) {
                TranslateError::UnsupportedLanguage
            } else {
                TranslateError::InvalidRequest(message)
            }
        }
        404 => TranslateError::Unavailable(message),
        500..=599 => TranslateError::Unavailable(message),
        _ => TranslateError::InvalidRequest(message),
    }
}

pub fn error_message(body: &str) -> String {
    let trimmed = body.trim();
    if trimmed.is_empty() {
        return "provider returned an empty error response".to_string();
    }
    if let Ok(value) = serde_json::from_str::<Value>(trimmed) {
        for pointer in [
            "/error/message",
            "/error",
            "/message",
            "/detail",
            "/error_msg",
        ] {
            if let Some(found) = value.pointer(pointer) {
                let message = match found {
                    Value::String(message) => message.clone(),
                    other => other.to_string(),
                };
                if !message.trim().is_empty() {
                    return truncate(&message, 500);
                }
            }
        }
    }
    truncate(trimmed, 500)
}

pub fn looks_like_language_error(message: &str) -> bool {
    let lower = message.to_ascii_lowercase();
    (lower.contains("language") || lower.contains("target_lang") || lower.contains("source_lang"))
        && (lower.contains("not supported")
            || lower.contains("unsupported")
            || lower.contains("invalid")
            || lower.contains("unknown"))
}

pub fn truncate(value: &str, max_chars: usize) -> String {
    let mut output: String = value.chars().take(max_chars).collect();
    if value.chars().count() > max_chars {
        output.push('…');
    }
    output
}

pub fn char_count(value: &str) -> u64 {
    value.chars().count() as u64
}

pub fn decode_html_entities(value: &str) -> String {
    value
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&apos;", "'")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&amp;", "&")
}

pub fn validate_base_url(value: &str, allow_insecure: bool) -> Result<String, TranslateError> {
    let trimmed = value.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        return Err(TranslateError::InvalidRequest(
            "base URL is required".to_string(),
        ));
    }
    let parsed = Url::parse(trimmed)
        .map_err(|error| TranslateError::InvalidRequest(format!("invalid base URL: {error}")))?;
    match parsed.scheme() {
        "https" => Ok(trimmed.to_string()),
        "http" if allow_insecure || is_loopback(parsed.host_str().unwrap_or_default()) => {
            Ok(trimmed.to_string())
        }
        "http" => Err(TranslateError::InvalidRequest(
            "HTTP is only allowed for local or explicitly configured self-hosted providers"
                .to_string(),
        )),
        other => Err(TranslateError::InvalidRequest(format!(
            "unsupported URL scheme: {other}"
        ))),
    }
}

fn is_loopback(host: &str) -> bool {
    matches!(host, "localhost" | "127.0.0.1" | "::1" | "[::1]")
}

pub fn deepl_translate_url(base: &str) -> String {
    let base = base.trim_end_matches('/');
    if base.ends_with("/v2/translate") {
        base.to_string()
    } else if base.ends_with("/v2") {
        format!("{base}/translate")
    } else {
        format!("{base}/v2/translate")
    }
}

pub fn deepl_usage_url(base: &str) -> String {
    let translate = deepl_translate_url(base);
    translate
        .strip_suffix("/translate")
        .map(|prefix| format!("{prefix}/usage"))
        .unwrap_or_else(|| format!("{translate}/usage"))
}

pub fn google_translate_url(base: &str) -> String {
    let base = base.trim_end_matches('/');
    if base.ends_with("/v2/translate") {
        base.trim_end_matches("/translate").to_string()
    } else if base.ends_with("/v2") {
        base.to_string()
    } else if base.ends_with("/translate") {
        format!("{base}/v2")
    } else if base.contains("/language/translate") {
        format!("{base}/v2")
    } else {
        format!("{base}/language/translate/v2")
    }
}

pub fn google_languages_url(base: &str) -> String {
    format!("{}/languages", google_translate_url(base))
}

pub fn google_detect_url(base: &str) -> String {
    format!("{}/detect", google_translate_url(base))
}

pub fn openai_chat_url(base: &str) -> String {
    let base = base.trim_end_matches('/');
    if base.ends_with("/chat/completions") {
        base.to_string()
    } else if base.ends_with("/v1") {
        format!("{base}/chat/completions")
    } else {
        format!("{base}/v1/chat/completions")
    }
}

pub fn openai_models_url(base: &str) -> String {
    let chat = openai_chat_url(base);
    chat.strip_suffix("/chat/completions")
        .map(|prefix| format!("{prefix}/models"))
        .unwrap_or_else(|| format!("{chat}/models"))
}

pub fn ollama_chat_url(base: &str) -> String {
    let base = base.trim_end_matches('/');
    if base.ends_with("/api/chat") {
        base.to_string()
    } else if base.ends_with("/api") {
        format!("{base}/chat")
    } else {
        format!("{base}/api/chat")
    }
}

pub fn ollama_tags_url(base: &str) -> String {
    let chat = ollama_chat_url(base);
    chat.strip_suffix("/chat")
        .map(|prefix| format!("{prefix}/tags"))
        .unwrap_or_else(|| format!("{chat}/tags"))
}

pub fn libretranslate_translate_url(base: &str) -> String {
    let base = base.trim_end_matches('/');
    if base.ends_with("/translate") {
        base.to_string()
    } else {
        format!("{base}/translate")
    }
}

pub fn libretranslate_languages_url(base: &str) -> String {
    let translate = libretranslate_translate_url(base);
    translate
        .strip_suffix("/translate")
        .map(|prefix| format!("{prefix}/languages"))
        .unwrap_or_else(|| format!("{translate}/languages"))
}

pub fn libretranslate_detect_url(base: &str) -> String {
    let translate = libretranslate_translate_url(base);
    translate
        .strip_suffix("/translate")
        .map(|prefix| format!("{prefix}/detect"))
        .unwrap_or_else(|| format!("{translate}/detect"))
}
