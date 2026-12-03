use bytes::BytesMut;
use std::io;
use tokio_util::codec::{Decoder, Encoder};

pub const MAX_INBOUND_LINE_BYTES: usize = 16 * 1024;
pub const MAX_OUTBOUND_LINE_BYTES: usize = 512;
pub const LINE_ENDING: &[u8] = b"\r\n";

#[derive(Debug, Default)]
pub struct IrcLineCodec;

impl IrcLineCodec {
    pub fn new() -> Self {
        Self
    }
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

            return Ok(Some(decode_line(&frame)));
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

        let total_len = line.len() + LINE_ENDING.len();
        if total_len > MAX_OUTBOUND_LINE_BYTES {
            return Err(invalid_data(format!(
                "outbound IRC line is {total_len} bytes; limit is {MAX_OUTBOUND_LINE_BYTES}"
            )));
        }

        dst.reserve(total_len);
        dst.extend_from_slice(line.as_bytes());
        dst.extend_from_slice(LINE_ENDING);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn decode(input: &[u8]) -> Result<Option<String>, io::Error> {
        IrcLineCodec::new().decode(&mut BytesMut::from(input))
    }

    fn encode(line: &str) -> Result<Vec<u8>, io::Error> {
        let mut output = BytesMut::new();
        IrcLineCodec::new().encode(line.to_string(), &mut output)?;
        Ok(output.to_vec())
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
        let mut codec = IrcLineCodec::new();
        let mut buf = BytesMut::from(&b"PRIVMSG #x :\xc3\r\nPING :ok\r\n"[..]);
        assert_eq!(
            codec.decode(&mut buf).unwrap(),
            Some("PRIVMSG #x :\u{c3}".to_string())
        );
        assert_eq!(codec.decode(&mut buf).unwrap(), Some("PING :ok".to_string()));
        assert_eq!(codec.decode(&mut buf).unwrap(), None);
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
}
