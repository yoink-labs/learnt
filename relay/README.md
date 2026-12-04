# learnt relay

The [development account page](https://learnt-relay-development.yoinklabs.workers.dev) uses discoverable passkeys with user verification. An account can register clients, list its devices and revoke them. The browser keeps its device signing key in IndexedDB as a non-extractable CryptoKey.

A host must prove possession of its registered key before authorizing a client route. The Mac's S25 pairing still owns library access. S27 will wire the Mac and remote clients to this transport, verify the pinned host identity across routes, and establish end-to-end encryption.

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
