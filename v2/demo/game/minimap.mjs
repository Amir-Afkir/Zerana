import { ROAD_MATERIAL_MODE } from '../../src/generation/roads/surface-style.ts';
import { frameTransform } from '../../src/geo/floating-origin.ts';

const radius = 95;
const tileSize = 256;

function fillSurface(ctx, surface, color) {
  if (!surface?.indices.length) return;
  const { indices, positions } = surface;
  const survey=surface.widthAuthority==='survey-with-fallback';
  ctx.beginPath();
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i] * 3, b = indices[i + 1] * 3, c = indices[i + 2] * 3;
    if(survey){
      const mode=surface.paintCoordinates[a+2];
      if(mode===8||mode===ROAD_MATERIAL_MODE.paving||mode===ROAD_MATERIAL_MODE.curb)continue;
    }
    ctx.moveTo(positions[a], positions[a + 2]);
    ctx.lineTo(positions[b], positions[b + 2]);
    ctx.lineTo(positions[c], positions[c + 2]);
  }
  ctx.fillStyle = color;
  // Filling implicitly closes each triangle's subpath.
  ctx.fill();
}

function bakeTile({ terrain, roads, water, buildings }) {
  const { min, max } = terrain.bounds;
  const width = max[0] - min[0], height = max[2] - min[2];
  if (!(width > 0 && height > 0)) return null;
  const step = Math.max(width, height) / tileSize;
  const image = document.createElement('canvas');
  image.width = Math.ceil(width / step) + 2;
  image.height = Math.ceil(height / step) + 2;
  const ctx = image.getContext('2d');
  ctx.setTransform(1 / step, 0, 0, 1 / step, 1 - min[0] / step, 1 - min[2] / step);
  fillSurface(ctx, water, '#345563');
  ctx.fillStyle = '#303d44';
  for (const building of buildings?.buildings ?? []) {
    if (building.minHeightMeters!==undefined) continue;
    ctx.beginPath();
    for (const ring of [building.outer, ...building.holes]) {
      ctx.moveTo(ring[0][0], ring[0][2]);
      for (const [x, , z] of ring.slice(1)) ctx.lineTo(x, z);
      ctx.closePath();
    }
    ctx.fill('evenodd');
  }
  fillSurface(ctx, roads, '#84939a');
  return { image, x: min[0] - step, z: min[2] - step, width: image.width * step, height: image.height * step };
}

function drawRefuge(ctx, center, scale, foot, refuge) {
  const dx = (refuge[0] - foot[0]) * scale;
  const dz = (refuge[2] - foot[2]) * scale;
  const distance = Math.hypot(dx, dz);
  const edge = Math.min(1, (center - 13) / Math.max(distance, 1));
  ctx.save();
  ctx.translate(center + dx * edge, center + dz * edge);
  ctx.beginPath();
  ctx.moveTo(0, -9);
  ctx.lineTo(9, -1);
  ctx.lineTo(7, -1);
  ctx.lineTo(7, 7);
  ctx.lineTo(2, 7);
  ctx.lineTo(2, 1);
  ctx.lineTo(-2, 1);
  ctx.lineTo(-2, 7);
  ctx.lineTo(-7, 7);
  ctx.lineTo(-7, -1);
  ctx.lineTo(-9, -1);
  ctx.closePath();
  ctx.lineJoin = 'round';
  ctx.lineWidth = 3;
  ctx.strokeStyle = '#0b211e';
  ctx.fillStyle = '#99edce';
  ctx.stroke();
  ctx.fill();
  ctx.restore();
}

export class Minimap {
  constructor(canvas, status) {
    this.ctx = canvas.getContext('2d');
    this.size = canvas.width;
    this.status = status;
    this.cache = new WeakMap();
  }

  tile(cell, budget) {
    let cached = this.cache.get(cell.terrain);
    if (!cached || cached.roads !== cell.roads || cached.water !== cell.water || cached.buildings !== cell.buildings) {
      if (!budget.remaining) return cached?.image;
      budget.remaining--;
      cached = { ...cell, image: bakeTile(cell) };
      this.cache.set(cell.terrain, cached);
    }
    return cached.image;
  }

  draw(snapshot) {
    if (!snapshot || !this.ctx) return;
    const { frame, foot, heading, cells, threats, refuge } = snapshot;
    const { ctx, size } = this;
    const center = size / 2;
    const scale = size / (radius * 2);
    const budget = { remaining: 2 };
    let available = false;
    ctx.clearRect(0, 0, size, size);
    for (const cell of cells) {
      const { rotation: m, translationMeters: t } = frameTransform(cell.terrain.anchor, frame);
      const dx = t[0] - foot[0], dz = t[2] - foot[2];
      const { min, max } = cell.terrain.bounds;
      const extent = Math.hypot(Math.max(-min[0], max[0]), Math.max(-min[2], max[2]));
      if (Math.hypot(dx, dz) > radius + extent) continue;
      if (!cell.roads && !cell.water && !cell.buildings) continue;
      const tile = this.tile(cell, budget);
      if (!tile) continue;
      available = true;
      ctx.save();
      ctx.setTransform(m[0] * scale, m[6] * scale, m[2] * scale, m[8] * scale,
        center + dx * scale, center + dz * scale);
      ctx.drawImage(tile.image, tile.x, tile.z, tile.width, tile.height);
      ctx.restore();
    }
    this.status.hidden = available;
    if(snapshot.signal){
      const dx=(snapshot.signal[0]-foot[0])*scale,dz=(snapshot.signal[2]-foot[2])*scale;
      const t=Math.min(1,(center-12)/Math.max(1,Math.hypot(dx,dz)));
      ctx.save();
      ctx.translate(center+dx*t,center+dz*t);
      ctx.rotate(Math.PI/4);
      ctx.fillStyle='#73d5ff';
      ctx.fillRect(-6,-6,12,12);
      ctx.strokeStyle='#122732';
      ctx.strokeRect(-6,-6,12,12);
      ctx.restore();
    }
    if (refuge) drawRefuge(ctx, center, scale, foot, refuge);
    for(const [x,y,z] of threats??[]){
      const dx=x-foot[0],dz=z-foot[2];
      if(Math.hypot(dx,dz)>(snapshot.relayed?70:42)||Math.abs(y-foot[1])>5)continue;
      ctx.beginPath();
      ctx.arc(center+dx*scale,center+dz*scale,3.8,0,Math.PI*2);
      ctx.fillStyle='#ff9083';
      ctx.strokeStyle='#53272b';
      ctx.lineWidth=2;
      ctx.fill();
      ctx.stroke();
    }
    ctx.save();
    ctx.translate(center, center);
    ctx.rotate(heading);
    ctx.beginPath();
    ctx.moveTo(0, -11);
    ctx.lineTo(7, 8);
    ctx.lineTo(0, 4);
    ctx.lineTo(-7, 8);
    ctx.closePath();
    ctx.fillStyle = '#f0ce99';
    ctx.strokeStyle = '#0b1115';
    ctx.lineWidth = 3;
    ctx.stroke();
    ctx.fill();
    ctx.restore();
  }
}
