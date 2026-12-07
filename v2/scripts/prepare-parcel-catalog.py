"""Publish a small WGS84 parcel extract without clipping property boundaries."""

import argparse
import gzip
import json
import math
from pathlib import Path


def canonical_ring(points):
    ring = []
    for longitude, latitude, *_ in points:
        if not (math.isfinite(longitude) and math.isfinite(latitude)
                and -180 <= longitude <= 180 and -85 <= latitude <= 85):
            raise ValueError('Parcel coordinate outside WGS84 Mercator coverage')
        point = (round(longitude, 7), round(latitude, 7))
        if not ring or point != ring[-1]:
            ring.append(point)
    if ring and ring[0] == ring[-1]:
        ring.pop()
    if len(set(ring)) < 3:
        return None
    ring = tuple(ring)
    start = min(range(len(ring)), key=ring.__getitem__)
    forward = ring[start:] + ring[:start]
    return min(forward, (forward[0], *reversed(forward[1:])))


def extract(features, bounds, id_field):
    west, south, east, north = bounds
    result = {}
    for feature in features:
        identifier = feature.get('properties', {}).get(id_field)
        geometry = feature.get('geometry')
        if not identifier or not geometry:
            continue
        kind, coordinates = geometry['type'], geometry['coordinates']
        polygons = [coordinates] if kind == 'Polygon' else coordinates if kind == 'MultiPolygon' else []
        for polygon in polygons:
            if not polygon or not polygon[0]:
                continue
            x, y = zip(*(point[:2] for point in polygon[0]))
            if max(x) < west or min(x) > east or max(y) < south or min(y) > north:
                continue
            outer, *holes = map(canonical_ring, polygon)
            if not outer or any(hole is None for hole in holes):
                continue
            rings = (outer, *sorted(holes))
            if sum(map(len, rings)) > 4096:
                continue
            key = str(identifier)
            result[rings] = min(result.get(rings, key), key)
    return [[identifier, [[*ring, ring[0]] for ring in rings]]
            for rings, identifier in sorted(result.items(), key=lambda row: (row[1], row[0]))]


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('input', type=Path)
    parser.add_argument('output', type=Path)
    parser.add_argument('--bounds', type=float, nargs=4, required=True, metavar=('WEST', 'SOUTH', 'EAST', 'NORTH'))
    for name in ('id-field', 'edition', 'url', 'attribution', 'license'):
        parser.add_argument(f'--{name}', required=True)
    args = parser.parse_args()
    west, south, east, north = args.bounds
    if not (-180 <= west < east <= 180 and -85 <= south < north <= 85):
        parser.error('Invalid selection bounds')
    load = gzip.open if args.input.suffix == '.gz' else open
    with load(args.input, 'rt', encoding='utf-8') as stream:
        parcels = extract(json.load(stream)['features'], args.bounds, args.id_field)
    if not parcels:
        parser.error('No parcel intersects the requested area')
    metadata = {field: getattr(args, field) for field in ('attribution', 'url', 'edition', 'license', 'bounds')}
    header = json.dumps(metadata, ensure_ascii=False, separators=(',', ':'))[:-1]
    rows = ',\n    '.join(json.dumps(row, separators=(',', ':')) for row in parcels)
    args.output.write_text(f'{header},\n  "parcels":[\n    {rows}\n  ]\n}}\n', encoding='utf-8')
    print(f'{len(parcels)} parcels written to {args.output}')
