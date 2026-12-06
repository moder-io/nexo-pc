use crate::profiles::Result;
use reqwest::{
    Method,
    blocking::{Client, Response},
    header::{ACCEPT, HeaderValue},
};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::json;
use std::{io::Read, time::Duration};

pub struct PiHole {
    client: Client,
    origin: String,
    sid: Option<HeaderValue>,
}

#[derive(Deserialize)]
struct AuthReply {
    session: Session,
}

#[derive(Deserialize)]
struct Session {
    valid: bool,
    sid: Option<String>,
}

#[derive(Deserialize)]
struct Stats {
    queries: Queries,
    gravity: Option<Gravity>,
}

#[derive(Deserialize)]
struct Queries {
    total: u64,
    blocked: u64,
}

#[derive(Deserialize)]
struct Gravity {
    domains_being_blocked: u64,
}

#[derive(Deserialize, Serialize)]
struct Blocking {
    blocking: BlockingState,
    timer: Option<f64>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum BlockingState {
    Enabled,
    Disabled,
    Failed,
    Unknown,
}

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum RuleType {
    Allow,
    Deny,
}

impl RuleType {
    fn path(self) -> &'static str {
        match self {
            Self::Allow => "allow",
            Self::Deny => "deny",
        }
    }
}

#[derive(Deserialize, Serialize)]
struct Rule {
    domain: String,
    #[serde(rename = "type")]
    rule_type: RuleType,
    kind: String,
    enabled: bool,
    #[serde(default)]
    readonly: bool,
}

#[derive(Deserialize)]
struct Rules {
    domains: Vec<Rule>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    total: u64,
    blocked: u64,
    gravity: Option<u64>,
    filtering: Blocking,
    domains: Vec<Rule>,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Activity {
    Allowed,
    Blocked,
    Clients,
}

#[derive(Deserialize)]
struct TopDomains {
    domains: Vec<TopDomain>,
}

#[derive(Deserialize)]
struct TopDomain {
    domain: String,
    count: u64,
}

#[derive(Deserialize)]
struct TopClients {
    clients: Vec<TopClient>,
}

#[derive(Deserialize)]
struct TopClient {
    ip: String,
    name: Option<String>,
    count: u64,
}

#[derive(Serialize)]
pub struct ActivityRow {
    id: String,
    label: String,
    count: u64,
}

#[derive(Deserialize)]
struct AddedRule {
    processed: Processed,
}

#[derive(Deserialize)]
struct Processed {
    success: Vec<serde::de::IgnoredAny>,
}

impl PiHole {
    pub fn connect(origin: String, password: Option<&str>) -> Result<Self> {
        let client = Client::builder()
            .connect_timeout(Duration::from_secs(4))
            .timeout(Duration::from_secs(8))
            .redirect(reqwest::redirect::Policy::none())
            .no_proxy()
            .build()
            .map_err(|_| "No se pudo iniciar el cliente de Pi-hole.")?;
        let mut service = Self {
            client,
            origin,
            sid: None,
        };
        if service.origin.starts_with("http://") && password.is_some() {
            let probe = service.send(Method::GET, "/auth", None)?;
            // Probe without credentials so a server requiring HTTPS can redirect safely.
            if !matches!(probe.status().as_u16(), 200..=299 | 401 | 403) {
                Self::status(&probe)?;
            }
        }
        let auth: AuthReply = if let Some(password) = password {
            service.json(Method::POST, "/auth", Some(json!({ "password": password })))?
        } else {
            service.json(Method::GET, "/auth", None)?
        };
        if !auth.session.valid {
            return Err("Pi-hole rechazó la sesión. Revisa la contraseña. Si usas 2FA, introduce una contraseña de aplicación.".into());
        }
        if let Some(sid) = auth.session.sid.filter(|sid| !sid.is_empty()) {
            let mut value = HeaderValue::from_str(&sid)
                .map_err(|_| "Pi-hole devolvió una sesión no válida.")?;
            value.set_sensitive(true);
            service.sid = Some(value);
        }
        Ok(service)
    }

    fn send(
        &self,
        method: Method,
        path: &str,
        body: Option<serde_json::Value>,
    ) -> Result<Response> {
        let mut request = self
            .client
            .request(method, format!("{}/api{path}", self.origin))
            .header(ACCEPT, "application/json");
        if let Some(sid) = &self.sid {
            request = request.header("X-FTL-SID", sid);
        }
        if let Some(body) = body {
            request = request.json(&body);
        }
        request.send().map_err(|error| {
            if error.is_timeout() {
                "Pi-hole tardó demasiado en responder.".into()
            } else if self.origin.starts_with("https://") {
                "No se pudo conectar con Pi-hole. Revisa la red, la dirección y el certificado HTTPS.".into()
            } else {
                "No se pudo conectar con Pi-hole. Revisa la red local y la dirección.".into()
            }
        })
    }

