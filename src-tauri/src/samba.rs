use crate::profiles::{Connection, Result, Store, valid_smb_name};
use serde::Serialize;
use std::{
    ffi::{CStr, CString, c_char, c_int, c_void},
    fs::File,
    io::Write,
    os::fd::AsRawFd,
    path::Path,
    ptr::NonNull,
    sync::Mutex,
    time::{Duration, Instant},
};
use tempfile::NamedTempFile;
use uuid::Uuid;
use zeroize::Zeroizing;

// Samba's configuration and logging hook are process-wide. Use one context at a time.
static SAMBA: Mutex<()> = Mutex::new(());
const CONFIG: &[u8] = b"[global]\nclient signing = required\nclient ipc signing = required\n";

#[repr(C)]
struct Auth {
    domain: *const c_char,
    user: *const c_char,
    password: *const c_char,
}

struct Share(NonNull<c_void>);

unsafe extern "C" {
    fn nexo_smb_connect(port: u16, config: *const c_char, auth: *mut Auth) -> *mut c_void;
    fn nexo_smb_disconnect(context: *mut c_void);
    fn nexo_smb_list(
        context: *mut c_void,
        url: *const c_char,
        add: extern "C" fn(*mut c_void, *const c_char, c_int, u64, i64) -> c_int,
        entries: *mut c_void,
    ) -> c_int;
    fn nexo_smb_mkdir(context: *mut c_void, url: *const c_char) -> c_int;
    fn nexo_smb_transfer(
        context: *mut c_void,
        url: *const c_char,
        local: c_int,
        upload: c_int,
        progress: extern "C" fn(*mut c_void, u64),
        data: *mut c_void,
    ) -> c_int;
}

impl Drop for Share {
    fn drop(&mut self) {
        // This context owns all handles opened by the adapter.
        unsafe { nexo_smb_disconnect(self.0.as_ptr()) };
    }
}

#[derive(Serialize)]
pub struct Entry {
    name: String,
    directory: bool,
    size: u64,
    modified: i64,
}

extern "C" fn add_entry(
    entries: *mut c_void,
    name: *const c_char,
    directory: c_int,
    size: u64,
    modified: i64,
) -> c_int {
    // The adapter provides a NUL-terminated SMB name and invokes callbacks synchronously.
    let Ok(name) = (unsafe { CStr::from_ptr(name) }).to_str() else {
        return 1;
    };
    if !valid_smb_name(name) {
        return 1;
    }
    let entries = unsafe { &mut *entries.cast::<Vec<Entry>>() };
    if entries.len() >= 20_000 {
        return 0;
    }
    entries.push(Entry {
        name: name.to_owned(),
        directory: directory != 0,
        size,
        modified,
    });
    1
}

struct Progress<'a> {
    send: &'a dyn Fn(u64),
    last: Instant,
}

extern "C" fn report_progress(data: *mut c_void, bytes: u64) {
    // The callback stays on the transfer thread, and the adapter does not retain it.
    let progress = unsafe { &mut *data.cast::<Progress<'_>>() };
    if progress.last.elapsed() >= Duration::from_millis(150) {
        (progress.send)(bytes);
        progress.last = Instant::now();
    }
}

fn parse_status(status: c_int, action: &str) -> Result<()> {
    match status {
        0 => Ok(()),
        libc::EEXIST => Err("Ya existe un elemento con ese nombre.".into()),
        libc::ENOENT => Err("Samba no encontró la carpeta, el archivo o el recurso.".into()),
        libc::EACCES | libc::EPERM => Err("Samba rechazó las credenciales o los permisos.".into()),
        libc::ETIMEDOUT => Err("El servidor Samba tardó demasiado en responder.".into()),
        libc::EOVERFLOW => Err("La carpeta supera el límite de 20 000 elementos.".into()),
        _ => Err(format!(
            "No se pudo {action}. Comprueba la red y los permisos del recurso Samba."
        )),
    }
}

fn argument(value: &str) -> Result<CString> {
    CString::new(value).map_err(|_| "El perfil Samba contiene caracteres no admitidos.".into())
}

fn encoded(name: &str) -> String {
    use std::fmt::Write as _;
    let mut safe = String::new();
    for byte in name.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'.' | b'_' | b'~') {
            safe.push(byte as char);
        } else {
            // Writing to a String is infallible.
            let _ = write!(&mut safe, "%{byte:02X}");
        }
    }
    safe
}

