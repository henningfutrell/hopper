#!/bin/sh
# The hopper client's install (design.md "Joining a machine", issue #308), served by the hopper at
# /client/install, so the one line Add machine shows is all a computer needs:
#
#   curl -fsSL '<hopper URL>/client/install' | sh -s -- '<hopper URL>#<join code>' [name]
#
# Checks node >= 24 (on PATH, else from nvm), installs the hopper's own client release to ~/.local/lib/hopper-client,
# joins the hopper with the code (the machine's link key stays in ~/.config/hopper-client, mode 600),
# and runs the client and its herdr session as the user units hopper-client and hopper-client-herdr.
# herdr is needed only by herdr-claude: with none on PATH it says so and runs the client alone, for the
# print-mode executors (issue #3466).
# Nothing inbound: the client dials in to the hopper's URL. Re-running installs the release again and
# keeps the machine's link key, so it stays the same machine.
#
#   curl -fsSL '<hopper URL>/client/install' | sh -s -- '<hopper URL>'
#
# with no join code reinstalls the client of a computer that joined already: the hopper's release written
# over the old one, then the client restarted (issue #545, the line Machines shows for a client the hopper
# could not update). It joins nothing.
set -eu

die() { printf 'hopper-client install: %s\n' "$*" >&2; exit 1; }

line="${1:-}"
case "$line" in
  http://*'#'*|https://*'#'*) reinstall= ;;
  http://*|https://*) reinstall=1 ;;
  *) die "usage: curl -fsSL '<hopper URL>/client/install' | sh -s -- '<hopper URL>#<join code>' [name] (copy the line from Add machine)" ;;
esac
url="${line%%#*}"
name="${2:-}"
if [ -n "$reinstall" ] && [ ! -f "${HOPPER_CLIENT_DIR:-$HOME/.config/hopper-client}/link.json" ]; then
  die "this computer has not joined a hopper: run the line from Add machine, with its join code"
fi

new_enough() { command -v node >/dev/null 2>&1 && node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 24 ? 0 : 1)'; }
# nvm puts its node on PATH in interactive shells only, and this is a plain sh (issue #3468): with no node on
# PATH, or an old one, the newest version nvm holds goes first on PATH.
if ! new_enough; then
  for nvm in "${NVM_DIR:-}" "${XDG_CONFIG_HOME:+$XDG_CONFIG_HOME/nvm}" "$HOME/.nvm"; do
    [ -n "$nvm" ] || continue
    newest=$(for bin in "$nvm"/versions/node/v*/bin; do
      if [ -x "$bin/node" ]; then bin="${bin%/bin}"; printf '%s\n' "${bin##*/v}"; fi
    done | sort -t. -k1,1n -k2,2n -k3,3n | tail -n 1)
    if [ -n "$newest" ]; then PATH="$nvm/versions/node/v$newest/bin:$PATH"; export PATH; break; fi
  done
fi
command -v node >/dev/null 2>&1 || die 'node is not installed, or not on the PATH of this shell: install Node.js 24 or later (https://nodejs.org)'
new_enough || die "node $(node --version) is too old: install Node.js 24 or later (https://nodejs.org)"
node=$(command -v node)
units="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
# herdr where the hopper's herdr pack puts it, which a shell opened before that has not on PATH (issue #3483).
if ! command -v herdr >/dev/null 2>&1 && [ -x "$HOME/.local/bin/herdr" ]; then PATH="$HOME/.local/bin:$PATH"; export PATH; fi
if ! herdr=$(command -v herdr 2>/dev/null); then
  herdr=
  # A herdr session of the hopper's is set up here, and may hold jobs: never left half in place.
  [ ! -f "$units/hopper-client-herdr.service" ] \
    || die "herdr is not on PATH, and this computer runs the unit hopper-client-herdr: put herdr on PATH, or remove $units/hopper-client-herdr.service to run the client without it"
  printf '%s\n' 'hopper-client install: herdr is not on PATH: herdr-claude does not run here, nor does omp, only executors that need no herdr (claude, codex, cursor-agent, opencode).' \
    "  Give this machine only those: in the hopper's UI, Machines, Edit. Until then it shows offline." \
    '  To run herdr-claude or omp here, install herdr, then run the install line again without the # and the join code:' \
    "    curl -fsSL '${url%/}/client/herdr' | sh" >&2
