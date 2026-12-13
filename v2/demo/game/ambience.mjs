import { engineNote } from './engine-note.mjs';
import { StreetAudio } from './street-audio.mjs';

const SCENES = Object.freeze({
  black: { cutoff: 125, air: .035, hum: 46, drone: .014 },
  hospital: { cutoff: 220, air: .023, hum: 77, drone: .012 },
  exit: { cutoff: 350, air: .043, hum: 64, drone: .011 },
  street: { cutoff: 520, air: .063, hum: 53, drone: .007 },
  ambush: { cutoff: 295, air: .054, hum: 61, drone: .025 },
  merchant: { cutoff: 285, air: .027, hum: 51, drone: .006 },
  journey: { cutoff: 145, air: .082, hum: 46, drone: .034 },
  radio: { cutoff: 365, air: .023, hum: 55, drone: .004 },
  arrival: { cutoff: 470, air: .018, hum: 48, drone: .002 },
  outdoors: { cutoff: 580, air: .032, hum: 47, drone: .002, call: 'birds' },
  dusk: { cutoff: 440, air: .044, hum: 45, drone: .006, call: 'crickets' },
  night: { cutoff: 280, air: .039, hum: 39, drone: .009, call: 'howl' },
});

const CUES = Object.freeze({
  pulse: { tones:[{duration:.16,frequency:[830,74],gain:.12,type:'triangle'},
    {duration:.21,frequency:[135,44],gain:.17}],
    bursts:[{duration:.085,cutoff:3100,gain:.14,type:'bandpass'}] },
  sweep: { bursts:[{duration:.17,cutoff:960,gain:.15,type:'bandpass'}] },
  bat: { tones:[{delay:.05,duration:.19,frequency:[164,42],gain:.22,type:'triangle'}],
    bursts:[{delay:.05,duration:.09,cutoff:1750,gain:.23,type:'bandpass'}] },
  scrape: { bursts: [{ duration:.26, cutoff:490, gain:.16, type:'bandpass' }] },
  punch: { tones:[{duration:.13,frequency:[117,53],gain:.16,type:'triangle'}],
    bursts:[{duration:.105,cutoff:640,gain:.21,type:'bandpass'}] },
  search: { bursts: [
    { duration: .17, cutoff: 1270, gain: .09, type: 'bandpass' },
    { delay: .09, duration: .21, cutoff: 2350, gain: .075, type: 'bandpass' },
    { delay: .24, duration: .06, cutoff: 850, gain: .16, attack: .003 },
  ], tones: [
    { delay: .24, duration: .13, frequency: [721, 693], gain: .027, attack: .003 },
  ] },
  reinforce: { tones: [
    { delay: .07, duration: .16, frequency: [190, 132], gain: .105, attack: .003, type: 'triangle' },
    { delay: .30, duration: .22, frequency: [174, 108], gain: .15, attack: .003, type: 'triangle' },
  ], bursts: [
    { duration: .15, cutoff: 630, gain: .11, type: 'bandpass' },
    { delay: .07, duration: .08, cutoff: 2200, gain: .20, attack: .002 },
    { delay: .30, duration: .12, cutoff: 1700, gain: .23, attack: .002 },
  ] },
  dawn: { tones: [
    { duration: 2.4, frequency: [293, 294], gain: .036, attack: .19 },
    { delay: .21, duration: 2.2, frequency: [441, 440], gain: .031, attack: .19 },
    { delay: .53, duration: 1.8, frequency: [589, 587], gain: .026, attack: .16 },
  ] },
  birds: { tones: [
    { duration: .18, frequency: [1680, 2480, 2130], gain: .009, attack: .06 },
    { delay: .21, duration: .25, frequency: [2210, 1710, 1450], gain: .008, attack: .075 },
    { delay: .68, duration: .15, frequency: [1460, 2160], gain: .005, attack: .05 },
  ] },
  crickets: { tones: [0, .068, .137, .45, .517, .582].map(delay => ({
    delay, duration: .055, frequency: [3640, 3950], gain: .004, attack: .018,
  })) },
  howl: { tones: [
    { duration: 2.8, frequency: [154, 198, 124], gain: .015, attack: .95 },
    { delay: .09, duration: 2.5, frequency: [311, 399, 245], gain: .005, attack: 1.06 },
  ], bursts: [
    { duration: 2.7, cutoff: 530, gain: .029, attack: .84, type: 'bandpass' },
  ] },
  alarm: { tones: [
    {duration:.48,frequency:[681,954,708],gain:.056,type:'triangle',attack:.026},
    {duration:.46,frequency:[862,1211,894],gain:.027,attack:.036},
  ] },
  // Two rising calls, a breath, then a falling reply. The timbre and
  // rhythm identify a summons even through a closed door.
  summons: { tones: [
    {duration:.39,frequency:[184,383,317],type:'triangle',gain:.095,attack:.047},
    {delay:.08,duration:.34,frequency:[379,761,611],gain:.033,attack:.063},
    {delay:.46,duration:.79,frequency:[230,454,103],type:'triangle',gain:.113,attack:.118},
    {delay:.52,duration:.58,frequency:[504,913,224],gain:.027,attack:.095},
  ], bursts: [
    {duration:.36,cutoff:1520,gain:.21,type:'bandpass',attack:.063},
    {delay:.48,duration:.84,cutoff:953,gain:.32,type:'bandpass',attack:.145},
  ] },
  growl: { tones: [
    { duration:.67, frequency:[73,104,46], type:'triangle', gain:.14, attack:.09 },
    { duration:.54, frequency:[139,191,91], type:'triangle', gain:.048, attack:.12 },
  ], bursts: [
    { duration:.26, cutoff:1370, gain:.25, type:'bandpass', attack:.065 },
    { delay:.07, duration:.75, cutoff:540, gain:.39, type:'bandpass', attack:.14 },
  ] },
  night: { tones:[{ duration:.57, frequency:[85,54], gain:.065, type:'triangle' }],
    bursts:[{ delay:.17, duration:.42, cutoff:220, gain:.085 }] },
  wake: { tones: [
    { duration: .11, frequency: [658, 650], gain: .043 },
    { delay: .26, duration: .095, frequency: [656, 650], gain: .033 },
  ], bursts: [{ delay: .14, duration: .05, cutoff: 980, gain: .075, type: 'bandpass' }] },
  creak: {tones:[
    {duration:1.04,frequency:[316,503,274],gain:.016,type:'triangle',attack:.25},
    {duration:.87,frequency:[653,995,566],gain:.007,attack:.21}],
    bursts:[{delay:.51,duration:.41,cutoff:1270,gain:.047,type:'bandpass'}]},
  glass: {
    tones:[1840,2600,3960,3100].map((hz,i)=>({delay:.056*i,duration:.19+i*.04,frequency:[hz,hz*.92],gain:.032})),
    bursts:[{duration:.24,cutoff:3700,gain:.21,type:'bandpass'},
      {delay:.19,duration:.48,cutoff:6100,gain:.063,type:'bandpass'}],
  },
  door: { tones: [
    { delay: .065, duration: .39, frequency: [266, 136], gain: .044, type: 'triangle' },
  ], bursts: [
    { duration: .07, cutoff: 1130, gain: .19, type: 'bandpass' },
    { delay: .078, duration: .41, cutoff: 460, gain: .13 },
  ] },
  doorThump: { tones:[{ duration:.15, frequency:[105,59], gain:.18, type:'triangle' }],
    bursts:[{ duration:.12, cutoff:390, gain:.24, type:'bandpass' }] },
  doorBreak: { tones:[{ duration:.27, frequency:[92,38], gain:.25, type:'triangle' }],
    bursts:[{ duration:.18, cutoff:1430, gain:.29, type:'bandpass' },
      { delay:.12, duration:.32, cutoff:510, gain:.22 }] },
  impact: { tones: [
    { duration: .21, frequency: [86, 38], gain: .31 },
  ], bursts: [{ duration: .17, cutoff: 330, gain: .32 }] },
  radio: { tones: [
    { delay: .12, duration: .12, frequency: [849, 782], gain: .05 },
  ], bursts: [
    { duration: .24, cutoff: 1500, gain: .21, type: 'bandpass' },
    { delay: .25, duration: .09, cutoff: 1020, gain: .095, type: 'bandpass' },
  ] },
  municipal: { tones: [
    { duration: .22, frequency: [528, 522], gain: .10, type: 'triangle' },
    { delay: .22, duration: .34, frequency: [664, 654], gain: .085, type: 'triangle' },
  ], bursts: [{ delay: .05, duration: .66, cutoff: 1160, gain: .08, type: 'bandpass' }] },
  engine: { tones: [
    { duration: .22, frequency: [45, 70], gain: .105, type: 'triangle' },
    { delay: .19, duration: .88, frequency: [91, 48], gain: .17, type: 'triangle' },
  ], bursts: [{ delay: .055, duration: .83, cutoff: 245, gain: .22 }] },
});

