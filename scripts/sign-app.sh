#!/bin/bash
# Usage: scripts/sign-app.sh <twin.app> [identity]
# Signs an UNSIGNED Electron app bundle with codesign, inside-out: every Mach-O file and nested
# bundle (*.framework, Helper *.app) from the deepest path up, then the app itself.
# Identity: argument 2 or $CODESIGN_IDENTITY. "-" is an ad-hoc signature, for a dry run (no timestamp).
# Hardened runtime and build/entitlements.mac.plist are applied to every .app bundle and its executable.
set -eu
app="${1:?usage: sign-app.sh <twin.app> [identity]}"
identity="${2:-${CODESIGN_IDENTITY:-}}"
[ -n "$identity" ] || { echo "sign-app: no identity (argument 2 or CODESIGN_IDENTITY)" >&2; exit 2; }
[ -d "$app/Contents/MacOS" ] || { echo "sign-app: $app is not an app bundle" >&2; exit 1; }
app="${app%/}"
entitlements="$(cd "$(dirname "$0")/.." && pwd)/build/entitlements.mac.plist"
[ -f "$entitlements" ] || { echo "sign-app: build/entitlements.mac.plist not found" >&2; exit 1; }
# Work from the parent directory with relative paths, so the logs do not show where the app is.
cd "$(dirname "$app")"
app="$(basename "$app")"

timestamp=(--timestamp)
[ "$identity" != "-" ] || timestamp=(--timestamp=none)

sign() {
  # sign PATH [with-entitlements]
  local args=(--force "${timestamp[@]}" --options runtime --sign "$identity")
  [ "${2:-}" != with-entitlements ] || args+=(--entitlements "$entitlements")
  echo "signing $1"
  codesign "${args[@]}" "$1"
}

list="$(mktemp)"
trap 'rm -f "$list"' EXIT
# Not following symlinks: Versions/Current and the framework's top-level links are skipped, so each file is signed once.
while IFS= read -r path; do
  case "$path" in
    "$app") continue ;;
    *.app | *.framework) printf '%s\t%s\n' "$(printf '%s' "$path" | tr -cd / | wc -c | tr -d ' ')" "$path" ;;
    *) if file -b "$path" | grep -q 'Mach-O'; then
         printf '%s\t%s\n' "$(printf '%s' "$path" | tr -cd / | wc -c | tr -d ' ')" "$path"
       fi ;;
  esac
done < <(find "$app" \( -type f -o \( -type d \( -name '*.app' -o -name '*.framework' \) \) \)) > "$list"

# Deepest first. A bundle path is shallower than the files inside it, so it comes after them.
while IFS=$'\t' read -r _ path; do
  case "$path" in
    *.app) sign "$path" with-entitlements ;;
    */Contents/MacOS/*) sign "$path" with-entitlements ;;
    *) sign "$path" ;;
  esac
done < <(sort -t$'\t' -k1,1nr -k2,2 "$list")

sign "$app" with-entitlements
codesign --verify --deep --strict "$app" && echo "verified $app"
