# learnt — one entry point for dev, prod and checks.
# Requires: Node 26 (current LTS). Everything outside the iOS app is TypeScript.

SHELL := /bin/bash
DATA_DIR ?= $(CURDIR)/.learnt-data
ARGS ?=

.PHONY: install build test typecheck check dev run clean mac-install mac mac-typecheck run-mac ios-project ios-test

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

# ---------------------------------------------------------------- native Mac client (macOS only)
# Not part of `make check`: a clean Release build takes about five minutes. CI runs it in its own job.

MAC_APP ?= $(HOME)/Library/Developer/Xcode/DerivedData/learnt-macos/Build/Products/Release/learnt.app

# Ruby 3.3 (macos/.ruby-version) with the gems locked in macos/Gemfile.lock: Podfile.lock's checksums depend on them.
MAC_RUBY_BIN ?= $(shell brew --prefix ruby@3.3 2>/dev/null)/bin

mac-install: ## Install the Mac client's npm deps (it pins its own React), its locked gems and CocoaPods
	cd macos && npm ci
	cd macos && PATH="$(MAC_RUBY_BIN):$$PATH" bundle install
	cd macos/macos && LANG=en_US.UTF-8 PATH="$(MAC_RUBY_BIN):$$PATH" bundle exec pod install --deployment

mac-typecheck: ## Typecheck the Mac client (with the shared code it bundles)
	cd macos && npx tsc -p tsconfig.json

mac: ## Build the Mac client (Release, JS bundled in) into Xcode DerivedData
	scripts/build-mac.sh Release

run-mac: build ## Host plus the browser and the Mac window, both signed in, on one library
	node host/dist/learnt.mjs --mac-app "$(MAC_APP)" $(ARGS)

clean:
	rm -rf web/dist host/dist

# ---------------------------------------------------------------- native iOS client (macOS + Xcode only)

IOS_SIM ?= $(shell scripts/ios-simulator.sh)

ios-project: ## Regenerate ios/Learnt.xcodeproj from ios/project.yml (brew install xcodegen)
	cd ios && xcodegen generate

ios-test: ## Build the iOS app and run its unit tests on a simulator
	cd ios && xcodebuild test -project Learnt.xcodeproj -scheme Learnt -destination "id=$(IOS_SIM)" -only-testing:LearntTests CODE_SIGNING_ALLOWED=NO -derivedDataPath ../.ade/cache/ios-simulator/DerivedData
