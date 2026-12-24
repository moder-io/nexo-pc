import runpy
import tempfile
import unittest
from pathlib import Path

service = runpy.run_path(str(Path(__file__).resolve().parents[1] / "raspberry/nexo-wireguard.py"))
WireGuard = service["WireGuard"]
ApiError = service["ApiError"]

PEER = "A" * 43 + "="
OTHER = "B" * 43 + "="
NETWORK = "10.20.0.2/32"


class TestWireGuard(WireGuard):
    def __init__(self, state_file, networks):
        super().__init__("wg0", "/usr/bin/wg", state_file)
        self.networks = networks

    def wg(self, operation, interface, *args):
        if interface != "wg0":
            raise AssertionError(interface)
        if operation == "show" and args == ("allowed-ips",):
            return "\n".join(
                key + "\t" + (", ".join(ips) or "(none)")
                for key, ips in self.networks.items()
            )
        if operation == "show":
            return ""
        if operation == "set" and args[0] == "peer" and args[2] == "allowed-ips":
            self.networks[args[1]] = args[3].split(",") if args[3] else []
            return ""
        raise AssertionError((operation, args))


class WireGuardTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.state = Path(directory.name) / "paused.json"
        self.networks = {PEER: [NETWORK]}
        self.wireguard = TestWireGuard(self.state, self.networks)

    def test_pause_and_resume_across_service_restart(self):
        self.wireguard.change(PEER, True)
        self.wireguard.change(PEER, True)
        self.assertEqual(self.networks[PEER], [])
        restarted = TestWireGuard(self.state, self.networks)
        peer = restarted.status()["peers"][0]
        self.assertTrue(peer["paused"])
        self.assertEqual(peer["allowedIps"], [NETWORK])

        restarted.change(PEER, False)
        restarted.change(PEER, False)
        self.assertEqual(self.networks[PEER], [NETWORK])
        self.assertEqual(restarted.read_state(), {})

    def test_resume_preserves_saved_network_if_assigned_to_another_peer(self):
        self.wireguard.change(PEER, True)
        self.networks[OTHER] = [NETWORK]
        with self.assertRaises(ApiError) as error:
            self.wireguard.change(PEER, False)
        self.assertEqual(error.exception.code, 409)
        self.assertEqual(self.wireguard.read_state(), {PEER: [NETWORK]})
        self.assertEqual(self.networks[OTHER], [NETWORK])

    def test_invalid_state_is_preserved_without_changing_peers(self):
        for raw in ('null', '[]', '{"bad": ["10.0.0.1/32"]}', '{"%s": []}' % PEER,
                    '{"%s": [123]}' % PEER,
                    '{"%s": ["not-a-network"]}' % PEER):
            with self.subTest(raw=raw):
                self.state.write_text(raw)
                for operation in (self.wireguard.status, lambda: self.wireguard.change(PEER, True)):
                    with self.assertRaises(ApiError) as error:
                        operation()
                    self.assertEqual(error.exception.code, 503)
                self.assertEqual(self.state.read_text(), raw)
                self.assertEqual(self.networks, {PEER: [NETWORK]})

    def test_resume_detects_equivalent_ipv6_network(self):
        self.networks[PEER] = ["2001:db8::/64"]
        self.wireguard.change(PEER, True)
        self.networks[OTHER] = ["2001:0db8:0:0::/64"]
        with self.assertRaises(ApiError) as error:
            self.wireguard.change(PEER, False)
        self.assertEqual(error.exception.code, 409)
        self.assertEqual(self.networks[PEER], [])
