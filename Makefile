.PHONY: check check-web check-native
check: check-web
	$(MAKE) check-native

check-web:
	node --experimental-strip-types --test tests/handshake.test.mjs
	npm run build

check-native:
	cargo fmt --manifest-path src-tauri/Cargo.toml --check
	cargo clippy --manifest-path src-tauri/Cargo.toml --locked --all-targets -- -D warnings
	cargo test --manifest-path src-tauri/Cargo.toml --locked
	python3 -m unittest discover -s tests
