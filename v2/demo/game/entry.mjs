import './game.css';
import { alarmStress, begin as beginCraft, complete, live, loadKg, needs, thirstAfter, workTick } from './fieldwork.mjs';
import { damageSummary, radioBrief } from './expedition.mjs';
import { renderExpedition } from './expedition-view.mjs';
import { AddressSearch } from '../address/search.mjs';
import { renderAttribution } from '../attribution.mjs';
import { isPublicMapboxToken } from '../site-token.mjs';
import { actions, canBind, conflictingAction, keyName, loadControls, movementActions, resolveBindings, saveControls } from '../runtime/controls.mjs';
import { IntroAmbience } from './ambience.mjs';
import { IntroArt } from './art.mjs';
import { directionSlot, InventoryView, normalizeInventory, SUPPLIES } from './inventory.mjs';
import { INFECTION_SECONDS, tickInfection } from './infection.mjs';
import { Minimap } from './minimap.mjs';
import { gameMouse } from './mouse.mjs';
import { ARRIVAL, INTRO } from './story.mjs';
import { loadSave, MAX_PLAYER_HEALTH, MAX_PLAYER_NAME_LENGTH, validatePlayerName, writeSave } from './save.mjs';
import { newShelter } from './shelter-state.mjs';
import { radiancePreference, saveRadiancePreference } from '../render/radiance/preference.mjs';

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
  // A shareable test route has its own save slot, even on defeat or pagehide.
  const demos=new Map([
    ['district',['dans le quartier fictif','Quartier fictif · sans données géographiques',1.94936459668,47.93244654,Math.PI/2]],
    ['flatiron',['au Flatiron','Flatiron · Manhattan',-73.990065,40.740898,.51]],
    ['semoy',['à Semoy','Semoy · Place',1.94944,47.932017,.6]],
    ['royale',['rue Royale','Orléans · Rue Royale',1.904086,47.89911,-.10]],
  ]);
  const slot=params.get('demo');
  const route=demos.get(slot);
  const localDistrict=slot==='district';
  const saveSlot=route?{
    getItem:key=>localStorage.getItem(key+'.'+slot),
    setItem:(key,value)=>localStorage.setItem(key+'.'+slot,value),
  }:undefined;
  const readGame=()=>loadSave(saveSlot);
  const writeGame=record=>writeSave(record,saveSlot);
  const game = $('game');
  const art = new IntroArt($('game-cinema'), $('game-art'), $('game-still'));
  const menu = $('game-menu');
  const dialogue = $('game-dialogue');
  const hud = $('game-hud');
  const viewport = $('viewport');
  const mouse = gameMouse(viewport, $('game-mouse-hint'), pause);
  const sensitivity = $('game-sensitivity');
  const sensitivityValue = $('game-sensitivity-value');
  try {
    const saved = Number(localStorage.getItem('zerana.mouseSensitivity'));
    if (saved >= 25 && saved <= 200) sensitivity.value = saved;
  } catch { /* Local preferences are optional. */ }
  sensitivityValue.value = sensitivity.value + ' %';
  sensitivity.addEventListener('input', () => {
    sensitivityValue.value = sensitivity.value + ' %';
    try { localStorage.setItem('zerana.mouseSensitivity', sensitivity.value); }
    catch { bindingStatus.textContent = 'Sensibilité appliquée pour cette session.'; }
  });
  const minimap = new Minimap($('game-minimap'), $('game-minimap-status'));
  const handoffFrame = $('game-handoff');
  const modal = $('game-modal');
  const bag = $('game-bag');
  const wheelToggle = $('game-wheel-toggle');
  const bagToggle = $('game-bag-toggle');
  const strikeButton = $('game-strike');
  const doorButton = $('game-door');
  const reinforceButton = $('game-reinforce');
  const speedometer = $('game-driving-speed');
  const brakeButton = $('game-touch-jump');
  const combatStatus = $('game-combat-status');
  const shelterCard = $('game-shelter');
  const infectionCard = $('game-infection');
  const infectionClock = $('game-infection-clock');
  const infectionHint = $('game-infection-hint');
  const inventory = new InventoryView({
    wheel: $('game-wheel'), title: $('game-wheel-title'), toggle: wheelToggle,
    activeIcon: $('game-equipped-icon'), activeName: $('game-equipped-name'), activeDetail: $('game-equipped-detail'),
    count: $('game-equipped-count'), list: $('game-bag-items'),
    status: $('game-inventory-status'), onEquip: equipItem, onConsume: consumeSupply,
  });
  const controls = $('game-controls-settings');
  const radianceToggle = $('game-gi');
  radianceToggle.checked = radiancePreference(params);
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
  let state, scene, track, timer, deadline, worldModule, runtime, preparation, nextAction, modalAction, modalOtherAction;
  let lastDoorHitSound = -Infinity;
  let ambienceScene, handoffTimer, loadingHintTimer, wheelInput, combatTimer;
  let work, protectedRoom=false;
  let doorAction, reinforcement, shelterAction, shelterActionAfterDoor, previousPhase, previousShelterRoom, completedFirstNight;
  let skipIntro = false, quickDemo = false;
  let remaining = null;
  let beat = 0, attempt = 0, name = '', homeQuery = '', destination, candidate, record;
  const activeBeat = () => (state === 'arrival' ? ARRIVAL : INTRO)[beat];

  const search = new AddressSearch({
    form: $('game-address-form'), input: addressInput, submit: $('game-address-send'),
    status: $('game-address-status'), results: $('game-address-results'),
    getToken: () => token, autoSuggest: isPublicMapboxToken(token),
    onSelect: (result, query) => {
      const point = { ...result, ...result.arrival, source: 'mapbox' };
      if (state === 'demo-address') {
        performance.mark('zerana-demo-requested');
        setDestination(point, query);
        return;
      }
      candidate = { query, point };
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
      mouse.release();
      closeWheel(false, false);
      if (bag.open) bag.close();
      clearTimeout(combatTimer);
      combatStatus.textContent = '';
    }
    clearTimeout(timer);
    clearTimeout(loadingHintTimer);
    timer = undefined;
    remaining = null;
    state = nextState;
    const sceneChanged = scene !== nextScene;
    scene = nextScene;
    track = nextTrack ?? (state === 'playing' ? 'outdoors' : null);
    game.dataset.state = state;
    menu.hidden = state !== 'menu';
    dialogue.hidden = !['demo-address', 'intro', 'arrival', 'loading', 'error'].includes(state);
    hud.hidden = state !== 'playing';
    delete game.dataset.loadingCover;
    delete game.dataset.waiting;
    clearTimeout(handoffTimer);
    handoffFrame.hidden = true;
    delete handoffFrame.dataset.transition;
    $('game-intro-skip').hidden = true;
    $('game-intro-start').hidden = nextState !== 'demo-address';
    layout.inert = state !== 'playing';
    $('game-name-form').hidden = true;
    $('game-address-step').hidden = true;
    $('game-shot-description').textContent = '';
    $('game-next').hidden = true;
    $('game-district').hidden=localDistrict||!['demo-address','error'].includes(state);
    $('game-next').removeAttribute('aria-disabled');
    $('game-back').textContent = ['intro', 'arrival'].includes(state) ? 'Quitter l’intro' : 'Menu principal';
    if (sceneChanged) art.show(scene);
    syncAmbience();
  }

  function showMenu() {
    ++attempt;
    quickDemo = false;
    preparation = undefined;
    runtime?.cancelGameLoad();
    runtime?.setGameControls(false);
    runtime?.suspendGameWorld();
    if (modal.open) modal.close();
    layout.hidden = true;
    search.clear({ resetInput: true });
    show('menu');
    const continueButton = $('game-continue');
    const saved = readGame();
    const canContinue = Boolean(saved && !saved.lost);
    continueButton.disabled = !canContinue;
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
      if (!isPublicMapboxToken(token)) search.message('La recherche d’adresse est indisponible pour le moment.', true);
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
    } else if (state === 'intro') {
      void loadWorld(destination, false);
    }
  }

  function begin() {
    modal.close();
    if ($('game-sound').checked) ambience.unlock();
    runtime?.suspendGameWorld();
    skipIntro = quickDemo = false;
    name = homeQuery = '';
    destination = candidate = record = undefined;
    beat = 0;
    nameInput.value = '';
    $('game-name-error').hidden = true;
    search.clear({ resetInput: true });
    renderBeat('intro');
  }

  function startDemo() {
    if(route){
      const [,label,longitude,latitude,heading]=route;
      modal.close();
      if ($('game-sound').checked) ambience.unlock();
      skipIntro=true;
      quickDemo=false;
      name='Camille';
      homeQuery=label;
      candidate=record=undefined;
      destination={longitude,latitude,heading,pitch:.055,
        camera:'third',source:localDistrict?'district':'mapbox',shelter:newShelter(42)};
      void loadWorld(destination,false);
      return;
    }
    modal.close();
    if ($('game-sound').checked) ambience.unlock();
    skipIntro = quickDemo = true;
    name = 'Camille';
    homeQuery = '';
    destination = candidate = record = undefined;
    search.clear({ resetInput: true });
    chooseDemoAddress();
  }

  function chooseDemoAddress() {
    show('demo-address');
    setLine('', 'Choisis où commencer la démo.');
    $('game-address-step').hidden = false;
    $('game-confirm-address').hidden = true;
    addressInput.focus();
  }

  function observePreparation(revision, promise) {
    return { revision, outcome: promise.then(view => ({ view }), error => ({ error })) };
  }

  function prepareRuntime() {
    worldModule ??= import('../main.mjs').catch(error => {
      worldModule = undefined;
      throw error;
    });
    return worldModule;
  }

  function prepareWorld(point, continuing = false) {
    const revision = ++attempt;
    layout.hidden = false;
    const outcome = (async () => {
      runtime = await prepareRuntime();
      if (revision !== attempt) return;
      doorAction=reinforcement=undefined;
      shelterAction=undefined;
      shelterActionAfterDoor=false;
      previousPhase=undefined;
      effort=0;
      previousBlackout=false;
      cancelWork();
      protectedRoom=false;
      previousShelterRoom=undefined;
      completedFirstNight=Boolean(point.shelter?.complete);
      await runtime.loadGameWorld({ ...point, continuing, shelter:point.shelter ?? newShelter(),
        onDamage: takeDamage, onSurvivalTick: updateInfection, onEnvironmentTick: updateEnvironment,
        onDoorPrompt: showDoorAction, onZombieDoor: zombieDoorHit, onShelterUpdate: showShelter,
        onAlarm:(...args)=>{if(ambienceScene)ambience.alarm(...args);},
        onZombieNotice: (pan,distance,profile,depth,muffled,kind,height) => {
          if(ambienceScene)ambience.notice(pan,distance,profile,depth,muffled,kind,height);
          // Muting audio must not change the simulation.
          if(record?.health&&state==='playing'&&alarmStress(record.needs??=needs(),kind,distance,muffled))
            combatMessage('Stress · Mets-toi à couvert.');
        },
        getInventory:()=>record?.inventory });
      if (revision !== attempt) return;
      return runtime.waitForGameView();
    })();
    return observePreparation(revision, outcome);
  }

  async function loadWorld(point, continuing, retryView = false) {
    const pending = preparation ?? (retryView ? observePreparation(attempt, runtime.waitForGameView()) : prepareWorld(point, continuing));
    preparation = undefined;
    const showArrival = !continuing && !skipIntro;
    const cover = showArrival ? 'door' : 'street';
    let doorRequested = false;
    const openDoor = () => {
      if (record) {
        handOff('door');
        return;
      }
      doorRequested = true;
      $('game-next').setAttribute('aria-disabled', 'true');
    };
    if (showArrival) {
      beat = 0;
      renderBeat('arrival');
      nextAction = openDoor;
    } else {
      show('loading', undefined, 'outdoors');
      game.dataset.loadingCover = cover;
      setLine('', '');
      $('game-back').textContent = 'Annuler';
      $('game-back').focus({ preventScroll: true });
      loadingHintTimer = setTimeout(() => {
        if (pending.revision !== attempt) return;
        setLine('', quickDemo ? 'En route…' : 'Reprise de la partie…');
        game.dataset.waiting = '';
      }, 850);
    }
    let { view, error } = await pending.outcome;
    if (pending.revision !== attempt) return;
    if (!error && !view?.ready) error = new Error('Le quartier n’est pas encore prêt. Réessayez.');
    if (error) {
      show('error', showArrival ? ARRIVAL[0].scene : undefined);
      setLine('', runtime ? error.message : 'Le moteur de jeu n’a pas pu être chargé.');
      nextButton('Réessayer', () => void loadWorld(point, continuing, view?.canRetryView));
      if (!continuing&&!route) $('game-back').textContent = 'Modifier le lieu';
      $('game-next').focus();
    } else if (continuing) {
      handOff(cover);
    } else {
      record = { name, homeQuery, health: MAX_PLAYER_HEALTH, inventory: normalizeInventory(), shelter:runtime.gameShelterSnapshot() };
      $('game-next').removeAttribute('aria-disabled');
      if (skipIntro || doorRequested) handOff(cover);
    }
  }

  function handOff(transition) {
    play(reducedMotion.matches ? undefined : transition);
    if (transition === 'door' && ambienceScene) ambience.cue('door');
  }

  let worldClosed=false;
  function save() {
    if (worldClosed||!record?.health) return;
    record.checkpoint = runtime?.gameCheckpoint() ?? record.checkpoint;
    if (!record.checkpoint) return;
    record.shelter = runtime?.gameShelterSnapshot() ?? record.shelter;
    record.camera = runtime?.gameCameraSnapshot() ?? record.camera;
    const zombie = runtime?.gameZombieSnapshot();
    record.zombie = record.shelter ? zombie : zombie ?? record.zombie;
    record.doors = runtime?.gameDoorSnapshot() ?? record.doors;
    record.fleet = runtime?.gameFleetSnapshot() ?? record.fleet;
    record.brokenPanes=runtime?.brokenPaneSnapshot()??record.brokenPanes;
    record.doorDamage = runtime?.gameDoorDamageSnapshot() ?? record.doorDamage;
    const saved = writeGame(record);
    const label = $('game-save-status');
    label.hidden = saved;
    if (!saved) label.textContent = 'Sauvegarde locale indisponible.';
  }

  function renderHealth() {
    const health = $('game-health');
    const healthPercent = record.health / MAX_PLAYER_HEALTH * 100;
    health.setAttribute('aria-valuenow', String(record.health));
    health.setAttribute('aria-valuemax', String(MAX_PLAYER_HEALTH));
    health.style.setProperty('--health-percent', `${healthPercent}%`);
    health.toggleAttribute('data-critical', healthPercent <= 25);
  }

  function renderInfection() {
    const infection = record.infection;
    infectionCard.hidden = !infection;
    hud.toggleAttribute('data-infected', Boolean(infection));
    if (!infection) return;
    const seconds = Math.ceil(infection.remaining);
    const clock = `${Math.floor(seconds/60)}:${String(seconds%60).padStart(2,'0')}`;
    if (infectionClock.textContent !== clock) infectionClock.textContent = clock;
    const hint = record.inventory.items.medicine ? 'Utilise l’antidote dans ton sac.' : 'Fouille une trousse de secours dans une maison.';
    if (infectionHint.textContent !== hint) infectionHint.textContent = hint;
    infectionCard.toggleAttribute('data-critical', seconds <= 30);
  }

  let effort=0,previousBlackout=false;
  function updateEnvironment(dt,weather,inside,driving,speed,grounded,surface,room){
    if(state!=='playing'||!record?.health)return;
    const step=Math.min(dt,.1);
    const n=record.needs??=needs();
    const warning=live(n,step,{weather,insulated:record.clothes?.knit==='on',inside,driving,running:!driving&&speed>3,night:previousPhase==='night',safe:protectedRoom});
    if(warning)combatMessage(warning);
    if(work)advanceWork(dt);
    const running=!driving&&speed>3;
    if(weather.blackout&&!previousBlackout&&!driving)
      combatMessage('Panne de courant. Reste discret.');
    previousBlackout=weather.blackout;
    const heat=inside||driving?0:weather.heat;
    const thirst=record.thirst??0;
    record.thirst=thirstAfter(thirst,step,heat,running);
    if(thirst<.63&&record.thirst>=.63)combatMessage('Tu as soif. Bois de l’eau pour retrouver ton souffle.');
    const tired=record.thirst>.6?(record.thirst-.6)/.4:0;
    const injury=Math.max(n.wound,1-record.health/45,record.infection?.remaining>0?.36:0);
    effort=Math.min(1,Math.max(0,effort+step*(running?.029+.037*heat:-.116)));
    const strain=Math.max(effort,n.stress*.64,n.cold*.45,n.sleep*.55);
    if(ambienceScene)ambience.environment(dt,weather,inside,driving,speed,grounded,strain,surface,room,n.stress);
    const clothes=record.clothes;
    const burden=Math.min(.25,Math.max(0,loadKg(record.inventory.items)-(clothes?.harness==='on'?17:12))*.018);
    const needsSlowdown=Math.max(0,n.sleep-.65,n.hunger-.65,n.cold-.65)*.4;
    return {effort:strain,injury,clothes,searching:work?.mesh ? Math.sin(Math.PI*work.left/work.duration):0,pace:Math.max(.52,1-tired*.16-injury*.19-heat*effort*.12-burden-needsSlowdown)};
  }

  function updateInfection(dt) {
    if (state !== 'playing' || !record?.infection || !record.health) return;
    const pain = tickInfection(record.infection, Math.min(.25, dt));
    if (pain) takeDamage(pain, 'infection');
    else renderInfection();
  }

  function play(transition) {
    inventory.render(record.inventory);
    updateStrikeLabel();
    renderHealth();
    renderInfection();
    show('playing');
    shelterCard.hidden=!record.shelter;
    refreshInteraction();
    if (transition) {
      handoffFrame.dataset.transition = transition;
      handoffFrame.hidden = false;
      handoffTimer = setTimeout(() => {
        handoffFrame.hidden = true;
        delete handoffFrame.dataset.transition;
      }, transition === 'door' ? 520 : 320);
    }
    runtime.setGameBindings(bindings, sensitivity.valueAsNumber / 100);
    resumeControls();
    if (quickDemo) {
      performance.mark('zerana-demo-playable');
      quickDemo = false;
    }
    updateMinimap();
    save();
  }

  function takeDamage(amount, cause) {
    if (!record?.health) return;
    cancelWork();
    const n=record.needs??=needs();
    n.wound=Math.min(1,n.wound+amount*.013);
    n.stress=1;
    const bitten = cause === 'bite';
    const firstBite = bitten && !record.infection;
    if (firstBite) record.infection = {remaining:INFECTION_SECONDS};
    record.health = Math.max(0, record.health - amount);
    renderHealth();
    renderInfection();
    animateHit('damage');
    combatMessage(firstBite ? 'Morsure infectée. Trouve un antidote.' : bitten ? 'Nouvelle morsure.' :
      cause === 'infection' ? 'L’infection te fait souffrir.' : `Touché. Vie : ${record.health}.`);
    if (record.health) {
      if (bitten) save();
      return;
    }
    runtime.setGameControls(false);
    show('defeated');
    if (record.infection) {
      record.lost = true;
      writeGame(record);
      showModal('Tu as succombé à l’infection', {
        description: 'Cette partie est terminée.',
        primary: 'Menu principal',
        action: showMenu,
      });
      return;
    }
    showModal('Vous avez succombé', {
      primary: 'Réessayer',
      action: () => {
        modal.close();
        resumeCheckpoint();
      },
      secondary: 'Menu principal',
      other: showMenu,
    });
  }

  function zombieDoorHit({ remaining, total, broken, braced, alarm, window:windowHit }) {
    if(record?.health&&state==='playing')alarmStress(record.needs??=needs(),broken?'breach':'impact');
    if(alarm&&ambienceScene)ambience.cue('radio');
    if(broken||braced)save();
    if(windowHit){
      if(ambienceScene)ambience.cue(braced?'doorThump':'glass');
      combatMessage(braced?'Une planche vient de céder à la fenêtre.':'Une vitre vient de voler en éclats.');
      return;
    }
    if(braced){
      if(ambienceScene)ambience.cue('doorThump');
      combatMessage('Le renfort absorbe le choc.');
      return;
    }
    const now = performance.now();
    if (ambienceScene && (broken || now - lastDoorHitSound > 150)) {
      ambience.cue(broken ? 'doorBreak' : 'doorThump');
      lastDoorHitSound = now;
    }
    combatMessage(broken ? 'La porte a cédé.' : `La porte encaisse les coups · ${remaining}/${total}`);
  }

  function combatMessage(message,duration=1300) {
    combatStatus.textContent = message;
    clearTimeout(combatTimer);
    combatTimer = setTimeout(() => { combatStatus.textContent = ''; }, duration);
  }

  function updateStrikeLabel() {
    const equipped = record.inventory.equipped;
    const label = equipped === 'pulse' ? 'Impulsion' : equipped === 'bat' ? 'Balayer' : 'Frapper';
    $('game-strike-label').textContent = label;
    strikeButton.setAttribute('aria-label', label);
    hud.dataset.equipped = equipped ?? '';
  }

  function showPulse({ origin, impact }) {
    const trail = $('game-pulse-trail');
    const left = innerWidth * (origin ? .5 + origin.x * .5 : .64);
    const top = innerHeight * (origin ? .5 - origin.y * .5 : .79);
    const deltaX = innerWidth * (.5 + (impact?.x ?? 0) * .5) - left;
    const deltaY = innerHeight * (.5 - (impact?.y ?? 0) * .5) - top;
    trail.style.left = `${left}px`;
    trail.style.top = `${top}px`;
    trail.style.width = `${Math.hypot(deltaX, deltaY)}px`;
    trail.style.rotate = `${Math.atan2(deltaY, deltaX)}rad`;
    trail.animate([{opacity:1}, {opacity:.85, offset:.35}, {opacity:0}], {duration:185});
  }

  function strike() {
    if (state !== 'playing' || bag.open || wheelInput) return;
    const result = runtime.strikeGameZombie();
    if (!result) return;
    const equipped = record.inventory.equipped;
    if (ambienceScene) {
      if (equipped === 'pulse') ambience.cue('pulse');
      if (equipped === 'bat') ambience.cue('sweep');
      if (!result.missed) ambience.cue(equipped === 'bat' ? 'bat' : 'punch');
    }
    strikeButton.querySelector('i').animate([{transform:'scaleX(0)'},{transform:'scaleX(1)'}],
      {duration:result.cooldown * 1000});
    if (!reducedMotion.matches && (equipped === 'pulse' || !result.missed)) {
      if (equipped === 'pulse') showPulse(result);
      const kick = result.killed ? 5 : 2;
      $('viewport').querySelector('canvas').animate([
        {transform:`scale(1.018) translateY(${kick}px)`}, {transform:'scale(1.008) translateY(-1px)'}, {transform:'none'},
      ], {duration:145, easing:'ease-out'});
    }
    if (result.missed) return;
    animateHit('hit');
    const point = result.impact;
    if (point && Math.abs(point.z) <= 1) {
      const marker = $('game-impact');
      marker.style.left = `${50 + point.x * 50}%`;
      marker.style.top = `${50 - point.y * 50}%`;
      marker.toggleAttribute('data-kill', result.killed);
      marker.animate([{opacity:1, scale:reducedMotion.matches ? 1 : 1.65}, {opacity:1, scale:1}, {opacity:0}],
        {duration:260, easing:'ease-out'});
    }
    const down = result.kills > 1 ? `${result.kills} zombies à terre` : 'Zombie à terre';
    const hit = result.hits > 1 ? `${result.hits} zombies touchés` : 'Zombie touché.';
    combatMessage(result.killed ? down : hit);
    save();
  }

  function animateHit(kind) {
    const current=hud.querySelector(kind==='hit'?'.game-aim':'.game-damage-glow');
    if(reducedMotion.matches)return;
    current.getAnimations().forEach(animation=>animation.cancel());
    current.animate(kind==='damage'?[{opacity:.68},{opacity:0}]:
      [{transform:'scale(2.4)',backgroundColor:'#ffb099'},{transform:'scale(1)'}],
    {duration:kind==='damage'?375:180,easing:'ease-out'});
  }

  function reinforceDoor() {
    if (state !== 'playing' || work || bag.open || wheelInput || !reinforcement || runtime.gameVehicleStatus()?.driving) return;
    if (!record.inventory.items.wood) return combatMessage('Fouille une caisse en bois pour trouver une planche.');
    const result = runtime.reinforceGameDoor();
    if (!result) return;
    if (result.blocked) return combatMessage('Libère le passage pour réparer la porte.');
    record.inventory.items.wood--;
    record.inventory = normalizeInventory(record.inventory);
    inventory.render(record.inventory);
    if (ambienceScene) ambience.cue('reinforce');
    combatMessage((result.repaired ? 'Porte réparée' : 'Porte renforcée') + ' · ' + result.total + '/' + result.total);
    save();
  }

  function showDoorAction(action, upgrade) {
    doorAction=action;
    reinforcement=upgrade;
    refreshInteraction();
  }

  function refreshInteraction() {
    const doorLabel=doorAction==='glass'?'Briser la vitre':doorAction ? doorAction==='open' ? 'Ouvrir la porte' : 'Fermer la porte' : '';
    const vehicle=runtime?.gameVehicleStatus();
    const walkingLabel=shelterActionAfterDoor && doorLabel ? doorLabel : shelterAction || doorLabel;
    const label=vehicle?.driving ? 'Sortir de la voiture' : walkingLabel || (vehicle?.nearby ? 'Monter en voiture' : '');
    doorButton.hidden=!label || state!=='playing'||vehicle?.transferring||vehicle?.driving&&vehicle.speedKmh>3;
    if (label && $('game-door-label').textContent!==label) $('game-door-label').textContent=label;
    const driving=state==='playing'&&Boolean(vehicle?.driving);
    reinforceButton.hidden = state !== 'playing' || driving || !reinforcement;
    if (!reinforceButton.hidden) {
      const haveWood = Boolean(record.inventory.items.wood);
      const action = reinforcement === 'repair' ? 'Réparer' : 'Renforcer';
      const text = action + (haveWood ? ' · 1 planche' : ' · Planche requise');
      const span = $('game-reinforce-label');
      if (span.textContent !== text) span.textContent = text;
      reinforceButton.toggleAttribute('data-missing', !haveWood);
    }
    strikeButton.hidden = driving || shelterCard.dataset.phase !== 'night';
    ambience.drive(vehicle?.speedKmh??0,vehicle?.throttle??0,driving&&Boolean(ambienceScene),vehicle?.body,vehicle?.powered,vehicle?.cabin);
    if(speedometer.hasAttribute('data-cabin')!==Boolean(driving&&vehicle.cabin))
      speedometer.toggleAttribute('data-cabin',driving&&vehicle.cabin);
    if (speedometer.hidden===driving) {
      speedometer.hidden=!driving;
      brakeButton?.setAttribute('aria-label',driving ? 'Freiner' : 'Sauter');
      if (brakeButton) brakeButton.textContent=driving ? 'Frein' : '↑';
    }
    if (driving) {
      const condition=`Essence ${vehicle.fuel}% · État ${vehicle.condition}%`;
      if(speedometer.dataset.condition!==condition){
        speedometer.dataset.condition=condition;
        speedometer.dataset.bodyHealth='État '+vehicle.condition+'%';
      }
      const speed=`${vehicle.speedKmh} km/h`;
      if (speedometer.textContent!==speed) speedometer.textContent=speed;
    }
  }

  function showShelter(status) {
    if (state!=='playing') return;
    const {phase,seconds,room,remaining,refuge,secured,invaded,complete,sheltered,carrying}=status;
    protectedRoom=!!room&&(room===refuge||status.secondary)&&secured&&!remaining;
    shelterCard.hidden=false;
    const night = phase === 'night';
    let title = complete ? (night ? 'Nuit ' : 'Jour ') + (status.cycle + 1) : 'Un toit avant la nuit';
    const heading = $('game-shelter-title');
    const label=phase==='night'?'Aube dans':'Nuit dans';
    const clock=`${label} ${Math.floor(seconds/60)}:${String(seconds%60).padStart(2,'0')}`;
    if ($('game-shelter-clock').textContent!==clock) $('game-shelter-clock').textContent=clock;
    shelterCard.dataset.phase=phase;
    shelterCard.toggleAttribute('data-complete',complete);
    let objective;
    if (!refuge) {
      objective = !room&&status.venue ? 'Fouille les meubles, puis trouve une habitation pour la nuit.' :
        !room ? (night ? 'Trouve un refuge. Approche des ruelles sans courir.' : 'Entre dans une maison pour chercher un refuge.') :
        carrying ? 'Pose l’objet dans un espace libre, hors du tapis de repos.' :
        remaining ? `Déplace les objets qui encombrent le tapis de repos (${remaining}).` : 'Approche-toi du tapis pour établir ton refuge.';
    } else if (status.secondary) {
      objective = invaded ? 'Un zombie est entré dans cet abri.' :
        remaining ? 'Dégage le tapis de cet abri.' :
        !secured ? 'Ferme ou répare les portes de cet abri.' :
        !complete ? 'Pour la première nuit, rejoins le refuge principal ou choisis ce tapis.' :
        'Abri secondaire · Tu peux te reposer et utiliser tes réserves ici.';
    } else if (room !== refuge) {
      objective = night ? 'Rejoins ton refuge. Marche pour limiter le bruit.' :
        phase === 'dusk' ? 'Le soleil se couche. Retourne au refuge.' : 'Cherche des vivres et des planches dans les maisons.';
    } else if (invaded) {
      objective = 'Un zombie est entré dans le refuge.';
    } else if (remaining || !secured) {
      objective = remaining ? 'Dégage le coin de repos.' : 'Ferme ou répare les portes du refuge.';
    } else if (night) {
      objective = !complete && sheltered < 30 ? `Reste à l’abri encore ${Math.ceil(30-sheltered)} s. Évite le bruit.` : 'Tiens jusqu’à l’aube. Surveille les portes.';
    } else if (phase === 'dusk') {
      objective = 'La nuit tombe. Renforce les accès et reste discret.';
    } else {
      const {water, cannedFood, wood} = record.inventory.items;
      objective = water && cannedFood ? 'Sur le tapis, prends un repas pour attendre le soir.' :
        wood ? 'Renforce une porte fermée avec une planche.' : 'Fouille les caisses en bois pour renforcer les portes.';
    }
    if(complete&&status.expedition){
      const brief=radioBrief(status.expedition,refuge,status.atBase?room:undefined,record.inventory.items);
      if(brief&&phase==='day'&&!invaded&&!carrying&&((room!==refuge&&!status.secondary)||protectedRoom)){
        title='Jour '+(status.cycle+1)+' · '+brief.title;
        objective=brief.objective;
      }
      if(status.signal||status.dayChanged){
        if(ambienceScene)ambience.cue('radio');
        if(status.signal)combatMessage('Canal 7 · Signal capté');
        save();
      }
    }
    if(status.supper){
      (record.needs??=needs()).hunger=0;
      record.health=Math.min(MAX_PLAYER_HEALTH,record.health+20);
      effort=0;
      renderHealth();
      combatMessage('Ration du refuge consommée.');
      save();
    }
    if(status.inCellar){
      title='Cave';
      objective='Inspecte les réserves. Remonte par l’escalier pour retrouver le tapis.';
    }
    if(status.exposed){
      title='Toit-terrasse';
      objective=night?'Tu es à découvert. Redescends pour passer la nuit à l’abri.':
        status.roofLoot?'Cherche des pièces dans la servante rouge.':'Redescends par l’escalier avant la nuit.';
    }
    if(carrying)objective='Pose hors du passage · '+keyName(bindings.rotateProp[0])+' tourner · '+keyName(bindings.salvageProp[0])+' démonter';
    shelterAction=status.action;
    if (heading.textContent !== title) heading.textContent = title;
    if ($('game-shelter-objective').textContent!==objective) $('game-shelter-objective').textContent=objective;
    shelterActionAfterDoor=status.actionAfterDoor;
    refreshInteraction();
    const nextTrack = phase === 'day' ? 'outdoors' : phase;
    if (phase !== previousPhase || track !== nextTrack) {
      track = nextTrack;
      syncAmbience();
      if (ambienceScene && phase !== previousPhase) {
        if (night) ambience.cue('night');
        else if (previousPhase === 'night') ambience.cue('dawn');
      }
      previousPhase = phase;
    }
    const enteredOrLeft=room!==previousShelterRoom;
    const firstNightPassed=complete&&!completedFirstNight;
    previousShelterRoom=room;
    if(firstNightPassed){
      completedFirstNight=true;
      combatMessage('Mission accomplie · Un toit avant la nuit');
    }
    if(complete&&status.dayChanged&&status.cycle>0&&status.phase==='day'&&seconds>466){
      const damage=damageSummary(status.expedition.report);
      combatMessage((firstNightPassed?'Mission accomplie · ':'À l’aube · ')+damage,5200);
    }
    if(enteredOrLeft||firstNightPassed)save();
  }

  function cancelWork(message){
    work?.part?.close();
    work=undefined;
    $('game-work').hidden=true;
    if(message)combatMessage(message);
  }

  function startWork(job,label){
    if(!job||work)return false;
    work=job;
    if(bag.open)bag.close();
    const panel=$('game-work');
    panel.hidden=false;
    panel.querySelector('span').textContent=label+' · bouger pour annuler';
    panel.querySelector('progress').value=0;
    if(ambienceScene)ambience.cue('search');
    runtime.workNoise(7);
    return false;
  }

  function advanceWork(dt){
    const job=work;
    const outcome=workTick(job,dt,runtime.workLocation());
    const progress=1-job.left/job.duration;
    $('game-work').querySelector('progress').value=progress;
    job.part?.move(progress);
    if(outcome==='cancel')return cancelWork('Action interrompue.');
    if(outcome!=='done')return;
    cancelWork();
    if(job.mesh){
      const target=runtime.searchTarget();
      if(target?.kind==='search'&&target.item.mesh===job.mesh)interactDoor(true);
      else combatMessage('Fouille interrompue.');
      return;
    }
    const ctx=runtime.expeditionContext();
    if(!ctx)return;
    if(job.id==='trunk'){
      if(ctx.driving||ctx.car?.id!==job.car||ctx.car.cargo.searched)return;
      ctx.retain();
      const cargo=ctx.car.cargo;
      cargo.searched=true;
      const loot=['parts','cloth','fuel','cells'][ctx.car.pose.seed%4];
      cargo.stock[loot]=1;
      combatMessage('Coffre fouillé. Ouvre le sac pour récupérer le contenu.');
    }else{
      if(!complete(job,ctx,record))return combatMessage('Action interrompue. Vérifie le lieu et les composants.');
      if(job.car)ctx.retain();
      combatMessage('Travail terminé.');
    }
    inventory.render(record.inventory);
    if(ambienceScene)ambience.cue('reinforce');
    save();
  }

  function interactDoor(finished=false) {
    if (state !== 'playing' || bag.open || wheelInput) return;
    if (runtime.gameVehicleStatus()?.driving) {
      const vehicle=runtime.interactGameVehicle();
      if (vehicle?.message) combatMessage(vehicle.message);
      if (vehicle?.action==='exited') save();
      refreshInteraction();
      return;
    }
    if(work)return;
    const target=runtime.searchTarget();
    if(finished!==true&&target?.kind==='search'){
      const mesh=target.item.mesh;
      const duration=.76;
      startWork({mesh,part:runtime.inspectContainer(target.item),duration,left:duration,origin:{...runtime.workLocation()}},'Fouille');
      return;
    }
    const interaction = runtime.interactShelter();
    const door = interaction ? null : runtime.toggleGameDoor();
    const result = interaction ?? (!door ? runtime.interactShelter(true) : null);
    if (result) {
      if (result.loot) {
        record.inventory.items[result.loot]=(record.inventory.items[result.loot]??0)+1;
        inventory.render(record.inventory);
        renderInfection();
      }
      if (result.spent) {
        if(Array.isArray(result.spent)){
          (record.needs??=needs()).hunger=0;
          record.thirst=0;
        }
        const spent = Array.isArray(result.spent) ? result.spent : [result.spent];
        for (const id of spent) record.inventory.items[id]--;
        record.inventory=normalizeInventory(record.inventory);
        inventory.render(record.inventory);
      }
      if (ambienceScene) {
        if (Object.hasOwn(result, 'loot')) ambience.cue('search');
        else if (result.noise) ambience.cue('scrape');
      }
      combatMessage(result.message);
      save();
    } else if (door === 'blocked') combatMessage('Écarte-toi de la porte.');
    else if (door==='preparing') combatMessage('Un instant…');
    else if (door==='limit') combatMessage('Limite de vitres enregistrées atteinte.');
    else if (door) {
      if(door==='glass')combatMessage(keyName(bindings.inventory[0])+' · Réparer ou franchir si le passage est libre.',3500);
      if ($('game-sound').checked) ambience.cue(door==='glass'?'glass':'door');
      save();
    } else {
      const vehicle=runtime.interactGameVehicle();
      if(vehicle?.message)combatMessage(vehicle.message);
      if (vehicle?.action==='entered') {
        combatMessage('Frein · '+keyName(bindings.jump[0])+'   Vue du conducteur · '+keyName(bindings.camera[0]),3500);
        save();
        refreshInteraction();
      }
    }
  }

  function updateMinimap() {
    if (state === 'playing' && !document.hidden) {
      minimap.draw(runtime.gameMapView());
      refreshInteraction();
    }
  }

  function changeCamera() {
    const camera=runtime.toggleGameCamera();
    if(!camera)return;
    combatMessage(({first:'Vue subjective',third:'Vue à l’épaule',cabin:'Vue du conducteur',chase:'Vue arrière'})[camera]);
    save();
  }

  function equipItem(id) {
    if (!inventory.equip(id)) return;
    updateStrikeLabel();
    save();
  }

  function consumeSupply(id) {
    const supply=SUPPLIES[id];
    if (!supply || !record?.health || !record.inventory.items[id]) return;
    if (supply.treatment) {
      if (!record.infection) {
        $('game-inventory-status').textContent='Garde l’antidote en réserve. Tu n’es pas infecté.';
        return;
      }
      if (--record.inventory.items[id] === 0) delete record.inventory.items[id];
      delete record.infection;
      $('game-inventory-status').textContent='Antidote utilisé. Infection stoppée.';
      inventory.render(record.inventory);
      renderInfection();
      if(bag.open)refreshPackPanel();
      save();
      return;
    }
    const eat=id==='cannedFood'&&record.needs?.hunger>.1;
    const drink=id==='water'&&record.thirst>.1;
    if (record.health>=MAX_PLAYER_HEALTH&&!drink&&!eat) {
      $('game-inventory-status').textContent='Ta vie est déjà au maximum.';
      return;
    }
    if (--record.inventory.items[id]<=0) delete record.inventory.items[id];
    if(eat)record.needs.hunger=0;
    if(drink){record.thirst=0;effort*=.36;}
    record.health=Math.min(MAX_PLAYER_HEALTH,record.health+supply.health);
    $('game-inventory-status').textContent=`${supply.label} utilisée.`;
    inventory.render(record.inventory);
    renderHealth();
    if(bag.open)refreshPackPanel();
    save();
  }

  let wheelX, wheelY;
  function openWheel(input) {
    if (state !== 'playing' || bag.open || wheelInput) return;
    wheelInput = input;
    wheelX = wheelY = 0;
    hud.toggleAttribute('data-wheel-centered', mouse.locked);
    runtime.setGameControls(false);
    inventory.setOpen(true);
    if (input === 'pointer') inventory.sectors.get(inventory.selected)?.focus();
  }

  function closeWheel(equip, resume = true) {
    if (!wheelInput) return;
    if (equip) equipItem(inventory.selected);
    wheelInput = undefined;
    inventory.setOpen(false);
    hud.removeAttribute('data-wheel-centered');
    if (resume) resumeControls();
  }

  function refreshPack(){
    const load=loadKg(record.inventory.items);
    const limit=record.clothes?.harness==='on'?17:12;
    $('pack-weight').textContent=load.toFixed(1)+' / '+limit+' kg'+(load>limit?' · ralenti':'');
    $('pack-weight').toggleAttribute('data-heavy',load>limit);
  }

  function openBag() {
    closeWheel(false, false);
    mouse.release();
    runtime.setGameControls(false);
    cancelWork();
    refreshPackPanel();
    bag.showModal();
    bag.scrollTop=0;
    $('game-field').scrollTop=0;
    $('game-bag-items').scrollTop=0;
  }

  function refreshPackPanel(){
    record.needs??=needs();
    const ctx=runtime.expeditionContext();
    if(ctx){
      ctx.close=()=>bag.close();
      ctx.clothes=record.clothes;
      ctx.stealthKey=keyName(bindings.crouch[0]);
      ctx.start=recipe=>startWork(beginCraft(recipe,ctx,record.inventory.items),recipe.label);
      ctx.trunk=()=>startWork({id:'trunk',duration:2,left:2,origin:{...ctx.foot},car:ctx.car.id},'Fouille du coffre');
    }
    refreshPack();
    renderExpedition($('game-field'),ctx,record,()=>{
      refreshPack();
      renderHealth();
      record.inventory=normalizeInventory(record.inventory);
      inventory.render(record.inventory);
      renderInfection();
      if(ambienceScene)ambience.cue('search');
      save();
    });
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
    $('game-gi-label').hidden = !settings;
    $('game-mouse-settings').hidden = !settings;
    $('game-modal-primary').textContent = primary;
    $('game-modal-secondary').textContent = secondary || '';
    $('game-modal-secondary').hidden = !secondary;
    modalAction = action;
    modalOtherAction = other;
    if (modal.open) $('game-modal-primary').focus();
    else modal.showModal();
    if (settings) {
      $('game-auto').focus({ preventScroll: true });
      modal.scrollTop = 0;
    }
  }

  function renderBindings() {
    bindings = resolveBindings(overrides);
    for (const [id, key, button] of [
      ['pause', 'game-pause-key', $('game-pause')],
      ['quickSelect', 'game-wheel-key', wheelToggle],
      ['inventory', 'game-bag-key', bagToggle],
      ['strike', 'game-strike-key', strikeButton],
      ['interact', 'game-door-key', doorButton],
      ['reinforce', 'game-reinforce-key', reinforceButton],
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
    if (state !== 'playing' || bag.open) return;
    save();
    runtime.setGameControls(false);
    show('paused');
    pauseMenu();
  }

  function pauseMenu() {
    showModal('Pause', { primary: 'Reprendre', action: resume, secondary: 'Menu principal', other: showMenu });
  }

  function openSettings() {
    const lighting = runtime?.gameGlobalIlluminationInfo();
    if (lighting) {
      radianceToggle.checked = lighting.enabled;
      radianceToggle.disabled = !lighting.supported || Boolean(lighting.error);
      $('game-gi-label').title = radianceToggle.disabled ? 'Éclairage global indisponible sur ce navigateur.' : '';
    }
    showModal('Paramètres', { settings: true, action: state === 'paused' ? pauseMenu : () => modal.close() });
  }

  function resume() {
    modal.close();
    play();
  }

  function resumeControls() {
    if (state !== 'playing' || bag.open || wheelInput || document.hidden) return;
    runtime.setGameControls(true);
    if (continueButton.hidden) mouse.resume();
  }

  function resumeCheckpoint() {
    if (!record?.checkpoint || record.lost) return showMenu();
    if (!record.health) record.health = MAX_PLAYER_HEALTH;
    void loadWorld({ ...record.checkpoint, zombie: record.zombie, doors: record.doors, doorDamage:record.doorDamage, brokenPanes:record.brokenPanes,
      shelter:record.shelter,camera:record.camera,fleet:record.fleet }, true);
  }

  function setDestination(point, query) {
    if (state !== 'demo-address' && (state !== 'intro' || activeBeat()?.action !== 'address')) return;
    destination = point;
    homeQuery = query;
    preparation = prepareWorld(point);
    if (skipIntro) void loadWorld(destination, false);
    else advance();
  }

  $('game-new').addEventListener('click', () => {
    if (readGame()) showModal('Nouvelle partie', {
      description: 'La sauvegarde actuelle sera remplacée au début de la nouvelle partie.',
      primary: route?'Recommencer '+route[0]:'Choisir une adresse', action: startDemo, secondary: 'Annuler', other: () => modal.close(),
    });
    else startDemo();
  });
  $('game-intro-start').addEventListener('click', begin);

  const shop = $('game-shop-dialog');
  const shopButton = $('game-shop');
  let shopOpening = 0;

  async function openShop({ activation = false, returnUrl } = {}) {
    const opening = ++shopOpening;
    $('game-shop-title').textContent = activation ? 'Activer le jeu complet' : 'Jeu complet';
    $('game-shop-offer').hidden = activation;
    if (!shop.open) shop.showModal();
    const feedback = $('game-shop-feedback');
    feedback.textContent = 'Chargement…';
    $('game-shop-actions').replaceChildren();
    try {
      const { showShop } = await import('./commerce.mjs');
      if (shop.open && opening === shopOpening) {
        await showShop(shop, {
          activation, returnUrl,
          isCurrent: () => opening === shopOpening && shop.open,
        });
      }
    } catch {
      if (shop.open && opening === shopOpening) feedback.textContent = 'La boutique est momentanément indisponible.';
    }
  }
  function openShopFromLink() {
    if (state !== 'menu' || !/^#(?:connexion|licence|paiement)=/.test(location.hash)) return;
    const returnUrl = location.hash;
    const linkParams = new URLSearchParams(returnUrl.slice(1));
    const activation = linkParams.has('licence') || linkParams.get('paiement') === 'acces'
      || linkParams.get('parcours') === 'activation';
    history.replaceState(history.state, '', location.pathname + location.search);
    void openShop({ activation, returnUrl });
  }
  shopButton.addEventListener('click', () => void openShop());
  window.addEventListener('hashchange', openShopFromLink);
  $('game-continue').addEventListener('pointerenter', () => {
    if (!$('game-continue').disabled) void prepareRuntime().catch(() => {});
  });
  $('game-continue').addEventListener('click', () => {
    record = readGame();
    if (record) {
      if ($('game-sound').checked) ambience.unlock();
      resumeCheckpoint();
    }
    else showMenu();
  });
  $('game-settings').addEventListener('click', openSettings);
  radianceToggle.addEventListener('change', () => {
    const enabled = radianceToggle.checked;
    radianceToggle.checked = runtime ? runtime.setGameGlobalIllumination(enabled) : enabled;
    saveRadiancePreference(radianceToggle.checked);
  });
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
    if (state === 'defeated') event.preventDefault();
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
  $('game-district').addEventListener('click',()=>{
    location.assign('?demo=district');
  });
  $('game-back').addEventListener('click', () => {
    if(route)return showMenu();
    if (state === 'error' && !record) {
      runtime?.suspendGameWorld();
      layout.hidden = true;
      destination = undefined;
      if (quickDemo) chooseDemoAddress();
      else {
        skipIntro = false;
        beat = addressIndex;
        renderBeat('intro');
      }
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
  $('game-pause').addEventListener('click', pause);
  strikeButton.addEventListener('click', strike);
  let tap;
  viewport.addEventListener('mousedown', event => {
    if (!mouse.locked || event.button !== 0 || state !== 'playing') return;
    if (wheelInput) closeWheel(true);
    else strike();
  });
  document.addEventListener('mousemove', event => {
    if (!wheelInput || !mouse.locked || wheelInput === 'gamepad') return;
    wheelX += event.movementX;
    wheelY += event.movementY;
    const length = Math.max(1, Math.hypot(wheelX, wheelY) / 48);
    wheelX /= length;
    wheelY /= length;
    const slot = directionSlot(wheelX / 48, wheelY / 48);
    if (slot) inventory.select(slot);
  });
  viewport.addEventListener('pointerdown', event => {
    if (event.button !== 0 || !event.target.matches('canvas') || state !== 'playing' || wheelInput || mouse.locked) return;
    if (event.pointerType === 'mouse' && mouse.request(true)) return;
    if (!strikeButton.hidden) {
      tap = { id:event.pointerId, x:event.clientX, y:event.clientY, start:event.timeStamp };
    }
  });
  viewport.addEventListener('pointermove', event => {
    if (tap?.id === event.pointerId && Math.hypot(event.clientX - tap.x, event.clientY - tap.y) > 5) tap = undefined;
  });
  viewport.addEventListener('pointercancel', () => { tap = undefined; });
  viewport.addEventListener('pointerup', event => {
    if (tap?.id !== event.pointerId) return;
    const elapsed = event.timeStamp - tap.start;
    tap = undefined;
    if (elapsed < 280) strike();
  });
  doorButton.addEventListener('click', interactDoor);
  reinforceButton.addEventListener('click', reinforceDoor);
  wheelToggle.addEventListener('click', () => wheelInput ? closeWheel(false) : openWheel('pointer'));
  bagToggle.addEventListener('click', openBag);
  bag.addEventListener('close', resumeControls);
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
    if (state === 'loading' && event.code === 'Escape') {
      event.preventDefault();
      showMenu();
      return;
    }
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
      if (!event.repeat) {
        bag.close();
        // The dialog close event runs in a later task. Accept the first
        // movement key even when it arrives before that notification.
        resumeControls();
      }
      return;
    }
    if (wheelInput) {
      if (event.code === 'Tab') return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.code === 'Escape' || bindings.pause.includes(event.code)) closeWheel(false);
      else if (event.code === 'Enter') closeWheel(true);
      else if (directions[event.code] && event.code !== wheelInput && !event.repeat) {
        const togglePulse = event.code === 'ArrowUp' && inventory.selected === 'weapon';
        inventory.select(togglePulse ? 'pulse' : directions[event.code]);
      }
      return;
    }
    const moving=movementActions.some(id=>bindings[id].includes(event.code));
    if(work&&moving)cancelWork('Action interrompue.');
    if (!event.repeat && !mouse.locked && moving) {
      mouse.request();
    }
    const action = ['pause', 'quickSelect', 'inventory', 'strike', 'equipBat', 'equipPulse', 'interact', 'reinforce', 'camera','crouch','rotateProp','salvageProp'].find(id => bindings[id].includes(event.code));
    if (!action) return;
    event.stopImmediatePropagation();
    event.preventDefault();
    if (event.repeat) return;
    if (action === 'pause') pause();
    else if (action === 'inventory') openBag();
    else if (action === 'strike') strike();
    else if (action === 'equipBat') equipItem('weapon');
    else if (action === 'equipPulse') equipItem('pulse');
    else if (action === 'interact') interactDoor();
    else if (action === 'reinforce') reinforceDoor();
    else if (action === 'camera') changeCamera();
    else if(action==='crouch'){
      const low=runtime.crouch();
      if(low!==undefined)combatMessage(low?'Marche furtive · courir te relève.':'Debout');
    }
    else if(action==='rotateProp'||action==='salvageProp'){
      const result=runtime.modifyProp(action);
      if(!result)return;
      if(result.loot){
        const items=record.inventory.items;
        items[result.loot]=(items[result.loot]??0)+1;
        inventory.render(record.inventory);
        save();
      }
      combatMessage(result.message);
    }
    else openWheel(event.code);
  }, { capture: true });
  window.addEventListener('keyup', event => {
    if (event.code !== wheelInput) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    closeWheel(true);
  }, { capture: true });
  window.addEventListener('blur', () => {
    tap = undefined;
    if (mouse.locked) pause();
    else closeWheel(false, false);
  });
  window.addEventListener('focus', resumeControls);
  window.addEventListener('resize', () => art.resize());
  setInterval(updateMinimap, 125);
  setInterval(() => { if (state === 'playing') save(); }, 6000);
  // pagehide runs before visibilitychange on navigation in Chrome.
  // Don't overwrite the checkpoint with a disposed world's empty doors,
  // missing interior or released fleet from a later visibility/blur handler.
  window.addEventListener('pagehide', () => {
    if (state === 'playing') save();
    worldClosed=true;
  }, { capture: true });
  window.addEventListener('pageshow',event=>{
    if(event.persisted&&worldClosed)location.reload();
  });
  document.addEventListener('visibilitychange', () => {
    syncAmbience();
    if (document.hidden) {
      if (mouse.locked) pause();
      closeWheel(false, false);
      if (state === 'playing') save();
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
        remaining = Math.max(0, deadline - performance.now());
      }
    } else {
      resumeControls();
      startBeatTimer();
    }
  });
  const providerContinue = $('continue-mapbox');
  const continueButton = $('game-provider-continue');
  new MutationObserver(() => {
    if (continueButton.hidden === providerContinue.hidden) return;
    continueButton.hidden = providerContinue.hidden;
    if (!continueButton.hidden) mouse.release();
    else if (state === 'playing' && !bag.open && !wheelInput) mouse.resume();
  }).observe(providerContinue, { attributeFilter: ['hidden'] });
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
  if(route){
    $('game-new').textContent='Jouer '+route[0];
    $('game-continue').textContent='Continuer '+route[0];
    $('game-title').title=route[1]+' · Sauvegarde séparée';
  }
  game.hidden = false;
  showMenu();
  openShopFromLink();
}
