const HEIGHT = 'varying float vStreetHeight;';

/** Reuse the material fog pass. Only the thin ground layer changes the curve;
 * the ordinary far envelope still reaches complete opacity. */
export class StreetHaze {
  constructor() {
    this.applied=new WeakSet();
    this.uniforms={streetGroundHeight:{value:0},streetHazeStrength:{value:.10}};
  }

  update(foot, world, dt, inside, night) {
    const height=this.uniforms.streetGroundHeight;
    if(foot){
      if(world!==this.world)height.value=foot[1];
      else if(!inside)height.value+=(foot[1]-height.value)*(1-Math.exp(-3*Math.min(dt,.1)));
    }
    this.world=world;
    this.uniforms.streetHazeStrength.value=.092+night*.055;
  }

  apply(material, waterCover = false) {
    if(!material?.fog || material.isShaderMaterial || this.applied.has(material))return;
    this.applied.add(material);
    const compile=material.onBeforeCompile, key=material.customProgramCacheKey;
    const priorKey=key===Object.getPrototypeOf(material).customProgramCacheKey?compile.toString():key.call(material);
    material.customProgramCacheKey=()=>priorKey+'/street-height-haze';
    material.onBeforeCompile=(shader,renderer)=>{
      compile.call(material,shader,renderer);
      Object.assign(shader.uniforms,this.uniforms);
      shader.vertexShader=shader.vertexShader
        .replace('#include <fog_pars_vertex>',`#include <fog_pars_vertex>
          #ifdef USE_FOG
            ${HEIGHT}
          #endif`)
        .replace('#include <fog_vertex>',`#include <fog_vertex>
          #ifdef USE_FOG
            vec4 streetPosition=vec4(transformed,1.);
            #ifdef USE_BATCHING
              streetPosition=batchingMatrix*streetPosition;
            #endif
            #ifdef USE_INSTANCING
              streetPosition=instanceMatrix*streetPosition;
            #endif
            vStreetHeight=(modelMatrix*streetPosition).y;
          #endif`);
      shader.fragmentShader=shader.fragmentShader
        .replace('#include <fog_pars_fragment>',`#include <fog_pars_fragment>
          #ifdef USE_FOG
            ${HEIGHT}
            uniform float streetGroundHeight,streetHazeStrength;
          #endif`)
        .replace('#include <fog_fragment>',`#if defined(USE_FOG) && !defined(FOG_EXP2)
            float envelope=smoothstep(fogNear,fogFar,vFogDepth);
            float lowAir=1.-smoothstep(1.8,11.,vStreetHeight-streetGroundHeight);
            float thinning=mix(.73,1.,lowAir);
            float haze=mix(envelope*thinning,envelope,smoothstep(.57,.96,envelope));
            float groundFog=streetHazeStrength*lowAir*smoothstep(20.,max(56.,fogNear+24.),vFogDepth);
            float fogAmount=haze+(1.-haze)*groundFog;
            ${waterCover?'fogAmount=mix(fogAmount,envelope,sceneryWater);':''}
            gl_FragColor.rgb=mix(gl_FragColor.rgb,fogColor,fogAmount);
          #else
            #include <fog_fragment>
          #endif`);
    };
  }
}
