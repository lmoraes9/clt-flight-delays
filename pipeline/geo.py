"""Build the two reference files the globe needs: coastlines and airport positions.

Run on demand, not on the schedule — neither input changes month to month.

  docs/data/land.json      Natural Earth 1:110m land, decoded from TopoJSON to
                           plain [lon, lat] rings and rounded to two decimals
  docs/data/dots.json      the same land as an even grid of points, which is what
                           gives the continents their body on the globe
  docs/data/airports.json  lat/lon for every airport CLT connects to, taken from
                           OpenFlights and filtered to the codes in our own data

TopoJSON is decoded here rather than in the browser: the format is delta-encoded
integers plus a shared-arc index, which is about thirty lines to unpack, and
shipping a library to do it would weigh more than the coastline itself.
"""
from __future__ import annotations

import csv
import io
import json
import math
import os
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "docs", "data")

LAND_URL = "https://cdn.jsdelivr.net/npm/world-atlas@2/land-110m.json"
AIRPORTS_URL = "https://raw.githubusercontent.com/jpatokal/openflights/master/data/airports.dat"


def get(url: str) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": "clt-flight-delays/1.0"})
    with urllib.request.urlopen(req, timeout=120) as r:
        return r.read()


def decode_topology(topo: dict, name: str) -> list:
    """TopoJSON -> a flat list of rings, each a list of [lon, lat]."""
    sx, sy = topo["transform"]["scale"]
    tx, ty = topo["transform"]["translate"]

    arcs = []
    for arc in topo["arcs"]:
        x = y = 0
        pts = []
        for dx, dy in arc:
            x += dx
            y += dy
            pts.append([round(x * sx + tx, 2), round(y * sy + ty, 2)])
        arcs.append(pts)

    def ring(indexes):
        out = []
        for i in indexes:
            # A negative index means that arc traversed backwards; the one-s
            # complement recovers which arc, and the shared endpoint is dropped.
            pts = arcs[~i][::-1] if i < 0 else arcs[i]
            out.extend(pts if not out else pts[1:])
        return out

    rings = []
    for geom in topo["objects"][name]["geometries"]:
        polys = geom["arcs"] if geom["type"] == "MultiPolygon" else [geom["arcs"]]
        for poly in polys:
            for part in poly:
                r = ring(part)
                if len(r) > 3:
                    rings.append(r)
    return rings


def build_land() -> None:
    topo = json.loads(get(LAND_URL))
    rings = decode_topology(topo, "land")
    # Two decimals is about a kilometre, which is far finer than a 900 px globe
    # can draw, and consecutive duplicates after rounding are dropped.
    cleaned = []
    for r in rings:
        out = [r[0]]
        for p in r[1:]:
            if p != out[-1]:
                out.append(p)
        if len(out) > 3:
            cleaned.append(out)
    path = os.path.join(OUT, "land.json")
    json.dump(cleaned, open(path, "w"), separators=(",", ":"))
    print(f"  land.json: {len(cleaned)} rings, {os.path.getsize(path):,} bytes")


def unwrap(ring: list) -> list:
    """Make longitude continuous, and close a ring that circles the pole.

    The source stitches shapes across the antimeridian, so on a flat map a ring can
    jump from 180 to -180. Antarctica goes all the way round and never closes.
    """
    out = [list(ring[0])]
    for lon, lat in ring[1:]:
        prev = out[-1][0]
        while lon - prev > 180:
            lon -= 360
        while lon - prev < -180:
            lon += 360
        out.append([lon, lat])
    if abs(out[-1][0] - out[0][0]) > 180:
        out += [[out[-1][0], -90], [out[0][0], -90]]
    return out


def build_dots(step: float = 1.25) -> None:
    """Sample the land as points, evenly spaced on the sphere.

    Filling a coastline that is half behind the horizon means clipping it against the
    rim. Points need none of that: each is in front or behind. Deciding what is land
    happens once here, in flat coordinates, rather than on every frame.
    """
    rings = [unwrap(r) for r in json.load(open(os.path.join(OUT, "land.json")))]
    boxes = [(min(p[0] for p in r), max(p[0] for p in r),
              min(p[1] for p in r), max(p[1] for p in r)) for r in rings]

    def is_land(lon, lat):
        inside = False
        for r, (x0, x1, y0, y1) in zip(rings, boxes):
            if not y0 <= lat <= y1:
                continue
            for x in (lon - 360, lon, lon + 360):
                if not x0 <= x <= x1:
                    continue
                for (ax, ay), (bx, by) in zip(r, r[1:] + r[:1]):
                    if (ay > lat) != (by > lat) and x < (bx - ax) * (lat - ay) / (by - ay) + ax:
                        inside = not inside
        return inside

    known = {"Charlotte": (-80.9, 35.2, True), "Moscow": (37.6, 55.7, True),
             "Chukotka": (-175, 66.5, True), "South Pole": (10, -88, True),
             "Brasilia": (-47.9, -15.8, True), "Alice Springs": (133.9, -23.7, True),
             "mid-Atlantic": (-40, 30, False), "mid-Pacific": (-150, 0, False),
             "Indian Ocean": (80, -30, False), "Gulf of Mexico": (-90, 25, False)}
    for name, (lon, lat, want) in known.items():
        if is_land(lon, lat) != want:
            raise SystemExit(f"dots: {name} came out {'sea' if want else 'land'}")

    dots, lat = [], -90 + step / 2
    while lat < 90:
        n = max(1, round(360 * math.cos(math.radians(lat)) / step))
        for i in range(n):
            lon = -180 + 360 * (i + 0.5) / n
            if is_land(lon, lat):
                dots += [round(lon, 1), round(lat, 1)]
        lat += step
    path = os.path.join(OUT, "dots.json")
    json.dump(dots, open(path, "w"), separators=(",", ":"))
    print(f"  dots.json: {len(dots) // 2} points, {os.path.getsize(path):,} bytes")


def build_airports() -> None:
    import duckdb
    con = duckdb.connect(os.path.join(ROOT, "warehouse.duckdb"), read_only=True)
    wanted = {r[0] for r in con.execute(
        "select distinct other_airport from marts.fct_flight").fetchall()}
    wanted.add("CLT")
    con.close()

    text = get(AIRPORTS_URL).decode("utf-8", "replace")
    found = {}
    for row in csv.reader(io.StringIO(text)):
        if len(row) < 8:
            continue
        iata, lat, lon = row[4], row[6], row[7]
        if iata in wanted and iata not in found:
            try:
                found[iata] = [round(float(lon), 3), round(float(lat), 3),
                               row[2]]  # lon, lat, city
            except ValueError:
                pass

    missing = sorted(wanted - set(found))
    path = os.path.join(OUT, "airports.json")
    json.dump(found, open(path, "w", encoding="utf-8"),
              ensure_ascii=False, separators=(",", ":"))
    print(f"  airports.json: {len(found)} of {len(wanted)} resolved, "
          f"{os.path.getsize(path):,} bytes")
    if missing:
        print(f"  unresolved (drawn as nothing): {', '.join(missing)}")


if __name__ == "__main__":
    os.makedirs(OUT, exist_ok=True)
    build_land()
    build_dots()
    build_airports()
