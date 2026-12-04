# learnt — one entry point for dev, prod and checks.
# Requires: Node >= 22, uv (https://docs.astral.sh/uv/). uv fetches Python 3.12 itself.

SHELL := /bin/bash
UV ?= uv
DATA_DIR ?= $(CURDIR)/.learnt-data
ARGS ?=

.PHONY: install build test test-py test-js typecheck check dev run clean

install: ## Install JS workspaces and the Python host environment
	npm install
	cd host && $(UV) sync

build: ## Bundle the bridge and build the web UI (web/dist)
	npm run build

typecheck: ## TypeScript typecheck for shared, bridge and web
	npm run typecheck

test-js: ## Vitest: protocol fixture, reconciliation, bridge, web helpers
	npm test

test-py: ## Pytest for the host (real-bridge tests need `make build` first)
	cd host && $(UV) run pytest

test: test-js test-py

check: typecheck build test ## Everything CI runs

dev: ## Host (demo tutor, ./.learnt-data) + Vite dev server with hot reload
	npm run build -w bridge
	@trap 'kill 0' EXIT; \
	  (cd host && $(UV) run learnt --dev --data-dir "$(DATA_DIR)" $(ARGS)) & \
	  npm run dev -w web

run: build ## Production-style: host serves the built UI on http://127.0.0.1:8765
	cd host && $(UV) run learnt $(ARGS)

clean:
	rm -rf web/dist bridge/dist host/.pytest_cache
