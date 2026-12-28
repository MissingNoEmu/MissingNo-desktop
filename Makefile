.PHONY: all run test release clean

all: run

run:
	cargo tauri dev

test:
	cargo test

release:
	cargo tauri build

clean:
	cargo clean
