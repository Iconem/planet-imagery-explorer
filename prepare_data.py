#!/usr/bin/env python3
"""
Turn the search outputs into the three files the web map needs.

Reads
  <gpkg>                  scene_footprints  (one polygon per scene)
  <components_summary>    per-component counts and dates
  <components_geojson>    the 6 219 component points
  <sites_geojson>         the 1 247 UNESCO site points

Writes
  footprints.geojsonl     newline-delimited, trimmed to the fields the map filters on
  components.geojson      points + scene_count / first / last
  sites.geojson           points + scene_count / component_count / gap_components

Attributes are deliberately minimal: 222k polygons only fit in a vector tile
set if each one carries a handful of small fields.
  t    acquisition as YYYYMM integer  -> the timeline slider
  cc   cloud_percent as an integer    -> the cloud filter
  h    local solar hour 0-23          -> the "time in day" filter
  it   item type as 1 char            -> S SkySatScene, C SkySatCollect, P Pelican
"""
import argparse, csv, glob, json, os, sys
from collections import defaultdict

import pyogrio
import shapely


ITEM_CODE = {"SkySatScene": "S", "SkySatCollect": "C", "PelicanScene": "P"}


def local_hour(acquired, lon):
    """Local solar hour from a UTC timestamp: every 15 deg of longitude = 1 h.

    Solar time, not the civil timezone - for 'was this a morning or an
    afternoon pass' that is the more meaningful number anyway.
    """
    try:
        h = int(acquired[11:13]) + int(acquired[14:16]) / 60
    except (ValueError, IndexError):
        return None
    return int((h + lon / 15.0) % 24)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--gpkg", default="../search_results/components.gpkg")
    ap.add_argument("--summary", default="../search_results/components_summary.csv")
    ap.add_argument("--components", default="../data/whc001-all-components-lists.geojson")
    ap.add_argument("--sites", default="../data/UNESCO World Heritage List - 1248 sites.geojson")
    ap.add_argument("--out", default="data")
    ap.add_argument("--plans", nargs="*",
                    default=["../unesco-baseline/plan_v2.json",
                             "../unesco-baseline/plan_test.json"],
                    help="plan files to read the downloaded imagery from")
    ap.add_argument("--aois", dest="aois_hr", default="../unesco-baseline/aois_highres.geojson")
    a = ap.parse_args()
    os.makedirs(a.out, exist_ok=True)

    # ---------- per-component stats from the summary CSV ----------
    stats, by_site = {}, defaultdict(list)
    with open(a.summary, encoding="utf-8") as fh:
        for r in csv.DictReader(fh):
            n = int(r["unique_acquisition_dates_count"])
            # YYYYMM ints: lets the map answer "is there imagery in this
            # window?" exactly, instead of guessing from first/last
            months = sorted({int(d[:4] + d[5:7])
                             for d in json.loads(r["unique_acquisition_dates"])})
            rec = {"site_id": r["site_id"], "ref": r.get("component_ref", ""),
                   "n_scenes": int(r["total_scenes"]), "n_dates": n,
                   "first": r["first_date"], "last": r["last_date"],
                   "months": months,
                   "lon": float(r["lon"]), "lat": float(r["lat"])}
            stats[rec["ref"]] = rec
            by_site[rec["site_id"]].append(rec)
    print(f"{len(stats):,} components in the summary")

    # ---------- component points ----------
    with open(a.components, encoding="utf-8") as fh:
        comp = json.load(fh)
    out = []
    for f in comp["features"]:
        p = f["properties"]
        st = stats.get(p.get("ref"), {})
        out.append({"type": "Feature", "geometry": f["geometry"], "properties": {
            "ref": p.get("ref"), "site_id": str(p.get("site_id")),
            "name": p.get("name"), "site_name": p.get("site_name"),
            "category": p.get("category"),
            "danger": str(p.get("danger")).strip().lower() == "true",
            "n_scenes": st.get("n_scenes", 0), "n_dates": st.get("n_dates", 0),
            "first": st.get("first", ""), "last": st.get("last", ""),
            "months": st.get("months", []),
            "gap": int(st.get("n_dates", 0) == 0)}})
    with open(f"{a.out}/components.geojson", "w", encoding="utf-8") as fh:
        json.dump({"type": "FeatureCollection", "features": out}, fh)
    print(f"components.geojson: {len(out):,} points "
          f"({sum(f['properties']['gap'] for f in out):,} with no imagery)")

    # ---------- site points, with the component rollup ----------
    with open(a.sites, encoding="utf-8") as fh:
        sites = json.load(fh)
    out = []
    for f in sites["features"]:
        p = f["properties"]
        sid = str(p.get("id_no"))
        comps = by_site.get(sid, [])
        gaps = sum(1 for c in comps if c["n_dates"] == 0)
        out.append({"type": "Feature", "geometry": f["geometry"], "properties": {
            "site_id": sid, "name": p.get("name_en"),
            "category": p.get("category"),
            "danger": str(p.get("danger")).strip().lower() == "true",
            "n_components": len(comps), "gap_components": gaps,
            "n_scenes": sum(c["n_scenes"] for c in comps),
            "n_dates": max([c["n_dates"] for c in comps], default=0),
            "months": sorted({m for c in comps for m in c.get("months", [])}),
            # 0 all covered · 1 partially covered · 2 nothing anywhere
            "status": 2 if comps and gaps == len(comps) else (1 if gaps else 0)}})
    with open(f"{a.out}/sites.geojson", "w", encoding="utf-8") as fh:
        json.dump({"type": "FeatureCollection", "features": out}, fh)
    part = sum(1 for f in out if f["properties"]["status"] == 1)
    none = sum(1 for f in out if f["properties"]["status"] == 2)
    print(f"sites.geojson: {len(out):,} points ({part} partial, {none} empty)")

    # ---------- footprints, streamed so we never hold 222k polygons ----------
    lonlat = {r["ref"]: (r["lon"], r["lat"]) for r in stats.values()}
    # the 448 MB intermediate stays in build/, not in the folder we deploy
    os.makedirs("build", exist_ok=True)
    path = "build/footprints.geojsonl"
    total = pyogrio.read_info(a.gpkg, layer="scene_footprints")["features"]
    CHUNK, n = 20000, 0
    with open(path, "w", encoding="utf-8") as fh:
        for offset in range(0, total, CHUNK):
            gdf = pyogrio.read_dataframe(
                a.gpkg, layer="scene_footprints",
                columns=["site_id", "component_ref", "item_type", "acquired",
                         "cloud_percent"],
                skip_features=offset, max_features=CHUNK)
            for row in gdf.itertuples(index=False):
                ref = row.component_ref or ""
                acq = row.acquired or ""
                props = {
                    "s": str(row.site_id or ""),
                    "r": ref,
                    "it": ITEM_CODE.get(row.item_type, "?"),
                    "t": int(acq[:4] + acq[5:7]) if len(acq) >= 7 else 0,
                    "cc": int(float(row.cloud_percent or 0)),
                    "h": local_hour(acq, lonlat.get(ref, (0, 0))[0]),
                }
                fh.write(json.dumps({
                    "type": "Feature",
                    "geometry": shapely.geometry.mapping(row.geometry),
                    "properties": props}, separators=(",", ":")) + "\n")
                n += 1
            print(f"  {n:,} / {total:,} footprints", end="\r")
    print(f"\nfootprints.geojsonl: {n:,} polygons -> {os.path.getsize(path)/1e6:.0f} MB")

    # a truncated export silently produces a map with missing sites, so verify
    written = sum(1 for _ in open(path, encoding="utf-8"))
    if written != total:
        sys.exit(f"ERROR: wrote {written:,} lines but the gpkg holds {total:,}. "
                 "The export is incomplete - do not build tiles from it.")
    print(f"verify: {written:,} lines match the gpkg - OK")

    downloaded_manifest(a.plans, a.sites, a.aois_hr,
                        os.path.join(a.out, "downloaded.json"))


