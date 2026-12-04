#!/usr/bin/env bash
# Renders the Camstream Camera main window in the redesign's QA states from
# in-memory fixtures, one PNG per state. See "Window snapshots" in
# macos/README.md.
#
#   bash scripts/snapshot-camera-app.sh <out-dir> [--appearance dark|light] [<state-id>…]
set -euo pipefail

usage="usage: bash scripts/snapshot-camera-app.sh <out-dir> [--appearance dark|light] [<state-id>…]"
if [[ $# -lt 1 || $1 == -* ]]; then
    echo "$usage" >&2
    exit 64
fi

root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
build_dir=$(mktemp -d)
trap 'rm -rf "$build_dir"' EXIT

# The app's sources without its entry point, as scripts/test-camera-app.sh
# builds them, with the harness and its fixtures.
app_sources=()
for source in "$root"/macos/CameraApp/*.swift; do
    if [[ ${source##*/} != main.swift ]]; then
        app_sources+=("$source")
    fi
done
xcrun swiftc -swift-version 5 -module-cache-path "$build_dir/modules" \
    -import-objc-header "$root/macos/CameraApp/HostPowerMessages.h" \
    "${app_sources[@]}" "$root"/macos/CameraAppTests/Snapshots/*.swift -o "$build_dir/camera-app-snapshots"
"$build_dir/camera-app-snapshots" "$@"
