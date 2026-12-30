# Shared steps for launch.sh, and for install.sh once the first release is unpacked (#78, 78c). Sourced, never run on
# its own.
#
# Expects APP_HOME (the app's folder) and WORK (a temporary folder inside it) to be set.
# Uses only the base system: curl, tar, shasum, sed, cut, readlink, sysctl.
# Written for /bin/bash 3.2, the version macOS ships.
#
# Every step that can fail ends in "|| return 1": launch.sh calls install_release inside an "if", where bash's -e
# doesn't apply, and a half-done release must never become current.
#
# Nothing here writes inside data/. Pruning lists releases/ and node/ only.

# Where Node comes from. Only the launcher tests point it elsewhere, at a fake host on 127.0.0.1.
NODE_DIST="${BOOKS_NODE_DIST:-https://nodejs.org/dist}"

# Prints the value of "key" in a JSON file written one key per line (release.json, run/server.json), with no quotes.
# Only for a text or a number with no comma or quote in it.
json_value() { # <file> <key>
  sed -n "s/^[[:space:]]*\"$2\":[[:space:]]*\"\{0,1\}\([^\",]*\)\"\{0,1\},\{0,1\}[[:space:]]*\$/\1/p" "$1" | head -n 1
}

# True for a version of three numbers, such as 1.4.0.
is_version() { # <text>
  case "$1" in '' | *[!0-9.]* | .* | *. | *..*) return 1 ;; esac
  case "$1" in *.*.*.*) return 1 ;; *.*.*) return 0 ;; esac
  return 1
}

# Prints Node's name for this Mac's architecture. Apple silicon reports 1 here even when the shell runs under Rosetta,
# which uname -m doesn't.
node_arch() {
  if [ "$(sysctl -n hw.optional.arm64 2>/dev/null || echo 0)" = 1 ]; then
    echo arm64
  else
    echo x64
  fi
}

# Called once before a launch downloads anything large: launch.sh shows a notice. install.sh shows Terminal's progress.
announce_download() { :; }

# Downloads the release that <meta> (a published release.json) names, checks it against the checksum in <meta>,
# unpacks it beside the others, makes sure the Node and the Chromium it pins are here, and only then switches
# "current" to it in one step. The release it replaces stays as "previous". If the release, its Node or its Chromium
# can't be fetched, "current" stays as it was, with its own Node, and the next launch tries again.
# A release already here (rolling back to "previous") is switched to with no download.
# FAILED_AT says which step it is on: launch.sh keeps it for support when an update fails (report.ts has the words).
# install.sh does the same steps inline for the first release; keep the two in step.
install_release() { # <meta> <releases-url>
  local meta="$1" releases="$2" version sha actual target old
  FAILED_AT=release
  version=$(json_value "$meta" version)
  sha=$(json_value "$meta" sha256)
  if ! is_version "$version"; then
    echo "The release names no valid version." >&2
    return 1
  fi
  case "$sha" in '' | *[!0-9a-f]*)
    echo "The release has no valid checksum." >&2
    return 1
    ;;
  esac
  if [ "${#sha}" -ne 64 ]; then
    echo "The release has no valid checksum." >&2
    return 1
  fi
  target="$APP_HOME/releases/$version"
  if [ ! -d "$target" ]; then
    announce_download
    echo "Downloading release $version"
    FAILED_AT=download
    curl -fL --retry 2 --progress-bar -o "$WORK/release.tar.gz" \
      "$releases/download/v$version/acu-intl-books-$version.tar.gz" || return 1
    FAILED_AT=checksum
    actual=$(shasum -a 256 "$WORK/release.tar.gz" | cut -d ' ' -f 1) || return 1
    if [ "$actual" != "$sha" ]; then
      echo "The release's checksum doesn't match. Release $version wasn't installed." >&2
      return 1
    fi
    FAILED_AT=unpack
    rm -rf "$target.partial" || return 1
    mkdir -p "$target.partial" || return 1
    tar -xzf "$WORK/release.tar.gz" -C "$target.partial" --strip-components 1 || return 1
    mv "$target.partial" "$target" || return 1
  fi
  FAILED_AT=node
  ensure_node "$target" || return 1
  FAILED_AT=chromium
  ensure_chromium "$target" || return 1
  FAILED_AT=switch
  old=$(readlink "$APP_HOME/current" 2>/dev/null || true)
  ln -sfn "releases/$version" "$APP_HOME/current" || return 1
  if [ -n "$old" ] && [ "$old" != "releases/$version" ]; then
    ln -sfn "$old" "$APP_HOME/previous" || return 1
  fi
  echo "Release $version is current."
}

