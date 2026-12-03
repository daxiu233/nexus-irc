use crate::error::{AppError, AppResult};
use crate::models::{ProxyConfig, ServerConfig, validate_proxy_fields};
use async_trait::async_trait;
use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64_STANDARD;
use rustls::pki_types::pem::PemObject;
use rustls::pki_types::{CertificateDer, PrivateKeyDer, ServerName};
use rustls::{ClientConfig, RootCertStore};
use std::io;
use std::pin::Pin;
use std::sync::Arc;
use std::task::{Context, Poll};
use std::time::Duration;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, ReadBuf};
use tokio::net::TcpStream;
use tokio_rustls::TlsConnector;
use tokio_socks::tcp::Socks5Stream;

const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
const TLS_HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(15);
const HTTP_CONNECT_RESPONSE_TIMEOUT: Duration = Duration::from_secs(15);
const MAX_HTTP_CONNECT_HEADER_BYTES: usize = 16 * 1024;

pub trait AsyncStream: AsyncRead + AsyncWrite + Unpin + Send {}

impl<T> AsyncStream for T where T: AsyncRead + AsyncWrite + Unpin + Send {}

pub type BoxedStream = Box<dyn AsyncStream>;

#[async_trait]
pub trait Connector: Send + Sync {
    async fn connect(&self, host: &str, port: u16) -> AppResult<BoxedStream>;
}

#[derive(Debug, Default)]
pub struct DirectConnector;

#[async_trait]
impl Connector for DirectConnector {
    async fn connect(&self, host: &str, port: u16) -> AppResult<BoxedStream> {
        let tcp = open_tcp(host, port, "IRC server").await?;
        Ok(Box::new(tcp))
    }
}

pub struct ProxyConnector {
    proxy: ProxyConfig,
    password: Option<String>,
}

impl ProxyConnector {
    pub fn new(proxy: ProxyConfig, password: Option<String>) -> Self {
        Self { proxy, password }
    }

    fn username(&self) -> Option<&str> {
        self.proxy
            .username
            .as_deref()
            .filter(|username| !username.is_empty())
    }

    async fn connect_socks5(&self, host: &str, port: u16) -> AppResult<BoxedStream> {
        let proxy_address = (self.proxy.host.as_str(), self.proxy.port);
        let target = (host, port);
        let username = self.username();
        let password = self.password.as_deref();

        let socks = match (username, password) {
            (Some(username), Some(password)) => {
                timeout_proxy(
                    Socks5Stream::connect_with_password(proxy_address, target, username, password),
                    "SOCKS5 proxy handshake timed out",
                )
                .await?
            }
            (Some(_), None) => {
                return Err(proxy_error(
                    "a SOCKS5 proxy username requires a stored password",
                ));
            }
            (None, Some(_)) => {
                return Err(proxy_error(
                    "a SOCKS5 proxy password requires a configured username",
                ));
            }
            (None, None) => {
                timeout_proxy(
                    Socks5Stream::connect(proxy_address, target),
                    "SOCKS5 proxy handshake timed out",
                )
                .await?
            }
        };
        let _ = socks.set_nodelay(true);
        Ok(Box::new(socks))
    }

    async fn connect_http(&self, host: &str, port: u16) -> AppResult<BoxedStream> {
        if self.username().is_none() && self.password.is_some() {
            return Err(proxy_error(
                "an HTTP CONNECT proxy password requires a configured username",
            ));
        }

        let mut tcp = open_tcp(&self.proxy.host, self.proxy.port, "HTTP CONNECT proxy").await?;
        let request = build_connect_request(host, port, self.username(), self.password.as_deref())?;
        tokio::time::timeout(CONNECT_TIMEOUT, async {
            tcp.write_all(&request).await?;
            tcp.flush().await
        })
        .await
        .map_err(|_| proxy_error("sending the HTTP CONNECT request timed out"))?
        .map_err(|error| proxy_error(format!("failed to send HTTP CONNECT request: {error}")))?;

        tokio::time::timeout(
            HTTP_CONNECT_RESPONSE_TIMEOUT,
            read_http_connect_response(tcp),
        )
        .await
        .map_err(|_| proxy_error("HTTP CONNECT response timed out"))?
    }
}

