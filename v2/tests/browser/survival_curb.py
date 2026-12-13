"""Replay nine sprint approaches at the Orléans kerb.
Usage: survival_curb.py BUILD_ROOT ROYALE_JOURNEY OUTPUT
Each pass uses a fresh starting pose. Only the player's view is steered after that.
"""

import asyncio
import functools
import http.server
import json
import math
import os
import pathlib
import sys
import threading

from game_streaming_smoke import playing, setup
from playwright.async_api import TimeoutError, async_playwright
from provider_smoke import QuietHandler

root, journey, out = map(pathlib.Path, sys.argv[1:4])
out.mkdir(exist_ok=True, parents=True)
entry = json.loads((journey / "interieur.json").read_text())["entry"]
h = entry["heading"]


def q(x, w):
    return dict(
        longitude=entry["longitude"]
        + (math.cos(h) * x + math.sin(h) * w)
        / (111320 * math.cos(math.radians(entry["latitude"]))),
        latitude=entry["latitude"] + (-math.sin(h) * x + math.cos(h) * w) / 111200,
        pitch=0.23,
    )


async def run(browser, url):
    c, p, e = await setup(
        browser,
        url,
        dict(**entry, source="mapbox"),
        allow_provider=True,
        extra_save=dict(
            camera="first",
            shelter=dict(seed=42, nightSeconds=300, changes=[], elapsed=1566),
        ),
    )
    await p.set_viewport_size(dict(width=1200, height=750))
    await p.locator("#game-continue").click()
    await playing(p, (9, 25))
    await p.wait_for_timeout(2300)
    fixture = "window.__ZERANA_REAL_DRIVE_FIXTURE__"
    stuck = []
    for i, offset in enumerate([0, -0.08, 0.08, -0.16, 0.16, -0.28, 0.28, 0.39, -0.39]):
        await p.evaluate(
            f"a=>{fixture}.visit(a)", dict(**q(-19.42, -2.35 + offset), heading=h)
        )
        goal = q(0, -2.35)
        await p.evaluate(f"a=>{fixture}.aimAt(a)", goal)
        await p.wait_for_timeout(200)
        await p.keyboard.down("ShiftLeft")
        await p.keyboard.down("KeyW")
        try:
            await p.wait_for_function(
                f"a=>{fixture}.aimAt(a).distance<.4", arg=goal, timeout=7600
            )
            if i == 0:
                await p.keyboard.up("KeyW")
                await p.wait_for_timeout(240)
                await p.screenshot(path=out / "return.jpg", quality=93)
            print(i, offset, "ok", flush=True)
        except TimeoutError:
            stuck.append(i)
            print(
                i,
                offset,
                await p.evaluate(
                    f"""a=>{{const {{boundaryBlocked,collisionLimited}}=window.__ZERANA_PLAYER_DEBUG__.state;return {{...{fixture}.aimAt(a),boundaryBlocked,collisionLimited}}}}""",
                    goal,
                ),
                flush=True,
            )
            await p.evaluate(f"a=>{fixture}.aimAt(a)", dict(goal, pitch=1.25))
            await p.wait_for_timeout(170)
            await p.screenshot(path=out / ("stuck" + str(i) + ".jpg"))
        finally:
            await p.keyboard.up("KeyW")
            await p.keyboard.up("ShiftLeft")
            await p.wait_for_timeout(160)
    assert not e, e
    await c.close()
    assert not stuck, stuck


async def main():
    with http.server.ThreadingHTTPServer(
        ("127.0.0.1", 0), functools.partial(QuietHandler, directory=root)
    ) as s:
        threading.Thread(target=s.serve_forever, daemon=True).start()
        async with async_playwright() as pw:
            async with await pw.chromium.launch(
                executable_path=os.environ.get("CHROMIUM_PATH"),
                args=["--use-gl=angle", "--use-angle=metal"],
            ) as b:
                await run(
                    b,
                    f"http://127.0.0.1:{s.server_port}/Zerana/v2/?weather=clear&fixed-resolution=1",
                )
        s.shutdown()


asyncio.run(main())
