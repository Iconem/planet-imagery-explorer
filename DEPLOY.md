# Deploying the coverage map

## The one constraint that shapes everything

`footprints.pmtiles` is **114 MB**. GitHub rejects any file over 100 MB, so the
data cannot live in the repository.

So code and data are separated:

| | What | Size | Lives where | Changes |
|---|---|---|---|---|
| **code** | index.html, app.js, basemap.json, nginx.conf | ~1 MB | in git, built into the image | when you edit the app |
| **data** | footprints.pmtiles, sites.geojson, components.geojson | 114 MB | on the VM, mounted as a volume | when you re-run the search |

The image never contains the data. Refreshing the data does not rebuild the
image, and editing the app does not re-upload 114 MB.

---

## A. First-time setup on the VM

    # 1. a folder for the stack
    mkdir -p /opt/heritage-map/data

    # 2. copy the three data files from your machine (scp, WinSCP, rsync...)
    #    from webmap/data/ on Windows -> /opt/heritage-map/data/ on the VM
    scp webmap/data/* user@vm:/opt/heritage-map/data/

Then in **Portainer -> Stacks -> Add stack**, paste:

```yaml
services:
  heritage-coverage-map:
    image: ghcr.io/<your-org>/heritage-coverage-map:latest
    container_name: heritage-coverage-map
    ports:
      - "8080:80"
    volumes:
      - /opt/heritage-map/data:/usr/share/nginx/html/data:ro
    restart: unless-stopped
```

If the GHCR package is private, add your registry credentials under
**Registries** first.

Deploy -> the map is on `http://<vm>:8080`.

---

## B. Automatic redeploy on push

1. In the Portainer stack, open **Webhooks** and enable it. Copy the URL.
2. In GitHub: **Settings -> Secrets and variables -> Actions -> New secret**
   - name `PORTAINER_WEBHOOK`
   - value the URL you copied
3. Make the GHCR package readable by the VM (public, or add a pull secret).

Now `git push` -> Actions builds the image -> pushes to GHCR -> calls the
webhook -> Portainer pulls and recreates the container. About a minute.

The workflow only fires on changes under `webmap/site/`, `nginx.conf` or
`Dockerfile`, so unrelated commits do not redeploy.

---

## C. Refreshing the data after a new search

No rebuild, no push. Regenerate locally, then copy the files up:

    cd webmap
    ..\.venv\Scripts\python.exe prepare_data.py     # gpkg -> geojsonl  (~2 min)
    bash make_tiles.sh                              # geojsonl -> pmtiles (~12 min)
    scp data/* user@vm:/opt/heritage-map/data/      # copy up

nginx serves the files straight from the volume, so a browser refresh is
enough. No container restart needed.

`prepare_data.py` aborts if its export is short, so a truncated file can never
reach the tiles.

---

## D. Running it locally

    cd webmap
    python serve.py 8090        # http://localhost:8090

`serve.py` exists because `python -m http.server` cannot serve HTTP ranges,
which PMTiles requires. nginx can, which is why the container does not need it.

To test the real image before pushing:

    docker compose up -d --build     # uncomment `build: .` in the compose file

---

## E. If something breaks

Open the **Diagnostics** section at the bottom of the side panel. It reports
whether the tile file was found, which layers were created, whether the tile
source loaded, and any MapLibre error verbatim.

| Symptom | Cause |
|---|---|
| "Check that your storage backend supports HTTP Byte Serving" | the server is not answering 206 - you are on `python -m http.server`, not `serve.py` or nginx |
| Footprints checkbox greyed out | `data/footprints.pmtiles` is missing or not readable |
| Dots appear, footprints do not | tiles built from an incomplete export - re-run `prepare_data.py` and check it prints `verify: OK` |
| Map is blank | the basemap needs internet access for `tiles.openfreemap.org` |
