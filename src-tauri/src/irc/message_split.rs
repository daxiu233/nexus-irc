use unicode_segmentation::UnicodeSegmentation;

pub const TARGET_PAYLOAD_BYTES: usize = 400;
pub const MAX_IRC_LINE_BYTES: usize = 512;

pub fn privmsg_payload_limit(target: &str) -> usize {
    // "PRIVMSG " + target + " :" + payload + CRLF
    let overhead = "PRIVMSG ".len() + target.len() + " :".len() + 2;
    MAX_IRC_LINE_BYTES
        .saturating_sub(overhead)
        .min(TARGET_PAYLOAD_BYTES)
}

pub fn split_message(text: &str, max_bytes: usize) -> Vec<String> {
    if text.is_empty() || max_bytes == 0 {
        return Vec::new();
    }

    let mut chunks = Vec::new();
    for line in text.split(['\r', '\n']) {
        split_line(line, max_bytes, &mut chunks);
    }
    chunks
}

fn split_line(line: &str, max_bytes: usize, chunks: &mut Vec<String>) {
    if line.is_empty() {
        return;
    }

    let mut current = String::new();
    for grapheme in line.graphemes(true) {
        if grapheme.len() > max_bytes {
            if !current.is_empty() {
                chunks.push(std::mem::take(&mut current));
            }
            split_oversized_grapheme(grapheme, max_bytes, chunks);
            continue;
        }

        if current.len() + grapheme.len() > max_bytes {
            chunks.push(std::mem::take(&mut current));
        }
        current.push_str(grapheme);
    }

    if !current.is_empty() {
        chunks.push(current);
    }
}

fn split_oversized_grapheme(grapheme: &str, max_bytes: usize, chunks: &mut Vec<String>) {
    let mut current = String::new();
    for ch in grapheme.chars() {
        if current.len() + ch.len_utf8() > max_bytes {
            chunks.push(std::mem::take(&mut current));
        }
        current.push(ch);
    }
    if !current.is_empty() {
        chunks.push(current);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn splits_utf8_on_grapheme_boundaries() {
        let text = "你好世界🙂👨‍👩‍👧‍👦abcdef";
        let chunks = split_message(text, 13);
        assert!(chunks.len() > 1);
        assert_eq!(chunks.concat(), text);
        for chunk in &chunks {
            assert!(chunk.len() <= 13);
            assert!(std::str::from_utf8(chunk.as_bytes()).is_ok());
        }
    }

    #[test]
    fn keeps_combining_sequences_together() {
        let text = "e\u{301}e\u{301}e\u{301}";
        let chunks = split_message(text, 3);
        assert_eq!(chunks, vec!["e\u{301}", "e\u{301}", "e\u{301}"]);
    }

    #[test]
    fn splits_newlines_into_separate_wire_messages() {
        assert_eq!(
            split_message("one\ntwo\r\nthree", 400),
            ["one", "two", "three"]
        );
    }

    #[test]
    fn leaves_short_text_untouched() {
        assert_eq!(split_message("hello", 400), ["hello"]);
    }

    #[test]
    fn target_reduces_payload_budget() {
        assert_eq!(privmsg_payload_limit("#test"), 400);
        let long_target = format!("#{}", "x".repeat(110));
        assert!(privmsg_payload_limit(&long_target) < 400);
        let impossible_target = format!("#{}", "x".repeat(500));
        assert_eq!(privmsg_payload_limit(&impossible_target), 0);
    }
}
