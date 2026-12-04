# learnt — one entry point for dev, prod and checks.
# Requires: Node 26 (current LTS). Everything outside the iOS app is TypeScript.

SHELL := /bin/bash
DATA_DIR ?= $(CURDIR)/.learnt-data
ARGS ?=

.PHONY: install build test typecheck check dev run clean

install: ## Install the npm workspaces (shared, bridge, host, web)
	npm install

build: ## Bundle the host (host/dist/learnt.mjs) and build the web UI (web/dist)
	npm run build

typecheck: ## TypeScript typecheck for every workspace
	npm run typecheck

test: ## Vitest: protocol fixture, reconciliation, adapters, host, web helpers
	npm test

check: typecheck test build ## Everything CI runs

dev: ## Host (demo tutor, ./.learnt-data) + Vite dev server with hot reload
	npm run build -w host
	@trap 'kill 0' EXIT; \
	  node host/dist/learnt.mjs --dev --data-dir "$(DATA_DIR)" $(ARGS) & \
	  npm run dev -w web

run: build ## Production-style: host serves the built UI on http://127.0.0.1:8765
	node host/dist/learnt.mjs $(ARGS)

clean:
	rm -rf web/dist host/dist
