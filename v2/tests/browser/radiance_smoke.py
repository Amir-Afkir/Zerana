"""Exercise the GPU radiance pipeline against the v2 Vite dev server."""
import argparse
import asyncio
import json
import os
import sys
from pathlib import Path
from playwright.async_api import async_playwright

SCENE = """async base=>{
  const THREE=await import(new URL('@id/three',base).href);
  const {RadianceLighting}=await import(new URL('render/radiance/lighting.mjs',base).href);
  const renderer=new THREE.WebGLRenderer({antialias:true,preserveDrawingBuffer:true,powerPreference:'high-performance'});
  renderer.setSize(1000,620);
  renderer.toneMapping=THREE.NeutralToneMapping;
  document.body.replaceChildren(renderer.domElement);
  document.body.style.cssText='margin:0;display:block;background:#101722;';
  const scene=new THREE.Scene();
  scene.background=new THREE.Color(0x151b26);
  const camera=new THREE.PerspectiveCamera(44,1000/620,.1,95);
  camera.position.set(6.7,3.1,10.4);
  camera.lookAt(-.6,1.75,-1.65);
  camera.updateMatrixWorld(true);
  const gi=new RadianceLighting(renderer);
  gi.setAtmosphere(0,true);
  function box(pos,size,properties) {
    const mesh=new THREE.Mesh(new THREE.BoxGeometry(...size),new THREE.MeshStandardMaterial(properties));
    mesh.position.fromArray(pos);scene.add(mesh);return mesh;
  }
  function sphere(pos,properties) {
    const mesh=new THREE.Mesh(new THREE.SphereGeometry(1.05,40,28),new THREE.MeshStandardMaterial(properties));
    mesh.userData.radiance=false;
    mesh.position.fromArray(pos);scene.add(mesh);return mesh;
  }
  box([0,-.18,-.7],[15,.36,13],{color:0x9d9b92,roughness:.71});
  box([0,2.6,-5.7],[15,5.2,.35],{color:0xa2a7a5,roughness:.81});
  box([-6.8,2.6,-1.45],[.35,5.2,8.5],{color:0x979c9a,roughness:.91});
  box([0,5.3,-2.4],[14,.32,7.2],{color:0x677076,roughness:.83});
  box([-3.8,0.22,-2.0],[3.6,.44,2.4],{color:0xb8b4a1,roughness:.78});
  box([1.5,.18,-1.5],[3.9,.36,2.9],{color:0x7f9199,roughness:.33,metalness:.18});
  box([-3.9,2.46,-5.25],[3.55,2.58,.22],{color:0x3e201b,roughness:.6});
  const panel=box([-3.9,2.46,-5.03],[3.1,2.2,.2],{color:0x6e2614,emissive:0xff4a21,emissiveIntensity:5.8,roughness:.48});
  sphere([-3.88,1.49,-1.94],{color:0xd9d3c2,roughness:.67});
  sphere([1.58,1.47,-1.68],{color:0xc2cbd4,metalness:.92,roughness:.18});
  box([3.8,2.25,-5.28],[2.25,4.5,.7],{color:0x283540,roughness:.62});
  const directional=new THREE.DirectionalLight(0xffe6cc,.49);
  directional.position.set(3.2,4,9);
  const point=new THREE.PointLight(0x6b9bff,23,11,2);
  point.position.set(4.05,3.6,-3.47);
  const spot=new THREE.SpotLight(0x99dcff,57,13,.44,.49,2);
  spot.position.set(5.2,4.8,1.9);spot.target.position.set(.9,.6,-3.55);
  const ambient=new THREE.HemisphereLight(0xc9d9e8,0x64666f,.32);
  scene.add(directional,point,spot,spot.target,ambient);
  const observations={};
  function sum(field,band=0){
    const height=field.height/5;
    const pixel=new Uint16Array(field.width*height*4);
    renderer.readRenderTargetPixels(field,0,band*height,field.width,height,pixel);
    const energy=[0,0,0];
    for(let i=0;i<pixel.length;i+=4)
      for(let j=0;j<3;j++)energy[j]+=THREE.DataUtils.fromHalfFloat(pixel[i+j]);
    return energy;
  }
  function mediumStats(){
    const target=gi.mediumTarget;
    const rows=target.height/9;
    const pixels=new Uint16Array(target.width*rows*4);
    renderer.readRenderTargetPixels(target,0,target.height-rows,target.width,rows,pixels);
    let light=0,transmission=1;
    for(let i=0;i<pixels.length;i+=4){
      light+=THREE.DataUtils.fromHalfFloat(pixels[i])+THREE.DataUtils.fromHalfFloat(pixels[i+2]);
      transmission=Math.min(transmission,THREE.DataUtils.fromHalfFloat(pixels[i+3]));
    }
    return {light,transmission};
  }
  function frame() {
    gi.update(scene,camera);
    if(gi.display&&!observations[gi.bounce])observations[gi.bounce]=sum(gi.display.output.field);
    renderer.render(scene,camera);
    requestAnimationFrame(frame);
  }
  frame();
  window.testLighting={gi,panel,spot,point,observations,sum,mediumStats};
}"""

