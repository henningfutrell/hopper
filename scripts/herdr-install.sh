#!/bin/sh
# The herdr install pack (design.md "The herdr install pack", issue #3483), served by the hopper at /client/herdr. The
# hopper names this one line wherever herdr is missing:
#
#   curl -fsSL '<hopper URL>/client/herdr' | sh
#
# Linux, macOS and WSL2. It installs herdr to ~/.local/bin, where the hopper looks first, puts that directory on the PATH
# of new shells, runs herdr to check it, and ends with exit 0 and a line that starts "herdr-install: ok" only then.
# A herdr that is there and runs is kept: run it as often as you like. No root, no service, nothing asked.
# herdr comes from its own installer (https://herdr.dev/install.sh), which checks the release's SHA-256.
set -eu

INSTALLER=https://herdr.dev/install.sh
MARK='# herdr on PATH (hopper herdr-install)'

say() { printf 'herdr-install: %s\n' "$*"; }
die() { printf 'herdr-install: %s\n' "$*" >&2; exit 1; }

# The version herdr at "$1" says; fails when it does not run or says none.
version_of() {
  said=$("$1" --version 2>/dev/null </dev/null) || return 1
  said=$(printf '%s\n' "$said" | head -n 1)
  case "$said" in *[0-9].[0-9]*) printf '%s\n' "$said" ;; *) return 1 ;; esac
}

# Puts ~/.local/bin on the PATH of new shells: one marked line in the file the user's shell reads, never twice.
# The $HOME and $PATH in the line are for the shell that reads it.
# shellcheck disable=SC2016
keep_on_path() {
  line='export PATH="$HOME/.local/bin:$PATH"'
  case "${SHELL##*/}" in
    zsh) rc="${ZDOTDIR:-$HOME}/.zshrc" ;;
    bash) if [ "$os" = Darwin ]; then rc="$HOME/.bash_profile"; else rc="$HOME/.bashrc"; fi ;;
    fish) rc="${XDG_CONFIG_HOME:-$HOME/.config}/fish/conf.d/herdr.fish"; line='set -gx PATH "$HOME/.local/bin" $PATH' ;;
    *) rc="$HOME/.profile" ;;
  esac
  if [ -f "$rc" ] && grep -qF "$MARK" "$rc"; then return 0; fi
  if mkdir -p "$(dirname "$rc")" 2>/dev/null && printf '\n%s\n%s\n' "$MARK" "$line" 2>/dev/null >>"$rc"; then
    say "added ~/.local/bin to PATH in $rc: open a new shell to use herdr by name"
  else
    say "could not write $rc: add ~/.local/bin to your PATH yourself; the hopper finds herdr without it"
  fi
}

main() {
  SHELL="${SHELL:-/bin/sh}"
  [ -n "${HOME:-}" ] || die 'HOME is not set: run it as the user the jobs run as'
  os=$(uname -s)
  case "$os" in
    Linux|Darwin) ;;
    *) die "$os is not supported: run it on Linux, on macOS, or on Windows inside a WSL2 distro" ;;
  esac
  bin="$HOME/.local/bin"
  # What a shell of the user's finds now, before this script changes its own PATH.
  before=$(command -v herdr 2>/dev/null || true)
  PATH="$bin:$PATH"
  export PATH

  herdr=$(command -v herdr 2>/dev/null || true)
  if [ -n "$herdr" ] && version=$(version_of "$herdr"); then
    say "herdr is installed already at $herdr"
  else
    [ -z "$herdr" ] || say "herdr at $herdr does not run: installing it again"
    command -v curl >/dev/null 2>&1 || die 'curl is not installed: install curl, then run this again'
    tmp=$(mktemp) || die 'could not make a temporary file'
    trap 'rm -f "$tmp"' EXIT
    # Whole on disk before it runs, so a download that stops half way runs nothing.
    curl -fsSL "$INSTALLER" -o "$tmp" || die "could not download $INSTALLER: check this machine's network, then run this again"
    HERDR_INSTALL_DIR="$bin" sh "$tmp" </dev/null || die "herdr's installer failed: its message is above"
    herdr="$bin/herdr"
    [ -x "$herdr" ] || die "herdr's installer ended, but $herdr is not there"
    version=$(version_of "$herdr") || die "herdr is at $herdr, but '$herdr --version' fails: this machine cannot run it"
  fi

  [ "$before" = "$herdr" ] || keep_on_path
  # A joined computer's client runs herdr-claude only with a herdr session unit, which its install line adds.
  units="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
  if [ -f "$units/hopper-client.service" ] && [ ! -f "$units/hopper-client-herdr.service" ]; then
    say "omp can run here now; for herdr-claude too, run the hopper's install line again without the # and the join code"
  fi
  say "ok: $version at $herdr"
}

# Last, so a script that arrives cut short runs nothing.
main "$@"
