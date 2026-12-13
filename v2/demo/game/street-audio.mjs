const clips={
  wood:['wood01','wood02','wood03'], stone:['stone01'], leaves:['leaves01','leaves02'],
  snow:['snow01','snow04','snow07','snow09'],gravel:['gravel'],mud:['mud02'],
};
const files=import.meta.glob('../assets/audio/*.ogg',{eager:true,query:'?url',import:'default'});

// All acoustic sources feed the existing master to honour pause, volume and mute.
// Short, asymmetrical early reflections preserve direction at the initial attack.
export class StreetAudio {
  constructor(context,master,noise){
    this.context=context;
    this.master=master;
    this.clips=new Map();
    this.echo=context.createGain();
    this.echo.gain.value=0;
    for(const [seconds,pan] of [[.056,-.64],[.093,.57],[.153,-.26]]){
      const delay=context.createDelay(.2),panner=context.createStereoPanner();
      delay.delayTime.value=seconds;
      panner.pan.value=pan;
      this.echo.connect(delay).connect(panner).connect(master);
    }
    const layer=(hz,type)=>{
      const level=context.createGain(),filter=context.createBiquadFilter();
      filter.frequency.value=hz;
      filter.type=type;
      level.gain.value=0;
      noise.connect(filter).connect(level).connect(master);
      return level.gain;
    };
    this.rain=layer(2600,'lowpass');
    this.gust=layer(196,'bandpass');
    this.breath=layer(790,'bandpass');
    this.distance=this.interval=this.step=0;
  }
  quiet(){
    for(const param of [this.gust,this.breath,this.rain,this.echo.gain])
      param.setTargetAtTime(0,this.context.currentTime,.075);
  }
  load(name){
    if(this.clips.has(name))return;
    this.clips.set(name,null);
    fetch(files['../assets/audio/'+name+'.ogg']).then(response=>response.arrayBuffer())
      .then(data=>this.context.decodeAudioData(data)).then(buffer=>this.clips.set(name,buffer))
      .catch(()=>{}); // The filtered footfall also covers browsers without Vorbis.
  }
  source(x,z,occluded,gain,elevation=0){
    const c=this.context,filter=c.createBiquadFilter(),level=c.createGain(),pan=c.createPanner();
    filter.frequency.value=occluded?720:11500;
    level.gain.value=gain*(occluded?.46:1);
    pan.panningModel='HRTF';
    pan.rolloffFactor=0;
    pan.positionX.value=x;
    pan.positionZ.value=z;
    pan.positionY.value=elevation;
    filter.connect(level).connect(pan).connect(this.master);
    pan.connect(this.echo);
    return filter;
  }
  update(dt,weather,inside,driving,speed,grounded,effort,surface,room,play,stress=0){
    const c=this.context,now=c.currentTime;
    // A soft double pulse is local to the player. Keep it off the echo
    // bus and schedule only one beat at a time so pausing stops the cue.
    if(stress>.55){
      this.beatIn=(this.beatIn??0)-dt;
      if(this.beatIn<=0){
        this.beatIn=.82-.35*stress;
        const gain=(stress-.55)*.155;
        play({duration:.16,frequency:[81,52],gain,attack:.019},this.master);
        play({delay:.135,duration:.13,frequency:[69,42],gain:gain*.62,attack:.015},this.master);
      }
    }else this.beatIn=0;
    this.interval-=dt;
    if(this.interval<=0){
      this.interval=.12;
      const damp=inside?(room<.10?.49:.23):driving?.42:1;
      const target=(param,value)=>param.setTargetAtTime(value,now,.095);
      target(this.rain,weather.rain*.119*damp);
      target(this.gust,weather.wind*.078*damp);
      target(this.echo.gain,room);
      // IntroAmbience.drive owns the engine and rolling noise. The street
      // mix only attenuates weather in the car, even when it loses power.
      target(this.breath,effort*.059*(.56+.44*Math.sin(now*6.3)));
      if(weather.thunder&&!this.thunder)play({duration:2.24,cutoff:114,gain:.81,attack:.16},this.master);
      this.thunder=weather.thunder;
      if(!driving)for(const clip of clips[surface])this.load(clip);
    }
    if(!grounded||driving||speed<.25){this.distance=0;return;}
    this.distance+=Math.min(.1,dt)*speed;
    const stride=speed>3?1.43:.71;
    if(this.distance<stride)return;
    this.distance%=stride;
    const choices=clips[surface];
    const buffer=this.clips.get(choices[(this.step++)%choices.length]);
    const level=c.createGain();
    level.gain.value=(speed>3?.43:.29)*(1-.28*weather.rain);
    level.connect(this.master);
    level.connect(this.echo);
    if(!buffer){
      play({duration:.11,cutoff:surface==='wood'?510:890,gain:.37},level);
      return;
    }
    const node=c.createBufferSource();
    node.buffer=buffer;
    node.playbackRate.value=.94+.025*(this.step%5)+(speed>3?.10:0);
    node.connect(level);
    node.onended=()=>{node.disconnect();level.disconnect();};
    node.start(now,0,Math.min(buffer.duration,.38));
  }
}
