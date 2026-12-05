#!/usr/bin/env bash
# Updates a Docker installation of the newest release to an image built from this commit, the way
# a self-hoster does: the release runs with demo data in a volume, the new image takes over the
# same volume. Fails when the new image does not start, a session is lost, a table loses rows or
# the integrity rules of src/lib/server/integrity.ts break. Run from the repository root:
#   app/scripts/docker-upgrade.sh <new image>
# Needs docker, curl, node and the app's dependencies (for scripts/check-integrity.ts).
set -euo pipefail

new_image=${1:?Usage: app/scripts/docker-upgrade.sh <new image>}
registry=ghcr.io/oliverhennhoefer/mietkartei
release=$(git ls-remote --tags --refs https://github.com/OliverHennhoefer/mietkartei.de.git 'v*' |
	sed -n 's|.*refs/tags/v\([0-9]*\.[0-9]*\.[0-9]*\)$|\1|p' | sort -V | tail -n 1)
if [ -z "$release" ]; then
	echo "No release to update from."
	exit 0
fi

name=mietkartei-upgrade
volume=mietkartei-upgrade-data
port=3100
origin="http://localhost:$port"
remove() {
	docker rm -f "$name" > /dev/null 2>&1 || true
	docker volume rm "$volume" > /dev/null 2>&1 || true
}
remove
work=$(mktemp -d)
trap 'remove; rm -rf "$work"' EXIT

start() {
	docker run -d --name "$name" -p "127.0.0.1:$port:3000" \
		--read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges:true \
		-v "$volume:/data" "$1" > /dev/null
	for _ in $(seq 1 60); do
		if curl -fs -o /dev/null "$origin/health"; then return 0; fi
		sleep 1
	done
	docker logs "$name"
	echo "::error::$1 did not become healthy."
	return 1
}

# Rows per table, read inside the container with the image's own better-sqlite3.
counts() {
	docker exec "$name" node -e "
		const db = require('better-sqlite3')('/data/mietkartei.db', { readonly: true });
		const tables = db.prepare(\"select name from sqlite_master where type = 'table' and name not like 'sqlite_%'\").all();
		console.log(JSON.stringify(Object.fromEntries(tables.map(({ name }) =>
			[name, db.prepare('select count(*) as n from \"' + name + '\"').get().n]))));
	"
}

post() {
	curl -fsS -o /dev/null -b "$work/cookies" -c "$work/cookies" \
		-H "Origin: $origin" -H 'Accept: application/json' -H 'x-sveltekit-action: true' \
		-H 'Content-Type: application/x-www-form-urlencoded' "$@"
}

echo "Release $release with demo data"
docker pull -q "$registry:$release" > /dev/null
start "$registry:$release"
post --data-urlencode email=upgrade@example.org \
	--data-urlencode password=Upgrade-Test-Passwort-2026 "$origin/registrieren"
post --data '' "$origin/einstellungen/konto?/demo"
counts > "$work/before.json"
node -e "
	const rows = require(process.argv[1]);
	if (!(rows.properties > 0 && rows.payments > 0)) {
		console.log('::error::The release did not create the demo data: ' + JSON.stringify(rows));
		process.exit(1);
	}
" "$work/before.json"
docker rm -f "$name" > /dev/null

echo "Update to $new_image"
start "$new_image"
status=$(curl -sS -o /dev/null -w '%{http_code}' -b "$work/cookies" "$origin/objekte")
if [ "$status" != 200 ]; then
	echo "::error::After the update /objekte answered $status instead of 200: the session or the data is gone."
	exit 1
fi
counts > "$work/after.json"
node -e "
	const [before, after] = process.argv.slice(1).map((file) => require(file));
	const lost = Object.entries(before).filter(([table, rows]) => (after[table] ?? 0) < rows
		&& table !== '__drizzle_migrations');
	for (const [table, rows] of lost) console.log('::error::' + table + ': ' + rows + ' rows before, ' + (after[table] ?? 'no table') + ' after');
	if (lost.length > 0) process.exit(1);
	console.log('No table lost rows (' + Object.keys(before).length + ' tables before, ' + Object.keys(after).length + ' after).');
" "$work/before.json" "$work/after.json"
docker exec "$name" node -e "require('better-sqlite3')('/data/mietkartei.db').exec(\"VACUUM INTO '/data/copy.db'\")"
docker cp "$name:/data/copy.db" "$work/copy.db"
(cd app && npx tsx scripts/check-integrity.ts --file "$work/copy.db")
echo "Updated $release to $new_image without losing data."
