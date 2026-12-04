use regex::Regex;
use std::sync::OnceLock;

const PLACEHOLDER_PREFIX: &str = "[[NEXUS_PROTECTED_";
const PLACEHOLDER_SUFFIX: &str = "]]";

#[derive(Debug, Default, Clone)]
pub struct ProtectedText {
    pub replacements: Vec<(String, String)>,
}

impl ProtectedText {
    pub fn restore(&self, translated: &str) -> Result<String, String> {
        let mut restored = translated.to_string();
        for (placeholder, original) in &self.replacements {
            let count = restored.matches(placeholder).count();
            if count != 1 {
                return Err(format!(
                    "protected placeholder {placeholder} appeared {count} times"
                ));
            }
            restored = restored.replacen(placeholder, original, 1);
        }
        let expected = self
            .replacements
            .iter()
            .map(|(placeholder, _)| placeholder.as_str())
            .collect::<std::collections::HashSet<_>>();
        for found in placeholder_regex().find_iter(translated) {
            if !expected.contains(found.as_str()) {
                return Err(format!(
                    "translation introduced unexpected placeholder {}",
                    found.as_str()
                ));
            }
        }
        Ok(restored)
    }
}

#[derive(Debug, Default, Clone)]
pub struct Protector {
    replacements: Vec<(String, String)>,
    next_index: usize,
}

impl Protector {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn protect(&mut self, text: &str) -> String {
        self.protect_inner(text, true)
    }

    pub fn protect_context(&mut self, text: &str) -> String {
        self.protect_inner(text, false)
    }

    fn protect_inner(&mut self, text: &str, remember: bool) -> String {
        let spans = protected_spans(text);
        if spans.is_empty() {
            return text.to_string();
        }

        let mut output = String::with_capacity(text.len() + spans.len() * 8);
        let mut cursor = 0;
        for (start, end) in spans {
            if start > cursor {
                let Some(prefix) = text.get(cursor..start) else {
                    tracing::debug!(cursor, start, "non-char-boundary slice in protect_inner");
                    return text.to_string();
                };
                output.push_str(prefix);
            }
            let Some(segment) = text.get(start..end) else {
                tracing::debug!(start, end, "non-char-boundary segment in protect_inner");
                return text.to_string();
            };
            let placeholder = format!(
                "{}{}{}",
                PLACEHOLDER_PREFIX, self.next_index, PLACEHOLDER_SUFFIX
            );
            self.next_index += 1;
            if remember {
                self.replacements
                    .push((placeholder.clone(), segment.to_string()));
            }
            output.push_str(&placeholder);
            cursor = end;
        }
        if cursor < text.len() {
            let Some(tail) = text.get(cursor..) else {
                tracing::debug!(cursor, "non-char-boundary tail in protect_inner");
                return text.to_string();
            };
            output.push_str(tail);
        }
        output
    }

    pub fn finish(self, translated: &str) -> Result<String, String> {
        ProtectedText {
            replacements: self.replacements,
        }
        .restore(translated)
    }
}

#[cfg(test)]
pub fn protect_text(text: &str) -> (String, ProtectedText) {
    let mut protector = Protector::new();
    let protected = protector.protect(text);
    let tokens = ProtectedText {
        replacements: protector.replacements,
    };
    (protected, tokens)
}

fn protected_spans(text: &str) -> Vec<(usize, usize)> {
    let mut spans = Vec::new();
    for (priority, regex) in [
        (0u8, fenced_code_regex()),
        (1, inline_code_regex()),
        (2, url_regex()),
        (3, nick_regex()),
        (4, channel_regex()),
    ] {
        for captures in regex.captures_iter(text) {
            let matched = captures.get(1).or_else(|| captures.get(0));
            if let Some(matched) = matched
                && matched.start() < matched.end()
            {
                spans.push((matched.start(), matched.end(), priority));
            }
        }
    }
    spans.sort_by(|left, right| {
        left.0
            .cmp(&right.0)
            .then_with(|| left.2.cmp(&right.2))
            .then_with(|| right.1.cmp(&left.1))
    });

    let mut merged: Vec<(usize, usize)> = Vec::new();
    for (start, end, _) in spans {
        if merged.last().is_some_and(|(_, last_end)| start < *last_end) {
            continue;
        }
        merged.push((start, end));
    }
    merged
}

fn placeholder_regex() -> &'static Regex {
    static REGEX: OnceLock<Regex> = OnceLock::new();
    REGEX.get_or_init(|| Regex::new(r"\[\[NEXUS_PROTECTED_\d+\]\]").expect("placeholder regex"))
}

fn fenced_code_regex() -> &'static Regex {
    static REGEX: OnceLock<Regex> = OnceLock::new();
    REGEX.get_or_init(|| Regex::new(r"(?s)(```.*?```|~~~.*?~~~)").expect("fenced code regex"))
}

fn inline_code_regex() -> &'static Regex {
    static REGEX: OnceLock<Regex> = OnceLock::new();
    REGEX.get_or_init(|| Regex::new(r"`[^`\n]+`").expect("inline code regex"))
}

fn url_regex() -> &'static Regex {
    static REGEX: OnceLock<Regex> = OnceLock::new();
    REGEX.get_or_init(|| Regex::new(r#"(?i)\b(?:https?://|www\.)[^\s<>"']+"#).expect("url regex"))
}

fn nick_regex() -> &'static Regex {
    static REGEX: OnceLock<Regex> = OnceLock::new();
    REGEX.get_or_init(|| {
        Regex::new(r"(?m)(?:^|[\s(\[{<])(@[A-Za-z0-9_\-\[\]\\`^{}|]+)").expect("nick regex")
    })
}

fn channel_regex() -> &'static Regex {
    static REGEX: OnceLock<Regex> = OnceLock::new();
    REGEX.get_or_init(|| {
        Regex::new(r"(?m)(?:^|[\s(\[{<])(#[A-Za-z0-9_\-\[\]\\`^{}|]+)").expect("channel regex")
    })
}