#[async_trait]
impl Connector for ProxyConnector {
    async fn connect(&self, host: &str, port: u16) -> AppResult<BoxedStream> {
        if !self.proxy.enabled {
            return Err(proxy_error("the configured proxy is disabled"));
        }
        validate_proxy_fields(&self.proxy.kind, &self.proxy.host, self.proxy.port)
            .map_err(|error| proxy_error(error.message))?;

        match self.proxy.kind.trim() {
            "socks5" => self.connect_socks5(host, port).await,
            "http_connect" => self.connect_http(host, port).await,
            _ => Err(proxy_error("unsupported proxy kind")),
        }
    }
}

pub async fn establish_stream(
    config: &ServerConfig,
    connector: &dyn Connector,
) -> AppResult<BoxedStream> {
    if config.client_cert_path.is_some() && !config.tls {
        return Err(connection_error(
            "a client certificate requires a TLS connection",
        ));
    }

    let stream = connector.connect(&config.host, config.port).await?;
    if !config.tls {
        return Ok(stream);
    }

    let server_name = config
        .tls_server_name
        .as_deref()
        .filter(|name| !name.trim().is_empty())
        .unwrap_or(&config.host)
        .to_string();
    let server_name = ServerName::try_from(server_name)
        .map_err(|error| tls_error(format!("invalid TLS server name: {error}")))?;

    let client_config = build_client_config(config).await?;
    let tls_connector = TlsConnector::from(Arc::new(client_config));
    let tls = tokio::time::timeout(
        TLS_HANDSHAKE_TIMEOUT,
        tls_connector.connect(server_name, stream),
    )
    .await
    .map_err(|_| tls_error("TLS handshake timed out"))?
    .map_err(|error| tls_error(format!("TLS handshake failed: {error}")))?;

    Ok(Box::new(tls))
}

async fn open_tcp(host: &str, port: u16, label: &str) -> AppResult<TcpStream> {
    validate_target_host(host)?;
    if port == 0 {
        return Err(connection_error("target port must be greater than zero"));
    }
    let tcp = tokio::time::timeout(CONNECT_TIMEOUT, TcpStream::connect((host, port)))
        .await
        .map_err(|_| connection_error(format!("{label} connection timed out")))?
        .map_err(|error| {
            connection_error(format!(
                "failed to connect to {label} {host}:{port}: {error}"
            ))
        })?;
    let _ = tcp.set_nodelay(true);
    Ok(tcp)
}

fn validate_target_host(host: &str) -> AppResult<()> {
    if host.trim().is_empty() {
        return Err(connection_error("target host is required"));
    }
    if host
        .chars()
        .any(|character| character.is_whitespace() || matches!(character, '\r' | '\n' | '\0'))
    {
        return Err(connection_error(
            "target host contains an invalid character",
        ));
    }
    Ok(())
}

fn build_connect_request(
    host: &str,
    port: u16,
    username: Option<&str>,
    password: Option<&str>,
) -> AppResult<Vec<u8>> {
    validate_target_host(host)?;
    if port == 0 {
        return Err(proxy_error(
            "HTTP CONNECT target port must be greater than zero",
        ));
    }
    if username.is_none() && password.is_some() {
        return Err(proxy_error(
            "an HTTP CONNECT proxy password requires a configured username",
        ));
    }

    let authority = target_authority(host, port);
    let mut request = format!("CONNECT {authority} HTTP/1.1\r\nHost: {authority}\r\n");
    if let Some(username) = username {
        let password = password.unwrap_or_default();
        let credentials = BASE64_STANDARD.encode(format!("{username}:{password}"));
        request.push_str("Proxy-Authorization: Basic ");
        request.push_str(&credentials);
        request.push_str("\r\n");
    }
    request.push_str("\r\n");
    Ok(request.into_bytes())
}

fn target_authority(host: &str, port: u16) -> String {
    if host.starts_with('[') && host.ends_with(']') {
        format!("{host}:{port}")
    } else if host.contains(':') {
        format!("[{host}]:{port}")
    } else {
        format!("{host}:{port}")
    }
}

