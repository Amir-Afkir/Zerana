import { cellId,MercatorCellScheme } from '../../src/geo/mercator-cell-scheme.ts';
import { DISTRICT_SCENERY_LEVEL } from '../../src/generation/buildings/synthetic.ts';
import { terrainPatchCells } from '../../src/world/terrain-patch.ts';
import { streamCellKey } from '../../src/streaming/selection.ts';
import { StreamWorkerPool } from './worker-pool.mjs';

const scheme=new MercatorCellScheme();

export class DistrictScenery {
  constructor(deliver) {
    this.deliver=deliver;
    this.pool=new StreamWorkerPool(1,()=>new Worker(new URL('./district-scenery.worker.mjs',import.meta.url),{type:'module'}));
    this.controller=new AbortController();
    this.revision=0;
    this.failed=new Set();
    this.wanted=[];
    this.ready=false;
    this.present=false;
  }

  update(position,rendered,waiting) {
    const {id:center,fractionX,fractionY}=scheme.locate(position,DISTRICT_SCENERY_LEVEL);
    const centerKey=streamCellKey(center);
    const span=2**center.level;
    if(centerKey!==this.centerKey){
      this.centerKey=centerKey;
      const distance=({x,y})=>Math.min(Math.abs(x-center.x),span-Math.abs(x-center.x))**2+(y-center.y)**2;
      this.wanted=[...terrainPatchCells(position,center.level,3)].sort((a,b)=>distance(a)-distance(b));
      this.failed.clear();
    }
    this.ready=this.wanted.every(rendered);
    // Keep the existing depth of view during a sector rollover as long as
    // the camera still has geometry past the far fog distance in every direction.
    const edge=.87;
    this.present=true;
    for(let y=Math.floor(fractionY-edge);y<=Math.floor(fractionY+edge);y++){
      for(let x=Math.floor(fractionX-edge);x<=Math.floor(fractionX+edge);x++){
        const row=center.y+y;
        if(row<0||row>=span||!rendered(cellId(center.level,(center.x+x+span)%span,row)))this.present=false;
      }
    }
    if(!this.pool.available)return;
    const id=this.wanted.find(cell=>!rendered(cell)&&!waiting(cell)&&!this.failed.has(streamCellKey(cell)));
    if(!id)return;
    const key=streamCellKey(id);
    this.pool.run({key,revision:++this.revision},{id},this.controller.signal).then(({sector})=>{
      if(this.controller.signal.aborted || !this.wanted.some(cell=>streamCellKey(cell)===key))return;
      this.deliver(sector);
    },()=>{
      if(!this.controller.signal.aborted)this.failed.add(key);
    });
  }

  dispose() {
    this.controller.abort();
    this.pool.dispose();
  }

  reject(id) { this.failed.add(streamCellKey(id)); }
}
