use bytes::BytesMut;
use encoding_rs::Encoding;
use std::io;
use tokio_util::codec::{Decoder, Encoder};

pub const MAX_INBOUND_LINE_BYTES: usize = 16 * 1024;
pub const MAX_OUTBOUND_LINE_BYTES: usize = 512;
pub const LINE_ENDING: &[u8] = b"\r\n";

const SUPPORTED_ENCODINGS: &str = "UTF-8, ISO-8859-1, Windows-1252, GBK, Shift_JIS, EUC-KR, Big5";

#[derive(Debug)]
pub struct IrcLineCodec {
    encoding: &'static Encoding,
}

impl IrcLineCodec {
    pub fn new(label: &str) -> io::Result<Self> {
        Ok(Self {
            encoding: encoding_for_label(label)?,
        })
    }
}

pub(crate) fn encoding_for_label(label: &str) -> io::Result<&'static Encoding> {
    let label = label.trim();
    let encoding = Encoding::for_label(label.as_bytes()).ok_or_else(|| {
        invalid_data(format!(
            "unsupported IRC encoding {label:?}; supported encodings: {SUPPORTED_ENCODINGS}"
        ))
    })?;
    let supported = [
        encoding_rs::UTF_8,
        encoding_rs::WINDOWS_1252,
        encoding_rs::GBK,
        encoding_rs::SHIFT_JIS,
        encoding_rs::EUC_KR,
        encoding_rs::BIG5,
    ]
    .into_iter()
    .any(|candidate| std::ptr::eq(candidate, encoding));
    if !supported {
        return Err(invalid_data(format!(
            "unsupported IRC encoding {label:?}; supported encodings: {SUPPORTED_ENCODINGS}"
        )));
    }
    Ok(encoding)
}

pub(crate) fn validate_line_for_encoding(
    encoding: &'static Encoding,
    line: &str,
) -> Result<(), String> {
    if line.is_empty() {
        return Err("IRC line is empty".to_string());
    }
    if line.chars().any(|ch| matches!(ch, '\r' | '\n' | '\0')) {
        return Err("IRC line contains a line break".to_string());
    }
    let (encoded, _, had_errors) = encoding.encode(line);
    if had_errors {
        return Err(format!(
            "outbound IRC line contains characters not representable in {}",
            encoding.name()
        ));
    }
    let total_len = encoded.len() + LINE_ENDING.len();
    if total_len > MAX_OUTBOUND_LINE_BYTES {
        return Err(format!(
            "outbound IRC line is {total_len} bytes; limit is {MAX_OUTBOUND_LINE_BYTES}"
        ));
    }
    Ok(())
}

fn invalid_data(message: impl Into<String>) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, message.into())
}

/// Decodes one inbound IRC line without ever failing on encoding.
///
/// IRC has no mandated encoding and many networks still carry latin-1/CP1252
/// text, so a non-UTF-8 byte from any remote user must not tear down the
/// connection. Valid UTF-8 is used as-is; anything else is decoded as
/// ISO-8859-1, which maps every byte to a char and therefore never fails.
pub fn decode_line(bytes: &[u8]) -> String {
    match std::str::from_utf8(bytes) {
        Ok(text) => text.to_string(),
        Err(_) => bytes.iter().map(|&byte| char::from(byte)).collect(),
    }
}

impl Decoder for IrcLineCodec {
    type Item = String;
    type Error = io::Error;

