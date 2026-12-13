// src/players/CameraController.js
import * as THREE from 'three';
import { CHUNK_SIZE } from '../utils/constants.js';

export default class CameraController {

  constructor(domElement, chunkSize = CHUNK_SIZE) {
    this.domElement = domElement;
    this.chunkSize = chunkSize;

    this.azimuth = Math.PI;
    this.elevation = Math.PI / 4;

    this.baseDistance = this.chunkSize * 0.03;
    this.distance = this.baseDistance;

    this.targetOffset = new THREE.Vector3(0, this.chunkSize * 0.017, 0);

    this.camera = new THREE.PerspectiveCamera(
      75,
      window.innerWidth / window.innerHeight,
      Math.max(0.01, this.chunkSize * 0.001),
      this.chunkSize * 10000
    );

    this.initInputHandlers();
  }

  initInputHandlers() {
    document.addEventListener('mousemove', (e) => {
      if (document.pointerLockElement !== this.domElement) return;
      this.azimuth -= e.movementX * 0.002;
      this.elevation -= e.movementY * 0.002;
      this.elevation = Math.max(0.1, Math.min(Math.PI / 2.2, this.elevation));
    });

    this.domElement.addEventListener('click', () => {
      // Headless Chromium can still move the system cursor on macOS.
      if (navigator.webdriver || window.__ZERANA_AUTOMATED_TEST__ === true) return;
      this.domElement.requestPointerLock();
    });

    this.domElement.addEventListener('wheel', (event) => {
      const zoomDelta = (this.chunkSize * 0.01) * (event.deltaY > 0 ? 1 : -1);
      this.distance = THREE.MathUtils.clamp(
        this.distance + zoomDelta,
        this.baseDistance,
        this.chunkSize * 1.5
      );
    }, { passive: true });
  }

  update(target) {
    const sinAz = Math.sin(this.azimuth);
    const cosAz = Math.cos(this.azimuth);
    const sinEl = Math.sin(this.elevation);
    const cosEl = Math.cos(this.elevation);

    const x = target.x + this.distance * sinEl * sinAz;
    const y = target.y + this.distance * cosEl;
    const z = target.z + this.distance * sinEl * cosAz;

    this.camera.position.set(x, y, z);
    this.camera.lookAt(target.clone().add(this.targetOffset));
  }

  getCamera() {
    return this.camera;
  }

  snapTo(target) {
    this.update(target);
  }

  adjustCameraDistance(scale) {
    const baseDistance = 180 * scale;
    this.baseDistance = THREE.MathUtils.clamp(baseDistance, 0.5, 30);
    this.distance = this.baseDistance;
  }
}