async fn read_http_connect_response(mut stream: TcpStream) -> AppResult<BoxedStream> {
    let mut response = Vec::with_capacity(1024);
    let mut buffer = [0u8; 1024];

    loop {
        if let Some(end) = header_end(&response) {
            parse_connect_status(&response[..end])?;
            let remainder = response.split_off(end);
            return Ok(Box::new(PrefixedStream::new(stream, remainder)));
        }
        if response.len() >= MAX_HTTP_CONNECT_HEADER_BYTES {
            return Err(proxy_error(format!(
                "HTTP CONNECT response headers exceeded {MAX_HTTP_CONNECT_HEADER_BYTES} bytes"
            )));
        }

        let remaining = MAX_HTTP_CONNECT_HEADER_BYTES - response.len();
        let read_len = remaining.min(buffer.len());
        let read = stream
            .read(&mut buffer[..read_len])
            .await
            .map_err(|error| {
                proxy_error(format!("failed to read HTTP CONNECT response: {error}"))
            })?;
        if read == 0 {
            return Err(proxy_error(
                "HTTP CONNECT proxy closed before sending a complete response",
            ));
        }
        response.extend_from_slice(&buffer[..read]);
    }
}

fn header_end(data: &[u8]) -> Option<usize> {
    let crlf = data
        .windows(4)
        .position(|window| window == b"\r\n\r\n")
        .map(|position| position + 4);
    let lf = data
        .windows(2)
        .position(|window| window == b"\n\n")
        .map(|position| position + 2);
    match (crlf, lf) {
        (Some(crlf), Some(lf)) => Some(crlf.min(lf)),
        (Some(end), None) | (None, Some(end)) => Some(end),
        (None, None) => None,
    }
}

fn parse_connect_status(header: &[u8]) -> AppResult<()> {
    let text = std::str::from_utf8(header)
        .map_err(|_| proxy_error("HTTP CONNECT response headers are not valid UTF-8"))?;
    let status_line = text.split(['\r', '\n']).next().unwrap_or_default().trim();
    let mut parts = status_line.split_whitespace();
    let version = parts
        .next()
        .ok_or_else(|| proxy_error("invalid HTTP CONNECT response"))?;
    let status = parts
        .next()
        .ok_or_else(|| proxy_error("invalid HTTP CONNECT response"))?;
    if !version.starts_with("HTTP/") {
        return Err(proxy_error("invalid HTTP CONNECT response version"));
    }
    let status = status
        .parse::<u16>()
        .map_err(|_| proxy_error("invalid HTTP CONNECT response status"))?;

    match status {
        200..=299 => Ok(()),
        407 => Err(proxy_error(
            "HTTP CONNECT proxy authentication failed (status 407)",
        )),
        _ => Err(proxy_error(format!(
            "HTTP CONNECT proxy returned status {status}"
        ))),
    }
}

struct PrefixedStream<S> {
    prefix: Vec<u8>,
    offset: usize,
    inner: S,
}

impl<S> PrefixedStream<S> {
    fn new(inner: S, prefix: Vec<u8>) -> Self {
        Self {
            prefix,
            offset: 0,
            inner,
        }
    }
}

impl<S> AsyncRead for PrefixedStream<S>
where
    S: AsyncRead + Unpin,
{
    fn poll_read(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buffer: &mut ReadBuf<'_>,
    ) -> Poll<io::Result<()>> {
        let this = self.get_mut();
        if this.offset < this.prefix.len() {
            let count = (this.prefix.len() - this.offset).min(buffer.remaining());
            buffer.put_slice(&this.prefix[this.offset..this.offset + count]);
            this.offset += count;
            if this.offset >= this.prefix.len() {
                this.prefix.clear();
                this.offset = 0;
            }
            return Poll::Ready(Ok(()));
        }
        Pin::new(&mut this.inner).poll_read(cx, buffer)
    }
}

impl<S> AsyncWrite for PrefixedStream<S>
where
    S: AsyncWrite + Unpin,
{
    fn poll_write(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buffer: &[u8],
    ) -> Poll<io::Result<usize>> {
        Pin::new(&mut self.get_mut().inner).poll_write(cx, buffer)
    }

    fn poll_flush(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.get_mut().inner).poll_flush(cx)
    }

    fn poll_shutdown(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.get_mut().inner).poll_shutdown(cx)
    }
}

async fn timeout_proxy<T>(
    future: impl std::future::Future<Output = Result<T, tokio_socks::Error>>,
    timeout_message: &str,
) -> AppResult<T> {
    tokio::time::timeout(CONNECT_TIMEOUT, future)
        .await
        .map_err(|_| proxy_error(timeout_message))?
        .map_err(|error| proxy_error(format!("SOCKS5 proxy connection failed: {error}")))
}