    fn decode(&mut self, src: &mut BytesMut) -> Result<Option<Self::Item>, Self::Error> {
        if let Some(newline) = src.iter().position(|byte| *byte == b'\n') {
            let frame_len = newline + 1;
            if frame_len > MAX_INBOUND_LINE_BYTES {
                return Err(invalid_data(format!(
                    "inbound IRC line exceeds {MAX_INBOUND_LINE_BYTES} bytes"
                )));
            }

            let mut frame = src.split_to(frame_len);
            while matches!(frame.last(), Some(b'\r' | b'\n')) {
                frame.truncate(frame.len() - 1);
            }

            if std::ptr::eq(self.encoding, encoding_rs::UTF_8) {
                // Invalid UTF-8 falls back to Latin-1 instead of failing the
                // read, which would drop the whole connection.
                return Ok(Some(decode_line(&frame)));
            }

            let (line, _) = self.encoding.decode_without_bom_handling(&frame);
            return Ok(Some(line.into_owned()));
        }

        if src.len() > MAX_INBOUND_LINE_BYTES {
            return Err(invalid_data(format!(
                "inbound IRC line exceeds {MAX_INBOUND_LINE_BYTES} bytes without a terminator"
            )));
        }

        Ok(None)
    }
}

impl Encoder<String> for IrcLineCodec {
    type Error = io::Error;

