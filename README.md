# Planet Imagery Explorer

A read-only map of what satellite imagery exists over the UNESCO World
Heritage List.

Live: <https://pt-imagery-explorer.prod.heritagewatch.ai>

It answers one question — **do we have pictures of this place, and when?** —
across 1 247 UNESCO sites, their 6 219 individual components, and 222 536
SkySat and Pelican scene footprints.

---

## This project only displays. It does not search.

That distinction matters:

|                        | This repo                                | The search project                                  |
| ---------------------- | ---------------------------------------- | --------------------------------------------------- |
| What it does           | shows a catalogue that was already built | queries Planet's Data API and builds that catalogue |
| Needs a Planet API key | **no**                                   | yes                                                 |
| Can spend quota        | **no**                                   | yes (when ordering imagery)                         |
| Runs                   | in a browser, from a container           | on a laptop, from the command line                  |

There is no API key anywhere in this repository, and the app never contacts
Planet. It reads four static files produced elsewhere. Nobody using the map
can run a search, order imagery, or spend quota.

---

## What you can do with it

- See which sites have imagery, which have some, and which have none.
- Move a date range and watch the colours change: a site turns amber when it
  has imagery, but none inside the period you selected.
- Draw the actual scene footprints as outlines and click any of them for the
  acquisition date, cloud cover, satellite and local time of day.
- Filter by cloud cover, time of day, satellite, minimum scene count, coverage
  completeness, and the UNESCO danger list.
- Read the bottom timeline: blue bars are scenes in the catalogue, green dots
  are images we have already **downloaded to disk**. Click a bar to zoom to
  that month.
- Search any place or address to fly there.

### The colours

|           | Site ring / component dot              |
| --------- | -------------------------------------- |
| **blue**  | has imagery inside the selected period |
| **amber** | has imagery, but none in this period   |
| **red**   | nothing in the catalogue at all        |

Big ring = a UNESCO site. Small dot = one component of that site.

---

## The data

Four files, not in git (`footprints.pmtiles` alone is 119 MB, over GitHub's
limit). They live on the server and are mounted into the container at runtime.

| File                 | Size   | What                                                 |
| -------------------- | ------ | ---------------------------------------------------- |
| `footprints.pmtiles` | 119 MB | 222 536 scene outlines as vector tiles               |
| `components.geojson` | 2.8 MB | 6 219 component points + the months each has imagery |
| `sites.geojson`      | 0.6 MB | 1 247 site points + per-site rollup                  |
| `downloaded.json`    | 15 KB  | which acquisitions are on disk, by site              |

**Catalogue and downloaded are different things.** A blue bar means Planet has
the scene and we are licensed to fetch it. A green dot means the GeoTIFF is
already on our disk. `downloaded.json` only lists an acquisition if its folder
still contains a `.tif`, so it cannot claim files that were deleted.

### Refreshing it after a new search

No rebuild, no redeploy — the data is mounted, not baked in.

    python prepare_data.py          # gpkg + CSVs -> the 3 json files (~2 min)
    bash make_tiles.sh              # -> footprints.pmtiles (~12 min, needs Docker)
    scp data/* user@vm:/mnt/2tb-disk/apps/planet-imagery-explorer/

Then refresh the browser.

---

## Running it locally

    python serve.py                 # http://localhost:8077

`python -m http.server` will **not** work: PMTiles reads the 119 MB archive in
small byte ranges, and that server ignores `Range` headers. `serve.py` and
nginx both answer `206 Partial Content` properly.

To test the real container instead:

    docker compose up -d --build    # http://localhost:8080
    docker compose down

---

## The files

| File                           | Role                                                                   |
| ------------------------------ | ---------------------------------------------------------------------- |
| `site/index.html`              | the page: panel, filters, timeline                                     |
| `site/app.js`                  | all the logic — layers, filters, colouring, timeline, search           |
| `site/basemap.json`            | MapLibre style (Positron Indigo, HeritageWatch colours)                |
| `nginx.conf`                   | serves the app; `Accept-Ranges` on `/data/` is what makes PMTiles work |
| `Dockerfile`                   | the published image: nginx + the three `site/` files, ~1 MB of app     |
| `docker-compose.yml`           | **local only** — builds from source, mounts `./data`                   |
| `docker-compose.vm.yml`        | reference copy of the production stack (see below)                     |
| `prepare_data.py`              | builds `sites.geojson`, `components.geojson`, `downloaded.json`        |
| `make_tiles.sh`                | builds `footprints.pmtiles` with tippecanoe, in a container            |
| `Dockerfile.tiles`             | compiles tippecanoe; used only by `make_tiles.sh`                      |
| `serve.py`                     | local dev server with HTTP range support                               |
| `.github/workflows/deploy.yml` | on push to `main`: build the image, push to GHCR                       |
| `DEPLOY.md`                    | the deployment walkthrough                                             |

### About `docker-compose.vm.yml`

Nothing reads it automatically. The production stack was pasted by hand into
Portainer, which stores its own copy. This file is the version-controlled
record of what is deployed — keep it in step with Portainer when you change
either one.

---

## Deployment, in one paragraph

Pushing to `main` makes GitHub Actions build the image and push it to
`ghcr.io/iconem/planet-imagery-explorer`. Portainer on the VM pulls that image
by name, mounts the data directory read-only, and Traefik puts it behind TLS
and a login. GitHub and Portainer never talk to each other — they only share
the image name.

Full instructions in [DEPLOY.md](DEPLOY.md).
