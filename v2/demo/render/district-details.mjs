import { ecefToThreeLocal } from '../../src/geo/three-frame.ts';
import { buildBuildingWallIndex } from '../buildings/wall-collider.mjs';
import { BuildingView } from './building-view.mjs';
import { StreetGreeneryView } from './street-greenery.mjs';

const MAX_GEOMETRY_BYTES = 12 * 1024 * 1024;
const MAX_WIDE_GEOMETRY_BYTES = 24 * 1024 * 1024;

/** Optional detail layer over the same cells as the ground and road stream. */
export class DistrictDetails {
  constructor(view, stream, roads) {
    this.stream = stream;
    this.roads = roads;
    this.buildings = new BuildingView(view);
    this.buildings.onFacadeAtlasReady = () => this.report();
    this.greenery = new StreetGreeneryView(view);
    this.records = new Map();
    this.pending = null;
    this.bytes = 0;
    this.failedCells = 0;
    this.report();
  }

  get geometryBudget(){return this.stream.config?.wideWindow?MAX_WIDE_GEOMETRY_BYTES:MAX_GEOMETRY_BYTES;}

  reset() {
    this.release(this.pending);
    for (const detail of this.records.values()) this.release(detail);
    this.records.clear();
    this.pending = null;
    this.failedCells = 0;
    this.report();
  }

  release(detail) {
    if (!detail) return;
    const terrain = detail.road.bundle.packet;
    if (detail.hasWalls) this.stream.player.physics?.setBuildingWalls(terrain, null);
    this.buildings.remove(detail.building);
    this.greenery.remove(detail.trees);
    this.bytes -= detail.residentBytes || 0;
  }

  current(detail) {
    return this.roads.records.get(detail.key) === detail.road && this.stream.loaded.get(detail.key) === detail.road.bundle;
  }

  placeAt(ecef) {
    let nearest=16, label='';
    for(const [key,detail] of this.records){
      if(!this.stream.shown?.has(key) || !detail.labels?.length)continue;
      const foot=ecefToThreeLocal(ecef,detail.road.bundle.packet.anchor);
      for(const item of detail.labels){
        const [x,y,z]=item.position;
        const distance=Math.hypot(foot[0]-x,foot[1]-y,foot[2]-z);
        if(distance>=nearest)continue;
        nearest=distance;
        label=item.kind==='bus_stop' ? 'Arrêt · '+item.label : item.label;
      }
    }
    return label;
  }

  initialWindowReady() {
    const shown = this.stream.shown;
    return !!shown?.size && [...shown].every(key => this.records.has(key));
  }

  finish(detail) {
    const terrain = detail.road.bundle.packet;
    const player = this.stream.player.player;
    const generated = detail.building?.renderedBuildings;
    if (player && generated?.length) {
      const foot = ecefToThreeLocal(player.state.ecefPosition, terrain.anchor);
      const spawn = ecefToThreeLocal(this.stream.player.origin, terrain.anchor);
      const walls = buildBuildingWallIndex(terrain, { ...detail.road.buildings, buildings: generated }, foot, spawn);
      if (walls) detail.hasWalls = this.stream.player.physics.setBuildingWalls(terrain, walls);
    }
    this.buildings.commit(detail.building);
    this.greenery.commit(detail.trees);
    detail.labels=detail.trees?.furnishings?.filter(item=>item.label);
    detail.stage = 'ready';
    this.records.set(detail.key, detail);
    this.pending = null;
  }

  update(deadline, allowUpload) {
    let changed = false;
    for (const [key, detail] of this.records) if (!this.current(detail)) {
      this.release(detail);
      this.records.delete(key);
      changed = true;
    }
    const shown = this.stream.shown;
    if (this.shown !== shown) {
      this.shown = shown;
      changed = true;
    }
    for(const key of shown||[])this.greenery.updateLod(this.records.get(key)?.trees);
    if (this.pending && (!this.current(this.pending) || !shown?.has(this.pending.key))) {
      this.release(this.pending);
      this.pending = null;
      changed = true;
    }
    if (!this.stream.active || !this.stream.config?.visuals || !shown || performance.now() >= deadline) {
      if (changed) this.report();
      return changed;
    }
    if (!this.pending) {
      const key = [...shown].find(key => {
        const road=this.roads.records.get(key);
        return (road?.buildings||road?.bundle.dressing)&&!this.records.has(key);
      });
      if (key) this.pending = { key, road: this.roads.records.get(key), stage: 'building-mesh' };
    }
    const detail = this.pending;
    if (detail) try {
      if (detail.stage === 'failed') throw new Error('DISTRICT_SHADER');
      if (detail.stage === 'building-mesh' && detail.road.buildings?.buildings.length) {
        const road = detail.road;
        detail.building = this.buildings.stage(road.cell, road.buildings);
        detail.stage = 'greenery-mesh';
      } else if (detail.stage === 'greenery-mesh' || detail.stage === 'building-mesh') {
        const road = detail.road;
        if (this.stream.config.profile === 'district'||road.bundle.dressing) detail.trees = this.greenery.stage(road.cell,
          { ...road.bundle, buildings: road.buildings, roadSurface: road.packet });
        const bytes = (detail.building?.stats.bytes || 0) + (detail.trees?.stats.bytes || 0);
        for (const [key, record] of this.records) if (this.bytes + bytes > this.geometryBudget && !shown.has(key)) {
          this.release(record);
          this.records.delete(key);
          changed = true;
        }
        if (this.bytes + bytes > this.geometryBudget) throw new Error('DISTRICT_GEOMETRY_BUDGET');
        this.bytes += bytes;
        detail.residentBytes = bytes;
        detail.stage = 'compile';
      } else if (detail.stage === 'compile') {
        detail.stage = 'waiting';
        Promise.all([this.buildings.compile(detail.building), this.greenery.compile(detail.trees)]).then(
          () => { if (this.pending === detail) detail.stage = 'building-upload'; },
          () => { if (this.pending === detail) detail.stage = 'failed'; },
        );
      } else if (detail.stage === 'building-upload' && allowUpload && detail.building) {
        this.buildings.warm(detail.building);
        detail.stage = 'greenery-upload';
      } else if ((detail.stage === 'greenery-upload' || detail.stage === 'building-upload') && allowUpload) {
        this.greenery.warm(detail.trees);
        this.finish(detail);
        changed = true;
      }
    } catch {
      this.release(detail);
      this.records.set(detail.key, { key: detail.key, road: detail.road, stage: 'unavailable' });
      this.pending = null;
      this.failedCells++;
      changed = true;
    }
    if (changed) this.report();
    return changed;
  }

  report() {
    const cells = [...this.records].filter(([key]) => this.stream.shown?.has(key)).map(([key, detail]) => ({
      key, stage: detail.stage, buildings: detail.building?.stats.buildingCount || 0,
      facadeOpenings: detail.building?.stats.detailedBays || 0,
      facadeModules: detail.building?.stats.facadeModules || 0,
      trees: detail.trees?.trees.length || 0,
      forestFerns: detail.trees?.ferns.length || 0,
      streetLamps: detail.trees?.lamps.length || 0, streetFurniture:detail.trees?.furnishings?.length || 0,
      collidable: detail.hasWalls === true,
    }));
    window.__ZERANA_DISTRICT_DEBUG__ = { cells, residentBytes: this.bytes, maxGeometryBytes: this.geometryBudget,
      failedCells: this.failedCells,
      facadeAssets: this.buildings.facadeAtlas?.zeranaFacadeReady.value === 1 ? 'poly-haven' : 'procedural' };
  }
}
