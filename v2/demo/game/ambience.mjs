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
  outdoors: { cutoff: 580, air: .027, hum: 47, drone: .002 },
  night: { cutoff: 280, air: .035, hum: 39, drone: .009 },
});

const CUES = Object.freeze({
  scrape: { bursts: [{ duration:.26, cutoff:490, gain:.16, type:'bandpass' }] },
  punch: { tones:[{duration:.13,frequency:[117,53],gain:.16,type:'triangle'}],
    bursts:[{duration:.105,cutoff:640,gain:.21,type:'bandpass'}] },
  contract: { tones:[{duration:.21,frequency:[392,389],gain:.07,type:'triangle'},
    {delay:.08,duration:.27,frequency:[523,520],gain:.075,type:'triangle'},
    {delay:.18,duration:.35,frequency:[659,658],gain:.07,type:'triangle'}] },
  night: { tones:[{ duration:.57, frequency:[85,54], gain:.065, type:'triangle' }],
    bursts:[{ delay:.17, duration:.42, cutoff:220, gain:.085 }] },
  wake: { tones: [
    { duration: .11, frequency: [658, 650], gain: .043 },
    { delay: .26, duration: .095, frequency: [656, 650], gain: .033 },
  ], bursts: [{ delay: .14, duration: .05, cutoff: 980, gain: .075, type: 'bandpass' }] },
  door: { tones: [
    { delay: .065, duration: .39, frequency: [266, 136], gain: .044, type: 'triangle' },
  ], bursts: [
    { duration: .07, cutoff: 1130, gain: .19, type: 'bandpass' },
    { delay: .078, duration: .41, cutoff: 460, gain: .13 },
  ] },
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
      loop.connect(filter).connect(air).connect(master);

      const hum = context.createOscillator();
      hum.frequency.value = 52;
      const drone = context.createGain();
      drone.gain.value = 0;
      hum.connect(drone).connect(master);
      loop.start();
      hum.start();

      Object.assign(this, { context, buffer, master, filter, air, hum, drone, loop });
      this.scene(this.currentScene);
    } catch {
      this.context = null;
      try { void context.close().catch(() => {}); } catch { /* Unsupported context. */ }
    }
  }

  scene(name) {
    this.currentScene = Object.hasOwn(SCENES, name) ? name : null;
    if (!this.context) return;
    try {
      const now = this.context.currentTime;
      const scene = SCENES[this.currentScene];
      if (!scene) {
        approach(this.master.gain, 0, now, .025);
        return;
      }
      approach(this.filter.frequency, scene.cutoff, now, .18);
      approach(this.air.gain, scene.air, now, .22);
      approach(this.hum.frequency, scene.hum, now, .22);
      approach(this.drone.gain, scene.drone, now, .22);
      approach(this.master.gain, this.volume, now, .06);
    } catch { /* The browser may have interrupted this context. */ }
  }

  cue(name) {
    if (!this.context || !this.currentScene || !Object.hasOwn(CUES, name)) return;
    try {
      const { tones, bursts } = CUES[name];
      const now = this.context.currentTime;
      for (const voice of tones) this.playVoice(voice, now);
      for (const voice of bursts) this.playVoice(voice, now);
    } catch { /* The scene can continue in silence. */ }
  }

  drive(speed,throttle,enabled) {
    if(!this.context)return;
    const {context,master}=this;
    if(!enabled&&!this.motor)return;
    if(this.lastDrive?.speed===speed&&this.lastDrive.throttle===throttle&&this.lastDrive.enabled===enabled)return;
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
      const gear=[0,24,43,69].filter(kmh=>speed>=kmh).at(-1)??0;
      const rpm=32+(speed-gear)*2.1+Math.abs(throttle)*11;
      approach(low.frequency,rpm,now,.095);
      approach(high.frequency,rpm*2.13,now,.1);
      approach(engine.gain,enabled ? .035+Math.abs(throttle)*.026 : 0,now,.08);
      approach(road.gain,enabled?Math.min(.045,speed/1500):0,now,.14);
      this.lastDrive={speed,throttle,enabled};
    }catch{ /* The browser may have interrupted this context. */ }
  }

  playVoice({ delay = 0, duration, gain, frequency, cutoff, type }, now) {
    const { context } = this;
    const start = now + delay;
    const stop = start + duration;
    const envelope = context.createGain();
    envelope.gain.setValueAtTime(0, start);
    envelope.gain.linearRampToValueAtTime(gain, start + Math.min(.022, duration / 4));
    envelope.gain.exponentialRampToValueAtTime(.0001, stop);
    envelope.connect(this.master);

    let node;
    let filter;
    if (frequency) {
      node = context.createOscillator();
      node.type = type ?? 'sine';
      node.frequency.setValueAtTime(frequency[0], start);
      node.frequency.exponentialRampToValueAtTime(frequency[1], stop);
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