function approach(parameter, value, now, timeConstant) {
  parameter.cancelScheduledValues(now);
  parameter.setTargetAtTime(value, now, timeConstant);
}

// Atmosphere and cues are synthesized after the player's first gesture.
export class IntroAmbience {
  constructor({ volume = .55 } = {}) {
    this.volume = Number.isFinite(volume) ? Math.min(1, Math.max(0, volume)) : .55;
    this.currentScene = null;
  }

  unlock() {
    const Audio = globalThis.AudioContext ?? globalThis.webkitAudioContext;
    if (!Audio) return;
    try {
      if (!this.context) this.initialize(new Audio());
      void this.context.resume().catch(() => {});
    } catch { /* Audio availability never stops the intro. */ }
  }

  initialize(context) {
    try {
      const buffer = context.createBuffer(1, context.sampleRate * 3, context.sampleRate);
      const samples = buffer.getChannelData(0);
      for (let i = 0; i < samples.length; i++) samples[i] = Math.random() * 2 - 1;

      const master = context.createGain();
      master.gain.value = 0;
      master.connect(context.destination);

      const loop = context.createBufferSource();
      loop.buffer = buffer;
      loop.loop = true;
      const filter = context.createBiquadFilter();
      filter.frequency.value = 120;
      const air = context.createGain();
      air.gain.value = 0;
      const wind = context.createStereoPanner?.() ?? master;
      if (wind !== master) wind.connect(master);
      loop.connect(filter).connect(air).connect(wind);

      const hum = context.createOscillator();
      hum.frequency.value = 52;
      const drone = context.createGain();
      drone.gain.value = 0;
      hum.connect(drone).connect(master);
      loop.start();
      hum.start();

      Object.assign(this, { context, buffer, master, filter, air, wind, hum, drone, loop });
      this.scene(this.currentScene);
    } catch {
      this.context = null;
      try { void context.close().catch(() => {}); } catch { /* Unsupported context. */ }
    }
  }

