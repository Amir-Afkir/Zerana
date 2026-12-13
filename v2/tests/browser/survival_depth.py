"""Fixed-image depth order A/B. Run with a driving-benchmark build."""

import asyncio
import functools
import http.server
import json
import os
import sys
import threading
from pathlib import Path

from flatiron_benchmark import CASES
from game_streaming_smoke import STREET, playing, setup
from playwright.async_api import async_playwright
from provider_smoke import QuietHandler


async def run(url, out, scenes):
    async with async_playwright() as pw:
        async with await pw.chromium.launch(
            executable_path=os.getenv("CHROMIUM_PATH"),
            args=[
                "--use-gl=angle",
                "--use-angle=" + os.getenv("ZERANA_TEST_ANGLE", "metal"),
            ],
        ) as browser:
            for scene in scenes:
                name, weather = scene.split("-")
                real = name != "district"
                if real:
                    lon, lat, h, pitch = CASES[name]
                    pt = dict(
                        longitude=lon,
                        latitude=lat,
                        source="mapbox",
                        heading=h,
                        pitch=pitch,
                    )
                else:
                    pt = STREET
                c, p, errors = await setup(
                    browser,
                    url + weather,
                    pt,
                    allow_provider=real,
                    extra_save=dict(
                        camera="first",
                        shelter=dict(
                            seed=42,
                            nightSeconds=300,
                            changes=[],
                            elapsed=540 if weather == "storm" else 78,
                        ),
                    ),
                )
                try:
                    await p.set_viewport_size(dict(width=1200, height=750))
                    await p.get_by_role("button", name="Continuer", exact=True).click()
                    await playing(p, (9, 25))
                    if real:
                        await p.wait_for_function(
                            "window.__ZERANA_STARTUP_DEBUG__?.fullWindowMs != null",
                            timeout=65000,
                        )
                    await p.wait_for_timeout(4100)
                    await p.screenshot(path=out / (scene + ".jpg"), quality=92)
                    await p.keyboard.press("Escape")
                    await p.locator('#game[data-state="paused"]').wait_for()
                    await p.wait_for_timeout(420)

                    async def sample(order, n=1):
                        return await p.evaluate(
                            "a=>window.__ZERANA_REAL_DRIVE_FIXTURE__.groundOrder(...a)",
                            [order, n],
                        )

                    await sample(0, 32)
                    ref = await sample(0)
                    change = await sample(2.5)
                    check = await sample(0)
                    print(
                        json.dumps(
                            dict(scene=scene, ref=ref, change=change, check=check)
                        ),
                        flush=True,
                    )
                    for order in [0, 2.5, 2.5, 0, 0, 2.5]:
                        result = await sample(order, 144)
                        print(json.dumps(dict(scene=scene, **result)), flush=True)
                    assert not errors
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
                f"http://127.0.0.1:{srv.server_port}/Zerana/v2/?render-profile=1&fixed-resolution=1&weather=",
                out,
                sys.argv[3:]
                or ["run22-clear", "run22-storm", "run5-clear", "district-clear"],
            )
        )
        srv.shutdown()
