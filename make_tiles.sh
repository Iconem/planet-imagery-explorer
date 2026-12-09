#!/bin/sh
# Build data/footprints.pmtiles from build/footprints.geojsonl.
# tippecanoe runs in a container, so nothing is installed on the host.
# Re-running replaces the file (--force), so this is the only step needed
# after prepare_data.py.
#
#   -Z0 -z13                  zoom range. z0 is the whole world in one tile,
#                             so footprints are visible even at world view.
#   --drop-densest-as-needed  thins the busiest tiles instead of growing them
#   --maximum-tile-bytes      the cap that makes the line above actually kick
#                             in. Without it a tile holding thousands of
#                             overlapping footprints grows without bound and
#                             the build takes hours instead of minutes.
#   --simplification=4        lighter polygon outlines at low zoom
#   -l footprints             the source-layer name app.js expects
set -e
# Git Bash on Windows rewrites container paths into Windows paths - stop it
export MSYS_NO_PATHCONV=1

docker build -q -f Dockerfile.tiles -t tippecanoe-local .
docker run --rm -v "$(pwd):/w" -w /w tippecanoe-local \
  tippecanoe -o data/footprints.pmtiles \
    -l footprints \
    -Z0 -z13 \
    --drop-densest-as-needed \
    --maximum-tile-bytes=500000 \
    --simplification=4 \
    --force \
    build/footprints.geojsonl
echo "OK -> data/footprints.pmtiles"
