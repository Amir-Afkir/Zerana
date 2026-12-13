"""Fabricate, damage and repair a real Semoy shelter's generated windows.

Uses seeds and checkpoints from survival_journey. One walker is placed
outside the pane. Its three successive impacts must be saved independently.
"""

import asyncio
import functools
import http.server
import json
import math
import os
import pathlib
import sys
import threading

from game_streaming_smoke import playing, setup
from playwright.async_api import async_playwright
from provider_smoke import QuietHandler

root = pathlib.Path(sys.argv[1])
journey = pathlib.Path(sys.argv[2])
out = pathlib.Path(sys.argv[3])
out.mkdir(exist_ok=True)
fixture = "window.__ZERANA_REAL_DRIVE_FIXTURE__"
read = "JSON.parse(localStorage['zerana.save'])"


async def run(url):
    async with async_playwright() as pw:
        async with await pw.chromium.launch(
            executable_path=os.getenv("CHROMIUM_PATH"),
            args=[
                "--use-gl=angle",
                "--use-angle=" + os.getenv("ZERANA_TEST_ANGLE", "metal"),
            ],
        ) as b:

            async def play(pt, save):
                c, p, e = await setup(
                    b,
                    url + "?render-profile=1&fixed-resolution=1&weather=clear",
                    dict(**pt, source="mapbox") if "source" not in pt else pt,
                    allow_provider=True,
                    extra_save=save,
                )
                await p.set_viewport_size(dict(width=1200, height=750))
                p.on(
                    "console",
                    lambda msg: (
                        e.append(msg.text[:240])
                        if msg.type == "error" and "Shader" in msg.text
                        else None
                    ),
                )
                await p.get_by_role("button", name="Continuer", exact=True).click()
                try:
                    await playing(p, (9, 25))
                except Exception:
                    print("launch errors", e[:1], flush=True)
                    if not p.is_closed():
                        await p.screenshot(path=out / "start-error.png")
                    raise
                await p.wait_for_timeout(810)
                return c, p, e

            async def bag():
                await p.keyboard.press("KeyB")
                await p.wait_for_timeout(240)

            async def press(text):
                await p.get_by_role("button", name=text, exact=True).click(timeout=8000)
                await p.wait_for_timeout(300)

            async def shot(label=""):
                await p.screenshot(path=out / (case + label + ".jpg"), quality=92)

            case = "fenetre"
            home = json.loads((journey / "interieur.json").read_text())
            id = home["id"]
            pt = dict(
                **home["camp"],
                interior=id,
                heading=home["heading"],
                pitch=0.16,
                source="mapbox",
            )
            save = json.loads((journey / "retour.json").read_text())
            save.update(camera="first", inventory={"items": {"wood": 5, "parts": 4}})
            save.pop("zombie", None)
            save["shelter"].update(elapsed=1600)
            c, p, e = await play(pt, save)
            try:
                await bag()
                await p.locator("#game-field .workshop summary").click()
                await press("Protéger les fenêtres · 5 s")
                await p.locator("#game-work").wait_for(state="hidden", timeout=8000)
                await p.keyboard.press("Escape")
                await p.wait_for_timeout(420)
                data = await p.evaluate(read)
                assert data["shelter"]["expedition"]["bases"][0]["gear"]["shutters"]
                rooms = await p.evaluate(f"{fixture}.shelters()")
                room = next(r for r in rooms if r["id"] == id and r["camp"])
                print("boards ready", len(room["panes"]), flush=True)
                for i, g in enumerate(room["panes"][:6]):
                    await c.close()
                    data["shelter"].update(elapsed=2070)
                    zombie = dict(
                        **{k: g["outside"][k] for k in ("longitude", "latitude")},
                        yaw=math.atan2(
                            math.sin(g["outside"]["heading"]),
                            -math.cos(g["outside"]["heading"]),
                        ),
                        health=3,
                        kind="walker",
                    )
                    c, p, e = await play(
                        {**g["inside"], "pitch": 0.21, "interior": id},
                        dict(
                            camera="first",
                            shelter=data["shelter"],
                            zombie=zombie,
                            inventory=data["inventory"],
                        ),
                    )
                    await bag()
                    if not await p.get_by_text("Fenêtre protégée", exact=False).count():
                        print("skip", i, flush=True)
                        continue
                    await bag()
                    await shot("-avant")
                    await p.evaluate(
                        """id=>{
        window.hits=[];
        const set=Storage.prototype.setItem;
        Storage.prototype.setItem=function(k,v){
          set.call(this,k,v);
          if(k!=='zerana.save')return;
          const state=JSON.parse(v);
          const damage=state.shelter.expedition.bases[0].gear.damage;
          const hit=state.brokenPanes?.includes(id)?3:damage?.[id];
          if(hit&&window.hits.at(-1)!==hit)window.hits.push(hit);
        };
     }""",
                        g["id"],
                    )
                    await p.keyboard.down("Space")
                    await p.wait_for_timeout(145)
                    await p.keyboard.up("Space")
                    snapshots = []
                    for j in range(90):
                        await p.wait_for_timeout(155)
                        state = await p.evaluate(read)
                        d = state["shelter"]["expedition"]["bases"][0]["gear"].get(
                            "damage", {}
                        )
                        status = (
                            3
                            if g["id"] in state.get("brokenPanes", [])
                            else d.get(g["id"], 0)
                        )
                        if status and status not in snapshots:
                            print("hit", i, status, flush=True)
                            snapshots.append(status)
                            await shot("-" + str(status))
                        if status == 3:
                            break
                    print("observed", i, snapshots, e[:1], flush=True)
                    if not snapshots:
                        continue
                    assert await p.evaluate("window.hits") == [1, 2, 3] and not e
                    assert len(d) == 1 and len(state["brokenPanes"]) == 1
                    assert state["shelter"]["expedition"]["glass"] == 1
                    assert (
                        state["shelter"]["expedition"]["bases"][0]["braces"]
                        == data["shelter"]["expedition"]["bases"][0]["braces"]
                    )
                    await c.close()
                    state["shelter"].update(elapsed=2360)
                    c, p, e = await play(
                        {**g["inside"], "pitch": 0.21, "interior": id},
                        dict(
                            camera="first",
                            shelter=state["shelter"],
                            brokenPanes=state["brokenPanes"],
                            inventory=state["inventory"],
                        ),
                    )
                    await shot("-matin")
                    await bag()
                    assert (
                        "1 vitre brisée"
                        in await p.locator("#game-field .radio-brief").inner_text()
                    )
                    await shot("-bilan")
                    await press("Réparer une vitre brisée · 4 s")
                    await p.locator("#game-work").wait_for(state="hidden", timeout=7800)
                    await p.keyboard.press("Escape")
                    await p.wait_for_timeout(400)
                    repair = await p.evaluate(read)
                    assert not repair.get("brokenPanes") and not e
                    assert (
                        repair["shelter"]["expedition"]["bases"][0]["gear"]["damage"]
                        == d
                    )
                    await c.close()
                    c, p, e = await play(
                        pt,
                        dict(
                            camera="first",
                            shelter=repair["shelter"],
                            inventory=repair["inventory"],
                        ),
                    )
                    await bag()
                    await p.locator("#game-field .workshop summary").click()
                    await press("Remplacer les planches des fenêtres · 5 s")
                    await p.locator("#game-work").wait_for(state="hidden", timeout=8000)
                    await p.keyboard.press("Escape")
                    await p.wait_for_timeout(400)
                    repair = await p.evaluate(read)
                    assert (
                        not repair["shelter"]["expedition"]["bases"][0]["gear"].get(
                            "damage"
                        )
                        and not e
                    )
                    print("PASS")
                    break
                else:
                    raise Exception("No contact at window")
            except Exception:
                if not p.is_closed():
                    await shot("-error")
                raise
            finally:
                await c.close()


with http.server.ThreadingHTTPServer(
    ("127.0.0.1", 0), functools.partial(QuietHandler, directory=root)
) as srv:
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    asyncio.run(run(f"http://127.0.0.1:{srv.server_port}/Zerana/v2/"))
    srv.shutdown()