fi

lib="$HOME/.local/lib/hopper-client"
# The hopper's client release, written whole beside the install, then swapped in.
node --input-type=module -e '
  import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
  const [url, lib] = process.argv.slice(1);
  const res = await fetch(new URL("/client/release", url));
  if (!res.ok) { console.error(`hopper-client install: ${url} answered ${res.status} for its client release`); process.exit(1); }
  const { id, files } = await res.json();
  rmSync(`${lib}.next`, { recursive: true, force: true });
  mkdirSync(`${lib}.next`, { recursive: true, mode: 0o755 });
  for (const [name, text] of Object.entries(files)) writeFileSync(`${lib}.next/${name}`, text, { mode: 0o644 });
  rmSync(lib, { recursive: true, force: true });
  renameSync(`${lib}.next`, lib);
  console.log(`hopper-client install: client release ${id} in ${lib}`);
' "$url" "$lib"

if [ -n "$reinstall" ]; then :; elif [ -n "$name" ]; then node "$lib/main.ts" join "$line" "$name"; else node "$lib/main.ts" join "$line"; fi

if ! command -v systemctl >/dev/null 2>&1 || ! systemctl --user show-environment >/dev/null 2>&1; then
  [ -n "$reinstall" ] && printf '%s\n' 'hopper-client install: no systemd user session here; restart the client yourself to run it (stop it, and the loop that runs it starts it again)'
  # The client exits 75 after the hopper loads a new release into it: whatever runs it starts it again.
  printf '%s\n' 'hopper-client install: no systemd user session here; run the client yourself (restarted after a release load, exit 75):' \
    ${herdr:+"  $herdr --session hopper-client server &"} "  cd && while :; do $node $lib/main.ts; [ \$? -eq 75 ] || break; done"
  exit 0
fi
mkdir -p "$units"
# The client's PATH: herdr, node, and each agent CLI found here, whose print-mode turns run in the client's own process.
path=
add_dir() { case ":$path:" in *":$1:"*) ;; *) path="${path:+$path:}$1" ;; esac; }
[ -z "$herdr" ] || add_dir "$(dirname "$herdr")"
add_dir "$(dirname "$node")"
add_dir "$HOME/.local/bin"
for agent in claude codex cursor-agent omp opencode; do
  if at=$(command -v "$agent" 2>/dev/null); then add_dir "$(dirname "$at")"; fi
done
for dir in /usr/local/bin /usr/bin /bin; do add_dir "$dir"; done
wants=
if [ -n "$herdr" ]; then
wants='Wants=hopper-client-herdr.service
'
cat > "$units/hopper-client-herdr.service" <<UNIT
[Unit]
Description=hopper client's herdr session: where a hopper's jobs on this machine run (design.md "Joining a machine")

[Service]
Type=simple
ExecStart=$herdr --session hopper-client server
Environment="PATH=$path"
# The panes herdr opens must not inherit a Claude child-session marker.
UnsetEnvironment=CLAUDECODE CLAUDE_CODE_ENTRYPOINT CLAUDE_CODE_SSE_PORT CLAUDE_CODE_CHILD_SESSION
Restart=always
RestartSec=5

[Install]
WantedBy=default.target
UNIT
fi
cat > "$units/hopper-client.service" <<UNIT
[Unit]
Description=hopper client: this machine dialled in to a hopper (design.md "Joining a machine")
${wants}After=network-online.target${herdr:+ hopper-client-herdr.service}

[Service]
Type=simple
ExecStart=$node $lib/main.ts
Environment="PATH=$path"
Restart=always
RestartSec=5
KillSignal=SIGTERM
TimeoutStopSec=10
NoNewPrivileges=true

[Install]
WantedBy=default.target
UNIT
systemctl --user daemon-reload
[ -z "$herdr" ] || systemctl --user enable --now hopper-client-herdr.service
systemctl --user enable hopper-client.service
systemctl --user restart hopper-client.service
if [ "$(loginctl show-user "$(id -un)" -p Linger --value 2>/dev/null || echo no)" != yes ]; then
  echo 'hopper-client install: lingering is off, so the client stops when you log out: loginctl enable-linger'
fi
echo 'hopper-client install: done; it shows in the hopper'"'"'s Machines view, online, in a few seconds'
