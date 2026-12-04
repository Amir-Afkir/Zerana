import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {haramPavingAt,LANDMARKS,RENDERED_LANDMARKS,COMBLEUX_SUAVE_SITE,MAKKAH_HARAM,MAKKAH_HARAM_SITE,MAKKAH_CLOCK_SITE,
  PASTEUR_FOUNTAIN_SITE,siteMercator} from '../../src/generation/landmarks/catalog.ts';
import {landmarkGeometry} from '../../demo/render/landmark-meshes.mjs';
import {LandmarkView,landmarkCollider,landmarkSpawnView} from '../../demo/render/landmarks.mjs';
import {segmentTriangle} from '../../src/physics/geometry.ts';
import {StreetGreeneryView} from '../../demo/render/street-greenery.mjs';
import {findLandmarkPlace,haramApproachCells,LANDMARK_PLACES,landmarkArrival,landmarkDestination} from '../../demo/address/landmark-places.mjs';
import {TerrainView} from '../../demo/render/terrain-view.mjs';
import {OrbitControls} from 'three/examples/jsm/controls/OrbitControls.js';
import {createGeoAnchor} from '../../src/geo/enu.ts';
import {ecefToGeodetic} from '../../src/geo/ecef.ts';
import {geodeticDegrees,geodeticRadians} from '../../src/geo/geodetic.ts';
import {ecefToThreeLocal} from '../../src/geo/three-frame.ts';
import {terrainPatchCells} from '../../src/world/terrain-patch.ts';
import {syntheticElevation} from '../../src/generation/terrain/synthetic-elevation.ts';
import {TerrainSampler} from '../../src/generation/terrain/terrain-sampler.ts';
import {buildTerrainCell} from '../../src/generation/terrain/terrain-builder.ts';
import {projectMercator,unprojectMercator} from '../../src/geo/mercator.ts';
import {TerrainPhysics} from '../../src/physics/terrain-physics.ts';
import {MetricPlayer} from '../../src/runtime/metric-player.ts';
import {makkahGroundSource} from '../../src/generation/landmarks/makkah-ground.ts';

test('direct coordinates select only the monument under the requested point',()=>{
  for(const site of LANDMARKS)assert.equal(landmarkDestination('custom',site.lon,site.lat),site);
  assert.equal(landmarkDestination('custom',2.2945,48.8585)?.id,'Q243');
  assert.equal(landmarkDestination('custom',2.2968,48.8585),undefined);
  assert.equal(landmarkDestination('custom',1.949214,47.932406),undefined);
  assert.equal(landmarkDestination('custom',0,85.0511287799),undefined);
});

test('the Parc Pasteur fountain directs its arrival to the dry approach and leaves the pool path clear',()=>{
  const site=PASTEUR_FOUNTAIN_SITE;
  assert.deepEqual(landmarkArrival(site,site.lon,site.lat),[1.91172,47.90743]);
  const collider=landmarkCollider(site);
  assert.ok(collider.query({min:[-4,.2,-4],max:[4,2,4]}).length>0);
  assert.equal(collider.query({min:[-4,.2,4],max:[4,2,9]}).length,0);
});

