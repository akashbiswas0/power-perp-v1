#!/usr/bin/env bash
# Runs the program's Rust unit tests the way upstream CI does: `cargo test --lib`.
#
# On Apple Silicon, Drift's zero-copy test fixtures panic with bytemuck's
# TargetAlignmentGreaterAndInputNotAligned. u128 is 16-byte aligned on aarch64 but 8-byte
# aligned on x86_64 under Rust 1.70, which is what CI runs, so the byte buffers built by the
# tests are misaligned only on arm64 hosts. This affects host-side tests only, not the SBF
# program. Upstream's README works around it by switching the *global* rustup default to
# x86_64. This script uses the x86_64 toolchain for this one command instead (under Rosetta),
# so other projects keep their own defaults.
#
# Usage: scripts/cargo-test.sh [extra cargo test args]
set -euo pipefail
cd "$(dirname "$0")/.."

TOOLCHAIN=$(sed -nE 's/^channel *= *"([^"]+)".*/\1/p' rust-toolchain.toml)
if [ "$(uname -s)" = "Darwin" ] && [ "$(uname -m)" = "arm64" ]; then
  TOOLCHAIN="${TOOLCHAIN}-x86_64-apple-darwin"
  if ! rustup toolchain list | grep -q "^${TOOLCHAIN}"; then
    # --force-non-host: rustup won't install an x86_64 toolchain on arm64 without it (runs under Rosetta)
    rustup toolchain install "$TOOLCHAIN" --profile minimal --force-non-host
  fi
fi

exec cargo "+${TOOLCHAIN}" test --lib "$@"
