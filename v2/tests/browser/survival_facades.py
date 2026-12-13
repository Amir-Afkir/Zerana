"""Street-level views with fixed camera, weather, clock and real footprints."""

import asyncio
import functools
import http.server
import json
import os
import sys
import threading
from pathlib import Path

from game_streaming_smoke import playing, setup
from playwright.async_api import async_playwright
from provider_smoke import QuietHandler
from semoy_bakery_smoke import FIXTURE

# Changes of viewpoint in metres along a public street, never inside a lot.
VIEWS = {
    "royale": (
        1.904086,
        47.89911,
        [(0, 0, 1.63, -0.31), (0, 3.8, 1.91, -0.4), (0, 0, -1.47, -0.28)],
    ),
    "jeanne": (
        1.90536,
        47.901458,
        [(0, 0, 0.1, -0.38), (3, 0, -0.52, -0.30), (0, 0, 3.14, -0.38)],
    ),
    "semoy": (
        1.94944,
        47.932017,
        [(0, 0, 0.34, -0.16), (0, 0, -1.5, -0.11), (0, 0, 2.4, -0.14)],
    ),
    "flatiron": (
        -73.990065,
        40.740898,
        [(0, 0, -1.2, -0.44), (0, 0, 2.0, -0.44), (0, 0, 1.68, -0.32)],
    ),
}


async def run(url, out, scenes):
    import math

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
                lon, lat, views = VIEWS[name]
                c, p, errors = await setup(
                    browser,
                    url + weather,
                    dict(
                        longitude=lon,
                        latitude=lat,
                        source="mapbox",
                        heading=views[0][2],
                        pitch=views[0][3],
                    ),
                    allow_provider=True,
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
                p.on(
                    "console",
                    lambda msg: (
                        errors.append(msg.text[:240])
                        if "Shader Error" in msg.text
                        else None
                    ),
                )
                try:
                    await p.set_viewport_size(dict(width=1200, height=750))
                    await p.get_by_role("button", name="Continuer", exact=True).click()
                    await playing(p, (9, 25))
                    await p.wait_for_function(
                        "window.__ZERANA_STARTUP_DEBUG__?.fullWindowMs != null",
                        timeout=85000,
                    )
                    await p.wait_for_timeout(1450)
                    samples = []
                    for i, (dx, dy, h, angle) in enumerate(views):
                        target = dict(
                            longitude=lon + dx / (111320 * math.cos(math.radians(lat))),
                            latitude=lat + dy / 111200,
                            heading=h,
                            pitch=angle,
                        )
                        await p.evaluate(f"a=>{FIXTURE}.visit(a)", target)
                        await p.wait_for_timeout(2150 if i == 0 else 490)
                        assert await p.evaluate(
                            "window.__ZERANA_PLAYER_DEBUG__.state.grounded"
                        )
                        await p.evaluate("window.__ZERANA_RENDER_PROFILE__.reset()")
                        await p.wait_for_timeout(1550)
                        profile = await p.evaluate(
                            "window.__ZERANA_RENDER_PROFILE__.snapshot()"
                        )
                        assert profile["drawingWidth"] == 1200
                        await p.screenshot(path=out / f"{scene}-{i}.png")
                        print(
                            scene,
                            i,
                            profile["calls"]["p50"],
                            profile["triangles"]["p50"],
                            profile["gpuMs"].get("p50"),
                            flush=True,
                        )
                        samples.append(profile)
                        assert not errors, errors[:1]
                    (out / f"{scene}.json").write_text(json.dumps(samples, indent=2))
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
                or [
                    "royale-clear",
                    "jeanne-clear",
                    "semoy-clear",
                    "flatiron-clear",
                    "royale-storm",
                ],
            )
        )
        srv.shutdown()
