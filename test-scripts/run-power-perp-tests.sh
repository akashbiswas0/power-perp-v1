#!/usr/bin/env bash
# power-perp fork: run bankrun TS tests the way upstream's run-anchor-tests.sh does, with the
# adjustments this setup needs (macOS arm64, Node 24, no global ts-mocha):
#   - anchor build with the anchor-test feature (skip with --skip-build)
#   - add metadata.address to the built IDLs from Anchor.toml. That's what
#     `anchor test --skip-build` adds, without starting a local validator.
#   - mocha + ts-node from sdk/node_modules in transpile-only mode (ts-mocha's default)
#   - NODE_OPTIONS=--no-experimental-strip-types: otherwise Node 24 loads .ts files as ES
#     modules and JSON imports fail
#   - ANCHOR_WALLET = keys/test-wallet.json, a throwaway keypair generated if missing
#
# Usage: test-scripts/run-power-perp-tests.sh [--skip-build] [tests/<file>.ts ...]
#        (default test file: tests/powerPerp.ts)
set -euo pipefail
cd "$(dirname "$0")/.."
# shellcheck disable=SC1091
source scripts/toolchain-env.sh

if [ "${1:-}" = "--skip-build" ]; then
  shift
else
  # The pinned Solana 1.16 toolchain (rustc 1.68-dev) can't compile ahash 0.8.11 (it uses
  # BuildHasher::hash_one), which Cargo.lock holds for the SBPF v3 devnet build
  # (scripts/build-program.sh). Build this test binary with ahash 0.8.6, then restore
  # Cargo.lock exactly, even on failure.
  lock_backup="$(mktemp)"
  cp Cargo.lock "$lock_backup"
  trap 'cp "$lock_backup" Cargo.lock; rm -f "$lock_backup"' EXIT
  cargo update -q -p ahash@0.8.11 --precise 0.8.6
  anchor build -- --features anchor-test
  cp "$lock_backup" Cargo.lock
fi

python3 -I - <<'EOF'
import json, re, pathlib
toml = pathlib.Path("Anchor.toml").read_text()
section = re.search(r"\[programs\.localnet\](.*?)(\n\[|\Z)", toml, re.S).group(1)
for name, address in re.findall(r'^(\w+)\s*=\s*"(\w+)"', section, re.M):
    p = pathlib.Path(f"target/idl/{name}.json")
    if p.exists():
        idl = json.loads(p.read_text())
        idl.setdefault("metadata", {})["address"] = address
        p.write_text(json.dumps(idl, indent=2))
EOF

mkdir -p keys
[ -f keys/test-wallet.json ] ||
  solana-keygen new -o keys/test-wallet.json --no-bip39-passphrase --silent >/dev/null
export ANCHOR_WALLET="$PWD/keys/test-wallet.json"

[ $# -gt 0 ] || set -- tests/powerPerp.ts
NODE_OPTIONS=--no-experimental-strip-types \
  TS_NODE_TRANSPILE_ONLY=true \
  TS_NODE_PROJECT="$PWD/tsconfig.json" \
  ./sdk/node_modules/.bin/mocha -r "$PWD/sdk/node_modules/ts-node/register" \
  -t 300000 --exit "$@"
