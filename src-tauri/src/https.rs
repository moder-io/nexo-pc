use crate::profiles::Result;
use openssl::x509::X509;
use reqwest::{Certificate, blocking::Client};
use std::time::Duration;

fn certificate(origin: &str, pem: &str) -> Result<Certificate> {
    if !origin.starts_with("https://") {
        return Err("Para usar un certificado, introduce una URL HTTPS.".into());
    }
    const INVALID: &str = "Introduce un único certificado público PEM válido, sin clave privada.";
    if pem.len() > 64 * 1024 {
        return Err("El certificado supera los 64 KiB.".into());
    }
    let cert = X509::from_pem(pem.as_bytes()).map_err(|_| INVALID)?;
    // OpenSSL acepta datos adicionales. Impide guardar claves u otros bloques en el perfil.
    let canonical = String::from_utf8(cert.to_pem().map_err(|_| INVALID)?).map_err(|_| INVALID)?;
    let compact = |text: &str| text.split_ascii_whitespace().collect::<String>();
    if compact(pem) != compact(&canonical) {
        return Err(INVALID.into());
    }
    Certificate::from_pem(canonical.as_bytes()).map_err(|_| INVALID.into())
}

pub fn validate(origin: &str, pem: Option<String>) -> Result<Option<String>> {
    if let Some(value) = &pem {
        certificate(origin, value)?;
    }
    Ok(pem)
}

pub fn client(origin: &str, pem: Option<&str>, https_only: bool) -> Result<Client> {
    let mut builder = Client::builder()
        .connect_timeout(Duration::from_secs(4))
        .timeout(Duration::from_secs(8))
        .redirect(reqwest::redirect::Policy::none())
        .no_proxy()
        .https_only(https_only || pem.is_some());
    if let Some(value) = pem {
        builder = builder.add_root_certificate(certificate(origin, value)?);
    }
    builder
        .build()
        .map_err(|_| "No se pudo iniciar el cliente HTTP.".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use openssl::ssl::{SslAcceptor, SslFiletype, SslMethod};
    use std::{
        fs,
        io::{Read, Write},
        net::TcpListener,
        process::Command,
        thread,
    };

    #[test]
    fn trusts_only_the_selected_certificate_and_checks_the_host() {
        let dir = tempfile::tempdir().unwrap();
        let generate = |name: &str, san: &str| {
            let path = dir.path().join(name);
            let output = Command::new("openssl")
                .args([
                    "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj",
                    "/CN=test", "-addext", san, "-keyout",
                ])
                .arg(path.with_extension("key"))
                .arg("-out")
                .arg(&path)
                .output()
                .unwrap();
            assert!(output.status.success());
            fs::read_to_string(path).unwrap()
        };
        let pem = generate("server", "subjectAltName=IP:127.0.0.1");
        let other = generate("other", "subjectAltName=DNS:other.test");
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let origin = format!("https://{}", listener.local_addr().unwrap());
        let key = fs::read_to_string(dir.path().join("server.key")).unwrap();
        for invalid in [
            format!("{pem}{key}"),
            format!("{pem}{other}"),
            "basura".into(),
        ] {
            assert!(certificate(&origin, &invalid).is_err());
        }
        assert!(certificate("http://localhost", &pem).is_err());

        let mut builder = SslAcceptor::mozilla_intermediate(SslMethod::tls()).unwrap();
        builder
            .set_private_key_file(dir.path().join("server.key"), SslFiletype::PEM)
            .unwrap();
        builder
            .set_certificate_file(dir.path().join("server"), SslFiletype::PEM)
            .unwrap();
        let server = builder.build();
        let handle = thread::spawn(move || {
            for stream in listener.incoming().take(4) {
                if let Ok(mut tls) = server.accept(stream.unwrap()) {
                    let mut buf = [0; 2048];
                    if tls.read(&mut buf).is_ok() {
                        let _ = tls.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n");
                    }
                }
            }
        });
        let request = |url: &str, cert| client(url, cert, true).unwrap().get(url).send();
        assert!(request(&origin, Some(&pem)).unwrap().status().is_success());
        assert!(request(&origin, None).is_err());
        assert!(request(&origin, Some(&other)).is_err());
        assert!(request(&origin.replace("127.0.0.1", "localhost"), Some(&pem)).is_err());
        handle.join().unwrap();
    }
}
