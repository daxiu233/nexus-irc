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

/// Validates a provider base URL. HTTPS is always accepted. Plain HTTP would
/// send the API key (and every translated message) in clear text, so it is
/// only accepted for hosts on this machine or a private network, or when the
/// user explicitly opted in with `allow_insecure`.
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
        "http" if allow_insecure || is_local_host(&parsed) => Ok(trimmed.to_string()),
        "http" => Err(TranslateError::InvalidRequest(
            "plain HTTP is only allowed for local or private-network hosts; use HTTPS or \
             explicitly allow insecure HTTP for this provider"
                .to_string(),
        )),
        other => Err(TranslateError::InvalidRequest(format!(
            "unsupported URL scheme: {other}"
        ))),
    }
}

/// The user's explicit opt-in (`config.allowInsecureHttp`) to plain HTTP for
/// a remote self-hosted provider.
pub fn allows_insecure_http(config: &Value) -> bool {
    config
        .get("allowInsecureHttp")
        .and_then(Value::as_bool)
        .unwrap_or(false)
}

/// Loopback, private (RFC 1918 / unique-local), link-local and `.local` /
/// `.localhost` hosts never leave the user's machine or LAN.
fn is_local_host(url: &Url) -> bool {
    match url.host() {
        Some(url::Host::Ipv4(ip)) => ip.is_loopback() || ip.is_private() || ip.is_link_local(),
        Some(url::Host::Ipv6(ip)) => {
            let first = ip.segments()[0];
            ip.is_loopback() || (first & 0xfe00) == 0xfc00 || (first & 0xffc0) == 0xfe80
        }
        Some(url::Host::Domain(domain)) => {
            let domain = domain.trim_end_matches('.').to_ascii_lowercase();
            domain == "localhost" || domain.ends_with(".localhost") || domain.ends_with(".local")
        }
        None => false,
    }
}

/// Builds a header value for a credential and marks it sensitive so it is
/// never printed by reqwest/hyper debug output.
pub fn sensitive_header(value: &str) -> Result<reqwest::header::HeaderValue, TranslateError> {
    let mut header =
        reqwest::header::HeaderValue::from_str(value).map_err(|_| TranslateError::Auth)?;
    header.set_sensitive(true);
    Ok(header)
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn https_is_always_allowed() {
        assert!(validate_base_url("https://api.example.com/v1/", false).is_ok());
    }

    #[test]
    fn plain_http_is_limited_to_local_hosts_unless_opted_in() {
        for local in [
            "http://localhost:11434",
            "http://127.0.0.1:5000",
            "http://[::1]:8080",
            "http://192.168.1.20:11434",
            "http://10.0.0.5",
            "http://172.16.3.4",
            "http://169.254.1.1",
            "http://[fd00::1]",
            "http://nas.local:5000",
        ] {
            assert!(validate_base_url(local, false).is_ok(), "{local}");
        }
        for remote in [
            "http://api.example.com/v1",
            "http://8.8.8.8",
            "http://172.32.0.1",
            "http://localhost.example.com",
        ] {
            assert!(validate_base_url(remote, false).is_err(), "{remote}");
            assert!(validate_base_url(remote, true).is_ok(), "{remote}");
        }
        assert!(validate_base_url("ftp://example.com", true).is_err());
    }

    #[test]
    fn insecure_opt_in_is_read_from_provider_config() {
        assert!(!allows_insecure_http(&serde_json::json!({})));
        assert!(!allows_insecure_http(
            &serde_json::json!({ "allowInsecureHttp": "yes" })
        ));
        assert!(allows_insecure_http(
            &serde_json::json!({ "allowInsecureHttp": true })
        ));
    }

    #[test]
    fn credential_headers_are_sensitive() {
        assert!(
            sensitive_header("Bearer abc")
                .expect("header")
                .is_sensitive()
        );
    }
}
