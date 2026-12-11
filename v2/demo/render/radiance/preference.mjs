const KEY='zerana.radiance3d';

export function radiancePreference(params){
  if(params.has('gi'))return params.get('gi')==='1';
  try{return localStorage.getItem(KEY)==='1';}catch{return false;}
}

export function saveRadiancePreference(enabled){
  try{localStorage.setItem(KEY,enabled?'1':'0');}catch{/* Storage is optional. */}
}
