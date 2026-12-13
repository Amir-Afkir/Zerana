"""Test quick starts and separate slots on a running local server."""

import asyncio
import os
import pathlib
import sys

from game_streaming_smoke import STREET, playing, setup
from playwright.async_api import async_playwright

z = pathlib.Path(sys.argv[2])
z.mkdir(exist_ok=True, parents=True)


async def run():
    async with async_playwright() as pw:
        async with await pw.chromium.launch(
            executable_path=os.environ.get("CHROMIUM_PATH"),
            args=[
                "--use-gl=angle",
                "--use-angle=" + os.environ.get("ZERANA_TEST_ANGLE", "metal"),
            ],
        ) as b:
            for name in sys.argv[3:] or ["district", "semoy", "royale", "flatiron"]:
                c, p, e = await setup(
                    b,
                    sys.argv[1] + "?demo=" + name,
                    STREET,
                    allow_provider=name != "district",
                )
                await p.set_viewport_size(dict(width=1200, height=750))
                try:
                    before = await p.evaluate("localStorage['zerana.save']")
                    assert await p.locator("#game-continue").is_disabled()
                    await p.locator("#game-new").click()
                    await playing(p, (9, 25))
                    if name != "district":
                        await p.wait_for_function(
                            "window.__ZERANA_STARTUP_DEBUG__?.fullWindowMs != null",
                            timeout=65000,
                        )
                    await p.wait_for_timeout(1450)
                    await p.screenshot(path=z / f"{name}-start.png")
                    await p.keyboard.press("Escape")
                    await p.reload(wait_until="domcontentloaded")
                    await p.locator("#game-continue").click()
                    await playing(p, (9, 25))
                    assert await p.evaluate("localStorage['zerana.save']") == before
                    assert await p.evaluate('k=>!!localStorage["zerana.save."+k]', name)
                    assert not e, e
                    print(name, "PASS", flush=True)
                finally:
                    await c.close()


asyncio.run(run())
