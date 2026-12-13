/**
 * A cell may leave the window between submitting a shader and its next poll.
 * Three's compileAsync reads currentProgram even after a material was disposed.
 * Keep the same interface on this renderer only, checking the live property
 * map each time. Do not retain WebGL programs beyond their material lifetime.
 */
export function streamingRenderer(renderer) {
  const parallel=renderer.extensions.has('KHR_parallel_shader_compile');
  renderer.compileAsync=async (object,camera,scene=null)=>{
    const pending=renderer.compile(object,camera,scene);
    if(!parallel){
      // No completion query on this device. Yield before uploading as usual.
      await new Promise(resolve=>setTimeout(resolve,10));
      return object;
    }
    while(pending.size){
      const properties=renderer.properties;
      for(const material of pending){
        if(!properties.has(material)){
          pending.delete(material);
          continue;
        }
        const program=properties.get(material).currentProgram;
        if(!program||program.isReady())pending.delete(material);
      }
      if(pending.size)await new Promise(resolve=>setTimeout(resolve,10));
    }
    return object;
  };
  return renderer;
}

// Keep Three's program internals behind the same boundary as compileAsync.
// Never recreate a disposed material entry or wait for an unfinished link.
export function warmUniforms(renderer,material) {
  const properties=renderer.properties;
  if(!properties?.has?.(material))return;
  const program=properties.get(material)?.currentProgram;
  if(program?.isReady?.())program.getUniforms?.();
}
