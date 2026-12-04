use crate::models::Member;
use std::collections::{BTreeMap, HashMap};

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum CaseMapping {
    Ascii,
    #[default]
    Rfc1459,
    StrictRfc1459,
}

impl CaseMapping {
    pub fn parse(value: &str) -> Option<Self> {
        if value.eq_ignore_ascii_case("ascii") {
            Some(Self::Ascii)
        } else if value.eq_ignore_ascii_case("rfc1459") {
            Some(Self::Rfc1459)
        } else if value.eq_ignore_ascii_case("strict-rfc1459") {
            Some(Self::StrictRfc1459)
        } else {
            None
        }
    }

    pub fn normalize(self, value: &str) -> String {
        value
            .chars()
            .map(|ch| {
                if ch.is_ascii_uppercase() {
                    return ch.to_ascii_lowercase();
                }
                match self {
                    Self::Ascii => ch,
                    Self::Rfc1459 => match ch {
                        '[' => '{',
                        ']' => '}',
                        '\\' => '|',
                        '~' => '^',
                        other => other,
                    },
                    Self::StrictRfc1459 => match ch {
                        '[' => '{',
                        ']' => '}',
                        '\\' => '|',
                        other => other,
                    },
                }
            })
            .collect()
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ChanModes {
    pub list: String,
    pub always_arg: String,
    pub set_only_arg: String,
    pub no_arg: String,
}

impl Default for ChanModes {
    fn default() -> Self {
        Self {
            list: "beI".to_string(),
            always_arg: "k".to_string(),
            set_only_arg: "l".to_string(),
            no_arg: "imnpst".to_string(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedChannelMode {
    pub adding: bool,
    pub mode: char,
    pub argument: Option<String>,
}

#[derive(Debug, Clone)]
pub struct Isupport {
    pub prefix_modes: Vec<(char, char)>,
    pub chanmodes: ChanModes,
    pub chantypes: String,
    pub casemapping: CaseMapping,
    pub statusmsg: String,
    pub network: Option<String>,
    pub utf8only: bool,
    pub targmax: Option<String>,
    pub extra: BTreeMap<String, Option<String>>,
}

impl Default for Isupport {
    fn default() -> Self {
        Self {
            prefix_modes: vec![('o', '@'), ('v', '+')],
            chanmodes: ChanModes::default(),
            chantypes: "#&".to_string(),
            casemapping: CaseMapping::Rfc1459,
            statusmsg: String::new(),
            network: None,
            utf8only: false,
            targmax: None,
            extra: BTreeMap::new(),
        }
    }
}

impl Isupport {
    pub fn apply_token(&mut self, token: &str) {
        if let Some(negated) = token.strip_prefix('-') {
            let key = negated
                .split_once('=')
                .map_or(negated, |(key, _)| key)
                .to_ascii_uppercase();
            match key.as_str() {
                "STATUSMSG" => self.statusmsg.clear(),
                "NETWORK" => self.network = None,
                "UTF8ONLY" => self.utf8only = false,
                "TARGMAX" => self.targmax = None,
                _ => {
                    self.extra.remove(&key);
                }
            }
            return;
        }

        let (key, value) = match token.split_once('=') {
            Some((key, value)) => (key, Some(value)),
            None => (token, None),
        };
        let key = key.to_ascii_uppercase();

        match key.as_str() {
            "PREFIX" => {
                if let Some(prefixes) = value.and_then(parse_prefix) {
                    self.prefix_modes = prefixes;
                }
            }
            "CHANMODES" => {
                if let Some(value) = value {
                    let mut parts = value.split(',');
                    self.chanmodes = ChanModes {
                        list: parts.next().unwrap_or_default().to_string(),
                        always_arg: parts.next().unwrap_or_default().to_string(),
                        set_only_arg: parts.next().unwrap_or_default().to_string(),
                        no_arg: parts.next().unwrap_or_default().to_string(),
                    };
                }
            }
            "CHANTYPES" => {
                if let Some(value) = value {
                    self.chantypes = value.to_string();
                }
            }
            "CASEMAPPING" => {
                if let Some(mapping) = value.and_then(CaseMapping::parse) {
                    self.casemapping = mapping;
                }
            }
            "STATUSMSG" => {
                self.statusmsg = value.unwrap_or_default().to_string();
            }
            "NETWORK" => {
                self.network = value.map(str::to_string);
            }
            "UTF8ONLY" => {
                self.utf8only = true;
            }
            "TARGMAX" => {
                self.targmax = value.map(str::to_string);
            }
            _ => {
                self.extra.insert(key, value.map(str::to_string));
            }
        }
    }

    pub fn parse_channel_modes(&self, args: &[&str]) -> Vec<ParsedChannelMode> {
        let mut parsed = Vec::new();
        let mut index = 0;
        while index < args.len() {
            let modestring = args[index];
            index += 1;
            let mut adding = true;
            for ch in modestring.chars() {
                match ch {
                    '+' => adding = true,
                    '-' => adding = false,
                    mode => {
                        let takes_arg = self.prefix_for_mode(mode).is_some()
                            || self.chanmodes.list.contains(mode)
                            || self.chanmodes.always_arg.contains(mode)
                            || (adding && self.chanmodes.set_only_arg.contains(mode));
                        let argument = if takes_arg && index < args.len() {
                            let arg = args[index].to_string();
                            index += 1;
                            Some(arg)
                        } else {
                            None
                        };
                        parsed.push(ParsedChannelMode {
                            adding,
                            mode,
                            argument,
                        });
                    }
                }
            }
        }
        parsed
    }

    pub fn normalize_name(&self, name: &str) -> String {
        self.casemapping.normalize(name)
    }

    pub fn is_channel(&self, target: &str) -> bool {
        let target = target.trim_start_matches(|ch| self.statusmsg.contains(ch));
        target
            .chars()
            .next()
            .is_some_and(|ch| self.chantypes.contains(ch))
    }

    pub fn is_prefix_symbol(&self, symbol: char) -> bool {
        self.prefix_modes
            .iter()
            .any(|(_, prefix)| *prefix == symbol)
    }

    pub fn prefix_for_mode(&self, mode: char) -> Option<char> {
        self.prefix_modes
            .iter()
            .find_map(|(candidate, prefix)| (*candidate == mode).then_some(*prefix))
    }

    pub fn sort_prefixes(&self, prefixes: &str) -> String {
        let mut symbols = prefixes
            .chars()
            .filter(|symbol| self.is_prefix_symbol(*symbol))
            .collect::<Vec<_>>();
        symbols.sort_by_key(|symbol| {
            self.prefix_modes
                .iter()
                .position(|(_, prefix)| prefix == symbol)
                .unwrap_or(usize::MAX)
        });
        symbols.dedup();
        symbols.into_iter().collect()
    }
}

fn parse_prefix(value: &str) -> Option<Vec<(char, char)>> {
    let rest = value.strip_prefix('(')?;
    let (modes, prefixes) = rest.split_once(')')?;
    let modes = modes.chars().collect::<Vec<_>>();
    let prefixes = prefixes.chars().collect::<Vec<_>>();
    (modes.len() == prefixes.len()).then(|| {
        modes
            .into_iter()
            .zip(prefixes)
            .collect::<Vec<(char, char)>>()
    })
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BatchKind {
    Chathistory,
    Other(String),
}

#[derive(Debug, Default)]
pub struct BatchRegistry {
    batches: HashMap<String, BatchKind>,
}

impl BatchRegistry {
    pub fn begin(&mut self, reference: &str, kind: &str) {
        let kind = if kind.eq_ignore_ascii_case("chathistory") {
            BatchKind::Chathistory
        } else {
            BatchKind::Other(kind.to_ascii_uppercase())
        };
        self.batches.insert(reference.to_string(), kind);
    }

    pub fn end(&mut self, reference: &str) {
        self.batches.remove(reference);
    }

    pub fn is_chathistory(&self, reference: &str) -> bool {
        self.batches
            .get(reference)
            .is_some_and(|kind| *kind == BatchKind::Chathistory)
    }
}

#[derive(Debug, Default, Clone)]
pub struct MemberList {
    members: BTreeMap<String, Member>,
}

impl MemberList {
    pub fn from_members(members: Vec<Member>) -> Self {
        let mut list = Self::default();
        for member in members {
            list.members.insert(member.nick_key.clone(), member);
        }
        list
    }

    pub fn upsert(&mut self, member: Member) {
        self.members.insert(member.nick_key.clone(), member);
    }

    pub fn remove(&mut self, nick_key: &str) -> Option<Member> {
        self.members.remove(nick_key)
    }

    pub fn get(&self, nick_key: &str) -> Option<&Member> {
        self.members.get(nick_key)
    }

    pub fn apply_mode(
        &mut self,
        isupport: &Isupport,
        nick: &str,
        mode: char,
        adding: bool,
    ) -> Option<&Member> {
        let symbol = isupport.prefix_for_mode(mode)?;
        let nick_key = isupport.normalize_name(nick);
        let member = self.members.get_mut(&nick_key)?;
        let mut prefixes = member.prefix.clone();
        if adding {
            prefixes.push(symbol);
        } else {
            prefixes = prefixes
                .chars()
                .filter(|candidate| *candidate != symbol)
                .collect();
        }
        member.prefix = isupport.sort_prefixes(&prefixes);
        Some(member)
    }

    /// Copies account/away metadata (which NAMES does not carry) from a
    /// previous list into members present in both.
    pub fn carry_over_metadata(&mut self, previous: &MemberList) {
        for (key, member) in &mut self.members {
            if let Some(old) = previous.members.get(key) {
                if member.account.is_none() {
                    member.account = old.account.clone();
                }
                if member.away.is_none() {
                    member.away = old.away;
                }
            }
        }
    }

    pub fn sorted(&self) -> Vec<Member> {
        self.members.values().cloned().collect()
    }

    pub fn is_empty(&self) -> bool {
        self.members.is_empty()
    }

    pub fn parse_names_token(token: &str, isupport: &Isupport) -> Option<Member> {
        let mut prefix = String::new();
        let mut nick_start = 0;
        for (index, ch) in token.char_indices() {
            if isupport.is_prefix_symbol(ch) {
                prefix.push(ch);
                nick_start = index + ch.len_utf8();
            } else {
                break;
            }
        }

        let rest = token.get(nick_start..)?;
        let nick = rest.split(['!', '@']).next().unwrap_or_default();
        if nick.is_empty() {
            return None;
        }

        Some(Member {
            nick: nick.to_string(),
            nick_key: isupport.normalize_name(nick),
            prefix: isupport.sort_prefixes(&prefix),
            account: None,
            away: None,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rebuilt_names_list_keeps_account_and_away_metadata() {
        let isupport = Isupport::default();
        let mut previous = MemberList::default();
        let mut alice = MemberList::parse_names_token("alice", &isupport).unwrap();
        alice.account = Some("alice-acct".to_string());
        alice.away = Some(true);
        previous.upsert(alice);
        previous.upsert(MemberList::parse_names_token("ghost", &isupport).unwrap());

        let mut fresh = MemberList::default();
        fresh.upsert(MemberList::parse_names_token("@alice", &isupport).unwrap());
        fresh.upsert(MemberList::parse_names_token("bob", &isupport).unwrap());
        fresh.carry_over_metadata(&previous);

        let members = fresh.sorted();
        assert_eq!(members.len(), 2);
        assert!(fresh.get("ghost").is_none());
        let alice = fresh.get("alice").unwrap();
        assert_eq!(alice.prefix, "@");
        assert_eq!(alice.account.as_deref(), Some("alice-acct"));
        assert_eq!(alice.away, Some(true));
        assert_eq!(fresh.get("bob").unwrap().account, None);
    }

    #[test]
    fn parses_isupport_prefix_and_channel_types() {
        let mut isupport = Isupport::default();
        isupport.apply_token("PREFIX=(qaohv)~&@%+");
        isupport.apply_token("CHANTYPES=#&!");
        isupport.apply_token("CASEMAPPING=ascii");
        assert_eq!(isupport.prefix_for_mode('q'), Some('~'));
        assert_eq!(isupport.prefix_for_mode('h'), Some('%'));
        assert!(isupport.is_channel("!12345"));
        assert!(!isupport.is_channel("nick"));
        assert_eq!(isupport.normalize_name("Nick[A]"), "nick[a]");
    }

    #[test]
    fn applies_rfc1459_casemapping() {
        let mut isupport = Isupport::default();
        isupport.apply_token("CASEMAPPING=rfc1459");
        assert_eq!(
            isupport.normalize_name("Nick[\\]~"),
            isupport.normalize_name("nick{|}^")
        );
        isupport.apply_token("CASEMAPPING=strict-rfc1459");
        assert_ne!(
            isupport.normalize_name("Nick~"),
            isupport.normalize_name("nick^")
        );
    }

    #[test]
    fn parses_multi_prefix_names() {
        let mut isupport = Isupport::default();
        isupport.apply_token("PREFIX=(ov)@+");
        let member = MemberList::parse_names_token("@+Alice!user@host", &isupport).unwrap();
        assert_eq!(member.nick, "Alice");
        assert_eq!(member.prefix, "@+");
        assert_eq!(member.nick_key, "alice");
    }

    #[test]
    fn applies_channel_mode_prefixes() {
        let mut isupport = Isupport::default();
        isupport.apply_token("PREFIX=(ov)@+");
        let mut members = MemberList::default();
        members.upsert(Member {
            nick: "alice".to_string(),
            nick_key: "alice".to_string(),
            prefix: String::new(),
            account: None,
            away: None,
        });
        members.apply_mode(&isupport, "Alice", 'o', true).unwrap();
        assert_eq!(members.get("alice").unwrap().prefix, "@");
        members.apply_mode(&isupport, "alice", 'v', true).unwrap();
        assert_eq!(members.get("alice").unwrap().prefix, "@+");
        members.apply_mode(&isupport, "alice", 'o', false).unwrap();
        assert_eq!(members.get("alice").unwrap().prefix, "+");
    }

    #[test]
    fn tracks_chathistory_batches() {
        let mut batches = BatchRegistry::default();
        batches.begin("abc", "chathistory");
        assert!(batches.is_chathistory("abc"));
        batches.end("abc");
        assert!(!batches.is_chathistory("abc"));
    }

    #[test]
    fn parses_channel_modes_using_isupport_chanmodes_and_unsets_tokens() {
        let mut isupport = Isupport::default();
        isupport.apply_token("PREFIX=(ov)@+");
        isupport.apply_token("CHANMODES=beI,kfL,lj,psmntir");
        isupport.apply_token("UTF8ONLY");
        assert!(isupport.utf8only);
        isupport.apply_token("-UTF8ONLY");
        assert!(!isupport.utf8only);

        let parsed = isupport.parse_channel_modes(&["+f-l+v-j+o", "[5t]:10", "alice", "bob"]);
        assert_eq!(
            parsed,
            vec![
                ParsedChannelMode {
                    adding: true,
                    mode: 'f',
                    argument: Some("[5t]:10".to_string()),
                },
                ParsedChannelMode {
                    adding: false,
                    mode: 'l',
                    argument: None,
                },
                ParsedChannelMode {
                    adding: true,
                    mode: 'v',
                    argument: Some("alice".to_string()),
                },
                ParsedChannelMode {
                    adding: false,
                    mode: 'j',
                    argument: None,
                },
                ParsedChannelMode {
                    adding: true,
                    mode: 'o',
                    argument: Some("bob".to_string()),
                },
            ]
        );
    }
}
