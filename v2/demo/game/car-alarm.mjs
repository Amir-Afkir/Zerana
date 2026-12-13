import { ecefToThreeLocal, threeLocalToEcef } from '../../src/geo/three-frame.ts';
import { passengerVehicle } from '../../src/physics/parking-vehicles.ts';

// Trigger on running past an untouched parked car. A new survivor seed
// changes which batteries still work. Noise stays at the car if you flee.
export class CarAlarm {
  update(dt,clock,pose,frame,physics,camera,records,drivingSession,state,running,play){
    const time=clock.time;
    if(this.active){
      const event=this.active;
      if(time>=event.end||event.cycle!==clock.cycle||drivingSession?.taken.has(event.id)){
        this.active=null;
        return;
      }
      if(time<event.next)return;
      event.next=time+.82;
      const [x,y,z]=ecefToThreeLocal(event.at,frame);
      const delta=[x-pose.foot[0],y-pose.foot[1]-.6,z-pose.foot[2]];
      const d=Math.hypot(...delta), right=camera.matrixWorld.elements;
      if(d<48){
        const origin=[pose.foot[0],pose.foot[1]+1.4,pose.foot[2]];
        const blocked=d>2&&Boolean(physics.raycast?.(origin,delta,d-1.6));
        const projection=i=>(delta[0]*right[i]+delta[2]*right[i+2])/Math.max(1,d);
        play?.(projection(0),d,projection(8),blocked);
      }
      return event.at;
    }
    this.delay=(this.delay??0)-dt;
    if(!running||this.delay>0||!records||!state)return;
    this.delay=.21;
    for(const detail of records.values()){
      if(detail.stage!=='ready'||!detail.trees?.vehicles?.length||!detail.road.cell.root.visible)continue;
      const anchor=detail.road.bundle.packet.anchor;
      const [px,py,pz]=ecefToThreeLocal(pose.footEcef,anchor);
      for(const car of detail.trees.vehicles){
        if(!passengerVehicle(car.body)||((state.seed^car.seed) & 3)!==0)continue;
        const [x,y,z]=car.position;
        if(Math.abs(y-py)>1.2||(x-px)**2+(z-pz)**2>3.7**2)continue;
        const id=detail.key+':'+car.seed;
        if(state.alarms?.includes(id)||drivingSession?.taken.has(id))continue;
        const dist=Math.hypot(x-px,y-py,z-pz);
        if(dist>1.5&&physics.raycast?.([pose.foot[0],pose.foot[1]+1.7,pose.foot[2]],
          [x-px,y-py,z-pz],dist-.45))continue;
        this.active={id,at:threeLocalToEcef(car.position,anchor),end:time+5.5,next:time,cycle:clock.cycle};
        this.delay=35;
        state.alarms=[...(state.alarms??[]).slice(-127),id];
        return;
      }
    }
  }
}
