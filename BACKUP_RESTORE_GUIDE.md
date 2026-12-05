# Backup and restore

## Automatic
* Before every schema migration the app writes a consistent copy (`VACUUM INTO`) to `$DLX_DATA_DIR/backups/pre-migrate-v<N>-<time>.sqlite`.

## Manual backup (V0.1)
Stop the app to get a consistent snapshot of database **and** files:
```sh
cd /srv/dialectic/app/deploy && docker compose stop app
tar --numeric-owner -czf /secure/place/dialectic-$(date +%F).tgz -C "$DLX_DATA_DIR" dialectic.sqlite blobs work
docker compose start app
sha256sum /secure/place/dialectic-*.tgz > /secure/place/SHA256SUMS
```
Do **not** include the provider auth volumes in backups you move off the server. Store backups encrypted.
An in-app consistent backup with manifest and verified restore arrives with V0.4 (F-069).

## Restore
```sh
docker compose stop app
sha256sum -c /secure/place/SHA256SUMS
mkdir /srv/dialectic/restore && tar -xzf /secure/place/dialectic-<date>.tgz -C /srv/dialectic/restore
# inspect, then swap explicitly:
mv "$DLX_DATA_DIR" "$DLX_DATA_DIR.old" && mv /srv/dialectic/restore "$DLX_DATA_DIR"
docker compose start app
```
A database newer than the application is refused at start (no silent downgrade).