test('the Paris coordinate link frames the entire model before and after terrain streaming',async()=>{
  const lon=2.2945,lat=48.8585,site=landmarkDestination('custom',lon,lat);
  const scene=new THREE.Scene(),previewRoot=new THREE.Group(),patchRoot=new THREE.Group();
  scene.add(previewRoot,patchRoot);
  const camera=new THREE.PerspectiveCamera(50,1,.05,20000),controls=new OrbitControls(camera,null);
  const previewWorld=createGeoAnchor(geodeticDegrees(lon,lat,0));
  const view={scene,camera,controls,world:previewWorld,patchRoot:previewRoot,cellViews:[]};
  const landmarks=new LandmarkView(view);
  function checkFraming(entry,world){
    for(const aspect of [16/9,9/16]){
      camera.aspect=aspect;camera.updateProjectionMatrix();
      TerrainView.prototype.mapView.call(view,landmarks.bounds(site,world),true);
      camera.updateMatrixWorld(true);scene.updateMatrixWorld(true);
      const p=new THREE.Vector3(),bounds=new THREE.Box3(),positions=entry.mesh.geometry.attributes.position;
      for(let i=0;i<positions.count;i++){
        p.fromBufferAttribute(positions,i).applyMatrix4(entry.mesh.matrixWorld).project(camera);
        bounds.expandByPoint(p);
      }
      assert.ok(bounds.min.x>-1 && bounds.max.x<1 && bounds.min.y>-1 && bounds.max.y<1);
      assert.ok(bounds.min.z>-1 && bounds.max.z<1);
      const tip=new THREE.Vector3(0,site.height,0).applyMatrix4(entry.root.matrixWorld);
      assert.ok(camera.position.y>tip.y);
      const base=new THREE.Vector3().applyMatrix4(entry.root.matrixWorld);
      assert.ok(tip.project(camera).y-base.project(camera).y>.65,'tower silhouette is legible on screen');
    }
  }
  try{
    landmarks.update({enabled:true,position:previewWorld.geodetic,force:true});
    const entry=landmarks.sites.get(site.id);
    for(let i=0;i<30&&!entry.ready;i++)await new Promise(resolve=>setImmediate(resolve));
    assert.ok(entry.ready && entry.mesh.geometry.attributes.position.count>1000);
    const geometry=entry.mesh.geometry;
    checkFraming(entry,previewWorld);

    const world=createGeoAnchor(geodeticDegrees(lon,lat,48));
    const sampler=new TerrainSampler({...syntheticElevation('flat'),heightAt:()=>48});
    const cellViews=terrainPatchCells(world.geodetic,19,5).map(cell=>({packet:buildTerrainCell(cell,sampler,8)}));
    landmarks.attach({...view,world,cellViews,patchRoot});
    let colliders=[];
    landmarks.update({enabled:true,position:world.geodetic,physics:{setLandmarks:value=>{colliders=value;}},force:true});
    assert.equal(entry.mesh.geometry,geometry);
    assert.equal(entry.root.parent,patchRoot);
    assert.equal(previewRoot.children.length,0);
    assert.equal(colliders.length,1);
    assert.ok(entry.grounded && Math.abs(entry.base-48)<.01);
    checkFraming(entry,world);
  }finally{landmarks.dispose();}
});

test('all site models retain their dimensions at both distances and the entrances stay open',()=>{
  assert.equal(new Set(RENDERED_LANDMARKS.map(site=>site.id)).size,RENDERED_LANDMARKS.length);
  for(const site of RENDERED_LANDMARKS){
    const far=landmarkGeometry(site,false), near=landmarkGeometry(site,true);
    assert.ok(far.attributes.position.count<near.attributes.position.count);
    for(const geo of [far,near]){
      geo.computeBoundingBox();
      assert.ok(Math.abs(geo.boundingBox.max.y-site.height)<1.6,site.name);
      assert.ok(geo.attributes.normal.array.every(Number.isFinite));
      assert.ok(geo.attributes.position.count===geo.attributes.color.count);
      if(site.form==='barge'){
        const {min,max}=geo.boundingBox;
        assert.ok(geo.index&&geo.index.count>geo.attributes.position.count);
        assert.ok(Math.abs((max.z-min.z)-site.depth)<.03,site.name);
        assert.ok(Math.abs((max.x-min.x)-site.width)<.06,site.name);
      }
      geo.dispose();
    }
    const collider=landmarkCollider(site);
    assert.ok(collider.triangleCount>0 && collider.triangleCount<=1024);
    if(site.form==='barge'){
      assert.equal(landmarkDestination('custom',site.lon,site.lat),undefined);
      assert.ok(collider.query({min:[-2,.35,-2],max:[2,1.3,2]}).length>0);
    }else if(site.form!=='pyramid'){
      const nearCentre=collider.query({min:[-1,0,-1],max:[1,2,1]});
      assert.ok(nearCentre.every(tri=>segmentTriangle([0,.3,0],[0,1.5,0],tri).distance>.30));
    }
  }
});

