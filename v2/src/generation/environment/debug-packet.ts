import type { TerrainCellPacket } from '../terrain/terrain-builder.js';
import { sampleTerrainPoint, terrainSegmentParameters } from '../terrain/surface-query.js';
import { interpolate, fraction } from '../roads/exact.js';
import { clipEnvironmentCell, environmentAt } from './kernel.js';
import type { CanonicalEnvironmentTile, EnvironmentCell } from './kernel.js';
import { ENV_LIMITS as L } from './model.js';
import type { EnvironmentAttributes } from './model.js';

export interface EnvironmentPacket {
  readonly schema:'environment-debug-v1'; readonly cellKey:string; readonly terrainSourceId:string;
  readonly positions:Float32Array; readonly colors:Float32Array; readonly segmentCount:number;
  readonly categories:readonly EnvironmentCategoryRange[];
  readonly fragmentCount:number; readonly sourceZoom:number; readonly sourceTiles:readonly string[];
  readonly missingLayers:readonly string[]; readonly classCounts:Readonly<Record<string,number>>;
  readonly center:readonly EnvironmentAttributes[];
  readonly surfaceAuthority:'diagnostic-on-terrain'; readonly hydroAuthority:'unresolved';
}

/** Linear RGB, shared by diagnostic segments and their legend. */
export const ENVIRONMENT_CATEGORIES = [
  { id:'water-area', group:'water', color:[.02,.42,1] },
  { id:'waterway', group:'water', color:[.08,.83,1] },
  { id:'wetland', group:'water', color:[.51,.21,.99] },
  { id:'wood', group:'cover', color:[.055,.78,.24] },
  { id:'open-vegetation', group:'cover', color:[.52,.91,.087] },
  { id:'agriculture', group:'cover', color:[.99,.63,.055] },
  { id:'bare', group:'cover', color:[.67,.55,.43] },
  { id:'green-space', group:'use', color:[.075,.72,.58] },
  { id:'residential', group:'use', color:[.91,.31,.58] },
  { id:'economic', group:'use', color:[1,.27,.13] },
  { id:'public', group:'use', color:[.95,.59,.88] },
  { id:'transport', group:'use', color:[.43,.56,.95] },
  { id:'other', group:'use', color:[.65,.68,.73] },
] as const;

export type EnvironmentCategory = typeof ENVIRONMENT_CATEGORIES[number]['id'];
export interface EnvironmentCategoryRange {
  readonly id:EnvironmentCategory;
  readonly firstSegment:number;
  readonly segmentCount:number;
  readonly fragmentCount:number;
}

export function environmentCategory(a:EnvironmentAttributes):EnvironmentCategory {
  if(a.layer==='water')return 'water-area';
  if(a.layer==='waterway')return 'waterway';
  if(a.wetland)return 'wetland';
  if(a.cover==='WOOD')return 'wood';
  if(a.cover==='SCRUB'||a.cover==='GRASS')return 'open-vegetation';
  if(a.cover==='CROPS'||a.use==='AGRICULTURE')return 'agriculture';
  if(a.cover==='ICE'||a.cover==='SNOW'||a.cover==='SAND'||a.cover==='ROCK')return 'bare';
  if(a.use==='PARK'||a.use==='PROTECTED'||a.use==='CEMETERY')return 'green-space';
  if(a.use==='RESIDENTIAL')return 'residential';
  if(a.use==='COMMERCIAL'||a.use==='INDUSTRIAL')return 'economic';
  if(a.use==='FACILITY'||a.use==='SPORT')return 'public';
  if(a.use==='AIRPORT'||a.use==='PARKING')return 'transport';
  return 'other';
}