fn connection_error(message: impl Into<String>) -> AppError {
    AppError::new("irc_connection_error", message)
}

fn tls_error(message: impl Into<String>) -> AppError {
    AppError::new("irc_tls_error", message)
}

fn proxy_error(message: impl Into<String>) -> AppError {
    AppError::new("proxy_connection_error", message)
}

async fn build_client_config(config: &ServerConfig) -> AppResult<ClientConfig> {
    let native = tokio::task::spawn_blocking(rustls_native_certs::load_native_certs)
        .await
        .map_err(|error| tls_error(format!("native certificate loader failed: {error}")))?;

    for error in native.errors {
        tracing::warn!(%error, "failed to load a native TLS root certificate");
    }
    if native.certs.is_empty() {
        return Err(tls_error(
            "no native TLS root certificates are available; refusing to disable verification",
        ));
    }

    let mut roots = RootCertStore::empty();
    let (added, ignored) = roots.add_parsable_certificates(native.certs);
    if added == 0 {
        return Err(tls_error(format!(
            "none of the {ignored} native TLS root certificates could be parsed"
        )));
    }

    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let builder = ClientConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .map_err(|error| tls_error(format!("invalid TLS protocol configuration: {error}")))?
        .with_root_certificates(roots);

    match config.client_cert_path.as_deref() {
        Some(path) if !path.trim().is_empty() => {
            let (certificates, key) = load_client_certificate(path).await?;
            builder
                .with_client_auth_cert(certificates, key)
                .map_err(|error| tls_error(format!("invalid TLS client certificate: {error}")))
        }
        _ => Ok(builder.with_no_client_auth()),
    }
}

