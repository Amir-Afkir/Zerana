"""Fit an arched station hall, and a small shared terrain patch, from survey data.

Inputs are an OSM way with its nodes, an IGN BD TOPO GeoJSON extract, and
aligned 50 cm IGN LiDAR HD surface/terrain rasters with a Lambert-93 bounding box.
Requires numpy, rasterio, pyproj and shapely, like fit-roof-survey.py.
"""
import argparse
import base64
import json
import math
from pathlib import Path

import numpy as np
import rasterio
from pyproj import Transformer
from shapely import contains_xy, transform
from shapely.geometry import Polygon, shape


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for source in ('osm', 'bdtopo', 'surface', 'terrain', 'output'):
        parser.add_argument(source, type=Path)
    parser.add_argument('--bbox', type=float, nargs=4, required=True, metavar=('WEST', 'SOUTH', 'EAST', 'NORTH'))
    args = parser.parse_args()
    osm = json.loads(args.osm.read_text())['elements']
    way = next(element for element in osm if element['type'] == 'way')
    nodes = {element['id']: (element['lon'], element['lat']) for element in osm if element['type'] == 'node'}
    tags = way['tags']
    if tags.get('building:part', tags.get('building')) != 'train_station' or tags.get('roof:shape') != 'round':
        raise ValueError('The source way must describe an arched railway hall')
    locations = [nodes[node] for node in way['nodes']]
    to_grid = Transformer.from_crs(4326, 2154, always_xy=True).transform
    to_lonlat = Transformer.from_crs(2154, 4326, always_xy=True).transform
    hall = transform(Polygon(locations), to_grid, interleaved=False)
    outlines = json.loads(args.bdtopo.read_text())['features']
    matches = [(hall.intersection(transform(shape(row['geometry']), to_grid, interleaved=False)).area / hall.area, row)
               for row in outlines]
    overlap, mapped = max(matches, key=lambda match: match[0])
    if overlap < .76:
        raise ValueError('The OSM hall and IGN outlines do not agree')

    west, south, east, north = args.bbox
    with rasterio.open(args.surface) as surface, rasterio.open(args.terrain) as terrain:
        top, ground = surface.read(1), terrain.read(1)
    if top.shape != ground.shape or west >= east or south >= north:
        raise ValueError('The two rasters must share a valid extent')
    dy, dx = (north-south)/ground.shape[0], (east-west)/ground.shape[1]
    cols, rows = np.meshgrid(np.arange(ground.shape[1]), np.arange(ground.shape[0]))
    x, y = west+(cols+.5)*dx, north-(rows+.5)*dy
    samples = contains_xy(hall.buffer(-.55), x, y) & np.isfinite(ground) & np.isfinite(top) & (top > ground+2)
    if samples.sum() < 500:
        raise ValueError('Insufficient roof measurements')

    corners = np.asarray(hall.minimum_rotated_rectangle.exterior.coords[:4])
    sides = np.roll(corners, -1, axis=0)-corners
    lengths = np.linalg.norm(sides, axis=1)
    across = sides[np.argmin(lengths)]/lengths.min()
    if across[1] < 0:
        across = -across
    outline = np.asarray(hall.exterior.coords)
    limits = outline @ across
    station = (x[samples]*across[0]+y[samples]*across[1]-limits.min())/np.ptp(limits)
    edges = np.linspace(0, 1, 26)
    datum = np.median(ground[samples])
    heights = []
    for start, end in zip(edges[:-1], edges[1:]):
        measured = top[samples][(station >= start) & (station <= end)]-datum
        if measured.size < 12:
            raise ValueError('A cross-section has insufficient measurements')
        heights.append(np.median(measured))
    heights = np.convolve(np.pad(heights, (1, 1), mode='edge'), [.12, .76, .12], mode='valid')
    profile = np.interp(edges, (edges[:-1]+edges[1:])/2, heights)
    eave = math.floor(profile.min()*10)/10
    rise = math.ceil((profile.max()-eave)*10)/10
    cx, cy = hall.centroid.coords[0]
    lon, lat = to_lonlat(cx, cy)
    ex, ey = to_lonlat(cx+100*across[0], cy+100*across[1])
    bearing = math.degrees(math.atan2((ex-lon)*math.cos(math.radians(lat)), ey-lat)) % 360
    bearing = round(bearing, 1) % 360

    min_lon, max_lat = to_lonlat(west+12, north-10)
    max_lon, min_lat = to_lonlat(east-12, south+10)
    # Terrain interpolation uses the same uniform Mercator grid as the viewer.
    merc = lambda lat: math.asinh(math.tan(math.radians(lat)))
    size = 49
    lons, ys = np.meshgrid(np.linspace(min_lon, max_lon, size), np.linspace(merc(max_lat), merc(min_lat), size))
    lats = np.degrees(np.arctan(np.sinh(ys)))
    xx, yy = to_grid(lons, lats)
    xx, yy = ((xx-west)/dx).astype(int), ((north-yy)/dy).astype(int)
    measured = ground[np.clip(yy, 0, ground.shape[0]-1), np.clip(xx, 0, ground.shape[1]-1)]
    if not np.all(np.isfinite(measured) & (measured > 0)):
        raise ValueError('Missing terrain heights in the station survey')
    base = int(np.median(measured))
    cm = np.rint((measured-base)*100).astype('<i2')
    result = {
        'stations': [{'featureId': str(way['id']), 'outline': [[round(a, 7), round(b, 7)] for a, b in locations[:-1]],
                      'eave': eave, 'rise': rise, 'bearing': bearing, 'levels': int(tags.get('building:levels', '1')),
                      'profile': np.round((profile-eave)/rise, 3).tolist(),
                      'bdTopo': mapped['properties']['cleabs'], 'agreement': round(overlap, 3)}],
        'elevation': {'bounds': [min_lon, min_lat, max_lon, max_lat], 'cols': size, 'rows': size,
                      'baseHeightMeters': base, 'revision': 'ign-orleans-gare-mnt-v1',
                      'centimeters': base64.b64encode(cm.tobytes()).decode('ascii')},
    }
    args.output.write_text(json.dumps(result, ensure_ascii=False, separators=(',', ':'))+'\n')


if __name__ == '__main__':
    main()
