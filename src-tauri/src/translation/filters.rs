use super::language::detect_language;
use super::provider::LanguageTag;
use crate::models::{Message, MessageKind};
use regex::Regex;
use std::sync::OnceLock;

pub const DEFAULT_TARGET_LANG: &str = "zh-CN";
pub const MAX_AUTO_TRANSLATE_CHARS: usize = 50_000;

pub fn should_auto_translate(message: &Message, target: &LanguageTag) -> bool {
    if message.is_history {
        return false;
    }
    if !matches!(
        message.kind,
        MessageKind::Privmsg | MessageKind::Notice | MessageKind::Action
    ) {
        return false;
    }
    should_translate_text(&message.content, target)
}

pub fn should_translate_text(text: &str, target: &LanguageTag) -> bool {
    let trimmed = text.trim();
    if trimmed.is_empty() || trimmed.chars().count() > MAX_AUTO_TRANSLATE_CHARS {
        return false;
    }
    if trimmed.starts_with('/') || trimmed.starts_with('!') {
        return false;
    }
    if is_code_only(trimmed) {
        return false;
    }
    if is_url_only(trimmed) {
        return false;
    }
    if !has_translatable_text(trimmed) {
        return false;
    }
    if let Some(detected) = detect_language(trimmed) {
        if detected.is_same_language(target) {
            return false;
        }
    }
    true
}

pub fn has_translatable_text(text: &str) -> bool {
    let without_urls = url_regex().replace_all(text, " ");
    without_urls.chars().any(char::is_alphabetic)
}

pub fn is_url_only(text: &str) -> bool {
    let without_urls = url_regex().replace_all(text, " ");
    !without_urls.chars().any(char::is_alphabetic)
}

pub fn is_code_only(text: &str) -> bool {
    let trimmed = text.trim();
    if trimmed.starts_with("```") && trimmed.ends_with("```") && trimmed.len() >= 6 {
        return true;
    }
    if trimmed.starts_with("~~~") && trimmed.ends_with("~~~") && trimmed.len() >= 6 {
        return true;
    }
    if trimmed.starts_with('`') && trimmed.ends_with('`') && trimmed.len() >= 2 {
        return true;
    }
    let without_code = code_regex().replace_all(trimmed, " ");
    !without_code.chars().any(char::is_alphabetic)
}

fn url_regex() -> &'static Regex {
    static REGEX: OnceLock<Regex> = OnceLock::new();
    REGEX.get_or_init(|| Regex::new(r#"(?i)\b(?:https?://|www\.)[^\s<>"']+"#).expect("url regex"))
}

fn code_regex() -> &'static Regex {
    static REGEX: OnceLock<Regex> = OnceLock::new();
    REGEX.get_or_init(|| Regex::new(r"(?s)```.*?```|~~~.*?~~~|`[^`\n]+`").expect("code regex"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn filters_commands_urls_numbers_and_code() {
        let target = LanguageTag::new("zh-CN");
        assert!(!should_translate_text("/join #rust", &target));
        assert!(!should_translate_text("!help", &target));
        assert!(!should_translate_text("https://example.com/a", &target));
        assert!(!should_translate_text(
            "https://example.com https://example.org",
            &target
        ));
        assert!(!should_translate_text("12345", &target));
        assert!(!should_translate_text(
            "```rust\nfn main() {}\n```",
            &target
        ));
        assert!(!should_translate_text("`cargo test`", &target));
        assert!(should_translate_text("hello there", &target));
        assert!(should_translate_text(
            "look at https://example.com please",
            &target
        ));
    }

    #[test]
    fn filters_messages_already_in_target_language() {
        let target = LanguageTag::new("en");
        assert!(!should_translate_text(
            "This is a complete English sentence.",
            &target
        ));
        let target = LanguageTag::new("zh-CN");
        assert!(!should_translate_text(
            "这是一段完整的中文句子，用于语言检测。",
            &target
        ));
        assert!(should_translate_text(
            "This is a complete English sentence.",
            &target
        ));
    }
}
