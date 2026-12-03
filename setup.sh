#!/bin/bash
# Margin — one-command setup for the personal edition (uses your own Claude subscription).
#
#   curl -fsSL https://raw.githubusercontent.com/aalixn/Margin/main/setup.sh | bash
#
# or, from inside a copy of the repo:   ./setup.sh
#
# It checks for git, Node.js and Claude Code, helps you install what's missing, makes sure
# you're signed in to Claude Code, then builds Margin and puts it in your Applications folder.
# Margin never sees your Claude password: signing in happens in Claude Code, through Anthropic.

set -e

REPO_URL="https://github.com/aalixn/Margin"
DEFAULT_DIR="$HOME/Margin"
NODE_MIN=20

bold=$'\033[1m'; dim=$'\033[2m'; green=$'\033[32m'; yellow=$'\033[33m'; red=$'\033[31m'; reset=$'\033[0m'
step() { printf "\n${bold}%s${reset}\n" "$1"; }
ok()   { printf "  ${green}✓${reset} %s\n" "$1"; }
warn() { printf "  ${yellow}!${reset} %s\n" "$1"; }
fail() { printf "  ${red}✗${reset} %s\n" "$1"; }
# Read answers from the keyboard even when the script itself arrives through a pipe (curl | bash)
ask()  { local reply; printf "  %s " "$1" > /dev/tty; read -r reply < /dev/tty || reply=""; printf "%s" "$reply"; }
confirm() { case "$(ask "$1 [Y/n]")" in [nN]*) return 1 ;; *) return 0 ;; esac; }
stop() { printf "\n%s\n${dim}When that's done, run this setup again.${reset}\n\n" "$1"; exit 1; }

printf "\n${bold}Margin setup${reset} ${dim}(personal edition: runs on your own Claude subscription)${reset}\n"

# ---------------------------------------------------------------------------
step "1. Checking your Mac"
if [ "$(uname -s)" != "Darwin" ]; then
  fail "Margin is a Mac app, and this doesn't look like a Mac."
  exit 1
fi
ok "macOS $(sw_vers -productVersion 2>/dev/null)"

# ---------------------------------------------------------------------------
step "2. git"
if xcode-select -p >/dev/null 2>&1 && command -v git >/dev/null 2>&1; then
  ok "$(git --version)"
else
  fail "git isn't installed yet. It comes with Apple's free Command Line Tools."
  if confirm "Open Apple's installer for them now?"; then
    xcode-select --install >/dev/null 2>&1 || true
    stop "Click Install in the window that just opened (it takes a few minutes)."
  fi
  stop "Install Apple's Command Line Tools by running:  xcode-select --install"
fi

# ---------------------------------------------------------------------------
step "3. Node.js $NODE_MIN or newer"
node_major() { node -v 2>/dev/null | sed -E 's/^v([0-9]+).*/\1/'; }
if command -v node >/dev/null 2>&1 && [ "$(node_major)" -ge "$NODE_MIN" ] 2>/dev/null; then
  ok "Node.js $(node -v)"
else
  if command -v node >/dev/null 2>&1; then fail "Node.js $(node -v) is too old (Margin needs $NODE_MIN or newer)."; else fail "Node.js isn't installed."; fi
  if command -v brew >/dev/null 2>&1 && confirm "Install the current Node.js with Homebrew now?"; then
    brew install node
    hash -r
    if ! command -v node >/dev/null 2>&1 || [ "$(node_major)" -lt "$NODE_MIN" ]; then stop "Node.js still isn't ready. Open a new Terminal window and check with:  node -v"; fi
    ok "Node.js $(node -v)"
  else
    stop "Download the LTS installer from https://nodejs.org, run it, then open a new Terminal window."
  fi
fi

# ---------------------------------------------------------------------------
step "4. Claude Code"
find_claude() { command -v claude 2>/dev/null || { [ -x "$HOME/.local/bin/claude" ] && echo "$HOME/.local/bin/claude"; } || true; }
CLAUDE="$(find_claude)"
if [ -n "$CLAUDE" ]; then
  ok "Claude Code $("$CLAUDE" --version 2>/dev/null | head -1)"
