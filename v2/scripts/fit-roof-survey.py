"""Compile IGN building descriptions and LiDAR roof observations.

Usage: python fit-roof-survey.py buildings.json surface.tif terrain.tif output.json
Requires numpy, rasterio, pyproj and shapely. Input outlines are GeoJSON CRS84.
"""
import argparse
import base64
from contextlib import ExitStack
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


def robust_fit(design, heights):
    coefficients, *_ = np.linalg.lstsq(design, heights, rcond=None)
    for _ in range(3):
        residual = design @ coefficients - heights
        weights = np.sqrt(np.minimum(1, .32 / np.maximum(.001, np.abs(residual))))
        coefficients, *_ = np.linalg.lstsq(design * weights[:, None], heights * weights, rcond=None)
    error = np.abs(design @ coefficients - heights)
    return coefficients, float(np.quantile(error, .8))


def plane_fit(base, heights):
    return robust_fit(np.column_stack((np.ones(base.size), base)), heights)


def gable_sections(across, heights, width, datum, downhill):
    # The ridge and the two eaves may be asymmetric. Keep both slopes well
    # observed so an extension or a single visible roof plane cannot invent a ridge.
    for ridge in np.linspace(.20, .80, 21):
        left, right = across[across<ridge-.04], across[across>ridge+.04]
        if min(left.size,right.size)<max(8,.135*across.size) or min(np.ptp(left),np.ptp(right))<.10:
            continue
        foot_a = np.maximum(0, 1-across/ridge)
        foot_b = np.maximum(0, (across-ridge)/(1-ridge))
        design = np.column_stack((foot_a, 1-foot_a-foot_b, foot_b))
        (a, top, b), error = robust_fit(design, heights)
        eave = min(a,b)
        rise = top-eave
        if not (1.8<=eave-datum<=65 and .47<=rise<=9 and min(top-a,top-b)>=.46 and
                .08<=(top-a)/(ridge*width)<=1.35 and .08<=(top-b)/((1-ridge)*width)<=1.35):
            continue
        if b<a:
            ridge, direction = 1-ridge, -downhill
        else:
            direction = downhill
        section = (round(float(ridge),3), round(float(abs(b-a)/rise),3))
        penalty = .040+.062*abs(ridge-.5)+.011*abs(b-a)
        yield (error+penalty,'gable',eave,rise,direction,section)


def roof_fit(polygon, terrain, coords, heights, to_lon_lat, asymmetric_gables=False):
    rectangle = polygon.minimum_rotated_rectangle
    if rectangle.area == 0:
        return None
    datum = np.quantile(terrain, .12)
    flat = np.median(heights)
    flat_error = np.quantile(np.abs(heights - flat), .8)
    variation = np.quantile(heights, .9) - np.quantile(heights, .1)
    if flat_error < .26 and variation < .48 and 1.8 <= flat - datum <= 65:
        return ('flat', flat - datum, 0, None, None)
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
                candidates.append((error + (.028 if kind != 'gable' else 0), kind, eave, rise, downhill, None))
        if asymmetric_gables:
            candidates.extend(gable_sections(across,heights,lengths[i],datum,perpendicular))
    if not candidates:
        return None
    error, kind, eave, rise, downhill, section = min(candidates, key=lambda fit: fit[0])
    if error > .52 or error > flat_error * .76 or error > rise * .29:
        return None
    axis = int(np.argmax(np.abs(axes @ downhill)))
    # A steep single plane can be an oversampled side of a gable. Revisit
    # accepted sheds if the observations support both sides of the ridge.
    if not asymmetric_gables and kind == 'shed' and rise / lengths[axis] >= .27:
        sections = (fit for across, width, perpendicular in zip(positions.T, lengths, axes)
                    for fit in gable_sections(across,heights,width,datum,perpendicular)
                    if fit[0] < min(error,fit[3]*.29))
        best = min(sections,key=lambda fit:fit[0],default=None)
        if best is not None:
            error, kind, eave, rise, downhill, section = best
    x, y = polygon.centroid.coords[0]
    lon, lat = to_lon_lat(x,y)
    end_lon, end_lat = to_lon_lat(x+100*downhill[0], y+100*downhill[1])
    bearing = math.degrees(math.atan2((end_lon-lon)*math.cos(math.radians(lat)), end_lat-lat)) % 360
    return (kind, eave - datum, rise, round(bearing, 1) % 360, section)


def roof_pixels(planar, surface, terrain, classes):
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
    if classes is not None:
        # The LiDAR surface also contains foliage and bridge decks. Fit only
        # pixels from the IGN class-6 building swatch.
        labels = classes.read((1,2,3,4), window=window)
        valid &= np.all(labels == np.array([180,20,20,255])[:,None,None], axis=0)
        if valid.sum() < 24 or valid.sum() < .54 * inside.sum():
            return None
    return (xx[valid], yy[valid], top[valid], ground[valid])


def compound_roof(pixels, to_lon_lat):
    x, y, tops, ground = pixels
    heights = tops-ground
    low, high = np.quantile(heights, [.12,.94])
    width, length = np.ptp(x), np.ptp(y)
    if len(heights)<125 or min(width,length)<5.5 or max(width,length)>104 or high>23 or high-low<1.6:
        return None
    lon, lat = to_lon_lat(x,y)
    west,east = math.floor(lon.min()*1e7),math.ceil(lon.max()*1e7)
    south,north = math.floor(lat.min()*1e7),math.ceil(lat.max()*1e7)
    columns, rows = (min(48,math.ceil(span/1.35)+1) for span in (width,length))
    bins = [[] for _ in range(columns*rows)]
    for column,row,height in zip(np.rint((lon*1e7-west)/(east-west)*(columns-1)).astype(int),
                                 np.rint((north-lat*1e7)/(north-south)*(rows-1)).astype(int),heights):
        if 1.7<=height<=25:
            bins[column+row*columns].append(height)
    values = bytes(round(float(np.median(samples))*10) if len(samples)>=2 else 0 for samples in bins)
    if sum(value>0 for value in values)<40:
        return None
    return [[west,north,east,south],columns,rows,base64.b64encode(values).decode('ascii')]


