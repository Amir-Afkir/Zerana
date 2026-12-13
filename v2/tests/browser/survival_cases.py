"""Isolated synthetic district. Supply the root containing Zerana/v2 and optionally case names."""

import asyncio
import functools
import http.server
import math
import os
import pathlib
import re
import sys
import threading

from game_streaming_smoke import HOUSE, PARKING, STAIR, STREET, playing, setup
from playwright.async_api import async_playwright
from provider_smoke import QuietHandler

root = pathlib.Path(sys.argv[1])
read = "JSON.parse(localStorage['zerana.save'])"


async def run(url):
    async with async_playwright() as pw:
        async with await pw.chromium.launch(
            executable_path=os.environ.get("CHROMIUM_PATH"),
            args=[
                "--use-gl=angle",
                "--use-angle=" + os.getenv("ZERANA_TEST_ANGLE", "swiftshader"),
                "--enable-unsafe-swiftshader",
            ],
        ) as b:

            async def play(location, save):
                c, p, e = await setup(
                    b,
                    url + ("?weather=heat" if case == "heat" else ""),
                    location,
                    extra_save=save,
                )
                await p.set_viewport_size(dict(width=1100, height=740))
                await p.get_by_role("button", name="Continuer", exact=True).click()
                await playing(p)
                await p.wait_for_timeout(600)
                return c, p, e

            async def click(label):
                await p.get_by_role("button", name=label, exact=True).click(
                    timeout=4000
                )

            async def bag():
                await p.keyboard.press("KeyB")
                await p.wait_for_timeout(280)

            async def finish():
                await p.locator("#game-work:visible").wait_for(timeout=2000)
                await p.locator("#game-work").wait_for(state="hidden", timeout=11500)
                assert not e, e

            async def save():
                return await p.evaluate(read)

            extra = dict(
                shelter=dict(seed=42, nightSeconds=300, elapsed=30, changes=[]),
                inventory=dict(items={"wood": 2, "cloth": 2, "fuel": 1}),
            )
            for case in sys.argv[2:] or [
                "trunk",
                "stacks",
                "storage",
                "service",
                "interrupt",
                "breach",
                "heat",
            ]:
                try:
                    if case == "heat":
                        c, p, e = await play(
                            STREET,
                            dict(
                                thirst=0.625,
                                inventory=dict(items={"water": 2}),
                                shelter=extra["shelter"],
                            ),
                        )
                        assert (
                            await p.evaluate("window.__ZERANA_WEATHER_DEBUG__.heat")
                            == 1
                        )
                        await (
                            p.locator("#game-combat-status")
                            .filter(has_text="Tu as soif")
                            .wait_for(timeout=6200)
                        )
                        await p.screenshot(path=root / "soif.png")
                        await bag()
                        await click("Utiliser Bouteille d’eau")
                        await p.wait_for_timeout(280)
                        await p.screenshot(path=root / "eau.png")
                        data = await save()
                        assert (
                            data.get("thirst", 0) < 0.01
                            and data["inventory"]["items"]["water"] == 1
                        )
                    elif case == "service":
                        # Use the generated parking space. Only the body type,
                        # breakdown and supplies are prepared for this scenario.
                        c, p, e = await play(PARKING, extra)
                        await bag()
                        await click("Fouiller le coffre · 2 s")
                        await finish()
                        parked = (await save())["fleet"][0]
                        await c.close()
                        parked.update(
                            body="estate",
                            battery=0,
                            condition=0.15,
                            tyres=0.35,
                            fuel=0.55,
                        )
                        c, p, e = await play(
                            PARKING,
                            dict(
                                shelter=extra["shelter"],
                                fleet=[parked],
                                needs={"sleep": 0.62},
                                inventory={"items": {"parts": 3, "cells": 1}},
                            ),
                        )
                        await p.keyboard.press("KeyE")
                        await (
                            p.locator("#game-combat-status")
                            .filter(has_text="Batterie vide")
                            .wait_for(timeout=2000)
                        )
                        for action in [
                            "Remplacer la batterie · 5 s",
                            "Réviser le véhicule · 5 s",
                            "Réparer les pneus · 4 s",
                        ]:
                            await bag()
                            await click(action)
                            await finish()
                        restored = await save()
                        assert len(restored["fleet"]) == 1
                        car = restored["fleet"][0]
                        assert (
                            car["id"] == parked["id"]
                            and car["cargo"] == parked["cargo"]
                        )
                        assert (
                            car["condition"] > 0.65
                            and car["battery"] == car["tyres"] == 1
                        )
                        assert not any(
                            restored["inventory"]["items"].get(k)
                            for k in ("cells", "parts")
                        )
                        await p.keyboard.press("KeyE")
                        await p.get_by_role(
                            "button", name="Sortir de la voiture"
                        ).wait_for(timeout=4000)
                        await bag()
                        await click("Dormir dans le break · 10 s")
                        await p.locator("#game-work:visible").wait_for(timeout=2000)
                        # The entry animation takes 0.7 seconds. Inspect the
                        # parked vehicle while resting after the door closes.
                        await p.wait_for_timeout(1200)
                        assert not await p.evaluate(
                            "window.__ZERANA_PLAYER_DEBUG__.character.visible"
                        )
                        await p.screenshot(path=root / "break.png")
                        await p.locator("#game-work").wait_for(
                            state="hidden", timeout=17000
                        )
                        rested = await save()
                        assert (
                            rested["needs"]["sleep"] < 0.01
                            and rested["fleet"][0]["occupied"]
                        )
                    elif case == "storage":
                        mat = dict(
                            longitude=1.948923342344,
                            latitude=47.932367,
                            heading=math.pi,
                            interior=HOUSE,
                        )
                        c, p, e = await play(
                            mat,
                            dict(
                                shelter={**extra["shelter"], "refuge": HOUSE},
                                inventory=dict(items={"wood": 12, "water": 2}),
                            ),
                        )
                        await bag()
                        toggle = p.get_by_role("checkbox", name="Transférer par pile")
                        await toggle.check(timeout=3000)
                        await click("Déposer ×7 · Planche")
                        await click("Déposer ×1 · Eau")
                        state = await save()
                        assert state["inventory"]["items"]["wood"] == 5
                        assert state["inventory"]["items"]["water"] == 1
                        assert state["shelter"]["expedition"]["bases"][0]["stock"] == {
                            "wood": 7,
                            "water": 1,
                        }
                        await p.screenshot(path=root / "reserve.png")
                        await click("Prendre ×7 · Planche")
                        await toggle.uncheck()
                        await click("Prendre · Eau")
                        state = await save()
                        assert state["inventory"]["items"]["wood"] == 12
                        assert state["inventory"]["items"]["water"] == 2
                        assert not state["shelter"]["expedition"]["bases"][0]["stock"]
                    elif case == "stacks":
                        c, p, e = await play(
                            PARKING,
                            {
                                **extra,
                                "inventory": dict(items={"wood": 20, "water": 1}),
                            },
                        )
                        await bag()
                        await click("Fouiller le coffre · 2 s")
                        await finish()
                        await bag()
                        toggle = p.get_by_role("checkbox", name="Transférer par pile")
                        await toggle.check()
                        button = p.get_by_role(
                            "button", name=re.compile(r"Ranger ×[0-9]+ · Planche")
                        )
                        text = await button.inner_text()
                        amount = int(text.split("×")[1])
                        assert 0 < amount < 20
                        await p.screenshot(path=root / "pile.png")
                        # A stale click queued on the old control is ignored.
                        await button.evaluate("el=>{el.click();el.click()}")
                        state = await save()
                        assert state["inventory"]["items"]["wood"] == 20 - amount
                        assert state["fleet"][0]["cargo"]["stock"]["wood"] == amount
                        assert await toggle.is_checked()
                        assert await p.get_by_role(
                            "button", name="Ranger · Planche", exact=True
                        ).is_disabled()
                        await p.set_viewport_size(dict(width=390, height=780))
                        undo = p.get_by_role(
                            "button", name=f"Reprendre ×{amount} · Planche", exact=True
                        )
                        await undo.scroll_into_view_if_needed()
                        assert await toggle.evaluate("""e=>{
                          const knob=getComputedStyle(e,'::after');
                          const end=parseFloat(knob.left)+parseFloat(knob.width)+new DOMMatrix(knob.transform).m41;
                          return end<=e.clientWidth;
                        }""")
                        assert await p.evaluate(
                            "document.documentElement.scrollWidth<=390 && document.querySelector('#game-field').scrollWidth<=document.querySelector('#game-field').clientWidth+1"
                        )
                        await p.screenshot(path=root / "pile-mobile.png")
                        await p.reload(wait_until="domcontentloaded")
                        await p.locator("#game-continue").click()
                        await playing(p)
                        await p.wait_for_timeout(620)
                        await bag()
                        assert not await toggle.is_checked()
                        await toggle.check()
                        await undo.click(timeout=3600)
                        current = await save()
                        assert current["inventory"]["items"]["wood"] == 20
                        assert not current["fleet"][0]["cargo"]["stock"].get("wood")
                    elif case == "trunk":
                        c, p, e = await play(PARKING, extra)
                        await bag()
                        await click("Fouiller le coffre · 2 s")
                        await finish()
                        await bag()
                        await click("Ranger · Planche")
                        await p.screenshot(path=root / "coffre.png")
                        data = await save()
                        assert (
                            len(data["fleet"]) == 1
                            and data["fleet"][0]["cargo"]["stock"]["wood"] == 1
                        )
                        await c.close()
                        c, p, e = await play(
                            PARKING,
                            {
                                "shelter": data["shelter"],
                                "fleet": data["fleet"],
                                "inventory": data["inventory"],
                            },
                        )
                        await bag()
                        await click("Reprendre · Planche")
                        assert (await save())["inventory"]["items"]["wood"] == 2
                        await click("Ravitailler le véhicule · 4 s")
                        await finish()
                        assert (await save())["fleet"][0]["fuel"] > data["fleet"][0][
                            "fuel"
                        ]
                        await p.keyboard.press("KeyE")
                        leave = p.get_by_role("button", name="Sortir de la voiture")
                        await leave.wait_for(timeout=4000)
                        await p.keyboard.press("KeyC")
                        await p.wait_for_timeout(710)
                        status = await p.locator("#game-combat-status").bounding_box()
                        speed = await p.locator("#game-driving-speed").bounding_box()
                        assert (
                            status
                            and speed
                            and status["y"] + status["height"] <= speed["y"]
                        )
                        await p.screenshot(path=root / "cabine.png")
                        await p.keyboard.press("KeyC")
                        await p.wait_for_timeout(450)
                        await p.keyboard.press("KeyE")
                        await leave.wait_for(state="hidden", timeout=3000)
                    if case == "interrupt":
                        c, p, e = await play(STREET, extra)
                        await bag()
                        await p.locator("#game-field .workshop summary").click()
                        await click("Coudre un bandage · 3 s")

                        await p.keyboard.down("KeyW")
                        await p.wait_for_timeout(1340)
                        await p.keyboard.up("KeyW")
                        await p.locator("#game-work").wait_for(
                            state="hidden", timeout=1200
                        )
                        await p.keyboard.press("Escape")
                        assert (await save())["inventory"]["items"]["cloth"] == 2
                    if case == "breach":
                        loc = {**STAIR, "pitch": 0, "heading": 0}
                        zombie = dict(
                            longitude=STAIR["longitude"],
                            latitude=47.932410,
                            yaw=math.pi,
                            health=3,
                        )
                        initial = {
                            **extra,
                            "zombie": zombie,
                            "shelter": dict(
                                seed=42,
                                nightSeconds=300,
                                elapsed=481,
                                changes=[],
                                refuge=HOUSE,
                            ),
                            "doorDamage": [[HOUSE, 5]],
                            "inventory": {
                                "items": {"radio": 1, "pulse": 1},
                                "equipped": "pulse",
                            },
                        }
                        c, p, e = await play(loc, initial)
                        for j in range(17):
                            await p.keyboard.press("KeyF")
                            await p.wait_for_timeout(820)
                            if (await save()).get("doorDamage", [[None, 0]])[0][1] >= 6:
                                break
                        await p.wait_for_function(
                            'document.querySelector("#game-shelter-objective").textContent.includes("zombie est entré")',
                            timeout=9000,
                        )
                        await p.screenshot(path=root / "attaque.png")
                        await p.keyboard.press("Escape")
                        data = await save()
                        assert (
                            data["doorDamage"][0][1] >= 6
                            and data["shelter"]["expedition"]["breaches"] == 1
                        )
                        await c.close()
                        c, p, e = await play(
                            loc,
                            {
                                k: v
                                for k, v in data.items()
                                if k in ["inventory", "shelter", "zombie", "doorDamage"]
                            },
                        )
                        assert (await save())["doorDamage"][0][1] >= 6
                    assert not e, e
                    print(case, "PASS", flush=True)
                except Exception:
                    await p.screenshot(path=root / (case + "-failure.png"))
                    raise
                finally:
                    await c.close()


with http.server.ThreadingHTTPServer(
    ("127.0.0.1", 0), functools.partial(QuietHandler, directory=root)
) as srv:
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    asyncio.run(run(f"http://127.0.0.1:{srv.server_port}/Zerana/v2/"))
    srv.shutdown()
