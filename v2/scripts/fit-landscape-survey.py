"""Compile an IGN LiDAR / CoSIA excerpt into ground classes and vegetation.

Run with the MNS, MNT, LiDAR class GeoTIFF and CoSIA PNG from the same WMS
grid, the BD TOPO hedges and buildings, and the cadastral parcels. Optional
BD TOPO paths and water keep foliage roots out of mapped openings. Requires
numpy, scipy, rasterio, pyproj and shapely. Only the compiled result ships.
"""
import argparse
import base64
import gzip
import json
import math
import struct
import warnings
from collections import Counter
from itertools import groupby
from pathlib import Path

import numpy as np
import rasterio
from pyproj import Transformer
from rasterio.errors import NotGeoreferencedWarning
from scipy import ndimage
from scipy.spatial import cKDTree
from shapely import contains_xy, transform
from shapely.geometry import LineString, box, shape
from shapely.ops import linemerge, unary_union


CLASSES = ['UNKNOWN','HARDSCAPE','GRAVEL','DIRT','WOOD','SCRUB','GRASS','CROPS','VINEYARD','SNOW','SAND']
# CoSIA WMS legend in the order of its swatches. Hydrography and roofs keep
# their own sources. A non-permeable surface gives a hardscape material.
COSIA = [((206,112,121),0), ((152,119,82),2), ((166,170,183),1), ((98,208,255),0),
         ((187,176,150),3), ((51,117,161),0), ((233,239,254),9), ((18,100,33),4),
         ((76,145,41),4), ((181,195,53),5), ((176,130,144),8), ((140,215,106),6),
         ((222,207,85),7), ((208,163,73),3), ((185,226,212),0), ((223,139,82),5), ((34,34,34),0)]


def load_cosia(path, grid):
    with warnings.catch_warnings():
        warnings.simplefilter('ignore', NotGeoreferencedWarning)
        with rasterio.open(path) as image:
            if image.shape != grid:
                raise ValueError('CoSIA and LiDAR crops must have the same dimensions')
            rgba = image.read((1,2,3,4)).transpose(1,2,0)
    rgb = rgba[:,:,:3].astype(np.int32)
    best = np.full(grid, 1_000_000, dtype=np.int32)
    second = best.copy()
    label = np.zeros(grid, dtype=np.uint8)
    for index,(color,_material) in enumerate(COSIA):
        error = np.sum((rgb-color)**2, axis=2, dtype=np.int32)
        nearer = error < best
        second = np.where(nearer,best,np.minimum(second,error))
        np.minimum(best,error,out=best)
        label[nearer] = index
    good = (best < 625) & (second-best > 72) & (rgba[:,:,3] >= 240)
    return np.where(good,np.array([value for _,value in COSIA],dtype=np.uint8)[label],0), np.where(good,label,255)


def river_surfaces(orthophoto, labels, above, below, resolution):
    with warnings.catch_warnings():
        warnings.simplefilter('ignore', NotGeoreferencedWarning)
        with rasterio.open(orthophoto) as image:
            if image.shape!=labels.shape or image.count<3:
                raise ValueError('The orthophoto must use the same grid as CoSIA and LiDAR')
            red,green,blue=image.read((1,2,3)).astype(np.int32)
    # Match exposed sediment in the photo to low terrain near a river channel.
    # A pale quay, towpath or rooftop alone is insufficient evidence of sand.
    bodies,_=ndimage.label(labels==5)
    areas=np.bincount(bodies.ravel())*resolution**2
    areas[0]=0
    wet=(areas[bodies]>=2500)&(below>0)
    if not wet.any():
        raise ValueError('The survey contains no supported river channel')
    distance,indices=ndimage.distance_transform_edt(~wet,sampling=resolution,return_indices=True)
    floodplain=(distance<=50)&(below>0)&(below-below[tuple(indices)]<=3)
    pale=(red>=123)&(green>=113)&(red-green>=3)&(red-green<=36)&(green-blue>=7)&(green-blue<=38)
    sand=floodplain&pale&np.isin(labels,(4,5))&(above>0)&(above-below<=.8)
    groups,_=ndimage.label(sand)
    patches=np.bincount(groups.ravel())*resolution**2
    patches[0]=0
    return patches[groups]>=25,floodplain


