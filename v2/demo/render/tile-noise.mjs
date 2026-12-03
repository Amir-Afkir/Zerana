export function randomSample(x, y, seed) {
  let hash = Math.imul(x + seed, 374761393) ^ Math.imul(y + seed, 668265263);
  hash = Math.imul(hash ^ (hash >>> 13), 1274126177);
  return ((hash ^ (hash >>> 16)) >>> 0) / 0xffffffff;
}

export function seamlessNoise(u, v, period, seed) {
  const x = Math.floor(u * period), y = Math.floor(v * period);
  const dx = u * period - x, dy = v * period - y;
  const s = dx * dx * (3 - 2 * dx), t = dy * dy * (3 - 2 * dy);
  const nextX = (x + 1) % period, nextY = (y + 1) % period;
  const a = randomSample(x, y, seed), b = randomSample(nextX, y, seed);
  const c = randomSample(x, nextY, seed), d = randomSample(nextX, nextY, seed);
  return (a + (b - a) * s) * (1 - t) + (c + (d - c) * s) * t;
}