def observations(features, surface, terrain, to_lambert, to_lon_lat, classes=None, total_heights=False,
                 asymmetric_gables=False, compound_classes=None):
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
        for index,polygon in enumerate(geometry.geoms if geometry.geom_type == 'MultiPolygon' else [geometry]):
            planar = transform(polygon, to_lambert, interleaved=False)
            if not planar.is_valid or planar.area < 15:
                continue
            prepared = planar.simplify(.23, preserve_topology=True)
            if len(prepared.exterior.coords) > 40 or len(prepared.interiors) > 3:
                continue
            pixels = roof_pixels(planar, surface, terrain, classes)
            roof = measured = relief = None
            if pixels is not None:
                x,y,tops,ground = pixels
                measured = np.quantile(tops,.93)-np.quantile(ground,.12)
                roof = roof_fit(planar,ground,np.column_stack((x,y)),tops,to_lon_lat,asymmetric_gables)
            if roof is None and compound_classes is not None:
                classified = pixels if compound_classes is classes else roof_pixels(planar,surface,terrain,compound_classes)
                if classified is not None:
                    relief = compound_roof(classified,to_lon_lat)
            roof_material = properties.get('materiaux_de_la_toiture') or None
            height = None
            lidar_height = classes is not None and measured is not None and 1.8<=measured<=90
            if total_heights and roof is None:
                higher,lower = properties.get('altitude_maximale_toit'),properties.get('altitude_minimale_sol')
                accuracy = properties.get('precision_altimetrique')
                if measured is None and higher is not None and lower is not None and accuracy is not None and accuracy<=2.5:
                    measured = higher-lower
                if measured is not None and 1.8<=measured<=90:
                    height = round(float(measured),2)
            if roof is None and not (structure or year or height or total_heights and roof_material or relief):
                continue
            kind, eave, rise, bearing, section = roof if roof else (None, None, None, None, None)
            rings = []
            for ring in [prepared.exterior,*prepared.interiors]:
                ring_lon, ring_lat = to_lon_lat(*np.asarray(ring.coords[:-1]).T)
                rings.append([[round(lon*1e6), round(lat*1e6)] for lon,lat in zip(ring_lon,ring_lat)])
            identifier = properties['cleabs'] if not total_heights or not index else f"{properties['cleabs']}/{index}"
            row = [identifier, rings, kind, round(float(eave),2) if roof else None,
                   round(float(rise),2) if roof else None, bearing, properties.get('nombre_d_etages'),
                   roof_material if roof or total_heights else None, structure, year]
            single_dwelling = properties.get('usage_1') == 'Résidentiel' and properties.get('nombre_de_logements') == 1
            if single_dwelling:
                yield [*row, height, int(lidar_height), section, relief, 1]
                continue
            if relief is not None:
                yield [*row,height,1,None,relief]
            elif section is not None:
                yield [*row,height,int(lidar_height),section]
            else:
                yield [*row,height,int(lidar_height)] if height is not None else row


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ['buildings','surface','terrain','out']:
        parser.add_argument(name, type=Path)
    parser.add_argument('--classes',type=Path,help='LiDAR classification RGBA GeoTIFF on the same grid')
    parser.add_argument('--total-heights',action='store_true',help='Keep supported total heights when a roof form cannot be fitted')
    parser.add_argument('--asymmetric-gables',action='store_true',help='Fit off-centre ridges and independently observed eaves')
    parser.add_argument('--compound-classes',type=Path,help='LiDAR classification RGBA GeoTIFF for roofs without a single profile')
    args = parser.parse_args()
    features = json.loads(args.buildings.read_text())['features']
    to_lambert = Transformer.from_crs('EPSG:4326','EPSG:2154',always_xy=True).transform
    to_lon_lat = Transformer.from_crs('EPSG:2154','EPSG:4326',always_xy=True).transform
    with ExitStack() as stack:
        surface = stack.enter_context(rasterio.open(args.surface))
        terrain = stack.enter_context(rasterio.open(args.terrain))
        classes = stack.enter_context(rasterio.open(args.classes)) if args.classes else None
        compound_classes = classes if args.compound_classes==args.classes else (
            stack.enter_context(rasterio.open(args.compound_classes)) if args.compound_classes else None)
        grid = (surface.crs,surface.transform,surface.shape)
        if any((raster.crs,raster.transform,raster.shape) != grid for raster in [terrain,classes,compound_classes] if raster):
            raise ValueError('LiDAR rasters must share the same Lambert-93 grid')
        roofs = list(observations(features, surface, terrain, to_lambert, to_lon_lat, classes,args.total_heights,
                                  args.asymmetric_gables,compound_classes))
    args.out.write_text(json.dumps(roofs,ensure_ascii=False,separators=(',',':'))+'\n')
    print(len(roofs), dict(Counter(roof[2] for roof in roofs)), 'walls', sum(bool(row[8]) for row in roofs),
          'dates', sum(bool(row[9]) for row in roofs), 'total heights',sum(len(row)>=12 and row[10] is not None for row in roofs),
          'asymmetric roofs',sum(len(row)>=13 and row[12] is not None for row in roofs),
          'compound roofs',sum(len(row)==14 for row in roofs))


if __name__ == '__main__':
    main()