def plant_exclusions(roads, water, extent, lambert):
    regions = []
    for path in (roads, water):
        if not path:
            continue
        for feature in json.loads(path.read_text())['features']:
            attributes = feature['properties']
            if str(attributes.get('position_par_rapport_au_sol') or 0) != '0':
                continue
            geometry = transform(shape(feature['geometry']), lambert.transform, interleaved=False)
            if path == roads:
                if attributes.get('etat_de_l_objet') != 'En service':
                    continue
                narrow = attributes.get('nature') in ('Sentier', 'Chemin')
                width = attributes.get('largeur_de_chaussee') or (1.8 if narrow else 4.4)
                geometry = geometry.buffer(width * .5 + .22)
            regions.append(geometry.intersection(extent))
    return unary_union(regions)


def hedgerows(path, extent):
    entries = json.loads(path.read_text())['features']
    for feature in sorted(entries,key=lambda item:item['properties']['cleabs']):
        geometry = shape(feature['geometry']).intersection(extent)
        lines = list(geometry.geoms) if hasattr(geometry,'geoms') else [geometry]
        for index,line in enumerate(lines):
            if line.geom_type != 'LineString' or line.length < .00004:
                continue
            data = feature['properties']
            coordinates = [[round(lon*1e6),round(lat*1e6)] for lon,lat,*_ in line.coords]
            height = data.get('hauteur') or 1.65
            width = data.get('largeur') or 1.15
            yield [f"{data['cleabs']}/{index}", coordinates, round(min(4,height),2), round(min(4,width)*.5,2)]


def parcel_hedges(parcels, buildings, known_axes, height, vegetation, cover, frame, lambert, lon_lat):
    """Follow parcel edges only where LiDAR measures a continuous low canopy.

    Paved gaps, mapped shrubs behind an existing hedge, building edges and
    isolated trees cannot contribute evidence for an estimated hedge.
    """
    extent = box(*frame.bounds).buffer(-2)
    world_bounds = box(*lambert.transform_bounds(*frame.bounds, direction='INVERSE'))
    def projected_polygons(features):
        for feature in features:
            polygon = shape(feature['geometry'])
            if polygon.is_valid and polygon.intersects(world_bounds):
                yield transform(polygon,lambert.transform,interleaved=False)

    with gzip.open(parcels, 'rt') as file:
        cadastral = list(projected_polygons(json.load(file)['features']))
    footprints = list(projected_polygons(json.loads(buildings.read_text())['features']))
    # Exact shared parcel edges are unioned. Only retain inhabited plots and
    # keep a buffer at the roof / wall contact, where LiDAR mixed returns occur.
    settlement = unary_union([footprint.buffer(28) for footprint in footprints])
    exclusions = unary_union([footprint.buffer(.85) for footprint in footprints] +
        [transform(axis,lambert.transform,interleaved=False).buffer(1.9) for axis in known_axes])
    clipped = unary_union([polygon.boundary.simplify(.18).intersection(extent) for polygon in cadastral])
    lines = linemerge(clipped) if clipped.geom_type=='MultiLineString' else clipped
    candidates = []
    for boundary in getattr(lines,'geoms',[lines]):
        if boundary.geom_type!='LineString' or boundary.length<4.2 or not boundary.intersects(settlement):
            continue
        points = np.asarray(boundary.coords)
        segment = np.diff(points,axis=0)
        lengths = np.linalg.norm(segment,axis=1)
        stations = np.arange(.25,boundary.length,.50)
        offsets = np.array([-1.0,-.50,0.,.50,1.0])
        joints = np.r_[0,np.cumsum(lengths)]
        at = np.searchsorted(joints,stations,side='right')-1
        direction = segment[at]/lengths[at,None]
        normal = np.column_stack((-direction[:,1],direction[:,0]))
        centers = points[at]+direction*(stations-joints[at])[:,None]
        strip = centers[:,None,:]+offsets[None,:,None]*normal[:,None,:]
        cols = np.clip(np.floor((strip[:,:,0]-frame.bounds.left)/frame.res[0]).astype(int),0,frame.width-1)
        rows = np.clip(np.floor((frame.bounds.top-strip[:,:,1])/frame.res[1]).astype(int),0,frame.height-1)
        values = height[rows,cols]
        paving = cover[rows,cols]==1
        evidence = vegetation[rows,cols] & (values>=.66) & (values<=2.5) & ~paving
        forbidden = contains_xy(exclusions,centers[:,0],centers[:,1]) | (paving[:,1:4].sum(axis=1)>=2)
        measured = evidence.sum(axis=1)>=2
        support = measured & ~forbidden
        # Bridge at most one sparse return. A classified paved opening always
        # ends a run, so a recognisable break for a gate remains open.
        filled = support.copy()
        filled[1:-1] |= support[:-2]&support[2:]&~forbidden[1:-1]
        limits = np.flatnonzero(np.diff(np.r_[False,filled,False])).reshape(-1,2)
        for start,end in limits:
            if end-start<9 or support[start:end].mean()<.82:
                continue
            measured_points = evidence[start:end] & support[start:end,None]
            profile = values[start:end][measured_points]
            if np.quantile(profile,.82)-np.quantile(profile,.18)>.86:
                continue
            lateral = np.broadcast_to(offsets,measured_points.shape)[measured_points]
            axis = centers[start:end]+normal[start:end]*float(np.median(lateral))
            span = LineString(axis).simplify(.24)
            if span.length<4 or not settlement.covers(span):
                continue
            width = np.clip(np.quantile(lateral,.9)-np.quantile(lateral,.1)+.46,.65,1.9)
            candidates.append((span,round(float(np.median(profile)),2),round(float(width*.5),2)))
    # Multipart or slightly doubled cadastral edges may describe the same
    # hedge. Keep the longest trace and reject coincident fragments.
    accepted = []
    for axis,tall,radius in sorted(candidates,key=lambda row:(-row[0].length,row[0].bounds)):
        if len(accepted)+len(known_axes)>=768:
            break
        if any(axis.intersection(band).length>axis.length*.56 for band in accepted):
            continue
        coordinates = [[round(lon*1e6),round(lat*1e6)] for lon,lat in (lon_lat(*xy) for xy in axis.coords)]
        if len(set(map(tuple,coordinates)))<2:
            continue
        accepted.append(axis.buffer(.8))
        # The identifier derives from the line coordinates only. No cadastral
        # parcel identifier or ownership property goes into the game bundle.
        yield [f"parcel/{coordinates[0][0]}/{coordinates[0][1]}/{coordinates[-1][0]}/{coordinates[-1][1]}",
               coordinates,tall,radius]


