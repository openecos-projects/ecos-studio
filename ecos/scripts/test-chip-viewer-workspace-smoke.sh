#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SMOKE_SCRIPT="$SCRIPT_DIR/chip-viewer-workspace-smoke.sh"

if [ ! -f "$SMOKE_SCRIPT" ]; then
  echo "missing smoke script: $SMOKE_SCRIPT" >&2
  exit 1
fi

help_output="$(bash "$SMOKE_SCRIPT" --help)"
for expected in "--workspace" "--step" "--out" "--bench-viewport" "--max-viewport-p95-ns" "--max-peak-rss-bytes" "--dry-run" "summary.jsonl" "chipgeom-probe"; do
  if [[ "$help_output" != *"$expected"* ]]; then
    echo "missing help text: $expected" >&2
    exit 1
  fi
done

workspace="$(mktemp -d)"
trap 'rm -rf "$workspace"' EXIT
mkdir -p "$workspace/place_dreamplace/output/geometry"
mkdir -p "$workspace/place_dreamplace/output" "$workspace/12_filler_ecc/output" "$workspace/13_route_ecc/output"
printf "ECCDB\003\000\000" > "$workspace/place_dreamplace/output/design.edb"
printf "ECCDB\003\000\000" > "$workspace/12_filler_ecc/output/design.edb"
printf "ECCDB\003\000\000" > "$workspace/13_route_ecc/output/design.edb"
printf 'schema_version=1\n' > "$workspace/place_dreamplace/output/geometry/geometry.manifest"

dry_run_output="$(
  bash "$SMOKE_SCRIPT" \
    --dry-run \
    --workspace "$workspace" \
    --step place \
    --bench-viewport \
    --iterations 3 \
    --layer 1 \
    --bbox 0 0 10 10 \
    --out /tmp/chip-viewer-workspace-smoke-test
)"
for expected in "cargo run -p chipgeom-probe -- --native" "place_dreamplace" "geometry.manifest" "--bench-viewport" "--layer 1" "--bbox 0 0 10 10" "--iterations 3" "summary.jsonl" "/tmp/chip-viewer-workspace-smoke-test"; do
  if [[ "$dry_run_output" != *"$expected"* ]]; then
    echo "missing dry-run command fragment: $expected" >&2
    exit 1
  fi
done

mkdir -p "$workspace/12_filler_ecc/output/geometry"
mkdir -p "$workspace/13_route_ecc/output"
touch "$workspace/12_filler_ecc/output/design.edb"
touch "$workspace/12_filler_ecc/output/geometry/geometry.manifest"
touch "$workspace/13_route_ecc/output/design.edb"
rm "$workspace/place_dreamplace/output/geometry/geometry.manifest"
dry_run_output="$(bash "$SMOKE_SCRIPT" --workspace "$workspace" --dry-run)"
if [[ "$dry_run_output" != *"--manifest $workspace/12_filler_ecc/output/geometry/geometry.manifest"* ||
      "$dry_run_output" != *"--eccdb $workspace/13_route_ecc/output/design.edb"* ||
      "$dry_run_output" != *"--eccdb $workspace/place_dreamplace/output/design.edb"* ]]; then
  echo "expected standalone ECCDB and companion manifest selection: $dry_run_output" >&2
  exit 1
fi

eccdb_steps=(05_preplace_sizer 10_timing_optimization_sizer 16_post_route_lec_kepler_formal defview)
for step in "${eccdb_steps[@]}"; do
  mkdir -p "$workspace/$step/output"
  touch "$workspace/$step/output/design.edb"
done
dry_run_output="$(bash "$SMOKE_SCRIPT" --workspace "$workspace" --dry-run)"
for step in "${eccdb_steps[@]}"; do
  [[ "$dry_run_output" == *"--eccdb $workspace/$step/output/design.edb"* ]] || {
    echo "missing ECCDB snapshot for $step" >&2
    exit 1
  }
done

# Keep the mock probe independent of the developer's viewer checkout and pin.
mkdir -p "$workspace/bin" "$workspace/native build" "$workspace/ecos/"{scripts,chip-viewer}
cp "$SMOKE_SCRIPT" "$SCRIPT_DIR/chip-viewer-eccdb.sh" "$workspace/ecos/scripts/"
printf '%040d\n' 1 > "$workspace/ecos/chip-viewer/ecc-tools.rev"
cat > "$workspace/bin/cargo" <<'EOF'
#!/usr/bin/env bash
set -eu
[[ "$LD_LIBRARY_PATH" == "$ECCDB_BUILD_DIR:existing" ]]
[[ "$DYLD_LIBRARY_PATH" == "$ECCDB_BUILD_DIR" ]]
[[ "$PATH" == "$ECCDB_BUILD_DIR:"* ]]
[[ "$5" == --native && "$6" == --eccdb && "$7" == */13_route_ecc/output/design.edb && -f "$7" ]]
echo '{"backend":"cxx","shape_count":1,"layer_count":1,"schema_version":3}'
EOF
chmod +x "$workspace/bin/cargo"
(
  unset DYLD_LIBRARY_PATH
  cd "$workspace"
  PATH="$workspace/bin:$PATH" ECCDB_BUILD_DIR="$workspace/native build" LD_LIBRARY_PATH=existing \
    bash ecos/scripts/chip-viewer-workspace-smoke.sh --workspace . --step route --out reports
)
test -s "$workspace/reports/13_route_ecc.chipgeom-probe.json"

set +e
missing_workspace_output="$(bash "$SMOKE_SCRIPT" --dry-run 2>&1)"
missing_workspace_status=$?
set -e
if [ "$missing_workspace_status" -eq 0 ]; then
  echo "expected missing --workspace to fail" >&2
  exit 1
fi
if [[ "$missing_workspace_output" != *"--workspace is required"* ]]; then
  echo "unexpected missing workspace output: $missing_workspace_output" >&2
  exit 1
fi
