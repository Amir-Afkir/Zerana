import { inRing } from '../../src/generation/hydro/conditioned-elevation.ts';
import { signedArea } from './simplify-outline.mjs';

const LOCAL_STREETS = new Set(['PRIMARY','SECONDARY','TERTIARY','STREET','PEDESTRIAN','SERVICE']);
const WORK_USES = new Set(['INDUSTRIAL','COMMERCIAL']);
const CELL_METERS = 48;
const empty = () => ({area:0,low:0,vertical:0,count:0,street:0});

function bounds(points) {
  let west=Infinity,north=Infinity,east=-Infinity,south=-Infinity;
  for (const [x,y] of points) {
    west=Math.min(west,x); north=Math.min(north,y); east=Math.max(east,x); south=Math.max(south,y);
  }
  return {west,north,east,south};
}

function nearbyBuildings(buildings,id,tileMeters) {
  const scale=2**id.z;
  return buildings.map(building=>{
    const raw=building.outer.map(([u,v])=>[(u*scale-id.x)*tileMeters,(v*scale-id.y)*tileMeters]);
    const {west,north,east,south}=bounds(raw);
    const area=Math.abs(signedArea(raw))-building.holes.reduce((sum,hole)=>sum+Math.abs(signedArea(
      hole.map(([u,v])=>[(u*scale-id.x)*tileMeters,(v*scale-id.y)*tileMeters]))),0);
    return {building,x:(west+east)/2,y:(north+south)/2,area:Math.max(0,area),
      width:Math.min(east-west,south-north),height:building.heightMeters??(building.levels??0)*3.2};
  });
}

function districtsByCell(layers,tileMeters,bin,index) {
  const zones=new Map();
  for(const layer of layers){
    if(layer.name!=='landuse')continue;
    const factor=tileMeters/layer.extent;
    for(const {attributes:{use},paths} of layer.features){
      if(!WORK_USES.has(use)||!paths.length)continue;
      let polygon;
      for(const path of paths){
        const ring=path.map(([x,y])=>[x*factor,y*factor]);
        if(signedArea(ring)>0){
          const box=bounds(ring);
          polygon={use,outer:ring,holes:[],box};
          for(let y=bin(box.north);y<=bin(box.south);y++)for(let x=bin(box.west);x<=bin(box.east);x++){
            const key=index(x,y);
            if(!zones.has(key))zones.set(key,[]);
            zones.get(key).push(polygon);
          }
        }else if(polygon)polygon.holes.push(ring);
      }
    }
  }
  return zones;
}

export function withBuildingNeighborhoods(buildings,road,layers) {
  if(!buildings?.length)return buildings;
  const {z,y}=road, tileMeters=2*Math.PI*6378137/(2**z*Math.cosh(Math.PI*(1-2*(y+.5)/2**z)));
  const cells=Math.max(2,Math.min(16,Math.round(tileMeters/CELL_METERS))),size=tileMeters/cells;
  const bin=value=>Math.max(0,Math.min(cells-1,Math.floor(value/size)));
  const index=(x,y)=>y*cells+x;
  const grid=Array.from({length:cells*cells},empty);
  const items=nearbyBuildings(buildings,road,tileMeters);
  const ground=new Map();
  for(const item of items){
    if(item.building.minHeightMeters!==undefined||item.area<12)continue;
    const key=item.building.parentFeatureId??item.building.featureId??item.building.id;
    const prior=ground.get(key);
    if(!prior||prior.area<item.area||prior.area===item.area&&item.building.id<prior.building.id)ground.set(key,item);
  }
  for(const {x,y,area,height,width} of ground.values()){
    const cell=grid[index(bin(x),bin(y))];
    cell.area+=area;
    cell.count++;
    if(height>=12)cell.vertical+=area;
    if(width<=19&&area<=410&&height<=11)cell.low+=area;
  }
  const roadScale=tileMeters/road.extent;
  for(const {attributes,lines} of road.features){
    if(attributes.structure==='bridge'||attributes.structure==='tunnel'||!LOCAL_STREETS.has(attributes.category))continue;
    for(const line of lines)for(let i=1;i<line.length;i++){
      const [x,y]=line[i-1],dx=line[i][0]-x,dy=line[i][1]-y;
      const length=Math.hypot(dx,dy)*roadScale;
      const count=Math.ceil(length/size);
      for(let j=0;j<count;j++){
        const p=(j+.5)/count, east=(x+p*dx)*roadScale,south=(y+p*dy)*roadScale;
        if(east>=0&&east<tileMeters&&south>=0&&south<tileMeters)grid[index(bin(east),bin(south))].street+=length/count;
      }
    }
  }
  const regions=grid.map((_,key)=>{
    const x=key%cells,y=Math.floor(key/cells),sum=empty();
    let surveyedArea=0;
    for(let j=Math.max(0,y-1);j<=Math.min(cells-1,y+1);j++)for(let i=Math.max(0,x-1);i<=Math.min(cells-1,x+1);i++){
      const sample=grid[index(i,j)],weight=1-.25*(Math.abs(x-i)+Math.abs(y-j));
      surveyedArea+=size*size*weight;
      for(const property in sum)sum[property]+=sample[property]*weight;
    }
    return {...sum,coverage:sum.area/surveyedArea,streetDensity:sum.street/surveyedArea};
  });
  const zones=districtsByCell(layers,tileMeters,bin,index);
  return items.map(({building,x,y,width,area,height})=>{
    const key=index(bin(x),bin(y));
    const point=[x,y];
    const zone=zones.get(key)?.find(({box,outer,holes})=>x>=box.west&&x<=box.east&&y>=box.north&&y<=box.south&&
      inRing(point,outer)&&!holes.some(hole=>inRing(point,hole)))?.use;
    const isGeneric=['unknown',undefined].includes(building.use);
    let neighborhood;
    if(building.use==='industrial'||(zone==='INDUSTRIAL'&&isGeneric&&area>=130&&height<=24))neighborhood='industrial';
    else if(zone==='COMMERCIAL'&&(isGeneric||building.use==='commercial')&&area>=105)neighborhood='commercial';
    else {
      const u=Math.max(0,Math.min(cells-1,x/size-.5)),v=Math.max(0,Math.min(cells-1,y/size-.5));
      const col=Math.floor(u),row=Math.floor(v),east=Math.min(col+1,cells-1),south=Math.min(row+1,cells-1);
      const a=regions[index(col,row)],b=regions[index(east,row)],c=regions[index(col,south)],d=regions[index(east,south)];
      const dx=u-col,dy=v-row;
      const blend=property=>(a[property]*(1-dx)+b[property]*dx)*(1-dy)+(c[property]*(1-dx)+d[property]*dx)*dy;
      const coverage=blend('coverage'),builtArea=blend('area');
      if(blend('count')>=3){
        if(blend('streetDensity')>=.0025&&(coverage>=.31||coverage>=.18&&blend('vertical')>=builtArea*.52))neighborhood='compact';
        else if(width<=23&&area<=570&&height<=13&&blend('low')>=builtArea*.54)neighborhood='residential';
      }
    }
    return neighborhood?{...building,neighborhood}:building;
  });
}