def crowns(mask, heights, pines, affine, to_lon_lat, shrub, bank=False):
    components, _ = ndimage.label(mask, structure=np.ones((3,3),dtype=np.uint8))
    smooth = ndimage.gaussian_filter(np.where(mask,heights,0),1) / np.maximum(.25,ndimage.gaussian_filter(mask.astype(np.float32),1))
    peaks = mask & (smooth == ndimage.maximum_filter(smooth, size=5 if bank else 7 if shrub else 11))
    for component,window in enumerate(ndimage.find_objects(components),1):
        if window is None:
            continue
        rows,cols = np.nonzero(components[window] == component)
        if rows.size < (3 if bank else 8 if shrub else 12):
            continue
        points = np.column_stack((rows+window[0].start, cols+window[1].start))
        positions = points[peaks[points[:,0],points[:,1]]]
        if not len(positions):
            positions = points[[np.argmax(smooth[points[:,0],points[:,1]])]]
        ranked = sorted(positions, key=lambda p:(-smooth[p[0],p[1]],p[0],p[1]))
        seeds = []
        for seed in ranked:
            height = smooth[tuple(seed)]
            distance = (2.1 if bank else 2.65 if shrub else np.clip(1.75+.3*height,3.8,8.5)) / affine.a
            if all(np.dot(seed-other,seed-other) >= distance*distance for other in seeds):
                seeds.append(seed)
        membership = cKDTree(seeds).query(points)[1]
        for i,peak in enumerate(seeds):
            patch = points[membership==i]
            if len(patch) < (3 if bank else 7 if shrub else 10):
                continue
            pr,pc = patch.T
            height = float(np.quantile(heights[pr,pc],.92))
            radius = float(np.clip(np.sqrt(len(patch)*affine.a**2/np.pi),.4,8.9))
            if shrub or len(seeds)==1:
                # Centre a standalone crown; keep a measured high point in a
                # group so a long canopy does not move onto a neighbour's plot.
                center = np.average(patch,axis=0,weights=np.maximum(.4,smooth[pr,pc]))
                peak = patch[np.argmin(np.sum((patch-center)**2,axis=1))]
            row,col = peak
            x,y = affine * (col+.5,row+.5)
            lon,lat = to_lon_lat(x,y)
            species = 4 if bank else 2 if shrub else 1 if np.mean(pines[pr,pc]) > .58 else 0
            yield [round(lon*1e6),round(lat*1e6),round(height,2),round(radius,2),species]


