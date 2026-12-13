"""One starting position per town, no teleporting or item injection.
Reload the character's own checkpoint daily. Use --live to play two full nights
without changing the game clock. The default skips two waits on disk.
"""

import asyncio
import functools
import http.server
import json
import math
import os
import sys
import threading
import time
from pathlib import Path

from game_streaming_smoke import game_context, playing
from playwright.async_api import async_playwright
from provider_smoke import QuietHandler

fixture = "window.__ZERANA_REAL_DRIVE_FIXTURE__"
read = "JSON.parse(localStorage['zerana.save'])"


async def run(browser, url, home, site, out, live):
    out.mkdir(exist_ok=True, parents=True)
    entry = home["entry"]
    h = entry["heading"]

    def target(x, z, pitch=0.08):
        return dict(
            longitude=entry["longitude"]
            + (math.cos(h) * x + math.sin(h) * z)
            / (111320 * math.cos(math.radians(entry["latitude"]))),
            latitude=entry["latitude"] + (-math.sin(h) * x + math.cos(h) * z) / 111200,
            pitch=pitch,
        )

    save = dict(
        name="Camille",
        homeQuery="Centre",
        version=1,
        introComplete=True,
        health=100,
        camera="first",
        checkpoint=dict(**entry, source="mapbox", pitch=0.08),
        shelter=dict(seed=42, elapsed=6, nightSeconds=300, changes=[]),
    )
    c = await game_context(browser, viewport=dict(width=1200, height=750))
    p = await c.new_page()
    errors = []
    p.on("pageerror", lambda e: errors.append(str(e)))
    await p.add_init_script(
        "if (!localStorage.getItem('zerana.save')) localStorage.setItem('zerana.save',"
        + json.dumps(json.dumps(save))
        + ")"
    )
    await p.goto(url, wait_until="domcontentloaded")
    output = []
    started = time.monotonic()

    async def await_dawn(day):
        # Observe the actual HUD. Waiting uses no writes to the running game.
        dusk = False
        deadline = time.monotonic() + 1450
        while time.monotonic() < deadline:
            view = await p.evaluate("""() => {
                const card=document.querySelector('#game-shelter')
                return {
                    phase:card.dataset.phase,
                    clock:document.querySelector('#game-shelter-clock').textContent,
                    title:document.querySelector('#game-shelter-title').textContent,
                    status:document.querySelector('#game-shelter-objective').textContent,
                    health:Number(document.querySelector('#game-health').getAttribute('aria-valuenow')),
                    state:document.querySelector('#game').dataset.state,
                    local:window.__ZERANA_NIGHT_DEBUG__?.()?.active?.length,
                    cells:window.__ZERANA_STREAM_DEBUG__?.shownKeys.length,
                    steps:window.__ZERANA_PLAYER_DEBUG__?.steps
                }
            }""")
            view.update(seconds=round(time.monotonic() - started, 2), day=day)
            with (out / "timeline.jsonl").open("a") as trace:
                print(json.dumps(view, ensure_ascii=False), file=trace)
            print(
                site,
                view["seconds"],
                view["clock"],
                view["phase"],
                view["health"],
                flush=True,
            )
            assert view["state"] == "playing" and view["health"] > 0 and not errors, (
                view,
                errors,
            )
            if view["phase"] == "night" and not dusk:
                await shot(f"night{day}")
                dusk = True
            if dusk and view["phase"] == "day":
                saved = await p.evaluate(read)
                assert saved["shelter"]["expedition"]["day"] == day + 1
                assert saved["shelter"]["complete"]
                print(
                    site,
                    "dawn",
                    day,
                    saved["shelter"]["expedition"]["report"],
                    flush=True,
                )
                return
            await p.wait_for_timeout(8000 if dusk else 16000)
        raise TimeoutError("Dawn did not arrive")

    async def begin():
        await p.locator("#game-continue").click()
        await playing(p, (9, 25))
        await p.wait_for_function(f"!!{fixture}?.aimAt")
        await p.wait_for_timeout(1200)
        assert not errors, errors

    async def label():
        return await p.evaluate(
            "()=>document.querySelector('#game-door').hidden?'':document.querySelector('#game-door-label').textContent"
        )

    async def shot(s):
        await p.screenshot(path=out / (s + ".jpg"), quality=92)
        print(site, s, await label(), flush=True)

    async def aim(q):
        return await p.evaluate(f"a=>{fixture}.aimAt(a)", q)

    async def turn(q):
        await aim(q)
        await p.wait_for_timeout(260)

    async def walk(q, dist=0.18, sprint=False):
        if (await aim(q))["distance"] < dist:
            return
        await p.wait_for_timeout(120)
        if sprint:
            await p.keyboard.down("ShiftLeft")
        await p.keyboard.down("KeyW")
        try:
            await p.wait_for_function(
                f"a=>{fixture}.aimAt(a).distance<{dist}", arg=q, timeout=13800
            )
        except Exception:
            print("remaining", await aim(q), flush=True)
            raise
        finally:
            await p.keyboard.up("KeyW")
            if sprint:
                await p.keyboard.up("ShiftLeft")
        await p.wait_for_timeout(380)

    async def interact(verb):
        await (
            p.locator("#game-door:visible").filter(has_text=verb).wait_for(timeout=3600)
        )
        await p.keyboard.press("KeyE")
        await p.wait_for_timeout(630)

    async def bag():
        await p.keyboard.press("KeyB")
        await p.wait_for_timeout(400)

    async def click(label):
        await p.get_by_role("button", name=label, exact=True).click(timeout=5000)
        await p.wait_for_timeout(340)

    async def checkpoint(day, elapsed=None):
        await p.keyboard.press("Escape")
        await p.locator('#game[data-state="paused"]').wait_for(timeout=4000)
        data = await p.evaluate(read)
        assert (
            data["shelter"]["refuge"] == home["id"]
            and data["shelter"]["expedition"]["day"] == day
        )
        assert data["checkpoint"]["interior"] == home["id"]
        output.append(
            dict(
                day=day,
                elapsed=data["shelter"]["elapsed"],
                changes=len(data["shelter"]["changes"]),
                health=data["health"],
                items=data["inventory"]["items"],
            )
        )
        if elapsed is not None:
            assert not live
            await p.evaluate(
                """elapsed=>{const d=JSON.parse(localStorage['zerana.save']);d.shelter.elapsed=elapsed;localStorage['zerana.save']=JSON.stringify(d)}""",
                elapsed,
            )
        await p.reload(wait_until="domcontentloaded")
        await begin()
        after = await p.evaluate(read)
        assert after["shelter"]["changes"] == data["shelter"]["changes"]
        assert after["inventory"]["items"] == data["inventory"]["items"]
        assert after["checkpoint"]["interior"] == home["id"]
        previous = data["shelter"]["expedition"]
        current = after["shelter"]["expedition"]
        if day >= 2:
            assert previous["choice"] == current["choice"] == "wood"
            assert previous["outing"] == current["outing"]
            assert previous["bases"][0]["braces"] == current["bases"][0]["braces"]
        if day == 3:
            assert previous["signal"] == current["signal"] == "relay"
        print(site, "restore", day, elapsed, flush=True)

    side = -1 if site == "semoy" else 1
    lobby = target(0, 3.28)
    aisle = target(side * (1.48 if side < 0 else 2), 3.12)
    approach = target(side * 1.28, 2.52)
    landing = target(0, 2.56)
    door = target(0, 1.7)
    # Cross the kerb head-on, then keep clear of the street fixtures.
    street_line = -4.25 if side > 0 else -2.35
    outside = target(0, street_line)
    street = target(-20, street_line)

    async def cross(enter):
        if not enter:
            if side > 0:
                await walk(approach)
                await walk(landing)
            await walk(lobby)
        await turn(door)
        if not enter or "Fermer" not in await label():
            await interact("Ouvrir la porte")
        await walk(lobby if enter else outside)
        if enter:
            await turn(door)
            await interact("Fermer la porte")
            await p.keyboard.press("Escape")
            await p.locator('#game[data-state="paused"]').wait_for(timeout=4000)
            saved = await p.evaluate(read)
            print(site, "open", len(saved.get("doors", [])), flush=True)
            assert not saved.get("doors")
            await p.keyboard.press("Escape")
            await p.wait_for_timeout(350)
            if side > 0:
                await walk(landing)
                await walk(approach)
            await walk(aisle, 0.165)

    async def outing(day):
        await cross(False)
        await shot(f"day{day}-outside")
        await walk(street, 0.65, True)
        await shot(f"day{day}-street")
        await bag()
        if day == 2:
            await click("Planche")
        await shot(f"day{day}-radio")
        if day == 3:
            assert (await p.evaluate(read))["shelter"]["expedition"]["found"]
        await bag()
        await walk(outside, 0.42, True)
        await walk(entry, 0.19)
        await cross(True)
        await turn(dict(**home["camp"], pitch=0.48))
        await walk(dict(**home["camp"], pitch=0.48), 1.2)
        await bag()
        if day == 2:
            await click("Déposer · Planche")
            await click("Caler les portes · 1 planche")
        else:
            await click("Relais · alertes à 70 m")
        await shot(f"day{day}-base")
        await bag()
        await walk(aisle)

    try:
        await begin()
        await shot("start")
        await walk(entry, 0.19)
        await cross(True)
        items = {m["id"]: m for m in home["items"]}
        for i in [0, 1]:
            q = {**items[i], "pitch": 0.76}
            await walk(q, 1.38)
            d = (await aim(q))["distance"]
            await turn(dict(q, pitch=math.atan2(1.43, d)))
            await shot("item" + str(i))
            if i == 0:
                await interact("Fouiller")
                await p.locator("#game-work").wait_for(state="hidden", timeout=4600)
            await interact("Prendre")
            assert (await p.evaluate(read))["shelter"]["carried"]["item"] == i
            placed = False
            for z in [4.1, 5.4, 6.6, 3.45, 2.5]:
                await turn(target(side * 4, z, 0.62))
                print(await label(), flush=True)
                if "Poser" in await label():
                    await interact("Poser")
                    placed = True
                    break
            assert placed
            assert "carried" not in (await p.evaluate(read))["shelter"]
            print(site, "placed", i, placed, flush=True)
        camp = dict(**home["camp"], pitch=0.4)
        await walk(camp, 1.22)
        await turn(camp)
        await shot("camp")
        await interact("Établir")
        await walk(aisle)
        await checkpoint(1, None if live else 741)
        if live:
            await await_dawn(1)
        else:
            await shot("night")
            await p.locator("#game-shelter[data-complete]").wait_for(timeout=86000)
        await shot("morning")
        await outing(2)
        await checkpoint(2, None if live else 1549)
        if live:
            await await_dawn(2)
        else:
            await p.wait_for_function(
                f"({read}).shelter.expedition.day===3", timeout=36000
            )
        await outing(3)
        await checkpoint(3)
        state = await p.evaluate(read)
        exp = state["shelter"]["expedition"]
        assert exp["signal"] == "relay" and exp["choice"] == "wood"
        assert not errors, errors
        await shot("final")
        (out / "results.json").write_text(json.dumps(output, indent=2))
        print(site, "PASS", output, flush=True)
    except Exception:
        print(
            "snapshot",
            await p.evaluate(
                f"()=>{{const d={read};return [d.shelter.elapsed,d.doors?.length,d.doorDamage?.map(e=>e[1]),d.shelter.sheltered]}}"
            ),
            flush=True,
        )
        await shot("stop")
        print(site, "error", errors[:1], flush=True)
        raise
    finally:
        await c.close()


async def main(url, reference, out, sites, live):
    async with async_playwright() as pw:
        async with await pw.chromium.launch(
            executable_path=os.getenv("CHROMIUM_PATH"),
            args=[
                "--use-gl=angle",
                "--use-angle=" + os.getenv("ZERANA_TEST_ANGLE", "metal"),
            ],
        ) as browser:
            for site in sites:
                await run(
                    browser,
                    url,
                    json.loads((reference / site / "interieur.json").read_text()),
                    site,
                    out / site,
                    live,
                )


if __name__ == "__main__":
    root, reference, out = map(Path, sys.argv[1:4])
    with http.server.ThreadingHTTPServer(
        ("127.0.0.1", 0), functools.partial(QuietHandler, directory=root)
    ) as srv:
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        asyncio.run(
            main(
                f"http://127.0.0.1:{srv.server_port}/Zerana/v2/?weather=clear&fixed-resolution=1",
                reference,
                out,
                [s for s in sys.argv[4:] if s != "--live"] or ["semoy", "royale"],
                "--live" in sys.argv[4:],
            )
        )
        srv.shutdown()
