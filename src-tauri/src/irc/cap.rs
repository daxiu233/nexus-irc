use crate::models::AuthMethod;
use std::collections::{BTreeMap, BTreeSet};

pub const REQUESTED_CAPABILITIES: &[&str] = &[
    "message-tags",
    "server-time",
    "account-tag",
    "account-notify",
    "extended-join",
    "multi-prefix",
    "userhost-in-names",
    "away-notify",
    "batch",
    "echo-message",
    "cap-notify",
    "chathistory",
    "draft/chathistory",
];

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CapEntry {
    pub name: String,
    pub value: Option<String>,
    pub disabled: bool,
}

fn unescape_cap_value(value: &str) -> String {
    let mut output = String::with_capacity(value.len());
    let mut chars = value.chars();
    while let Some(ch) = chars.next() {
        if ch == '\\' {
            match chars.next() {
                Some('s') => output.push(' '),
                Some(next) => output.push(next),
                None => break,
            }
        } else {
            output.push(ch);
        }
    }
    output
}

pub fn parse_capabilities(input: &str) -> Vec<CapEntry> {
    input
        .split_whitespace()
        .filter_map(|token| {
            let disabled = token.trim_start_matches('~').starts_with('-');
            let token = token.trim_start_matches(['~', '-']);
            if token.is_empty() {
                return None;
            }
            let (name, value) = match token.split_once('=') {
                Some((name, value)) => (name, Some(unescape_cap_value(value))),
                None => (token, None),
            };
            if name.is_empty() {
                None
            } else {
                Some(CapEntry {
                    name: name.to_ascii_lowercase(),
                    value,
                    disabled,
                })
            }
        })
        .collect()
}

#[derive(Debug, Default)]
pub struct CapNegotiator {
    offered: BTreeMap<String, Option<String>>,
    negotiated: BTreeSet<String>,
    requested: BTreeSet<String>,
    ls_complete: bool,
    request_sent: bool,
    ended: bool,
}

impl CapNegotiator {
    pub fn begin_ls(&mut self) {
        self.offered.clear();
        self.ls_complete = false;
        self.request_sent = false;
        self.ended = false;
    }

    pub fn receive_ls(&mut self, capabilities: &str, more: bool) {
        for entry in parse_capabilities(capabilities) {
            self.offered.insert(entry.name, entry.value);
        }
        if !more {
            self.ls_complete = true;
        }
    }

    pub fn receive_new(&mut self, capabilities: &str) {
        for entry in parse_capabilities(capabilities) {
            self.offered.insert(entry.name, entry.value);
        }
    }

    pub fn receive_del(&mut self, capabilities: &str) {
        for entry in parse_capabilities(capabilities) {
            self.offered.remove(&entry.name);
            self.negotiated.remove(&entry.name);
        }
    }

    pub fn ls_complete(&self) -> bool {
        self.ls_complete
    }

    pub fn supports(&self, capability: &str) -> bool {
        self.offered.contains_key(capability)
    }

    pub fn sasl_mechanisms(&self) -> BTreeSet<String> {
        self.offered
            .get("sasl")
            .and_then(|value| value.as_deref())
            .map(|value| {
                value
                    .split([',', ' '])
                    .filter(|part| !part.is_empty())
                    .map(|part| part.to_ascii_uppercase())
                    .collect()
            })
            .unwrap_or_default()
    }

    pub fn desired_capabilities(
        &self,
        auth_method: AuthMethod,
        has_client_cert: bool,
        has_sasl_secret: bool,
    ) -> Vec<String> {
        let mut desired = REQUESTED_CAPABILITIES
            .iter()
            .filter(|capability| self.supports(capability))
            .map(|capability| (*capability).to_string())
            .collect::<BTreeSet<_>>();

        let wants_sasl = match auth_method {
            AuthMethod::SaslPlain => has_sasl_secret,
            AuthMethod::SaslExternal => has_client_cert,
            _ => false,
        };
        if wants_sasl && self.supports("sasl") {
            let mechanisms = self.sasl_mechanisms();
            let mechanism = match auth_method {
                AuthMethod::SaslPlain => "PLAIN",
                AuthMethod::SaslExternal => "EXTERNAL",
                _ => "",
            };
            if mechanisms.is_empty() || mechanisms.contains(mechanism) {
                desired.insert("sasl".to_string());
            }
        }

        desired.into_iter().collect()
    }

    pub fn build_request(&mut self, desired: &[String]) -> Option<String> {
        if desired.is_empty() || self.request_sent || self.ended {
            return None;
        }
        self.requested = desired.iter().cloned().collect();
        self.request_sent = true;
        Some(format!("CAP REQ :{}", desired.join(" ")))
    }

    pub fn acknowledge(&mut self, capabilities: &str) {
        for entry in parse_capabilities(capabilities) {
            self.requested.remove(&entry.name);
            if entry.disabled {
                self.negotiated.remove(&entry.name);
            } else if self.offered.contains_key(&entry.name) {
                self.negotiated.insert(entry.name);
            }
        }
    }