test('Le Suave only appears over continuous water and follows a replacement water level',async()=>{
  const site=COMBLEUX_SUAVE_SITE, world=createGeoAnchor(geodeticDegrees(site.lon,site.lat,98));
  const sampler=new TerrainSampler({...syntheticElevation('flat'),heightAt:()=>98});
  const cellViews=terrainPatchCells(world.geodetic,19,3).map(id=>({packet:buildTerrainCell(id,sampler,8)}));
  const basin=(level)=>({packet:{positions:new Float32Array([-90,level,-90,90,level,-90,90,level,90,-90,level,90]),
    indices:new Uint16Array([0,2,1,0,3,2])}});
  const patchRoot=new THREE.Group(),landmarks=new LandmarkView({world,patchRoot,cellViews});
  let colliders=[];
  const physics={setLandmarks:entries=>{colliders=entries;}};
  const update=()=>landmarks.update({enabled:true,physics,position:world.geodetic,force:true});
  try{
    update();
    const entry=landmarks.sites.get(site.id);
    assert.ok(entry&&!entry.root.visible);
    assert.equal(landmarks.foregroundPending,false);
    for(let i=0;i<30&&!entry.ready;i++)await new Promise(resolve=>setImmediate(resolve));
    assert.ok(entry.ready);
    for(const cell of cellViews)cell.waterSurface=basin(-2);
    update();
    assert.ok(entry.root.visible&&Math.abs(entry.base-96)<.01);
    assert.equal(colliders.length,1);
    for(const cell of cellViews)cell.waterSurface=basin(-2.2);
    update();
    assert.ok(Math.abs(entry.base-95.8)<.01);
    const {u,v}=siteMercator(site,0,12.5);
    const bow=cellViews.find(({packet:{id}})=>Math.floor(u*2**id.level)===id.x&&Math.floor(v*2**id.level)===id.y);
    bow.waterSurface=null;
    update();
    assert.ok(!entry.root.visible);
    assert.equal(colliders.length,0);
  }finally{landmarks.dispose();}
});

test('Makkah resolves by name and an exact Kaaba coordinate starts on the Mataf',()=>{
  for(const name of ['La Mecque','Makkah','Masjid al-Haram','المسجد الحرام']) assert.equal(findLandmarkPlace(name)?.preset,'makkah');
  for(const name of ['Kaaba','Mataf','الكعبة']) assert.equal(findLandmarkPlace(name)?.preset,'mataf');
  assert.equal(landmarkDestination('custom',...LANDMARK_PLACES.makkah.arrival),MAKKAH_HARAM_SITE);
  assert.equal(landmarkDestination('custom',MAKKAH_CLOCK_SITE.lon,MAKKAH_CLOCK_SITE.lat),MAKKAH_CLOCK_SITE);
  assert.deepEqual(landmarkArrival(MAKKAH_HARAM_SITE,MAKKAH_HARAM_SITE.lon,MAKKAH_HARAM_SITE.lat),LANDMARK_PLACES.mataf.arrival);
  assert.deepEqual(landmarkArrival(MAKKAH_HARAM_SITE,...LANDMARK_PLACES.makkah.arrival),LANDMARK_PLACES.makkah.arrival);
});

test('approaching Makkah from outside the landmark radius installs models and collisions in the current world',async t=>{
  const site=MAKKAH_HARAM_SITE,{x}=MAKKAH_HARAM.gate,height=314;
  function frameAt(z){
    const {longitudeRad,latitudeRad}=unprojectMercator(siteMercator(site,x,z));
    return createGeoAnchor(geodeticRadians(longitudeRad,latitudeRad,height));
  }
  const sampler=new TerrainSampler({...syntheticElevation('flat'),heightAt:()=>height});
  const packetsAt=frame=>terrainPatchCells(frame.geodetic,19,3).map(id=>buildTerrainCell(id,sampler,16));
  const start=frameAt(2600),packets=packetsAt(start),physics=new TerrainPhysics(packets,start);
  const setLandmarks=t.mock.method(physics,'setLandmarks');
  const patchRoot=new THREE.Group();
  const view={world:start,patchRoot,cellViews:packets.map(packet=>({packet}))};
  const landmarks=new LandmarkView(view);
  function update(position){landmarks.update({enabled:true,physics,position:ecefToGeodetic(position),force:true});}
  async function approach(z,id){
    const frame=frameAt(z),cells=packetsAt(frame);
    physics.syncPackets(cells);
    view.cellViews=cells.map(packet=>({packet}));
    update(frame.ecef);
    const entry=landmarks.sites.get(id);
    assert.ok(entry);
    for(let i=0;i<30&&!entry.ready;i++)await new Promise(resolve=>setImmediate(resolve));
    assert.ok(entry.ready&&entry.mesh.geometry.attributes.position.count>0);
    update(frame.ecef);
    return entry;
  }
  try{
    update(start.ecef);
    assert.equal(landmarks.sites.size,0);
    assert.equal(setLandmarks.mock.callCount(),0);
    const clock=await approach(2000,MAKKAH_CLOCK_SITE.id);
    assert.equal(landmarks.sites.size,1);
    const haram=await approach(1400,site.id);
    await approach(520,clock.site.id);
    await approach(191,haram.site.id);
    assert.equal(view.world,start);
    assert.equal(landmarks.physics,physics);
    assert.deepEqual(view.patchRoot.children,[clock.root,haram.root]);
    const [colliders]=setLandmarks.mock.calls.at(-1).arguments;
    assert.deepEqual(colliders.map(({index})=>index),[clock.collider,haram.collider]);
    for(const entry of [clock,haram]){
      assert.equal(entry.grounded,true);
      assert.ok(Math.abs(entry.base-height)<.01);
    }
  }finally{landmarks.dispose();physics.dispose();sampler.clear();}
});

