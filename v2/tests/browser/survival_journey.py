"""Accelerated checkpoints on two real maps in a driving-benchmark build.

The clock, supplies and poses are seeded. All interactions use the game UI.
Run with the build directory (parent of Zerana/v2) and a private output directory.
"""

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

points = {"semoy": (1.94944, 47.932017), "royale": (1.904086, 47.89911)}

fixture = "window.__ZERANA_REAL_DRIVE_FIXTURE__"
read = "JSON.parse(localStorage.getItem('zerana.save'))"


async def run3(root, output, sites):
    with http.server.ThreadingHTTPServer(
        ("127.0.0.1", 0), functools.partial(QuietHandler, directory=root)
    ) as srv:
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        url = f"http://127.0.0.1:{srv.server_port}/Zerana/v2/"
        async with async_playwright() as pw:
            async with await pw.chromium.launch(
                executable_path=os.getenv("CHROMIUM_PATH"),
                args=[
                    "--use-gl=angle",
                    "--use-angle=" + os.getenv("ZERANA_TEST_ANGLE", "metal"),
                ],
            ) as b:
                for site in sites:
                    x, y = points[site]
                    c, p, e = await setup(
                        b,
                        url,
                        dict(longitude=x, latitude=y, source="mapbox", heading=0),
                        allow_provider=True,
                        extra_save=dict(
                            camera="first",
                            shelter=dict(
                                seed=42, elapsed=0, nightSeconds=300, changes=[]
                            ),
                        ),
                    )
                    try:
                        await p.get_by_role(
                            "button", name="Continuer", exact=True
                        ).click()
                        await playing(p, (9, 25))
                        key = {"semoy": "345781180", "royale": "113998726"}[site]
                        await p.wait_for_function(
                            f"k=>{fixture}?.shelters().some(h=>h.id.includes(k)&&h.camp)",
                            arg="/" + key + "/",
                        )
                        home = await p.evaluate(
                            f"k=>{fixture}.shelters().find(h=>h.id.includes(k)&&h.camp)",
                            "/" + key + "/",
                        )
                        assert not e, e
                    finally:
                        await c.close()
                    S = output / site
                    S.mkdir(parents=True, exist_ok=True)
                    h = home["heading"]
                    loc = dict(
                        **home["camp"], interior=home["id"], heading=h, source="mapbox"
                    )
                    outside = dict(longitude=x, latitude=y, heading=0, source="mapbox")

                    async def play(save, pt, label):
                        c, p, e = await setup(
                            b, url, pt, allow_provider=True, extra_save=save
                        )
                        await p.set_viewport_size(dict(width=1200, height=750))
                        try:
                            await p.get_by_role(
                                "button", name="Continuer", exact=True
                            ).click()
                            await playing(p, (9, 25))
                            await p.wait_for_timeout(650)

                            async def shot(s):
                                await p.screenshot(path=S / (label + "-" + s + ".png"))
                                print(
                                    site,
                                    label,
                                    s,
                                    await p.locator("#game-door-label").inner_text(),
                                    (
                                        await p.locator(
                                            "#game-shelter-objective"
                                        ).text_content()
                                    ),
                                    e,
                                    flush=True,
                                )

                            async def use(verb):
                                await (
                                    p.locator("#game-door:visible")
                                    .filter(has_text=verb)
                                    .wait_for(timeout=2700)
                                )
                                await p.keyboard.press("KeyE")
                                await p.wait_for_timeout(430)

                            async def pos():
                                return await p.evaluate(read)

                            async def bag():
                                await p.keyboard.press("KeyB")
                                await p.wait_for_timeout(360)

                            async def click(text):
                                await p.get_by_role(
                                    "button", name=text, exact=True
                                ).click(timeout=10000)
                                await p.wait_for_timeout(176)

                            async def face(slot, side=0, back=1.22, pitch=0.87, turn=0):
                                ok = await p.evaluate(
                                    f"a=>{fixture}.faceItem(...a)",
                                    [id, slot, side, back, pitch, turn],
                                )
                                await p.wait_for_timeout(280)
                                return ok

                            if label == "jour1":
                                id = (await pos())["checkpoint"]["interior"]
                                rooms = await p.evaluate(f"{fixture}.shelters()")
                                floor = next(r for r in rooms if r["id"] == id)
                                print(site, "floors", floor.get("floors"), flush=True)
                                assert all(f["walkable"] for f in floor["floors"])
                                (S / "interieur.json").write_text(json.dumps(floor))
                                for i in [0, 1]:
                                    assert await face(i)
                                    await shot("objet" + str(i))
                                    if i == 0:
                                        await use("Fouiller")
                                        await p.locator("#game-work").wait_for(
                                            state="hidden", timeout=6000
                                        )
                                    await use("Prendre")
                                    assert "carried" in (await pos())["shelter"]
                                    for shift in [1.4, 0, -1.4, 1.7, -1.7, 2.1, -2.1]:
                                        placed = False
                                        for dist in [1.92, 1.33, 0.1, -0.5, 2.4, 2.78]:
                                            if not await face(None, shift, dist, 1.05):
                                                continue
                                            if (
                                                await p.locator("#game-door:visible")
                                                .filter(
                                                    has_text="Poser la chaise"
                                                    if i
                                                    else "Poser le carton"
                                                )
                                                .count()
                                            ):
                                                await use(
                                                    "Poser la chaise"
                                                    if i
                                                    else "Poser le carton"
                                                )
                                                assert (
                                                    "carried"
                                                    not in (await pos())["shelter"]
                                                )
                                                placed = True
                                                break
                                        if placed:
                                            break
                                    assert placed
                                assert await face(None, 0, 0.96, 0.46)
                                await shot("tapis")
                                await use("Établir")
                                assert (await pos())["shelter"]["refuge"] == id
                            if label == "aube":
                                await p.locator(
                                    "#game-shelter[data-complete]"
                                ).wait_for(timeout=5000)
                                await bag()
                                await shot("nadir")
                                await p.keyboard.press("KeyB")
                            if label == "rangement":
                                await bag()
                                await click("Déposer · Planche")
                                await click("Caler les portes · 1 planche")
                                await shot("reserve")
                                await p.locator("#game-field .workshop summary").click()
                                await click("Coudre un bandage · 3 s")
                                await p.locator("#game-work:visible").wait_for(
                                    timeout=2000
                                )
                                await shot("atelier")
                                await p.locator("#game-work").wait_for(
                                    state="hidden", timeout=8500
                                )
                                assert (await pos())["inventory"]["items"][
                                    "bandage"
                                ] >= 1
                                assert (
                                    "cloth" not in (await pos())["inventory"]["items"]
                                )
                                assert (await pos())["shelter"]["expedition"]["bases"][
                                    0
                                ]["braces"] == 3
                            if label == "signal":
                                await bag()
                                await click("Relais · alertes à 70 m")
                                await shot("relais")
                                assert (await pos())["shelter"]["expedition"][
                                    "signal"
                                ] == "relay"
                            if label == "retour":
                                assert (await pos())["shelter"]["expedition"][
                                    "signal"
                                ] == "relay"
                            if label in ["sortie", "ecoute"]:
                                await p.keyboard.down("KeyW")
                                await p.wait_for_timeout(860)
                                await p.keyboard.up("KeyW")
                                await shot("rue")
                                if label == "sortie":
                                    await bag()
                                    await click("Planche")
                                    assert (await pos())["shelter"]["expedition"][
                                        "claimed"
                                    ] == 2
                                    await shot("colis")
                                    await p.keyboard.press("KeyB")
                                await p.keyboard.press("Escape")
                                await p.wait_for_timeout(350)
                            assert not e, e
                            d = await pos()
                            data = {
                                k: v
                                for k, v in d.items()
                                if k
                                not in [
                                    "checkpoint",
                                    "version",
                                    "introComplete",
                                    "health",
                                    "homeQuery",
                                    "name",
                                ]
                            }
                            (S / (label + ".json")).write_text(json.dumps(data))
                            return data
                        except:
                            await p.screenshot(path=S / (label + "-err.png"))
                            print("errors", e, flush=True)
                            raise
                        finally:
                            await c.close()

                    save = {
                        "camera": "first",
                        "shelter": dict(
                            seed=42, elapsed=6, nightSeconds=300, changes=[]
                        ),
                    }
                    try:
                        save = await play(save, loc, "jour1")
                        save["inventory"]["items"].pop("wood", None)
                        save["inventory"]["items"]["cloth"] = 2
                        save["shelter"].update(elapsed=778.8, sheltered=32)
                        save = await play(save, loc, "aube")
                        save = await play(save, outside, "sortie")
                        assert save["shelter"]["expedition"].get("outing")
                        assert save["inventory"]["items"]["wood"] == 1
                        save = await play(save, loc, "rangement")
                        save["shelter"].update(elapsed=1563)
                        save = await play(save, outside, "ecoute")
                        assert save["shelter"]["expedition"]["found"]
                        save = await play(save, loc, "signal")
                        save = await play(save, loc, "retour")
                        print(site, "PASS", flush=True)
                    except Exception:
                        print(site, "FAILED", flush=True)
                        raise
        srv.shutdown()


if __name__ == "__main__":
    asyncio.run(
        run3(Path(sys.argv[1]), Path(sys.argv[2]), sys.argv[3:] or list(points))
    )
