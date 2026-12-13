export function contained(rect,outline){
  // Rectangle in the entrance frame. A vertex test alone misses inward bays.
  const [a,b,c,d]=rect;
  let inside=false;
  for(const [i,[x,z]] of outline.entries()){
    const [u,v]=outline[(i+1)%outline.length];
    if((z>b)!==(v>b)&&a<x+(u-x)*(b-z)/(v-z))inside=!inside;
    let lo=0,hi=1;
    for(const [p,q,l,r] of [[x,u,a,c],[z,v,b,d]]){
      if(Math.abs(q-p)<1e-8){
        if(p<l||p>r)lo=2;
      }else{
        const t=(l-p)/(q-p),s=(r-p)/(q-p);
        lo=Math.max(lo,Math.min(t,s));
        hi=Math.min(hi,Math.max(t,s));
      }
    }
    if(lo<=hi)return false;
  }
  return inside;
}