  scene(name) {
    clearTimeout(this.windTimer);
    const previous = SCENES[this.currentScene];
    this.street?.quiet();
    this.currentScene = Object.hasOwn(SCENES, name) ? name : null;
    if (!this.context) return;
    try {
      const now = this.context.currentTime;
      const scene = SCENES[this.currentScene];
      if (!scene) {
        approach(this.master.gain, 0, now, .025);
        return;
      }
      const fade = previous !== scene && previous?.call && scene.call ? 1.6 : .22;
      if (this.wind.pan) approach(this.wind.pan, 0, now, fade);
      approach(this.filter.frequency, scene.cutoff, now, fade);
      approach(this.air.gain, scene.air, now, fade);
      approach(this.hum.frequency, scene.hum, now, fade);
      approach(this.drone.gain, scene.drone, now, fade);
      approach(this.master.gain, this.volume, now, .06);
      if (scene.call && this.volume > 0) this.scheduleWind(scene);
    } catch { /* The browser may have interrupted this context. */ }
  }

  // Reuse the filtered air loop. Only the occasional distant call needs new voices.
  scheduleWind(scene) {
    this.windTimer = setTimeout(() => {
      if (this.context.state === 'closed' || SCENES[this.currentScene] !== scene) return;
      this.scheduleWind(scene);
      if (this.context.state !== 'running') return;
      const now = this.context.currentTime;
      const gust = .7 + Math.random() * .65;
      approach(this.filter.frequency, scene.cutoff * gust, now, 1.5);
      approach(this.air.gain, scene.air * gust, now, 1.1);
      if (this.wind.pan) approach(this.wind.pan, Math.random() - .5, now, 1.8);
      const event=Math.random();
      if(this.street&&this.urbanEcho>.04&&event<.26){
        const pan=Math.random()*1.8-.9;
        const output=this.street.source(pan,-Math.sqrt(1-pan*pan),true,.42);
        this.cue(event<.12?'doorThump':'creak',output,.81+Math.random()*.32);
      }else if(event>.58)this.cue(scene.call,this.wind,.89+Math.random()*.22);
    }, 5000 + Math.random() * 6500);
  }

  cue(name, output = this.master, pitch = 1) {
    if (!this.context || !this.currentScene || !this.volume || !Object.hasOwn(CUES, name)) return;
    try {
      const { tones = [], bursts = [] } = CUES[name];
      const now = this.context.currentTime;
      for (const voice of tones) this.playVoice(voice, now, output, pitch);
      for (const voice of bursts) this.playVoice(voice, now, output, pitch);
    } catch { /* The scene can continue in silence. */ }
  }

