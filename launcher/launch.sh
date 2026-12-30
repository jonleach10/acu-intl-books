#!/bin/bash
# Run by the launcher, ~/Applications/ACU Intl Books.app, each time it's opened (#78, 78c).
#   1. If the app is already running, opens its page again and stops.
#   2. Checks the app's public repo for a different release: at launch only, before the server starts, so never during a
#      run. Any release that differs from the current one is installed, so marking an older release Latest rolls
#      back to it (Q12). What it found goes in run/update.json, which the server reads once.
#      A new release's Node and Chromium are fetched before the switch, so a release that can't get them never
#      becomes current.
#   3. Makes sure the Node and the Chromium the current release pins are here.
#   4. Starts the server on 127.0.0.1 and opens its page in the default browser.
# Everything goes to logs/launch.log. If it fails, the launcher shows the line written to fd 3.
#
# Nothing here writes inside data/: it only makes sure the folder exists.
# The body is one function called on the last line, so bash has read all of it before an update switches "current".
# Written for /bin/bash 3.2, the version macOS ships.

main() {
  set -Eeuo pipefail
  umask 077

  APP_HOME="$HOME/Library/Application Support/ACU Intl Books"
  RUN="$APP_HOME/run"
  LOGS="$APP_HOME/logs"
  mkdir -p "$RUN" "$LOGS" "$APP_HOME/data"

  exec 3>&2
  exec >>"$LOGS/launch.log" 2>&1
  # What the admin reads under the alert's title, "ACU Int'l Books didn't open". The file is for support alone: macOS hides
  # its folder.
  didnt_open() {
    echo "Open it again from the Dock. If it still doesn't open, call support." >&3
    echo "For support: $1" >&3
  }
  trap 'didnt_open "The details are in $LOGS/launch.log"' ERR
  echo "--- $(date '+%d.%m.%Y %H:%M:%S') launch"

  if [ ! -f "$APP_HOME/current/launcher/runtime.sh" ]; then
    echo "ACU Int'l Books isn't installed. Paste the install command again." >&3
    exit 1
  fi
  # shellcheck source=runtime.sh
  . "$APP_HOME/current/launcher/runtime.sh"

  # 1. Already running: open its page again. The old server keeps its version until Quit or the idle stop.
  if [ -f "$RUN/server.json" ]; then
    local pid port url
    pid=$(json_value "$RUN/server.json" pid)
    port=$(json_value "$RUN/server.json" port)
    url=$(json_value "$RUN/server.json" url)
    if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null &&
      curl -s -o /dev/null --max-time 2 "http://127.0.0.1:$port/"; then
      echo "ACU Int'l Books is already running (pid $pid). Opening its page again."
      open "$url"
      exit 0
    fi
    rm -f "$RUN/server.json"
  fi

  WORK=$(mktemp -d "$APP_HOME/work.XXXXXX")
  trap 'rm -rf "$WORK"' EXIT

  # A launch that downloads a release or a new Node shows this first, so a slow start doesn't look broken (Q14).
  local announced=""
  announce_download() {
    if [ -z "$announced" ]; then
      announced=yes
      osascript -e "display notification \"Updating ACU Int'l Books. This can take a few minutes.\" with title \"ACU Int'l Books\"" ||
        true
    fi
  }

  # 2. The update check.
  local releases current latest checked since=""
  releases=$(cat "$APP_HOME/source.txt")
  current=$(json_value "$APP_HOME/current/release.json" version)
  checked=$(date -u '+%Y-%m-%dT%H:%M:%SZ')
  # When the first of the checks in a row that failed was: kept from launch to launch, and gone once a check works.
  if [ -f "$RUN/update.json" ]; then since=$(json_value "$RUN/update.json" since); fi
  check_failed() { # <curl's exit code; 0 when something answered that names no release>
    case "$since" in ????-??-??T??:??:??Z) ;; *) since="$checked" ;; esac
    # One key per line, since the next launch reads "since" with json_value.
    printf '{\n"v": 1,\n"unreachable": true,\n"at": "%s",\n"failed": "check",\n"curl": %s,\n"since": "%s"\n}\n' \
      "$checked" "$1" "$since" >"$RUN/update.json"
  }
  rm -f "$RUN/update.json"
  if curl -fsSL --max-time 20 -o "$WORK/release.json" "$releases/latest/download/release.json"; then
    latest=$(json_value "$WORK/release.json" version)
    if [ "$latest" = "$current" ]; then
      echo "No update: $current is the latest release."
      printf '{ "v": 1, "none": true, "at": "%s" }\n' "$checked" >"$RUN/update.json"
    elif install_release "$WORK/release.json" "$releases"; then
      echo "Updated from $current to $latest."
      printf '{ "v": 1, "from": "%s", "to": "%s", "at": "%s" }\n' "$current" "$latest" "$checked" >"$RUN/update.json"
      prune
    else
      echo "The update to $latest didn't install, so $current starts as it is."
      if is_version "$latest"; then
        printf '{ "v": 1, "unreachable": true, "at": "%s", "failed": "install", "to": "%s", "step": "%s" }\n' \
          "$checked" "$latest" "$FAILED_AT" >"$RUN/update.json"
      else
        # Such as a hotel's sign-in page, which answers every address.
        check_failed 0
      fi
    fi
  else
    check_failed "$?"
    echo "The update check couldn't reach GitHub, so $current starts as it is."
  fi

  # 3. The current release's Node and Chromium, downloaded only when missing (an update fetched its own already).
  ensure_node
  ensure_chromium

  # 4. Start the server. fd 3 is closed for it, or the launcher would wait for the server to end. The server writes
  # run/server.json once it listens: on port 4310, or one macOS picks when that one is in use.
  rm -f "$RUN/server.json"
  PLAYWRIGHT_BROWSERS_PATH="$APP_HOME/browsers" \
    nohup "$NODE" "$APP_HOME/current/server/index.js" --home "$APP_HOME" </dev/null >>"$LOGS/server.log" 2>&1 3>&- &
  local server=$! tries=0
  while [ ! -f "$RUN/server.json" ]; do
    if ! kill -0 "$server" 2>/dev/null && [ ! -f "$RUN/server.json" ]; then
      didnt_open "It stopped while starting. The details are in $LOGS/server.log"
      exit 1
    fi
    tries=$((tries + 1))
    if [ "$tries" -gt 40 ]; then
      didnt_open "It didn't start within 10 seconds. The details are in $LOGS/server.log"
      exit 1
    fi
    sleep 0.25
  done
  echo "Started (pid $server). Opening the page."
  open "$(json_value "$RUN/server.json" url)"
}

main "$@"
