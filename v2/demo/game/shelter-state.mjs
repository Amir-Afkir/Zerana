import { resources } from './fieldwork.mjs';
import { persistentKey } from '../buildings/persistent-key.mjs';
import { expeditionState } from './expedition.mjs';
import { WGS84 } from '../../src/geo/wgs84.ts';

export const DAY_SECONDS = 8 * 60;
export const NIGHT_SECONDS = 5 * 60;
export const CYCLE_SECONDS = DAY_SECONDS + NIGHT_SECONDS;
const LEGACY_NIGHT_SECONDS = 105;
const MAX_CHANGES = 1024;

export const FINDS = Object.freeze({
  ...resources,
  water: 'Bouteille d’eau', cannedFood: 'Boîte de conserve', bandage: 'Bandage',
  flashlight: 'Lampe torche', bat: 'Batte de baseball', wood: 'Planche de bois',
  medicine: 'Antidote',
});

export function newShelter(seed = Math.floor(Math.random() * 2 ** 32)) {
  return { seed, elapsed: 0, nightSeconds: NIGHT_SECONDS, sheltered: 0, complete: false, changes: [] };
}

const validRoom = value => typeof value === 'string' && value.length > 0 && value.length <= 384 && !/[\u0000-\u001f\u007f]/.test(value);
// Indices 24–31 were reserved for the removed authored containers.
const validItem = value => Number.isInteger(value) && value >= 0 && (value < 24 || value >= 32 && value < 4096);
const positionValid = value => Array.isArray(value) && value.length === 3 && value.every(n => Number.isFinite(n) && Math.abs(n) < 2000);
const positive = value => Number.isFinite(value) && value > 0 ? value : 0;
const changeKey = (room, item) => `${room}\u0000${item}`;

function campPosition(position) {
  if (!position) return;
  const { xMeters, yMeters, zMeters } = position;
  if (![xMeters, yMeters, zMeters].every(Number.isFinite)) return;
  const radius = Math.hypot(xMeters, yMeters, zMeters);
  if (radius < WGS84.semiMinorMeters - 1500 || radius > WGS84.semiMajorMeters + 12000) return;
  return { xMeters, yMeters, zMeters };
}

export function normalizeShelter(saved) {
  if (!saved || !Number.isInteger(saved.seed) || saved.seed < 0 || saved.seed > 0xffffffff) return undefined;
  const changes = new Map();
  for (const change of Array.isArray(saved.changes) ? saved.changes.slice(0, MAX_CHANGES) : []) {
    if (!validRoom(change?.room) || !validItem(change.item)) continue;
    const position = positionValid(change.position) && change.position;
    if (!position && change.searched !== true && change.removed !== true && change.restored !== true) continue;
    const room=persistentKey(change.room);
    changes.set(changeKey(room, change.item), { room, item: change.item,
      ...(change.restored === true && change.removed !== true ? { restored: true } : {}),
      ...(change.searched === true ? { searched: true } : {}), ...(change.removed === true ? { removed: true } : {}),
      ...(position ? { position: [...position],...(Number.isFinite(change.yaw)&&Math.abs(change.yaw)<=Math.PI?{yaw:change.yaw}:{}) } : {}) });
  }
  const carried = saved.carried;
  const refuge = validRoom(saved.refuge) ? persistentKey(saved.refuge) : undefined;
  const refugeEcef = refuge && campPosition(saved.refugeEcef);
  const flashlights = new Map();
  for (const placed of Array.isArray(saved.flashlights) ? saved.flashlights.slice(0, MAX_CHANGES) : []) {
    if (validRoom(placed?.room) && positionValid(placed.position) && Number.isFinite(placed.yaw) && Math.abs(placed.yaw)<=Math.PI) {
      flashlights.set(persistentKey(placed.room),{room:persistentKey(placed.room),position:[...placed.position],yaw:placed.yaw});
    }
  }
  const alarms=Array.isArray(saved.alarms)?[...new Set(saved.alarms.slice(-128).filter(id=>
    typeof id==='string'&&/^web-mercator\/\d{1,2}\/\d{1,9}\/\d{1,9}:\d{1,10}$/.test(id)))]:[];
  const elapsed = Math.min(7 * 86400, positive(saved.elapsed));
  const oldNight = Number.isFinite(saved.nightSeconds) && saved.nightSeconds >= 1 && saved.nightSeconds <= 3600
    ? saved.nightSeconds : LEGACY_NIGHT_SECONDS;
  const oldCycle = DAY_SECONDS + oldNight;
  const cycles = Math.floor(elapsed / oldCycle);
  const time = Math.min(elapsed - cycles * oldCycle, CYCLE_SECONDS - .001);
  return { seed: saved.seed, elapsed: cycles * CYCLE_SECONDS + time, nightSeconds: NIGHT_SECONDS,
    sheltered: Math.min(NIGHT_SECONDS, positive(saved.sheltered)), complete: saved.complete === true,
    ...([1,2].includes(saved.expedition?.version) ? {expedition:expeditionState(saved.expedition)} : {}),
    ...(alarms.length?{alarms}:{}),
    ...(refuge ? { refuge } : {}),
    ...(refugeEcef ? { refugeEcef } : {}),
    ...(validRoom(carried?.room) && validItem(carried.item) ? { carried: { room: persistentKey(carried.room), item: carried.item } } : {}),
    ...(flashlights.size ? {flashlights:[...flashlights.values()]} : {}),
    changes: Array.from(changes.values()) };
}

