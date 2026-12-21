#!/bin/sh
# release/mac-arm64/AgentDock.app -> release/AgentDock-<sürüm>-arm64.dmg (ek indirme gerektirmez)
set -eu
cd "$(dirname "$0")/.."
version=$(node -p "require('./package.json').version")
out="release/AgentDock-$version-arm64.dmg"
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
ditto "${APP:-release/mac-arm64/AgentDock.app}" "$stage/AgentDock.app"
ln -s /Applications "$stage/Applications"
hdiutil create -volname AgentDock -srcfolder "$stage" -fs HFS+ -format ULFO -ov "$out"
