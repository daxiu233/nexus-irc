use crate::error::{AppError, AppResult};
use crate::models::ServerConfig;
use async_trait::async_trait;
use rustls::pki_types::pem::PemObject;
use rustls::pki_types::{CertificateDer, PrivateKeyDer, ServerName};
use rustls::{ClientConfig, RootCertStore};
use std::sync::Arc;
use std::time::Duration;
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::net::TcpStream;
use tokio_rustls::TlsConnector;

const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
const TLS_HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(15);

pub trait AsyncStream: AsyncRead + AsyncWrite + Unpin + Send {}

impl<T> AsyncStream for T where T: AsyncRead + AsyncWrite + Unpin + Send {}

pub type BoxedStream = Box<dyn AsyncStream>;

#[async_trait]
pub trait Connector: Send + Sync {
    async fn connect(&self, config: &ServerConfig) -> AppResult<BoxedStream>;
}

#[derive(Debug, Default)]
pub struct DirectConnector;

fn connection_error(message: impl Into<String>) -> AppError {
    AppError::new("irc_connection_error", message)
}

fn tls_error(message: impl Into<String>) -> AppError {
    AppError::new("irc_tls_error", message)
}

#[async_trait]
impl Connector for DirectConnector {
    async fn connect(&self, config: &ServerConfig) -> AppResult<BoxedStream> {
        if config.client_cert_path.is_some() && !config.tls {
            return Err(connection_error(
                "a client certificate requires a TLS connection",
            ));
        }

        let tcp = tokio::time::timeout(
            CONNECT_TIMEOUT,
            TcpStream::connect((config.host.as_str(), config.port)),
        )
        .await
        .map_err(|_| connection_error("TCP connection timed out"))?
        .map_err(|error| {
            connection_error(format!(
                "failed to connect to {}:{}: {error}",
                config.host, config.port
            ))
        })?;
        let _ = tcp.set_nodelay(true);

        if !config.tls {
            return Ok(Box::new(tcp));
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
        let connector = TlsConnector::from(Arc::new(client_config));
        let tls = tokio::time::timeout(
            TLS_HANDSHAKE_TIMEOUT,
            connector.connect(server_name, tcp),
        )
        .await
        .map_err(|_| tls_error("TLS handshake timed out"))?
        .map_err(|error| tls_error(format!("TLS handshake failed: {error}")))?;

        Ok(Box::new(tls))
    }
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
        .map_err(|error| {
            tls_error(format!(
                "failed to parse certificates from {path}: {error}"
            ))
        })?;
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