fn url(connection: &Connection, path: &[String], include_port: bool) -> Result<String> {
    let Connection::Samba {
        host, port, share, ..
    } = connection
    else {
        return Err("El perfil no es de Samba.".into());
    };
    if !valid_smb_name(share) || path.len() > 128 || path.iter().any(|name| !valid_smb_name(name)) {
        return Err("La ruta del recurso contiene un nombre no admitido.".into());
    }
    let host = if host.contains(':') {
        format!("[{host}]")
    } else {
        host.clone()
    };
    let port = if include_port && *port != 445 {
        format!(":{port}")
    } else {
        String::new()
    };
    let mut url = format!("smb://{host}{port}/{}", encoded(share));
    for name in path {
        url.push('/');
        url.push_str(&encoded(name));
    }
    Ok(url)
}

pub fn link(connection: &Connection, path: &[String]) -> Result<String> {
    url(connection, path, true)
}

fn with_share<T>(
    store: &Store,
    id: Uuid,
    path: &[String],
    operation: impl FnOnce(&Share, &CStr) -> Result<T>,
) -> Result<T> {
    let _locked = SAMBA.lock().map_err(|_| "Samba está ocupado.")?;
    let (connection, password) = store.credentials(id)?;
    let Connection::Samba {
        port,
        ref user,
        ref domain,
        ..
    } = connection
    else {
        return Err("El perfil no es de Samba.".into());
    };
    let location = argument(&url(&connection, path, false)?)?;
    let user = argument(user)?;
    let domain = argument(domain)?;
    let mut password = Zeroizing::new(
        password
            .as_ref()
            .map_or_else(Vec::new, |value| value.as_bytes().to_vec()),
    );
    password.push(0);
    let mut auth = Auth {
        user: user.as_ptr(),
        domain: domain.as_ptr(),
        password: password.as_ptr().cast(),
    };
    let mut config =
        NamedTempFile::new().map_err(|_| "No se pudo preparar la configuración de Samba.")?;
    config
        .write_all(CONFIG)
        .map_err(|_| "No se pudo escribir la configuración de Samba.")?;
    let path = CString::new(config.path().as_os_str().as_encoded_bytes())
        .map_err(|_| "La ruta temporal de Samba contiene caracteres no admitidos.")?;
    // The context dies before the credential buffers and the private config file.
    let context = unsafe { nexo_smb_connect(port, path.as_ptr(), &mut auth) };
    let share = Share(NonNull::new(context).ok_or("No se pudo iniciar el cliente Samba.")?);
    operation(&share, &location)
}

pub fn list(store: &Store, id: Uuid, path: &[String]) -> Result<Vec<Entry>> {
    with_share(store, id, path, |share, url| {
        let mut entries = Vec::<Entry>::new();
        let status = unsafe {
            nexo_smb_list(
                share.0.as_ptr(),
                url.as_ptr(),
                add_entry,
                (&mut entries as *mut Vec<Entry>).cast(),
            )
        };
        parse_status(status, "leer la carpeta")?;
        entries.sort_by(|left, right| {
            right
                .directory
                .cmp(&left.directory)
                .then_with(|| left.name.to_lowercase().cmp(&right.name.to_lowercase()))
                .then_with(|| left.name.cmp(&right.name))
        });
        Ok(entries)
    })
}

pub fn mkdir(store: &Store, id: Uuid, path: &[String]) -> Result<()> {
    with_share(store, id, path, |share, url| {
        parse_status(
            unsafe { nexo_smb_mkdir(share.0.as_ptr(), url.as_ptr()) },
            "crear la carpeta",
        )
    })
}

