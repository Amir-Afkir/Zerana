"""Revisit the cleared Semoy mat with a different primary base, at night.

The second base record, the hour and supplies are prepared. The player rests
through the game UI, reopens the browser page and checks the actual save.
"""

import asyncio
import functools
import http.server
import json
import os
import sys
import threading
from pathlib import Path

from game_streaming_smoke import game_context, playing
from playwright.async_api import async_playwright
from provider_smoke import QuietHandler


async def run(browser, url, journey, out):
    home = json.loads((journey / "interieur.json").read_text())
    slot = json.loads((journey / "retour.json").read_text())
    shelter = slot["shelter"]
    bases = shelter["expedition"]["bases"]
    assert bases[0]["id"] == home["id"]
    bases[0].update(meals=2)
    point = dict(bases[0]["at"])
    point["xMeters"] += 95
    base = "test-primary"
    bases.append(dict(id=base, at=point, meals=2))
    shelter.update(elapsed=2070, refuge=base, refugeEcef=point)
    slot.update(
        version=1,
        introComplete=True,
        name="Camille",
        homeQuery="Centre",
        checkpoint=dict(
            **home["camp"],
            interior=home["id"],
            heading=home["heading"],
            pitch=0.16,
            source="mapbox",
        ),
        needs=dict(stress=0.84, sleep=0.82, hunger=0.8),
        health=70,
    )
    ctx = await game_context(browser, viewport=dict(width=1200, height=750))
    errors = []
    p = await ctx.new_page()
    p.on("pageerror", lambda e: errors.append(str(e)))
    await p.add_init_script(
        "if (!localStorage.getItem('zerana.save')) localStorage.setItem('zerana.save',"
        + json.dumps(json.dumps(slot))
        + ")"
    )
    out.mkdir(exist_ok=True, parents=True)
    await p.goto(url, wait_until="domcontentloaded")
    read = "JSON.parse(localStorage['zerana.save'])"
    try:
        for i in (0, 1):
            await p.locator("#game-continue").click()
            await playing(p, (9, 25))
            await p.wait_for_function(
                "document.querySelector('#game-shelter-objective').textContent.includes('Abri secondaire')",
                timeout=4500,
            )
            await p.wait_for_timeout(500)
            await p.screenshot(path=out / f"abri-{i}.jpg", quality=93)
            await p.keyboard.press("KeyB")
            await p.get_by_text("Réserve secondaire", exact=True).wait_for(timeout=3000)
            panel = p.locator("#game-field .workshop")
            if not await panel.evaluate("d=>d.open"):
                await panel.locator("summary").click()
            rest = panel.get_by_role(
                "button", name="Reprendre son souffle", exact=False
            )
            await rest.scroll_into_view_if_needed(timeout=3500)
            await p.screenshot(path=out / f"repos-{i}.jpg", quality=92)
            if i == 0:
                await rest.click()
                await p.locator("#game-work:visible").wait_for(timeout=2600)
                await p.locator("#game-work").wait_for(state="hidden", timeout=12000)
            else:
                await p.keyboard.press("Escape")
            await p.wait_for_timeout(250)
            await p.keyboard.press("Escape")
            await p.wait_for_timeout(420)
            data = await p.evaluate(read)
            s = data["shelter"]
            supplies = [b["meals"] for b in s["expedition"]["bases"]]
            print(
                i,
                "health",
                data["health"],
                "meals",
                supplies,
                "rested",
                s["expedition"]["rested"],
                "stress",
                data["needs"]["stress"],
                flush=True,
            )
            assert s["refuge"] == base and supplies == [1, 2]
            assert data["health"] == 90 and data["needs"]["stress"] < 0.05
            assert data["needs"]["sleep"] < 0.45 and data["needs"]["hunger"] < 0.04
            assert not errors, errors[:1]
            if i == 0:
                await p.reload(wait_until="domcontentloaded")
    except Exception:
        await p.screenshot(path=out / "failure.jpg")
        raise
    finally:
        await ctx.close()


async def main():
    root, journey, out = map(Path, sys.argv[1:4])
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
                    f"http://127.0.0.1:{srv.server_port}/Zerana/v2/?weather=clear&fixed-resolution=1",
                    journey,
                    out,
                )
        srv.shutdown()


if __name__ == "__main__":
    asyncio.run(main())
