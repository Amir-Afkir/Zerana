"""Inject an isolated network fault at Flatiron. Never log query strings."""

import asyncio
import functools
import http.server
import json
import os
import sys
import threading
from pathlib import Path

from flatiron_benchmark import CASES
from game_streaming_smoke import setup
from playwright.async_api import async_playwright
from provider_smoke import QuietHandler


async def scenario(browser, url, out, fault):
    lon, lat, heading, pitch = CASES["run22"]
    context, page, errors = await setup(
        browser,
        url,
        dict(
            longitude=lon, latitude=lat, source="mapbox", heading=heading, pitch=pitch
        ),
        allow_provider=True,
        extra_save=dict(
            camera="first",
            shelter=dict(seed=42, nightSeconds=300, changes=[], elapsed=540),
        ),
    )
    target = None
    requests = 0

    async def route_request(route):
        nonlocal target, requests
        path = route.request.url.split("?")[0]
        if target is None and path.endswith(".vector.pbf"):
            target = path
        if target != path:
            await route.continue_()
            return
        requests += 1
        if requests == 1 or fault in ("denied", "permanent", "limited"):
            if fault == "disconnect":
                await route.abort("connectionreset")
            else:
                await route.fulfill(
                    status={"denied": 403, "permanent": 404, "limited": 429}.get(
                        fault, 503
                    ),
                    headers={"Access-Control-Allow-Origin": "*"},
                    body="Unavailable",
                )
        else:
            await route.continue_()

    try:
        await context.route("https://api.mapbox.com/**", route_request)
        await page.set_viewport_size(dict(width=1200, height=750))
        await page.get_by_role("button", name="Continuer", exact=True).click()
        await page.locator(
            '#game[data-state="playing"], #game[data-state="error"]'
        ).wait_for(timeout=90000)
        state = await page.locator("#game").get_attribute("data-state")
        if state == "playing":
            await page.wait_for_function(
                "window.__ZERANA_STARTUP_DEBUG__?.fullWindowMs != null", timeout=60000
            )
        report = await page.evaluate("""()=>({
            reason:document.querySelector('#status').textContent.match(/^(?:ROAD|PROVIDER|STREAM)_[A-Z_]+$/)?.[0],
            retries:window.__ZERANA_STARTUP_DEBUG__?.recoveries,
            http:window.__ZERANA_STREAM_DEBUG__?.httpActual,
            ready:window.__ZERANA_GAME_VIEW_DEBUG__?.ready,
            cells:window.__ZERANA_STREAM_DEBUG__?.shownKeys?.length,
            grounded:window.__ZERANA_PLAYER_DEBUG__?.state?.grounded,
            generic:document.querySelector('#game-line').textContent.startsWith('Impossible de préparer un point')
        })""")
        print(
            json.dumps(dict(fault=fault, state=state, requests=requests, **report)),
            flush=True,
        )
        await page.screenshot(path=out / (fault + ".jpg"), quality=88)
        assert not errors and requests > 0
        if fault in ("temporary", "disconnect"):
            assert (
                state == "playing"
                and requests == 2
                and report["ready"]
                and report["grounded"]
            )
            assert (
                report["retries"] == 1
                and report["http"] <= 256
                and report["cells"] == 25
            )
        else:
            assert state == "error" and requests == 1 and not report["generic"]
            reason, message = {
                "denied": ("ROAD_PROVIDER_AUTH", "Le fournisseur a refusé"),
                "limited": ("ROAD_RATE_LIMIT", "temporairement indisponibles"),
                "permanent": ("ROAD_PROVIDER_HTTP", "Une partie de la carte manque"),
            }[fault]
            assert report["reason"] == reason
            assert message in await page.locator("#game-line").inner_text()
    finally:
        await context.close()


async def run(url, out, cases):
    async with async_playwright() as pw:
        async with await pw.chromium.launch(
            executable_path=os.getenv("CHROMIUM_PATH"),
            args=[
                "--use-gl=angle",
                "--use-angle=" + os.getenv("ZERANA_TEST_ANGLE", "metal"),
            ],
        ) as browser:
            for case in cases:
                await scenario(browser, url, out, case)


if __name__ == "__main__":
    root, out = map(Path, sys.argv[1:3])
    out.mkdir(exist_ok=True, parents=True)
    with http.server.ThreadingHTTPServer(
        ("127.0.0.1", 0), functools.partial(QuietHandler, directory=root)
    ) as srv:
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        asyncio.run(
            run(
                f"http://127.0.0.1:{srv.server_port}/Zerana/v2/?weather=storm&fixed-resolution=1",
                out,
                sys.argv[3:]
                or ["temporary", "disconnect", "denied", "limited", "permanent"],
            )
        )
        srv.shutdown()
