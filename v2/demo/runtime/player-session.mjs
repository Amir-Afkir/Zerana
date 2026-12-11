import * as THREE from 'three';
import './player.css';
import { MetricPlayer, PLAYER } from '../../src/runtime/metric-player.ts';
import { FixedClock } from '../../src/runtime/fixed-clock.ts';
import { TerrainPhysics } from '../../src/physics/terrain-physics.ts';
import { createGeoAnchor } from '../../src/geo/enu.ts';
import { ecefToGeodetic } from '../../src/geo/ecef.ts';
import { ecefToThreeLocal, threeLocalToEcef } from '../../src/geo/three-frame.ts';
import { frameTransform, shouldRebase } from '../../src/geo/floating-origin.ts';
import { defaultBindings, movementActions } from './controls.mjs';
import { CityCharacter } from '../game/city-character.mjs';

/** Browser input/render adapter. The logical player and collisions live in CPU modules. */
export class PlayerSession {
  constructor(view, rebaseWorld) {
    this.view = view;
    this.rebaseWorld = rebaseWorld;
    this.clock = new FixedClock();
    this.keys = new Set();
    this.touchMove = { forward: 0, right: 0 };
    this.touchJump = false;
    this.touchBrake = false;
    this.setBindings(defaultBindings);
    this.active = false;
    this.loading = false;
    this.disposed = false;
    this.events = new AbortController();
    this.rebases = 0;
    this.runtimeError = null;
    this.root = new THREE.Group();
    this.root.visible = false;
    this.root.matrixAutoUpdate = false;
    this.geometry = new THREE.CapsuleGeometry(PLAYER.radiusMeters, PLAYER.heightMeters - 2 * PLAYER.radiusMeters, 6, 16);
    this.material = new THREE.MeshStandardMaterial({ color: 0xffc768, roughness: .7 });
    this.mesh = new THREE.Mesh(this.geometry, this.material);
    this.mesh.position.y = PLAYER.heightMeters / 2;
    this.root.add(this.mesh);
    this.view.scene.add(this.root);
    this.panel = document.createElement('section');
    this.panel.className = 'player-panel';
    this.panel.innerHTML = `<h2>Joueur métrique</h2>
      <div class="player-actions"><button type="button" id="player-toggle" disabled>Marcher</button>
      <button type="button" id="player-respawn" disabled>Réapparaître</button></div>
      <label>Origine flottante<select id="player-threshold"><option value="2048">2 048 m — normal</option><option value="256">256 m — test</option><option value="32">32 m — test rapproché</option></select></label>
      <p class="footnote">ZQSD / WASD ou flèches : marcher · Maj : courir · Espace : sauter · Glisser la souris : regarder · Échap : pause.</p>
      <p id="player-status" role="status">Préparation du terrain…</p><dl id="player-metrics"></dl>`;
    document.getElementById('status').before(this.panel);
    this.$ = id => this.panel.querySelector(`#${id}`);
    this.listen(this.$('player-toggle'), 'click', () => this.active ? this.pause() : this.start());
    this.listen(this.$('player-respawn'), 'click', () => this.respawn());
    this.listen(window, 'keydown', event => {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (this.bindings.pause.includes(event.code)) { if (!event.repeat) this.pause(); return; }
      if (/^(INPUT|SELECT|TEXTAREA)$/.test(event.target?.tagName) || event.target?.isContentEditable) return;
      const moving = this.movementKeys.has(event.code);
      if(!this.active&&this.autoResume&&!event.repeat&&moving&&!this.runtimeError)this.start();
      if(!this.active)return;
      if(event.code==='Space'&&/^(BUTTON|SUMMARY)$/.test(event.target?.tagName))return;
      if(this.autoResume&&moving)this.view.renderer.domElement.focus({preventScroll:true});
      if (this.inputKeys.has(event.code)) {
        this.keys.add(event.code); event.preventDefault();
      }
    });
    this.listen(window, 'keyup', event => this.keys.delete(event.code));
    this.listen(window, 'blur', () => this.pause());
    this.listen(document, 'visibilitychange', () => { if (document.hidden) this.pause(); });
    this.listen(this.view.renderer.domElement, 'webglcontextlost', () => this.pause());
    const canvas = this.view.renderer.domElement;
    canvas.tabIndex = 0;
    this.listen(canvas, 'pointerdown', event => {
      if(!this.active&&this.autoResume&&!this.runtimeError&&event.button===0)this.start();
      if (!this.active || event.button !== 0) return;
      this.drag = { id: event.pointerId, x: event.clientX, y: event.clientY };
      canvas.setPointerCapture(event.pointerId); event.preventDefault();
    });
    this.listen(canvas, 'pointermove', event => {
      if (!this.active || !this.drag || this.drag.id !== event.pointerId) return;
      const yaw = (event.clientX - this.drag.x) * .003, pitch = (event.clientY - this.drag.y) * .003;
      if (this.driving?.active) this.driving.look(yaw, pitch);
      else this.player.look(yaw, pitch, this.firstPerson);
      this.drag.x = event.clientX; this.drag.y = event.clientY;
    });
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) this.listen(canvas, type, () => { this.drag = null; });
    this.stick = document.getElementById('game-touch-stick');
    const jump = document.getElementById('game-touch-jump');
    if (this.stick && jump) {
      const move = event => {
        if (event.pointerId !== this.stickPointer) return;
        const rect = this.stick.getBoundingClientRect();
        const radius = rect.width * .32;
        const x = (event.clientX - rect.left - rect.width / 2) / radius;
        const y = (event.clientY - rect.top - rect.height / 2) / radius;
        const length = Math.max(1, Math.hypot(x, y));
        this.touchMove = { forward: -y / length, right: x / length };
        this.stick.firstElementChild.style.transform = `translate(${x / length * radius}px, ${y / length * radius}px)`;
      };
      this.listen(this.stick, 'pointerdown', event => {
        if (!this.active || this.stickPointer != null) return;
        event.preventDefault();
        this.stickPointer = event.pointerId;
        this.stick.setPointerCapture(event.pointerId);
        move(event);
      });
      this.listen(this.stick, 'pointermove', move);
      this.listen(this.stick, 'lostpointercapture', event => {
        if (event.pointerId === this.stickPointer) this.resetStick();
      });
      this.listen(jump, 'pointerdown', event => {
        if (!this.active) return;
        event.preventDefault();
        if (this.driving?.active) {
          jump.setPointerCapture(event.pointerId);
          this.touchBrake = true;
        } else this.touchJump = true;
      });
      for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
        this.listen(jump, type, () => { this.touchBrake = false; });
      }
    }
    this.view.onFrame = dt => this.update(dt);
  }
  listen(target, type, fn) { target.addEventListener(type, fn, { signal: this.events.signal }); }
  setBindings(bindings) {
    this.bindings = bindings;
    this.movementKeys = new Set(movementActions.flatMap(action => bindings[action]));
    this.inputKeys = new Set([...this.movementKeys, ...bindings.sprint, ...bindings.jump]);
    this.keys.clear();
  }
  setLoading(value) { this.loading = value; if (value) this.pause(); this.buttons(); }
  buttons() {
    this.$('player-toggle').disabled = this.loading || !this.player;
    this.$('player-respawn').disabled = this.loading || !this.player;
    this.$('player-toggle').textContent = this.active ? 'Pause' : 'Marcher';
  }
  discardGround() {
    this.pause();this.driving?.reset();this.physics?.dispose();this.physics=null;this.player=null;this.requestedOrigin=undefined;this.root.visible=false;this.buttons();this.report();
  }
  install(packets, frame, origin, allowPreview, prepared, { firstPerson=false,lockWalkCamera=false,spawnLook,walkable,origins=[origin] }={}) {
    this.discardGround();
    this.root.visible = false; this.origin = origin; this.firstPerson = firstPerson; this.lockWalkCamera = lockWalkCamera;
    this.requestedOrigin=origin;
    this.spawnLook=spawnLook; this.rebases = 0; this.runtimeError = null;
    this.clock = new FixedClock();
    try {
      this.physics = new TerrainPhysics(packets, frame, { allowPreview, prepared, walkable });
      let spawnError;
      for (const candidate of origins) {
        try {
          this.player = new MetricPlayer(candidate, frame, this.physics);
          this.nearSurfaceOrigin = false;
          this.origin = candidate;
          break;
        } catch (error) {
          spawnError = error;
        }
      }
      if (!this.player) throw spawnError ?? new Error('SPAWN_REQUIRES_DRY_GROUND');
      this.applySpawnLook();
      this.$('player-status').textContent = allowPreview
        ? 'Marche expérimentale sur le terrain affiché. Altitudes absolues non certifiées.'
        : 'Prêt : capsule de 1,80 m, collisions terrain. Marche limitée à la zone chargée.';
    } catch (error) {
      this.physics?.dispose(); this.physics = null; this.player = null;
      this.$('player-status').textContent = `Marche indisponible : ${error.message}`;
    }
    this.buttons(); this.report();
  }
  applySpawnLook() {
    if(!this.firstPerson)return;
    const {heading,pitch}=this.spawnLook??{heading:Math.PI/2,pitch:0};
    this.player.look(heading-this.player.state.headingRad,pitch-this.player.state.pitchRad,true);
  }
  prepareWalkView() {
    this.view.controls.enableDamping = false;
    this.view.controls.update(); // Drain pending orbit deltas before handing over the camera.
    this.view.controls.enabled = false;
    if (this.view.markerRoot) this.view.markerRoot.children[0].visible = false;
    this.view.camera.near = .1; this.view.camera.far = 5000; this.view.camera.updateProjectionMatrix();
    this.draw(1);
  }
  start({focus=true}={}) {
    if (!this.player || this.loading || this.disposed) return;
    this.keys.clear(); this.clock.reset(); this.player.freezeInterpolation();
    this.active = true; this.root.visible = !this.firstPerson && !this.driving?.active;
    this.prepareWalkView();
    if(focus)this.view.renderer.domElement.focus({ preventScroll: true });
    this.buttons(); this.report();
  }
  resetStick() {
    this.stickPointer = null;
    this.touchMove = { forward: 0, right: 0 };
    if (this.stick) this.stick.firstElementChild.style.transform = '';
  }
  pause() {
    this.resetStick();
    this.touchJump = false;
    if (this.disposed) return;
    if (this.active && this.player && !this.runtimeError) this.draw(1);
    this.active = false; this.keys.clear(); this.touchBrake = false; this.drag = null; this.clock.reset();
    this.player?.freezeInterpolation();
    this.view.controls.enabled = !this.lockWalkCamera; this.view.controls.enableDamping = !this.lockWalkCamera;
    this.buttons(); this.report();
  }
  respawn() {
    if (!this.player || this.loading) return;
    this.pause();
    if (this.driving?.active && this.driving.exit().action !== 'exited') {
      this.start();
      return;
    }
    try {
      this.beforeRespawn?.();
      this.player = new MetricPlayer(this.origin, this.player.frame, this.physics,this.nearSurfaceOrigin);
      this.applySpawnLook();
      this.start();
    } catch (error) { this.runtimeError = error.message; this.$('player-status').textContent = error.message; }
  }
  reseatArrival(origins = [this.player?.state.ecefPosition], nearSurface = false) {
    if (!this.player || this.active) return false;
    for (const origin of origins) {
      try { this.player = new MetricPlayer(origin,this.player.frame,this.physics,nearSurface); }
      catch { continue; }
      this.origin = origin;
      this.nearSurfaceOrigin = nearSurface;
      this.applySpawnLook();
      this.prepareWalkView();
      return true;
    }
    return false;
  }
  rebase(next) {
    this.player?.rebase(next); this.rebases++;
    if (this.active) this.draw(this.alpha ?? 1);
    else if (this.player && this.root.visible) this.drawBody(this.player.renderPose(1));
    this.report();
  }
  update(dt) {
    if (!this.active || !this.player || this.disposed) return;
    try {
      const has = action => this.bindings[action].some(key => this.keys.has(key));
      const input = { forward: Math.max(-1, Math.min(1, this.touchMove.forward + Number(has('forward')) - Number(has('back')))),
        right: Math.max(-1, Math.min(1, this.touchMove.right + Number(has('right')) - Number(has('left')))),
        sprint: has('sprint') || Math.hypot(this.touchMove.forward, this.touchMove.right) > .92, jump: has('jump') || this.touchJump || this.touchBrake };
      const origin=this.onFirstMove && (input.forward || input.right) ? this.player.state.ecefPosition : null;
      this.alpha = this.clock.advance(dt, step => {
        if (this.driving?.active) this.driving.step(step, input);
        else this.player.step(step, input);
        this.touchJump = false;
      });
      if(origin){
        const next=this.player.state.ecefPosition;
        if(Math.hypot(next.xMeters-origin.xMeters,next.yMeters-origin.yMeters,next.zMeters-origin.zMeters)>.005){
          this.onFirstMove(); this.onFirstMove=null;
        }
      }
      const local = ecefToThreeLocal(this.player.state.ecefPosition, this.player.frame);
      if (shouldRebase(local, Number(this.$('player-threshold').value))) {
        this.rebaseWorld(createGeoAnchor(ecefToGeodetic(this.player.state.ecefPosition)));
      }
      this.draw(this.alpha,dt); this.report();
    } catch (error) {
      this.runtimeError = error.message; this.pause();
      this.$('player-status').textContent = `Marche arrêtée : ${error.message}`;
    }
  }
  drawBody(pose) {
    const t = frameTransform(createGeoAnchor(ecefToGeodetic(pose.footEcef)), this.player.frame);
    const r = t.rotation, p = t.translationMeters;
    this.root.matrix.set(r[0], r[1], r[2], p[0], r[3], r[4], r[5], p[1], r[6], r[7], r[8], p[2], 0, 0, 0, 1);
    this.root.matrixWorldNeedsUpdate = true;
  }
  enableGameCharacter(camera,interior) {
    if(!this.gameCharacter){
      this.gameCharacter=new CityCharacter({view:this.view});
      this.root.add(this.gameCharacter.root);
      this.mesh.visible=false;
    }
    this.gameCamera=camera;
    this.gameInterior=interior;
  }
  draw(alpha,dt=0) {
    const drivingPose = this.driving?.draw(alpha);
    if (drivingPose) {
      if(this.gameCharacter)this.root.visible=false;
      this.lastPose = drivingPose;
      return;
    }
    const thirdPerson=this.gameCharacter&&this.gameCamera==='third'&&!this.gameInterior;
    const pose=thirdPerson ? this.player.renderPose(alpha,.20,.72) :
      this.firstPerson ? this.player.renderFirstPersonPose(alpha) : this.player.renderPose(alpha);
    if(this.gameCharacter){
      const state=this.player.state;
      const gap=Math.hypot(...pose.eye.map((value,i)=>value-pose.target[i]));
      this.root.visible=Boolean(thirdPerson&&gap>.75);
      this.gameCharacter.root.rotation.y=Math.PI-state.headingRad;
      if(this.root.visible)this.gameCharacter.animate(Math.min(.06,dt),Math.hypot(...state.velocityEcefMetersPerSecond),state.grounded);
    }
    this.drawBody(pose);
    const { camera, controls } = this.view;
    camera.up.fromArray(pose.up);
    camera.position.fromArray(pose.eye);
    controls.target.fromArray(pose.target);
    camera.lookAt(controls.target);
    this.view.camera.updateMatrixWorld(true); this.lastPose = pose;
  }
  report() {
    if (!this.player || !this.physics) { window.__ZERANA_PLAYER_DEBUG__ = { available: false, active: false }; return; }
    const state = this.player.state;
    this.root.updateMatrixWorld(true);
    // lookAt changes orientation after updating world matrices; diagnostics may run
    // before the next render. Synchronize the camera inverse before projecting.
    this.view.camera.updateMatrixWorld(true);
    const transformScale = new THREE.Vector3().setFromMatrixScale(this.root.matrixWorld);
    const ndc = new THREE.Vector3(...ecefToThreeLocal(state.ecefPosition, this.player.frame)).project(this.view.camera).toArray();
    window.__ZERANA_PLAYER_DEBUG__ = { available: true, active: this.active, runtimeError: this.runtimeError,
      state, steps: this.clock.steps, droppedSeconds: this.clock.droppedSeconds, rebases: this.rebases,
      heightMeters: PLAYER.heightMeters, radiusMeters: PLAYER.radiusMeters, scale: transformScale.toArray(),
      mainThreadBvhBuildCount:this.physics.mainThreadBvhBuildCount,preparedBvhAdoptions:this.physics.preparedBvhAdoptions,
      colliderCount: this.physics.colliderCount, activeColliderCount: this.physics.activeColliderCount, bvhBuildCount: this.physics.bvhBuildCount, triangleCount: this.physics.triangleCount,
      altitudeAuthority: this.physics.altitudeAuthority, footNdc: ndc,
      cameraEcef: threeLocalToEcef(this.view.camera.position.toArray(), this.player.frame), geometryId: this.geometry.uuid };
    const now = performance.now();
    if (now - (this.lastReportTime || 0) < 200 || document.getElementById('diagnostics')?.open === false) return;
    this.lastReportTime = now;
    const rows = [['Taille', '1,80 m · échelle 1'], ['Simulation', '60 Hz fixe'], ['État', !this.active ? 'En pause' : state.boundaryBlocked ? 'Bord de la zone chargée' : state.grounded ? 'Au sol' : 'En l’air'],
      ['Colliders', this.physics.colliderCount], ['Pas simulés', this.clock.steps], ['Recentrages', this.rebases]];
    this.$('player-metrics').replaceChildren(...rows.flatMap(([name, value]) => {
      const dt = document.createElement('dt'), dd = document.createElement('dd'); dt.textContent = name; dd.textContent = String(value); return [dt, dd];
    }));
  }
  dispose() {
    if (this.disposed) return;
    this.pause(); this.disposed = true; this.events.abort(); this.view.onFrame = null;
    this.driving?.reset(); this.physics?.dispose(); this.gameCharacter?.dispose(); this.root.removeFromParent(); this.geometry.dispose(); this.material.dispose();
    this.panel.remove(); window.__ZERANA_PLAYER_DEBUG__ = { disposed: true };
  }
}
