/** One measured snapshot per worker. Retry a transient failure before
 * falling back so adjacent cells use the same source. */
export async function fetchSurveyAsset(asset,compile){
  for(let attempt=0;attempt<2;attempt++)try{
    const response=await fetch(asset,{signal:AbortSignal.timeout(4200)});
    if(response.ok)return compile(await response.json());
    if(response.status<500&&response.status!==429)break;
  }catch{/* Retry a failed or incomplete download once. */}
  return null;
}
