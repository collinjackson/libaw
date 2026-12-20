#!/bin/sh
# Cut a release (CHANGELOG.md, "Versioning"): set the workspace version, date the Unreleased
# notes, commit and tag. Pushing is left to you: git push origin main vX.Y.Z
#   tools/release.sh 0.3.0
set -eu
v=${1:?usage: tools/release.sh X.Y.Z}
cd "$(dirname "$0")/.."
today=$(date +%Y-%m-%d)
sed -i.bak "/^\[workspace.package\]/,/^\[/ s/^version = \".*\"/version = \"$v\"/" Cargo.toml
sed -i.bak "s/^## \[Unreleased\]$/## [Unreleased]\\
\\
## [$v] - $today/" CHANGELOG.md
sed -i.bak "s|^\[Unreleased\]: \(.*\)/compare/v.*\.\.\.HEAD$|[Unreleased]: \1/compare/v$v...HEAD\\
[$v]: \1/releases/tag/v$v|" CHANGELOG.md
rm -f Cargo.toml.bak CHANGELOG.md.bak
cargo update -w -q
git commit -qam "Release $v"
git tag -a "v$v" -m "libaw $v"
# Release notes = this version's CHANGELOG section, so the two never drift apart.
mkdir -p target
awk -v h="## [$v]" 'index($0,h)==1{on=1;next} on&&/^## \[/{exit} on' CHANGELOG.md > "target/release-notes-v$v.md"
echo "tagged v$v; check CHANGELOG.md, then:"
echo "  git push origin main v$v"
echo "  gh release create v$v --title \"libaw $v\" --notes-file target/release-notes-v$v.md"
