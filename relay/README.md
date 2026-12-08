# learnt relay

The [development account page](https://learnt-relay-development.yoinklabs.workers.dev) uses discoverable passkeys with user verification. An account can register clients, list its devices and revoke them. The browser keeps its device signing key in IndexedDB as a non-extractable CryptoKey.

A host must prove possession of its registered key before authorizing a client route. The Mac's S25 pairing still owns library access. The Mac and iPhone verify the paired host identity across routes and encrypt the lesson stream end to end.

## Deploy and verify

- Development runs as Worker `learnt-relay-development` with its own D1 database of the same name. The deploy script applies the SQL in [migrations](migrations) and provisions the `HostRelay` Durable Object using the migration declared in [config.mjs](scripts/config.mjs). The passkey relying party is the exact configured Workers hostname. Preview URLs are disabled.
- For a command-line deployment, supply `CLOUDFLARE_ACCOUNT_ID` and an account-scoped `CLOUDFLARE_API_TOKEN` with Workers Scripts Write and D1 Write through the environment. Run `npm run deploy -w relay -- development` from the repository root. Connector deployments can use the same migration SQL, Worker metadata and `npm run build -w relay` bundle through the Cloudflare API.
- Production requires a separate Worker and D1 database, both named `learnt-relay-production`. With `LEARNT_RELAY_PRODUCTION_DATABASE_ID` and `LEARNT_RELAY_PRODUCTION_WORKERS_SUBDOMAIN` set, its explicit deploy target is `production`.
- Run `npm test -w relay` for the local Worker integration test. Run `npm run verify:development -w relay` to exercise the live Worker. The test creates an isolated account with a software WebAuthn authenticator, signs out and signs in, exercises device registration and revocation, sends encrypted frames, and deletes the account when the run finishes.

## Client protocol

1. Use the account origin for `POST /api/passkeys/{register,login}/options` and `POST /api/passkeys/{register,login}/verify`. Send the authenticator response as `{"credential":…}`. The resulting HTTP-only cookie authenticates account requests. Mutations require the matching `Origin` header.
2. Register a `host` or `client` with `POST /api/devices` and `{name, role, publicKey}`. The public key is an uncompressed P-256 point in unpadded base64url. Keep the corresponding signing key on the device. List registry state with `GET /api/devices`.
3. After pairing, a host can allow a route to a registered client. Post `{action:"allow",hostId,clientId}` to `/api/devices/<hostId>/challenge`, then sign the UTF-8 string `learnt-device-v1:<challenge>` with ECDSA P-256 and SHA-256. Post `{challenge,signature}` to `/api/devices/<hostId>/proof` using a 64-byte raw signature in unpadded base64url. The challenge is single use and bound to that session, device and action.
4. Both peers use that same challenge and proof flow with `{action:"connect",hostId}` and their own device ID. Present the returned, single-use ticket as the second offered WebSocket subprotocol, `ticket.<ticket>`, after `learnt-relay-v1` on `/api/relay`. Connect the host first. A client's frames carry ciphertext, up to 256 KiB. Frames sent to and from the host prefix the ciphertext with the client's 36-byte ASCII device ID. An offline host returns HTTP 503 to a connecting client.
5. `DELETE /api/devices/<id>` revokes a device, closes its active relay connections, and refuses future connections. `DELETE /api/account` blocks relay connections and forwarding before closing sockets and removing the account. If a disconnect fails, repeat `DELETE /api/account` to finish cleanup. The same passkey can sign in again to retry after session expiry. `POST /api/logout` ends the account session.

D1 contains account, passkey, device and route metadata, session and challenge records, and each host's last connection time. The relay checks account state before forwarding each binary frame and never persists frames. Its WebSocket attachments carry the device ID and role for hibernation. Worker telemetry is disabled. The Mac's SQLite migrations and library stay separate.

## Connect the iPhone to the Mac

Deploy this Worker revision with the repository migrations before using native setup. The account page generates separate single-use Mac and iPhone setup codes. Use both codes from the same passkey account.

1. Generate a Mac code and save it in a temporary file readable only by your user. Start the Mac with `npm start -- --lan --relay-origin https://your-relay.example --relay-setup /path/to/private-code-file`. Delete the code file after it is consumed. The host keeps its signing key in `relay-device.json` in the library folder with mode 0600. Subsequent starts need only `--relay-origin` and the chosen direct-listening options.
2. Pair the iPhone on a trusted LAN or Tailscale connection. Confirm the Mac's fingerprint. A phone paired with a previous host version can continue with its saved direct route. Pair it again to enable route switching.
3. On iPhone Home, open **Set up relay** and enter the iPhone setup code. The paired Mac authorizes that device on the relay. The phone keeps its relay signing key in the Keychain.
4. The iPhone tries direct routes first and falls back to relay. Tap the connection status to prefer a route or return to Automatic. When a connection drops, the lesson feed resumes from its last event sequence. A command retry uses the original command ID so a lost response cannot add another attempt.

The one-time S25 pairing exchange uses the explicitly trusted direct connection. Subsequent native traffic is encrypted between the phone and Mac using a per-pairing AES-256-GCM key. The Mac verifies the original S25 credential and the phone verifies the Mac's paired fingerprint. Each new connection has a fresh challenge and session identifier, and both directions enforce ordered message numbers. The relay sees the registered routing identifiers, encrypted frames and connection metadata. Native enrollment and ticket requests use HTTPS, and the relay socket uses WSS. Native ticket challenges are single use and signed by the device, so the Mac can reconnect after the browser signs out.

The S25 Devices action revokes the Mac's pairing and ends application access on all routes. Use the relay account page to revoke the cloud registration and close its relay socket.
