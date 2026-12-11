import { frameTransform } from '../../src/geo/floating-origin.ts';

const radius = 95;
const tileSize = 256;

function fillSurface(ctx, surface, color) {
  if (!surface?.indices.length) return;
  const { indices, positions } = surface;
  ctx.beginPath();
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i] * 3, b = indices[i + 1] * 3, c = indices[i + 2] * 3;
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
    const { frame, foot, heading, cells, objective, threats } = snapshot;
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
    if(objective){
      const xy=point=>[(point[0]-foot[0])*scale+center,(point[2]-foot[2])*scale+center];
      ctx.save();
      ctx.beginPath();
      ctx.arc(center,center,center-1,0,Math.PI*2);
      ctx.clip();
      const [first,...rest]=objective.path;
      ctx.beginPath();
      ctx.moveTo(...xy(first));
      for(const point of rest)ctx.lineTo(...xy(point));
      ctx.lineWidth=5;
      ctx.lineJoin='round';
      ctx.strokeStyle='#483224';
      ctx.stroke();
      ctx.lineWidth=3;
      ctx.strokeStyle='#dca36a';
      ctx.stroke();
      const [x,y]=xy(objective.target);
      const distance=Math.hypot(x-center,y-center);
      const edge=Math.min(1,(center-9)/Math.max(1,distance));
      ctx.beginPath();
      ctx.arc(center+(x-center)*edge,center+(y-center)*edge,5,0,Math.PI*2);
      ctx.fillStyle='#ffda91';
      ctx.shadowColor='#080c11';
      ctx.shadowBlur=6;
      ctx.fill();
      ctx.restore();
    }
    for(const [x,y,z] of threats??[]){
      const dx=x-foot[0],dz=z-foot[2];
      if(Math.hypot(dx,dz)>42||Math.abs(y-foot[1])>5)continue;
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