async fn load_client_certificate(
    path: &str,
) -> AppResult<(Vec<CertificateDer<'static>>, PrivateKeyDer<'static>)> {
    let pem = tokio::fs::read(path).await.map_err(|error| {
        tls_error(format!(
            "failed to read client certificate bundle {path}: {error}"
        ))
    })?;

    let certificates = CertificateDer::pem_slice_iter(&pem)
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| tls_error(format!("failed to parse certificates from {path}: {error}")))?;
    if certificates.is_empty() {
        return Err(tls_error(format!(
            "client certificate bundle {path} contains no certificates"
        )));
    }

    let key = PrivateKeyDer::from_pem_slice(&pem).map_err(|error| {
        tls_error(format!(
            "failed to parse a private key from {path}: {error}"
        ))
    })?;

    Ok((certificates, key))
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::net::TcpListener;

    fn test_proxy(kind: &str) -> ProxyConfig {
        ProxyConfig {
            id: "proxy-1".to_string(),
            kind: kind.to_string(),
            host: "127.0.0.1".to_string(),
            port: 1080,
            username: None,
            has_password: false,
            enabled: true,
        }
    }

    #[test]
    fn http_connect_request_includes_authority_and_basic_auth() {
        let request =
            build_connect_request("irc.example.test", 6697, Some("alice"), Some("s3cret"))
                .expect("connect request");
        let request = String::from_utf8(request).expect("utf-8 request");
        let expected = BASE64_STANDARD.encode("alice:s3cret");
        assert_eq!(
            request,
            format!(
                "CONNECT irc.example.test:6697 HTTP/1.1\r\n\
                 Host: irc.example.test:6697\r\n\
                 Proxy-Authorization: Basic {expected}\r\n\
                 \r\n"
            )
        );
    }

    #[test]
    fn http_connect_request_omits_auth_without_credentials() {
        let request =
            build_connect_request("2001:db8::1", 6667, None, None).expect("connect request");
        let request = String::from_utf8(request).expect("utf-8 request");
        assert!(request.starts_with("CONNECT [2001:db8::1]:6667 HTTP/1.1\r\n"));
        assert!(!request.contains("Proxy-Authorization"));
        assert!(request.ends_with("\r\n\r\n"));
    }

    #[test]
    fn http_status_parser_accepts_only_success() {
        parse_connect_status(b"HTTP/1.1 200 Connection Established\r\n\r\n").expect("200");
        parse_connect_status(b"HTTP/1.0 204 No Content\r\n\r\n").expect("204");

        let error = parse_connect_status(b"HTTP/1.1 407 Proxy Authentication Required\r\n\r\n")
            .expect_err("407 must fail");
        assert!(error.message.contains("407"));
        assert!(parse_connect_status(b"HTTP/1.1 204").is_ok());
        assert!(parse_connect_status(b"not-http").is_err());
        assert!(parse_connect_status(b"HTTP/1.1 abc").is_err());
    }

    #[test]
    fn header_end_handles_crlf_and_lf() {
        assert_eq!(header_end(b"HTTP/1.1 200 OK\r\n\r\nrest"), Some(19));
        assert_eq!(header_end(b"HTTP/1.1 200 OK\n\nrest"), Some(17));
        assert_eq!(header_end(b"HTTP/1.1 200 OK\r\n"), None);
    }

    #[tokio::test]
    async fn http_connect_tunnel_sends_expected_request_and_exchanges_bytes() {
        let listener = TcpListener::bind(("127.0.0.1", 0))
            .await
            .expect("bind proxy");
        let port = listener.local_addr().expect("proxy address").port();
        let task = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.expect("accept proxy client");
            let mut request = Vec::new();
            let mut buffer = [0u8; 256];
            while header_end(&request).is_none() {
                let read = socket.read(&mut buffer).await.expect("read request");
                assert!(read > 0);
                request.extend_from_slice(&buffer[..read]);
            }
            let request = String::from_utf8(request).expect("utf-8 request");
            assert!(request.starts_with("CONNECT irc.example.test:6697 HTTP/1.1\r\n"));
            assert!(request.contains("\r\nHost: irc.example.test:6697\r\n"));
            socket
                .write_all(b"HTTP/1.1 200 Connection Established\r\n\r\n")
                .await
                .expect("write response");

            let mut payload = [0u8; 5];
            socket
                .read_exact(&mut payload)
                .await
                .expect("read tunneled payload");
            assert_eq!(&payload, b"hello");
            socket
                .write_all(b"world")
                .await
                .expect("write tunneled payload");
        });

        let mut proxy = test_proxy("http_connect");
        proxy.port = port;
        let connector = ProxyConnector::new(proxy, None);
        let mut stream = connector
            .connect("irc.example.test", 6697)
            .await
            .expect("connect through mock HTTP proxy");
        stream.write_all(b"hello").await.expect("write tunnel");
        stream.flush().await.expect("flush tunnel");
        let mut response = [0u8; 5];
        stream.read_exact(&mut response).await.expect("read tunnel");
        assert_eq!(&response, b"world");
        task.await.expect("proxy task");
    }

    #[tokio::test]
    async fn http_connect_tunnel_preserves_bytes_after_headers() {
        let listener = TcpListener::bind(("127.0.0.1", 0))
            .await
            .expect("bind proxy");
        let port = listener.local_addr().expect("proxy address").port();
        let task = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.expect("accept proxy client");
            let mut request = Vec::new();
            let mut buffer = [0u8; 256];
            while header_end(&request).is_none() {
                let read = socket.read(&mut buffer).await.expect("read request");
                assert!(read > 0);
                request.extend_from_slice(&buffer[..read]);
            }
            socket
                .write_all(b"HTTP/1.1 200 Connection Established\r\n\r\nearly")
                .await
                .expect("write response");
        });

        let mut proxy = test_proxy("http_connect");
        proxy.port = port;
        let connector = ProxyConnector::new(proxy, None);
        let mut stream = connector
            .connect("irc.example.test", 6697)
            .await
            .expect("connect through mock HTTP proxy");
        let mut response = [0u8; 5];
        stream
            .read_exact(&mut response)
            .await
            .expect("read prefetched bytes");
        assert_eq!(&response, b"early");
        task.await.expect("proxy task");
    }

    #[tokio::test]
    async fn direct_connector_connects_to_local_listener() {
        let listener = TcpListener::bind(("127.0.0.1", 0))
            .await
            .expect("bind listener");
        let port = listener.local_addr().expect("listener address").port();
        let task = tokio::spawn(async move {
            let (_socket, _) = listener.accept().await.expect("accept direct client");
        });

        let connector = DirectConnector;
        let stream = connector
            .connect("127.0.0.1", port)
            .await
            .expect("direct connection");
        drop(stream);
        task.await.expect("listener task");
    }
}
