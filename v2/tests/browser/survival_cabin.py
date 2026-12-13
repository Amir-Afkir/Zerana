"""Cabin views in a seeded test district. Start from the same synthetic parking
slot in the fixture, substituting only the body, clock and known fuel level."""

import asyncio
import functools
import http.server
import json
import os
import sys
import threading
from pathlib import Path

from game_streaming_smoke import PARKING, playing, setup
from playwright.async_api import async_playwright
from provider_smoke import QuietHandler

read = "JSON.parse(localStorage['zerana.save'])"
sample = """async () => {
 const profile=window.__ZERANA_RENDER_PROFILE__;
 profile.reset();
 const stamps=[];
 for(let i=0;i<241;i++)stamps.push(await new Promise(requestAnimationFrame));
 const ms=stamps.slice(1).map((t,i)=>t-stamps[i]).sort((a,b)=>a-b);
 const {cpuMs,gpuMs,calls,triangles}=profile.snapshot();
 return {fps:240000/(stamps.at(-1)-stamps[0]), p95:ms[227], p99:ms[237], slow:ms.filter(x=>x>50).length,cpuMs,gpuMs,calls,triangles};
}"""


async def run(browser, url, out, cases):
    async def start(point, fleet=None, night=False):
        save = dict(
            camera="third",
            shelter=dict(
                seed=42, nightSeconds=300, elapsed=540 if night else 78, changes=[]
            ),
        )
        if fleet:
            save["fleet"] = fleet
        c, p, e = await setup(
            browser, url + ("storm" if night else "clear"), point, extra_save=save
        )
        await p.set_viewport_size(dict(width=1200, height=750))
        await p.locator("#game-continue").click()
        await playing(p)
        await p.wait_for_timeout(600)
        return c, p, e

    c, p, e = await start(PARKING)
    try:
        await p.get_by_role("button", name="Monter en voiture").wait_for(timeout=5000)
        await p.keyboard.press("KeyE")
        await p.get_by_role("button", name="Sortir de la voiture").wait_for(
            timeout=5000
        )
        await p.keyboard.press("Escape")
        source = await p.evaluate(read)
        assert not e and source["fleet"][0]["occupied"]
    finally:
        await c.close()
    results = {}
    for key in cases or ["hatchback", "estate", "cab", "cab-storm"]:
        body = key.split("-")[0]
        car = {
            **source["fleet"][0],
            "body": body,
            "fuel": 0.36,
            "condition": 0.87,
            "battery": 0.71,
            "tyres": 0.95,
        }
        c, p, e = await start(source["checkpoint"], [car], key.endswith("-storm"))
        try:
            await p.get_by_role("button", name="Sortir de la voiture").wait_for(
                timeout=5000
            )
            await p.keyboard.press("KeyC")
            await p.wait_for_timeout(2490)
            await p.screenshot(path=out / (key + ".png"))
            results[key] = await p.evaluate(sample)
            print(key, json.dumps(results[key]), flush=True)
            await p.keyboard.down("KeyW")
            await p.wait_for_timeout(1160)
            await p.screenshot(path=out / (key + "-drive.png"))
            await p.keyboard.up("KeyW")
            await p.keyboard.down("Space")
            await p.wait_for_timeout(1080)
            await p.keyboard.up("Space")
            await p.keyboard.press("KeyC")
            await p.wait_for_timeout(540)
            await p.screenshot(path=out / (key + "-chase.png"))
            assert not e, e
            (out / "stats.json").write_text(json.dumps(results, indent=2))
        finally:
            await c.close()


async def main():
    root, out = map(Path, sys.argv[1:3])
    out.mkdir(exist_ok=True, parents=True)
    with http.server.ThreadingHTTPServer(
        ("127.0.0.1", 0), functools.partial(QuietHandler, directory=root)
    ) as srv:
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        async with async_playwright() as pw:
            async with await pw.chromium.launch(
                executable_path=os.getenv("CHROMIUM_PATH"),
                args=[
                    "--use-gl=angle",
                    "--use-angle=" + os.getenv("ZERANA_TEST_ANGLE", "metal"),
                ],
            ) as browser:
                await run(
                    browser,
                    f"http://127.0.0.1:{srv.server_port}/Zerana/v2/?render-profile=1&fixed-resolution=1&weather=",
                    out,
                    sys.argv[3:],
                )
        srv.shutdown()


if __name__ == "__main__":
    asyncio.run(main())
