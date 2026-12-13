mod https;
mod pihole;
mod profiles;
mod samba;
mod ssh;
mod wireguard;

use pihole::{Activity, ActivityRow, PiHole, RuleType, Snapshot};
use profiles::{Connection, Profile, ProfileInput, Result, Store, write_json};
use std::sync::{Arc, Mutex};
use tauri::{Manager, State, ipc::Channel};
use tauri_plugin_dialog::DialogExt;
use uuid::Uuid;

type Profiles = Arc<Store>;
type Terminals = Arc<ssh::Terminals>;

#[derive(Default)]
struct PiHoleLock(Mutex<()>);

async fn blocking<T: Send + 'static>(
    task: impl FnOnce() -> Result<T> + Send + 'static,
) -> Result<T> {
    tauri::async_runtime::spawn_blocking(task)
        .await
        .map_err(|_| "La operación se interrumpió.")?
}

#[tauri::command]
async fn profiles_list(store: State<'_, Profiles>) -> Result<Vec<Profile>> {
    let store = Arc::clone(&store);
    blocking(move || store.list()).await
}

#[tauri::command]
async fn profile_save(store: State<'_, Profiles>, input: ProfileInput) -> Result<Profile> {
    let store = Arc::clone(&store);
    blocking(move || store.save(input)).await
}

#[tauri::command]
async fn profile_delete(store: State<'_, Profiles>, id: Uuid) -> Result<()> {
    let store = Arc::clone(&store);
    blocking(move || store.remove(id)).await
}

#[tauri::command]
async fn profiles_export(app: tauri::AppHandle, store: State<'_, Profiles>) -> Result<bool> {
    let store = Arc::clone(&store);
    blocking(move || {
        let profiles = store.list()?;
        let export = serde_json::json!({ "version": 1, "profiles": profiles });
        let Some(file) = app
            .dialog()
            .file()
            .set_title("Exportar perfiles de Nexo PC")
            .set_file_name("nexo-pc-perfiles.json")
            .add_filter("JSON", &["json"])
            .blocking_save_file()
        else {
            return Ok(false);
        };
        let path = file
            .into_path()
            .map_err(|_| "Elige un archivo local para la exportación.")?;
        write_json(&path, &export).map_err(|_| "No se pudo escribir el archivo exportado.")?;
        Ok(true)
    })
    .await
}

fn read_pihole(store: &Store, id: Uuid) -> Result<PiHole> {
    let (connection, password) = store.credentials(id)?;
    let Connection::Pihole {
        origin,
        certificate,
    } = connection
    else {
        return Err("El perfil no es de Pi-hole.".into());
    };
    PiHole::connect(
        origin,
        certificate.as_deref(),
        password.as_ref().map(|value| value.as_str()),
    )
}

fn check_pihole(store: &Store, id: Uuid, revision: Uuid) -> Result<Snapshot> {
    let outcome = read_pihole(store, id).and_then(|service| service.snapshot());
    store.record(id, revision, &outcome, "Pi-hole respondió correctamente")?;
    outcome
}

#[tauri::command]
async fn profile_check(app: tauri::AppHandle, store: State<'_, Profiles>, id: Uuid) -> Result<()> {
    let store = Arc::clone(&store);
    blocking(move || {
        let (profile, revision) = store.get(id)?;
        match profile.connection {
            Connection::Ssh { .. } => {
                let outcome = ssh::check(&profile.connection);
                store.record(
                    id,
                    revision,
                    &outcome,
                    "OpenSSH verificó la identidad y autenticó la conexión",
                )?;
                outcome
            }
            Connection::Pihole { .. } => {
                let state = app.state::<PiHoleLock>();
                let _gate = state.0.lock().map_err(|_| "Pi-hole está ocupado.")?;
                check_pihole(&store, id, revision).map(|_| ())
            }
            Connection::Samba { .. } => check_samba(&store, id, revision, &[]).map(|_| ()),
            Connection::Wireguard { .. } => check_wireguard(&store, id, revision).map(|_| ()),
        }
    })
    .await
}

