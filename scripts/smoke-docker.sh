#!/usr/bin/env bash
# Vitrine smoke test: boot the real Electron app under Xvfb in a throwaway container, drive it
# through the `vitrine ctl` control socket, and check what it renders. See docs/smoke-test.md.
#
#   npm run build
#   scripts/smoke-docker.sh [scenario...]
#
# Scenarios (default: lab-dusk lab-dawn probe offline tray launcher, no network):
#   lab-dusk   Theme Lab on the built-in dark palette: CSS vars, tabs, captures, glass toggle,
#              opacity, dnd, inspect, clean quit
#
#   Every launch also checks that the runtime dir is 0700 and the socket 0600, and which path
#   of the show-after-first-CSS gate showed the window (show-path.json).
#   lab-dawn   the same on the built-in light palette (config.toml [theme] fallback)
#   probe      a local http page with a same-origin and a cross-origin iframe: preload in the
#              sandbox, notification shim before page scripts, no openExternal for remote
#              pages, data-vitrine-subframe, transparent iframe roots
#   offline    an unreachable app: the branded offline page, its openExternal bridge and the
#              gesture gate for non-web schemes
#   tray       BGRA byte order of native bitmaps, unread badge, keep-alive hide and focus with
#              a (stand-in) StatusNotifier host, and close → quit without one
#   launcher   `vitrine run` through the CLI launcher: a Chromium that aborts at start-up is
#              reported (exit code, log tail); a good start returns once the socket answers
#   hero       Theme Lab captures at niri column sizes (input for scripts/make-hero.mjs)
#   gmessages  Google Messages' public pairing page, live (turns the network on); text and
#              declaration census for the Material adapter
#   gmessages-dawn  the same on the light palette
#
# Results land in $OUT/<container name>/ (summary.txt, per-scenario logs, PNGs, JSON).
#
# The host is shared, so the script is deliberately polite:
#   - waits (up to WAIT_MAX_S) until MemAvailable >= MIN_AVAIL_MB and the 1-min load < MAX_LOAD;
#   - caps the container at 2 CPUs, 2 GB RAM, no extra swap, 512 MB /dev/shm;
#   - kills its own container (by name) after RUN_MAX_S; never touches any other container.
#
# Env: OUT (${TMPDIR:-/tmp}/vitrine-smoke), IMAGE (selenium/standalone-chrome:110.0),
#      MIN_AVAIL_MB (5000), MAX_LOAD (5), WAIT_MAX_S (1200), RUN_MAX_S (600),
#      ELECTRON_FLAGS (extra Chromium switches, e.g. --disable-gpu).
set -uo pipefail

MIN_AVAIL_MB=${MIN_AVAIL_MB:-5000}
MAX_LOAD=${MAX_LOAD:-5}
WAIT_MAX_S=${WAIT_MAX_S:-1200}
RUN_MAX_S=${RUN_MAX_S:-600}

# =========================================================================================
# Host side
# =========================================================================================

wait_for_resources() {
  local deadline=$(($(date +%s) + WAIT_MAX_S))
  while :; do
    local avail load
    avail=$(awk '/^MemAvailable:/ { print int($2 / 1024) }' /proc/meminfo)
    load=$(cut -d' ' -f1 /proc/loadavg)
    if ((avail >= MIN_AVAIL_MB)) && awk -v l="$load" -v m="$MAX_LOAD" 'BEGIN { exit !(l < m) }'; then
      echo "resources ok: ${avail} MB available, load ${load}"
      return 0
    fi
    if (($(date +%s) >= deadline)); then
      echo "giving up after ${WAIT_MAX_S}s: ${avail} MB available (need ${MIN_AVAIL_MB}), load ${load} (need < ${MAX_LOAD})" >&2
      return 1
    fi
    echo "waiting: ${avail} MB available (need ${MIN_AVAIL_MB}), load ${load} (need < ${MAX_LOAD}); re-checking in 120 s"
    sleep 120
  done
}

