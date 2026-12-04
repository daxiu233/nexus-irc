use irc_proto::{CapSubCommand, Command, Message, Prefix};
use std::collections::BTreeMap;

pub fn parse_line(line: &str) -> Result<Message, irc_proto::error::ProtocolError> {
    line.parse()
}

/// Splits the IRC parameters following the command in a raw IRC line, preserving
/// all parameter boundaries beyond `irc-proto`'s 14-parameter cap.
pub fn raw_command_params(raw: &str) -> Vec<&str> {
    let mut rest = raw.trim_end_matches(['\r', '\n']);
    if rest.starts_with('@') {
        let Some((_, after_tags)) = rest.split_once(' ') else {
            return Vec::new();
        };
        rest = after_tags.trim_start_matches(' ');
    }
    if rest.starts_with(':') {
        let Some((_, after_prefix)) = rest.split_once(' ') else {
            return Vec::new();
        };
        rest = after_prefix.trim_start_matches(' ');
    }
    let Some((_, after_command)) = rest.split_once(' ') else {
        return Vec::new();
    };
    rest = after_command.trim_start_matches(' ');

    let mut params = Vec::new();
    while !rest.is_empty() {
        if let Some(trailing) = rest.strip_prefix(':') {
            params.push(trailing);
            break;
        }
        match rest.split_once(' ') {
            Some((head, tail)) => {
                params.push(head);
                rest = tail.trim_start_matches(' ');
            }
            None => {
                params.push(rest);
                break;
            }
        }
    }
    params
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct TagMap {
    values: BTreeMap<String, Option<String>>,
}

impl TagMap {
    pub fn from_message(message: &Message) -> Self {
        let mut values = BTreeMap::new();
        for tag in message.tags.as_deref().unwrap_or_default() {
            values.insert(tag.0.clone(), tag.1.clone());
        }
        Self { values }
    }

    pub fn get(&self, key: &str) -> Option<&str> {
        self.values.get(key).and_then(|value| value.as_deref())
    }

    pub fn time_ms(&self) -> Option<i64> {
        self.get("time")?
            .parse::<jiff::Timestamp>()
            .ok()
            .map(|timestamp| timestamp.as_millisecond())
    }

    pub fn msgid(&self) -> Option<&str> {
        self.get("msgid").filter(|value| !value.is_empty())
    }

    pub fn account(&self) -> Option<&str> {
        self.get("account")
            .filter(|value| !value.is_empty() && *value != "*")
    }

    pub fn batch(&self) -> Option<&str> {
        self.get("batch").filter(|value| !value.is_empty())
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SenderInfo<'a> {
    pub nick: &'a str,
    pub user: Option<&'a str>,
    pub host: Option<&'a str>,
}

pub fn sender_info(message: &Message) -> Option<SenderInfo<'_>> {
    match message.prefix.as_ref()? {
        Prefix::Nickname(nick, user, host) => Some(SenderInfo {
            nick,
            user: (!user.is_empty()).then_some(user.as_str()),
            host: (!host.is_empty()).then_some(host.as_str()),
        }),
        Prefix::ServerName(_) => None,
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct CapFrame {
    pub subcommand: CapSubCommand,
    pub more: bool,
    pub capabilities: String,
}

pub fn cap_frame(command: &Command) -> Option<CapFrame> {
    match command {
        Command::CAP(_, subcommand, first, second) => {
            let (more, capabilities) = match second {
                Some(capabilities) => (first.as_deref() == Some("*"), capabilities.clone()),
                None => (false, first.clone().unwrap_or_default()),
            };
            Some(CapFrame {
                subcommand: *subcommand,
                more,
                capabilities,
            })
        }
        _ => None,
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CtcpMessage<'a> {
    pub command: &'a str,
    pub arguments: Option<&'a str>,
}

/// Parses a CTCP message. The closing `\x01` is optional (the CTCP spec
/// allows clients to drop it, and some do).
pub fn parse_ctcp(content: &str) -> Option<CtcpMessage<'_>> {
    let inner = content.strip_prefix('\u{1}')?;
    let inner = inner.strip_suffix('\u{1}').unwrap_or(inner);
    if inner.is_empty() {
        return None;
    }
    let (command, arguments) = match inner.split_once(' ') {
        Some((command, arguments)) => (command, Some(arguments)),
        None => (inner, None),
    };
    Some(CtcpMessage { command, arguments })
}

pub fn ctcp_action(content: &str) -> Option<&str> {
    let ctcp = parse_ctcp(content)?;
    ctcp.command
        .eq_ignore_ascii_case("ACTION")
        .then_some(ctcp.arguments.unwrap_or_default())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_ircv3_tags_and_server_time() {
        let message = parse_line(
            "@time=2026-12-04T10:11:12.345Z;msgid=abc;account=alice;batch=hist1 :alice!a@h PRIVMSG #x :hi",
        )
        .unwrap();
        let tags = TagMap::from_message(&message);
        assert_eq!(tags.msgid(), Some("abc"));
        assert_eq!(tags.account(), Some("alice"));
        assert_eq!(tags.batch(), Some("hist1"));
        assert_eq!(tags.time_ms(), Some(1_796_379_072_345));
    }

    #[test]
    fn parses_ctcp_with_and_without_the_closing_delimiter() {
        let closed = parse_ctcp("\u{1}VERSION\u{1}").expect("closed");
        assert_eq!(closed.command, "VERSION");
        assert_eq!(closed.arguments, None);
        let open = parse_ctcp("\u{1}PING 12345").expect("unterminated");
        assert_eq!(open.command, "PING");
        assert_eq!(open.arguments, Some("12345"));
        assert_eq!(ctcp_action("\u{1}ACTION waves"), Some("waves"));
        assert!(parse_ctcp("\u{1}").is_none());
        assert!(parse_ctcp("\u{1}\u{1}").is_none());
        assert!(parse_ctcp("plain text").is_none());
    }

    #[test]
    fn parses_escaped_tag_values() {
        let message =
            parse_line("@example=a\\sb\\:c\\\\d;account=* :n!u@h PRIVMSG #x :hello").unwrap();
        let tags = TagMap::from_message(&message);
        assert_eq!(tags.get("example"), Some("a b;c\\d"));
        assert_eq!(tags.account(), None);
    }

    #[test]
    fn parses_action_ctcp() {
        assert_eq!(ctcp_action("\u{1}ACTION waves\u{1}"), Some("waves"));
        assert_eq!(parse_ctcp("\u{1}VERSION\u{1}").unwrap().command, "VERSION");
        assert_eq!(
            parse_ctcp("\u{1}PING 123\u{1}").unwrap().arguments,
            Some("123")
        );
    }

    #[test]
    fn parses_cap_multiline_fields() {
        let message = parse_line(":server CAP * LS * :multi-prefix sasl").unwrap();
        let frame = cap_frame(&message.command).unwrap();
        assert_eq!(frame.subcommand, CapSubCommand::LS);
        assert!(frame.more);
        assert_eq!(frame.capabilities, "multi-prefix sasl");

        let final_line = parse_line(":server CAP * LS :batch").unwrap();
        let frame = cap_frame(&final_line.command).unwrap();
        assert!(!frame.more);
        assert_eq!(frame.capabilities, "batch");
    }

    #[test]
    fn extracts_sender_identity() {
        let message = parse_line(":alice!user@example.test PRIVMSG #x :hi").unwrap();
        let sender = sender_info(&message).unwrap();
        assert_eq!(sender.nick, "alice");
        assert_eq!(sender.user, Some("user"));
        assert_eq!(sender.host, Some("example.test"));
    }

    #[test]
    fn parses_raw_command_params_with_tags_prefix_and_trailing() {
        assert_eq!(
            raw_command_params("@time=2026-12-04T10:00:00Z :op!u@h MODE #rust +o-l+v alice bob"),
            vec!["#rust", "+o-l+v", "alice", "bob"]
        );
        assert_eq!(
            raw_command_params(":server 005 nick A=1 B=2 :are supported by this server"),
            vec!["nick", "A=1", "B=2", "are supported by this server"]
        );
    }
}
