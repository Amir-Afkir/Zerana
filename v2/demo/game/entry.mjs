import './game.css';
import { AddressSearch } from '../address/search.mjs';
import { renderAttribution } from '../attribution.mjs';
import { isPublicMapboxToken } from '../site-token.mjs';
import { actions, canBind, conflictingAction, keyName, loadControls, resolveBindings, saveControls } from '../runtime/controls.mjs';
import { IntroAmbience } from './ambience.mjs';
import { IntroArt } from './art.mjs';
import { directionSlot, InventoryView, normalizeInventory } from './inventory.mjs';
import { Minimap } from './minimap.mjs';
import { ARRIVAL, INTRO } from './story.mjs';
import { loadSave, MAX_PLAYER_HEALTH, MAX_PLAYER_NAME_LENGTH, validatePlayerName, writeSave } from './save.mjs';

const $ = id => document.getElementById(id);
const params = new URLSearchParams(location.search);
// Keep the laboratory and the existing diagnostic links available.
const labOptions = ['source', 'view', 'place', 'lon', 'lat', 'side', 'level', 'hydro', 'water', 'engineering', 'profile', 'scenery', 'bridge', 'bridge-open', 'environment', 'time', 'imagery'];
const lab = ['manual', 'auto'].includes(params.get('lab')) || labOptions.some(key => params.has(key));
const layout = $('world-layout');

if (lab) {
  document.body.dataset.mode = 'lab';
  layout.hidden = false;
  void import('../main.mjs');
} else {
  document.body.dataset.mode = 'game';
  startGame();
}

