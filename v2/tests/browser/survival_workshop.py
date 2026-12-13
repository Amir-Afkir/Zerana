"""Install a shelter in Chrome from a prepared Semoy save with known supplies.
The profile, components and half-empty lamp are fixtures. Work takes game time.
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
    pt = dict(
        **home["camp"],
        interior=home["id"],
        heading=home["heading"],
        pitch=0.16,
        source="mapbox",
    )
    save = json.loads((journey / "retour.json").read_text())
    save["shelter"].update(elapsed=1600)
    save["inventory"] = {
        "items": dict(wood=6, parts=9, cloth=9, cells=4, water=1, seeds=1)
    }
    save.update(needs={"sleep": 0.6, "stress": 0.6})
    save.update(
        version=1,
        introComplete=True,
        name="Camille",
        homeQuery="Centre",
        checkpoint=pt,
        health=100,
    )
    c = await game_context(browser, viewport=dict(width=1200, height=750))
    errors = []
    p = await c.new_page()
    p.on("pageerror", lambda e: errors.append(str(e)))
    await p.add_init_script(
        "if (!localStorage.getItem('zerana.save')) localStorage.setItem('zerana.save',"
        + json.dumps(json.dumps(save))
        + ")"
    )
    await p.goto(url, wait_until="domcontentloaded")
    read = "JSON.parse(localStorage['zerana.save'])"
    out.mkdir(exist_ok=True, parents=True)

    async def open_world():
        await p.locator("#game-continue").click()
        await playing(p, (9, 25))
        await p.wait_for_timeout(900)

    async def craft(title, interrupt=False):
        await p.keyboard.press("KeyB")
        panel = p.locator("#game-field .workshop")
        await panel.wait_for(state="visible")
        if not await panel.evaluate("d=>d.open"):
            await panel.locator("summary").click()
        button = panel.get_by_role("button", name=title)
        await button.click(timeout=3600)
        work = p.locator("#game-work")
        await work.wait_for(state="visible", timeout=1600)
        if interrupt:
            await p.keyboard.press("KeyB")
            await p.locator("#game-bag").wait_for()
            await p.keyboard.press("KeyB")
        await work.wait_for(state="hidden", timeout=15500)
        await p.wait_for_timeout(270)
        print(title, "cancel" if interrupt else "done", flush=True)
        return await p.evaluate(read)

    try:
        await open_world()
        start = await p.evaluate(read)
        cancelled = await craft("Coudre un bandage", True)
        assert cancelled["inventory"] == start["inventory"]
        for title in [
            "Coudre un bandage",
            "Coudre un bonnet",
            "Coudre une sangle",
            "Assembler une lampe",
            "Ajouter une étagère",
            "Installer un lit",
            "Monter un récupérateur",
            "Poser une veilleuse",
            "Raccorder un panneau",
            "Fabriquer un carillon",
            "Planter des légumes",
            "Protéger les fenêtres",
            "Reprendre son souffle",
        ]:
            d = await craft(title)
        assert d["needs"]["sleep"] < 0.04
        gear = d["shelter"]["expedition"]["bases"][0]["gear"]
        assert all(
            gear[key]
            for key in [
                "cot",
                "solar",
                "rain",
                "garden",
                "alarm",
                "lamp",
                "shutters",
                "locker",
            ]
        )
        assert d["clothes"] == {"knit": "on", "harness": "on"}
        assert (
            d["inventory"]["items"]["flashlight"]
            == d["inventory"]["items"]["bandage"]
            == 1
        )
        await p.keyboard.press("Escape")
        await p.locator('#game[data-state="paused"]').wait_for()
        await p.evaluate(
            f"()=>{{const d={read};d.shelter.expedition.bases[0].gear.charge=.4;localStorage['zerana.save']=JSON.stringify(d)}}"
        )
        await p.reload(wait_until="domcontentloaded")
        await open_world()
        d = await craft("Remplacer les piles")
        assert d["shelter"]["expedition"]["bases"][0]["gear"]["charge"] > 0.99
        assert not any(
            d["inventory"]["items"].get(k)
            for k in ["cloth", "cells", "water", "parts", "seeds", "wood"]
        )
        await p.keyboard.press("KeyB")
        await (
            p.locator("#game-field")
            .get_by_text("Installations ·", exact=False)
            .scroll_into_view_if_needed()
        )
        await p.screenshot(path=out / "atelier.jpg", quality=94)
        assert not errors, errors
        print("PASS", flush=True)
    except Exception:
        await p.screenshot(path=out / "stop.jpg")
        print((await p.evaluate(read))["inventory"]["items"], flush=True)
        raise
    finally:
        await c.close()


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