export function shelterTime(elapsed) {
  const cycle = Math.floor(elapsed / CYCLE_SECONDS);
  const time = elapsed - cycle * CYCLE_SECONDS;
  const phase = time >= DAY_SECONDS ? 'night' : time >= DAY_SECONDS - 70 ? 'dusk' : 'day';
  return { cycle, time, phase, seconds: Math.max(0, Math.ceil((phase === 'night' ? CYCLE_SECONDS : DAY_SECONDS) - time)) };
}

export function findInHouse(seed, room, item, kind) {
  if (kind === 'crate') return 'wood';
  let hash = (2166136261 ^ seed) >>> 0;
  for (const ch of `${room}/${item}`) hash = Math.imul(hash ^ ch.charCodeAt(0), 16777619) >>> 0;
  hash ^= hash >>> 16;
  hash = Math.imul(hash, 0x85ebca6b);
  hash ^= hash >>> 13;
  const roll = (hash >>> 0) % 100;
  if (roll < 11) return 'wood';
  if (roll < 57) return undefined;
  if (roll < 72) return 'water';
  if (roll < 87) return 'cannedFood';
  if (roll < 95) return 'bandage';
  return roll < 98 ? 'flashlight' : 'bat';
}

export class ShelterMission {
  constructor(saved) {
    const {changes,flashlights=[],...state}=normalizeShelter(saved);
    this.state=state;
    this.changes=new Map(changes.map(change=>[changeKey(change.room,change.item),change]));
    this.flashlights=new Map(flashlights.map(placed=>[placed.room,placed]));
  }

  get(room, item) { return this.changes.get(changeKey(room, item)); }

  updateItem(room, item, patch) {
    const key = changeKey(room, item);
    const saved = this.changes.get(key);
    if (!saved && this.changes.size >= MAX_CHANGES) return false;
    this.changes.set(key, { room, item, ...saved, ...patch });
    return true;
  }

  search(room, item, kind, medicine = false, supply) {
    if (this.get(room, item)?.searched || !this.updateItem(room, item, { searched: true })) return null;
    return { item: supply??(medicine ? 'medicine' : findInHouse(this.state.seed, room, item, kind)) };
  }

  carry(room, item) {
    if (this.state.carried || !this.updateItem(room, item, {})) return false;
    this.state.carried = { room, item };
    return true;
  }

  place(position,yaw) {
    const carried = this.state.carried;
    if (!carried || !positionValid(position) || !this.updateItem(carried.room, carried.item, { position,...(Number.isFinite(yaw)?{yaw}:{}) })) return false;
    delete this.state.carried;
    return true;
  }

  placeFlashlight(room,position,yaw) {
    if (this.flashlights.has(room) || this.flashlights.size>=MAX_CHANGES ||
        !validRoom(room) || !positionValid(position) || !Number.isFinite(yaw) || Math.abs(yaw)>Math.PI) return false;
    this.flashlights.set(room,{room,position,yaw});
    return true;
  }

  choose(room, position) {
    if (this.state.refuge !== room) {
      this.state.sheltered = 0;
      delete this.state.refugeEcef;
    }
    this.state.refuge = room;
    const refugeEcef = campPosition(position);
    if (refugeEcef) this.state.refugeEcef = refugeEcef;
  }

  canPrepareNight(room, safe) {
    return safe && room !== undefined && this.state.refuge === room &&
      !this.state.carried && shelterTime(this.state.elapsed).phase === 'day';
  }

  prepareNight(room, safe, items) {
    if (!this.canPrepareNight(room, safe)) return null;
    if (!(items?.water > 0 && items?.cannedFood > 0)) {
      return { message: 'Il faut une bouteille d’eau et une conserve pour le repas.' };
    }
    const { cycle } = shelterTime(this.state.elapsed);
    this.state.elapsed = cycle * CYCLE_SECONDS + DAY_SECONDS - 8;
    return { spent: ['water', 'cannedFood'], message: 'Repas pris. La nuit tombe dans 8 s.' };
  }

  tick(dt, safe) {
    const step = Math.min(.25, positive(dt));
    const before = shelterTime(this.state.elapsed), elapsed = this.state.elapsed + step;
    const after = shelterTime(elapsed);
    if (before.phase === 'night' && safe) this.state.sheltered += step;
    if (before.cycle !== after.cycle) {
      if (safe && this.state.refuge && this.state.sheltered >= 30) this.state.complete = true;
      this.state.sheltered = 0;
    }
    this.state.elapsed = elapsed;
    return after;
  }

  snapshot() {
    return {...this.state,changes:[...this.changes.values()],
      ...(this.flashlights.size ? {flashlights:[...this.flashlights.values()]} : {})};
  }
}
