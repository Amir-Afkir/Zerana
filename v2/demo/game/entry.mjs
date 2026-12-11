import './game.css';
import { AddressSearch } from '../address/search.mjs';
import { renderAttribution } from '../attribution.mjs';
import { isPublicMapboxToken } from '../site-token.mjs';
import { actions, canBind, conflictingAction, keyName, loadControls, resolveBindings, saveControls } from '../runtime/controls.mjs';
import { IntroAmbience } from './ambience.mjs';
import { IntroArt } from './art.mjs';
import { directionSlot, InventoryView, normalizeInventory, SUPPLIES } from './inventory.mjs';
import { Minimap } from './minimap.mjs';
import { ARRIVAL, INTRO } from './story.mjs';
import { loadSave, MAX_PLAYER_HEALTH, MAX_PLAYER_NAME_LENGTH, validatePlayerName, writeSave } from './save.mjs';
import { newShelter } from './shelter-state.mjs';
import { CONTRACTS, GARAGE } from './city-career.mjs';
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
  const game = $('game');
  const art = new IntroArt($('game-cinema'), $('game-art'), $('game-still'));
  const menu = $('game-menu');
  const dialogue = $('game-dialogue');
  const hud = $('game-hud');
  const minimap = new Minimap($('game-minimap'), $('game-minimap-status'));
  const handoffFrame = $('game-handoff');
  const modal = $('game-modal');
  const bag = $('game-bag');
  const cityBoard = $('game-city-board');
  const wheelToggle = $('game-wheel-toggle');
  const bagToggle = $('game-bag-toggle');
  const strikeButton = $('game-strike');
  const doorButton = $('game-door');
  const speedometer = $('game-driving-speed');
  const brakeButton = $('game-touch-jump');
  const combatStatus = $('game-combat-status');
  const shelterCard = $('game-shelter');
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
  let ambienceScene, handoffTimer, loadingHintTimer, wheelInput, combatTimer;
  let doorAction, shelterAction, shelterActionAfterDoor, previousPhase, completedFirstNight;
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
      closeWheel(false, false);
      if (bag.open) bag.close();
      if (cityBoard.open)cityBoard.close();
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
    const canContinue = Boolean(loadSave());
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
      doorAction=undefined;
      shelterAction=undefined;
      shelterActionAfterDoor=false;
      previousPhase=undefined;
      completedFirstNight=Boolean(point.shelter?.complete);
      await runtime.loadGameWorld({ ...point, continuing, shelter:point.shelter ?? newShelter(),
        onDamage: takeDamage, onDoorPrompt: showDoorAction, onShelterUpdate: showShelter,
        getInventory:()=>record?.inventory, onCityEvent: message=>{
          if(message)combatMessage(message);
          if(message?.includes(' €')&&ambienceScene)ambience.cue('contract');
          save();
        } });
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
      if (!continuing) $('game-back').textContent = 'Modifier le lieu';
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

  function save() {
    if (!record?.health) return;
    record.checkpoint = runtime?.gameCheckpoint() ?? record.checkpoint;
    if (!record.checkpoint) return;
    record.shelter = runtime?.gameShelterSnapshot() ?? record.shelter;
    record.career = runtime?.gameCitySnapshot() ?? record.career;
    const zombie = runtime?.gameZombieSnapshot();
    record.zombie = record.shelter ? zombie : zombie ?? record.zombie;
    record.doors = runtime?.gameDoorSnapshot() ?? record.doors;
    const saved = writeSave(record);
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

  function play(transition) {
    inventory.render(record.inventory);
    renderHealth();
    show('playing');
    shelterCard.hidden=!record.shelter;
    strikeButton.hidden=Boolean(record.shelter && previousPhase!=='night');
    refreshInteraction();
    if (transition) {
      handoffFrame.dataset.transition = transition;
      handoffFrame.hidden = false;
      handoffTimer = setTimeout(() => {
        handoffFrame.hidden = true;
        delete handoffFrame.dataset.transition;
      }, transition === 'door' ? 520 : 320);
    }
    runtime.setGameBindings(bindings);
    runtime.setGameControls(true);
    if (quickDemo) {
      performance.mark('zerana-demo-playable');
      quickDemo = false;
    }
    updateMinimap();
    save();
  }

  function takeDamage(amount) {
    record.health = Math.max(0, record.health - amount);
    renderHealth();
    animateHit('damage');
    combatMessage(`Touché. Vie : ${record.health}.`);
    if (record.health) return;
    runtime.setGameControls(false);
    show('defeated');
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

  function combatMessage(message) {
    combatStatus.textContent = message;
    clearTimeout(combatTimer);
    combatTimer = setTimeout(() => { combatStatus.textContent = ''; }, 1300);
  }

  function strike() {
    if (state !== 'playing' || bag.open || cityBoard.open || wheelInput) return;
    const result=runtime.strikeGameZombie();
    if (!result||result.missed) return;
    animateHit('hit');
    if(ambienceScene)ambience.cue(result.bonus?'contract':'punch');
    combatMessage(result.killed ? `Zombie à terre · +${result.earned} €${result.bonus?' avec la prime':''}` : 'Zombie touché.');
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

  function showDoorAction(action) {
    doorAction=action;
    refreshInteraction();
  }

  function refreshInteraction() {
    const doorLabel=doorAction ? doorAction==='open' ? 'Ouvrir la porte' : 'Fermer la porte' : '';
    const vehicle=runtime?.gameVehicleStatus();
    const walkingLabel=shelterActionAfterDoor && doorLabel ? doorLabel : shelterAction || doorLabel;
    const label=vehicle?.driving ? 'Sortir de la voiture' : walkingLabel || (vehicle?.nearby ? 'Monter en voiture' : '');
    doorButton.hidden=!label || state!=='playing';
    if (label && $('game-door-label').textContent!==label) $('game-door-label').textContent=label;
    const driving=state==='playing'&&Boolean(vehicle?.driving);
    ambience.drive(vehicle?.speedKmh??0,vehicle?.throttle??0,driving&&Boolean(ambienceScene));
    if (speedometer.hidden===driving) {
      speedometer.hidden=!driving;
      brakeButton?.setAttribute('aria-label',driving ? 'Freiner' : 'Sauter');
      if (brakeButton) brakeButton.textContent=driving ? 'Frein' : '↑';
    }
    if (driving) {
      const speed=`${vehicle.speedKmh} km/h`;
      if (speedometer.textContent!==speed) speedometer.textContent=speed;
      speedometer.toggleAttribute('data-traffic',vehicle.blocked==='traffic');
    }
  }

  function showShelter(status) {
    if (state!=='playing') return;
    const {phase,seconds,room,remaining,refuge,secured,complete,sheltered,carrying}=status;
    shelterCard.hidden=!room&&!refuge;
    strikeButton.hidden=phase!=='night';
    const label=phase==='night'?'Aube dans':'Nuit dans';
    const clock=`${label} ${Math.floor(seconds/60)}:${String(seconds%60).padStart(2,'0')}`;
    if ($('game-shelter-clock').textContent!==clock) $('game-shelter-clock').textContent=clock;
    shelterCard.dataset.phase=phase;
    shelterCard.toggleAttribute('data-complete',complete);
    const objective=complete ? 'Première nuit passée. Ton refuge est prêt.' :
      !refuge ? !room ? 'Entre dans une maison pour chercher un refuge.' :
        carrying ? 'Pose l’objet dans un espace libre, hors du tapis de repos.' :
        remaining ? `Déplace les objets qui encombrent le tapis de repos (${remaining}).` : 'Approche-toi du tapis pour établir ton refuge.' :
      room!==refuge ? 'Retourne dans ton refuge avant l’aube.' :
      remaining ? 'Dégage le coin de repos.' : !secured ? 'Ferme toutes les portes du refuge.' :
      phase==='night' ? sheltered<30 ? 'Reste à l’abri. Évite de faire du bruit.' : 'Tiens jusqu’à l’aube.' :
      'Le refuge est prêt. Reste à l’intérieur cette nuit.';
    if ($('game-shelter-objective').textContent!==objective) $('game-shelter-objective').textContent=objective;
    shelterAction=status.action;
    shelterActionAfterDoor=status.actionAfterDoor;
    refreshInteraction();
    if (phase!==previousPhase || track!==(phase==='night'?'night':'outdoors')) {
      track=phase==='night'?'night':'outdoors';
      syncAmbience();
      if (phase==='night' && phase!==previousPhase && ambienceScene) ambience.cue('night');
      previousPhase=phase;
    }
    if (complete && !completedFirstNight) {
      completedFirstNight=true;
      combatMessage('Mission accomplie · Un toit avant la nuit');
      save();
    }
  }

  function interactDoor() {
    if (state !== 'playing' || bag.open || wheelInput) return;
    if (runtime.gameVehicleStatus()?.driving) {
      const vehicle=runtime.interactGameVehicle();
      if (vehicle?.message) combatMessage(vehicle.message);
      if (vehicle?.action==='exited') save();
      refreshInteraction();
      return;
    }
    const interaction = runtime.interactShelter();
    const door = interaction ? null : runtime.toggleGameDoor();
    const result = interaction ?? (!door ? runtime.interactShelter(true) : null);
    if (result) {
      if (result.loot) {
        record.inventory.items[result.loot]=(record.inventory.items[result.loot]??0)+1;
        inventory.render(record.inventory);
      }
      if (result.spent) {
        record.inventory.items[result.spent]--;
        record.inventory=normalizeInventory(record.inventory);
        inventory.render(record.inventory);
      }
      if (result.noise && ambienceScene) ambience.cue('scrape');
      combatMessage(result.message);
      save();
    } else if (door === 'blocked') combatMessage('Écarte-toi de la porte.');
    else if (door) {
      if ($('game-sound').checked) ambience.cue('door');
      save();
    } else {
      const vehicle=runtime.interactGameVehicle();
      if (vehicle?.action==='entered') {
        combatMessage('Accélère et tourne avec les commandes de déplacement. Freine avec la commande de saut.');
        save();
        refreshInteraction();
      }
    }
  }

  function updateMinimap() {
    if (state === 'playing' && !document.hidden) {
      minimap.draw(runtime.gameMapView());
      refreshInteraction();
      renderCityHud();
    }
  }

  const cityFields=Object.fromEntries(['phase','money','objective','task','progress','summary','notice','abandon','night','garage-hint']
    .map(id=>[id,$('game-city-'+id)]));
  const euros=new Intl.NumberFormat('fr-FR',{maximumFractionDigits:0});
  const setText=(node,value)=>{ if(node.textContent!==value)node.textContent=value; };
  const money=value=>euros.format(value)+' €';
  const contractCards=Object.entries(CONTRACTS).map(([id,item])=>cityCard('contracts',item.label,item.description,()=>{
    const message=runtime.startGameContract(id);
    if(runtime.gameCityStatus()?.contract){
      save();
      cityBoard.close();
      combatMessage(message);
    }else setText(cityFields.notice,message);
  }));
  const garageCards=Object.entries(GARAGE).map(([id,item])=>cityCard('garage',item.label,item.detail,()=>{
    if(!runtime.selectGameRide(id))return;
    setText(cityFields.notice,item.label+' équipée.');
    save();
    renderCityBoard();
  }));

  function cityCard(list,title,description,select) {
    const button=document.createElement('button');
    button.type='button';
    const name=document.createElement('strong'), detail=document.createElement('span'), tag=document.createElement('em');
    name.textContent=title;
    detail.textContent=description;
    button.append(name,detail,tag);
    $('game-city-'+list).append(button);
    button.addEventListener('click',select);
    return {button,tag};
  }

  function renderCityHud() {
    const status=runtime.gameCityStatus();
    if(!status)return;
    const {phase,seconds,credits,contract,nightKills,camera}=status;
    const isNight=phase==='night';
    $('game-activity').dataset.phase=phase;
    setText(cityFields.phase,`${isNight?'Aube':'Nuit'} dans ${Math.floor(seconds/60)}:${String(seconds%60).padStart(2,'0')}`);
    setText(cityFields.money,money(credits));
    cityFields.objective.hidden=!isNight&&!contract;
    if(isNight){
      setText(cityFields.task,'Chasse de nuit');
      setText(cityFields.progress,nightKills?`${nightKills} éliminations · ${3-nightKills%3} pour la prochaine prime`:'3 éliminations pour la prime');
    }else if(contract){
      const {kind,index,distance,seconds}=contract;
      const config=CONTRACTS[kind];
      setText(cityFields.task,config.label);
      const step=kind==='courier'?(index===1?'Chargement':'Livraison'):
        kind==='taxi'?(index===1?'Prise en charge':'Dépose du passager'):`Balise ${index}/${config.stops}`;
      setText(cityFields.progress,`${step} · ${distance} m · ${seconds} s`);
    }
    $('game-camera').setAttribute('aria-pressed',String(camera==='first'));
  }

  function renderCityBoard() {
    const status=runtime.gameCityStatus();
    if(!status)return;
    const {phase,credits,jobs,kills,reputation,contract,ride,owned,hunts,rallyReady,finished}=status;
    setText(cityFields.summary,`${money(credits)} · Réputation ${reputation} · ${jobs} contrats · ${kills} zombies`);
    const night=phase==='night';
    cityBoard.dataset.phase=phase;
    contractCards.forEach(({button,tag},index)=>{
      const [id,item]=Object.entries(CONTRACTS)[index], locked=id==='rally'&&!rallyReady;
      button.disabled=night||Boolean(contract)||locked;
      setText(tag,locked?'À débloquer':`${money(item.reward)} · ${item.vehicle?'En voiture':'À pied'}`);
    });
    garageCards.forEach(({button,tag},index)=>{
      const [id,item]=Object.entries(GARAGE)[index];
      const selected=id===ride, acquired=owned.includes(id);
      button.disabled=selected||!acquired&&item.price>credits;
      button.toggleAttribute('data-selected',selected);
      setText(tag,selected?'Équipée':acquired?'Choisir':money(item.price));
    });
    cityFields.abandon.hidden=!contract;
    cityFields.night.disabled=night||Boolean(contract);
    setText(cityFields['garage-hint'],`Appelle la voiture avec ${keyName(bindings.summonVehicle[0])}, puis approche-toi et appuie sur ${keyName(bindings.interact[0])}.`);
    setText($('game-city-rally-status'),finished?'Défi de la Loire remporté. Les contrats restent ouverts.':
      rallyReady?'Le Défi de la Loire est disponible.':
      `Défi de la Loire · ${Math.min(jobs,3)}/3 contrats · ${Math.min(owned.length,2)}/2 voitures · ${Math.min(1,hunts)}/1 prime de nuit`);
  }

  function openCityBoard() {
    if(state!=='playing'||bag.open||cityBoard.open||wheelInput)return;
    runtime.setGameControls(false);
    setText(cityFields.notice,'');
    renderCityBoard();
    cityBoard.showModal();
  }

  function changeCamera() {
    const camera=runtime.toggleGameCamera();
    if(!camera)return;
    combatMessage(camera==='first'?'Vue subjective':'Vue à l’épaule');
    renderCityHud();
    save();
  }

  function summonRide() {
    const result=runtime.summonGameVehicle();
    if(result?.message)combatMessage(result.message);
    if(result?.action==='summoned')refreshInteraction();
  }

  $('game-city-open').addEventListener('click',openCityBoard);
  $('game-camera').addEventListener('click',changeCamera);
  cityBoard.addEventListener('close',()=>{ if(state==='playing'&&!bag.open)runtime.setGameControls(true); });
  cityFields.abandon.addEventListener('click',()=>{
    runtime.cancelGameContract();
    save();
    renderCityBoard();
    setText(cityFields.notice,'Contrat abandonné.');
  });
  cityFields.night.addEventListener('click',()=>{
    if(!runtime.waitForGameNight()){setText(cityFields.notice,'Arrête la voiture avant d’attendre le soir.');return;}
    cityBoard.close();
    save();
  });
  $('game-city-summon').addEventListener('click',()=>{
    cityBoard.close();
    runtime.setGameControls(true);
    summonRide();
  });

  function equipItem(id) {
    if (inventory.equip(id)) save();
  }

  function consumeSupply(id) {
    const supply=SUPPLIES[id];
    if (!supply || !record?.inventory.items[id]) return;
    if (record.health>=MAX_PLAYER_HEALTH) {
      $('game-inventory-status').textContent='Ta vie est déjà au maximum.';
      return;
    }
    if (--record.inventory.items[id]<=0) delete record.inventory.items[id];
    record.health=Math.min(MAX_PLAYER_HEALTH,record.health+supply.health);
    $('game-inventory-status').textContent=`${supply.label} utilisée.`;
    inventory.render(record.inventory);
    renderHealth();
    save();
  }

  function openWheel(input) {
    if (state !== 'playing' || bag.open || cityBoard.open || wheelInput) return;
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
    $('game-gi-label').hidden = !settings;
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
      ['strike', 'game-strike-key', strikeButton],
      ['interact', 'game-door-key', doorButton],
      ['cityBoard', 'game-city-open-key', $('game-city-open')],
      ['camera', 'game-camera-key', $('game-camera')],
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

  function resumeCheckpoint() {
    if (!record?.checkpoint) return showMenu();
    if (!record.health) record.health = MAX_PLAYER_HEALTH;
    void loadWorld({ ...record.checkpoint, zombie: record.zombie, doors: record.doors, shelter:record.shelter,career:record.career }, true);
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
    if (loadSave()) showModal('Nouvelle partie', {
      description: 'La sauvegarde actuelle sera remplacée au début de la nouvelle partie.',
      primary: 'Choisir une adresse', action: startDemo, secondary: 'Annuler', other: () => modal.close(),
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
    record = loadSave();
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
  $('game-back').addEventListener('click', () => {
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
  doorButton.addEventListener('click', interactDoor);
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
    if (cityBoard.open) {
      if(bindings.cityBoard.includes(event.code)){event.preventDefault();if(!event.repeat)cityBoard.close();}
      return;
    }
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
    const action = ['pause', 'quickSelect', 'inventory', 'strike', 'interact', 'summonVehicle','cityBoard','camera'].find(id => bindings[id].includes(event.code));
    if (!action) return;
    event.stopImmediatePropagation();
    event.preventDefault();
    if (event.repeat) return;
    if (action === 'pause') pause();
    else if (action === 'inventory') openBag();
    else if (action === 'strike') strike();
    else if (action === 'interact') interactDoor();
    else if (action === 'summonVehicle') summonRide();
    else if (action === 'cityBoard') openCityBoard();
    else if (action === 'camera') changeCamera();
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
    if (state === 'playing' && !bag.open && !cityBoard.open && !wheelInput) runtime.setGameControls(true);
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
      if (state === 'playing' && !bag.open && !cityBoard.open) runtime.setGameControls(true);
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
  openShopFromLink();
}