    fn encode(&mut self, line: String, dst: &mut BytesMut) -> Result<(), Self::Error> {
        if line.contains(['\r', '\n']) {
            return Err(invalid_data("outbound IRC line contains a line break"));
        }

        let (encoded, _, had_errors) = self.encoding.encode(&line);
        if had_errors {
            return Err(invalid_data(format!(
                "outbound IRC line contains characters not representable in {}",
                self.encoding.name()
            )));
        }

        let total_len = encoded.len() + LINE_ENDING.len();
        if total_len > MAX_OUTBOUND_LINE_BYTES {
            return Err(invalid_data(format!(
                "outbound IRC line is {total_len} bytes; limit is {MAX_OUTBOUND_LINE_BYTES}"
            )));
        }

        dst.reserve(total_len);
        dst.extend_from_slice(encoded.as_ref());
        dst.extend_from_slice(LINE_ENDING);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn decode_with(label: &str, input: &[u8]) -> Result<Option<String>, io::Error> {
        IrcLineCodec::new(label)?.decode(&mut BytesMut::from(input))
    }

    fn decode(input: &[u8]) -> Result<Option<String>, io::Error> {
        decode_with("utf-8", input)
    }

    fn encode_with(label: &str, line: &str) -> Result<Vec<u8>, io::Error> {
        let mut output = BytesMut::new();
        IrcLineCodec::new(label)?.encode(line.to_string(), &mut output)?;
        Ok(output.to_vec())
    }

    fn encode(line: &str) -> Result<Vec<u8>, io::Error> {
        encode_with("utf-8", line)
    }

    #[test]
    fn decodes_utf8_and_strips_line_ending() {
        assert_eq!(
            decode("PRIVMSG #test :你好\r\n".as_bytes()).unwrap(),
            Some("PRIVMSG #test :你好".to_string())
        );
    }

    #[test]
    fn accepts_tagged_lines() {
        let line = "@time=2026-01-01T00:00:00Z;msgid=abc :alice PRIVMSG #x :hi\r\n";
        assert_eq!(
            decode(line.as_bytes()).unwrap().as_deref(),
            Some(line.trim_end())
        );
    }

    #[test]
    fn rejects_oversized_complete_line() {
        let mut line = vec![b'a'; MAX_INBOUND_LINE_BYTES];
        line.push(b'\n');
        assert!(decode(&line).is_err());
    }

    #[test]
    fn rejects_oversized_unterminated_buffer() {
        let line = vec![b'a'; MAX_INBOUND_LINE_BYTES + 1];
        assert!(decode(&line).is_err());
    }

    #[test]
    fn accepts_line_at_bound() {
        let mut line = vec![b'a'; MAX_INBOUND_LINE_BYTES - 1];
        line.push(b'\n');
        assert!(decode(&line).unwrap().is_some());
    }

    #[test]
    fn decodes_invalid_utf8_as_latin1_instead_of_failing() {
        assert_eq!(decode(&[0xff, b'\n']).unwrap(), Some("\u{ff}".to_string()));
        let line = b":bob PRIVMSG #x :caf\xe9 cr\xe8me\r\n";
        assert_eq!(
            decode(line).unwrap(),
            Some(":bob PRIVMSG #x :caf\u{e9} cr\u{e8}me".to_string())
        );
    }

    #[test]
    fn invalid_line_does_not_poison_following_lines() {
        let mut codec = IrcLineCodec::new("utf-8").unwrap();
        let mut buf = BytesMut::from(&b"PRIVMSG #x :\xc3\r\nPING :ok\r\n"[..]);
        assert_eq!(
            codec.decode(&mut buf).unwrap(),
            Some("PRIVMSG #x :\u{c3}".to_string())
        );
        assert_eq!(
            codec.decode(&mut buf).unwrap(),
            Some("PING :ok".to_string())
        );
        assert_eq!(codec.decode(&mut buf).unwrap(), None);
    }

    #[test]
    fn decodes_and_encodes_latin1() {
        assert_eq!(
            decode_with("iso-8859-1", b"PRIVMSG #test :caf\xe9\r\n")
                .unwrap()
                .as_deref(),
            Some("PRIVMSG #test :café")
        );
        assert_eq!(
            encode_with("windows-1252", "PRIVMSG #test :café").unwrap(),
            b"PRIVMSG #test :caf\xe9\r\n"
        );
    }

    #[test]
    fn decodes_and_encodes_gbk() {
        assert_eq!(
            decode_with("GBK", b"PRIVMSG #test :\xc4\xe3\xba\xc3\r\n")
                .unwrap()
                .as_deref(),
            Some("PRIVMSG #test :你好")
        );
        assert_eq!(
            encode_with("GBK", "PRIVMSG #test :你好").unwrap(),
            b"PRIVMSG #test :\xc4\xe3\xba\xc3\r\n"
        );
    }

    #[test]
    fn legacy_decoding_replaces_invalid_sequences() {
        let decoded = decode_with("shift_jis", &[0x81, b' ', b'\n'])
            .unwrap()
            .expect("line");
        assert!(decoded.contains('\u{fffd}'), "{decoded:?}");
    }

    #[test]
    fn rejects_unknown_or_unsupported_encodings() {
        assert!(IrcLineCodec::new("not-a-charset").is_err());
        assert!(IrcLineCodec::new("UTF-16LE").is_err());
    }

    #[test]
    fn supports_required_encoding_labels() {
        for label in [
            "UTF-8",
            "ISO-8859-1",
            "Windows-1252",
            "GBK",
            "Shift_JIS",
            "EUC-KR",
            "Big5",
        ] {
            assert!(IrcLineCodec::new(label).is_ok(), "{label}");
        }
    }

    #[test]
    fn rejects_unrepresentable_outbound_characters() {
        assert!(encode_with("GBK", "PRIVMSG #test :😀").is_err());
    }

    #[test]
    fn encodes_with_crlf() {
        assert_eq!(encode("PING :ok").unwrap(), b"PING :ok\r\n");
    }

    #[test]
    fn rejects_injection_and_oversized_output() {
        assert!(encode("PRIVMSG #x :a\r\nQUIT").is_err());
        let line = format!("PRIVMSG #x :{}", "x".repeat(MAX_OUTBOUND_LINE_BYTES));
        assert!(encode(&line).is_err());
    }

    #[test]
    fn accepts_maximum_outbound_line() {
        let line = "x".repeat(MAX_OUTBOUND_LINE_BYTES - 2);
        assert_eq!(encode(&line).unwrap().len(), MAX_OUTBOUND_LINE_BYTES);
    }

    #[test]
    fn enforces_outbound_limit_after_encoding() {
        let prefix = "PRIVMSG #x :";
        let payload_bytes = MAX_OUTBOUND_LINE_BYTES - LINE_ENDING.len() - prefix.len();
        let line = format!("{prefix}{}", "你".repeat(payload_bytes / 2));
        assert_eq!(
            encode_with("GBK", &line).unwrap().len(),
            MAX_OUTBOUND_LINE_BYTES
        );
        assert!(encode_with("GBK", &format!("{line}你")).is_err());
    }
}
