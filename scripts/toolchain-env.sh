#!/usr/bin/env bash
# Toolchain for this Drift fork, matching upstream CI (.github/workflows/main.yml):
#   Solana 1.16.27 | Rust 1.70.0 (host) | Anchor 0.29.0 | Node 24.x
#
# Usage, in each new shell:   source scripts/toolchain-env.sh
#
# This changes PATH for the current shell only. The global Solana active_release, the avm
# default, the rustup default and the nvm default are left alone, so other projects keep
# their own toolchains.
#   - Solana 1.16.27: side-by-side install, put first on PATH below
#   - Rust 1.70.0:    rust-toolchain.toml at the repo root
#   - Anchor 0.29.0:  [toolchain] anchor_version in Anchor.toml (resolved by the avm proxy)
#   - Node 24:        nvm, below

SOLANA_1_16_BIN="$HOME/.local/share/solana/install/releases/1.16.27/solana-release/bin"
if [ ! -x "$SOLANA_1_16_BIN/solana" ]; then
  echo "Solana 1.16.27 not found at $SOLANA_1_16_BIN (see README for the install steps)" >&2
  return 1 2>/dev/null || exit 1
fi
export PATH="$SOLANA_1_16_BIN:$PATH"

if [ -s "$HOME/.nvm/nvm.sh" ]; then
  . "$HOME/.nvm/nvm.sh"
  nvm use 24 >/dev/null || echo "nvm: Node 24 not installed (run: nvm install 24)" >&2
fi