# Makes sure the Node version that <release> (the current release when not given) pins is unpacked, and sets NODE.
# The official darwin tarball from nodejs.org, checked against nodejs.org's SHASUMS256.txt.
ensure_node() { # [release folder]
  local release="${1:-$APP_HOME/current}" want arch name dir expected actual
  want=$(json_value "$release/release.json" node)
  if ! is_version "$want"; then
    echo "The release names no valid Node version." >&2
    return 1
  fi
  arch=$(node_arch)
  name="node-v$want-darwin-$arch"
  dir="$APP_HOME/node/v$want"
  NODE="$dir/bin/node"
  if [ -x "$NODE" ]; then
    echo "Node v$want is already here."
    return 0
  fi
  announce_download
  echo "Downloading Node v$want for $arch"
  curl -fL --retry 2 --progress-bar -o "$WORK/$name.tar.gz" "$NODE_DIST/v$want/$name.tar.gz" || return 1
  curl -fsSL --retry 2 -o "$WORK/SHASUMS256.txt" "$NODE_DIST/v$want/SHASUMS256.txt" || return 1
  expected=$(sed -n "s/^\([0-9a-f]*\)  $name\.tar\.gz\$/\1/p" "$WORK/SHASUMS256.txt" | head -n 1)
  actual=$(shasum -a 256 "$WORK/$name.tar.gz" | cut -d ' ' -f 1) || return 1
  if [ -z "$expected" ] || [ "$expected" != "$actual" ]; then
    echo "Node's checksum doesn't match nodejs.org's list. Stopped." >&2
    return 1
  fi
  rm -rf "$dir.partial" || return 1
  mkdir -p "$dir.partial" || return 1
  tar -xzf "$WORK/$name.tar.gz" -C "$dir.partial" --strip-components 1 || return 1
  mv "$dir.partial" "$dir" || return 1
  echo "Node is ready: $("$NODE" --version)"
}

# Makes sure Playwright's Chromium for <release> (the current release when not given) is downloaded, with the Node
# ensure_node set. It comes in two parts: Chromium itself, for the Amazon window, and its headless shell, which every
# hidden start opens (an email printed to PDF, the quiet check of the Amazon sign-in). Never --no-shell: those would fail
# in the installed app, which looks only in its own folder. Playwright fetches only the part that isn't there yet. Browsers
# live inside the app's folder, so one folder holds everything the app installs.
ensure_chromium() { # [release folder]
  local release="${1:-$APP_HOME/current}"
  echo "Checking Playwright's Chromium (downloads only when it's missing)"
  PLAYWRIGHT_BROWSERS_PATH="$APP_HOME/browsers" \
    "$NODE" "$release/node_modules/playwright/cli.js" install chromium || return 1
}

# After a switch: removes the release folders other than current's and previous's, unfinished downloads among them,
# and the Node versions neither of the two pins (Q13). Lists releases/ and node/ only, never data/.
prune() {
  local keep_current keep_previous pin_current pin_previous d name
  keep_current=$(readlink "$APP_HOME/current" 2>/dev/null || true)
  keep_previous=$(readlink "$APP_HOME/previous" 2>/dev/null || true)
  [ -n "$keep_current" ] || return 0
  for d in "$APP_HOME/releases"/*; do
    [ -e "$d" ] || continue
    name="releases/${d##*/}"
    if [ "$name" != "$keep_current" ] && [ "$name" != "$keep_previous" ]; then
      echo "Removing $name"
      rm -rf "$d"
    fi
  done
  pin_current=$(json_value "$APP_HOME/current/release.json" node)
  pin_previous=""
  if [ -f "$APP_HOME/previous/release.json" ]; then
    pin_previous=$(json_value "$APP_HOME/previous/release.json" node)
  fi
  for d in "$APP_HOME/node"/*; do
    [ -e "$d" ] || continue
    name="${d##*/}"
    if [ "$name" != "v$pin_current" ] && [ "$name" != "v$pin_previous" ]; then
      echo "Removing node/$name"
      rm -rf "$d"
    fi
  done
}
