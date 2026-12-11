export const DAY_SECONDS = 8 * 60;
export const NIGHT_SECONDS = 105;
export const CYCLE_SECONDS = DAY_SECONDS + NIGHT_SECONDS;
const MAX_CHANGES = 1024;

export const FINDS = Object.freeze({
  water: 'Bouteille d’eau', cannedFood: 'Boîte de conserve', bandage: 'Bandage',
  flashlight: 'Lampe torche', bat: 'Batte de baseball',
});

export function newShelter(seed = Math.floor(Math.random() * 2 ** 32)) {
  return { seed, elapsed: 0, sheltered: 0, complete: false, changes: [] };
}

const validRoom = value => typeof value === 'string' && value.length > 0 && value.length <= 384 && !/[\u0000-\u001f\u007f]/.test(value);
// Indices 24–31 were reserved for the removed authored containers.
const validItem = value => Number.isInteger(value) && value >= 0 && value < 24;
const positionValid = value => Array.isArray(value) && value.length === 3 && value.every(n => Number.isFinite(n) && Math.abs(n) < 2000);
const positive = value => Number.isFinite(value) && value > 0 ? value : 0;
const changeKey = (room, item) => `${room}\u0000${item}`;

export function normalizeShelter(saved) {
  if (!saved || !Number.isInteger(saved.seed) || saved.seed < 0 || saved.seed > 0xffffffff) return undefined;
  const changes = new Map();
  for (const change of Array.isArray(saved.changes) ? saved.changes.slice(0, MAX_CHANGES) : []) {
    if (!validRoom(change?.room) || !validItem(change.item)) continue;
    const position = positionValid(change.position) && change.position;
    if (!position && change.searched !== true && change.removed !== true) continue;
    changes.set(changeKey(change.room, change.item), { room: change.room, item: change.item,
      ...(change.searched === true ? { searched: true } : {}), ...(change.removed === true ? { removed: true } : {}),
      ...(position ? { position: [...position] } : {}) });
  }
  const carried = saved.carried;
  const flashlights = new Map();
  for (const placed of Array.isArray(saved.flashlights) ? saved.flashlights.slice(0, MAX_CHANGES) : []) {
    if (validRoom(placed?.room) && positionValid(placed.position) && Number.isFinite(placed.yaw) && Math.abs(placed.yaw)<=Math.PI) {
      flashlights.set(placed.room,{room:placed.room,position:[...placed.position],yaw:placed.yaw});
    }
  }
  return { seed: saved.seed, elapsed: Math.min(7 * 86400, positive(saved.elapsed)),
    sheltered: Math.min(NIGHT_SECONDS, positive(saved.sheltered)), complete: saved.complete === true,
    ...(validRoom(saved.refuge) ? { refuge: saved.refuge } : {}),
    ...(validRoom(carried?.room) && validItem(carried.item) ? { carried: { room: carried.room, item: carried.item } } : {}),
    ...(flashlights.size ? {flashlights:[...flashlights.values()]} : {}),
    changes: Array.from(changes.values()) };
}

export function shelterTime(elapsed) {
  const cycle = Math.floor(elapsed / CYCLE_SECONDS);
  const time = elapsed - cycle * CYCLE_SECONDS;
  const phase = time >= DAY_SECONDS ? 'night' : time >= DAY_SECONDS - 70 ? 'dusk' : 'day';
  return { cycle, time, phase, seconds: Math.max(0, Math.ceil((phase === 'night' ? CYCLE_SECONDS : DAY_SECONDS) - time)) };
}

export function findInHouse(seed, room, item) {
  let hash = (2166136261 ^ seed) >>> 0;
  for (const ch of `${room}/${item}`) hash = Math.imul(hash ^ ch.charCodeAt(0), 16777619) >>> 0;
  hash ^= hash >>> 16;
  hash = Math.imul(hash, 0x85ebca6b);
  hash ^= hash >>> 13;
  const roll = (hash >>> 0) % 100;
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

  search(room, item) {
    if (this.get(room, item)?.searched || !this.updateItem(room, item, { searched: true })) return null;
    return { item: findInHouse(this.state.seed, room, item) };
  }

  carry(room, item) {
    if (this.state.carried || !this.updateItem(room, item, {})) return false;
    this.state.carried = { room, item };
    return true;
  }

  place(position) {
    const carried = this.state.carried;
    if (!carried || !positionValid(position) || !this.updateItem(carried.room, carried.item, { position })) return false;
    delete this.state.carried;
    return true;
  }

  placeFlashlight(room,position,yaw) {
    if (this.flashlights.has(room) || this.flashlights.size>=MAX_CHANGES ||
        !validRoom(room) || !positionValid(position) || !Number.isFinite(yaw) || Math.abs(yaw)>Math.PI) return false;
    this.flashlights.set(room,{room,position,yaw});
    return true;
  }

  choose(room) {
    if (this.state.refuge !== room) this.state.sheltered = 0;
    this.state.refuge = room;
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
