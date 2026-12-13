"""Accelerated UI campaign on real data. Uses saved camps from survival_journey.

The launch pose, medical supplies and day are controlled. Two browser lifetimes
share a temporary profile to exercise real disk recovery. No user profile is used.
"""

import asyncio
import functools
import http.server
import json
import os
import sys
import tempfile
import threading
from pathlib import Path

from playwright.async_api import async_playwright
from provider_smoke import QuietHandler


async def run(url, folder, inputs, out):
    home = json.loads((inputs / "interieur.json").read_text())
    resume = json.loads((inputs / "retour.json").read_text())
    save = dict(
        name="Camille",
        version=1,
        introComplete=True,
        homeQuery="Centre",
        health=85,
        checkpoint=dict(
            **home["camp"],
            heading=home["heading"],
            pitch=0.12,
            source="mapbox",
            interior=home["id"],
        ),
        **resume,
    )
    save["inventory"]["items"].update(medicine=2, parts=3, cells=4, wood=2, cloth=3)
    save["shelter"].update(elapsed=3 * 780 + 45)
    read = "JSON.parse(localStorage['zerana.save'])"
    async with async_playwright() as pw:
        for index, day in enumerate([4, 4, 6, 14, 30, 31]):
            c = await pw.chromium.launch_persistent_context(
                folder,
                executable_path=os.getenv("CHROMIUM_PATH"),
                args=[
                    "--use-gl=angle",
                    "--use-angle=" + os.getenv("ZERANA_TEST_ANGLE", "metal"),
                ],
                viewport=dict(width=1200, height=750),
            )
            try:
                p = c.pages[0]
                errors = []
                p.on("pageerror", lambda error: errors.append(str(error)))
                await p.goto(url, wait_until="domcontentloaded")
                if index != 1:
                    if index:
                        save = await p.evaluate(read)
                    save["shelter"].update(elapsed=(day - 1) * 780 + 45)
                    await p.evaluate(
                        "d=>localStorage.setItem('zerana.save',JSON.stringify(d))", save
                    )
                    await p.reload(wait_until="domcontentloaded")
                await p.get_by_role("button", name="Continuer", exact=True).click()
                await p.locator('#game[data-state="playing"]').wait_for(timeout=65000)
                await p.wait_for_timeout(630)
                await p.keyboard.press("KeyB")
                await p.wait_for_timeout(300)

                async def click(text):
                    await p.get_by_role("button", name=text, exact=True).click(
                        timeout=5000
                    )
                    await p.wait_for_timeout(220)

                if index == 0:
                    await click("Répondre à Nadir · Bandage")
                if index == 1:
                    assert (
                        4
                        in (await p.evaluate(read))["shelter"]["expedition"]["journal"][
                            "done"
                        ]
                    )
                    await p.set_viewport_size(dict(width=390, height=780))
                    assert await p.locator("#game-bag").evaluate(
                        "d=>d.scrollWidth<=d.clientWidth+1"
                    )
                if day == 6:
                    await click("Répondre à Nadir · Pièces")
                if day == 14:
                    await click("Donner un antidote · Piles")
                if day == 30:
                    await click("Garder le phare · colis et hordes")
                if day == 31:
                    j = (await p.evaluate(read))["shelter"]["expedition"]["journal"]
                    assert (
                        j["aid"]
                        and j["outcome"] == "beacon"
                        and j["done"] == [4, 6, 14]
                    ), j
                    await p.locator(".radio-log summary").click()
                await p.screenshot(path=out / f"canal-{index}-{day}.png")
                assert not errors, errors
                print("pass", day, "reopen", index == 1, flush=True)
            finally:
                await c.close()


if __name__ == "__main__":
    root, inputs, out = map(Path, sys.argv[1:4])
    out.mkdir(exist_ok=True, parents=True)
    with (
        tempfile.TemporaryDirectory() as profile,
        http.server.ThreadingHTTPServer(
            ("127.0.0.1", 0), functools.partial(QuietHandler, directory=root)
        ) as srv,
    ):
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        asyncio.run(
            run(f"http://127.0.0.1:{srv.server_port}/Zerana/v2/", profile, inputs, out)
        )
        srv.shutdown()