async def wait_for_solution(page, updates):
    await page.wait_for_function(
            "count => testLighting.gi.updates >= count || testLighting.gi.failed", arg=updates, timeout=30000
    )
    report = await page.evaluate("testLighting.gi.report()")
    assert report['enabled'] and report['bounces'] == 3, report
    return report


async def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('url', help='Base URL of the v2 Vite dev server')
    parser.add_argument('--output', type=Path, help='Store the two comparison frames')
    args = parser.parse_args()
    base = args.url.rstrip('/') + '/'
    if args.output:
        args.output.mkdir(parents=True, exist_ok=True)
    async with async_playwright() as pw:
        chrome=os.environ.get('ZERANA_CHROME')
        options={'executable_path': chrome} if chrome else {}
        if sys.platform == 'darwin':
            options['args'] = ['--use-gl=angle','--use-angle=metal']
        browser=await pw.chromium.launch(**options)
        page=await browser.new_page(viewport=dict(width=1000,height=620))
        errors=[]
        page.on('pageerror',lambda error: errors.append(str(error)))
        page.on('console',lambda msg: errors.append(msg.text) if msg.type in ('warning','error') and ('Shader' in msg.text or 'éclairage global' in msg.text) else None)
        await page.goto(base,wait_until='networkidle')
        await page.evaluate(SCENE,base)
        try:
            if args.output:
                await page.screenshot(path=args.output/'scene-off.png')
            assert await page.evaluate("testLighting.gi.setEnabled(true)"), "Half-float WebGL2 targets required"

            report = await wait_for_solution(page, 1)
            assert report['lights'] == 3 and report['emitters'] > 0 and report['passes'] == 15, report
            passes = await page.evaluate("testLighting.observations")
            assert passes['3'][0] > passes['2'][0] > passes['1'][0] > 0, passes
            await page.wait_for_function("testLighting.gi.uniforms.rcWeight.value>=.99")
            medium = await page.evaluate("testLighting.mediumStats()")
            assert medium['light'] > 0 and medium['transmission'] < .99, medium
            if args.output:
                await page.screenshot(path=args.output/'scene-on.png')
            full_volume = await page.evaluate("testLighting.sum(testLighting.gi.display.output.field,4)")

            await page.evaluate("testLighting.panel.material.emissiveIntensity=0")
            assert (await wait_for_solution(page, 2))['emitters'] == 0
            without_emission = await page.evaluate("testLighting.sum(testLighting.gi.display.output.field)")
            assert without_emission[0] < passes['3'][0] * .6, without_emission

            await page.evaluate("testLighting.spot.intensity=0")
            assert (await wait_for_solution(page, 3))['lights'] == 2
            without_spot = await page.evaluate("testLighting.sum(testLighting.gi.display.output.field,4)")
            assert without_spot[2] < full_volume[2], (without_spot, full_volume)

            await page.evaluate("testLighting.point.intensity=0")
            assert (await wait_for_solution(page, 4))['lights'] == 1
            without_point = await page.evaluate("testLighting.sum(testLighting.gi.display.output.field,4)")
            assert without_point[2] < without_spot[2], (without_point, without_spot)

            await page.evaluate("""() => {
                for(let i=1;i<=180;i++)testLighting.gi.observeFrame(36,i*36);
            }""")
            await page.wait_for_function(
                "testLighting.gi.mediumTarget.width===48 && testLighting.gi.uniforms.rcVolumeReady.value===1"
            )
            resized = await page.evaluate("testLighting.mediumStats()")
            assert resized['light'] > 0 and resized['transmission'] < .99, resized

            await page.evaluate("testLighting.gi.setEnabled(false)")
            assert await page.evaluate("testLighting.gi.report().state==='off' && !testLighting.gi.uniforms.rcSolution.value")
            assert not errors, errors
            print(json.dumps({'report': report, 'bounceEnergy': passes, 'medium': [full_volume, without_spot, without_point]}))
        finally:
            await browser.close()


if __name__ == '__main__':
    asyncio.run(main())