def mercator_grid(ground, seen, dataset):
    west,south,east,north = Transformer.from_crs('EPSG:2154','EPSG:3857',always_xy=True).transform_bounds(*dataset.bounds)
    width,height = int(np.ceil((east-west)/1.62)),int(np.ceil((north-south)/1.62))
    rows,cols = np.indices((height,width),dtype=np.float64)
    x = west+(cols+.5)*(east-west)/width
    y = north-(rows+.5)*(north-south)/height
    x,y = Transformer.from_crs('EPSG:3857','EPSG:2154',always_xy=True).transform(x,y)
    cols,rows = (x-dataset.bounds.left)/dataset.res[0],(dataset.bounds.top-y)/dataset.res[1]
    inside = (rows>=0) & (rows<dataset.height) & (cols>=0) & (cols<dataset.width)
    col,row = np.clip(cols,0,dataset.width-1).astype(int),np.clip(rows,0,dataset.height-1).astype(int)
    sampled = np.where(inside,ground[row,col]+seen[row,col]*128,0).astype(np.uint8)
    pairs = bytearray()
    for code,run in groupby(sampled.ravel()):
        length = sum(1 for _ in run)
        while length > 256:
            pairs.extend((255,code));length-=256
        pairs.extend((length-1,code))
    diameter = 2*np.pi*6378137
    return dict(bounds=[.5+west/diameter,.5-north/diameter,.5+east/diameter,.5-south/diameter],
                width=width,height=height,runs=base64.b64encode(pairs).decode('ascii'))


def thin_crowns(plants):
    # Lower clumps are represented once at the scale of the shrub model.
    # Prefer the largest observed volume among detections of the same clump.
    ordered = sorted(plants,key=lambda p:(p[4] in (2,4),-p[3]*p[3]*p[2],p[0],p[1]))
    bins = {}
    kept = []
    for plant in ordered:
        lon,lat,height,radius,kind = plant
        x,y = lon*.1112*math.cos(math.radians(lat/1e6)),lat*.1112
        ix,iy = math.floor(x/4),math.floor(y/4)
        low_canopy = kind in (2,4)
        separation = 2.15 if kind==4 else 3.2 if low_canopy else min(2.35,.9+radius*.48)
        neighbours = [item for dx in [-1,0,1] for dy in [-1,0,1] for item in bins.get((ix+dx,iy+dy),[])]
        if any((u-x)**2+(v-y)**2 < (separation if shrub==low_canopy else 1.25)**2 for u,v,shrub in neighbours):
            continue
        bins.setdefault((ix,iy),[]).append((x,y,low_canopy))
        kept.append(plant)
    return sorted(kept)


