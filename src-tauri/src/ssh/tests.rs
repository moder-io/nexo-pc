use super::*;
use std::sync::mpsc::{self, Receiver};

#[test]
fn keeps_ssh_alias_and_optional_settings() {
    let profile = Connection::Ssh {
        host: "laboratorio".to_owned(),
        user: None,
        port: None,
    };
    assert_eq!(
        arguments(&profile, true).unwrap(),
        ["-tt", "--", "laboratorio"]
    );
    let profile = Connection::Ssh {
        host: "::1".to_owned(),
        user: Some("nexo".to_owned()),
        port: Some(2222),
    };
    assert_eq!(
        arguments(&profile, true).unwrap(),
        ["-tt", "-l", "nexo", "-p", "2222", "--", "::1"]
    );
}

fn wait_output(events: &Receiver<Event>, needle: &str) {
    let start = std::time::Instant::now();
    let mut buffer = Vec::new();
    while let Some(remaining) = Duration::from_secs(10).checked_sub(start.elapsed()) {
        match events.recv_timeout(remaining) {
            Ok(Event::Output { data }) => {
                buffer.extend(STANDARD.decode(data).unwrap());
                if String::from_utf8_lossy(&buffer).contains(needle) {
                    return;
                }
            }
            event => panic!(
                "Se esperaba {needle:?}, llegó {} tras recibir {:?}",
                match event {
                    Ok(Event::End { .. }) => "el cierre de OpenSSH".to_owned(),
                    Err(error) => error.to_string(),
                    _ => unreachable!(),
                },
                String::from_utf8_lossy(&buffer)
            ),
        }
    }
    panic!("No se recibió {needle:?}");
}

#[test]
#[ignore = "requiere un alias OpenSSH hacia un sshd local de prueba"]
fn smoke_ssh_pty() {
    let profile = Connection::Ssh {
        host: std::env::var("NEXO_TEST_SSH_ALIAS").unwrap(),
        user: None,
        port: None,
    };
    check(&profile).unwrap();
    let terminals = Arc::new(Terminals::default());
    let (a_sender, a) = mpsc::channel();
    let (b_sender, b) = mpsc::channel();
    let first = terminals
        .open(&profile, 80, 24, move |event| a_sender.send(event).is_ok())
        .unwrap();
    let second = terminals
        .open(&profile, 80, 24, move |event| b_sender.send(event).is_ok())
        .unwrap();
    terminals
        .input(first, "printf 'nexo-%s\\n' primero\n")
        .unwrap();
    terminals
        .input(second, "printf 'nexo-%s\\n' segundo\n")
        .unwrap();
    wait_output(&a, "nexo-primero");
    wait_output(&b, "nexo-segundo");
    terminals.resize(first, 111, 32).unwrap();
    terminals.input(first, "sleep 0.2; stty size\n").unwrap();
    wait_output(&a, "32 111");
    terminals.close(second).unwrap();
    assert!(terminals.input(second, "echo cerrado\n").is_err());
    terminals.input(first, "exit\n").unwrap();
    loop {
        if let Event::End { .. } = a.recv_timeout(Duration::from_secs(10)).unwrap() {
            break;
        }
    }
    assert!(terminals.resize(first, 100, 25).is_err());
}
