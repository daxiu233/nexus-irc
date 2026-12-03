use base64::engine::general_purpose::STANDARD;
use base64::Engine as _;

pub const SASL_CHUNK_SIZE: usize = 400;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SaslMechanism {
    Plain,
    External,
}

impl SaslMechanism {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Plain => "PLAIN",
            Self::External => "EXTERNAL",
        }
    }

    pub fn from_name(name: &str) -> Option<Self> {
        if name.eq_ignore_ascii_case("PLAIN") {
            Some(Self::Plain)
        } else if name.eq_ignore_ascii_case("EXTERNAL") {
            Some(Self::External)
        } else {
            None
        }
    }
}

pub fn plain_payload(account: &str, password: &str) -> Vec<u8> {
    let mut payload = Vec::with_capacity(account.len() + password.len() + 2);
    payload.push(0);
    payload.extend_from_slice(account.as_bytes());
    payload.push(0);
    payload.extend_from_slice(password.as_bytes());
    payload
}

pub fn plain_payload_base64(account: &str, password: &str) -> String {
    STANDARD.encode(plain_payload(account, password))
}

pub fn authenticate_chunks(encoded_payload: &str) -> Vec<String> {
    if encoded_payload.is_empty() {
        return vec!["AUTHENTICATE +".to_string()];
    }

    let bytes = encoded_payload.as_bytes();
    let mut commands = bytes
        .chunks(SASL_CHUNK_SIZE)
        .map(|chunk| {
            // Chunks are byte slices of base64 ASCII, so UTF-8 conversion cannot fail.
            let chunk = std::str::from_utf8(chunk).unwrap_or_default();
            format!("AUTHENTICATE {chunk}")
        })
        .collect::<Vec<_>>();

    if bytes.len() % SASL_CHUNK_SIZE == 0 {
        commands.push("AUTHENTICATE +".to_string());
    }

    commands
}

pub fn external_authenticate() -> Vec<String> {
    vec!["AUTHENTICATE +".to_string()]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_plain_payload() {
        assert_eq!(plain_payload("alice", "secret"), b"\0alice\0secret");
        let encoded = plain_payload_base64("alice", "secret");
        assert_eq!(STANDARD.decode(encoded).unwrap(), b"\0alice\0secret");
    }

    #[test]
    fn splits_payload_into_400_byte_chunks() {
        let payload = "a".repeat(950);
        let commands = authenticate_chunks(&payload);
        assert_eq!(commands.len(), 3);
        assert_eq!(commands[0], format!("AUTHENTICATE {}", "a".repeat(400)));
        assert_eq!(commands[1], format!("AUTHENTICATE {}", "a".repeat(400)));
        assert_eq!(commands[2], format!("AUTHENTICATE {}", "a".repeat(150)));
    }

    #[test]
    fn adds_empty_chunk_after_exact_multiple() {
        let payload = "a".repeat(800);
        let commands = authenticate_chunks(&payload);
        assert_eq!(commands.len(), 3);
        assert_eq!(commands[2], "AUTHENTICATE +");
    }

    #[test]
    fn empty_payload_uses_plus() {
        assert_eq!(authenticate_chunks(""), ["AUTHENTICATE +"]);
        assert_eq!(external_authenticate(), ["AUTHENTICATE +"]);
    }
}
