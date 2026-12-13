// Historic facade, 175 Fifth Avenue. NPS 79001603, section 7. The recessed
// rooftop volume accounts for the extra level in modern descriptions.
const MAIN='264768896', PENTHOUSE='764237515';
export function flatironLevels(id,featureId,parentId) {
  if(id.z!==16||id.x!==19298||id.y!==24633)return;
  if(featureId===MAIN&&!parentId)return 21;
  if(featureId===PENTHOUSE&&parentId===MAIN)return 22;
}
export function isFlatiron(id) {
  return id.startsWith('mapbox.mapbox-streets-v8/building/'+MAIN+'/');
}

// Intersect the two parallel offsets at every shared vertex, before the
// renderer sorts the edges by door priority. Keep sharp mitres bounded.
export function joinStoneCourses(edges) {
  const starts=new Map(edges.map(e=>[e.a,e]));
  for(const edge of edges){
    const next=starts.get(edge.b);
    if(!next||edge.partyWall||next.partyWall)continue;
    const divisor=Math.max(.65,1+edge.dx*next.dx+edge.dz*next.dz);
    edge.endNormal=next.startNormal=[(edge.dz+next.dz)/divisor,-(edge.dx+next.dx)/divisor];
  }
}