#[tauri::command]
async fn ssh_open(
    store: State<'_, Profiles>,
    terminals: State<'_, Terminals>,
    id: Uuid,
    cols: u16,
    rows: u16,
    output: Channel<ssh::Event>,
) -> Result<Uuid> {
    let store = Arc::clone(&store);
    let terminals = Arc::clone(&terminals);
    blocking(move || {
        let (profile, _) = store.get(id)?;
        terminals.open(&profile.connection, cols, rows, move |event| {
            output.send(event).is_ok()
        })
    })
    .await
}

#[tauri::command]
async fn ssh_input(terminals: State<'_, Terminals>, session: Uuid, data: String) -> Result<()> {
    let terminals = Arc::clone(&terminals);
    blocking(move || terminals.input(session, &data)).await
}

#[tauri::command]
fn ssh_resize(terminals: State<'_, Terminals>, session: Uuid, cols: u16, rows: u16) -> Result<()> {
    terminals.resize(session, cols, rows)
}

#[tauri::command]
async fn ssh_close(terminals: State<'_, Terminals>, session: Uuid) -> Result<()> {
    let terminals = Arc::clone(&terminals);
    blocking(move || terminals.close(session)).await
}

#[tauri::command]
async fn pihole_snapshot(
    app: tauri::AppHandle,
    store: State<'_, Profiles>,
    id: Uuid,
) -> Result<Snapshot> {
    let store = Arc::clone(&store);
    blocking(move || {
        let state = app.state::<PiHoleLock>();
        let _gate = state.0.lock().map_err(|_| "Pi-hole está ocupado.")?;
        let (_, revision) = store.get(id)?;
        check_pihole(&store, id, revision)
    })
    .await
}

#[tauri::command]
async fn pihole_activity(
    app: tauri::AppHandle,
    store: State<'_, Profiles>,
    id: Uuid,
    activity: Activity,
) -> Result<Vec<ActivityRow>> {
    let store = Arc::clone(&store);
    blocking(move || {
        let state = app.state::<PiHoleLock>();
        let _gate = state.0.lock().map_err(|_| "Pi-hole está ocupado.")?;
        read_pihole(&store, id)?.activity(activity)
    })
    .await
}

#[tauri::command]
async fn pihole_blocking(
    app: tauri::AppHandle,
    store: State<'_, Profiles>,
    id: Uuid,
    enabled: bool,
    minutes: Option<u16>,
) -> Result<()> {
    let store = Arc::clone(&store);
    blocking(move || {
        let state = app.state::<PiHoleLock>();
        let _gate = state.0.lock().map_err(|_| "Pi-hole está ocupado.")?;
        read_pihole(&store, id)?.set_blocking(enabled, minutes)
    })
    .await
}

#[tauri::command]
async fn pihole_domain(
    app: tauri::AppHandle,
    store: State<'_, Profiles>,
    id: Uuid,
    rule_type: RuleType,
    domain: String,
    remove: bool,
) -> Result<()> {
    let store = Arc::clone(&store);
    blocking(move || {
        let state = app.state::<PiHoleLock>();
        let _gate = state.0.lock().map_err(|_| "Pi-hole está ocupado.")?;
        read_pihole(&store, id)?.edit_domain(rule_type, &domain, remove)
    })
    .await
}

fn check_samba(
    store: &Store,
    id: Uuid,
    revision: Uuid,
    path: &[String],
) -> Result<Vec<samba::Entry>> {
    let outcome = samba::list(store, id, path);
    if path.is_empty() {
        store.record(id, revision, &outcome, "Samba abrió el recurso compartido")?;
    }
    outcome
}

#[tauri::command]
async fn samba_list(
    store: State<'_, Profiles>,
    id: Uuid,
    path: Vec<String>,
) -> Result<Vec<samba::Entry>> {
    let store = Arc::clone(&store);
    blocking(move || {
        let (_, revision) = store.get(id)?;
        check_samba(&store, id, revision, &path)
    })
    .await
}

