"""Add Loire retaining walls to the LiDAR catalogue from IGN CRS84 lines and an MNT.

Usage: python fit-quay-survey.py construction_lineaire.json terrain.tif loire-elevation.json
Requires numpy, scipy, rasterio, shapely and pyproj.
"""
import argparse
import json
from math import ceil
from pathlib import Path

import numpy as np
import rasterio
from pyproj import Transformer
from scipy.ndimage import map_coordinates
from shapely.geometry import LineString


TRANSECT = np.arange(-7., 7.1, .5)


def find_drop(heights):
    if not np.all(np.isfinite(heights) & (heights > 86)):
        return None
    best = None
    for i in range(7, 22):
        upper = heights[i-6:i-2]
        lower = heights[i+3:i+7]
        crest, foot = np.median(upper), np.median(lower)
        step = heights[i-2] - heights[i+2]
        drop = crest - foot
        if drop < 1.05 or step < max(.58, .48 * drop) or max(np.std(upper), np.std(lower)) > .72:
            continue
        shift = TRANSECT[i]
        quality = step - .10 * abs(shift) - .50 * (np.ptp(upper) + np.ptp(lower))
        if best is None or quality > best[0]:
            best = quality, shift, foot, crest
    return best[1:] if best else None


def stations(line, heights, matrix, to_lon_lat, bounds):
    west, south, east, north = bounds
    for distance in np.linspace(0, line.length, ceil(line.length / 3) + 1):
        center = np.array(line.interpolate(distance).coords[0])
        lon, lat = to_lon_lat(*center)
        # Keep an apron inside the LiDAR terrain's datum blend.
        if not (west + .00055 < lon < east - .00055 and south + .00038 < lat < north - .00038):
            yield None
            continue
        before = line.interpolate(max(0., distance - 1.)).coords[0]
        after = line.interpolate(min(line.length, distance + 1.)).coords[0]
        tangent = np.subtract(after, before)
        # IGN lines are oriented with the downhill side on the right.
        right = tangent[::-1] * [1, -1] / np.linalg.norm(tangent)
        xy = center + TRANSECT[:, None] * right
        cols, rows = matrix * (xy[:, 0], xy[:, 1])
        drop = find_drop(map_coordinates(heights, [rows - .5, cols - .5], order=1, cval=0.))
        yield (center, right, drop) if drop else None


def wall_runs(samples, to_lon_lat):
    run = []
    for sample in [*samples, None]:
        if sample is not None:
            run.append(sample)
            continue
        if len(run) >= 4:
            packed = []
            for i, (center, right, _) in enumerate(run):
                # Suppress single-pixel deviations while preserving the original line's bends.
                window = run[max(0, i-1):i+2]
                shift, foot, crest = np.median([entry[2] for entry in window], axis=0)
                lon, lat = to_lon_lat(*(center + shift * right))
                packed.append([round(lon, 7), round(lat, 7), round(foot, 2), round(crest, 2)])
            yield packed
        run = []


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('lines', type=Path)
    parser.add_argument('terrain', type=Path)
    parser.add_argument('catalogue', type=Path)
    args = parser.parse_args()
    features = json.loads(args.lines.read_text())['features']
    catalogue = json.loads(args.catalogue.read_text())
    walls = []
    with rasterio.open(args.terrain) as raster:
        heights = raster.read(1)
        forward = Transformer.from_crs(4326, raster.crs, always_xy=True).transform
        inverse = Transformer.from_crs(raster.crs, 4326, always_xy=True).transform
        for feature in sorted(features, key=lambda row: row['properties']['cleabs']):
            props, shape = feature['properties'], feature['geometry']
            if props['nature'] != 'Mur de soutènement' or shape['type'] != 'LineString':
                continue
            coordinates = np.asarray(shape['coordinates'])
            line = LineString(np.column_stack(forward(coordinates[:, 0], coordinates[:, 1])))
            if line.length < 9:
                continue
            for i, run in enumerate(wall_runs(stations(line, heights, ~raster.transform, inverse, catalogue['bounds']), inverse)):
                walls.append([f"{props['cleabs']}/{i}", run])
    catalogue['revision'] = 'ign-lidar-hd-orleans-loire-v3'
    catalogue['quayWalls'] = walls
    args.catalogue.write_text(json.dumps(catalogue, separators=(',', ':'), ensure_ascii=False) + '\n')
    print(f'{len(walls)} retaining wall runs, {sum(len(run) for _, run in walls)} stations')


if __name__ == '__main__':
    main()
