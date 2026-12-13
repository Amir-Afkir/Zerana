const coreActions = [
  ['forward', 'Avancer', ['KeyZ', 'KeyW', 'ArrowUp']],
  ['back', 'Reculer', ['KeyS', 'ArrowDown']],
  ['left', 'Aller à gauche', ['KeyQ', 'KeyA', 'ArrowLeft']],
  ['right', 'Aller à droite', ['KeyD', 'ArrowRight']],
  ['sprint', 'Courir', ['ShiftLeft', 'ShiftRight']],
  ['jump', 'Sauter', ['Space']],
  ['pause', 'Pause', ['Escape']],
];
const extraActions = [
  ['quickSelect', 'Roue rapide', ['KeyX']],
  ['inventory', 'Sac', ['KeyB']],
  ['strike', 'Attaquer', ['KeyF']],
  ['equipBat', 'Batte de baseball', ['Digit1']],
  ['equipPulse', 'Pistolet à impulsions', ['Digit2']],
  ['interact', 'Interagir (portes, véhicules, objets)', ['KeyE']],
  ['reinforce', 'Renforcer ou réparer une porte', ['KeyR']],
  ['camera', 'Changer de vue', ['KeyC']],
  ['crouch','S’accroupir ou se relever',['KeyV']],
  ['rotateProp','Tourner le meuble porté',['KeyG']],
  ['salvageProp','Démonter le meuble porté',['KeyT']],
];
export const actions = [...coreActions, ...extraActions];

export const movementActions = ['forward', 'back', 'left', 'right'];
export const defaultBindings = Object.fromEntries(actions.map(([id, , codes]) => [id, codes]));
const slot = 'zerana.controls';
const names = { ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→',
  ShiftLeft: 'Maj gauche', ShiftRight: 'Maj droite', Space: 'Espace', Escape: 'Échap' };

export const keyName = code => names[code] ?? code.replace(/^(Key|Digit|Numpad)/, '');
export const canBind = code => /^(Key[A-Z]|Digit[0-9]|Numpad[0-9]|Arrow(Up|Down|Left|Right)|Shift(Left|Right)|Space)$/.test(code);

export function resolveBindings(overrides) {
  const bindings = Object.fromEntries(actions.map(([id, , codes]) => [id, overrides[id] ? [overrides[id].code] : codes]));
  // Keep old custom bindings when a newly added action would claim their key.
  const occupied = new Set(coreActions.flatMap(([id]) => bindings[id]));
  for (const [id] of extraActions) if (overrides[id]) occupied.add(overrides[id].code);
  for (const [id, , [preferred]] of extraActions) {
    if (overrides[id]) continue;
    const code = [preferred, 'KeyV', 'KeyN', 'KeyH', 'KeyM', 'KeyG', 'KeyC', 'KeyR', 'KeyT', 'KeyJ', 'KeyP',
      ...Array.from('ABCDEFGHIJKLMNOPQRSTUVWXYZ',letter=>`Key${letter}`)]
      .find(key => !occupied.has(key));
    bindings[id] = [code];
    occupied.add(code);
  }
  return bindings;
}

export function conflictingAction(overrides, action, code) {
  const bindings = resolveBindings(overrides);
  return actions.find(([id]) => id !== action && bindings[id].includes(code));
}

export function loadControls(storage) {
  try {
    const saved = JSON.parse((storage ?? globalThis.localStorage).getItem(slot));
    const overrides = {};
    for (const [id] of actions) {
      const { code, label } = saved?.[id] ?? {};
      if (typeof code === 'string' && canBind(code)) {
        overrides[id] = { code, label: typeof label === 'string' && label.length === 1 ? label : keyName(code) };
      }
    }
    return actions.some(([id]) => overrides[id] && conflictingAction(overrides, id, overrides[id].code)) ? {} : overrides;
  } catch {
    return {};
  }
}

export function saveControls(overrides, storage) {
  try {
    (storage ?? globalThis.localStorage).setItem(slot, JSON.stringify(overrides));
    return true;
  } catch {
    return false;
  }
}