    fn status(response: &Response) -> Result<()> {
        let status = response.status();
        match status.as_u16() {
            200..=299 => Ok(()),
            300..=399 => Err("Pi-hole redirige la conexión. Guarda la URL final del servidor en el perfil.".into()),
            401 | 403 => Err("Pi-hole rechazó la solicitud. Revisa la contraseña y los permisos de la cuenta.".into()),
            404 => Err("Pi-hole no encontró el recurso solicitado. Comprueba que sea una instancia v6.".into()),
            429 => Err("Pi-hole ha limitado los intentos o las sesiones. Vuelve a probar en unos segundos.".into()),
            _ => Err(format!("Pi-hole devolvió un error HTTP {}.", status.as_u16())),
        }
    }

    fn json<T: DeserializeOwned>(
        &self,
        method: Method,
        path: &str,
        body: Option<serde_json::Value>,
    ) -> Result<T> {
        let response = self.send(method, path, body)?;
        Self::status(&response)?;
        const MAX_BYTES: u64 = 8 * 1024 * 1024;
        let mut bytes = Vec::new();
        response
            .take(MAX_BYTES + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| "No se pudo leer la respuesta de Pi-hole.")?;
        if bytes.len() as u64 > MAX_BYTES {
            return Err("La respuesta de Pi-hole supera los 8 MiB.".into());
        }
        serde_json::from_slice(&bytes)
            .map_err(|_| "Pi-hole no devolvió los datos esperados de la API v6.".into())
    }

    pub fn snapshot(&self) -> Result<Snapshot> {
        let stats: Stats = self.json(Method::GET, "/stats/summary", None)?;
        let filtering = self.json(Method::GET, "/dns/blocking", None)?;
        let rules: Rules = self.json(Method::GET, "/domains/exact", None)?;
        Ok(Snapshot {
            total: stats.queries.total,
            blocked: stats.queries.blocked,
            gravity: stats.gravity.map(|value| value.domains_being_blocked),
            filtering,
            domains: rules
                .domains
                .into_iter()
                .filter(|rule| rule.kind == "exact")
                .collect(),
        })
    }

    pub fn activity(&self, activity: Activity) -> Result<Vec<ActivityRow>> {
        match activity {
            Activity::Clients => {
                let top: TopClients = self.json(
                    Method::GET,
                    "/stats/top_clients?count=10&blocked=false",
                    None,
                )?;
                Ok(top
                    .clients
                    .into_iter()
                    .take(10)
                    .map(|row| ActivityRow {
                        label: row
                            .name
                            .filter(|name| !name.is_empty())
                            .unwrap_or_else(|| row.ip.clone()),
                        id: row.ip,
                        count: row.count,
                    })
                    .collect())
            }
            Activity::Allowed | Activity::Blocked => {
                let blocked = matches!(activity, Activity::Blocked);
                let top: TopDomains = self.json(
                    Method::GET,
                    &format!("/stats/top_domains?count=10&blocked={blocked}"),
                    None,
                )?;
                Ok(top
                    .domains
                    .into_iter()
                    .take(10)
                    .map(|row| ActivityRow {
                        label: row.domain.clone(),
                        id: row.domain,
                        count: row.count,
                    })
                    .collect())
            }
        }
    }

    pub fn set_blocking(&self, enabled: bool, minutes: Option<u16>) -> Result<()> {
        let timer = if enabled {
            None
        } else {
            Some(
                minutes
                    .filter(|minutes| matches!(minutes, 5 | 15 | 30 | 60))
                    .ok_or("Elige una duración de pausa válida.")?
                    * 60,
            )
        };
        let reply: Blocking = self.json(
            Method::POST,
            "/dns/blocking",
            Some(json!({ "blocking": enabled, "timer": timer })),
        )?;
        if matches!(
            (enabled, reply.blocking),
            (true, BlockingState::Enabled) | (false, BlockingState::Disabled)
        ) {
            Ok(())
        } else {
            Err("Pi-hole no confirmó el cambio de filtrado.".into())
        }
    }

    pub fn edit_domain(&self, rule_type: RuleType, domain: &str, remove: bool) -> Result<()> {
        let domain = domain.trim().trim_end_matches('.').to_ascii_lowercase();
        if !valid_domain(&domain) {
            return Err("Introduce un dominio completo, como ejemplo.com.".into());
        }
        let path = format!("/domains/{}/exact", rule_type.path());
        if remove {
            let response = self.send(Method::DELETE, &format!("{path}/{domain}"), None)?;
            Self::status(&response)
        } else {
            let response: AddedRule = self.json(
                Method::POST,
                &path,
                Some(json!({
                    "domain": domain, "comment": "Nexo PC", "enabled": true
                })),
            )?;
            if response.processed.success.is_empty() {
                return Err(
                    "Pi-hole no añadió la regla. Comprueba si el dominio ya existe.".into(),
                );
            }
            Ok(())
        }
    }
}

impl Drop for PiHole {
    fn drop(&mut self) {
        if self.sid.is_some() {
            let _ = self.send(Method::DELETE, "/auth", None);
        }
    }
}

fn valid_domain(domain: &str) -> bool {
    domain.len() <= 253
        && domain.contains('.')
        && domain.split('.').all(|label| {
            !label.is_empty()
                && label.len() <= 63
                && !label.starts_with('-')
                && !label.ends_with('-')
                && label
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
        })
}

#[cfg(test)]
mod tests;
