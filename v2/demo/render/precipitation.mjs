import * as THREE from 'three';

// Camera-relative wrap, stationary phase in the district's local grid.
// One draw for a whole shower and no CPU simulation per drop.
export class Precipitation {
  constructor(scene){
    const geometry=new THREE.BufferGeometry(), seeds=new Float32Array(3400*3);
    for(let i=0;i<seeds.length;i++)seeds[i]=(Math.imul((i+1)^Math.imul(i,0x8da6b343)>>>9,0x9e3779b1)>>>0)/4294967296;
    geometry.setAttribute('position',new THREE.BufferAttribute(seeds,3));
    const material=new THREE.ShaderMaterial({
      uniforms:{phase:{value:0},flakes:{value:0},wind:{value:0},brightness:{value:1}},
      transparent:true,depthWrite:false,toneMapped:false,
      vertexShader:`
        uniform float phase, flakes, wind;
        varying float alpha;
        void main(){
          float t=phase*(.85+.29*position.y);
          vec3 pos=position*vec3(29.,16.,29.);
          pos.y-=t*mix(14.,1.62,flakes);
          pos.x+=wind*t*3.1+flakes*sin(t+position.x*16.)*.44;
          pos.z+=t*wind;
          vec3 span=vec3(29.,16.,29.);
          vec3 delta=mod(pos-cameraPosition+.5*span,span)-.5*span;
          vec4 eye=viewMatrix*vec4(delta+cameraPosition,1.);
          gl_Position=projectionMatrix*eye;
          gl_PointSize=clamp(mix(91.,55.,flakes)/max(1.,-eye.z),2.,21.);
          alpha=(1.-smoothstep(8.,14.,length(delta)))*smoothstep(.75,2.,-eye.z);
        }`,
      fragmentShader:`
        uniform float flakes, wind, brightness;
        varying float alpha;
        void main(){
          vec2 uv=gl_PointCoord-.5;
          uv.x-=wind*.2*uv.y;
          float d=length(uv*vec2(mix(4.9,1.,flakes),1.));
          gl_FragColor=vec4(vec3(.71,.81,.91)*brightness,alpha*mix(.47,.81,flakes)*(1.-smoothstep(.07,.5,d)));
        }`,
    });
    this.mesh=new THREE.Points(geometry,material);
    this.mesh.visible=this.mesh.frustumCulled=false;
    this.mesh.name='district-precipitation';
    scene.add(this.mesh);
  }
  update(weather,seconds,night,inside){
    const {mesh}=this;
    const density=inside?0:weather.rain+weather.snow*.92;
    mesh.visible=density>.01;
    if(!mesh.visible)return;
    const u=mesh.material.uniforms;
    u.phase.value=seconds;
    u.flakes.value=weather.snow;
    u.brightness.value=1-.46*night;
    u.wind.value=weather.wind;
    mesh.geometry.setDrawRange(0,Math.floor(3400*density));
  }
  dispose(){
    this.mesh.removeFromParent();
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}