export function buildEnvironmentPacket(tiles:readonly CanonicalEnvironmentTile[],terrain:TerrainCellPacket,
  prepared?:EnvironmentCell):EnvironmentPacket {
  const cell=prepared??clipEnvironmentCell(tiles,terrain.id);
  if(cell.cellKey!==`web-mercator/${terrain.id.level}/${terrain.id.x}/${terrain.id.y}`)throw new Error('ENV_CELL_CONTRACT');
  const positions:number[]=[],colors:number[]=[],categories:EnvironmentCategoryRange[]=[];
  const counts:Record<string,number>=Object.create(null) as Record<string,number>;
  const groups=new Map<EnvironmentCategory,Array<typeof cell.fragments[number]>>();
  for(const f of cell.fragments){
    const attributes=f.shape.attributes,label=`${attributes.layer}:${attributes.sourceClass||'unclassified'}`;
    counts[label]=(counts[label]||0)+1;
    const id=environmentCategory(attributes), group=groups.get(id);
    if(group)group.push(f);
    else groups.set(id,[f]);
  }
  for(const {id,color} of ENVIRONMENT_CATEGORIES){
    const group=groups.get(id);
    if(!group)continue;
    const firstSegment=positions.length/6;
    for(const fragment of group){
      for(const [a,b] of fragment.boundaries){
        const ts=terrainSegmentParameters(a,b,terrain);
        if(positions.length/6+ts.length-1>L.maxSegments)throw new Error('ENV_DEBUG_BUDGET');
        for(let i=1;i<ts.length;i++){
          positions.push(...sampleTerrainPoint(interpolate(a,b,ts[i-1]!),terrain),...sampleTerrainPoint(interpolate(a,b,ts[i]!),terrain));
          colors.push(...color,...color);
        }
      }
    }
    categories.push({id,firstSegment,segmentCount:positions.length/6-firstSegment,fragmentCount:group.length});
  }
  const d=2**(terrain.id.level+1),p={u:fraction(2*terrain.id.x+1,d),v:fraction(2*terrain.id.y+1,d)};
  const packet:EnvironmentPacket={schema:'environment-debug-v1',cellKey:cell.cellKey,terrainSourceId:terrain.sourceId,
    positions:new Float32Array(positions),colors:new Float32Array(colors),segmentCount:positions.length/6,
    fragmentCount:cell.fragments.length,sourceZoom:cell.sourceZoom,sourceTiles:cell.sourceTiles,missingLayers:cell.missingLayers,
    categories,classCounts:counts,center:environmentAt(cell,p),surfaceAuthority:'diagnostic-on-terrain',hydroAuthority:'unresolved'};
  validateEnvironmentPacket(packet,terrain);return packet;
}
/** Includes bounded semantic bookkeeping; not a claim about total JS heap. */
export function environmentPacketBytes(p:EnvironmentPacket):number {
  return p.positions.byteLength+p.colors.byteLength+p.center.length*1024+Object.keys(p.classCounts).length*512+
    p.sourceTiles.length*256+p.categories.length*112+1024;
}
export function validateEnvironmentPacket(p:EnvironmentPacket,t:TerrainCellPacket):void {
  if(p.schema!=='environment-debug-v1'||p.surfaceAuthority!=='diagnostic-on-terrain'||p.hydroAuthority!=='unresolved'||p.terrainSourceId!==t.sourceId||
    p.cellKey!==`web-mercator/${t.id.level}/${t.id.x}/${t.id.y}`||!(p.positions instanceof Float32Array)||!(p.colors instanceof Float32Array)||
    p.positions.length%6||p.positions.length!==p.colors.length||p.segmentCount!==p.positions.length/6||p.segmentCount>L.maxSegments||
    !p.positions.every(Number.isFinite)||!p.colors.every(v=>Number.isFinite(v)&&v>=0&&v<=1)||
    !Number.isInteger(p.fragmentCount)||p.fragmentCount<0||p.fragmentCount>L.maxFragments||
    !Array.isArray(p.categories)||p.categories.length>ENVIRONMENT_CATEGORIES.length||
    !Number.isInteger(p.sourceZoom)||p.sourceZoom<0||p.sourceZoom>24||p.sourceTiles.length>L.maxTiles||
    p.sourceTiles.some(s=>typeof s!=='string'||s.length>128)||p.center.length>L.maxFragments||Object.keys(p.classCounts).length>L.maxFeatures||
    Object.entries(p.classCounts).some(([k,n])=>k.length>160||!Number.isInteger(n)||n<1)||environmentPacketBytes(p)>L.maxPacketBytes)throw new Error('ENV_PACKET_CONTRACT');
  let index=-1,segments=0,fragments=0;
  for(const category of p.categories){
    const current=ENVIRONMENT_CATEGORIES.findIndex(item=>item.id===category?.id);
    if(current<=index||category.firstSegment!==segments||!Number.isInteger(category.segmentCount)||category.segmentCount<0||
      !Number.isInteger(category.fragmentCount)||category.fragmentCount<1)throw new Error('ENV_PACKET_CONTRACT');
    index=current;segments+=category.segmentCount;fragments+=category.fragmentCount;
  }
  if(segments!==p.segmentCount||fragments!==p.fragmentCount)throw new Error('ENV_PACKET_CONTRACT');
}
