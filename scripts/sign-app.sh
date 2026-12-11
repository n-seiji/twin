#!/bin/bash
# Usage: scripts/sign-app.sh <twin.app> [identity]
# Signs an UNSIGNED Electron app bundle with codesign, inside-out: every Mach-O file and nested
# bundle (*.framework, Helper *.app) from the deepest path up, then the app itself.
# Identity: argument 2 or $CODESIGN_IDENTITY. "-" is an ad-hoc signature, for a dry run (no timestamp).
# Hardened runtime and build/entitlements.mac.plist are applied to every .app bundle and its executable.
# The bundled Claude Code (app.asar.unpacked/.../claude-agent-sdk-*/claude) keeps Anthropic's own Developer ID
# signature and entitlements (it needs JIT); re-signing it would drop them. It is only checked.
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

claude="$app/Contents/Resources/app.asar.unpacked/node_modules/@anthropic-ai/claude-agent-sdk-darwin-arm64/claude"
# Developer ID Application certificate of Anthropic's team, checked against Apple's anchor (not the text of codesign -dvv).
anthropic='anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] exists and certificate leaf[field.1.2.840.113635.100.6.1.13] exists and certificate leaf[subject.OU] = "Q6L2SF6YDW"'

keep_anthropic() {
  # keep_anthropic PATH: fail unless PATH is signed by Anthropic with hardened runtime and a timestamp
  local info
  codesign --verify --strict -R="$anthropic" "$1" || { echo "sign-app: $1 is not signed by Anthropic" >&2; exit 1; }
  info="$(codesign -dvv "$1" 2>&1)"
  printf '%s\n' "$info" | grep -q '^CodeDirectory .*(runtime)' &&
    printf '%s\n' "$info" | grep -q '^Timestamp=' ||
    { echo "sign-app: $1 has no hardened runtime or timestamp" >&2; exit 1; }
  echo "keeping Anthropic's signature on $1"
}

# Without it the app ships with Claude Code inside app.asar, where it cannot run, and nothing else fails.
file -b "$claude" 2>/dev/null | grep -q 'Mach-O' || { echo "sign-app: $claude is missing" >&2; exit 1; }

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
    "$claude") keep_anthropic "$path" ;;
    # Any other unpacked executable would get twin's signature and entitlements, which may break it. Decide case by case.
    */app.asar.unpacked/*) echo "sign-app: unexpected executable $path" >&2; exit 1 ;;
    */Contents/MacOS/*) sign "$path" with-entitlements ;;
    *) sign "$path" ;;
  esac
done < <(sort -t$'\t' -k1,1nr -k2,2 "$list")

sign "$app" with-entitlements
codesign --verify --deep --strict "$app" && echo "verified $app"
