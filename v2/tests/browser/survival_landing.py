"""Walk to studio 102, search the desk and retrace the stairs to the street."""

import asyncio
import functools
import http.server
import math
import os
import sys
import threading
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
                longitude=1.90924,
                latitude=47.90184,
                source="mapbox",
                heading=h,
                pitch=-0.53,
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
                await p.wait_for_timeout(1600)
                fixture = "window.__ZERANA_REAL_DRIVE_FIXTURE__"
                homes = await p.evaluate(f"{fixture}.shelters()")
                from semoy_bakery_smoke import visit_approach

                key = "66182522"
                home = next(h for h in homes if f"/{key}/" in h["id"])
                await visit_approach(p, {**home["entry"], "edge": 0})
                await p.wait_for_timeout(450)
                await p.screenshot(path=out / "facade.png")
                await p.get_by_role(
                    "button", name="Ouvrir la porte", exact=True
                ).wait_for(timeout=4200)
                await p.keyboard.press("KeyE")
                await p.wait_for_function(
                    f"k=>{fixture}.inspectBuildings([k])[0].entrances.some(d=>d.progress>=.97)",
                    arg=key,
                    timeout=8700,
                )
                await p.keyboard.down("KeyW")
                try:
                    await p.wait_for_function(
                        f"k=>{fixture}.inspectBuildings([k])[0].occupied",
                        arg=key,
                        timeout=5200,
                    )
                    await p.wait_for_timeout(535)
                finally:
                    await p.keyboard.up("KeyW")
                await p.wait_for_timeout(430)
                await p.screenshot(path=out / "lobby.png")

                async def aim(leg):
                    return await p.evaluate(
                        f"a=>{fixture}.aimInside(...a)", [home["id"], leg]
                    )

                async def walk(leg):
                    state = await aim(leg)
                    print(leg, "start", state, flush=True)
                    await p.keyboard.down("KeyW")
                    try:
                        await p.wait_for_function(
                            f"a=>{fixture}.aimInside(...a).d<.14",
                            arg=[home["id"], leg],
                            timeout=14000
                            if leg in [0, "hall", "top", "lobby"]
                            else 6000,
                        )
                    except Exception:
                        print("stop", leg, await aim(leg), flush=True)
                        await p.screenshot(path=out / "stop.png")
                        raise
                    finally:
                        await p.keyboard.up("KeyW")
                    state = await aim(leg)
                    print(leg, "arrived", state, flush=True)
                    if leg in [0, 2, 4, 6, "hall", "inside"]:
                        await p.screenshot(path=out / f"leg-{leg}.png")
                    return state

                length = (await aim(0))["steps"]
                for i in range(length):
                    await walk(i)
                front = await walk("hall")
                assert abs(front["h"]) < 0.14
                await p.evaluate(
                    f"a=>{fixture}.aimInside(...a)", [home["id"], "inside"]
                )
                await p.get_by_role(
                    "button", name="Ouvrir la porte", exact=True
                ).wait_for(timeout=3100)
                await p.screenshot(path=out / "landing.png")
                await p.keyboard.press("KeyE")
                await p.wait_for_function(
                    f"id=>{fixture}.studio(id,1,1).open>.97", arg=home["id"]
                )
                assert (await walk("inside"))["inside"]
                assert not errors, errors
                await p.keyboard.press("KeyB")
                await p.wait_for_timeout(480)
                assert "STUDIO 102" in await p.locator("body").inner_text()
                await p.keyboard.press("KeyB")
                await p.wait_for_timeout(330)
                await walk("chair")
                await aim("desk")
                await (
                    p.locator("#game-door:visible")
                    .filter(has_text="Fouiller le bureau")
                    .wait_for(timeout=4200)
                )
                await p.keyboard.press("KeyE")
                await p.locator("#game-work:visible").wait_for(timeout=2000)
                await p.wait_for_timeout(420)
                await p.screenshot(path=out / "desk.png")
                await p.locator("#game-work").wait_for(state="hidden", timeout=5400)
                info = await p.evaluate(
                    f"id=>{fixture}.shelters().find(x=>x.id===id)", home["id"]
                )
                desk = next(
                    i["id"]
                    for i in info["items"]
                    if i["kind"] == "desk" and i.get("zone") == "Studio 102"
                )
                assert await p.evaluate(
                    "a=>JSON.parse(localStorage['zerana.save']).shelter.changes.some(c=>c.room===a[0]&&c.item===a[1]&&c.searched)",
                    [home["id"], desk],
                )
                print("Street to desk PASS", flush=True)
                for leg in [
                    "inside",
                    "hall",
                    "top",
                    *reversed(range(length - 1)),
                    "lobby",
                    "street",
                ]:
                    await walk(leg)
                await p.wait_for_timeout(400)
                await p.screenshot(path=out / "outside.png")
                assert not await p.evaluate(
                    f"k=>{fixture}.inspectBuildings([k])[0].occupied", key
                )
                assert not errors, errors
                print("Studio to street PASS", flush=True)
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
