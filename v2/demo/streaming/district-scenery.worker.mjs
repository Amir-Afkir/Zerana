import { cellId } from '../../src/geo/mercator-cell-scheme.ts';
import { buildDistrictScenery,sceneryTransfer } from '../hydro/scenery-preview.mjs';
import { DISTRICT_SCENERY_LEVEL } from '../../src/generation/buildings/synthetic.ts';

self.onmessage=({data})=>{
  if(data.kind!=='build')return;
  const {ticket,job}=data;
  try{
    if(job.id.level!==DISTRICT_SCENERY_LEVEL)throw new Error('DISTRICT_SCENERY_CELL');
    const sector=buildDistrictScenery(cellId(job.id.level,job.id.x,job.id.y));
    self.postMessage({kind:'result',ticket,sector},sceneryTransfer([sector]));
  }catch{
    self.postMessage({kind:'error',ticket,code:'DISTRICT_SCENERY_BUILD'});
  }
};