    pub fn reject(&mut self, capabilities: &str) {
        for entry in parse_capabilities(capabilities) {
            self.requested.remove(&entry.name);
        }
    }

    /// After a multi-capability `CAP REQ` was NAKed (IRCv3 rejects the whole
    /// request atomically), re-request every capability on its own so one
    /// unsupported capability cannot also take SASL and the rest down with it.
    /// Returns the `CAP REQ` lines to send.
    pub fn request_individually(&mut self, capabilities: &str) -> Vec<String> {
        let mut lines = Vec::new();
        for entry in parse_capabilities(capabilities) {
            if self.negotiated.contains(&entry.name) || !self.offered.contains_key(&entry.name) {
                continue;
            }
            lines.push(format!("CAP REQ :{}", entry.name));
            self.requested.insert(entry.name);
        }
        lines
    }

    pub fn is_negotiated(&self, capability: &str) -> bool {
        self.negotiated.contains(capability)
    }

    pub fn has_pending_request(&self) -> bool {
        !self.requested.is_empty()
    }

    pub fn mark_ended(&mut self) {
        self.ended = true;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn collects_multiline_capability_ls() {
        let mut caps = CapNegotiator::default();
        caps.begin_ls();
        caps.receive_ls(
            "multi-prefix sasl=PLAIN,EXTERNAL server-time message-tags",
            true,
        );
        assert!(!caps.ls_complete());
        caps.receive_ls("account-tag batch echo-message", false);
        assert!(caps.ls_complete());
        assert!(caps.supports("sasl"));
        assert!(caps.supports("batch"));
        assert!(caps.sasl_mechanisms().contains("PLAIN"));
    }

    #[test]
    fn requests_only_offered_capabilities() {
        let mut caps = CapNegotiator::default();
        caps.begin_ls();
        caps.receive_ls("sasl=PLAIN multi-prefix unknown-cap", false);
        let desired = caps.desired_capabilities(AuthMethod::SaslPlain, false, true);
        assert!(desired.contains(&"sasl".to_string()));
        assert!(desired.contains(&"multi-prefix".to_string()));
        assert!(!desired.contains(&"echo-message".to_string()));
        let request = caps.build_request(&desired).unwrap();
        assert!(request.starts_with("CAP REQ :"));
    }

    #[test]
    fn handles_ack_and_nak() {
        let mut caps = CapNegotiator::default();
        caps.begin_ls();
        caps.receive_ls("sasl=PLAIN server-time", false);
        let desired = caps.desired_capabilities(AuthMethod::SaslPlain, false, true);
        caps.build_request(&desired).unwrap();
        caps.acknowledge("sasl");
        assert!(caps.is_negotiated("sasl"));
        assert!(caps.has_pending_request());
        caps.reject("server-time");
        assert!(!caps.has_pending_request());
        assert!(!caps.is_negotiated("server-time"));
    }

    #[test]
    fn nak_of_combined_request_can_be_retried_per_capability() {
        let mut caps = CapNegotiator::default();
        caps.begin_ls();
        caps.receive_ls("sasl=PLAIN server-time echo-message", false);
        let desired = caps.desired_capabilities(AuthMethod::SaslPlain, false, true);
        caps.build_request(&desired).unwrap();
        caps.reject("echo-message sasl server-time");
        assert!(!caps.has_pending_request());

        let lines = caps.request_individually("echo-message sasl server-time");
        assert_eq!(
            lines,
            vec![
                "CAP REQ :echo-message".to_string(),
                "CAP REQ :sasl".to_string(),
                "CAP REQ :server-time".to_string(),
            ]
        );
        assert!(caps.has_pending_request());
        caps.reject("echo-message");
        caps.acknowledge("sasl");
        caps.acknowledge("server-time");
        assert!(!caps.has_pending_request());
        assert!(caps.is_negotiated("sasl"));
        assert!(!caps.is_negotiated("echo-message"));
    }

    #[test]
    fn does_not_request_external_without_certificate() {
        let mut caps = CapNegotiator::default();
        caps.begin_ls();
        caps.receive_ls("sasl=EXTERNAL server-time", false);
        let desired = caps.desired_capabilities(AuthMethod::SaslExternal, false, false);
        assert!(!desired.contains(&"sasl".to_string()));
    }

    #[test]
    fn disabled_ack_removes_negotiated_cap_and_requests_draft_chathistory() {
        let mut caps = CapNegotiator::default();
        caps.begin_ls();
        caps.receive_ls("multi-prefix draft/chathistory", false);
        let desired = caps.desired_capabilities(AuthMethod::None, false, false);
        assert!(desired.contains(&"draft/chathistory".to_string()));
        caps.build_request(&desired).unwrap();
        caps.acknowledge("multi-prefix draft/chathistory");
        assert!(caps.is_negotiated("multi-prefix"));
        assert!(caps.is_negotiated("draft/chathistory"));

        caps.acknowledge("-multi-prefix");
        assert!(!caps.is_negotiated("multi-prefix"));
        assert!(caps.is_negotiated("draft/chathistory"));
    }
}
