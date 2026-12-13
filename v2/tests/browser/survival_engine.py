"""Render three reproducible examples of the actual motor mix in Chrome.
Test stationary engine failure, muted driving, throttle and cockpit attenuation.
"""

import array
import asyncio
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
            await p.goto(sys.argv[1] + "game/ambience.mjs")
            data = await p.evaluate("""async()=>{
              const {IntroAmbience}=await import(location.href);
              const levels=[],original=Math.random;
              try{
                for(const [model,active,kmh,muted,inside] of [
                  ['hatchback',true,18,false,true],['estate',true,18,false,true],
                  ['cab',true,18,false,true],['cab',true,18,false,false],
                  ['cab',false,0,false,true],['cab',true,18,true,true],
                  ['cab',false,18,false,true]
                ]){
                  const hz=44100,c=new OfflineAudioContext(1,hz*2,hz);
                  let seed=5;
                  Math.random=()=>((seed=Math.imul(seed,16807)>>>0)/4294967296);
                  const mix=new IntroAmbience({volume:.8});
                  mix.initialize(c);
                  mix.master.gain.cancelScheduledValues(0);
                  mix.master.gain.value=muted?0:.8;
                  // Enable both paths from entry.mjs. Keep background, weather
                  // and breathing silent so a stalled vehicle cannot be masked.
                  mix.currentScene='street';
                  mix.environment(1/60,{rain:0,wind:0},false,true,kmh/3.6,true,0,'stone',0);
                  if(!mix.street || mix.unavailable)throw Error('street mix unavailable');
                  mix.drive(kmh,1,true,model,active,inside);
                  const buf=await c.startRendering();
                  const channel=buf.getChannelData(0);
                  const tail=channel.slice(hz);
                  const rms=Math.sqrt(tail.reduce((s,v)=>s+v*v,0)/tail.length);
                  const phase=mix.motor.low.frequency.value;
                  levels.push({model,rms,phase,signal:levels.length<3?Array.from(channel,(v,i)=>
                      Math.round(v*32767*Math.min(1,i/1500,(channel.length-i)/3300))):null});
                }
              }finally{Math.random=original}
              return levels;
            }""")
            samples = [d.pop("signal") for d in data]
            print(data, flush=True)
            assert len({round(d["phase"]) for d in data[:3]}) == 3
            assert 0 < data[2]["rms"] < data[3]["rms"]
            assert data[4]["rms"] == data[5]["rms"] == 0
            assert 0 < data[6]["rms"] < data[2]["rms"]
            if len(sys.argv) > 2:
                with wave.open(sys.argv[2], "wb") as clip:
                    clip.setparams((1, 2, 44100, 0, "NONE", "not compressed"))
                    for row in samples[:3]:
                        pcm = array.array("h", map(int, row))
                        if sys.byteorder != "little":
                            pcm.byteswap()
                        clip.writeframes(pcm.tobytes())


if __name__ == "__main__":
    asyncio.run(run())
