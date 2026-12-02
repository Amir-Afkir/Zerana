import { normalizeInventory } from './inventory.mjs';

const SLOT = 'zerana.save';
const VERSION = 1;
const MAX_MERCATOR_LATITUDE = 85.0511287798066;
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f]/;

export const MAX_PLAYER_NAME_LENGTH = 40;
export const MAX_PLAYER_HEALTH = 100;

function limitedText(value, maxLength) {
  if (typeof value !== 'string' || CONTROL_CHARACTERS.test(value)) return null;
  const trimmed = value.trim();
  return trimmed && trimmed.length <= maxLength ? trimmed : null;
}

export function validatePlayerName(value) {
  return limitedText(value, MAX_PLAYER_NAME_LENGTH);
}

function inRange(value, min, max) {
  return Number.isFinite(value) && value >= min && value <= max;
}

function makeRecord(save) {
  const name = validatePlayerName(save?.name);
  const homeQuery = limitedText(save?.homeQuery, 256);
  const checkpoint = save?.checkpoint;
  if (!name || !homeQuery || !checkpoint) return null;

  const { longitude, latitude, heading, pitch, source } = checkpoint;
  if (!inRange(longitude, -180, 180) || !inRange(latitude, -MAX_MERCATOR_LATITUDE, MAX_MERCATOR_LATITUDE) ||
      !inRange(heading, -Math.PI, Math.PI) || !inRange(pitch, -1.45, 1.2) ||
      !['mapbox', 'district'].includes(source)) return null;

  const health = inRange(save.health, 0, MAX_PLAYER_HEALTH) ? Math.round(save.health) : MAX_PLAYER_HEALTH;
  return { version: VERSION, introComplete: true, name, homeQuery, health,
    inventory: normalizeInventory(save.inventory),
    checkpoint: { longitude, latitude, heading, pitch, source } };
}

export function loadSave(storage) {
  try {
    const raw = (storage ?? globalThis.localStorage).getItem(SLOT);
    if (!raw) return null;
    const record = JSON.parse(raw);
    if (record?.version !== VERSION || record.introComplete !== true) return null;
    return makeRecord(record);
  } catch {
    return null;
  }
}

export function writeSave(save, storage) {
  try {
    const record = makeRecord(save);
    if (!record) return false;
    (storage ?? globalThis.localStorage).setItem(SLOT, JSON.stringify(record));
    return true;
  } catch {
    return false;
  }
}
