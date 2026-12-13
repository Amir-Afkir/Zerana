"""Measure draws while paused in a synthetic street. Exercise resizing and resuming."""

import asyncio
import functools
import http.server
import json
import os
import sys
import threading
from pathlib import Path

from game_streaming_smoke import STREET, playing, setup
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
            c, p, errors = await setup(
                browser,
                url,
                STREET,
                extra_save=dict(
                    camera="first",
                    shelter=dict(seed=42, nightSeconds=300, changes=[], elapsed=78),
                ),
            )
            try:
                await p.get_by_role("button", name="Continuer", exact=True).click()
                first = await playing(p)
                await p.wait_for_timeout(650)
                await p.evaluate("""()=>{
                  const gl=document.querySelector('#viewport canvas[aria-label="Terrain 3D"]').getContext('webgl2');
                  window.draws=0;
                  for(const key of ['drawArrays','drawElements','drawArraysInstanced','drawElementsInstanced']){
                    const draw=gl[key].bind(gl);
                    gl[key]=(...args)=>{window.draws++;return draw(...args)};
                  }
                }""")

                async def measure(label):
                    await p.wait_for_timeout(350)
                    await p.evaluate("window.draws=0")
                    await p.wait_for_timeout(1500)
                    n = await p.evaluate("window.draws")
                    print(label, n, flush=True)
                    return n

                assert await measure("playing") > 0
                await p.keyboard.press("Escape")
                await p.locator('#game[data-state="paused"]').wait_for()
                stopped = await measure("pause")
                await p.set_viewport_size(dict(width=920, height=500))
                await p.wait_for_timeout(500)
                await p.screenshot(path=out / "resize.jpg", quality=90)
                await p.get_by_role("button", name="Reprendre", exact=True).click()
                assert (await playing(p))["revision"] == first["revision"]
                assert await measure("resume") > 0
                await p.keyboard.press("KeyB")
                await p.wait_for_function('document.querySelector("#game-bag").open')
                bag = await measure("bag")
                await p.keyboard.press("KeyB")
                await p.wait_for_function('!document.querySelector("#game-bag").open')
                start = await p.evaluate(
                    "Object.values(window.__ZERANA_PLAYER_DEBUG__.state.ecefPosition)"
                )
                await p.keyboard.down("KeyW")
                await p.wait_for_timeout(920)
                await p.keyboard.up("KeyW")
                dist = await p.evaluate(
                    "a=>Math.hypot(...Object.values(window.__ZERANA_PLAYER_DEBUG__.state.ecefPosition).map((v,i)=>v-a[i]))",
                    start,
                )
                await p.screenshot(path=out / "resume.jpg", quality=90)
                print(
                    json.dumps(dict(paused=stopped, bag=bag, distance=dist)), flush=True
                )
                assert dist > 1 and not errors
                assert stopped == bag == 0
            finally:
                await c.close()


if __name__ == "__main__":
    root, out = map(Path, sys.argv[1:3])
    out.mkdir(exist_ok=True, parents=True)
    with http.server.ThreadingHTTPServer(
        ("127.0.0.1", 0), functools.partial(QuietHandler, directory=root)
    ) as srv:
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        asyncio.run(run(f"http://127.0.0.1:{srv.server_port}/Zerana/v2/", out))
        srv.shutdown()