#[tauri::command]
async fn samba_mkdir(
    store: State<'_, Profiles>,
    id: Uuid,
    mut path: Vec<String>,
    name: String,
) -> Result<()> {
    let store = Arc::clone(&store);
    path.push(name);
    blocking(move || samba::mkdir(&store, id, &path)).await
}

#[tauri::command]
async fn samba_upload(
    app: tauri::AppHandle,
    store: State<'_, Profiles>,
    id: Uuid,
    path: Vec<String>,
    progress: Channel<u64>,
) -> Result<bool> {
    let store = Arc::clone(&store);
    blocking(move || {
        let Some(file) = app
            .dialog()
            .file()
            .set_title("Seleccionar archivo para Samba")
            .blocking_pick_file()
        else {
            return Ok(false);
        };
        let local = file
            .into_path()
            .map_err(|_| "Elige un archivo local para subir.")?;
        samba::upload(&store, id, path, &local, &|bytes| {
            let _ = progress.send(bytes);
        })?;
        Ok(true)
    })
    .await
}

#[tauri::command]
async fn samba_download(
    app: tauri::AppHandle,
    store: State<'_, Profiles>,
    id: Uuid,
    path: Vec<String>,
    progress: Channel<u64>,
) -> Result<bool> {
    let store = Arc::clone(&store);
    blocking(move || {
        let name = path
            .last()
            .filter(|name| profiles::valid_smb_name(name))
            .ok_or("Selecciona un archivo Samba válido.")?;
        let Some(file) = app
            .dialog()
            .file()
            .set_title("Guardar archivo de Samba")
            .set_file_name(name)
            .blocking_save_file()
        else {
            return Ok(false);
        };
        let local = file.into_path().map_err(|_| "Elige una ubicación local.")?;
        samba::download(&store, id, &path, &local, &|bytes| {
            let _ = progress.send(bytes);
        })?;
        Ok(true)
    })
    .await
}

#[tauri::command]
async fn samba_link(store: State<'_, Profiles>, id: Uuid, path: Vec<String>) -> Result<String> {
    let store = Arc::clone(&store);
    blocking(move || {
        let (profile, _) = store.get(id)?;
        samba::link(&profile.connection, &path)
    })
    .await
}

fn check_wireguard(store: &Store, id: Uuid, revision: Uuid) -> Result<wireguard::Snapshot> {
    let outcome = wireguard::snapshot(store, id);
    store.record(id, revision, &outcome, "WireGuard respondió correctamente")?;
    outcome
}

#[tauri::command]
async fn wireguard_snapshot(store: State<'_, Profiles>, id: Uuid) -> Result<wireguard::Snapshot> {
    let store = Arc::clone(&store);
    blocking(move || {
        let (_, revision) = store.get(id)?;
        check_wireguard(&store, id, revision)
    })
    .await
}

#[tauri::command]
async fn wireguard_pause(
    store: State<'_, Profiles>,
    id: Uuid,
    key: String,
    paused: bool,
) -> Result<()> {
    let store = Arc::clone(&store);
    blocking(move || wireguard::set_paused(&store, id, &key, paused)).await
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_dialog::init())
        .manage(Terminals::default())
        .manage(PiHoleLock::default())
        .setup(|app| {
            let path = app.path().app_config_dir()?.join("profiles.json");
            // Keep the UI available if the profile file failed to load so it can report the error.
            let store = Arc::new(Store::open(path));
            app.manage(Arc::clone(&store));
            tauri::async_runtime::spawn_blocking(move || store.cleanup());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            profiles_list,
            profile_save,
            profile_delete,
            profiles_export,
            profile_check,
            ssh_open,
            ssh_input,
            ssh_resize,
            ssh_close,
            pihole_snapshot,
            pihole_activity,
            pihole_blocking,
            pihole_domain,
            samba_list,
            samba_mkdir,
            samba_upload,
            samba_download,
            samba_link,
            wireguard_snapshot,
            wireguard_pause,
        ])
        .build(tauri::generate_context!())
        .expect("No se pudo iniciar Nexo PC")
        .run(|app, event| {
            if matches!(event, tauri::RunEvent::Exit) {
                app.state::<Terminals>().close_all();
            }
        });
}
