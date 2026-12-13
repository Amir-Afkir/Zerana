"""Run against the driving-benchmark build. No existing profile or save."""

import asyncio
import functools
import http.server
import json
import math
import os
import sys
import threading
from pathlib import Path

from flatiron_benchmark import CASES
from game_streaming_smoke import game_context, playing, setup
from playwright.async_api import async_playwright
from provider_smoke import QuietHandler


async def run(browser, url, case, out):
    night = case == "sectors"
    lon, lat, h, pitch = CASES["run22" if case == "return22" else "run5"]
    cam = dict(longitude=lon, latitude=lat, source="mapbox", heading=h, pitch=pitch)
    save = dict(
        camera="first",
        shelter=dict(
            seed=42,
            nightSeconds=300,
            changes=[],
            elapsed=6 * 780 + 511 if night else 78,
        ),
    )
    url += "?fixed-resolution=1&weather=" + ("storm" if night else "clear")
    rows = []

    async def open_game(context, p):
        await p.set_viewport_size(dict(width=1200, height=750))
        await p.get_by_role("button", name="Continuer", exact=True).click()
        await playing(p, (9, 25))
        await p.wait_for_function(
            "window.__ZERANA_STARTUP_DEBUG__?.fullWindowMs != null", timeout=65000
        )
        return await context.new_cdp_session(p)

    async def sample(force=False):
        if force:
            await p.wait_for_timeout(1450)
            await client.send("HeapProfiler.collectGarbage")
        info = await p.evaluate("""() => {
            const stream=window.__ZERANA_STREAM_DEBUG__;
            const night=window.__ZERANA_NIGHT_DEBUG__?.();
            return {key:stream.centerKey,shown:stream.shownKeys.length,switches:stream.windowSwitches,
                error:stream.error,heap:performance.memory?.usedJSHeapSize,
                textures:window.__ZERANA_TERRAIN_DEBUG__?.textures,
                geometries:window.__ZERANA_TERRAIN_DEBUG__?.geometries,
                foot:Object.values(window.__ZERANA_PLAYER_DEBUG__.state.ecefPosition),
                sectors:night?.sectors,actors:night?.active?.length}
        }""")
        if not rows:
            origin.extend(info["foot"])
        info["distance"] = round(math.dist(origin, info.pop("foot")), 2)
        if force:
            info["gc"] = True
        rows.append(info)
        assert not info["error"] and not errors, (info, errors)
        if night:
            groups = info["sectors"]
            assert sum(g["left"] for g in groups) == 41 and all(
                0 <= g["local"] <= g["left"] for g in groups
            ), info
            assert sum(g["local"] for g in groups) == info["actors"], info
        return info

    context, p, errors = await setup(
        browser, url, cam, allow_provider=True, extra_save=save
    )
    origin = []
    try:
        client = await open_game(context, p)
        start = await sample(True)
        await p.keyboard.down("ShiftLeft")
        for lap in range(1 if night else 3):
            await p.keyboard.down("KeyW")
            try:
                for _ in range(21):
                    await p.wait_for_timeout(900)
                    end = await sample()
                    if end["distance"] >= 115:
                        break
            finally:
                await p.keyboard.up("KeyW")
            await p.screenshot(path=out / (case + str(lap) + ".png"))
            assert end["distance"] > 92 and end["switches"] - start["switches"] >= 2, (
                end
            )
            if night:
                await p.keyboard.up("ShiftLeft")
                await p.keyboard.press("Escape")
                state = await context.storage_state()
                await context.close()
                context = await game_context(browser, storage_state=state)
                p = await context.new_page()
                p.on("pageerror", lambda error: errors.append(str(error)))
                await p.goto(url, wait_until="domcontentloaded")
                client = await open_game(context, p)
                resume = await sample(True)
                assert abs(resume["distance"] - end["distance"]) < 5
                break
            await p.keyboard.down("KeyS")
            try:
                for _ in range(100):
                    await p.wait_for_timeout(450)
                    end = await sample()
                    if end["distance"] < 4:
                        break
            finally:
                await p.keyboard.up("KeyS")
            start = await sample(True)
            assert start["distance"] < 5, start
        print(
            case,
            "PASS",
            len(rows),
            "max distance",
            max(x["distance"] for x in rows),
            "GC MiB",
            [round(x["heap"] / 2**20, 2) for x in rows if x.get("gc")],
            flush=True,
        )
    finally:
        (out / (case + ".json")).write_text(json.dumps(rows, indent=2))
        await context.close()


async def main(url, out):
    async with async_playwright() as pw:
        async with await pw.chromium.launch(
            executable_path=os.getenv("CHROMIUM_PATH"),
            args=[
                "--use-gl=angle",
                "--use-angle=" + os.getenv("ZERANA_TEST_ANGLE", "metal"),
                "--enable-precise-memory-info",
            ],
        ) as browser:
            for case in sys.argv[2:] or ["sectors", "roundtrip"]:
                await run(browser, url, case, out)


if __name__ == "__main__":
    root = Path(sys.argv[1])
    with http.server.ThreadingHTTPServer(
        ("127.0.0.1", 0), functools.partial(QuietHandler, directory=root)
    ) as srv:
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        asyncio.run(main(f"http://127.0.0.1:{srv.server_port}/Zerana/v2/", root))
        srv.shutdown()
