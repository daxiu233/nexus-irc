use super::language::detect_language;
use super::provider::LanguageTag;
use crate::models::{Conversation, ConversationKind, Message, MessageKind};
use regex::Regex;
use std::sync::OnceLock;

pub const DEFAULT_TARGET_LANG: &str = "zh-CN";
pub const MAX_AUTO_TRANSLATE_CHARS: usize = 50_000;

pub fn should_auto_translate(message: &Message, target: &LanguageTag) -> bool {
    if message.is_history {
        return false;
    }
    // Never ship the user's own words, or services traffic (NickServ etc.,
    // which carries passwords and account data), to a translation provider.
    if message.is_own {
        return false;
    }
    if message.sender.as_deref().is_some_and(is_service_nick) {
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

/// True for a private conversation with a network service (`NickServ`,
/// `ChanServ`, ...). Nothing in such a conversation is auto-translated.
pub fn is_service_conversation(conversation: &Conversation) -> bool {
    conversation.kind == ConversationKind::Dm && is_service_nick(&conversation.name)
}

/// Network services are conventionally named `*Serv` (NickServ, ChanServ,
/// MemoServ, OperServ, HostServ, ...).
pub fn is_service_nick(nick: &str) -> bool {
    let nick = nick.trim();
    nick.len() > 4 && nick.to_ascii_lowercase().ends_with("serv")
}

const SENSITIVE_SERVICE_COMMANDS: &[&str] = &[
    "IDENTIFY", "ID", "REGISTER", "GHOST", "RECOVER", "REGAIN", "RELEASE", "LOGIN", "AUTH",
];

/// If `text` is a services command that carries a password (e.g.
/// `IDENTIFY account hunter2`, `SET PASSWORD hunter2`), returns a redacted
/// form that keeps only the command name; otherwise `None`.
pub fn redact_service_command(text: &str) -> Option<String> {
    let mut words = text.split_whitespace();
    let first = words.next()?.to_ascii_uppercase();
    if SENSITIVE_SERVICE_COMMANDS.contains(&first.as_str()) {
        return words.next().map(|_| format!("{first} ********"));
    }
    if first == "SET" {
        let second = words.next()?.to_ascii_uppercase();
        if matches!(second.as_str(), "PASSWORD" | "PASS") {
            return Some(format!("SET {second} ********"));
        }
    }
    None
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

    fn chat_message(sender: &str, is_own: bool, content: &str) -> Message {
        Message {
            id: "m1".to_string(),
            server_id: "s1".to_string(),
            conversation_id: Some("c1".to_string()),
            sender: Some(sender.to_string()),
            sender_user: None,
            sender_host: None,
            kind: MessageKind::Privmsg,
            content: content.to_string(),
            raw_line: None,
            timestamp: 0,
            server_msgid: None,
            is_own,
            is_history: false,
            translation: None,
        }
    }

    #[test]
    fn never_auto_translates_own_or_services_messages() {
        let target = LanguageTag::new("zh-CN");
        let text = "This is a complete English sentence.";
        assert!(should_auto_translate(
            &chat_message("alice", false, text),
            &target
        ));
        assert!(!should_auto_translate(
            &chat_message("me", true, text),
            &target
        ));
        assert!(!should_auto_translate(
            &chat_message("NickServ", false, text),
            &target
        ));
        assert!(!should_auto_translate(
            &chat_message("chanserv", false, text),
            &target
        ));
        assert!(is_service_nick("MemoServ"));
        assert!(!is_service_nick("serv"));
        assert!(!is_service_nick("alice"));
    }

    #[test]
    fn redacts_password_bearing_service_commands() {
        assert_eq!(
            redact_service_command("IDENTIFY hunter2").as_deref(),
            Some("IDENTIFY ********")
        );
        assert_eq!(
            redact_service_command("identify acct hunter2").as_deref(),
            Some("IDENTIFY ********")
        );
        assert_eq!(
            redact_service_command("REGISTER pw me@example.com").as_deref(),
            Some("REGISTER ********")
        );
        assert_eq!(
            redact_service_command("set password s3cret").as_deref(),
            Some("SET PASSWORD ********")
        );
        assert_eq!(
            redact_service_command("GHOST nick pw").as_deref(),
            Some("GHOST ********")
        );
        assert_eq!(redact_service_command("INFO alice"), None);
        assert_eq!(redact_service_command("SET EMAIL a@b.c"), None);
        assert_eq!(redact_service_command("IDENTIFY"), None);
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
