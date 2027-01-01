# Self-hosting the app on a small server

This guide runs the app as a Docker container on a small VPS, for example a netcup VPS piko next to other containers. The app needs one Node process and one SQLite file; at idle it uses roughly 100 MB of RAM.

The app has an email and password login with password reset by mail and a lockout after five wrong passwords in 15 minutes. This guide keeps it reachable only through a private network such as Tailscale. To serve it publicly instead, keep the port on `127.0.0.1`, put an HTTPS reverse proxy in front and set `ORIGIN` to the public address. The first person to register takes over the existing data; registration closes after that. With `REGISTRATION_EMAILS` set, only the listed addresses can register instead, each through a link mailed to it (so set up mail and `ORIGIN` first); the first of them still takes over the existing data, every later one gets an empty account.

## How it fits together

| Part | Where | Credentials |
| --- | --- | --- |
| Image build | GitHub Actions, job **Publish image** in [app.yml](workflows/app.yml), after every push to `main` with passing checks | Built-in `GITHUB_TOKEN`, nothing to set up |
| Image | `ghcr.io/oliverhennhoefer/mietkartei`: `latest` and `sha-<first 7 characters of the commit>` from `main`; [Release](workflows/release.yml) promotes that same digest to `1.2.3`, `1.2` and `stable` after verifying production. [registry-cleanup.yml](workflows/registry-cleanup.yml) keeps only the ten newest `sha-*` tags | Public package: none |
| Deployment | Started by hand from a laptop with SSH access to the server | The laptop's existing SSH key; it never leaves the laptop |
| Data | Docker volume `mietkartei-data` on the server | – |

GitHub never receives SSH access to the server. The server is never built on, so a small machine is enough.

## One-time setup

### 1. Make the image public

After the first successful **Publish image** run, open the repository on GitHub, then **Packages → mietkartei → Package settings → Change visibility → Public**. New packages start private. A public image needs no `docker login` on the server.

To keep the image private instead, create a classic personal access token with only `read:packages` and run `docker login ghcr.io -u <github-user>` once on the laptop. Registry credentials are sent by the Docker client, so a login on the server does not help pulls started from the laptop.

### 2. Install Tailscale on the server and the laptop

Install Tailscale on both machines and sign in to the same tailnet. Note the server's Tailscale address (`tailscale ip -4`, starts with `100.`). The free Personal plan is sufficient.

### 3. Create a Docker context on the laptop

The server already has Docker. On the laptop, point a Docker context at it over SSH:

```sh
docker context create mietkartei --docker "host=ssh://<user>@<server>"
docker --context mietkartei ps
```

The second command must list the server's containers. The SSH user needs access to the Docker socket on the server.

## Deploying and updating

From a checkout of this repository on the laptop:

```sh
export MIETKARTEI_BIND=100.x.y.z   # the server's Tailscale address
export MIETKARTEI_TAG=stable       # the newest release
docker --context mietkartei compose -f app/compose.yml pull
docker --context mietkartei compose -f app/compose.yml up -d
```

[compose.yml](../app/compose.yml) is read on the laptop and the container runs on the server. Without `MIETKARTEI_BIND` the port is bound to `127.0.0.1` on the server and is not reachable at all. The app is then available at `http://100.x.y.z:3000` from every device in the tailnet. `latest` is the state of `main` and changes with every merge; for real data set `MIETKARTEI_TAG=stable` (the newest release). To pin a version, set `MIETKARTEI_TAG` to a release such as `0.2` (receives patch releases) or `0.2.0`, or to a commit tag such as `sha-c3fd874`; to roll back, set it to an older tag and run `up -d` again.

Migrations run when the container starts. Before it applies new ones, the app writes a snapshot of the database to `/data/backups/` and keeps the last three, see [MIGRATIONS.md](MIGRATIONS.md#backups-and-restore); take a [backup](#backups) off the server before every update all the same. Settings such as `ORIGIN` or `MAIL_TRANSPORT` (all listed in [app/README.md](../app/README.md)) belong in an `environment:` entry in the compose file, and secrets such as `MAIL_API_KEY` in a file on the server with mode `600` passed as `env_file`; never in the repository.

If you put a reverse proxy in front of mietkartei, do not overwrite its `Content-Security-Policy` response header. If you enforce a proxy-wide policy, include `'wasm-unsafe-eval'` in `script-src` alongside `'self'` so the browser can run the static JavaScript worker assets for local OCR and PDF reading.

## Backups

Once a day, the hourly jobs write a consistent copy of the database to `/data/backups/mietkartei-<date>.db` and keep the last seven; every hour they bring a mirror of `/data/documents` in `/data/backups/documents` up to date ([daily-backup.ts](../app/src/lib/server/db/daily-backup.ts)). A file leaves the mirror only once neither the database nor any of the seven copies knows it, so after a lost data folder the documents of every copy stay. When a document the database knows is in neither the documents nor the mirror, or the documents cannot be read, the run fails and keeps the older copies. When the disk would have less than 5 % free (at least 256 MB, at most 5 GB) afterwards, nothing is written and the hourly jobs log an error. They sit on the same disk as the data, so set `BACKUP_DIR` to a directory mounted from another disk to survive that one; `BACKUP_DIR=off` turns them off. For a copy off the server:

All data is in `/data/mietkartei.db` inside the volume, uploaded documents are files in `/data/documents`. A plain file copy of a running database is not reliable, so make a consistent snapshot with SQLite's `VACUUM INTO` and copy it off the server:

```sh
docker --context mietkartei exec mietkartei-app-1 node -e "
  const fs = require('node:fs');
  fs.rmSync('/data/backup.db', { force: true });
  require('better-sqlite3')('/data/mietkartei.db').exec(\"VACUUM INTO '/data/backup.db'\");
"
docker --context mietkartei cp mietkartei-app-1:/data/backup.db ./mietkartei-$(date +%F).db
docker --context mietkartei cp mietkartei-app-1:/data/documents ./mietkartei-documents-$(date +%F)
```

The compose file sets the project name `mietkartei`, so the container is called `mietkartei-app-1`. To restore, stop the container, copy the backup into the volume as `mietkartei.db` and the documents as `documents`, remove `mietkartei.db-wal` and `mietkartei.db-shm` if present, and start it again.

## Tax package downloads

On the Docker target there is no per-request subrequest cap when streaming the annual tax advisor package (`Steuerberaterpaket`). On Cloudflare Workers Free (50 subrequests per request), downloads with more than roughly 15–20 original receipt files should use the **Ohne Originale herunterladen** link (`?belege=0`), which skips `Belege.zip` and `Originale/`, or run on Workers Paid or self-hosted Docker.
