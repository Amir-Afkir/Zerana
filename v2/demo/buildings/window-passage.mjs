import { PLAYER } from '../../src/runtime/metric-player.ts';
import { frameTransform, transformPoint } from '../../src/geo/floating-origin.ts';
import { insideBuildingLevel } from './portal-plan.mjs';

// The collision shell stays solid for normal movement. This short mantle
// alone can bridge its plane, through a measured, unbarred, broken opening.
// Both approaches must fit a full capsule and end on walkable ground.
export function windowPassage(pane,door,pose,frame,physics) {
  const r=PLAYER.radiusMeters;
  if(!pane.clearSpan||(pane.span??pane.width)<2*r+.22||pane.height<1.53)return;
  const {plan,handle}=door;
  const anchor=handle.cell.packet.anchor;
  const [cx,y,cz]=pane.point;
  const foot=transformPoint(pose.foot,frameTransform(frame,anchor));
  const ux=Math.cos(pane.yaw),uz=-Math.sin(pane.yaw);
  const x=cx+ux*(pane.offset??0),z=cz+uz*(pane.offset??0);
  const a=foot[0]-x,b=foot[2]-z;
  const along=a*ux+b*uz,depth=b*ux-a*uz;
  const sill=y-pane.height/2;
  if(Math.abs(along)>.98||Math.abs(depth)<.30||Math.abs(depth)>1.38||
     Math.abs(sill-plan.floor)>1.05||Math.abs(sill-foot[1])>1.05)return;
  const side=Math.sign(depth);
  const at=d=>[x-uz*d,plan.floor,z+ux*d];
  if(!insideBuildingLevel(...at(.84),plan.building)||insideBuildingLevel(...at(-.84),plan.building))return;
  const toFrame=frameTransform(anchor,frame);
  const world=(d,h)=>transformPoint([x-uz*d,h,z+ux*d],toFrame);
  const up=pose.up,down=up.map(v=>-v);
  const landing=world(-side*.91,sill+.28);
  const hit=physics.raycast(landing,down,1.42);
  if(!hit||hit.normal.reduce((n,v,i)=>n+v*up[i],0)<.78)return;
  const height=sill+.28-hit.distance+.006;
  if(side<0&&Math.abs(height-plan.floor)>.076||Math.abs(height-foot[1])>.55)return;
  const target=world(-side*.91,height);
  if(!physics.hasSupport(target,up,r))return;
  const crouched=PLAYER.heightMeters-.39;
  const lift=Math.max(sill+.05,height,foot[1]);
  if(lift+crouched+.032>y+pane.height/2)return;
  const entry=world(side*.37,lift),exit=world(-side*.37,lift);
  function clear(from,to,h) {
    const result=physics.move({foot:from,up,height:h,radius:r},to.map((v,i)=>v-from[i]));
    return !result.limited&&Math.hypot(...to.map((v,i)=>v-result.position[i]))<.028;
  }
  if(!clear(pose.foot,entry,crouched)||!clear(target,exit,crouched)||!clear(target,target,PLAYER.heightMeters))return;
  return [entry,exit,target];
}