def downloaded_manifest(plan_paths, sites_geojson, aois_geojson, out):
    """What imagery is actually on disk, keyed by UNESCO site id.

    Task 7B must distinguish "we found this in the catalogue" from "we have
    this file". Only plan entries carrying a `downloaded` path count, and only
    if that path still exists.
    """
    with open(sites_geojson, encoding="utf-8") as fh:
        by_name = {f["properties"]["name_en"]: str(f["properties"]["id_no"])
                   for f in json.load(fh)["features"]}
    # the AOI layer names its site in full, so match on that
    aoi_site = {}
    if os.path.exists(aois_geojson):
        with open(aois_geojson, encoding="utf-8") as fh:
            for f in json.load(fh)["features"]:
                p = f["properties"]
                sid = by_name.get(p.get("site", ""))
                if sid is None:
                    # a few UNESCO names differ from the short label we used
                    for name, i in by_name.items():
                        if p.get("site", "").lower() in name.lower():
                            sid = i
                            break
                aoi_site[p["aoi_id"]] = {"site_id": sid, "site": p.get("site"),
                                         "label": p.get("label")}

    out_map = defaultdict(list)
    base = os.path.dirname(os.path.abspath(plan_paths[0]))
    for pp in plan_paths:
        if not os.path.exists(pp):
            continue
        with open(pp, encoding="utf-8") as fh:
            for e in json.load(fh):
                folder = e.get("downloaded")
                if not folder:
                    continue                      # ordered but not fetched
                abs_folder = folder if os.path.isabs(folder) else os.path.join(base, folder)
                tifs = glob.glob(os.path.join(abs_folder, "*.tif"))
                if not tifs:
                    continue                      # recorded but the files are gone
                meta = aoi_site.get(e["aoi_id"], {})
                if not meta.get("site_id"):
                    continue
                out_map[meta["site_id"]].append({
                    "aoi_id": e["aoi_id"], "label": meta.get("label"),
                    "month": e["month"], "date": e["date"],
                    "item_type": e["item_type"], "files": len(tifs),
                    "view_angle": e.get("view_angle"), "gsd": e.get("gsd"),
                    "coverage": e.get("coverage")})
    for v in out_map.values():
        v.sort(key=lambda r: r["date"])
    # de-duplicate: the same month can appear in several plan files
    for sid, rows in out_map.items():
        seen, uniq = set(), []
        for r in rows:
            k = (r["aoi_id"], r["date"])
            if k not in seen:
                seen.add(k)
                uniq.append(r)
        out_map[sid] = uniq
    with open(out, "w", encoding="utf-8") as fh:
        json.dump(out_map, fh, indent=1)
    n = sum(len(v) for v in out_map.values())
    print(f"downloaded.json: {n} downloaded acquisitions over {len(out_map)} site(s)")


if __name__ == "__main__":
    main()
