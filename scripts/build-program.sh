#!/usr/bin/env bash
# Builds the Drift program for devnet as SBPF v3 and writes target/devnet/drift.so.
#
# Why not deploy-scripts/build-devnet.sh: the pinned Solana 1.16 / Anchor 0.29 toolchain emits
# SBPF v0, and devnet (Agave 4.5) has SIMD-0500 active, which disables new deployments of SBPF
# v0, v1 and v2 programs: the loader fails with "Detected sbpf_version required by the
# executable which are not enabled" (checked for v0 and v2 by simulating the deploy). Programs
# already deployed keep running. Devnet also requires the final v3 ELF layout (SIMD-0189): a
# v3 build from platform-tools v1.51 is rejected with "invalid file header", while v1.57's
# output is accepted (checked with a small probe program). So this uses the installed
# cargo-build-sbf (Agave 3.0.13) with --tools-version v1.57 (rustc 1.95) and --arch v3, and the
# same features as build-devnet.sh. The source is unchanged; Cargo.lock pins ahash 0.7.8 /
# 0.8.11, which build on the newer compiler. Deploy with scripts/deploy-program.ts: the 3.0.13
# CLI can't parse the final v3 format.
#
# Usage: scripts/build-program.sh              devnet build (platform-tools v1.57) → target/devnet/drift.so
#        scripts/build-program.sh --local-test  v3 build with platform-tools v1.51 →
#                                               target/sbpf-v3/deploy/drift.so, which the local
#                                               validator (Agave 3.0.13) can run; same source.
#        CARGO_BUILD_SBF overrides the cargo-build-sbf binary.
set -euo pipefail
cd "$(dirname "$0")/.."

if [ "${1:-}" = "--local-test" ]; then
  BUILD_SBF=${CARGO_BUILD_SBF:-$HOME/.local/share/solana/install/active_release/bin/cargo-build-sbf}
  [ "$(uname -s)" = "Darwin" ] && export CC_aarch64_apple_darwin=/usr/bin/clang CC_x86_64_apple_darwin=/usr/bin/clang
  CARGO_TARGET_DIR="$PWD/target/sbpf-v3" "$BUILD_SBF" --tools-version v1.51 \
    --manifest-path programs/drift/Cargo.toml --arch v3 --sbf-out-dir target/sbpf-v3/deploy \
    --no-default-features --features no-entrypoint
  echo "local test build: PROGRAM_SO=target/sbpf-v3/deploy/drift.so scripts/start-localnet.sh --static-price"
  exit 0
fi

BUILD_SBF=${CARGO_BUILD_SBF:-$HOME/.local/share/solana/install/active_release/bin/cargo-build-sbf}
"$BUILD_SBF" --version | head -1

if [ "$(uname -s)" = "Darwin" ]; then
  # blake3's build script needs Apple's clang on macOS (see scripts/toolchain-env.sh)
  export CC_aarch64_apple_darwin=/usr/bin/clang CC_x86_64_apple_darwin=/usr/bin/clang
fi

CARGO_TARGET_DIR="$PWD/target/sbpf-v3-pt157" "$BUILD_SBF" \
  --tools-version v1.57 \
  --manifest-path programs/drift/Cargo.toml \
  --arch v3 \
  --sbf-out-dir target/sbpf-v3-pt157/deploy \
  --no-default-features --features no-entrypoint

mkdir -p target/devnet
cp target/sbpf-v3-pt157/deploy/drift.so target/devnet/drift.so
python3 -I - <<'EOF'
import struct
data = open("target/devnet/drift.so", "rb").read()
version = struct.unpack_from("<I", data, 48)[0]  # ELF e_flags = SBPF version
machine = struct.unpack_from("<H", data, 18)[0]
entry = struct.unpack_from("<Q", data, 24)[0]
assert version == 3, f"expected SBPF v3, got e_flags={version}"
# final v3 layout (what devnet accepts): EM_BPF and bytecode mapped at 0x1_0000_0000
assert machine == 247 and entry >= 0x1_0000_0000, f"not the final v3 layout: machine={machine} entry={entry:#x}"
print(f"target/devnet/drift.so: {len(data):,} bytes, SBPF v{version}")
EOF
