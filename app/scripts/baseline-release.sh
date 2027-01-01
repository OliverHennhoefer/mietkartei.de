#!/usr/bin/env bash
# Prints the version (1.2.3) of the newest published release of mietkartei whose Docker image is in
# the registry. Prints nothing when there is no release, and fails when there is one but no image of
# it or a release before it can be read. "Published" is what GitHub's /releases/latest names, so a
# draft, a pre-release or a tag without a release never counts. Used by docker-upgrade.sh.
set -euo pipefail

repository=https://github.com/OliverHennhoefer/mietkartei.de
registry=ghcr.io/oliverhennhoefer/mietkartei

latest=$(curl -fsSI "$repository/releases/latest" |
	sed -n 's|^[Ll]ocation: .*/releases/tag/v\([0-9]*\.[0-9]*\.[0-9]*\)[[:space:]]*$|\1|p')
if [ -z "$latest" ]; then
	echo "No published release." >&2
	exit 0
fi
for version in $(git ls-remote --tags --refs "$repository.git" 'v*' |
	sed -n 's|.*refs/tags/v\([0-9]*\.[0-9]*\.[0-9]*\)$|\1|p' | sort -rV); do
	# Tags above the newest release are not published.
	if [ "$(printf '%s\n%s\n' "$version" "$latest" | sort -V | tail -n 1)" != "$latest" ]; then continue; fi
	if docker buildx imagetools inspect "$registry:$version" > /dev/null 2>&1; then
		echo "$version"
		exit 0
	fi
	echo "The image of release $version is not published (yet), trying the one before." >&2
done
echo "Release $latest is published, but no release image up to it can be read." >&2
exit 1
