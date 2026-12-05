# Backup and restore

## Automatic
* Before every schema migration the app writes a consistent copy (`VACUUM INTO`) to `$DLX_DATA_DIR/backups/pre-migrate-v<N>-<time>.sqlite`.

## In-app backup (V0.4, F-069) — recommended
A backup can be taken **while discussions run**. It contains a point-in-time copy of the database (`VACUUM INTO`),
every stored file the copy references (content-addressed, checksum-verified while copying) and `manifest.json` with
SHA-256 checksums, schema version and row counts. File clean-up after deletions is paused while a backup copies.

**Never included:** your owner passphrase hash and login sessions (you set a new passphrase after restore), provider
sign-ins (separate Docker volumes), runner scratch workspaces.

* UI: *Settings → Backups → Create backup now*.
* CLI: `docker compose exec app node server/src/main.ts backup`
* Location: `$DLX_BACKUP_DIR` (default `$DLX_DATA_DIR/backups/backup-<UTC time>-<id>/`, mode 0700). Copy it off the
  server to encrypted storage; the manifest makes later verification possible.

### Verified restore
Restore never touches the live data directory. It writes only into an **empty** staging directory and verifies the
database checksum, every file checksum, SQLite integrity, schema version, row counts and that every referenced file
is present. On any mismatch it refuses and removes the partial output. A backup from a newer schema is refused.
```sh
docker compose exec app node server/src/main.ts restore "$DLX_DATA_DIR/backups/backup-…" /srv/dialectic/restore-staging
# prints the verification result; then swap explicitly:
docker compose stop app
mv "$DLX_DATA_DIR" "$DLX_DATA_DIR.old" && mv /srv/dialectic/restore-staging "$DLX_DATA_DIR"
docker compose start app
echo -n 'new passphrase' | docker compose exec -T app node server/src/main.ts set-password
```
The staging path must be reachable inside the container (place it under the mounted data path or run the command
with Node on the host). The search index is rebuilt during verification; agent workspaces start empty after restore
(reopened discussions reconstruct context from the transcript).

## Manual cold backup (alternative)
Stop the app to get a consistent snapshot of database **and** files:
```sh
cd /srv/dialectic/app/deploy && docker compose stop app
tar --numeric-owner -czf /secure/place/dialectic-$(date +%F).tgz -C "$DLX_DATA_DIR" dialectic.sqlite blobs work
docker compose start app
sha256sum /secure/place/dialectic-*.tgz > /secure/place/SHA256SUMS
```
Do **not** include the provider auth volumes in backups you move off the server. Store backups encrypted.

## Restore of a cold backup
```sh
docker compose stop app
sha256sum -c /secure/place/SHA256SUMS
mkdir /srv/dialectic/restore && tar -xzf /secure/place/dialectic-<date>.tgz -C /srv/dialectic/restore
# inspect, then swap explicitly:
mv "$DLX_DATA_DIR" "$DLX_DATA_DIR.old" && mv /srv/dialectic/restore "$DLX_DATA_DIR"
docker compose start app
```
A database newer than the application is refused at start (no silent downgrade).
