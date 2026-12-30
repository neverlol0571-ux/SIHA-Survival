# MRS owner management API

All endpoints are served by the dedicated game server. They require `Authorization: Bearer <Supabase access token>` and verify that the authenticated user has `member_role = owner` in the requested lobby. Browser origins must be listed exactly in `ALLOWED_ORIGINS`.

Base path: `/admin/lobbies/{lobbyId}/mods`

## List installed packages

`GET /admin/lobbies/{lobbyId}/mods`

Returns the durable MRS revision, pending-restart flag, desired installed package descriptors, last successfully active package snapshot (`active_installed`) and active-set fingerprint.

## Install a package

`POST /admin/lobbies/{lobbyId}/mods?action=install`

Headers:
- `Content-Type: application/vnd.minereal.mrs` (or `application/octet-stream`)
- `X-MRS-Package-Id: <manifest id>`
- `X-MRS-Capabilities: ["world.read", ...]` (JSON array explicitly approved by the owner)

Body: raw `.MRS` archive bytes. New packages are installed disabled and marked pending restart.

## Update a package

`POST /admin/lobbies/{lobbyId}/mods?action=update`

Uses the same headers/body as install. The package ID must already be installed. The old archive remains on disk to support a future rollback workflow.

## Enable or disable

`PATCH /admin/lobbies/{lobbyId}/mods/{packageId}`

Body: `{"enabled":true}` or `{"enabled":false}`. The operation is validated against dependencies and capabilities, persisted with compare-and-swap, and marked pending restart.

## Remove

`DELETE /admin/lobbies/{lobbyId}/mods/{packageId}`

The package is moved into quarantine before the durable state commit. If the commit fails, the directory move is rolled back.

## Operational constraints

- Only a server owner can call these routes.
- Only publisher keys configured in `MRS_TRUSTED_PUBLISHER_KEYS_JSON` are accepted.
- The package store must be on persistent storage configured by `MRS_STORAGE_ROOT`.
- Uploads are limited to 128 MiB and at most two concurrent archive intake operations per process.
- Management operations are serialized per lobby within one process. Multi-instance distributed locks are not implemented.
- Install/enable/update/remove only prepare durable desired state. They do not execute WASM or activate a new mod set yet; activation waits for the runtime, backup/migration executor and restart supervisor.
