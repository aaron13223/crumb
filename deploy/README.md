# Crumb deployment

Crumb runs as one small container. It writes only to `/data` and `/tmp`. Only the
same computer can connect to it, at `127.0.0.1:8484`.

## Install

1. Put the code in `/opt/crumb`. If you use a different folder, change the path
   in the systemd files.
2. Create the data folder, private to user ID 1000, which is the `node`
   user inside the container:
   ```sh
   sudo install -d -m 0700 -o 1000 -g 1000 /srv/crumb/data
   ```
3. Copy the settings file. Then set the data folder and the time zone in
   `deploy/.env`. [Configuration](../docs/configuration.md) describes the settings:
   ```sh
   cd /opt/crumb
   cp .env.example deploy/.env
   ```
4. Start the container:
   ```sh
   docker compose -f deploy/compose.yaml up -d --build
   curl http://127.0.0.1:8484/health
   ```
   The answer must have `"ok":true`. The value of `catalog` is false until you
   build the catalog. The container image has its own health check.

The compose file creates a Docker network named `crumb`. Other containers can
join it and call Crumb at `http://crumb:8484`. By default, `CRUMB_ALLOWED_HOSTS`
permits the host name `crumb`. The file system of the container is read-only. Crumb can
write only to `/data` and `/tmp`.

## Tokens

Crumb shows a token only one time. The client sends it as
`Authorization: Bearer <token>`.

```sh
cd /opt/crumb
docker compose -f deploy/compose.yaml exec crumb node src/auth/token_command.ts create my-client write
docker compose -f deploy/compose.yaml exec crumb node src/auth/token_command.ts list
docker compose -f deploy/compose.yaml exec crumb node src/auth/token_command.ts revoke <id>
```

Use `read` for a client that only reads data.

## Catalog build

The catalog is a separate read-only file. You can delete it and build it again.
This does not change the log.

1. Put the sources under the host data folder, in `sources/`. The USDA
   data has two folders with CSV files: SR Legacy and Foundation Foods.
2. Write `sources.yaml` in the host data folder. Use relative paths, for example
   `sources/usda-sr`. They are correct on the host and in the container.
   [Food sources](../docs/food-sources.md) describes the list.
3. Build the catalog inside the running container:
   ```sh
   docker compose -f deploy/compose.yaml exec crumb node src/catalog/build_command.ts
   ```
   The result goes to `/data/catalog`. The server opens it automatically.

## Update

1. Make a backup first. See [Backup](#backup).
   This is necessary if you update from version 0.10.0 or older. Version 0.11.0
   changes `main.db`, and older versions cannot open the changed file.
2. Pull the new code and build the image:
   ```sh
   cd /opt/crumb
   git pull
   docker compose -f deploy/compose.yaml build
   ```
3. If the changelog says that a new catalog is necessary, build it before you
   start the new server. The old server can read the new catalog. The build
   reads `sources.yaml` in the data folder. If you update from version 0.1.0,
   write this file first. See [Catalog build](#catalog-build).
   ```sh
   docker compose -f deploy/compose.yaml run --rm --no-deps \
     --entrypoint node crumb src/catalog/build_command.ts
   ```
4. Start the new server:
   ```sh
   docker compose -f deploy/compose.yaml up -d
   ```
   The server applies new migrations when it starts. Your data stays.

## Backup

The backup script copies `main.db`, `restaurants.db`, `sources.yaml` and
`food_keys.json` to `<data folder>/backups/<date-time>/`. It does not copy the
food databases in `sources/`. Keep your own copy of them.

All backups share one copy of each image in `<data folder>/backups/images/`. A
backup folder alone does not contain its images. If you move a backup, copy
`images/` also, next to the backup folder. The script removes an image when no
backup names it.

The script examines each copy and writes a manifest with sizes, hashes and row
counts. Only the owner can read the files. The script
keeps the newest 14 daily backups and 8 weekly backups.

To make one backup, run this command:

```sh
cd /opt/crumb
docker compose -f deploy/compose.yaml exec crumb node deploy/backup.ts
```

For a nightly backup, write the data folder in `/etc/crumb-backup.env`. To copy
the backups to a different computer, add an rsync target:

```sh
CRUMB_DATA_DIR=/srv/crumb/data
CRUMB_OFFSITE=backup@example.com:/srv/backup/crumb
```

Then install the systemd timer:

```sh
sudo cp deploy/crumb-backup.service deploy/crumb-backup.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now crumb-backup.timer
```

The timer starts at 03:30. If the computer was off, the timer starts the backup
later. The two computers must have `rsync` for the copy.

## Restore

Stop the server before you restore. The restore script refuses to continue if
the server runs.

1. Stop Crumb:
   ```sh
   cd /opt/crumb
   docker compose -f deploy/compose.yaml stop crumb
   ```
2. Restore a backup folder into `/data`:
   ```sh
   docker compose -f deploy/compose.yaml run --rm --no-deps \
     --entrypoint node crumb \
     deploy/restore.ts /data/backups/<date-time> /data --replace
   ```
   The script examines the manifest and each hash, and copies the files and the
   images.
   With `--replace`, it moves the old files to
   `/data/before-restore-<time>/`. If there are no old files, do not use
   `--replace`.
3. Start Crumb again:
   ```sh
   docker compose -f deploy/compose.yaml up -d
   ```
4. Open `/health` and examine your data. If the data is correct, remove the folder
   `before-restore-<time>`.

You can also run the script without Docker, in the project folder:

```sh
node deploy/restore.ts <backup folder> <data folder> [--replace]
```

The script then looks for a server at `http://127.0.0.1:8484/health`. To use a
different URL, set `CRUMB_HEALTH_URL`.
