#!/usr/bin/env bash
# Prints the version (1.2.3) of the newest published release of mietkartei whose Docker image is in
# the registry. Prints nothing when there is no release, and fails when there is one but no image of
# it or a release before it can be read. "Published" is what GitHub's /releases/latest names, so a
# draft, a pre-release or a tag without a release never counts. While a release is being published
# its image comes only after the checks, so then the release before it is printed. Used by
# docker-upgrade.sh. With --newest it prints only the newest release, and nothing while its image
# is missing, never one before it: the job Publish image in .github/workflows/app.yml points stable
# at it, which must not move back to an older release when the registry fails for a moment.
set -euo pipefail

newest_only=false
if [ "${1:-}" = --newest ]; then newest_only=true; fi

repository=https://github.com/OliverHennhoefer/mietkartei.de
registry=ghcr.io/oliverhennhoefer/mietkartei

latest=$(curl -fsSI "$repository/releases/latest" |
	sed -n 's|^[Ll]ocation: .*/releases/tag/v\([0-9]*\.[0-9]*\.[0-9]*\)[[:space:]]*$|\1|p')
if [ -z "$latest" ]; then
	echo "No published release." >&2
	exit 0
fi
if $newest_only; then
	if docker buildx imagetools inspect "$registry:$latest" > /dev/null 2>&1; then
		echo "$latest"
	else
		echo "The image of release $latest is not published (yet) or the registry did not answer." >&2
	fi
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
