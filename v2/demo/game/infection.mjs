export const INFECTION_SECONDS = 150;
const PAIN_INTERVAL = 10;

export function normalizeInfection(saved) {
  const remaining = saved?.remaining;
  if (!Number.isFinite(remaining) || remaining < 0 || remaining > INFECTION_SECONDS) return undefined;
  return { remaining };
}

export function tickInfection(infection, dt) {
  const before = infection.remaining;
  infection.remaining = Math.max(0, before - dt);
  if (!infection.remaining) return Infinity;
  // Use the time remaining so pain pulses keep their rhythm after a reload.
  return 5 * (Math.ceil(before / PAIN_INTERVAL) - Math.ceil(infection.remaining / PAIN_INTERVAL));
}
