#!/usr/bin/env bash
# Local validator that mirrors the devnet setup for the SOL² market:
#   - our program (target/devnet/drift.so) at its program ID, upgrade authority = keys/admin.json
#   - cloned from devnet: Pyth's receiver, push-oracle and Wormhole programs, the receiver
#     config, Wormhole guardian sets 0 and 1, treasury 0, and the SOL/USD sponsored feed account
#   - the admin wallet as the genesis mint, so it has local SOL
#
# Modes:
#   (default)       starts at devnet's current slot, so oracle ages are realistic. Trading needs
#                   fresh prices: set PYTH_API_KEY and run `yarn post:price` / `yarn crank`.
#   --static-price  starts ~200k slots (~22 h) before the cloned feed's posted slot. Drift then
#                   reads a negative oracle delay, i.e. a fresh constant price, so scripts and the
#                   UI can be tested without a Pyth API key. The SOL price never moves.
#
# Usage: scripts/start-localnet.sh [--static-price]     (runs in the foreground; Ctrl-C stops)
# Then:  cd scripts && CLUSTER=localnet yarn setup
set -euo pipefail
cd "$(dirname "$0")/.."

PROGRAM_ID=7GGVoVmVhKgb81Aosm3oauPyWbV6Zd6BgS1Qth715kAX
PROGRAM_SO=${PROGRAM_SO:-target/devnet/drift.so} # build: scripts/build-program.sh
FEED=7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE # Pyth SOL/USD sponsored feed, shard 0
# Needs an Agave validator with --clone-upgradeable-program (Solana 1.16 lacks it).
VALIDATOR=${SOLANA_VALIDATOR:-$HOME/.local/share/solana/install/active_release/bin/solana-test-validator}

if [ ! -f "$PROGRAM_SO" ]; then
  echo "build first: scripts/build-program.sh (writes target/devnet/drift.so)" >&2
  exit 1
fi
ADMIN=$(solana address -k keys/admin.json)

if [ "${1:-}" = "--static-price" ]; then
  POSTED=$(solana account "$FEED" --url devnet --output json | python3 -I -c '
import json, sys, base64, struct
raw = base64.b64decode(json.load(sys.stdin)["account"]["data"][0])
off = 8 + 32
off += 1 + (1 if raw[off] == 0 else 0)  # VerificationLevel (Partial has a u8 field)
off += 32 + 8 + 8 + 4 + 8 + 8 + 8 + 8   # PriceFeedMessage
print(struct.unpack_from("<Q", raw, off)[0])')
  WARP=$((POSTED - 200000))
  echo "static-price mode: feed posted at slot $POSTED, starting at $WARP"
else
  WARP=$(solana slot --url devnet)
  echo "realistic mode: starting at devnet slot $WARP"
fi

# Default ledger limit (10,000 shreds) and warn-level logs keep test-ledger small: a 50M-shred
# limit plus info logs of every RPC poll filled the disk (6.7 GB ledger, 464 MB log in ~1 h).
export RUST_LOG=${RUST_LOG:-solana=warn,agave=warn}
exec "$VALIDATOR" --reset --quiet --ledger test-ledger \
  --url devnet --warp-slot "$WARP" \
  --mint "$ADMIN" \
  --upgradeable-program "$PROGRAM_ID" "$PROGRAM_SO" "$ADMIN" \
  --clone-upgradeable-program rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ \
  --clone-upgradeable-program pythWSnswVUd12oZpeFP8e9CVaEqJg25g1Vtc2biRsT \
  --clone-upgradeable-program HDwcJBJXjL9FpJ7UBsYBtaDjsBUhuLCUYoz3zr8SWWaQ \
  --clone DaWUKXCyXsnzcvLUyeJRWou8KTn7XtadgTsdhJ6RHS7b \
  --clone C7RmcKdjeFscYSyekkmCjvHcnBQd7qJDkeB9RmRtuB3L \
  --clone 8d9szTd157GKCLcxBqiLUgB7mek3v65rbsy2ErRyjwQ5 \
  --clone 8hQfT7SVhkCrzUSgBq6u2wYEt1sH3xmofZ5ss3YaydZW \
  --clone "$FEED"
