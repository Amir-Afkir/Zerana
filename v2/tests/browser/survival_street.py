"""Cross rue Jeanne-d’Arc from the western end of its mapped axis."""

import asyncio
import functools
import http.server
import json
import math
import os
import sys
import threading
import time
from pathlib import Path

from game_streaming_smoke import playing, setup
from playwright.async_api import async_playwright
from provider_smoke import QuietHandler


async def run(url, out):
    async with async_playwright() as pw:
        async with await pw.chromium.launch(
            executable_path=os.getenv("CHROMIUM_PATH"),
            args=[
                "--use-gl=angle",
                "--use-angle=" + os.getenv("ZERANA_TEST_ANGLE", "metal"),
            ],
        ) as browser:
            lon, lat = 1.9029944, 47.901300
            h = math.atan2(
                (1.9090352 - lon) * math.cos(math.radians(lat)), 47.901820 - lat
            )
            pt = dict(
                longitude=lon, latitude=lat, source="mapbox", heading=h, pitch=0.04
            )
            c, p, errors = await setup(
                browser,
                url,
                pt,
                allow_provider=True,
                extra_save=dict(
                    camera="first",
                    shelter=dict(seed=42, elapsed=78, nightSeconds=300, changes=[]),
                ),
            )
            try:
                await p.set_viewport_size(dict(width=1200, height=750))
                await p.get_by_role("button", name="Continuer", exact=True).click()
                await playing(p, (9, 25))
                await p.wait_for_function(
                    "window.__ZERANA_STARTUP_DEBUG__?.fullWindowMs != null",
                    timeout=65000,
                )
                await p.evaluate(
                    """()=>{window.times=[];window.hitches=[];window.tasks=[];
                    if(PerformanceObserver.supportedEntryTypes.includes('longtask')){
                      new PerformanceObserver(e=>{for(const t of e.getEntries())
                        tasks.push([t.startTime,t.duration])}).observe({type:'longtask'});
                    }
                    requestAnimationFrame(function tick(t){
                      const dt=t-times.at(-1);
                      if(dt>32)hitches.push([t,dt,performance.now()-t,window.__ZERANA_STREAM_DEBUG__?.centerKey]);
                      times.push(t);requestAnimationFrame(tick);
                    })}"""
                )
                captures = []
                get = """()=>{const s=window.__ZERANA_STREAM_DEBUG__;return {key:s.centerKey,error:s.error,position:Object.values(window.__ZERANA_PLAYER_DEBUG__.state.ecefPosition)}}"""
                first = await p.evaluate(get)
                centers = set()
                n = 0
                start = time.monotonic()
                previous = -30
                await p.keyboard.down("ShiftLeft")
                await p.keyboard.down("KeyW")
                try:
                    while time.monotonic() - start < 100:
                        now = await p.evaluate(get)
                        centers.add(now["key"])
                        assert not now["error"]
                        dist = math.dist(now["position"], first["position"])
                        if dist >= n * 52 or dist > 450:
                            if "--no-shots" not in sys.argv:
                                before = await p.evaluate("performance.now()")
                                await p.screenshot(path=out / f"{n}.jpg")
                                captures.append(
                                    [n, before, await p.evaluate("performance.now()")]
                                )
                            print(n, round(dist, 2), len(centers), flush=True)
                            n += 1
                        if dist >= 450:
                            break
                        if dist <= previous + 0.1:
                            await p.screenshot(path=out / "stop.jpg")
                            break
                        previous = dist
                        await p.wait_for_timeout(950)
                finally:
                    await p.keyboard.up("KeyW")
                    await p.keyboard.up("ShiftLeft")
                a = await p.evaluate("window.times")
                dt = sorted(y - x for x, y in zip(a, a[1:]))
                result = dict(
                    meters=dist,
                    centers=len(centers),
                    fps=1000 * len(dt) / sum(dt),
                    p95=dt[int(0.95 * len(dt))],
                    p99=dt[int(0.99 * len(dt))],
                    slow=sum(x > 50 for x in dt),
                )
                print(result, flush=True)
                details = await p.evaluate("()=>({tasks,hitches})")
                (out / "traverse.json").write_text(
                    json.dumps(dict(**result, frames=a, captures=captures, **details))
                )
                assert not errors, errors
                assert dist >= 450 and len(centers) > 8
            finally:
                await c.close()


if __name__ == "__main__":
    root, out = map(Path, sys.argv[1:3])
    out.mkdir(exist_ok=True, parents=True)
    with http.server.ThreadingHTTPServer(
        ("127.0.0.1", 0), functools.partial(QuietHandler, directory=root)
    ) as srv:
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        asyncio.run(
            run(
                f"http://127.0.0.1:{srv.server_port}/Zerana/v2/?weather=clear&fixed-resolution=1",
                out,
            )
        )
        srv.shutdown()
