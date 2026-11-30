import * as THREE from 'three';

export const skySampling = /* glsl */`
  uniform sampler2D dayPanorama;
  uniform float dayPanoramaWeight;
  vec3 scannedSky(vec3 ray) {
    // Place the bright opening in the panorama along the directional light.
    float yaw=atan(ray.z,ray.x)-atan(-.38,-.68);
    vec2 uv=vec2(fract(.60+yaw*.15915494),.5+asin(clamp(ray.y,-1.,1.))*.31830989);
    return texture2D(dayPanorama,uv).rgb;
  }`;

export function createDaySky() {
  const uniforms={dayPanorama:{value:null},dayPanoramaWeight:{value:0}};
  let texture, enabled=false, loaded=false;
  return { uniforms, setEnabled(next) {
    enabled=next;
    if(enabled && !texture){
      texture=new THREE.TextureLoader().load(new URL('../assets/streets/day-sky.webp',import.meta.url).href,()=>{
        loaded=true;
        uniforms.dayPanoramaWeight.value=Number(enabled);
      },undefined,()=>{});
      texture.colorSpace=THREE.SRGBColorSpace;
      texture.wrapS=THREE.RepeatWrapping;
      uniforms.dayPanorama.value=texture;
    }
    uniforms.dayPanoramaWeight.value=Number(enabled && loaded);
  },dispose(){enabled=false;texture?.dispose();}};
}