function startGame() {
  const game = $('game');
  const art = new IntroArt($('game-cinema'), $('game-art'), $('game-still'));
  const menu = $('game-menu');
  const dialogue = $('game-dialogue');
  const hud = $('game-hud');
  const minimap = new Minimap($('game-minimap'), $('game-minimap-status'));
  const handoffFrame = $('game-handoff');
  const modal = $('game-modal');
  const bag = $('game-bag');
  const wheelToggle = $('game-wheel-toggle');
  const bagToggle = $('game-bag-toggle');
  const inventory = new InventoryView({
    wheel: $('game-wheel'), title: $('game-wheel-title'), toggle: wheelToggle,
    activeIcon: $('game-equipped-icon'), activeName: $('game-equipped-name'), activeDetail: $('game-equipped-detail'),
    count: $('game-equipped-count'), list: $('game-bag-items'),
    status: $('game-inventory-status'), onEquip: equipItem,
  });
  const controls = $('game-controls-settings');
  const bindingStatus = $('game-binding-status');
  const bindingButtons = new Map();
  const bindingHint = 'Choisis une action pour modifier sa touche.';
  let overrides = loadControls(), bindings, pendingBinding;
  for (const [id, label] of actions) {
    const row = document.createElement('div');
    const title = document.createElement('span');
    title.textContent = label;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'game-secondary';
    button.addEventListener('click', () => {
      pendingBinding = id;
      bindingStatus.textContent = 'Appuie sur une touche. Échap pour annuler.';
      renderBindings();
    });
    row.append(title, button);
    $('game-binding-list').append(row);
    bindingButtons.set(id, button);
  }
  renderBindings();
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const ambience = new IntroAmbience();
  const nameInput = $('game-name');
  const addressInput = $('game-address');
  const nameIndex = INTRO.findIndex(beat => beat.action === 'name');
  const addressIndex = INTRO.findIndex(beat => beat.action === 'address');
  const token = String(import.meta.env.VITE_MAPBOX_API_KEY || '').trim();
  const offline = { source: 'district', longitude: 1.949214, latitude: 47.932406 };
  let state, scene, track, timer, deadline, worldModule, runtime, preparation, nextAction, modalAction, modalOtherAction;
  let ambienceScene, handoffTimer, wheelInput;
  let skipIntro = false;
  let remaining = null;
  let beat = 0, attempt = 0, name = '', homeQuery = '', destination, candidate, record;
  const activeBeat = () => (state === 'arrival' ? ARRIVAL : INTRO)[beat];

  const search = new AddressSearch({
    form: $('game-address-form'), input: addressInput, submit: $('game-address-send'),
    status: $('game-address-status'), results: $('game-address-results'),
    getToken: () => token, autoSuggest: isPublicMapboxToken(token),
    onSelect: (result, query) => {
      candidate = { query, point: { ...result, ...result.arrival, source: 'mapbox' } };
      $('game-confirm-address').hidden = false;
      $('game-confirm-address').focus();
    },
  });

  function startBeatTimer() {
    if (remaining === null || document.hidden) return;
    deadline = performance.now() + remaining;
    timer = setTimeout(() => {
      timer = undefined;
      remaining = null;
      advance();
    }, remaining);
  }

  function syncAmbience() {
    const audible = $('game-sound').checked && !document.hidden ? track : null;
    if (audible !== ambienceScene) {
      ambienceScene = audible;
      ambience.scene(audible);
    }
  }

  function show(nextState, nextScene, nextTrack) {
    if (nextState !== 'playing') {
      closeWheel(false, false);
      if (bag.open) bag.close();
    }
    clearTimeout(timer);
    timer = undefined;
    remaining = null;
    state = nextState;
    const sceneChanged = scene !== nextScene;
    scene = nextScene;
    track = nextTrack ?? (state === 'playing' ? 'outdoors' : null);
    game.dataset.state = state;
    menu.hidden = state !== 'menu';
    dialogue.hidden = !['intro', 'arrival', 'loading', 'error'].includes(state);
    hud.hidden = state !== 'playing';
    $('game-loading-progress').hidden = state !== 'loading';
    clearTimeout(handoffTimer);
    handoffFrame.hidden = true;
    delete handoffFrame.dataset.transition;
    $('game-intro-skip').hidden = true;
    layout.inert = state !== 'playing';
    $('game-name-form').hidden = true;
    $('game-address-step').hidden = true;
    $('game-shot-description').textContent = '';
    $('game-next').hidden = true;
    $('game-back').textContent = ['intro', 'arrival'].includes(state) ? 'Quitter l’intro' : 'Menu principal';
    if (sceneChanged) art.show(scene);
    syncAmbience();
  }

  function showMenu() {
    ++attempt;
    preparation = undefined;
    runtime?.cancelGameLoad();
    runtime?.setGameControls(false);
    runtime?.suspendGameWorld();
    if (modal.open) modal.close();
    layout.hidden = true;
    search.clear({ resetInput: true });
    show('menu');
    const continueButton = $('game-continue');
    const canContinue = Boolean(loadSave());
    continueButton.disabled = continueButton.hidden = !canContinue;
    (canContinue ? continueButton : $('game-new')).focus();
  }

  function setLine(speaker, line = '', kind = speaker ? 'speech' : 'narration') {
    $('game-speaker').textContent = speaker || '';
    $('game-speaker').hidden = !speaker;
    $('game-line').textContent = line.replaceAll('{name}', () => name);
    const caption = $('game-caption');
    caption.dataset.kind = kind;
    caption.hidden = !line;
  }

  function nextButton(label, action) {
    nextAction = action;
    $('game-next').textContent = label;
    $('game-next').dataset.action = 'advance';
    $('game-next').hidden = false;
  }

  function renderBeat(nextState) {
    const beats = nextState === 'arrival' ? ARRIVAL : INTRO;
    const item = beats[beat];
    show(nextState, item.scene, item.ambience);
    dialogue.dataset.beat = `${nextState}-${beat}`;
    setLine(item.speaker, item.text, item.kind);
    $('game-shot-description').textContent = item.description || '';
    if (item.cue && $('game-sound').checked && !document.hidden) ambience.cue(item.cue);
    art.preload(beats.slice(beat + 1).find(next => next.scene !== item.scene)?.scene);
    if (item.action === 'address' || item.scene === 'van-contact') art.preload(ARRIVAL[0].scene);
    if (item.action === 'name') {
      $('game-name-form').hidden = false;
      nameInput.focus();
      return;
    }
    if (item.action === 'address') {
      $('game-address-step').hidden = false;
      $('game-confirm-address').hidden = !candidate;
      if (!isPublicMapboxToken(token)) search.message('Recherche d’adresse indisponible. Jouez à Semoy hors ligne.');
      addressInput.focus();
      return;
    }
    $('game-intro-skip').hidden = nextState !== 'intro';
    const automatic = $('game-auto').checked && !item.hold && Number.isFinite(item.duration);
    nextButton(item.button || (automatic ? 'Suivant' : 'Continuer'), advance);
    $('game-next').dataset.action = item.hold ? 'story' : 'advance';
    $('game-next').focus({ preventScroll: true });
    if (automatic) {
      const currentBeat = beat;
      const revision = attempt;
      void Promise.resolve(art.preload(item.scene)?.ready).then(() => {
        if (state !== nextState || beat !== currentBeat || attempt !== revision) return;
        remaining = item.duration;
        startBeatTimer();
      });
    }
  }

  function advance() {
    if (!['intro', 'arrival'].includes(state)) return;
    const next = beat + 1;
    const beats = state === 'arrival' ? ARRIVAL : INTRO;
    if (next < beats.length) {
      beat = next;
      renderBeat(state);
    } else if (state === 'arrival') {
      handOff(true);
    } else {
      void loadWorld(destination, false);
    }
  }

  function begin() {
    modal.close();
    if ($('game-sound').checked) ambience.unlock();
    runtime?.suspendGameWorld();
    skipIntro = false;
    name = homeQuery = '';
    destination = candidate = record = undefined;
    beat = 0;
    nameInput.value = '';
    $('game-name-error').hidden = true;
    search.clear({ resetInput: true });
    renderBeat('intro');
  }

  function prepareWorld(point) {
    const revision = ++attempt;
    layout.hidden = false;
    const outcome = (async () => {
      worldModule ??= import('../main.mjs');
      runtime = await worldModule;
      if (revision !== attempt) return;
      await runtime.loadGameWorld(point);
      if (revision !== attempt) return;
      return runtime.waitForGameView({ timeoutMs: 4800 });
    })().then(view => ({ view }), error => ({ error }));
    return { revision, outcome };
  }

  async function loadWorld(point, continuing) {
    const pending = preparation ?? prepareWorld(point);
    preparation = undefined;
    show('loading', continuing ? undefined : ARRIVAL[0].scene, continuing ? null : 'arrival');
    setLine('', 'Chargement des environs…');
    $('game-back').textContent = 'Annuler';
    let { view, error } = await pending.outcome;
    if (pending.revision !== attempt) return;
    if (view?.timedOut) {
      ({ view, error } = await runtime.waitForGameView({ timeoutMs: 2200 })
        .then(view => ({ view }), error => ({ error })));
      if (pending.revision !== attempt) return;
    }
    if (!error && !view?.playable) error = new Error('Le quartier n’est pas encore accessible. Réessayez.');
    if (error) {
      show('error', continuing ? undefined : ARRIVAL[0].scene);
      setLine('', runtime ? error.message : 'Le moteur de jeu n’a pas pu être chargé.');
      nextButton('Réessayer', () => void loadWorld(point, continuing));
      if (!continuing) $('game-back').textContent = 'Modifier le lieu';
      $('game-next').focus();
    } else if (continuing) {
      handOff(false);
    } else {
      record = { name, homeQuery, health: MAX_PLAYER_HEALTH, inventory: normalizeInventory() };
      if (skipIntro) handOff(false);
      else {
        beat = 0;
        renderBeat('arrival');
      }
    }
  }

  function handOff(openDoor) {
    play(openDoor && !reducedMotion.matches);
    if (openDoor && ambienceScene) ambience.cue('door');
  }

  function save() {
    if (!record) return;
    record.checkpoint = runtime?.gameCheckpoint() ?? record.checkpoint;
    if (!record.checkpoint) return;
    const saved = writeSave(record);
    const label = $('game-save-status');
    label.hidden = saved;
    if (!saved) label.textContent = 'Sauvegarde locale indisponible.';
  }

  function play(openingDoor = false) {
    inventory.render(record.inventory);
    const health = $('game-health');
    const healthPercent = record.health / MAX_PLAYER_HEALTH * 100;
    health.setAttribute('aria-valuenow', String(record.health));
    health.setAttribute('aria-valuemax', String(MAX_PLAYER_HEALTH));
    health.style.setProperty('--health-percent', `${healthPercent}%`);
    health.toggleAttribute('data-critical', healthPercent <= 25);
    show('playing');
    if (openingDoor) {
      handoffFrame.dataset.transition = 'door';
      handoffFrame.hidden = false;
      handoffTimer = setTimeout(() => {
        handoffFrame.hidden = true;
        delete handoffFrame.dataset.transition;
      }, 520);
    }
    runtime.setGameBindings(bindings);
    runtime.setGameControls(true);
    updateMinimap();
    save();
  }

  function updateMinimap() {
    if (state === 'playing' && !document.hidden) minimap.draw(runtime.gameMapView());
  }

  function equipItem(id) {
    if (inventory.equip(id)) save();
  }

  function openWheel(input) {
    if (state !== 'playing' || bag.open || wheelInput) return;
    wheelInput = input;
    runtime.setGameControls(false);
    inventory.setOpen(true);
    if (input === 'pointer') inventory.sectors.get(inventory.selected)?.focus();
  }

  function closeWheel(equip, resume = true) {
    if (!wheelInput) return;
    if (equip) equipItem(inventory.selected);
    wheelInput = undefined;
    inventory.setOpen(false);
    if (resume) runtime.setGameControls(true);
  }

  function openBag() {
    closeWheel(false, false);
    runtime.setGameControls(false);
    bag.showModal();
  }

  function showModal(title, { description, primary = 'Retour', action = () => modal.close(), secondary, other, settings, credits } = {}) {
    pendingBinding = undefined;
    modal.dataset.pauseView = state === 'paused' ? (settings ? 'settings' : 'menu') : '';
    controls.hidden = !settings;
    $('game-credits').hidden = !credits;
    $('game-pause-settings').hidden = state !== 'paused' || Boolean(settings);
    bindingStatus.textContent = bindingHint;
    renderBindings();
    $('game-modal-title').textContent = title;
    $('game-modal-description').textContent = description || '';
    $('game-modal-description').hidden = !description;
    $('game-auto-label').hidden = !settings;
    $('game-sound-label').hidden = !settings;
    $('game-modal-primary').textContent = primary;
    $('game-modal-secondary').textContent = secondary || '';
    $('game-modal-secondary').hidden = !secondary;
    modalAction = action;
    modalOtherAction = other;
    if (modal.open) $('game-modal-primary').focus();
    else modal.showModal();
  }

  function renderBindings() {
    bindings = resolveBindings(overrides);
    for (const [id, key, button] of [
      ['pause', 'game-pause-key', $('game-pause')],
      ['quickSelect', 'game-wheel-key', wheelToggle],
      ['inventory', 'game-bag-key', bagToggle],
    ]) {
      const code = bindings[id][0];
      const label = overrides[id]?.label ?? keyName(code);
      $(key).textContent = label;
      const shortcut = code.startsWith('Shift') ? 'Shift' : /^(Arrow|Escape|Space)/.test(code) ? code : label;
      button.setAttribute('aria-keyshortcuts', shortcut);
    }
    for (const [id, label] of actions) {
      const button = bindingButtons.get(id);
      const display = overrides[id]?.label ?? bindings[id].map(keyName).join(' / ');
      button.textContent = pendingBinding === id ? 'En attente…' : display;
      button.setAttribute('aria-label', `${label} · ${button.textContent}`);
      button.toggleAttribute('data-awaiting', pendingBinding === id);
    }
  }

  function updateBindings(next, message) {
    pendingBinding = undefined;
    overrides = next;
    bindingStatus.textContent = saveControls(overrides)
      ? message : 'Réglage appliqué pour cette session. Sauvegarde locale indisponible.';
    renderBindings();
  }

  function pause() {
    save();
    runtime.setGameControls(false);
    show('paused');
    pauseMenu();
  }

  function pauseMenu() {
    showModal('Pause', { primary: 'Reprendre', action: resume, secondary: 'Menu principal', other: showMenu });
  }

  function openSettings() {
    showModal('Paramètres', { settings: true, action: state === 'paused' ? pauseMenu : () => modal.close() });
  }

  function resume() {
    modal.close();
    play();
  }

  function setDestination(point, query) {
    if (state !== 'intro' || activeBeat()?.action !== 'address') return;
    destination = point;
    homeQuery = query;
    preparation = prepareWorld(point);
    if (skipIntro) void loadWorld(destination, false);
    else advance();
  }

  $('game-new').addEventListener('click', () => {
    if (loadSave()) showModal('Nouvelle partie', {
      description: 'La partie actuelle sera remplacée lorsque la nouvelle partie commencera.',
      primary: 'Nouvelle partie', action: begin, secondary: 'Annuler', other: () => modal.close(),
    });
    else begin();
  });
  $('game-continue').addEventListener('click', () => {
    record = loadSave();
    if (record) {
      if ($('game-sound').checked) ambience.unlock();
      void loadWorld(record.checkpoint, true);
    }
    else showMenu();
  });
  $('game-settings').addEventListener('click', openSettings);
  $('game-open-credits').addEventListener('click', () => {
    const target = $('game-provider-credits');
    const current = $('provider-attribution');
    if (current.childNodes.length) {
      target.replaceChildren(...Array.from(current.childNodes, node => node.cloneNode(true)));
    } else {
      renderAttribution(target, []);
    }
    showModal('Crédits', { credits: true });
  });
  $('game-pause-settings').addEventListener('click', openSettings);
  $('game-bindings-reset').addEventListener('click', () => updateBindings({}, 'Commandes par défaut rétablies.'));
  $('game-modal-primary').addEventListener('click', () => modalAction());
  $('game-modal-secondary').addEventListener('click', () => modalOtherAction?.());
  modal.addEventListener('cancel', event => {
    if (state !== 'paused') return;
    event.preventDefault();
    if (controls.hidden) resume();
    else pauseMenu();
  });
  modal.addEventListener('close', () => { pendingBinding = undefined; });
  $('game-next').addEventListener('click', () => nextAction());
  $('game-intro-skip').addEventListener('click', () => {
    if (state !== 'intro') return;
    skipIntro = true;
    if (destination) void loadWorld(destination, false);
    else {
      beat = name ? addressIndex : nameIndex;
      renderBeat('intro');
    }
  });
  $('game-back').addEventListener('click', () => {
    if (state === 'error' && !record) {
      runtime?.suspendGameWorld();
      layout.hidden = true;
      destination = undefined;
      skipIntro = false;
      beat = addressIndex;
      renderBeat('intro');
    } else showMenu();
  });
  nameInput.maxLength = MAX_PLAYER_NAME_LENGTH;
  $('game-name-form').addEventListener('submit', event => {
    event.preventDefault();
    if (state !== 'intro' || activeBeat().action !== 'name') return;
    name = validatePlayerName(nameInput.value);
    $('game-name-error').hidden = Boolean(name);
    if (name) advance();
    else $('game-name-error').textContent = 'Entrez un prénom valide.';
  });
  addressInput.addEventListener('input', () => {
    candidate = undefined;
    $('game-confirm-address').hidden = true;
  });
  $('game-confirm-address').addEventListener('click', () => {
    if (!candidate || state !== 'intro' || activeBeat().action !== 'address') return;
    setDestination(candidate.point, candidate.query);
  });
  $('game-offline').addEventListener('click', () => setDestination(offline, 'Semoy'));
  $('game-pause').addEventListener('click', pause);
  wheelToggle.addEventListener('click', () => wheelInput ? closeWheel(false) : openWheel('pointer'));
  bagToggle.addEventListener('click', openBag);
  bag.addEventListener('close', () => {
    if (state === 'playing' && !bag.open && !wheelInput) runtime.setGameControls(true);
  });
  for (const [id, button] of inventory.sectors) {
    button.addEventListener('pointermove', () => inventory.select(id));
    button.addEventListener('focus', () => inventory.select(id));
    button.addEventListener('click', () => {
      if (button.getAttribute('aria-disabled') === 'true') return;
      inventory.select(id);
      closeWheel(true);
    });
  }
  const directions = { ArrowUp: 'weapon', ArrowRight: 'aid', ArrowDown: 'tool', ArrowLeft: 'radio' };
  menu.addEventListener('keydown', event => {
    if (state !== 'menu' || modal.open || !['ArrowUp', 'ArrowDown'].includes(event.key)) return;
    const actions = [...menu.querySelectorAll('button:not([disabled]):not([hidden])')];
    const index = actions.indexOf(document.activeElement);
    const direction = event.key === 'ArrowUp' ? -1 : 1;
    event.preventDefault();
    actions[(index + direction + actions.length) % actions.length].focus();
  });
  window.addEventListener('keydown', event => {
    if (modal.open && !controls.hidden && pendingBinding && event.key !== 'Tab') {
      event.stopImmediatePropagation();
      event.preventDefault();
      if (event.repeat) return;
      if (event.code === 'Escape') {
        pendingBinding = undefined;
        bindingStatus.textContent = bindingHint;
        renderBindings();
      } else if (event.ctrlKey || event.metaKey || event.altKey || !canBind(event.code)) {
        bindingStatus.textContent = 'Choisis une lettre, un chiffre, une flèche, Maj ou Espace.';
      } else {
        const conflict = conflictingAction(overrides, pendingBinding, event.code);
        if (conflict) {
          bindingStatus.textContent = `Touche déjà utilisée pour « ${conflict[1]} ».`;
          return;
        }
        const label = event.key.length === 1 && event.code !== 'Space' ? event.key.toUpperCase() : keyName(event.code);
        updateBindings({ ...overrides, [pendingBinding]: { code: event.code, label } }, 'Commande enregistrée.');
      }
      return;
    }
    if (state !== 'playing' || event.ctrlKey || event.metaKey || event.altKey) return;
    if (bag.open) {
      if (!bindings.inventory.includes(event.code) && !bindings.pause.includes(event.code)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (!event.repeat) bag.close();
      return;
    }
    if (wheelInput) {
      if (event.code === 'Tab') return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.code === 'Escape' || bindings.pause.includes(event.code)) closeWheel(false);
      else if (event.code === 'Enter') closeWheel(true);
      else if (directions[event.code] && event.code !== wheelInput) inventory.select(directions[event.code]);
      return;
    }
    const action = ['pause', 'quickSelect', 'inventory'].find(id => bindings[id].includes(event.code));
    if (!action) return;
    event.stopImmediatePropagation();
    event.preventDefault();
    if (event.repeat) return;
    if (action === 'pause') pause();
    else if (action === 'inventory') openBag();
    else openWheel(event.code);
  }, { capture: true });
  window.addEventListener('keyup', event => {
    if (event.code !== wheelInput) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    closeWheel(true);
  }, { capture: true });
  window.addEventListener('blur', () => closeWheel(false, false));
  window.addEventListener('focus', () => {
    if (state === 'playing' && !bag.open && !wheelInput) runtime.setGameControls(true);
  });
  window.addEventListener('resize', () => art.resize());
  setInterval(updateMinimap, 125);
  setInterval(() => { if (state === 'playing') save(); }, 6000);
  // Capture before the world's teardown on pagehide.
  window.addEventListener('pagehide', () => { if (state === 'playing') save(); }, { capture: true });
  document.addEventListener('visibilitychange', () => {
    syncAmbience();
    if (document.hidden) {
      closeWheel(false, false);
      if (state === 'playing') save();
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
        remaining = Math.max(0, deadline - performance.now());
      }
    } else {
      if (state === 'playing' && !bag.open) runtime.setGameControls(true);
      startBeatTimer();
    }
  });
  const providerContinue = $('continue-mapbox');
  const continueButton = $('game-provider-continue');
  new MutationObserver(() => { continueButton.hidden = providerContinue.hidden; }).observe(providerContinue, { attributeFilter: ['hidden'] });
  continueButton.addEventListener('click', () => providerContinue.click());

  let gamepadFrame, padIndex, bumperHeld = false;
  function readGamepad() {
    const pad = Array.from(navigator.getGamepads()).find(pad => pad?.mapping === 'standard');
    if (pad?.index !== padIndex && wheelInput === 'gamepad') closeWheel(false);
    padIndex = pad?.index;
    const held = Boolean(pad?.buttons[4]?.pressed);
    if (held && !bumperHeld && document.hasFocus()) openWheel('gamepad');
    if (wheelInput === 'gamepad') {
      if (!held) closeWheel(true);
      else {
        const selected = directionSlot(pad.axes[2] ?? 0, pad.axes[3] ?? 0);
        if (selected) inventory.select(selected);
      }
    }
    bumperHeld = held;
    gamepadFrame = pad ? requestAnimationFrame(readGamepad) : undefined;
  }
  if (navigator.getGamepads) {
    window.addEventListener('gamepadconnected', () => {
      if (gamepadFrame === undefined) readGamepad();
    });
  }
  game.hidden = false;
  showMenu();
}
