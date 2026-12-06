# Nexo PC

Aplicación de escritorio para Fedora y conexiones de red local. Gestiona perfiles SSH y Pi-hole v6 desde una interfaz en español con Tauri, Rust, React y TypeScript.

## Instalar y desinstalar

Desde la raíz del repositorio, instala el RPM generado para x86-64:

```sh
sudo dnf install './src-tauri/target/release/bundle/rpm/Nexo PC-0.1.0-1.x86_64.rpm'
```

Abre **Nexo PC** desde el menú de aplicaciones de Fedora con tu usuario de escritorio. También puedes ejecutar `nexo-pc` desde una terminal.

```sh
sudo dnf remove nexo-pc
```

DNF conserva los perfiles y el almacén de secretos de tu usuario. Si quieres retirar las credenciales de Pi-hole antes de desinstalar, elimina los perfiles desde Inicio con el almacén de secretos desbloqueado.

## Usar Nexo PC

- En **Inicio** puedes guardar, editar, eliminar, comprobar y abrir tus perfiles. Pulsa **Ctrl+N** para crear un perfil desde la interfaz. **Exportar** guarda un JSON con los perfiles y sus últimas comprobaciones, sin las contraseñas ni sus identificadores en el almacén.
- Para **SSH**, introduce un alias de `~/.ssh/config`, un nombre de servidor o una IP. Deja en blanco el usuario y el puerto para que OpenSSH resuelva sus valores habituales. OpenSSH usa `known_hosts`, las claves y el `ssh-agent` disponible en la sesión de escritorio. Si pide confirmar una clave por primera vez, compara su huella con la del servidor por un canal de confianza. **Comprobar** verifica identidad y autenticación mediante claves o agente, sin interacción. Usa **Abrir SSH** para autenticarte con contraseña, introducir una frase de paso o responder a las preguntas de OpenSSH.
- En la terminal puedes mantener varias pestañas abiertas. **Ctrl+Mayús+C** copia la selección y **Ctrl+Mayús+V** pega en la sesión. Usa **Mayús+Tab** para sacar el foco de la terminal hacia los controles.
- Para **Pi-hole**, introduce el origen del servidor, como `https://pi.hole`, y la contraseña de cuenta o de aplicación. Usa una contraseña de aplicación si tienes 2FA. HTTPS requiere un certificado de confianza para Fedora. Con HTTP, la contraseña viaja sin cifrar, así que úsalo en una red local de confianza. La pantalla muestra métricas y actividad DNS, permite pausar o reanudar el bloqueo de todos los clientes y añadir o eliminar reglas de dominio exacto. Los cambios requieren los permisos correspondientes en Pi-hole.
- El archivo de perfiles se guarda en `${XDG_CONFIG_HOME:-$HOME/.config}/io.moder.nexopc/profiles.json`. Las contraseñas de Pi-hole se guardan mediante Secret Service, por ejemplo, en KWallet o GNOME Keyring con ese servicio habilitado y desbloqueado.

## Compilar

Usa Rust estable, Node 22.12 o posterior y npm. Desde un checkout propio en Fedora:

```sh
sudo dnf install gcc gcc-c++ make pkgconf-pkg-config webkit2gtk4.1-devel \
  openssl-devel librsvg2-devel libappindicator-gtk3-devel libxdo-devel \
  curl file rpm-build
npm ci
npm run tauri build -- --bundles rpm -- --locked
```

El RPM se genera en `src-tauri/target/release/bundle/rpm/`. Revisa las [dependencias de Tauri para Linux](https://v2.tauri.app/start/prerequisites/#linux) para otros entornos de compilación.

## Comprobar el proyecto

```sh
npm run build
cargo fmt --manifest-path src-tauri/Cargo.toml --check
cargo clippy --manifest-path src-tauri/Cargo.toml --locked --all-targets -- -D warnings
cargo test --manifest-path src-tauri/Cargo.toml --locked
```

Las pruebas de integración requieren un entorno local. Inicia el simulador con `python3 tests/pihole_mock.py`, configura un alias OpenSSH autorizado hacia un `sshd` de pruebas y usa un servicio de secretos aislado y desbloqueado:

```sh
NEXO_TEST_PIHOLE=http://127.0.0.1:19080 NEXO_TEST_SSH_ALIAS=nexo-local \
  cargo test --manifest-path src-tauri/Cargo.toml --locked -- --ignored --test-threads=1
```

La ruta `/api/docs` de cada instancia describe su propia versión de la [API de Pi-hole](https://docs.pi-hole.net/api/).

## Licencia

[MIT](LICENSE). El icono y la identidad visual proceden de Nexo. La gestión de la PTY está adaptada de Personal Panel. Ambos proyectos de referencia se distribuyen bajo la licencia MIT.