def pack_crowns(plants):
    lon0 = min((plant[0] for plant in plants),default=0)
    lat0 = min((plant[1] for plant in plants),default=0)
    points = bytearray()
    for lon,lat,height,radius,variant in plants:
        points.extend(struct.pack('<HHHBB',lon-lon0,lat-lat0,round(height*10),round(radius*20),variant))
    return dict(plantOrigin=[lon0,lat0],plants=base64.b64encode(points).decode('ascii'))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ['surface','terrain','classes','cosia','hedges','buildings','parcels','out']:
        parser.add_argument(name,type=Path)
    parser.add_argument('--river-orthophoto',type=Path,help='IGN RGB image on the same Lambert-93 grid for river sediment')
    parser.add_argument('--roads',type=Path,help='BD TOPO road and trail axes to keep clear of vegetation roots')
    parser.add_argument('--water',type=Path,help='BD TOPO water polygons to keep clear of vegetation roots')
    args = parser.parse_args()
    latlon = Transformer.from_crs('EPSG:2154','EPSG:4326',always_xy=True).transform
    lambert = Transformer.from_crs('EPSG:4326','EPSG:2154',always_xy=True)
    with rasterio.open(args.surface) as surface,rasterio.open(args.terrain) as terrain,rasterio.open(args.classes) as labels:
        if any(frame.crs is None or frame.crs.to_epsg()!=2154 or (frame.transform,frame.shape)!=(surface.transform,surface.shape)
               for frame in [surface,terrain,labels]):
            raise ValueError('LiDAR rasters must share the same Lambert-93 grid')
        above,below = surface.read(1),terrain.read(1)
        rgb = labels.read((1,2,3,4))
        seen = (rgb[3]==255) & (above>0) & (below>0)
        height = np.where(seen,np.maximum(0,above-below),0)
        green = (rgb[0]==70) & (rgb[1]==150) & (rgb[2]==60) & seen
        exclusions = plant_exclusions(args.roads,args.water,box(*surface.bounds),lambert)
        if not exclusions.is_empty:
            row,col = np.nonzero(green)
            x,y = surface.transform * (col+.5,row+.5)
            green[row,col] &= ~contains_xy(exclusions,x,y)
        tree_mask = green & (height>=3) & (height<=44)
        shrub_mask = green & (height>=.85) & (height<3) & (ndimage.distance_transform_edt(~tree_mask)*surface.res[0]>.75)
        ground,cover_labels = load_cosia(args.cosia,surface.shape)
        pines=cover_labels==7
        if args.river_orthophoto:
            sand,floodplain=river_surfaces(args.river_orthophoto,cover_labels,above,below,surface.res[0])
            ground[sand]=CLASSES.index('SAND')
            # Inspect the low canopy along the existing floodplain at finer
            # spacing than garden shrubs. An identified pavement or channel
            # remains clear even when a crown casts a LiDAR return over it.
            river_shrubs=floodplain & green & (height>=.58) & (height<3) & ~sand & np.isin(cover_labels,(8,9,10,11,15,255))
            ground[river_shrubs & (ground==CLASSES.index('GRASS'))]=CLASSES.index('SCRUB')
            shrub_mask &= ~river_shrubs
        west,south,east,north = lambert.transform_bounds(*surface.bounds,direction='INVERSE')
        hedges = list(hedgerows(args.hedges,box(west,south,east,north)))
        axes = [shape({'type':'LineString','coordinates':[(x/1e6,y/1e6) for x,y in coordinates]}) for _,coordinates,_,_ in hedges]
        hedges.extend(parcel_hedges(args.parcels,args.buildings,axes,height,green,ground,surface,lambert,latlon))
        protected = unary_union([transform(LineString([(x/1e6,y/1e6) for x,y in coordinates]),lambert.transform,
            interleaved=False).buffer(radius+.55 if ident.startswith('parcel/') else 1.8)
            for ident,coordinates,_,radius in hedges])
        plants = list(crowns(tree_mask,height,pines,surface.transform,latlon,False))
        plants.extend(plant for plant in crowns(shrub_mask,height,pines,surface.transform,latlon,True)
                      if not contains_xy(protected,*lambert.transform(plant[0]/1e6,plant[1]/1e6)))
        if args.river_orthophoto:
            plants.extend(plant for plant in crowns(river_shrubs,height,pines,surface.transform,latlon,True,bank=True)
                          if not contains_xy(protected,*lambert.transform(plant[0]/1e6,plant[1]/1e6)))
            inverse=~surface.transform
            for plant in plants:
                col,row=inverse*lambert.transform(plant[0]/1e6,plant[1]/1e6)
                if plant[4]==0 and 0<=col<surface.width and 0<=row<surface.height and floodplain[int(row),int(col)]:
                    plant[4]=3
        # A rounded or averaged crown centre can move back over a path edge.
        if not exclusions.is_empty:
            plants = [plant for plant in plants
                      if not contains_xy(exclusions,*lambert.transform(plant[0]/1e6,plant[1]/1e6))]
        plants = thin_crowns(plants)
        mask = mercator_grid(ground,seen,surface)
    data = dict(version=2,classes=CLASSES,hedges=hedges,**mask,**pack_crowns(plants))
    args.out.write_text(json.dumps(data,separators=(',',':'))+'\n')
    print(dict(Counter(row[4] for row in plants)),len(hedges),'hedge lines',mask['width'],mask['height'],args.out.stat().st_size,'bytes')


if __name__ == '__main__':
    main()