else
  fail "Claude Code isn't installed. Margin uses it to talk to Claude with your subscription."
  if confirm "Install it now with Anthropic's official installer?"; then
    curl -fsSL https://claude.ai/install.sh | bash
    export PATH="$HOME/.local/bin:$PATH"
    CLAUDE="$(find_claude)"
    [ -n "$CLAUDE" ] || stop "Claude Code installed, but this Terminal can't find it yet. Open a new Terminal window."
    ok "Claude Code $("$CLAUDE" --version 2>/dev/null | head -1)"
  else
    stop "Install Claude Code by following https://code.claude.com/docs/en/setup"
  fi
fi

# ---------------------------------------------------------------------------
step "5. Signed in to Claude"
printf "  ${dim}Claude Code needs a Pro, Max or other paid Claude plan (the free plan doesn't include it).${reset}\n"
if [ -n "$ANTHROPIC_API_KEY" ]; then
  warn "ANTHROPIC_API_KEY is set in your Terminal. Margin ignores it and uses your Claude sign-in instead."
fi

check_signed_in() {
  # A tiny real request: the only reliable way to know the sign-in works. Uses a few tokens of your plan.
  local out
  out="$(cd /tmp && env -u ANTHROPIC_API_KEY "$CLAUDE" -p "Reply with exactly: MARGIN_OK" --model haiku 2>&1 || true)"
  case "$out" in *MARGIN_OK*) return 0 ;; esac
  LAST_ERROR="$(printf "%s" "$out" | head -3)"
  return 1
}

printf "  ${dim}Checking (this sends Claude one tiny message)…${reset}\n"
if check_signed_in; then
  ok "Claude Code is signed in and working"
else
  fail "Claude Code isn't signed in yet."
  [ -n "$LAST_ERROR" ] && printf "  ${dim}%s${reset}\n" "$LAST_ERROR"
  printf "\n  Next, Claude Code opens. Type ${bold}/login${reset}, sign in to Claude in your browser,\n  then type ${bold}/exit${reset} to come back here.\n"
  if confirm "Open Claude Code to sign in now?"; then
    (cd /tmp && env -u ANTHROPIC_API_KEY "$CLAUDE" < /dev/tty > /dev/tty 2>&1) || true
    printf "  ${dim}Checking again…${reset}\n"
    if check_signed_in; then
      ok "Signed in"
    else
      [ -n "$LAST_ERROR" ] && printf "  ${dim}%s${reset}\n" "$LAST_ERROR"
      stop "Still not signed in. Run  claude  then  /login  yourself. If your plan doesn't include Claude Code, use the download version of Margin instead (it uses an API key): $REPO_URL/releases"
    fi
  else
    stop "Run  claude  in Terminal and type  /login"
  fi
fi

# ---------------------------------------------------------------------------
step "6. Getting Margin"
if [ -f "./package.json" ] && grep -q '"name": "margin"' ./package.json 2>/dev/null; then
  DIR="$PWD"
  ok "Using this folder: $DIR"
  if [ -d .git ] && confirm "Download the latest version first (git pull)?"; then git pull --ff-only || warn "Couldn't update; carrying on with what's here."; fi
else
  DIR="$DEFAULT_DIR"
  if [ -d "$DIR/.git" ]; then
    ok "Found Margin in $DIR"
    (cd "$DIR" && git pull --ff-only) || warn "Couldn't update; carrying on with what's there."
  elif [ -e "$DIR" ]; then
    stop "$DIR already exists but isn't a copy of Margin. Move it out of the way, or run this setup from inside your Margin folder."
  else
    git clone --quiet "$REPO_URL" "$DIR"
    ok "Downloaded to $DIR"
  fi
fi
cd "$DIR"

# ---------------------------------------------------------------------------
step "7. Building Margin (a few minutes the first time)"
npm install
npm run install-app

printf "\n${green}${bold}Margin-solo is installed.${reset} It's in Applications → Margin-solo and should be open now.\n"
printf "${dim}To update later:  cd \"%s\" && git pull, then quit and reopen Margin.${reset}\n\n" "$DIR"
