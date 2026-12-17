# Nexo PC

Aplicación de escritorio para Fedora y conexiones de red local. Gestiona perfiles SSH, Pi-hole v6, Samba y WireGuard desde una interfaz en español con Tauri, Rust, React y TypeScript.

[Descargar RPM](https://github.com/moder-io/nexo-pc/releases/latest) · [Nexo para Android](https://github.com/moder-io/nexo)

## Instalar y desinstalar

Descarga el RPM para Fedora x86-64 desde la [última versión](https://github.com/moder-io/nexo-pc/releases/latest). Ejecuta `dnf install` desde el directorio de descargas con el nombre del archivo que hayas descargado. Para la versión 1.2.0:

```sh
sudo dnf install ./nexo-pc-1.2.0-1.x86_64.rpm
```

Abre **Nexo PC** desde el menú de aplicaciones de Fedora con tu usuario de escritorio. También puedes ejecutar `nexo-pc` desde una terminal.

```sh
sudo dnf remove nexo-pc
```

DNF conserva los perfiles y el almacén de secretos de tu usuario. Si quieres retirar las credenciales antes de desinstalar, elimina los perfiles desde Inicio con el almacén de secretos desbloqueado.

## Usar Nexo PC

- En **Inicio** puedes guardar, editar, eliminar, comprobar y abrir tus perfiles. Busca por nombre o dirección y filtra por servicio y por el resultado de la última comprobación. Usa **Limpiar filtros** para recuperar la lista completa. Marca los perfiles con la estrella para verlos primero o activa **Solo favoritos**. Los favoritos se guardan en la aplicación de este equipo. Pulsa **Ctrl+N** para crear un perfil desde la interfaz. **Exportar** guarda un JSON con los perfiles y sus últimas comprobaciones, sin las contraseñas ni sus identificadores en el almacén.
- Para **SSH**, introduce un alias de `~/.ssh/config`, un nombre de servidor o una IP. Deja en blanco el usuario y el puerto para que OpenSSH resuelva sus valores habituales. OpenSSH usa `known_hosts`, las claves y el `ssh-agent` disponible en la sesión de escritorio. Si pide confirmar una clave por primera vez, compara su huella con la del servidor por un canal de confianza. **Comprobar** verifica identidad y autenticación mediante claves o agente, sin interacción. Usa **Abrir SSH** para autenticarte con contraseña, introducir una frase de paso o responder a las preguntas de OpenSSH.
- En la terminal puedes mantener varias pestañas abiertas. Si termina la sesión, pulsa **Reconectar** para iniciar otra con el mismo perfil en esa pestaña. **Ctrl+Mayús+C** copia la selección y **Ctrl+Mayús+V** pega en la sesión. Usa **Mayús+Tab** para sacar el foco de la terminal hacia los controles.
- Para **Pi-hole**, introduce el origen del servidor, como `https://pi.hole`, y la contraseña de cuenta o de aplicación. Usa una contraseña de aplicación si tienes 2FA. Con HTTP, la contraseña viaja sin cifrar, así que úsalo en una red local de confianza. La pantalla muestra métricas y actividad DNS, permite pausar o reanudar el bloqueo de todos los clientes y añadir o eliminar reglas de dominio exacto. Los cambios requieren los permisos correspondientes en Pi-hole.
- Para **Samba**, guarda el servidor, el nombre del recurso, el usuario y la contraseña. El dominio es opcional y el puerto predeterminado es 445. Puedes navegar por las carpetas, buscar en ellas, ordenar por nombre, fecha de modificación o tamaño, crear carpetas, subir archivos sin sobrescribir los existentes, descargar y copiar enlaces SMB sin credenciales. Quien reciba un enlace necesita acceso al recurso.
  - Usa **Atrás** y **Adelante** para recuperar la búsqueda y el filtro de cada visita. **Carpeta superior** sube un nivel. El historial conserva hasta 50 visitas mientras mantienes abierto el recurso.
  - Combina la búsqueda por nombre con **Tipo** para ver solo archivos o carpetas. El resumen suma el tamaño de los archivos visibles sin recorrer subcarpetas. **Limpiar filtros** recupera el listado completo.
- Para **WireGuard**, guarda la URL HTTPS y el token del servicio Nexo WireGuard de la Raspberry Pi. Puedes consultar el tráfico, buscar clientes, filtrar por estado y pausar o reanudar su tráfico. Si accedes a la Raspberry por el mismo túnel que quieres pausar, abre la aplicación desde la red local para conservar el acceso.
- El archivo de perfiles se guarda en `${XDG_CONFIG_HOME:-$HOME/.config}/io.moder.nexopc/profiles.json`. Las contraseñas de Pi-hole y Samba y los tokens de WireGuard se guardan mediante Secret Service, por ejemplo, en KWallet o GNOME Keyring con ese servicio habilitado y desbloqueado.

## Certificado HTTPS propio

Al crear o editar un perfil de Pi-hole o WireGuard, abre **Certificado HTTPS propio**. Carga un archivo o pega un único certificado público en formato PEM (hasta 64 KiB). Usa la CA privada que firma el servidor o el certificado del propio servidor si es autofirmado. Verifica su procedencia y evita incluir la clave privada.

Usa una URL HTTPS cuyo nombre o IP figure en el certificado del servidor. Vuelve a introducir la contraseña o el token al cambiar o quitar el certificado, guarda y pulsa **Comprobar**. El certificado se copia al perfil y se incluye en el JSON exportado. Se añade a la confianza de Fedora solo para ese perfil. Para sustituirlo, carga el nuevo PEM. **Quitar certificado** restaura la confianza habitual.

## Preparar el servicio WireGuard

Si ya tienes instalado el servicio Nexo WireGuard para Android, reutiliza su URL HTTPS y su token. Para instalarlo desde este checkout, ejecuta en la Raspberry Pi los siguientes comandos con Python 3, `wireguard-tools` y OpenSSL disponibles:

```sh
sudo useradd --system --user-group --no-create-home --shell /usr/sbin/nologin nexo-wireguard
sudo install -D -m 0755 raspberry/nexo-wireguard.py /usr/local/lib/nexo/nexo-wireguard.py
sudo install -d -m 0750 -o root -g nexo-wireguard /etc/nexo-wireguard
sudo sh -c 'umask 077; test -s /etc/nexo-wireguard/token || openssl rand -hex 32 > /etc/nexo-wireguard/token'
sudo chown root:nexo-wireguard /etc/nexo-wireguard/token
sudo chmod 0640 /etc/nexo-wireguard/token
sudo install -m 0644 raspberry/nexo-wireguard.service /etc/systemd/system/nexo-wireguard.service
sudo systemctl enable --now nexo-wireguard.service
```

La unidad usa `wg0` y escucha en `127.0.0.1:4877`. Si tu interfaz tiene otro nombre, ajusta `ExecStart` en la unidad y recarga systemd. Desde el proxy HTTPS de la Raspberry, dirige el origen de la API a `http://127.0.0.1:4877` con un certificado de confianza para Fedora o para el perfil. Introduce en Nexo PC ese origen y el token de `/etc/nexo-wireguard/token`.

## Arquitectura

```mermaid
flowchart LR
    U["Interfaz · React y TypeScript"] -->|"IPC de Tauri"| R["Aplicación nativa · Rust"]
    R --> S["OpenSSH y PTY"]
    R --> B["SMB · libsmbclient"]
    R --> H["API de Pi-hole y servicio WireGuard"]
    R --> K["Secret Service"]
```

- [`src/`](src/) contiene la interfaz React, la terminal xterm.js y el cliente de comandos Tauri.
- [`src-tauri/`](src-tauri/) implementa el almacenamiento y las integraciones nativas. El adaptador de Samba se compila desde [`native/samba.c`](src-tauri/native/samba.c).
- [`raspberry/`](raspberry/) incluye el servicio Python de WireGuard y su unidad systemd.

## Compilar

Usa Rust estable, Node 22.12 o posterior y npm. Desde un checkout propio en Fedora:

```sh
sudo dnf install gcc gcc-c++ make pkgconf-pkg-config webkit2gtk4.1-devel \
  openssl-devel dbus-devel librsvg2-devel libappindicator-gtk3-devel libxdo-devel libsmbclient-devel \
  curl file rpm-build
npm ci
npm run tauri build -- --bundles rpm -- --locked
```

El RPM se genera en `src-tauri/target/release/bundle/rpm/`. Revisa las [dependencias de Tauri para Linux](https://v2.tauri.app/start/prerequisites/#linux) para otros entornos de compilación.

## Comprobar el proyecto

Con las dependencias instaladas, `make check` reúne en GNU Make la compilación web, el formato de Rust, Clippy y las pruebas de Rust y Python.

El flujo [CI](https://github.com/moder-io/nexo-pc/actions/workflows/ci.yml) ejecuta estas comprobaciones en Linux. El empaquetado RPM se realiza por separado en Fedora.

```sh
npm run build
cargo fmt --manifest-path src-tauri/Cargo.toml --check
cargo clippy --manifest-path src-tauri/Cargo.toml --locked --all-targets -- -D warnings
cargo test --manifest-path src-tauri/Cargo.toml --locked
python3 -m unittest discover -s tests
```

Las pruebas de integración requieren un entorno local. Inicia el simulador con `python3 tests/pihole_mock.py`, configura un alias OpenSSH autorizado hacia un `sshd` de pruebas y usa un servicio de secretos aislado y desbloqueado:

```sh
NEXO_TEST_PIHOLE=http://127.0.0.1:19080 NEXO_TEST_SSH_ALIAS=nexo-local \
  cargo test --manifest-path src-tauri/Cargo.toml --locked -- --ignored --test-threads=1 --skip smoke_signed_samba
```

Para probar Samba, usa un servidor local de pruebas que exija firma SMB, con un recurso de escritura llamado `documentos`, el usuario de prueba `nexotest`, el dominio `WORKGROUP` y la contraseña de prueba `samba-prueba`. La prueba crea una carpeta identificada por UUID y verifica la subida, la descarga y el rechazo de duplicados.

```sh
NEXO_TEST_SAMBA_PORT=19445 cargo test --manifest-path src-tauri/Cargo.toml --locked smoke_signed_samba -- --ignored
```

La ruta `/api/docs` de cada instancia describe su propia versión de la [API de Pi-hole](https://docs.pi-hole.net/api/).

## Licencia

[MIT](LICENSE). El icono, la identidad visual y el servicio para Raspberry Pi proceden de Nexo. La gestión de la PTY está adaptada de Personal Panel. Ambos proyectos de referencia se distribuyen bajo la licencia MIT.
