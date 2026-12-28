#!/usr/bin/env bash
# Prerequisite: run `swift build -c release` in the fluidaudio_stt directory.
# Run this script from any directory; compilation uses the existing release objects.
set -euo pipefail

package_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
release_dir="$package_dir/.build/release"
sources_dir="$package_dir/.build/checkouts/FluidAudio/Sources"

command -v swiftc >/dev/null || { echo "error: swiftc is required" >&2; exit 1; }
for artifact in FluidAudio.swiftmodule FluidAudio.o MachTaskSelfWrapper.o FastClusterWrapper.o; do
    if [[ ! -e "$release_dir/$artifact" ]]; then
        echo "error: missing $release_dir/$artifact; run 'swift build -c release' in $package_dir first" >&2
        exit 1
    fi
done

output_dir="$(mktemp -d "${TMPDIR:-/tmp}/lct-qualification.XXXXXX")"
trap 'rm -rf -- "$output_dir"' EXIT

swiftc -O -I "$release_dir" \
    -I "$sources_dir/FastClusterWrapper/include" \
    -I "$sources_dir/MachTaskSelfWrapper/include" \
    "$release_dir/FluidAudio.o" \
    "$release_dir/MachTaskSelfWrapper.o" \
    "$release_dir/FastClusterWrapper.o" -lc++ \
    "$package_dir/Sources/fluidaudio-stt/SoloVoiceSamples.swift" \
    "$package_dir/Tests/QualificationTests.swift" \
    -o "$output_dir/test-qualification"
"$output_dir/test-qualification"

swiftc -O \
    "$package_dir/Sources/fluidaudio-stt/SortformerVoiceClips.swift" \
    "$package_dir/Tests/SortformerVoiceClipsTests.swift" \
    -o "$output_dir/test-sortformer-voice-clips"
"$output_dir/test-sortformer-voice-clips"