fn transfer(
    store: &Store,
    id: Uuid,
    path: &[String],
    file: &File,
    upload: bool,
    send: &dyn Fn(u64),
) -> Result<()> {
    with_share(store, id, path, |share, url| {
        let mut progress = Progress {
            send,
            last: Instant::now(),
        };
        let status = unsafe {
            nexo_smb_transfer(
                share.0.as_ptr(),
                url.as_ptr(),
                file.as_raw_fd(),
                i32::from(upload),
                report_progress,
                (&mut progress as *mut Progress<'_>).cast(),
            )
        };
        parse_status(
            status,
            if upload {
                "subir el archivo"
            } else {
                "descargar el archivo"
            },
        )
    })
}

pub fn upload(
    store: &Store,
    id: Uuid,
    mut folder: Vec<String>,
    path: &Path,
    send: &dyn Fn(u64),
) -> Result<()> {
    let name = path
        .file_name()
        .and_then(|name| name.to_str())
        .filter(|name| valid_smb_name(name))
        .ok_or("El nombre del archivo no es válido en Samba.")?;
    let file = File::open(path).map_err(|_| "No se pudo abrir el archivo local.")?;
    if !file.metadata().is_ok_and(|metadata| metadata.is_file()) {
        return Err("Selecciona un archivo local.".into());
    }
    folder.push(name.to_owned());
    transfer(store, id, &folder, &file, true, send)
}

pub fn download(
    store: &Store,
    id: Uuid,
    remote: &[String],
    path: &Path,
    send: &dyn Fn(u64),
) -> Result<()> {
    let dir = path.parent().ok_or("Selecciona una carpeta local.")?;
    let file = NamedTempFile::new_in(dir)
        .map_err(|_| "No se pudo crear el archivo temporal de descarga.")?;
    transfer(store, id, remote, file.as_file(), false, send)?;
    file.as_file()
        .sync_all()
        .map_err(|_| "No se pudo guardar la descarga.")?;
    file.persist(path)
        .map_err(|_| "No se pudo guardar la descarga.")?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn smb_links_preserve_names_without_interpreting_path_separators() {
        let connection = Connection::Samba {
            host: "2001:db8::1".into(),
            share: "Datos generales".into(),
            port: 1445,
            user: "usuario".into(),
            domain: String::new(),
        };
        assert_eq!(
            link(&connection, &["Música %2F.m3u".into()]).unwrap(),
            "smb://[2001:db8::1]:1445/Datos%20generales/M%C3%BAsica%20%252F.m3u"
        );
        assert!(link(&connection, &["..".into()]).is_err());
        assert!(link(&connection, &["subcarpeta/archivo".into()]).is_err());
    }

    #[test]
    #[ignore = "requiere un recurso Samba local y un servicio de secretos desbloqueado"]
    fn smoke_signed_samba() {
        use crate::profiles::{PasswordChange, ProfileInput};

        let directory = tempfile::tempdir().unwrap();
        let store = Store::open(directory.path().join("profiles.json"));
        let profile = store
            .save(ProfileInput {
                id: None,
                name: "Prueba Samba".into(),
                connection: Connection::Samba {
                    host: "127.0.0.1".into(),
                    port: std::env::var("NEXO_TEST_SAMBA_PORT")
                        .unwrap()
                        .parse()
                        .unwrap(),
                    share: "documentos".into(),
                    user: "nexotest".into(),
                    domain: "WORKGROUP".into(),
                },
                password: PasswordChange::Set("samba-prueba".into()),
            })
            .unwrap();
        assert!(list(&store, profile.id, &[]).is_ok());
        let folder = vec![format!("Prueba {}", Uuid::new_v4())];
        mkdir(&store, profile.id, &folder).unwrap();
        let path = directory.path().join("Archivo á 50%.txt");
        std::fs::write(&path, "Contenido original").unwrap();
        upload(&store, profile.id, folder.clone(), &path, &|_| {}).unwrap();
        std::fs::write(&path, "No debe sobrescribirse").unwrap();
        assert_eq!(
            upload(&store, profile.id, folder.clone(), &path, &|_| {}).unwrap_err(),
            "Ya existe un elemento con ese nombre."
        );
        let entries = list(&store, profile.id, &folder).unwrap();
        assert_eq!(entries[0].name, "Archivo á 50%.txt");
        let mut remote = folder;
        remote.push(entries[0].name.clone());
        let target = directory.path().join("descarga.txt");
        download(&store, profile.id, &remote, &target, &|_| {}).unwrap();
        assert_eq!(
            std::fs::read_to_string(target).unwrap(),
            "Contenido original"
        );
        store.remove(profile.id).unwrap();
    }
}
