import * as THREE from 'three';
import { DISTRICT_GRID } from '../../src/generation/buildings/synthetic.ts';
import { metricAt } from '../../src/generation/roads/footprint.ts';
import { DEFAULT_ROAD_WIDTHS } from '../../src/generation/roads/surface-style.ts';
import { threeLocalToEcef } from '../../src/geo/three-frame.ts';
import { ecefToGeodetic } from '../../src/geo/ecef.ts';
import { projectMercator } from '../../src/geo/mercator.ts';
import { ROAD_SIDEWALK_WIDTH_METERS } from '../../src/generation/roads/street-layout.ts';

const BLOCKS = DISTRICT_GRID.extent * 2 ** DISTRICT_GRID.sourceLevel / DISTRICT_GRID.step;
const ARTERIAL_EVERY = DISTRICT_GRID.arterialStep / DISTRICT_GRID.step;
const SIDEWALK_METERS = ROAD_SIDEWALK_WIDTH_METERS;
const PATH_MASK_SIZE = 128;
const STREET_HALF_WIDTH = DEFAULT_ROAD_WIDTHS.STREET / 2;
const ARTERIAL_HALF_WIDTH = DEFAULT_ROAD_WIDTHS.PRIMARY / 2;

/** Sidewalk shoulders are evaluated against the same lattice and estimated
 * widths as district roads. Paths are a small mask clipped to the owning block. */
export function districtPaving(packet) {
  const { id } = packet;
  const scale = 2 ** id.level;
  const gridScale = BLOCKS / scale;
  const west = id.x / scale, north = id.y / scale;
  const near = metricAt([west, north]), far = metricAt([west, north + 1 / scale]);
  return {
    origin: new THREE.Vector2(id.x * gridScale % ARTERIAL_EVERY, id.y * gridScale % ARTERIAL_EVERY),
    gridScale,
    metricNorth: new THREE.Vector2(near[0] / BLOCKS, near[1] / BLOCKS),
    metricSouth: new THREE.Vector2(far[0] / BLOCKS, far[1] / BLOCKS),
    arterialEvery: ARTERIAL_EVERY,
    halfWidths: new THREE.Vector2(STREET_HALF_WIDTH, ARTERIAL_HALF_WIDTH),
    sidewalkWidth: SIDEWALK_METERS,
    paths: approachTexture(),
  };
}

function approachTexture() {
  const size = PATH_MASK_SIZE;
  const texture = new THREE.DataTexture(new Uint8Array(size * size * 4), size, size);
  texture.name = 'district-approach-paths';
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  return texture;
}

export function districtMapPoint(packet, point) {
  const position=ecefToGeodetic(threeLocalToEcef(point,packet.anchor));
  const {u,v}=projectMercator(position.longitudeRad,position.latitudeRad);
  return [u+Math.round(packet.id.x/2**packet.id.level-u),v];
}

export function districtApproach(packet, {center,outward,garage}) {
  const [u,v]=districtMapPoint(packet,center);
  const [metersU,metersV]=metricAt([u,v]);
  const alongX=Math.abs(outward[0])>Math.abs(outward[1]);
  const axis=alongX ? u : v;
  const meters=alongX ? metersU : metersV;
  const direction=Math.sign(outward[alongX ? 0 : 1]);
  const row=Math.round(axis*BLOCKS);
  const halfRoad=row%ARTERIAL_EVERY===0 ? ARTERIAL_HALF_WIDTH : STREET_HALF_WIDTH;
  const curb=row/BLOCKS-direction*(halfRoad+(garage ? .10 : SIDEWALK_METERS-.28))/meters;
  return {u,v,metersU,metersV,alongX,curb,distance:(curb-axis)*direction*meters};
}

/** Paint to the threshold that was actually built, including corner garages. */
export function updateDistrictApproaches(texture,packet,approaches,buildings=[],walls=[],trees=[]) {
  const size=texture.image.width,data=texture.image.data;
  const scale=2**packet.id.level,west=packet.id.x/scale,north=packet.id.y/scale;
  data.fill(0);
  for(const approach of approaches){
    const {width,garage}=approach;
    const {u,v,metersU,metersV,alongX,curb,distance}=districtApproach(packet,approach);
    if(distance<=.08||distance>14)continue;
    const halfPath=Math.max(.56,width*.5+.12);
    const du=halfPath/metersU,dv=halfPath/metersV;
    const [left,right]=alongX ? [Math.min(curb,u),Math.max(curb,u)] : [u-du,u+du];
    const [near,far]=alongX ? [v-dv,v+dv] : [Math.min(curb,v),Math.max(curb,v)];
    const col0=(left-west)*scale,col1=(right-west)*scale;
    const row0=1-(far-north)*scale,row1=1-(near-north)*scale;
    const channel=Number(garage);
    for (let y = Math.max(0, Math.floor(row0 * size)); y < Math.min(size, Math.ceil(row1 * size)); y++) {
      const overlapY = Math.min(y + 1, row1 * size) - Math.max(y, row0 * size);
      for (let x = Math.max(0, Math.floor(col0 * size)); x < Math.min(size, Math.ceil(col1 * size)); x++) {
        const overlapX = Math.min(x + 1, col1 * size) - Math.max(x, col0 * size);
        const index=(y*size+x)*4+channel;
        data[index]=Math.max(data[index],Math.round(Math.min(overlapX,overlapY)*255));
      }
    }
  }
  const [metersU,metersV]=metricAt([west,north]);
  const pixelX=metersU/(size*scale), pixelY=metersV/(size*scale);
  const pixels=point=>{
    const [u,v]=districtMapPoint(packet,point);
    return [(u-west)*metersU,(north+1/scale-v)*metersV];
  };
  const paintContact=(a,b,radius,channel)=>{
      const [ax,ay]=pixels(a),[bx,by]=pixels(b),radius2=radius*radius;
      const dx=bx-ax,dy=by-ay,length2=dx*dx+dy*dy;
      const left=Math.max(0,Math.floor((Math.min(ax,bx)-radius)/pixelX));
      const right=Math.min(size,Math.ceil((Math.max(ax,bx)+radius)/pixelX));
      const bottom=Math.max(0,Math.floor((Math.min(ay,by)-radius)/pixelY));
      const top=Math.min(size,Math.ceil((Math.max(ay,by)+radius)/pixelY));
      for(let y=bottom;y<top;y++)for(let x=left;x<right;x++){
        const px=(x+.5)*pixelX-ax,py=(y+.5)*pixelY-ay;
        const t=length2>.001 ? Math.max(0,Math.min(1,(px*dx+py*dy)/length2)) : 0;
        const distance=(px-t*dx)**2+(py-t*dy)**2;
        if(distance>=radius2)continue;
        const value=Math.round(255*(1-distance/radius2)**2);
        const index=(y*size+x)*4+channel;
        data[index]=Math.max(data[index],value);
      }
  };
  for(const building of buildings)for(const ring of [building.outer,...building.holes])
    for(let i=0;i<ring.length;i++)paintContact(ring[i],ring[(i+1)%ring.length],1.15,2);
  for(const {line,bed} of walls){
    paintContact(...line,.78,2);
    if(bed)paintContact(...bed,.76,3);
  }
  for(const {position,radiusMeters,variant} of trees) {
    if(!['woodland','conifer','orchard'].includes(variant)) continue;
    paintContact(position,position,radiusMeters*.75,2);
    paintContact(position,position,Math.min(1.7,radiusMeters*.55),3);
  }
  texture.needsUpdate=true;
}
