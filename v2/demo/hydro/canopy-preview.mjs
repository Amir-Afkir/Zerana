export const CANOPY_STRIDE=10;
export const SECTOR_CANOPY_LIMIT=384;

/** A sector carries tree placement and appearance. Every card vertex will
 * inherit the same ownership coordinate from the renderer. */
export function canopyPreview() {
  const groups=Array.from({length:64},()=>[]);
  let count=0;
  return {
    add([u,v],position,tree,observed=false) {
      if (u<0||u>=1||v<0||v>=1||!position) return;
      const {heightMeters,radiusMeters,bearingRad,leafTint,variant}=tree;
      const type=variant==='palm'?4:variant==='scrub'?3:variant==='conifer'?2:variant==='woodland'?1:0;
      const slot=Math.floor(v*8)*8+Math.floor(u*8);
      const values=[...position,u,v,heightMeters,radiusMeters,bearingRad,leafTint,type];
      groups[slot].push({values,rank:heightMeters*radiusMeters+(observed?1e3:0)});
      count++;
    },
    finish() {
      if (!count) return null;
      const limit=Math.min(count,SECTOR_CANOPY_LIMIT),canopies=new Float32Array(limit*CANOPY_STRIDE);
      if (count>limit) for (const group of groups) group.sort((a,b)=>b.rank-a.rank);
      let written=0;
      for (let row=0;written<limit;row++) for (const group of groups) {
        const tree=group[row];
        if (!tree) continue;
        canopies.set(tree.values,written++*CANOPY_STRIDE);
        if (written===limit) break;
      }
      return {kind:'trees',canopies};
    },
  };
}
