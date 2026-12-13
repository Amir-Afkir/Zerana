// The provider version and tile digest describe the download. The feature ID
// plus both hashes of its geographic outline identify the actual volume.
// Keep tile coordinates, floor suffix, pane and access markers intact.
const revision=/^(mapbox\.mapbox-streets-v8)\/\d+\/(\d+\/\d+\/\d+)@[a-f0-9]{64}\/(?=\1\/building\/)/;
export function persistentKey(key){
  return typeof key==='string'?key.replace(revision,'$1/$2/'):key;
}
