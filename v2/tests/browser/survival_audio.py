"""Render the production street mixer in a fresh offline browser audio graph.
Pass the local Vite origin. This measures channel energy, not subjective sound.
"""

import array
import asyncio
import json
import os
import sys
import wave

from playwright.async_api import async_playwright


async def run():
    async with async_playwright() as pw:
        async with await pw.chromium.launch(
            executable_path=os.getenv("CHROMIUM_PATH")
        ) as browser:
            p = await browser.new_page()
            await p.goto(sys.argv[1] + "game/street-audio.mjs")
            traces = await p.evaluate("""async()=>{
              const {StreetAudio}=await import(location.href);
              const levels=[];
              for(const [x,closed,muted] of [[-.8,false,false],[.8,false,false],[.8,true,false],[.8,false,true]]){
                const c=new OfflineAudioContext(2,44100,44100);
                const master=c.createGain();
                master.gain.value=muted?0:1;
                master.connect(c.destination);
                const street=new StreetAudio(c,master,c.createBufferSource());
                const oscillator=c.createOscillator();
                oscillator.frequency.value=1470;
                oscillator.connect(street.source(x,-.6,closed,.5));
                oscillator.start(.10);
                oscillator.stop(.87);
                const result=await c.startRendering();
                levels.push([0,1].map(k=>{
                  const channel=result.getChannelData(k);
                  return Math.sqrt(channel.reduce((a,s)=>a+s*s,0)/channel.length)
                }));
              }
              return levels;
            }""")
            print(json.dumps(traces), flush=True)
            left, right, closed, mute = traces
            assert left[0] > left[1] and right[1] > right[0]
            assert 0 < max(closed) < max(right) * 0.46 and not any(mute)

            # Use the actual voices in a deterministic stereo scene. A caller
            # has a second pulse, a distant or masked voice is quieter.
            voices = await p.evaluate("""async()=>{
              const {StreetAudio}=await import(location.href);
              const {IntroAmbience}=await import('./ambience.mjs');
              const samples=[],random=Math.random;
              try{
                for(const [kind,x,m,dist,night,vol] of [
                  ['walker',-.8,false,4,true,.8],
                  ['screamer',.8,false,4,true,.8],
                  ['door',0,false,0,true,.8],
                  ['screamer',.8,true,4,true,.8],
                  ['screamer',.8,false,28,true,.8],
                  ['screamer',.8,false,4,false,.8],
                  ['screamer',.8,false,4,true,0]
                ]){
                  const hz=44100,c=new OfflineAudioContext(2,Math.round(hz*1.45),hz);
                  let seed=5;
                  Math.random=()=>((seed=Math.imul(seed,16807)>>>0)/4294967296);
                  const mix=new IntroAmbience({volume:vol});
                  mix.initialize(c);
                  mix.currentScene=night?'night':'street';
                  mix.master.gain.cancelScheduledValues(0);
                  mix.master.gain.value=vol;
                  mix.street=new StreetAudio(c,mix.master,mix.loop);
                  if(kind==='door')mix.cue('door');
                  else mix.notice(x,dist,1,-.6,m,kind);
                  const buf=await c.startRendering();
                  const channels=[0,1].map(k=>buf.getChannelData(k));
                  const energy=(a,start,end)=>Math.sqrt(a.slice(start,end).reduce((s,v)=>s+v*v,0)/(end-start));
                  samples.push({channels:channels.map(a=>energy(a,0,a.length)),
                    second:energy(channels[1],hz*.53,hz*.7),
                    pcm:samples.length<5?channels.map(a=>Array.from(a,x=>Math.round(x*32767))):null});
                }
              }finally{Math.random=random}
              return samples;
            }""")
            levels = [v.pop("pcm") for v in voices]
            print(json.dumps(voices), flush=True)
            left, right, door, blocked, far, day, muted = voices
            assert left["channels"][0] > left["channels"][1]
            assert right["channels"][1] > right["channels"][0]
            assert right["second"] > 4 * left["second"] > 0
            assert 0 < max(blocked["channels"]) < max(right["channels"]) * 0.6
            assert 0 < max(far["channels"]) < max(right["channels"]) * 0.4
            assert max(door["channels"]) > 0
            assert not any(day["channels"] + muted["channels"])
            if len(sys.argv) > 2:
                with wave.open(sys.argv[2], "wb") as clip:
                    clip.setparams((2, 2, 44100, 0, "NONE", "not compressed"))
                    for pair in levels[:5]:
                        pcm = array.array(
                            "h", (int(s) for frame in zip(*pair) for s in frame)
                        )
                        if sys.byteorder != "little":
                            pcm.byteswap()
                        clip.writeframes(pcm.tobytes())


if __name__ == "__main__":
    asyncio.run(run())
