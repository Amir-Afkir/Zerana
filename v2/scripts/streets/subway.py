"""Pack Manhattan street stairs by Mercator tile. MTA surveys a point, not the stair footprint."""
import csv
from collections import defaultdict
import io
import json
from math import asinh, tan, radians, pi
from pathlib import Path
import sys
import urllib.request

SOURCE = "https://data.ny.gov/api/views/i9wp-a4ja/rows.csv?accessType=DOWNLOAD"
OUT = Path(__file__).resolve().parents[2] / "demo/regional/streets/subway-points.mjs"


def pack(data):
    tiles = defaultdict(set)
    for row in csv.DictReader(io.StringIO(data)):
        if row["Borough"] != "M" or row["Entrance Type"] != "Stair":
            continue
        lon, lat = float(row["Entrance Longitude"]), float(row["Entrance Latitude"])
        if not (-74.05 < lon < -73.85 and 40.67 < lat < 40.91):
            raise ValueError((lon, lat))
        x = round((lon+180)/360 * 2**31)
        y = round((1-asinh(tan(radians(lat)))/pi)*2**30)
        tiles[f"{x >> 15}/{y >> 15}"].add((x, y))
    if not tiles:
        raise ValueError("Missing MTA data")
    with OUT.open("w") as out:
        print("// MTA Subway Entrances and Exits 2024 (i9wp-a4ja), scripts/streets/subway.py",file=out)
        print("export const stairs = {", file=out)
        for key in sorted(tiles):
            print(f"  '{key}':{json.dumps(sorted(tiles[key]),separators=(',',':'))},",file=out)
        print("};", file=out)
    print(sum(map(len, tiles.values())), "unique Manhattan street stairs")


if __name__ == "__main__":
    if len(sys.argv)>1:
        pack(Path(sys.argv[1]).read_text(encoding="utf-8-sig"))
    else:
        with urllib.request.urlopen(SOURCE, timeout=60) as response:
            pack(response.read().decode("utf-8-sig"))
