"""Compile IGN building descriptions and LiDAR roof observations.

Usage: python fit-roof-survey.py buildings.json surface.tif terrain.tif output.json
Requires numpy, rasterio, pyproj and shapely. Input outlines are GeoJSON CRS84.
"""
import argparse
import json
import math
from collections import Counter
from pathlib import Path

import numpy as np
import rasterio
from pyproj import Transformer
from rasterio.windows import from_bounds
from shapely import contains_xy, transform
from shapely.geometry import box, shape


def plane_fit(base, heights):
    design = np.column_stack((np.ones(base.size), base))
    coefficients, *_ = np.linalg.lstsq(design, heights, rcond=None)
    for _ in range(3):
        residual = design @ coefficients - heights
        weights = np.sqrt(np.minimum(1, .32 / np.maximum(.001, np.abs(residual))))
        coefficients, *_ = np.linalg.lstsq(design * weights[:, None], heights * weights, rcond=None)
    error = np.abs(design @ coefficients - heights)
    return coefficients, float(np.quantile(error, .8))


def roof_fit(polygon, terrain, coords, heights, to_lon_lat):
    rectangle = polygon.minimum_rotated_rectangle
    if rectangle.area == 0:
        return None
    datum = np.quantile(terrain, .12)
    flat = np.median(heights)
    flat_error = np.quantile(np.abs(heights - flat), .8)
    variation = np.quantile(heights, .9) - np.quantile(heights, .1)
    if flat_error < .26 and variation < .48 and 1.8 <= flat - datum <= 65:
        return ('flat', flat - datum, 0, None)
    if polygon.area < .84 * rectangle.area:
        return None
    corners = np.asarray(rectangle.exterior.coords[:4])
    axes = corners[1:3] - corners[:2]
    lengths = np.linalg.norm(axes, axis=1)
    if min(lengths) < 3:
        return None
    axes /= lengths[:, None]
    # GEOS may return a clockwise box. Each projection independently spans 0..1.
    bounds = corners @ axes.T
    positions = ((coords @ axes.T - bounds.min(axis=0)) / lengths).clip(0, 1)
    candidates = []
    for i, perpendicular in enumerate(axes):
        across, along = positions[:, i], positions[:, 1-i]
        gable = 2*np.minimum(across, 1-across)
        inset = min(.34, lengths[i] / (2.4 * lengths[1-i]))
        hip = np.minimum(gable, np.minimum(along, 1-along)/inset)
        for kind, profile, downhill in [('gable', gable, perpendicular), ('hip', hip, perpendicular),
                ('shed', 1-across, perpendicular), ('shed', across, -perpendicular)]:
            (eave, rise), error = plane_fit(profile, heights)
            pitch = rise / lengths[i] * (1 if kind == 'shed' else 2)
            if .47 <= rise <= 9 and .08 <= pitch <= 1.35 and 1.8 <= eave-datum <= 65:
                candidates.append((error + (.028 if kind != 'gable' else 0), kind, eave, rise, downhill))
    if not candidates:
        return None
    error, kind, eave, rise, downhill = min(candidates, key=lambda fit: fit[0])
    if error > .52 or error > flat_error * .76 or error > rise * .29:
        return None
    x, y = polygon.centroid.coords[0]
    lon, lat = to_lon_lat(x,y)
    end_lon, end_lat = to_lon_lat(x+100*downhill[0], y+100*downhill[1])
    bearing = math.degrees(math.atan2((end_lon-lon)*math.cos(math.radians(lat)), end_lat-lat)) % 360
    return (kind, eave - datum, rise, round(bearing, 1) % 360)


def observed_roof(planar, surface, terrain, to_lon_lat):
    if not box(*surface.bounds).covers(planar):
        return None
    window = from_bounds(*planar.bounds, transform=surface.transform).round_offsets().round_lengths()
    if window.width < 5 or window.height < 5:
        return None
    top = surface.read(1, window=window)
    ground = terrain.read(1, window=window)
    transform_at = surface.window_transform(window)
    rows, columns = np.indices(top.shape)
    xx, yy = transform_at * (columns + .5, rows + .5)
    inside = contains_xy(planar.buffer(-.53), xx, yy)
    valid = inside & np.isfinite(top) & np.isfinite(ground) & (top > 0) & (ground > 0)
    if valid.sum() < 24 or valid.sum() < .9 * inside.sum() or np.quantile(top[valid]-ground[valid], .15) < 1.4:
        return None
    return roof_fit(planar, ground[valid], np.column_stack((xx[valid],yy[valid])), top[valid], to_lon_lat)


def observations(features, surface, terrain, to_lambert, to_lon_lat):
    # Only a single supported material can serve as a structural hint. The
    # digits in dmatgm describe two components without identifying the finish.
    forms = {'1': 'stone', '2': 'stone', '3': 'concrete', '4': 'brick', '5': 'concrete', '6': 'wood'}
    for feature in sorted(features, key=lambda record: record['properties']['cleabs']):
        properties = feature['properties']
        geometry = shape(feature['geometry'])
        material = str(properties.get('materiaux_des_murs') or '')
        components = set(material) - {'0'}
        structure = forms.get(next(iter(components))) if len(components) == 1 else None
        date = properties.get('date_d_apparition') or ''
        year = int(date[:4]) if date[:4].isdigit() and 1100 <= int(date[:4]) <= 2026 else None
        for polygon in geometry.geoms if geometry.geom_type == 'MultiPolygon' else [geometry]:
            planar = transform(polygon, to_lambert, interleaved=False)
            if not planar.is_valid or planar.area < 15:
                continue
            prepared = planar.simplify(.23, preserve_topology=True)
            if len(prepared.exterior.coords) > 40 or len(prepared.interiors) > 3:
                continue
            roof = observed_roof(planar, surface, terrain, to_lon_lat)
            if roof is None and not (structure or year):
                continue
            kind, eave, rise, bearing = roof if roof else (None, None, None, None)
            rings = []
            for ring in [prepared.exterior,*prepared.interiors]:
                ring_lon, ring_lat = to_lon_lat(*np.asarray(ring.coords[:-1]).T)
                rings.append([[round(lon*1e6), round(lat*1e6)] for lon,lat in zip(ring_lon,ring_lat)])
            yield [properties['cleabs'], rings, kind, round(float(eave),2) if roof else None,
                   round(float(rise),2) if roof else None, bearing, properties.get('nombre_d_etages'),
                   properties.get('materiaux_de_la_toiture') or None if roof else None, structure, year]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ['buildings','surface','terrain','out']:
        parser.add_argument(name, type=Path)
    args = parser.parse_args()
    features = json.loads(args.buildings.read_text())['features']
    to_lambert = Transformer.from_crs('EPSG:4326','EPSG:2154',always_xy=True).transform
    to_lon_lat = Transformer.from_crs('EPSG:2154','EPSG:4326',always_xy=True).transform
    with rasterio.open(args.surface) as surface, rasterio.open(args.terrain) as terrain:
        if (surface.transform, surface.shape) != (terrain.transform, terrain.shape):
            raise ValueError('Surface and terrain rasters must share the same Lambert-93 grid')
        roofs = list(observations(features, surface, terrain, to_lambert, to_lon_lat))
    args.out.write_text(json.dumps(roofs,ensure_ascii=False,separators=(',',':'))+'\n')
    print(len(roofs), dict(Counter(roof[2] for roof in roofs)), 'walls', sum(bool(row[8]) for row in roofs),
          'dates', sum(bool(row[9]) for row in roofs))


if __name__ == '__main__':
    main()
