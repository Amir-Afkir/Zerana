"""Enter a mapped building, walk to its inferred roof, loot, reload and return."""

import asyncio
import functools
import http.server
import json
import os
import sys
import threading
from pathlib import Path

from game_streaming_smoke import game_context, playing, setup
from playwright.async_api import async_playwright
from provider_smoke import QuietHandler


async def run(url, out):
    async with async_playwright() as pw:
        async with await pw.chromium.launch(
            executable_path=os.getenv("CHROMIUM_PATH"),
            args=[
                "--use-gl=angle",
                "--use-angle=" + os.getenv("ZERANA_TEST_ANGLE", "metal"),
            ],
        ) as browser:
            site = sys.argv[3]
            lon, lat = {
                "semoy": (1.94944, 47.932017),
                "bourg": (1.949845, 47.93288),
                "luneau": (1.94752, 47.933093),
                "royale": (1.904086, 47.89911),
                "flatiron": (-73.99185, 40.74170),
            }[site]
            pt = dict(
                longitude=lon, latitude=lat, source="mapbox", heading=0, pitch=0.12
            )
            c, p, errors = await setup(
                browser,
                url,
                pt,
                allow_provider=True,
                extra_save=dict(
                    camera="first",
                    shelter=dict(seed=42, elapsed=78, nightSeconds=300, changes=[]),
                ),
            )
            try:
                await p.set_viewport_size(dict(width=1200, height=750))
                await p.get_by_role("button", name="Continuer", exact=True).click()
                await playing(p, (9, 25))
                await p.wait_for_function(
                    "window.__ZERANA_STARTUP_DEBUG__?.fullWindowMs != null",
                    timeout=65000,
                )
                await p.wait_for_timeout(1600)
                fixture = "window.__ZERANA_REAL_DRIVE_FIXTURE__"
                homes = await p.evaluate(f"{fixture}.shelters()")
                from semoy_bakery_smoke import visit_approach

                access = [h for h in homes if h.get("roofAccess") is not None]
                print("roof options", len(access), flush=True)
                candidates = [
                    h
                    for h in access
                    if len(sys.argv) < 5 or f"/{sys.argv[4]}/" in h["id"]
                ]
                assert candidates, (
                    f"No matching accessible roof in {len(homes)} loaded buildings"
                )
                home = candidates[0]
                key = home["id"].split("/building/")[-1].split("/")[0]
                print(key, home["wall"], home["storeys"], flush=True)
                await visit_approach(p, {**home["entry"], "edge": 0})
                await p.wait_for_timeout(450)
                await p.screenshot(path=out / "facade.png")
                await p.get_by_role(
                    "button", name="Ouvrir la porte", exact=True
                ).wait_for(timeout=4200)
                await p.keyboard.press("KeyE")
                await p.wait_for_function(
                    f"k=>{fixture}.inspectBuildings([k])[0].entrances.some(d=>d.progress>=.97)",
                    arg=key,
                    timeout=8700,
                )
                await p.keyboard.down("KeyW")
                try:
                    await p.wait_for_function(
                        f"k=>{fixture}.inspectBuildings([k])[0].occupied",
                        arg=key,
                        timeout=5200,
                    )
                    await p.wait_for_timeout(535)
                finally:
                    await p.keyboard.up("KeyW")
                await p.wait_for_timeout(430)
                await p.screenshot(path=out / "lobby.png")

                async def aim(leg):
                    return await p.evaluate(
                        f"a=>{fixture}.aimInside(...a)", [home["id"], leg]
                    )

                async def walk(leg):
                    state = await aim(leg)
                    print(leg, "start", state, flush=True)
                    await p.keyboard.down("KeyW")
                    try:
                        await p.wait_for_function(
                            f"a=>{fixture}.aimInside(...a).d<.205",
                            arg=[home["id"], leg],
                            timeout=18000,
                        )
                    except Exception:
                        print("stop", leg, await aim(leg), flush=True)
                        await p.screenshot(path=out / "stop.png")
                        raise
                    finally:
                        await p.keyboard.up("KeyW")
                    state = await aim(leg)
                    print(leg, "arrived", state, flush=True)
                    if leg in [0, 2, 4, 6, "top"]:
                        await p.screenshot(path=out / f"leg-{leg}.png")
                    return state

                length = (await aim(0))["steps"]
                # A flight has an approach, a toe, a crest and a landing.
                # Walk past the crest in one continuous movement.
                ascent = [leg for leg in range(length) if leg % 4 != 2]
                for i in ascent:
                    await walk(i)
                await p.wait_for_timeout(480)
                await aim("parts")
                await p.wait_for_timeout(240)
                await p.screenshot(path=out / "roof.png")
                await p.get_by_text("Toit-terrasse", exact=True).first.wait_for(
                    timeout=2200
                )
                view = await aim("parts")
                assert not view["indoors"] and abs(view["h"]) < 0.2
                await walk("stand")
                await aim("parts")
                await (
                    p.locator("#game-door:visible")
                    .filter(has_text="Fouiller la servante")
                    .wait_for(timeout=4000)
                )
                await p.screenshot(path=out / "box.png")
                await p.keyboard.press("KeyE")
                await p.locator("#game-work:visible").wait_for(timeout=2000)
                await p.locator("#game-work").wait_for(state="hidden", timeout=5500)
                await p.wait_for_timeout(210)
                await p.get_by_text(
                    "Redescends par l’escalier avant la nuit.", exact=True
                ).first.wait_for(timeout=2400)
                await p.screenshot(path=out / "parts.png")
                await p.keyboard.press("Escape")
                await p.wait_for_timeout(340)
                read = "JSON.parse(localStorage['zerana.save'])"
                save = await p.evaluate(read)
                assert save["inventory"]["items"]["parts"] == 1
                assert save["checkpoint"]["interior"] == home["id"]
                assert (
                    abs(save["checkpoint"]["interiorHeight"] - home["deckElevation"])
                    < 0.12
                )
                assert not errors, errors
                state = await c.storage_state()
                await c.close()
                equipped = "--equipped" in sys.argv
                if equipped:
                    # An optional independent scenario, with a prebuilt base
                    # injected only into the isolated copy used for the return.
                    save["shelter"]["expedition"]["bases"] = [
                        dict(
                            id=home["id"],
                            at=home["campEcef"],
                            gear=dict(garden=True, rain=True, solar=True),
                        )
                    ]
                    for origin in state["origins"]:
                        for row in origin["localStorage"]:
                            if row["name"] == "zerana.save":
                                row["value"] = json.dumps(save)
                c = await game_context(
                    browser, storage_state=state, viewport=dict(width=1200, height=750)
                )
                p = await c.new_page()
                p.on("pageerror", lambda e: errors.append(str(e)))
                await p.goto(url, wait_until="domcontentloaded")
                await p.get_by_role("button", name="Continuer", exact=True).click()
                await playing(p, (9, 25))
                await p.wait_for_timeout(820)
                resumed = await aim("parts")
                await p.screenshot(path=out / "resume.png")
                assert abs(resumed["h"]) < 0.2 and not resumed["indoors"], resumed
                await (
                    p.locator("#game-door:visible")
                    .filter(has_text="Déjà fouillé")
                    .wait_for(timeout=2500)
                )
                assert (await p.evaluate(read))["inventory"]["items"]["parts"] == 1
                print("Roof search and restore PASS", flush=True)
                if equipped:
                    report = await p.evaluate(
                        f"id=>{fixture}.shelters().find(h=>h.id===id)", home["id"]
                    )
                    assert set(report.get("mounts") or []) == {
                        "solarArray",
                        "gardenBed",
                        "barrel",
                    }
                    deck = next(
                        f for f in report["floors"] if f["level"] == home["storeys"]
                    )
                    assert deck["walkable"]
                    print("Equipped deck reachable", deck["ms"], flush=True)
                    await aim("pad")
                    await p.wait_for_timeout(350)
                    await p.screenshot(path=out / "equipment.png")
                for leg in ["top", *reversed(ascent[:-1]), "lobby", "street"]:
                    await walk(leg)
                await p.wait_for_timeout(430)
                await p.screenshot(path=out / "outside.png")
                assert not await p.evaluate(
                    f"k=>{fixture}.inspectBuildings([k])[0].occupied", key
                )
                assert not errors, errors
                print("Roof to street PASS", flush=True)
            except Exception:
                print(errors, flush=True)
                await p.screenshot(path=out / "error.png")
                raise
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
                f"http://127.0.0.1:{srv.server_port}/Zerana/v2/?weather=clear&fixed-resolution=1",
                out,
            )
        )
        srv.shutdown()
