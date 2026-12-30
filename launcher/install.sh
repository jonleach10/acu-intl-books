#!/bin/bash
# Installs ACU Int'l Books on this Mac (#78, 78c). The pasted command fetches this script from the app's public repo, where
# each release publishes it beside its archive, and runs it.
#
# No admin password, no git, no token. It uses only the base system: curl, tar, shasum and osacompile. Nothing it
# fetches is quarantined: curl and tar don't add or pass on the flag, and the launcher is built here by osacompile.
#
# What it makes, all in one folder (src/app/server/paths.ts names each path the app uses):
#   ~/Library/Application Support/ACU Intl Books/
#     releases/<version>/   each release, unpacked
#     current, previous     links to a release; an update switches "current" in one step
#     node/v<version>/      the official Node binary from nodejs.org, the version the release pins
#     browsers/             Playwright's Chromium, and its headless shell for what runs hidden
#     data/                 the admin's: the Google token, the Amazon profile, the cache. Never written here, and
#                           kept when the command is pasted again
#     run/, logs/, source.txt
# and the launcher: ~/Applications/ACU Intl Books.app
#
# The body is one function called on the last line, so a cut-off download runs nothing.
# Written for /bin/bash 3.2, the version macOS ships.

main() {
  set -Eeuo pipefail
  umask 077

  # The app's public repo (door 9), the one scripts/release/releases-repo.ts names. Only the launcher tests set
  # BOOKS_RELEASES, to a fake host on 127.0.0.1.
  RELEASES="${BOOKS_RELEASES:-https://github.com/jonleach10/acu-intl-books/releases}"

  APP_HOME="$HOME/Library/Application Support/ACU Intl Books"
  APP="$HOME/Applications/ACU Intl Books.app"

  step() { printf '\n== %s\n' "$*"; }
  fail() {
    printf '\nStopped: %s\n' "$*" >&2
    exit 1
  }
  trap 'printf "\nStopped: a step failed. The line above says which.\n" >&2' ERR

  case "$RELEASES" in *OWNER/REPO*) fail "this script still has the placeholder releases address." ;; esac

  step "1/6 Checking this Mac"
  [ "$(uname -s)" = Darwin ] || fail "this isn't a Mac."
  echo "macOS $(sw_vers -productVersion) (build $(sw_vers -buildVersion)), $(uname -m)"
  case " $(id -Gn) " in
    *" admin "*) echo "This account is an admin." ;;
    *) echo "This account is a standard account (not an admin)." ;;
  esac
  echo "The install never asks for a password. If macOS asks for one, stop and tell support."

  mkdir -p "$APP_HOME/releases" "$APP_HOME/data" "$APP_HOME/run" "$APP_HOME/logs"
  WORK=$(mktemp -d "$APP_HOME/work.XXXXXX")
  trap 'rm -rf "$WORK"' EXIT

  step "2/6 Downloading the release from GitHub"
  curl -fsSL --retry 2 -o "$WORK/release.json" "$RELEASES/latest/download/release.json" ||
    fail "couldn't download release.json from GitHub (curl's message is above)."
  # release.json is written one key per line (scripts/release/notes.ts), so sed reads it before Node is here.
  version=$(sed -n 's/^[[:space:]]*"version":[[:space:]]*"\([0-9.]*\)",\{0,1\}[[:space:]]*$/\1/p' "$WORK/release.json" | head -n 1)
  sha=$(sed -n 's/^[[:space:]]*"sha256":[[:space:]]*"\([0-9a-f]*\)",\{0,1\}[[:space:]]*$/\1/p' "$WORK/release.json" | head -n 1)
  case "$version" in '' | *[!0-9.]*) fail "release.json names no valid version." ;; esac
  [ "${#sha}" -eq 64 ] || fail "release.json has no valid checksum."
  # Same steps as install_release in runtime.sh; keep the two in step.
  target="$APP_HOME/releases/$version"
  if [ ! -d "$target" ]; then
    curl -fL --retry 2 --progress-bar -o "$WORK/release.tar.gz" \
      "$RELEASES/download/v$version/acu-intl-books-$version.tar.gz" ||
      fail "couldn't download release $version from GitHub."
    actual=$(shasum -a 256 "$WORK/release.tar.gz" | cut -d ' ' -f 1)
    [ "$actual" = "$sha" ] || fail "the release's checksum doesn't match."
    rm -rf "$target.partial"
    mkdir -p "$target.partial"
    tar -xzf "$WORK/release.tar.gz" -C "$target.partial" --strip-components 1
    mv "$target.partial" "$target"
  fi
  printf '%s\n' "$RELEASES" >"$APP_HOME/source.txt"
  echo "Release $version is unpacked and its checksum matches."

  # shellcheck source=runtime.sh
  . "$target/launcher/runtime.sh"

  # The release's Node and Chromium come before the switch: if either can't be fetched, the release installed before
  # (if any) stays current, with its own Node.
  step "3/6 Downloading Node from nodejs.org"
  ensure_node "$target"

  step "4/6 Downloading Playwright's Chromium"
  ensure_chromium "$target"

  old=$(readlink "$APP_HOME/current" 2>/dev/null || true)
  ln -sfn "releases/$version" "$APP_HOME/current"
  if [ -n "$old" ] && [ "$old" != "releases/$version" ]; then
    ln -sfn "$old" "$APP_HOME/previous"
  fi
  echo "Release $version is current."
  prune

  step "5/6 Building the launcher on this Mac"
  mkdir -p "$HOME/Applications"
  rm -rf "$APP"
  osacompile -o "$APP" "$APP_HOME/current/launcher/launcher.applescript"
  echo "Built: ~/Applications/ACU Intl Books.app"

  step "6/6 Done"
  echo "Finder now shows ACU Intl Books. Drag it to the Dock, then click it to start."
  open -R "$APP"
}

main "$@" </dev/null
