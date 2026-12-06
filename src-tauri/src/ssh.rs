use crate::profiles::{Connection, Result};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use portable_pty::{Child, CommandBuilder, MasterPty, PtySize, native_pty_system};
use std::{
    collections::HashMap,
    io::{Read, Write},
    os::unix::process::CommandExt,
    process::{Command, Stdio},
    sync::{Arc, Mutex},
    thread,
    time::Duration,
};
use uuid::Uuid;
use wait_timeout::ChildExt;

const SSH: &str = "/usr/bin/ssh";

fn arguments(connection: &Connection, interactive: bool) -> Result<Vec<String>> {
    let Connection::Ssh { host, user, port } = connection else {
        return Err("El perfil no es de SSH.".into());
    };
    let mut args = if interactive {
        vec!["-tt".into()]
    } else {
        [
            "-T",
            "-oBatchMode=yes",
            "-oConnectTimeout=6",
            "-oClearAllForwardings=yes",
            "-oPermitLocalCommand=no",
            "-oRemoteCommand=none",
            "-oControlPath=none",
        ]
        .into_iter()
        .map(str::to_owned)
        .collect()
    };
    if let Some(user) = user {
        args.extend(["-l".into(), user.clone()]);
    }
    if let Some(port) = port {
        args.extend(["-p".into(), port.to_string()]);
    }
    args.extend(["--".into(), host.clone()]);
    if !interactive {
        args.push("true".into());
    }
    Ok(args)
}

pub fn check(connection: &Connection) -> Result<()> {
    let mut child = Command::new(SSH)
        .args(arguments(connection, false)?)
        .env("SSH_ASKPASS_REQUIRE", "never")
        .process_group(0)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| "No se pudo ejecutar OpenSSH.")?;
    match child.wait_timeout(Duration::from_secs(10)) {
        Ok(Some(status)) if status.success() => Ok(()),
        Ok(Some(_)) => Err("OpenSSH no pudo comprobar la conexión. Abre la terminal para ver el detalle o confirmar la identidad del servidor.".into()),
        _ => {
            signal_group(child.id() as i32, libc::SIGKILL);
            let _ = child.wait();
            Err("La comprobación SSH superó el tiempo de espera.".into())
        }
    }
}

type Input = Arc<Mutex<Box<dyn Write + Send>>>;

struct Session {
    child: Box<dyn Child + Send + Sync>,
    master: Box<dyn MasterPty + Send>,
    input: Input,
}

impl Drop for Session {
    fn drop(&mut self) {
        if let Some(group) = self
            .master
            .process_group_leader()
            .filter(|group| *group > 1)
        {
            signal_group(group, libc::SIGHUP);
        }
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn signal_group(group: i32, signal: i32) {
    // OpenSSH and its local helpers own this process group.
    unsafe { libc::killpg(group, signal) };
}

#[derive(Default)]
pub struct Terminals {
    sessions: Mutex<HashMap<Uuid, Session>>,
}

#[derive(serde::Serialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum Event {
    Output { data: String },
    End { code: Option<u32> },
}

fn size(cols: u16, rows: u16) -> Result<PtySize> {
    if !(2..=500).contains(&cols) || !(2..=300).contains(&rows) {
        return Err("Dimensiones de terminal fuera de rango.".into());
    }
    Ok(PtySize {
        rows,
        cols,
        pixel_width: 0,
        pixel_height: 0,
    })
}

impl Terminals {
    fn lock(&self) -> Result<std::sync::MutexGuard<'_, HashMap<Uuid, Session>>> {
        self.sessions
            .lock()
            .map_err(|_| "No se pudo acceder a las sesiones SSH.".into())
    }

    pub fn open(
        self: &Arc<Self>,
        connection: &Connection,
        cols: u16,
        rows: u16,
        send: impl Fn(Event) -> bool + Send + 'static,
    ) -> Result<Uuid> {
        let arguments = arguments(connection, true)?;
        let mut sessions = self.lock()?;
        if sessions.len() >= 12 {
            return Err(
                "Cierra una sesión antes de abrir otra. El límite es de 12 sesiones simultáneas."
                    .into(),
            );
        }
        let pair = native_pty_system()
            .openpty(size(cols, rows)?)
            .map_err(|_| "No se pudo abrir la pseudoterminal.")?;
        let mut command = CommandBuilder::new(SSH);
        command.args(arguments);
        command.env("TERM", "xterm-256color");
        command.env("SSH_ASKPASS_REQUIRE", "never");
        if let Some(home) = std::env::var_os("HOME") {
            command.cwd(home);
        }
        let mut reader = pair
            .master
            .try_clone_reader()
            .map_err(|_| "No se pudo leer la pseudoterminal.")?;
        let input =
            Arc::new(Mutex::new(pair.master.take_writer().map_err(
                |_| "No se pudo abrir la entrada de la pseudoterminal.",
            )?));
        let child = pair
            .slave
            .spawn_command(command)
            .map_err(|_| "No se pudo ejecutar OpenSSH.")?;
        drop(pair.slave);
        let id = Uuid::new_v4();
        sessions.insert(
            id,
            Session {
                child,
                master: pair.master,
                input,
            },
        );
        drop(sessions);

        let terminals = Arc::downgrade(self);
        thread::spawn(move || {
            let mut buffer = [0; 8192];
            loop {
                match reader.read(&mut buffer) {
                    Ok(0) => break,
                    Ok(length) => {
                        if !send(Event::Output {
                            data: STANDARD.encode(&buffer[..length]),
                        }) {
                            break;
                        }
                    }
                    Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
                    Err(_) => break,
                }
            }
            let code = terminals.upgrade().and_then(|terminals| {
                let mut session = terminals.lock().ok()?.remove(&id)?;
                session
                    .child
                    .try_wait()
                    .ok()?
                    .map(|status| status.exit_code())
            });
            send(Event::End { code });
        });
        Ok(id)
    }

    pub fn input(&self, id: Uuid, data: &str) -> Result<()> {
        if data.len() > 262_144 {
            return Err("La entrada supera el límite de 256 KiB.".into());
        }
        let input = self
            .lock()?
            .get(&id)
            .map(|terminal| Arc::clone(&terminal.input))
            .ok_or("La sesión SSH se ha cerrado.")?;
        input
            .lock()
            .map_err(|_| "La entrada de la terminal está ocupada.")?
            .write_all(data.as_bytes())
            .map_err(|_| "No se pudo escribir en la terminal.".into())
    }

    pub fn resize(&self, id: Uuid, cols: u16, rows: u16) -> Result<()> {
        self.lock()?
            .get(&id)
            .ok_or("La sesión SSH se ha cerrado.")?
            .master
            .resize(size(cols, rows)?)
            .map_err(|_| "No se pudo redimensionar la terminal.".into())
    }

    pub fn close(&self, id: Uuid) -> Result<()> {
        let session = self.lock()?.remove(&id);
        drop(session);
        Ok(())
    }

    pub fn close_all(&self) {
        if let Ok(mut sessions) = self.lock() {
            let removed = std::mem::take(&mut *sessions);
            drop(sessions);
            drop(removed);
        }
    }
}

#[cfg(test)]
mod tests;