  environment(dt,weather,inside,driving,speed,grounded,effort,surface,room,stress=0){
    if(!this.context||!this.currentScene||!this.volume||this.unavailable)return;
    try{
      this.street??=new StreetAudio(this.context,this.master,this.loop);
      this.urbanEcho=inside?0:room;
      this.street.update(dt,weather,inside,driving,speed,grounded,effort,surface,room,(voice,out)=>this.playVoice(voice,this.context.currentTime,out,1),stress);
    }catch{this.unavailable=true;}
  }

  alarm(pan,distance,depth,blocked){
    if(!this.street||this.unavailable||!this.volume)return;
    this.cue('alarm',this.street.source(pan,depth,blocked,1/(1+distance*.09)));
  }

  notice(pan, distance, profile,depth=-1,occluded=false,kind,elevation=0) {
    const call=kind==='screamer'?'summons':'growl';
    const pitch=({brute:.63,screamer:1,crawler:.76,stalker:1.08,sleeper:.87,walker:1,runner:1.21})[kind]??[.87,1,1.21][profile]??1;
    if (!this.context || this.currentScene !== 'night' || !this.volume) return;
    const gain=kind==='screamer'?Math.max(.09,1-distance/36):Math.max(.18,1-distance/19);
    if(this.street&&!this.unavailable){
      const source=this.street.source(pan,depth,occluded,gain,elevation);
      this.cue(call,source,pitch);
      return;
    }
    const level = this.context.createGain();
    level.gain.value = gain;
    const direction = this.context.createStereoPanner?.();
    if (direction) {
      direction.pan.value = pan * .88;
      level.connect(direction).connect(this.master);
    } else level.connect(this.master);
    this.cue(call, level, pitch);
  }

  drive(speed,throttle,enabled,body='hatchback',powered=true,cabin=false) {
    if(!this.context)return;
    const {context,master}=this;
    if(!enabled&&!this.motor)return;
    if(this.lastDrive?.speed===speed&&this.lastDrive.throttle===throttle&&this.lastDrive.enabled===enabled&&
        this.lastDrive.body===body&&this.lastDrive.powered===powered&&this.lastDrive.cabin===cabin)return;
    try {
      if(!this.motor){
        const low=context.createOscillator(),high=context.createOscillator();
        const engine=context.createGain(),road=context.createGain(),filter=context.createBiquadFilter();
        low.type='triangle';high.type='sine';
        engine.gain.value=0;road.gain.value=0;
        filter.type='bandpass';filter.frequency.value=590;filter.Q.value=.7;
        low.connect(engine);high.connect(engine);engine.connect(master);
        this.loop.connect(filter).connect(road).connect(master);
        low.start();high.start();
        this.motor={low,high,engine,road};
      }
      const {low,high,engine,road}=this.motor;
      const now=context.currentTime;
      const rpm=engineNote(body,speed,throttle);
      approach(low.frequency,rpm,now,.095);
      approach(high.frequency,rpm*(body==='estate'?2:body==='cab'?2.08:2.13),now,.1);
      approach(engine.gain,enabled&&powered ? (cabin?.024:.035)+Math.abs(throttle)*.026 : 0,now,.08);
      approach(road.gain,enabled?Math.min(.045,speed/(cabin?2120:1500)):0,now,.14);
      this.lastDrive={speed,throttle,enabled,body,powered,cabin};
    }catch{ /* The browser may have interrupted this context. */ }
  }

  playVoice({ delay = 0, duration, gain, frequency, cutoff, type, attack }, now, output, pitch) {
    const { context } = this;
    const start = now + delay;
    const stop = start + duration;
    const envelope = context.createGain();
    envelope.gain.setValueAtTime(0, start);
    envelope.gain.linearRampToValueAtTime(gain, start + (attack ?? Math.min(.022, duration / 4)));
    envelope.gain.exponentialRampToValueAtTime(.0001, stop);
    envelope.connect(output);

    let node;
    let filter;
    if (frequency) {
      node = context.createOscillator();
      node.type = type ?? 'sine';
      node.frequency.setValueAtTime(frequency[0] * pitch, start);
      if (frequency.length === 3) node.frequency.exponentialRampToValueAtTime(frequency[1] * pitch, start + duration / 2);
      node.frequency.exponentialRampToValueAtTime(frequency.at(-1) * pitch, stop);
      node.connect(envelope);
      node.start(start);
    } else {
      node = context.createBufferSource();
      node.buffer = this.buffer;
      filter = context.createBiquadFilter();
      filter.type = type ?? 'lowpass';
      filter.frequency.value = cutoff;
      node.connect(filter).connect(envelope);
      node.start(start, Math.random() * (this.buffer.duration - duration));
    }
    node.onended = () => {
      node.disconnect();
      filter?.disconnect();
      envelope.disconnect();
    };
    node.stop(stop);
  }
}