host_main() {
  local repo image out_root name out network rc dog
  repo=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
  image=${IMAGE:-selenium/standalone-chrome:110.0}
  out_root=${OUT:-${TMPDIR:-/tmp}/vitrine-smoke}
  local scenarios=("$@")
  ((${#scenarios[@]})) || scenarios=(lab-dusk lab-dawn probe offline tray launcher)
  network=none
  for s in "${scenarios[@]}"; do [[ $s == gmessages* ]] && network=bridge; done

  [[ -f $repo/dist/main/main.js ]] || { echo "not built: run npm run build first" >&2; return 1; }
  [[ -x $repo/node_modules/electron/dist/electron ]] || { echo "no Electron binary: npm install" >&2; return 1; }
  wait_for_resources || return 1

  name="vitrine-smoke-${RUN_ID:-$(date +%H%M%S)}"
  out="$out_root/$name"
  mkdir -p "$out" && chmod 777 "$out_root" "$out" # the container runs as seluser (uid 1200)
  echo "running ${scenarios[*]} in $name (network: $network) → $out"

  # Watchdog: kill our own container (by name) if it overruns. Its output goes to a file so the
  # sleep never holds the caller's stdout pipe open; `&&` skips the kill when the sleep is
  # cancelled below.
  (sleep "$RUN_MAX_S" && echo "watchdog: $name ran for ${RUN_MAX_S}s; killing it" && docker kill "$name") \
    </dev/null >"$out/watchdog.log" 2>&1 &
  dog=$!
  nice -n 19 docker run --rm --name "$name" \
    --cpus=2 --memory=2g --memory-swap=2g --shm-size=512m \
    --network "$network" \
    -e "ELECTRON_FLAGS=${ELECTRON_FLAGS:-}" \
    --entrypoint bash \
    -v "$repo:/vitrine:ro" -v "$out:/out" \
    "$image" /vitrine/scripts/smoke-docker.sh --inside "${scenarios[@]}"
  rc=$?
  pkill -P "$dog" sleep 2>/dev/null
  wait "$dog" 2>/dev/null
  grep -h "^watchdog:" "$out/watchdog.log" 2>/dev/null
  echo
  [[ -f $out/summary.txt ]] && cat "$out/summary.txt"
  echo "results: $out (exit $rc)"
  return $rc
}

# =========================================================================================
# Container side
# =========================================================================================

E=/vitrine/node_modules/electron/dist/electron
FAILS=0
SCN=setup
D=/out

pass() { echo "PASS  $SCN: $*" | tee -a /out/summary.txt; }
fail() {
  echo "FAIL  $SCN: $*" | tee -a /out/summary.txt
  FAILS=$((FAILS + 1))
}
note() { echo "NOTE  $SCN: $*" | tee -a /out/summary.txt; }
check() { # check "<description>" <command...>
  local what=$1
  shift
  if "$@"; then pass "$what"; else fail "$what"; fi
}

asnode() { ELECTRON_RUN_AS_NODE=1 "$E" "$@"; }
vt() { ELECTRON_RUN_AS_NODE=1 timeout 30 "$E" /vitrine/bin/vitrine.js "$@"; }
ctl() { vt ctl "$@"; }
ev() { ELECTRON_RUN_AS_NODE=1 timeout 30 "$E" /vitrine/scripts/smoke-eval.mjs "$@"; }
pngstats() { ELECTRON_RUN_AS_NODE=1 "$E" /vitrine/scripts/png-stats.mjs "$@"; }
# jq-ish: jget '<js expression over o>' < file.json
jget() {
  ELECTRON_RUN_AS_NODE=1 "$E" -e '
    const o = JSON.parse(require("fs").readFileSync(0, "utf8"));
    const v = new Function("o", "return (" + process.argv[1] + ")")(o);
    process.stdout.write(typeof v === "string" ? v : JSON.stringify(v));' "$1"
}
truthy() { [[ $1 == true ]]; }

write_config() { # write_config <toml>
  mkdir -p "$VITRINE_HOME/config"
  printf '%s\n' "$1" >"$VITRINE_HOME/config/config.toml"
}

APP_PID=
launch() { # launch <id> [run args...]
  local id=$1
  shift
  # ELECTRON_ENABLE_LOGGING puts renderer console messages (preload errors included) on stderr.
  # --inspect lets scripts/smoke-eval.mjs reach the main process.
  ELECTRON_ENABLE_LOGGING=1 VITRINE_DEBUG=1 "$E" --no-sandbox ${ELECTRON_FLAGS:-} --inspect=127.0.0.1:9229 \
    /vitrine/dist/main/main.js run "$id" "$@" >"$D/electron.log" 2>&1 &
  APP_PID=$!
  local i
  for i in $(seq 1 80); do
    if ctl "$id" status >/dev/null 2>&1; then
      pass "booted; control socket answers (after ~$((i / 2)) s)"
      # ensurePrivateDir: Vitrine creates $VITRINE_HOME/run itself (0700) and refuses a
      # directory with group/other bits, so nothing here may pre-create it with another mode.
      check "runtime dir is private ($(stat -c '%a' "$VITRINE_HOME/run" 2>&1), socket $(stat -c '%a' "$VITRINE_HOME/run/control-$id.sock" 2>&1))" \
        test "$(stat -c '%a' "$VITRINE_HOME/run")" = 700 -a "$(stat -c '%a' "$VITRINE_HOME/run/control-$id.sock")" = 600
      return 0
    fi
    kill -0 "$APP_PID" 2>/dev/null || {
      fail "Electron exited during startup"
      return 1
    }
    sleep 0.5
  done
  fail "no control socket after 40 s"
  return 1
}

wait_loaded() { # wait until the main window is visible, not loading, and painted
  local i state
  for i in $(seq 1 120); do
    state=$(ev '({ loading: win.webContents.isLoading(), visible: win.isVisible() })' 2>/dev/null | jget 'o.loading === false && o.visible === true')
    [[ $state == true ]] && {
      sleep "${1:-1.5}"
      return 0
    }
    sleep 0.5
  done
  return 1
}

check_show() { # check_show <id>: which path of window.ts's show gate fired, from the Vitrine log
  local log="$VITRINE_HOME/state/logs/$1.log" r
  # The lines after the last "starting <id>:" (one launch): "window shown (<why>)" and
  # "theme CSS reached the main frame (applied|served)", with ms since "starting".
  r=$(asnode -e '
    const lines = require("fs").readFileSync(process.argv[1], "utf8").split("\n");
    let o = {};
    for (const l of lines) {
      const t = Date.parse(l.slice(0, 24));
      if (/ starting \S+: Electron /.test(l)) o = { start: t };
      let m;
      if (!o.why && (m = / window shown \((.*)\)$/.exec(l))) { o.why = m[1]; o.shownMs = t - o.start; }
      if (!o.how && (m = / theme CSS reached the main frame \((\w+)\)$/.exec(l))) { o.how = m[1]; o.cssMs = t - o.start; }
    }
    process.stdout.write(JSON.stringify(o));' "$log" 2>/dev/null)
  [[ -n $r ]] || r='{}'
  echo "$r" >"$D/show-path.json"
  note "show path: $(jget '(o.why || "no window shown line") + (o.shownMs != null ? " at " + o.shownMs + " ms" : "") + "; first CSS " + (o.how ? o.how + " at " + o.cssMs + " ms" : "not confirmed")' <<<"$r")"
  # The gate must open on its own (preload ack, or CSS served + 100 ms), not by the 1.5 s or 3 s fallback.
  check "window shown by the first-CSS gate, not a fallback" \
    truthy "$(jget 'typeof o.why === "string" && /theme CSS in place/.test(o.why) && (o.how === "applied" || o.how === "served")' <<<"$r")"
}

quit_app() { # quit_app <id>
  local id=$1 rc sock
  sock="$VITRINE_HOME/run/control-$id.sock"
  ctl "$id" quit >/dev/null 2>&1 || fail "quit command failed"
  if timeout 20 tail --pid="$APP_PID" -f /dev/null; then
    wait "$APP_PID"
    rc=$?
    check "exits cleanly on quit (exit code $rc)" test "$rc" -eq 0
  else
    fail "still running 20 s after quit; killing"
    kill -9 "$APP_PID" 2>/dev/null
  fi
  check "control socket removed on quit" test ! -e "$sock"
}

check_logs() { # check_logs <id>
  local log="$VITRINE_HOME/state/logs/$1.log"
  cp "$log" "$D/vitrine.log" 2>/dev/null
  if grep -q ' ERROR ' "$log" 2>/dev/null; then
    fail "Vitrine log has errors: $(grep ' ERROR ' "$log" | head -3 | tr '\n' ' ')"
  else
    pass "no ERROR lines in the Vitrine log"
  fi
  grep -n ' WARN ' "$log" >"$D/warnings.txt" 2>/dev/null && note "$(wc -l <"$D/warnings.txt") WARN line(s), see $SCN/warnings.txt"
  if grep -Eq 'exports is not defined|Unable to load preload|preload .* failed' "$D/electron.log" "$log" 2>/dev/null; then
    fail "preload failed to load: $(grep -Eh 'exports is not defined|Unable to load preload|preload .* failed' "$D/electron.log" "$log" | head -2 | tr '\n' ' ')"
  else
    pass "preload loaded in the sandbox (no preload errors)"
  fi
}

shot() { # shot <id> <file> → prints png-stats JSON to <file>.json
  local id=$1 file=$2
  if ctl "$id" screenshot "{\"path\":\"$file\"}" >"$file.ctl.json" 2>&1 && [[ -s $file ]]; then
    pngstats "$file" >"$file.json"
    return 0
  fi
  fail "screenshot $file: $(cat "$file.ctl.json")"
  return 1
}

theme_vars_js='JSON.stringify((() => {
  const cs = getComputedStyle(document.documentElement);
  const v = (n) => cs.getPropertyValue(n).trim();
  return { opacity: v("--vitrine-opacity"), scheme: v("--vitrine-scheme"), primary: v("--vitrine-primary"),
    surface: v("--vitrine-surface"), glass0: v("--vitrine-glass-0"), htmlBackground: cs.backgroundColor,
    bridge: window.__vitrine ? Object.keys(window.__vitrine).sort() : null,
    shim: window.__vitrineNotificationShim === true, tab: document.querySelector("[role=tab][aria-selected=true]")?.dataset.tab ?? null };
})())'

# ---- scenarios ------------------------------------------------------------------------

scenario_lab() { # scenario_lab <palette> <expected scheme>
  local palette=$1 scheme=$2 tab vars
  write_config "[theme]
source = \"builtin\"
fallback = \"$palette\""
  launch lab || return
  check "window shown and page loaded" wait_loaded 2
  check_show lab

  ctl lab status >"$D/status.json"
  check "status: palette is builtin $palette" grep -q "$palette" "$D/status.json"
  check "status: visible, dnd off" truthy "$(jget 'o.visible === true && o.dnd === false' <"$D/status.json")"

  ev "page(\`$theme_vars_js\`).then(JSON.parse)" >"$D/theme-vars.json"
  vars=$(cat "$D/theme-vars.json")
  check "--vitrine-* variables resolve ($(jget 'o.opacity + " " + o.scheme + " primary " + o.primary' <<<"$vars"))" \
    truthy "$(jget "o.opacity !== '' && o.primary.startsWith('#') && o.scheme === '$scheme'" <<<"$vars")"
  check "html background is translucent glass-0 ($(jget 'o.htmlBackground' <<<"$vars"))" \
    truthy "$(jget "/rgba\\(.*, 0?\\.\\d+\\)/.test(o.htmlBackground)" <<<"$vars")"
  check "vitrine: page gets __vitrine.openExternal" truthy "$(jget "Array.isArray(o.bridge) && o.bridge.includes('openExternal')" <<<"$vars")"
  check "notification shim installed" truthy "$(jget 'o.shim' <<<"$vars")"

  for tab in mail messages palette glass; do
    ctl lab navigate "{\"url\":\"vitrine://lab/index.html#$tab\"}" >/dev/null
    sleep 1.2
    check "hash #$tab selects the $tab tab" truthy "$(ev "page(\`$theme_vars_js\`).then(JSON.parse)" | jget "o.tab === '$tab'")"
    if shot lab "$D/lab-$tab.png"; then
      check "lab-$tab.png has real transparency ($(jget '"alpha min " + o.alpha.min + ", mean " + o.alpha.mean + ", translucent " + o.translucentShare' <"$D/lab-$tab.png.json"))" \
        truthy "$(jget 'o.hasAlpha && o.alpha.min < 255 && o.translucentShare > 0.05' <"$D/lab-$tab.png.json")"
    fi
  done
  ctl lab navigate '{"url":"vitrine://lab/index.html#mail"}' >/dev/null
  sleep 1

  vt inspect lab --json >"$D/inspect.json" 2>&1
  check "inspect: census ran ($(jget 'o.tokens.length + " tokens, " + o.surfaces.length + " opaque surfaces, " + o.frames + " frame(s)"' <"$D/inspect.json"))" \
    truthy "$(jget 'o.frames >= 1 && o.tokens.length > 0' <"$D/inspect.json")"

  check "toggle-glass → off" truthy "$(ctl lab toggle-glass | jget 'o.glass === false')"
  sleep 1
  if shot lab "$D/glass-off.png"; then
    check "glass off: capture is opaque (alpha min $(jget 'o.alpha.min' <"$D/glass-off.png.json"))" truthy "$(jget 'o.alpha.min === 255' <"$D/glass-off.png.json")"
  fi
  check "toggle-glass → on" truthy "$(ctl lab toggle-glass | jget 'o.glass === true')"
  check "set-opacity 0.5" truthy "$(ctl lab set-opacity '{"opacity":0.5}' | jget 'o.opacity === 0.5')"
  sleep 1
  if shot lab "$D/opacity-50.png"; then
    check "opacity 0.5 is clearer than the default ($(jget 'o.alpha.mean' <"$D/opacity-50.png.json") < $(jget 'o.alpha.mean' <"$D/lab-mail.png.json"))" \
      awk -v a="$(jget 'o.alpha.mean' <"$D/opacity-50.png.json")" -v b="$(jget 'o.alpha.mean' <"$D/lab-mail.png.json")" 'BEGIN { exit !(a < b) }'
  fi
  ctl lab set-opacity '{"opacity":null}' >/dev/null
  check "dnd toggles on" truthy "$(ctl lab dnd | jget 'o.dnd === true')"
  check "status reports dnd" truthy "$(ctl lab status | jget 'o.dnd === true')"
  check "reload-theme" truthy "$(ctl lab reload-theme | jget "o.paletteSource.includes('$palette')")"
  check "screenshot to the default folder" truthy "$(ctl lab screenshot | jget "o.file.includes('/state/screenshots/lab-') && o.width > 0")"
  check "a directory is refused as a screenshot path" truthy "$(ctl lab screenshot '{"path":"~"}' --json | jget 'o.ok === false')"

  quit_app lab
  check_logs lab
}

scenario_probe() {
  mkdir -p /tmp/site
  cat >/tmp/site/index.html <<'HTML'
<!doctype html><html><head><meta charset="utf-8"><title>Probe</title>
<script>
  // Runs before any other page script: the shim must already be in place.
  window.__probe = {
    shimAtParse: window.__vitrineNotificationShim === true,
    notificationPermission: typeof Notification === 'function' ? Notification.permission : 'missing',
    bridge: window.__vitrine ? Object.keys(window.__vitrine).sort() : null,
    subframeAttr: document.documentElement.hasAttribute('data-vitrine-subframe'),
    frames: {},
  };
  addEventListener('message', (e) => { if (e.data && e.data.probeFrame) window.__probe.frames[e.data.probeFrame] = e.data; });
</script>
<style>body { margin: 24px; font: 16px sans-serif } iframe { border: 0; width: 45%; height: 300px }</style>
</head><body><h1>Probe</h1><p>Plain page, generic adapter.</p>
<iframe src="/frame.html?name=same"></iframe>
<iframe src="http://localhost:8099/frame.html?name=cross"></iframe>
</body></html>
HTML
  cat >/tmp/site/frame.html <<'HTML'
<!doctype html><html><head><meta charset="utf-8"><script>
  setTimeout(() => {
    const cs = getComputedStyle(document.documentElement);
    parent.postMessage({
      probeFrame: new URLSearchParams(location.search).get('name'),
      subframeAttr: document.documentElement.hasAttribute('data-vitrine-subframe'),
      rootBackground: cs.backgroundColor,
      vitrinePrimary: cs.getPropertyValue('--vitrine-primary').trim(),
      bridge: typeof window.__vitrine,
    }, '*');
  }, 2000);
</script></head><body><p>frame</p></body></html>
HTML
  asnode -e '
    const fs = require("fs"), path = require("path");
    require("http").createServer((q, s) => {
      const f = path.join("/tmp/site", new URL(q.url, "http://x").pathname);
      fs.readFile(f, (e, d) => { if (e) { s.writeHead(404); s.end(); } else { s.writeHead(200, { "content-type": "text/html" }); s.end(d); } });
    }).listen(8099);' >"$D/http.log" 2>&1 &
  local http=$!
  sleep 0.5
  write_config '[theme]
source = "builtin"
fallback = "vitrine-dusk"

[apps.probe]
name = "Probe"
url = "http://127.0.0.1:8099/index.html"
domains = ["127.0.0.1", "localhost"]
adapter = "generic"
permissions = ["notifications"]
tray = false
keep-alive = false'
  launch probe || {
    kill $http
    return
  }
  check "window shown and page loaded" wait_loaded 3
  check_show probe
  ev 'page("JSON.stringify(window.__probe)").then(JSON.parse)' >"$D/probe.json"
  local p
  p=$(cat "$D/probe.json")
  check "notification shim installed before page scripts" truthy "$(jget 'o.shimAtParse' <<<"$p")"
  check "Notification.permission is granted from the config" truthy "$(jget "o.notificationPermission === 'granted'" <<<"$p")"
  check "remote page bridge has no openExternal ($(jget 'o.bridge.join(",")' <<<"$p"))" truthy "$(jget "Array.isArray(o.bridge) && !o.bridge.includes('openExternal')" <<<"$p")"
  check "top document is not marked as a sub-frame" truthy "$(jget '!o.subframeAttr' <<<"$p")"
  check "same-origin iframe: data-vitrine-subframe set" truthy "$(jget 'o.frames.same && o.frames.same.subframeAttr' <<<"$p")"
  check "cross-origin iframe: data-vitrine-subframe set" truthy "$(jget 'o.frames.cross && o.frames.cross.subframeAttr' <<<"$p")"
  check "iframe roots stay transparent ($(jget 'o.frames.same && o.frames.same.rootBackground' <<<"$p"))" \
    truthy "$(jget "o.frames.same && /rgba\\(0, 0, 0, 0\\)|transparent/.test(o.frames.same.rootBackground)" <<<"$p")"
  check "theme CSS reaches iframes (--vitrine-primary $(jget 'o.frames.cross && o.frames.cross.vitrinePrimary' <<<"$p"))" \
    truthy "$(jget "o.frames.cross && o.frames.cross.vitrinePrimary.startsWith('#')" <<<"$p")"
  check "no bridge in sub-frames" truthy "$(jget "o.frames.same && o.frames.same.bridge === 'undefined'" <<<"$p")"
  ev 'page("new Notification(\"Smoke\", { body: \"test\" }); true")' >/dev/null
  sleep 1
  vt inspect probe --json >"$D/inspect.json" 2>&1
  check "inspect: census over all frames ($(jget 'o.frames' <"$D/inspect.json") frames)" truthy "$(jget 'o.frames >= 3' <"$D/inspect.json")"
  local file
  file=$(jget 'o.file' <"$D/inspect.json")
  cp "$file" "$D/inspect-full.json" 2>/dev/null
  check "page notification went through the shim to main" truthy "$(jget 'o.notifications.window >= 1' <"$D/inspect-full.json")"
  if shot probe "$D/probe.png"; then
    check "generic adapter page is translucent (alpha min $(jget 'o.alpha.min' <"$D/probe.png.json"))" truthy "$(jget 'o.alpha.min < 255' <"$D/probe.png.json")"
  fi
  quit_app probe
  check_logs probe
  kill $http 2>/dev/null
}

scenario_offline() {
  write_config '[theme]
source = "builtin"
fallback = "vitrine-dusk"

[apps.down]
name = "Unreachable"
url = "http://127.0.0.1:9999/"
domains = ["127.0.0.1"]
tray = false
keep-alive = false'
  launch down || return
  wait_loaded 2
  local i url=
  for i in $(seq 1 20); do
    url=$(ctl down status | jget 'o.url')
    [[ $url == vitrine://app/offline.html* ]] && break
    sleep 0.5
  done
  check "failed load shows the offline page" test "${url%%\?*}" = "vitrine://app/offline.html"
  check_show down
  ev 'page("JSON.stringify({ bridge: Object.keys(window.__vitrine || {}).sort(), button: !document.getElementById(\"open-browser\").hidden })").then(JSON.parse)' >"$D/offline.json"
  check "offline page has __vitrine.openExternal" truthy "$(jget "o.bridge.includes('openExternal')" <"$D/offline.json")"
  check "\"Open in browser\" is shown" truthy "$(jget 'o.button' <"$D/offline.json")"
  shot down "$D/offline.png"
  local log="$VITRINE_HOME/state/logs/down.log"
  : >/tmp/xdg-open.log # the xdg-open stub (inside_main) records every external open here
  # A script click has no user gesture: an http(s) open still passes (quiet budget, 2 a minute).
  ev 'page("document.getElementById(\"open-browser\").click(); true")' >/dev/null
  sleep 1
  check "button reaches main and passes isSafeExternal" grep -q 'opening externally (vitrine page): http://127.0.0.1:9999/' "$log"
  # Any other scheme launches another application: it needs a real click or key press in the
  # window within 10 s, used up by one launch (navigation.ts openExternal).
  ev 'page("window.__vitrine.openExternal(\"mailto:smoke@example.invalid\"); true")' >/dev/null
  sleep 0.5
  check "mailto: without a click is refused (gesture gate)" grep -qF 'not opening mailto:… externally (vitrine page): no recent click or key press' "$log"
  # sendInputEvent goes through the renderer's input pipeline, so webContents 'input-event' fires.
  ev '(async () => { for (const type of ["mouseDown", "mouseUp"]) win.webContents.sendInputEvent({ type, x: 6, y: 6, button: "left", clickCount: 1 });
    await new Promise((r) => setTimeout(r, 300)); return page("window.__vitrine.openExternal(\"mailto:smoke@example.invalid\"); true"); })()' >/dev/null
  sleep 0.5
  check "mailto: right after a real click is allowed" grep -qF 'opening externally (vitrine page): mailto:…' "$log"
  ev 'page("window.__vitrine.openExternal(\"mailto:smoke@example.invalid\"); true")' >/dev/null
  sleep 0.5
  check "the click is used up: a second mailto: is refused" test "$(grep -cF 'not opening mailto:… externally (vitrine page): no recent click' "$log")" -ge 2
  cp /tmp/xdg-open.log "$D/xdg-open.log" 2>/dev/null
  check "the OS handler got exactly the two allowed URLs ($(tr '\n' ';' </tmp/xdg-open.log 2>/dev/null))" \
    test "$(cut -d' ' -f2- /tmp/xdg-open.log 2>/dev/null)" = $'http://127.0.0.1:9999/\nmailto:smoke@example.invalid'
  quit_app down
  check_logs down
}

scenario_tray() {
  # Tray badge byte order, unread count from the title, keep-alive hide and focus.
  #
  # Keep-alive windows hide on close only while a StatusNotifier host (Waybar's tray) owns
  # org.kde.StatusNotifierWatcher on the session bus; tray.ts asks busctl, gdbus or dbus-send.
  # The container has no bus, so the first launch gets a stand-in busctl on PATH that answers
  # NameHasOwner with "b true". The second launch has none: closing must quit instead.
  mkdir -p /tmp/fakebus
  printf '#!/bin/sh\necho "b true"\n' >/tmp/fakebus/busctl
  chmod +x /tmp/fakebus/busctl
  mkdir -p /tmp/site
  printf '<!doctype html><title>Tray</title><p>tray probe</p>' >/tmp/site/index.html
  asnode -e '
    const fs = require("fs");
    require("http").createServer((q, s) => fs.readFile("/tmp/site/index.html", (e, d) => { s.writeHead(200, { "content-type": "text/html" }); s.end(d); })).listen(8099);' >/dev/null 2>&1 &
  local http=$! order
  write_config '[theme]
source = "builtin"
fallback = "vitrine-dusk"

[apps.tray]
name = "Tray probe"
url = "http://127.0.0.1:8099/"
domains = ["127.0.0.1"]
tray = true
keep-alive = true'
  local log="$VITRINE_HOME/state/logs/tray.log"
  PATH="/tmp/fakebus:$PATH" launch tray || {
    kill $http
    return
  }
  wait_loaded 1
  check_show tray
  check "StatusNotifier host seen (stand-in busctl): closing hides to the tray" grep -q 'tray host present: closing hides to the tray' "$log"
  # A 1×1 bitmap [0, 0, 255, 255] read back through PNG: red means Electron bitmaps are BGRA.
  order=$(ev "(() => { const img = electron.nativeImage.createFromBitmap(Buffer.from([0, 0, 255, 255]), { width: 1, height: 1 });
    const back = electron.nativeImage.createFromBuffer(img.toPNG()).toBitmap(); return { png: img.toDataURL(), bitmap: [...back] }; })()")
  check "bitmap → PNG → bitmap round trip is stable" truthy "$(jget 'o.bitmap.join(",") === "0,0,255,255"' <<<"$order")"
  printf '%s' "$(jget 'o.png.split(",")[1]' <<<"$order")" | base64 -d >"$D/bgra-probe.png" 2>/dev/null
  check "native bitmaps are BGRA: bytes [0,0,255,255] encode as red" truthy "$(pngstats "$D/bgra-probe.png" | jget "o.meanColor === '#ff0000'")"
  grep -q 'tray icon created' "$VITRINE_HOME/state/logs/tray.log" && pass "tray icon created" || note "no tray icon (no StatusNotifier host)"
  ev 'page("document.title = \"(3) Tray\"; true")' >/dev/null
  sleep 1
  check "unread count from the title" truthy "$(ctl tray status | jget 'o.unread === 3')"
  check "badge drawn without errors" bash -c "! grep -q 'could not draw the unread badge' '$VITRINE_HOME/state/logs/tray.log'"
  ev 'win.close()' >/dev/null
  sleep 1
  check "keep-alive: closing hides the window" truthy "$(ctl tray status | jget 'o.visible === false')"
  ctl tray screenshot '{"path":"/tmp/hidden.png"}' --json >"$D/hidden-shot.json" 2>&1
  check "screenshot of a hidden window is refused at once ($(jget "o.error || \"\"" <"$D/hidden-shot.json"))" truthy "$(jget "o.ok === false && /hidden/.test(o.error)" <"$D/hidden-shot.json")"
  ctl tray focus >/dev/null
  sleep 1
  check "focus shows it again" truthy "$(ctl tray status | jget 'o.visible === true')"
  quit_app tray
  check_logs tray

  # No StatusNotifier host: a hidden window would have no way back, so close quits (exit 0).
  local top=$D rc
  D=$top/no-host
  mkdir -p "$D"
  launch tray || {
    D=$top
    kill $http
    return
  }
  wait_loaded 1
  sleep 1 # the host check is asynchronous
  check "no StatusNotifier host: the log says closing will quit" grep -q 'closing will quit' "$log"
  ev 'win.close()' >/dev/null 2>&1
  if timeout 20 tail --pid="$APP_PID" -f /dev/null; then
    wait "$APP_PID"
    rc=$?
    check "no host: closing a keep-alive window quits cleanly (exit code $rc)" test "$rc" -eq 0
  else
    fail "no host: still running 20 s after the window was closed; killing"
    kill -9 "$APP_PID" 2>/dev/null
  fi
  APP_PID=
  check "no host: control socket removed" test ! -e "$VITRINE_HOME/run/control-tray.sock"
  check_logs tray
  D=$top
  kill $http 2>/dev/null
}

scenario_launcher() {
  # `vitrine run` through the CLI's launcher (src/cli/launcher.ts), as from a terminal, a
  # .desktop file or a niri bind: a detached Electron, watched for up to 1.5 s for an early
  # exit, and the command returns as soon as the app's control socket appears.
  # The CLI runs under Electron-as-Node here (the image has no Node), where it would take
  # itself for the packaged build; the wrapper hides process.versions.electron, so it finds
  # node_modules/electron and dist/main/main.js exactly as under plain Node.
  cat >/tmp/node-mode-cli.js <<'JS'
delete process.versions.electron;
if (process.versions.electron) { process.stderr.write('cannot hide process.versions.electron\n'); process.exit(99); }
require('/vitrine/bin/vitrine.js');
JS
  vtn() { ELECTRON_RUN_AS_NODE=1 VITRINE_DEBUG=1 ELECTRON_ENABLE_LOGGING=1 timeout 30 "$E" /tmp/node-mode-cli.js "$@"; }
  write_config '[theme]
source = "builtin"
fallback = "vitrine-dusk"'
  local rc out pid t0 ms stdio="$VITRINE_HOME/state/logs/lab.stdio.log"
  # 1. Without --no-sandbox, Chromium aborts at once in this container (no user namespaces, no
  #    setuid chrome-sandbox): the launcher must say so with the log tail, not "Started".
  out=$(vtn run lab 2>&1)
  rc=$?
  printf '%s\n' "$out" >"$D/run-sandboxed.txt"
  check "early exit detected (exit $rc): $(grep -o 'lab [A-Za-z0-9 ]* during start-up' <<<"$out" | head -1)" \
    bash -c '[[ $1 -ne 0 && $1 -ne 99 ]] && grep -q "during start-up" <<<"$2"' _ "$rc" "$out"
  check "the report quotes Chromium's reason (sandbox)" grep -qi 'sandbox' "$D/run-sandboxed.txt"
  pkill -f '/vitrine/dist/main/main.js run lab' 2>/dev/null # in case it did not die
  # 2. With the switch: returns once the control socket answers, well before the 1.5 s cap.
  t0=$(date +%s%N)
  out=$(VITRINE_ELECTRON_FLAGS="--no-sandbox ${ELECTRON_FLAGS:-} --inspect=127.0.0.1:9229" vtn run lab 2>&1)
  rc=$?
  ms=$((($(date +%s%N) - t0) / 1000000))
  printf '%s\n' "$out" >"$D/run.txt"
  check "run: \"Started\", exit $rc, returned after ${ms} ms" bash -c '[[ $1 -eq 0 ]] && grep -q "^Started lab" <<<"$2"' _ "$rc" "$out"
  pid=$(grep -o 'pid [0-9]*' <<<"$out" | head -1 | cut -d' ' -f2)
  check "control socket answers" bash -c 'ELECTRON_RUN_AS_NODE=1 timeout 30 "$1" /vitrine/bin/vitrine.js ctl lab status >/dev/null' _ "$E"
  check "window shown and page loaded" wait_loaded 1
  check_show lab
  # 3. A second run focuses the running app over its control socket: no second Electron.
  out=$(vtn run lab 2>&1)
  rc=$?
  check "second run: \"already running; focused it\" (exit $rc)" bash -c '[[ $1 -eq 0 ]] && grep -q "already running; focused it" <<<"$2"' _ "$rc" "$out"
  ctl lab quit >/dev/null 2>&1 || fail "quit command failed"
  if [[ -n $pid ]] && timeout 20 tail --pid="$pid" -f /dev/null; then
    pass "the detached app exits on quit"
  else
    fail "the detached app (pid ${pid:-?}) is still running 20 s after quit"
    pkill -9 -f '/vitrine/dist/main/main.js run lab' 2>/dev/null
  fi
  check "control socket removed on quit" test ! -e "$VITRINE_HOME/run/control-lab.sock"
  cp "$stdio" "$D/electron.log" 2>/dev/null # Electron's output, for check_logs' preload scan
  check_logs lab
}

scenario_hero() {
  # Theme Lab captures at niri column sizes (height = 900 - 2 × 24 px gaps) for
  # scripts/make-hero.mjs, at the default opacity and at 0.62 (theme.opacity in config.toml),
  # on the dark and the light built-in palettes. The config file is watched, so each change
  # re-themes the open window live.
  local palette opacity spec tab w h dir
  launch lab || return
  check "window shown and page loaded" wait_loaded 1
  check_show lab
  for palette in vitrine-dusk vitrine-dawn; do
    for opacity in 0.78 0.62; do
      write_config "[theme]
source = \"builtin\"
fallback = \"$palette\"
opacity = $opacity"
      sleep 1.5
      dir="$D/${palette#vitrine-}-$opacity"
      mkdir -p "$dir"
      check "live config reload: $palette at $opacity" grep -q "\"opacity\": $opacity" <<<"$(ctl lab status)"
      for spec in messages:470:852 mail:840:852 glass:520:852 palette:520:852; do
        IFS=: read -r tab w h <<<"$spec"
        ev "win.setSize($w, $h)" >/dev/null
        ctl lab navigate "{\"url\":\"vitrine://lab/index.html#$tab\"}" >/dev/null
        sleep 1.5
        shot lab "$dir/$tab-${w}x$h.png" || continue
        check "$dir/$tab-${w}x$h.png is ${w}×$h with alpha (mean $(jget 'o.alpha.mean' <"$dir/$tab-${w}x$h.png.json"))" \
          truthy "$(jget "o.width === $w && o.height === $h && o.alpha.min < 255" <"$dir/$tab-${w}x$h.png.json")"
      done
    done
  done
  quit_app lab
  check_logs lab
}

scenario_gmessages() { # scenario_gmessages <palette> <scheme>
  local palette=$1 scheme=$2
  write_config "[theme]
source = \"builtin\"
fallback = \"$palette\""
  launch google-messages --url https://messages.google.com/web/authentication || return
  check "window shown and page loaded" wait_loaded 8
  check_show google-messages
  ev 'win.setSize(1100, 820)' >/dev/null
  sleep 4
  ctl google-messages status >"$D/status.json"
  note "status: $(jget '"url " + o.url + ", title " + o.title' <"$D/status.json")"
  ev "page(\`$theme_vars_js\`).then(JSON.parse)" >"$D/theme-vars.json"
  check "--vitrine-* resolve on messages.google.com" truthy "$(jget "o.primary.startsWith('#')" <"$D/theme-vars.json")"
  check "remote page has no openExternal" truthy "$(jget "Array.isArray(o.bridge) && !o.bridge.includes('openExternal')" <"$D/theme-vars.json")"
  ev 'page(`JSON.stringify((() => {
      const cs = getComputedStyle(document.documentElement);
      const pick = (n) => cs.getPropertyValue(n).trim();
      const qr = document.querySelector("mw-qr-code, [class*=qr-code], [data-e2e-qr-code], canvas, img[src^=data]");
      const r = qr ? qr.getBoundingClientRect() : null;
      return { qr: r ? { tag: qr.tagName.toLowerCase(), x: r.x, y: r.y, w: r.width, h: r.height } : null,
        dpr: devicePixelRatio, bodyBg: getComputedStyle(document.body).backgroundColor,
        matSurface: pick("--mat-sys-surface"), gm3Surface: pick("--gm3-sys-color-surface"), gmSurface: pick("--gm-sys-color-surface") };
    })())`).then(JSON.parse)' >"$D/page.json"
  note "page: $(cat "$D/page.json" | tr -d '\n ' | head -c 400)"
  # Text census: every visible text element's colour, background and the site rules that set
  # its colour (Vitrine's own user-origin sheet isn't in document.styleSheets), plus the
  # elements that still paint a background. For refining src/core/theme/material.ts.
  cat >/tmp/text-census.js <<'JS'
JSON.stringify((() => {
  const rulesFor = (el) => {
    const hits = [];
    const walk = (list) => {
      for (const r of Array.from(list)) {
        if (r instanceof CSSStyleRule) {
          try { if (el.matches(r.selectorText) && r.style.color) hits.push(`${r.selectorText.slice(0, 90)} { color: ${r.style.getPropertyValue('color')} }`); } catch (_) {}
        }
        if (r.cssRules) walk(r.cssRules);
      }
    };
    for (const sheet of Array.from(document.styleSheets)) { try { walk(sheet.cssRules); } catch (_) {} }
    return hits.slice(-3);
  };
  const texts = [];
  const seen = new Set();
  const tw = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (tw.nextNode() && texts.length < 40) {
    const el = tw.currentNode.parentElement;
    const text = tw.currentNode.textContent.trim();
    if (!text || !el || seen.has(el)) continue;
    seen.add(el);
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    const cs = getComputedStyle(el);
    texts.push({ text: text.slice(0, 40), el: el.tagName.toLowerCase() + (typeof el.className === 'string' && el.className ? '.' + el.className.trim().split(/\s+/).slice(0, 3).join('.') : ''), color: cs.color, rules: rulesFor(el) });
  }
  const backgrounds = [];
  for (const el of Array.from(document.querySelectorAll('body, body *'))) {
    const cs = getComputedStyle(el);
    if (cs.backgroundColor === 'rgba(0, 0, 0, 0)') continue;
    const r = el.getBoundingClientRect();
    if (r.width * r.height < 4000) continue;
    backgrounds.push({ el: el.tagName.toLowerCase() + (typeof el.className === 'string' && el.className ? '.' + el.className.trim().split(/\s+/).slice(0, 3).join('.') : ''), bg: cs.backgroundColor, rect: [r.x, r.y, r.width, r.height].map(Math.round) });
  }
  return { prefersDark: matchMedia('(prefers-color-scheme: dark)').matches, bodyClass: document.body.className, texts, backgrounds: backgrounds.slice(0, 40) };
})())
JS
  ev "page(req('fs').readFileSync('/tmp/text-census.js', 'utf8')).then(JSON.parse)" >"$D/text-census.json"
  # Declaration census: site rules that still hard-code Google's palette, and what paints the
  # buttons and any background images / pseudo-elements.
  cat >/tmp/decl-census.js <<'JS'
JSON.stringify((() => {
  const GOOGLE = /#(?:8ab4f8|1a73e8|aecbfa|174ea6|1967d2|d2e3fc|e8f0fe|202124|303134|28292c|35363a|3c4043|5f6368|80868b|9aa0a6|bdc1c6|dadce0|e8eaed|f1f3f4|f8f9fa)\b|rgba?\(\s*(?:138,\s*180,\s*248|26,\s*115,\s*232|32,\s*33,\s*36)/i;
  const decls = [];
  const paints = [];
  const walk = (list, media) => {
    for (const r of Array.from(list)) {
      if (r instanceof CSSStyleRule) {
        for (let i = 0; i < r.style.length; i++) {
          const name = r.style.item(i);
          const value = r.style.getPropertyValue(name).trim();
          if (name.startsWith('--') && GOOGLE.test(value)) decls.push([r.selectorText.slice(0, 100), name, value.slice(0, 60), media]);
          if (/^background(-color|-image)?$/.test(name) && /sign-in|button|footer|header|banner|::?before|::?after/i.test(r.selectorText)) paints.push([r.selectorText.slice(0, 100), name, value.slice(0, 80), media]);
        }
      }
      if (r.cssRules) walk(r.cssRules, r.conditionText || media);
    }
  };
  for (const sheet of Array.from(document.styleSheets)) { try { walk(sheet.cssRules, ''); } catch (_) {} }
  const pseudo = [];
  for (const el of Array.from(document.querySelectorAll('body *'))) {
    for (const p of ['::before', '::after']) {
      const cs = getComputedStyle(el, p);
      if (cs.content !== 'none' && (cs.backgroundColor !== 'rgba(0, 0, 0, 0)' || cs.backgroundImage !== 'none')) {
        const r = el.getBoundingClientRect();
        pseudo.push([el.tagName.toLowerCase() + '.' + String(el.className).split(' ')[0] + p, cs.backgroundColor, cs.backgroundImage.slice(0, 80), [r.x, r.y, r.width, r.height].map(Math.round)]);
      }
    }
    const cs = getComputedStyle(el);
    if (cs.backgroundImage !== 'none' && !cs.backgroundImage.startsWith('url(')) {
      const r = el.getBoundingClientRect();
      pseudo.push([el.tagName.toLowerCase() + '.' + String(el.className).split(' ')[0], 'background-image', cs.backgroundImage.slice(0, 80), [r.x, r.y, r.width, r.height].map(Math.round)]);
    }
  }
  return { decls, paints: paints.slice(0, 80), pseudo: pseudo.slice(0, 40) };
})())
JS
  ev "page(req('fs').readFileSync('/tmp/decl-census.js', 'utf8')).then(JSON.parse)" >"$D/decl-census.json"
  # What paints the faint box behind the footer links (bottom left)?
  ev 'page(`JSON.stringify(document.elementsFromPoint(innerWidth * 0.2, innerHeight - 30).slice(0, 8).map((el) => {
      const cs = getComputedStyle(el);
      return { el: el.tagName.toLowerCase() + "." + String(el.className).split(" ")[0], bg: cs.backgroundColor, backdrop: cs.backdropFilter,
        filter: cs.filter, opacity: cs.opacity, shadow: cs.boxShadow.slice(0, 60), blend: cs.mixBlendMode, position: cs.position };
    }))`).then(JSON.parse)' >"$D/footer-stack.json"
  check "page sees prefers-color-scheme: $scheme" truthy "$(jget "o.prefersDark === ('$scheme' === 'dark')" <"$D/text-census.json")"
  vt inspect google-messages --json >"$D/inspect.json" 2>&1
  check "inspect ran ($(jget 'o.tokens.length + " tokens, " + o.surfaces.length + " opaque surfaces"' <"$D/inspect.json"))" truthy "$(jget 'o.frames >= 1' <"$D/inspect.json")"
  if shot google-messages "$D/gm-glass.png"; then
    check "Google Messages capture is translucent (alpha mean $(jget 'o.alpha.mean' <"$D/gm-glass.png.json"))" truthy "$(jget 'o.alpha.min < 255 && o.translucentShare > 0.05' <"$D/gm-glass.png.json")"
  fi
  ctl google-messages toggle-glass >/dev/null
  sleep 1
  shot google-messages "$D/gm-opaque.png"
  ctl google-messages toggle-glass >/dev/null
  quit_app google-messages
  check_logs google-messages
}

inside_main() {
  export HOME=/tmp/home
  # shell.openExternal runs `xdg-open <url>` (`xdg-email` for mailto:) from PATH. With DISPLAY
  # set, the image's xdg-open asks the x-scheme-handler default, Google Chrome, before it looks
  # at $BROWSER, so a real browser would start inside the container. Stubs record the call in
  # /tmp/xdg-open.log ("<tool> <url>") instead.
  mkdir -p /tmp/stubs
  printf '#!/bin/sh\nprintf "%%s %%s\\n" "${0##*/}" "$*" >>/tmp/xdg-open.log\n' >/tmp/stubs/xdg-open
  cp /tmp/stubs/xdg-open /tmp/stubs/xdg-email
  chmod +x /tmp/stubs/xdg-open /tmp/stubs/xdg-email
  export PATH="/tmp/stubs:$PATH" BROWSER=true
  mkdir -p "$HOME"
  : >/out/summary.txt
  {
    echo "image: $(. /etc/os-release && echo "$PRETTY_NAME"), user $(id -un) ($(id -u))"
    echo "electron: $(cat /vitrine/node_modules/electron/dist/version), flags: ${ELECTRON_FLAGS:-none}"
  } | tee -a /out/summary.txt
  if ! command -v Xvfb >/dev/null; then
    fail "no Xvfb in the image"
    return 1
  fi
  export DISPLAY=:99
  Xvfb :99 -screen 0 1600x1000x24 -nolisten tcp >/out/xvfb.log 2>&1 &
  local xvfb=$! i
  for i in $(seq 1 40); do [[ -e /tmp/.X11-unix/X99 ]] && break; sleep 0.25; done
  [[ -e /tmp/.X11-unix/X99 ]] || {
    fail "Xvfb did not start"
    return 1
  }
  local missing
  missing=$(ldd "$E" 2>/dev/null | awk '/not found/ { print $1 }' | tr '\n' ' ')
  [[ -z $missing ]] || note "ldd: missing libraries: $missing"

  for SCN in "$@"; do
    D=/out/$SCN
    mkdir -p "$D"
    export VITRINE_HOME=/tmp/vh-$SCN
    rm -rf "$VITRINE_HOME"
    echo "---- $SCN" | tee -a /out/summary.txt
    case $SCN in
      lab-dusk) scenario_lab vitrine-dusk dark ;;
      lab-dawn) scenario_lab vitrine-dawn light ;;
      probe) scenario_probe ;;
      offline) scenario_offline ;;
      hero) scenario_hero ;;
      tray) scenario_tray ;;
      launcher) scenario_launcher ;;
      gmessages) scenario_gmessages vitrine-dusk dark ;;
      gmessages-dawn) scenario_gmessages vitrine-dawn light ;;
      *) fail "unknown scenario" ;;
    esac
    [[ -n $APP_PID ]] && kill -9 "$APP_PID" 2>/dev/null
    APP_PID=
    cp -r "$VITRINE_HOME/state" "$D/state" 2>/dev/null
    chmod -R a+rX "$D" 2>/dev/null # test output: let the host user read logs and captures
  done
  SCN=done
  kill "$xvfb" 2>/dev/null
  echo "$FAILS failure(s)" | tee -a /out/summary.txt
  ((FAILS == 0))
}

if [[ ${1:-} == --inside ]]; then
  shift
  inside_main "$@"
else
  host_main "$@"
fi
