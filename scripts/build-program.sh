#!/usr/bin/env bash
# Builds the Drift program for devnet as SBPF v2 and writes target/devnet/drift.so.
#
# Why not deploy-scripts/build-devnet.sh: the pinned Solana 1.16 / Anchor 0.29 toolchain emits
# SBPF v0, and devnet's runtime (Agave 4.5) no longer accepts new deployments of v0 programs
# ("Detected sbpf_version required by the executable which are not enabled"); v1 and v2 are
# enabled there. This uses a newer cargo-build-sbf (Agave 3.0.13 / platform-tools v1.51, the
# installed active_release) with --arch v2 and the same features as build-devnet.sh. The source
# is unchanged; Cargo.lock pins ahash 0.7.8 / 0.8.11, which build on the newer compiler.
#
# Usage: scripts/build-program.sh        (CARGO_BUILD_SBF overrides the cargo-build-sbf binary)
set -euo pipefail
cd "$(dirname "$0")/.."

BUILD_SBF=${CARGO_BUILD_SBF:-$HOME/.local/share/solana/install/active_release/bin/cargo-build-sbf}
"$BUILD_SBF" --version | head -1

if [ "$(uname -s)" = "Darwin" ]; then
  # blake3's build script needs Apple's clang on macOS (see scripts/toolchain-env.sh)
  export CC_aarch64_apple_darwin=/usr/bin/clang CC_x86_64_apple_darwin=/usr/bin/clang
fi

CARGO_TARGET_DIR="$PWD/target/sbpf-v2" "$BUILD_SBF" \
  --manifest-path programs/drift/Cargo.toml \
  --arch v2 \
  --sbf-out-dir target/sbpf-v2/deploy \
  --no-default-features --features no-entrypoint

mkdir -p target/devnet
cp target/sbpf-v2/deploy/drift.so target/devnet/drift.so
python3 -I - <<'EOF'
import struct
data = open("target/devnet/drift.so", "rb").read()
version = struct.unpack_from("<I", data, 48)[0]  # ELF e_flags = SBPF version
assert version == 2, f"expected SBPF v2, got e_flags={version}"
print(f"target/devnet/drift.so: {len(data):,} bytes, SBPF v{version}")
EOF
