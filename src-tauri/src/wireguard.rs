use crate::profiles::{Connection, Result, Store, valid_token};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use reqwest::{
    Method,
    blocking::Client,
    header::{ACCEPT, AUTHORIZATION, HeaderValue},
};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use std::{io::Read, time::Duration};
use uuid::Uuid;
use zeroize::Zeroizing;

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Peer {
    public_key: String,
    allowed_ips: Vec<String>,
    paused: bool,
    last_handshake: u64,
    received_bytes: u64,
    sent_bytes: u64,
    endpoint: Option<String>,
    keepalive_seconds: Option<u32>,
}

#[derive(Deserialize, Serialize)]
pub struct Snapshot {
    interface: String,
    peers: Vec<Peer>,
}

#[derive(Deserialize)]
struct Change {
    ok: bool,
}

struct WireGuard {
    client: Client,
    origin: String,
    authorization: HeaderValue,
}

impl WireGuard {
    fn load(store: &Store, id: Uuid) -> Result<Self> {
        let (connection, token) = store.credentials(id)?;
        let Connection::Wireguard { origin } = connection else {
            return Err("El perfil no es de WireGuard.".into());
        };
        let token = token
            .filter(|token| valid_token(token))
            .ok_or("Indica el token del servicio WireGuard.")?;
        Self::connect(origin, &token)
    }

    fn connect(origin: String, token: &str) -> Result<Self> {
        if !origin.starts_with("https://") {
            return Err("El servicio WireGuard requiere HTTPS.".into());
        }
        let client = Client::builder()
            .connect_timeout(Duration::from_secs(4))
            .timeout(Duration::from_secs(8))
            .redirect(reqwest::redirect::Policy::none())
            .no_proxy()
            .https_only(true)
            .build()
            .map_err(|_| "No se pudo iniciar el cliente WireGuard.")?;
        let bearer = Zeroizing::new(format!("Bearer {token}"));
        let mut authorization =
            HeaderValue::from_str(&bearer).map_err(|_| "El token de WireGuard no es válido.")?;
        authorization.set_sensitive(true);
        Ok(Self {
            client,
            origin,
            authorization,
        })
    }

    fn request<T: DeserializeOwned>(
        &self,
        method: Method,
        path: &str,
        body: Option<serde_json::Value>,
    ) -> Result<T> {
        let mut request = self
            .client
            .request(method, format!("{}{path}", self.origin))
            .header(ACCEPT, "application/json")
            .header(AUTHORIZATION, &self.authorization);
        if let Some(body) = body {
            request = request.json(&body);
        }
        let reply = request.send().map_err(
            |_| "No se pudo conectar con WireGuard. Revisa la red y el certificado HTTPS.",
        )?;
        match reply.status().as_u16() {
            200..=299 => {}
            300..=399 => {
                return Err(
                    "El servicio redirige la conexión. Guarda la URL HTTPS final en el perfil."
                        .into(),
                );
            }
            401 | 403 => return Err("WireGuard rechazó el token o los permisos.".into()),
            404 => return Err("El servicio WireGuard no encontró el recurso solicitado.".into()),
            409 => {
                return Err(
                    "El cliente cambió en el servidor. Actualiza la lista de WireGuard.".into(),
                );
            }
            status => return Err(format!("El servicio WireGuard devolvió HTTP {status}.")),
        };
        const MAX_BYTES: u64 = 4 * 1024 * 1024;
        let mut bytes = Vec::new();
        reply
            .take(MAX_BYTES + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| "No se pudo leer la respuesta de WireGuard.")?;
        if bytes.len() as u64 > MAX_BYTES {
            return Err("La respuesta de WireGuard supera los 4 MiB.".into());
        }
        serde_json::from_slice(&bytes)
            .map_err(|_| "El servicio WireGuard no devolvió los datos esperados.".into())
    }
}

pub fn snapshot(store: &Store, id: Uuid) -> Result<Snapshot> {
    WireGuard::load(store, id)?.request(Method::GET, "/v1/wireguard", None)
}

pub fn set_paused(store: &Store, id: Uuid, key: &str, paused: bool) -> Result<()> {
    if !STANDARD.decode(key).is_ok_and(|bytes| bytes.len() == 32) {
        return Err("La clave pública de WireGuard no es válida.".into());
    }
    let endpoint = if paused {
        "/v1/wireguard/pause"
    } else {
        "/v1/wireguard/resume"
    };
    let response: Change = WireGuard::load(store, id)?.request(
        Method::POST,
        endpoint,
        Some(serde_json::json!({ "publicKey": key })),
    )?;
    if !response.ok {
        return Err("WireGuard no confirmó el cambio de tráfico.".into());
    }
    Ok(())
}
