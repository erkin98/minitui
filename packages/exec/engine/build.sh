#!/usr/bin/env bash
# Builds engine.wasm from glue.c and the vendored quickjs-ng source.
#   build.sh           writes engine.wasm; put the new hashes into checksums.json in the same change
#   build.sh --check   builds beside it and fails unless the committed engine.wasm is the same file
# Needs zig 0.17.1: another version may give other bytes. Repeated builds with it (x86_64 Linux) gave
# the same file each time, so equal bytes show that the committed file comes from this source.
set -euo pipefail
cd "$(dirname "$0")"

case "${1:-}" in
  '' | --check) ;;
  *)
    echo "usage: build.sh [--check]" >&2
    exit 2
    ;;
esac

# quickjs-ng 0.18.0, quickjs-amalgam.zip from its release page
# (sha256 6c05066a6b62b483e2ba0f83d7a16688c6958182b214bfd693529434cef84a9e), unchanged.
sums=$(sed -n 's/^ *"\(vendor[^"]*\)": "\([0-9a-f]\{64\}\)".*/\2  \1/p' checksums.json)
if [ "$(wc -l <<<"$sums")" != 2 ]; then
  echo "checksums.json must hold one line for each of the two vendor files" >&2
  exit 1
fi
sha256sum --check --quiet <<<"$sums"

if [ "$(zig version)" != 0.17.1 ]; then
  echo "build.sh needs zig 0.17.1, found $(zig version)" >&2
  exit 1
fi

work=$PWD/.build
trap 'rm -rf "$work"' EXIT
mkdir -p "$work"
export ZIG_GLOBAL_CACHE_DIR=$work/global ZIG_LOCAL_CACHE_DIR=$work/local
zig cc -target wasm32-wasi -O2 -s -mexec-model=reactor \
  -Wl,--max-memory=67108864 -Wl,-z,stack-size=1048576 \
  -DNDEBUG -w glue.c vendor/quickjs-amalgam.c -o "$work/engine.wasm"
chmod 644 "$work/engine.wasm"

if [ "${1:-}" = --check ]; then
  if ! cmp "$work/engine.wasm" engine.wasm; then
    echo "engine.wasm does not come from this source" >&2
    exit 1
  fi
  echo "engine.wasm matches the source"
else
  mv "$work/engine.wasm" engine.wasm
fi
sha256sum engine.wasm