test('the player crosses the southern Haram gate and the Kaaba walls stay solid',()=>{
  const site=MAKKAH_HARAM_SITE,{x}=MAKKAH_HARAM.gate;
  const world=createGeoAnchor(geodeticDegrees(site.lon,site.lat,0));
  const {longitudeRad,latitudeRad}=unprojectMercator(siteMercator(site,x,99));
  const sampler=new TerrainSampler(syntheticElevation('flat'));
  const cells=terrainPatchCells(geodeticRadians(longitudeRad,latitudeRad,0),19,5);
  const packets=cells.map(id=>buildTerrainCell(id,sampler,16));
  const physics=new TerrainPhysics(packets,world,{maxCells:25});
  const pivot={anchor:world,index:landmarkCollider(site)};
  physics.setLandmarks([pivot]);
  try{
    const capsule={height:1.8,radius:.28,up:[0,1,0]};
    let foot=[x,.02,191];
    for(let step=0;step<83;step++){
      assert.ok(physics.hasSupport(foot,capsule.up,capsule.radius));
      const move=physics.move({...capsule,foot},[0,0,-2]);
      assert.equal(move.limited,false);
      assert.ok(move.position[2]<foot[2]-1.99);
      foot=move.position;
    }
    assert.ok(foot[2]<=25.01);
    const wall=physics.move({...capsule,foot:[0,.02,18]},[0,0,-16]);
    assert.ok(wall.position[2]>5);
    assert.ok(wall.normals.length>0);
  }finally{physics.dispose();}
});

test('both Haram meshes rest inside the same perimeter used for terrain and building exclusions',()=>{
  const contacts=[[0,0],[-.025,0],[.025,0],[0,-.025],[0,.025]];
  for(const detailed of [false,true]){
    const mesh=landmarkGeometry(MAKKAH_HARAM_SITE,detailed),vertices=mesh.getAttribute('position');
    try{
      for(let i=0;i<vertices.count;i++){
        if(vertices.getY(i)>.06)continue;
        const x=vertices.getX(i),z=vertices.getZ(i);
        assert.ok(contacts.some(([dx,dz])=>{
          const {u,v}=siteMercator(MAKKAH_HARAM_SITE,x+dx,z+dz);
          return haramPavingAt(u,v);
        }),`Ground contact outside the paving at ${x}, ${z}`);
      }
    }finally{mesh.dispose();}
  }
});

test('walking straight from the real parvis start aims through the gate onto the graded Mataf',()=>{
  const site=MAKKAH_HARAM_SITE,{x}=MAKKAH_HARAM.gate;
  const raw={...syntheticElevation('flat'),heightAt(position){
    const {u,v}=projectMercator(position.longitudeRad,position.latitudeRad);
    return 300+(u-site.u)*site.mx*.05+(v-site.v)*site.mz*.08;
  }};
  const ground=makkahGroundSource(raw),location=geodeticDegrees(...LANDMARK_PLACES.makkah.arrival,0);
  const height=ground.heightAt(location);
  const frame=createGeoAnchor(geodeticRadians(location.longitudeRad,location.latitudeRad,height));
  const monument=createGeoAnchor(geodeticDegrees(site.lon,site.lat,height));
  const sampler=new TerrainSampler(ground);
  const patches=haramApproachCells(site,frame.geodetic,19);
  assert.ok(patches.length>=2&&patches.length<=9);
  assert.ok(haramApproachCells(site,frame.geodetic,21).length<=9);
  const physics=new TerrainPhysics(patches.map(id=>buildTerrainCell(id,sampler,16)),frame,{maxCells:25});
  physics.setLandmarks([{anchor:monument,index:landmarkCollider(site)}]);
  try{
    const player=new MetricPlayer(frame.ecef,frame,physics);
    const {heading,pitch}=landmarkSpawnView(site,frame);
    player.look(heading-player.state.headingRad,pitch-player.state.pitchRad,true);
    let foot=ecefToThreeLocal(player.state.ecefPosition,monument);
    for(let i=0;i<1550&&foot[2]>38;i++){
      player.step(1/60,{forward:1,right:0,sprint:true,jump:false});
      assert.equal(player.state.boundaryBlocked,false);
      foot=ecefToThreeLocal(player.state.ecefPosition,monument);
    }
    assert.ok(foot[2]<=38,`Stopped ${foot[2].toFixed(1)} m south of the Kaaba`);
    assert.ok(Math.abs(foot[0]-x)<.25);
    assert.equal(player.state.grounded,true);
  }finally{physics.dispose();}
});

