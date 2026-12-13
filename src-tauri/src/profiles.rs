use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::Mutex,
    time::{SystemTime, UNIX_EPOCH},
};
use tempfile::NamedTempFile;
use url::Url;
use uuid::Uuid;
use zeroize::Zeroizing;

pub type Result<T> = std::result::Result<T, String>;

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum Connection {
    Ssh {
        host: String,
        user: Option<String>,
        port: Option<u16>,
    },
    Pihole {
        origin: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        certificate: Option<String>,
    },
    Wireguard {
        origin: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        certificate: Option<String>,
    },
    Samba {
        host: String,
        port: u16,
        share: String,
        user: String,
        domain: String,
    },
}

impl Connection {
    fn validated(self) -> Result<Self> {
        match self {
            Self::Ssh { host, user, port } => {
                let host = host.trim().to_owned();
                let user = user
                    .map(|user| user.trim().to_owned())
                    .filter(|user| !user.is_empty());
                if !valid_ssh_host(&host) {
                    return Err(
                        "Introduce un alias de OpenSSH, un nombre de servidor o una IP.".into(),
                    );
                }
                if user.as_deref().is_some_and(|user| {
                    user.len() > 128 || user.starts_with('-') || !user.bytes().all(ssh_name_byte)
                }) {
                    return Err("El usuario SSH contiene caracteres no admitidos.".into());
                }
                if port == Some(0) {
                    return Err("El puerto debe estar entre 1 y 65535.".into());
                }
                Ok(Self::Ssh { host, user, port })
            }
            Self::Pihole {
                origin,
                certificate,
            } => {
                let origin = validate_origin(&origin, false)?;
                Ok(Self::Pihole {
                    certificate: crate::https::validate(&origin, certificate)?,
                    origin,
                })
            }
            Self::Wireguard {
                origin,
                certificate,
            } => {
                let origin = validate_origin(&origin, true)?;
                Ok(Self::Wireguard {
                    certificate: crate::https::validate(&origin, certificate)?,
                    origin,
                })
            }
            Self::Samba {
                host,
                port,
                share,
                user,
                domain,
            } => {
                let host = host.trim().to_owned();
                let share = share.trim().to_owned();
                let user = user.trim().to_owned();
                let domain = domain.trim().to_owned();
                if !valid_ssh_host(&host) || host.contains('%') || port == 0 {
                    return Err("Introduce un servidor Samba y un puerto válidos.".into());
                }
                if !valid_smb_name(&share) {
                    return Err("Introduce un nombre de recurso compartido válido.".into());
                }
                if user.is_empty()
                    || user.len() > 120
                    || domain.len() > 120
                    || user.chars().chain(domain.chars()).any(char::is_control)
                {
                    return Err("Revisa el usuario y el dominio de Samba.".into());
                }
                Ok(Self::Samba {
                    host,
                    port,
                    share,
                    user,
                    domain,
                })
            }
        }
    }

    fn credential_label(&self) -> Option<&'static str> {
        match self {
            Self::Pihole { .. } => Some("--label=Nexo PC (Pi-hole)"),
            Self::Samba { .. } => Some("--label=Nexo PC (Samba)"),
            Self::Wireguard { .. } => Some("--label=Nexo PC (WireGuard)"),
            Self::Ssh { .. } => None,
        }
    }
}

fn validate_origin(origin: &str, https_only: bool) -> Result<String> {
    let message = if https_only {
        "Introduce la URL HTTPS del servicio WireGuard, sin rutas ni credenciales."
    } else {
        "Introduce el origen de Pi-hole, por ejemplo https://pi.hole, sin rutas ni credenciales."
    };
    let raw = origin.trim();
    let url = Url::parse(raw).map_err(|_| message)?;
    if !(raw.starts_with("https://") || (!https_only && raw.starts_with("http://")))
        || url.host().is_none()
        || url.port() == Some(0)
        || url.path() != "/"
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
        || raw.split_once("://").is_none_or(|(_, rest)| {
            rest.strip_suffix('/')
                .unwrap_or(rest)
                .contains(['/', '\\', '@'])
        })
    {
        return Err(message.into());
    }
    Ok(url.origin().ascii_serialization())
}

pub fn valid_token(token: &str) -> bool {
    (32..=128).contains(&token.len())
        && token
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
}

pub fn valid_smb_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 255
        && !matches!(name, "." | "..")
        && !name.contains(['/', '\\', ':', '*', '?', '"', '<', '>', '|'])
        && !name.chars().any(char::is_control)
}

fn ssh_name_byte(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.')
}

