use super::*;

#[test]
fn validates_exact_domains() {
    assert!(valid_domain("dns.ejemplo.com"));
    assert!(valid_domain("xn--espaol-zwa.com"));
    for value in [
        "*.ejemplo.com",
        "a",
        "foo..com",
        "ejemplo.com/api",
        "-ejemplo.com",
    ] {
        assert!(!valid_domain(value), "dominio inválido: {value}");
    }
}

#[test]
#[ignore = "requiere el servicio simulado de tests/pihole_mock.py"]
fn smoke_pihole_v6() {
    let origin = std::env::var("NEXO_TEST_PIHOLE").unwrap();
    assert!(PiHole::connect(origin.clone(), None, Some("incorrecta")).is_err());
    let service = PiHole::connect(origin, None, Some("clave-simulada")).unwrap();
    let snapshot = service.snapshot().unwrap();
    assert_eq!(
        (snapshot.total, snapshot.blocked, snapshot.gravity),
        (1250, 250, Some(42000))
    );
    for (activity, label) in [
        (Activity::Allowed, "permitido.test"),
        (Activity::Blocked, "bloqueado.test"),
        (Activity::Clients, "equipo.local"),
    ] {
        assert_eq!(service.activity(activity).unwrap()[0].label, label);
    }
    service.set_blocking(false, Some(15)).unwrap();
    let filtering = service.snapshot().unwrap().filtering;
    assert!(matches!(filtering.blocking, BlockingState::Disabled));
    assert_eq!(filtering.timer, Some(900.0));
    service.set_blocking(true, None).unwrap();
    assert!(matches!(
        service.snapshot().unwrap().filtering.blocking,
        BlockingState::Enabled
    ));
    for rule_type in [RuleType::Allow, RuleType::Deny] {
        service
            .edit_domain(rule_type, "Prueba.Test.", false)
            .unwrap();
        assert!(
            service
                .edit_domain(rule_type, "prueba.test", false)
                .is_err()
        );
        assert!(
            service
                .snapshot()
                .unwrap()
                .domains
                .iter()
                .any(|rule| rule.domain == "prueba.test")
        );
        service.edit_domain(rule_type, "prueba.test", true).unwrap();
        assert!(
            !service
                .snapshot()
                .unwrap()
                .domains
                .iter()
                .any(|rule| rule.domain == "prueba.test")
        );
    }
    drop(service);
}