test('the street view instantiates rural, sports and named mapped fixtures',()=>{
  const view=new StreetGreeneryView({own:r=>r});
  const cell={root:new THREE.Group(),packet:{bounds:{min:[-20,0,-20],max:[20,10,20]}},resources:new Set()};
  const kinds=['wood_fence','fence','stump','boulder','vine','memorial','bus_stop','soccer_goal','basket','swing'];
  const furnishings=kinds.map((kind,i)=>({kind,id:String(i),position:[i,0,0],bearingRad:0,widthMeters:1,lengthMeters:1,heightMeters:1,label:kind==='memorial'?'Mémorial':undefined}));
  const staged=view.stage(cell,{dressing:{trees:[],lamps:[],furnishings}});
  assert.deepEqual(new Set(staged.meshes.map(m=>m.name)),new Set(kinds.map(k=>'procedural-furniture-'+k)));
  assert.ok(staged.meshes.every(m=>m.count===1 && m.geometry.attributes.position.count>0));
  for(const m of staged.meshes)m.dispose();
  view.dispose();
});

test('the Eiffel arrival renders the tower from its feet to its tip, including when workers are unavailable',async()=>{
  const {PlayerSession}=await import('../../demo/runtime/player-session.mjs');
  const {TerrainPhysics}=await import('../../src/physics/terrain-physics.ts');
  const {MetricPlayer}=await import('../../src/runtime/metric-player.ts');
  const {arrival,id}=LANDMARK_PLACES.eiffel, site=LANDMARKS.find(s=>s.id===id);
  const world=createGeoAnchor(geodeticDegrees(...arrival,0)), sampler=new TerrainSampler(syntheticElevation('flat'));
  const packets=terrainPatchCells(world.geodetic,15,3).map(cell=>buildTerrainCell(cell,sampler,32));
  const physics=new TerrainPhysics(packets,world),camera=new THREE.PerspectiveCamera(50,16/9,.1,5000);
  const view={world,patchRoot:new THREE.Group(),cellViews:packets.map(packet=>({packet})),camera,controls:{target:new THREE.Vector3()}};
  const landmarks=new LandmarkView(view),params={enabled:true,physics,position:world.geodetic,force:true,flatBase:0};
  try{
    landmarks.update(params);
    const entry=landmarks.sites.get(site.id);
    for(let i=0;i<20 && !entry.ready;i++)await new Promise(resolve=>setImmediate(resolve));
    assert.ok(entry.ready && entry.mesh.geometry.attributes.position.count>0);
    landmarks.update(params);
    assert.equal(view.patchRoot.children.length,1);
    const session=Object.assign(Object.create(PlayerSession.prototype),{view,root:new THREE.Group(),firstPerson:true,
      player:new MetricPlayer(world.ecef,world,physics),spawnLook:landmarkSpawnView(site,world)});
    session.applySpawnLook();session.draw(1);view.patchRoot.updateMatrixWorld(true);
    for(const aspect of [16/9,9/16]){
      camera.aspect=aspect;camera.updateProjectionMatrix();
      const p=new THREE.Vector3(),positions=entry.mesh.geometry.attributes.position;
      for(let i=0;i<positions.count;i++){
        p.fromBufferAttribute(positions,i).applyMatrix4(entry.mesh.matrixWorld).project(camera);
        assert.ok(Math.abs(p.x)<1 && Math.abs(p.y)<1 && p.z>0 && p.z<1,'tower outside the initial view');
      }
    }
  } finally {landmarks.dispose();physics.dispose();}
});