fn valid_ssh_host(host: &str) -> bool {
    if host.is_empty() || host.len() > 253 || host.starts_with('-') {
        return false;
    }
    if host.contains(':') {
        let (address, scope) = host.split_once('%').unwrap_or((host, ""));
        return address.parse::<std::net::Ipv6Addr>().is_ok()
            && (!host.contains('%') || (!scope.is_empty() && scope.bytes().all(ssh_name_byte)));
    }
    host.bytes().all(ssh_name_byte)
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Check {
    pub ok: bool,
    pub time: u64,
    pub detail: String,
}

#[derive(Clone, Deserialize, Serialize)]
pub struct Profile {
    pub id: Uuid,
    pub name: String,
    pub connection: Connection,
    pub check: Option<Check>,
}

#[derive(Clone, Deserialize, Serialize)]
struct Row {
    profile: Profile,
    credential: Option<Uuid>,
    revision: Uuid,
}

#[derive(Clone, Default, Deserialize, Serialize)]
struct Data {
    profiles: Vec<Row>,
    pending_removal: Vec<Uuid>,
}

#[derive(Deserialize)]
#[serde(tag = "action", content = "value", rename_all = "lowercase")]
pub enum PasswordChange {
    Keep,
    Clear,
    Set(String),
}

#[derive(Deserialize)]
pub struct ProfileInput {
    pub id: Option<Uuid>,
    pub name: String,
    pub connection: Connection,
    pub password: PasswordChange,
}

pub struct Store {
    path: PathBuf,
    data: Mutex<Data>,
    load_error: Option<String>,
}

impl Store {
    pub fn open(path: PathBuf) -> Self {
        let data = match fs::read(&path) {
            Ok(raw) => serde_json::from_slice(&raw)
                .map_err(|_| "El archivo de perfiles contiene datos no válidos.".into()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(Data::default()),
            Err(_) => Err("No se pudo leer el archivo de perfiles.".into()),
        };
        let (data, load_error) = match data {
            Ok(data) => (data, None),
            Err(error) => (Data::default(), Some(error)),
        };
        Self {
            path,
            data: Mutex::new(data),
            load_error,
        }
    }

    fn lock(&self) -> Result<std::sync::MutexGuard<'_, Data>> {
        if let Some(error) = &self.load_error {
            return Err(error.clone());
        }
        self.data
            .lock()
            .map_err(|_| "El archivo de perfiles está ocupado.".into())
    }

    fn commit(&self, current: &mut Data, proposed: Data) -> Result<()> {
        write_json(&self.path, &proposed)
            .map_err(|_| "No se pudo guardar el archivo de perfiles.")?;
        *current = proposed;
        Ok(())
    }

    pub fn list(&self) -> Result<Vec<Profile>> {
        Ok(self
            .lock()?
            .profiles
            .iter()
            .map(|row| row.profile.clone())
            .collect())
    }

    pub fn get(&self, id: Uuid) -> Result<(Profile, Uuid)> {
        let data = self.lock()?;
        let row = data
            .profiles
            .iter()
            .find(|row| row.profile.id == id)
            .ok_or("El perfil ya no existe.")?;
        Ok((row.profile.clone(), row.revision))
    }

    pub fn credentials(&self, id: Uuid) -> Result<(Connection, Option<Zeroizing<String>>)> {
        let data = self.lock()?;
        let row = data
            .profiles
            .iter()
            .find(|row| row.profile.id == id)
            .ok_or("El perfil ya no existe.")?;
        Ok((
            row.profile.connection.clone(),
            row.credential.map(lookup_secret).transpose()?,
        ))
    }

    pub fn record(
        &self,
        id: Uuid,
        revision: Uuid,
        outcome: &Result<impl Sized>,
        detail: &str,
    ) -> Result<()> {
        let mut current = self.lock()?;
        let mut proposed = current.clone();
        let Some(row) = proposed
            .profiles
            .iter_mut()
            .find(|row| row.profile.id == id && row.revision == revision)
        else {
            return Ok(());
        };
        row.profile.check = Some(Check {
            ok: outcome.is_ok(),
            time: SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_millis() as u64,
            detail: outcome
                .as_ref()
                .err()
                .cloned()
                .unwrap_or_else(|| detail.to_owned()),
        });
        self.commit(&mut current, proposed)
    }

    pub fn save(&self, input: ProfileInput) -> Result<Profile> {
        let name = input.name.trim().to_owned();
        if name.is_empty() || name.chars().count() > 80 || name.chars().any(char::is_control) {
            return Err("Introduce un nombre de entre 1 y 80 caracteres.".into());
        }
        let connection = input.connection.validated()?;
        let mut current = self.lock()?;
        let position = input
            .id
            .map(|id| {
                current
                    .profiles
                    .iter()
                    .position(|row| row.profile.id == id)
                    .ok_or("El perfil ya no existe.")
            })
            .transpose()?;
        let old = position.map(|position| current.profiles[position].clone());
        let old_key = old.as_ref().and_then(|row| row.credential);
        let same_target = old
            .as_ref()
            .is_some_and(|row| row.profile.connection == connection);
        let label = connection.credential_label();
        let key = match (input.password, label) {
            (PasswordChange::Set(value), Some(label)) => {
                let value = Zeroizing::new(if matches!(connection, Connection::Wireguard { .. }) {
                    value.trim().to_owned()
                } else {
                    value
                });
                let max = if matches!(connection, Connection::Samba { .. }) {
                    255
                } else {
                    4096
                };
                if value.is_empty() || value.len() > max || value.contains(['\n', '\r', '\0']) {
                    return Err("Introduce una credencial válida para el servicio.".into());
                }
                if matches!(connection, Connection::Wireguard { .. }) && !valid_token(&value) {
                    return Err("Introduce un token de WireGuard de 32 a 128 caracteres.".into());
                }
                let key = Uuid::new_v4();
                // Track the new credential before writing it, so an interrupted save can be cleaned up.
                let mut staged = current.clone();
                staged.pending_removal.push(key);
                self.commit(&mut current, staged)?;
                store_secret(key, label, &value)?;
                Some(key)
            }
            (PasswordChange::Keep, Some(_)) if same_target => old_key,
            (PasswordChange::Keep, Some(_))
                if old_key.is_some()
                    && matches!(
                        connection,
                        Connection::Pihole { .. } | Connection::Wireguard { .. }
                    ) =>
            {
                return Err("Al cambiar la URL o el certificado, vuelve a introducir la contraseña o el token.".into());
            }
            _ => None,
        };
        if key.is_none() && matches!(connection, Connection::Wireguard { .. }) {
            return Err("Indica el token del servicio WireGuard.".into());
        }
        let same_check = same_target && key == old_key;
        let profile = Profile {
            id: input.id.unwrap_or_else(Uuid::new_v4),
            name,
            connection,
            check: old
                .as_ref()
                .filter(|_| same_check)
                .and_then(|row| row.profile.check.clone()),
        };
        let row = Row {
            profile: profile.clone(),
            credential: key,
            revision: old
                .filter(|_| same_check)
                .map_or_else(Uuid::new_v4, |row| row.revision),
        };
        let mut proposed = current.clone();
        proposed
            .pending_removal
            .retain(|pending| Some(*pending) != key);
        if let Some(old_key) = old_key.filter(|old| Some(*old) != key) {
            proposed.pending_removal.push(old_key);
        }
        if let Some(position) = position {
            proposed.profiles[position] = row;
        } else {
            proposed.profiles.push(row);
        }
        self.commit(&mut current, proposed)?;
        drop(current);
        self.cleanup();
        Ok(profile)
    }

    pub fn remove(&self, id: Uuid) -> Result<()> {
        let mut current = self.lock()?;
        let mut proposed = current.clone();
        let position = proposed
            .profiles
            .iter()
            .position(|row| row.profile.id == id)
            .ok_or("El perfil ya no existe.")?;
        if let Some(key) = proposed.profiles.remove(position).credential {
            proposed.pending_removal.push(key);
        }
        self.commit(&mut current, proposed)?;
        drop(current);
        self.cleanup();
        Ok(())
    }

    pub fn cleanup(&self) {
        if let Ok(mut current) = self.lock() {
            let mut proposed = current.clone();
            proposed.pending_removal.retain(|key| !clear_secret(*key));
            if proposed.pending_removal != current.pending_removal {
                let _ = self.commit(&mut current, proposed);
            }
        }
    }
}

pub fn write_json(path: &Path, contents: &impl Serialize) -> std::io::Result<()> {
    let dir = path.parent().ok_or(std::io::ErrorKind::InvalidInput)?;
    fs::create_dir_all(dir)?;
    let mut temporary = NamedTempFile::new_in(dir)?;
    serde_json::to_writer_pretty(&mut temporary, contents)?;
    temporary.write_all(b"\n")?;
    temporary.as_file().sync_all()?;
    temporary.persist(path).map_err(|error| error.error)?;
    Ok(())
}

const SECRET_ERROR: &str =
    "No se pudo acceder al almacén de secretos. Desbloquéalo en tu sesión de escritorio.";

fn secret_command(action: &str, key: Uuid) -> Command {
    let mut command = Command::new("/usr/bin/secret-tool");
    command.arg(action);
    command
        .args([
            "application",
            "io.moder.nexopc",
            "credential",
            &key.to_string(),
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    command
}

fn store_secret(key: Uuid, label: &str, password: &str) -> Result<()> {
    let mut child = secret_command("store", key)
        .arg(label)
        .stdin(Stdio::piped())
        .spawn()
        .map_err(|_| SECRET_ERROR)?;
    let written = child
        .stdin
        .take()
        .ok_or(SECRET_ERROR)?
        .write_all(password.as_bytes());
    let saved = child.wait().map_err(|_| SECRET_ERROR)?.success();
    if saved && written.is_ok() {
        Ok(())
    } else {
        Err(SECRET_ERROR.into())
    }
}

fn lookup_secret(key: Uuid) -> Result<Zeroizing<String>> {
    let output = secret_command("lookup", key)
        .stdout(Stdio::piped())
        .output()
        .map_err(|_| SECRET_ERROR)?;
    let bytes = Zeroizing::new(output.stdout);
    if !output.status.success() {
        return Err(SECRET_ERROR.into());
    }
    let value = std::str::from_utf8(&bytes).map_err(|_| SECRET_ERROR)?;
    if value.is_empty() {
        return Err(SECRET_ERROR.into());
    }
    Ok(Zeroizing::new(value.to_owned()))
}

fn clear_secret(key: Uuid) -> bool {
    secret_command("clear", key)
        .stderr(Stdio::piped())
        .output()
        .is_ok_and(|output| {
            // libsecret returns code 1 without a diagnostic when no entry matches.
            output.status.success() || (output.status.code() == Some(1) && output.stderr.is_empty())
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ssh_input(id: Option<Uuid>, host: &str) -> ProfileInput {
        ProfileInput {
            id,
            name: "Servidor".to_owned(),
            connection: Connection::Ssh {
                host: host.to_owned(),
                user: None,
                port: None,
            },
            password: PasswordChange::Keep,
        }
    }

    #[test]
    fn stored_checks_follow_the_current_endpoint() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("profiles.json");
        let store = Store::open(path.clone());
        let profile = store.save(ssh_input(None, "localhost")).unwrap();
        let (_, revision) = store.get(profile.id).unwrap();
        store
            .record(profile.id, revision, &Ok(()), "Conectado")
            .unwrap();
        let store = Store::open(path);
        assert!(store.get(profile.id).unwrap().0.check.unwrap().ok);
        store
            .save(ssh_input(Some(profile.id), "otro-servidor"))
            .unwrap();
        store
            .record(profile.id, revision, &Ok(()), "Resultado antiguo")
            .unwrap();
        assert!(store.get(profile.id).unwrap().0.check.is_none());
        store.remove(profile.id).unwrap();
        assert!(store.list().unwrap().is_empty());
    }

    #[test]
    fn validates_local_connection_inputs() {
        for service in ["pihole", "wireguard"] {
            let old = serde_json::json!({"type": service, "origin": "https://server.test"});
            let connection: Connection = serde_json::from_value(old.clone()).unwrap();
            assert_eq!(
                serde_json::to_value(connection.validated().unwrap()).unwrap(),
                old
            );
        }
        for host in ["-F", "host usuario", "uno;dos", "ho\nst"] {
            assert!(ssh_input(None, host).connection.validated().is_err());
        }
        for origin in [
            "https://usuario:clave@pi.hole",
            "https://pi.hole/admin",
            "https://pi.hole/?token=valor",
            "ftp://pi.hole",
        ] {
            assert!(
                Connection::Pihole {
                    origin: origin.to_owned(),
                    certificate: None,
                }
                .validated()
                .is_err()
            );
        }
    }

    #[test]
    #[ignore = "requiere un servicio de secretos aislado y desbloqueado"]
    fn smoke_secret_service() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("profiles.json");
        let input = |id, password| ProfileInput {
            id,
            name: "DNS".to_owned(),
            connection: Connection::Pihole {
                origin: "http://127.0.0.1:8080".to_owned(),
                certificate: None,
            },
            password,
        };
        let store = Store::open(path.clone());
        let credential = " credencial con espacios ";
        let profile = store
            .save(input(None, PasswordChange::Set(credential.into())))
            .unwrap();
        let row_key = store.lock().unwrap().profiles[0].credential.unwrap();
        let reopened = Store::open(path.clone());
        let mut changed = input(Some(profile.id), PasswordChange::Keep);
        if let Connection::Pihole { origin, .. } = &mut changed.connection {
            *origin = "https://server.test".into();
        }
        assert!(reopened.save(changed).is_err());
        assert_eq!(
            reopened
                .credentials(profile.id)
                .unwrap()
                .1
                .unwrap()
                .as_str(),
            credential
        );
        assert!(!fs::read_to_string(path).unwrap().contains(credential));
        let export = serde_json::to_string(&reopened.list().unwrap()).unwrap();
        assert!(!export.contains(credential) && !export.contains(&row_key.to_string()));
        reopened
            .save(input(
                Some(profile.id),
                PasswordChange::Set("reemplazo".into()),
            ))
            .unwrap();
        assert!(lookup_secret(row_key).is_err());
        let replacement_key = reopened.lock().unwrap().profiles[0].credential.unwrap();
        reopened.remove(profile.id).unwrap();
        assert!(lookup_secret(replacement_key).is_err());
    }
}
