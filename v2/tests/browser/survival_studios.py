"""Prepared landings in Orléans. Search the two desks, then reload the saved room."""

import asyncio
import functools
import http.server
import json
import math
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
            lon, lat = 1.9029944, 47.901300
            h = math.atan2(
                (1.9090352 - lon) * math.cos(math.radians(lat)), 47.901820 - lat
            )
            pt = dict(
                longitude=1.90924,
                latitude=47.90184,
                source="mapbox",
                heading=h,
                pitch=-0.53,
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
                homes = sorted(
                    [
                        m
                        for m in homes
                        if m.get("typology") == "apartment"
                        and m.get("camp")
                        and m["storeys"] > 1
                        and min(m["span"]) > 9
                    ],
                    key=lambda m: -min(m["span"]),
                )
                print("homes", len(homes), flush=True)
                assert not errors
                for home in sorted(homes, key=lambda m: "/66182522/" not in m["id"])[
                    :8
                ]:
                    pos = dict(
                        **home["camp"],
                        interior=home["id"],
                        heading=home["heading"],
                        source="mapbox",
                    )
                    await c.close()
                    c, p, e = await setup(
                        browser,
                        url,
                        pos,
                        allow_provider=True,
                        extra_save=dict(
                            camera="first",
                            shelter=dict(
                                seed=42, elapsed=78, nightSeconds=300, changes=[]
                            ),
                        ),
                    )
                    await p.set_viewport_size(dict(width=1200, height=750))
                    await p.get_by_role("button", name="Continuer", exact=True).click()
                    await playing(p, (9, 25))
                    await p.wait_for_timeout(1200)
                    info = await p.evaluate(
                        f"id=>{fixture}.shelters().find(x=>x.id===id)", home["id"]
                    )
                    print(
                        home["id"].split("/building/")[-1].split("/")[0],
                        home["span"],
                        info.get("floors"),
                        e,
                        flush=True,
                    )
                    if not any(f.get("paired") for f in info.get("floors", [])):
                        continue
                    assert info["floors"][1]["walkable"]
                    desks = [
                        i
                        for i in info["items"]
                        if i["kind"] == "desk" and i.get("level") == 1
                    ]
                    assert [i["zone"] for i in desks] == ["Studio 101", "Studio 102"]
                    assert len({i["id"] for i in desks}) == 2

                    async def studio(i, side=None):
                        return await p.evaluate(
                            f"a=>{fixture}.studio(...a)", [home["id"], 1, i, side]
                        )

                    async def cross(i, inside):
                        await p.keyboard.down("KeyW")
                        try:
                            await p.wait_for_function(
                                f"a=>{fixture}.studio(...a).depth*{1 if inside else -1}>.62",
                                arg=[home["id"], 1, i],
                                timeout=2600,
                            )
                        finally:
                            await p.keyboard.up("KeyW")
                        assert abs((await studio(i))["level"]) < 0.22

                    async def toggle(i, opened):
                        await p.get_by_role(
                            "button",
                            name="Ouvrir la porte" if opened else "Fermer la porte",
                            exact=True,
                        ).wait_for(timeout=3000)
                        await p.keyboard.press("KeyE")
                        await p.wait_for_function(
                            f"a=>{fixture}.studio(...a).open==={int(opened)}",
                            arg=[home["id"], 1, i],
                            timeout=3500,
                        )

                    for i, item in enumerate(desks):
                        initial = await studio(i, -1.45)
                        assert initial["open"] == 0 and initial["depth"] < -0.76, (
                            initial
                        )
                        await p.wait_for_timeout(460)
                        await p.screenshot(path=out / f"closed{i}.png")
                        await p.keyboard.down("KeyW")
                        try:
                            await p.wait_for_function(
                                f"a=>{fixture}.studio(...a).depth>-.39",
                                arg=[home["id"], 1, i],
                                timeout=2600,
                            )
                            await p.wait_for_timeout(190)
                        finally:
                            await p.keyboard.up("KeyW")
                        contact = await studio(i)
                        print("contact", i, contact["depth"], flush=True)
                        assert -0.52 < contact["depth"] < -0.25
                        await toggle(i, True)
                        await p.screenshot(path=out / f"open{i}.png")
                        await cross(i, True)
                        await studio(i, 1.1)
                        await p.wait_for_timeout(350)
                        await cross(i, False)
                        if i == 1:
                            await studio(i, -1.06)
                            await p.wait_for_timeout(360)
                            await toggle(i, False)
                        print("crossed both ways", i, flush=True)

                        ok = await p.evaluate(
                            f"a=>{fixture}.faceItem(...a)",
                            [home["id"], item["id"], 0, 1.42, 0.37, item["turn"]],
                        )
                        assert ok
                        await p.wait_for_timeout(550)
                        await (
                            p.locator("#game-door:visible")
                            .filter(has_text="Fouiller le bureau")
                            .wait_for(timeout=4200)
                        )
                        await p.keyboard.press("KeyB")
                        await p.wait_for_timeout(300)
                        await p.screenshot(path=out / f"sac{i}.png")
                        assert (
                            item["zone"].upper() in await p.locator("body").inner_text()
                        )
                        await p.keyboard.press("KeyB")
                        await p.wait_for_timeout(350)
                        await p.keyboard.press("KeyE")
                        await p.locator("#game-work:visible").wait_for(timeout=2000)
                        await p.wait_for_timeout(360)
                        await p.screenshot(path=out / f"studio{i}.png")
                        await p.locator("#game-work").wait_for(
                            state="hidden", timeout=5400
                        )
                        changes = await p.evaluate(
                            "JSON.parse(localStorage['zerana.save']).shelter.changes"
                        )
                        found = {
                            a["item"]
                            for a in changes
                            if a["room"] == home["id"] and a.get("searched")
                        }
                        assert found == {d["id"] for d in desks[: i + 1]}, found
                        print(item["zone"], "searched", found, flush=True)
                        # Stand near the opening, facing into the living area.
                        bed = next(
                            x
                            for x in info["items"]
                            if x.get("level") == 1
                            and x["zone"] == item["zone"]
                            and x["kind"] == "bed"
                        )
                        if await p.evaluate(
                            f"a=>{fixture}.faceItem(...a)",
                            [
                                home["id"],
                                bed["id"],
                                0,
                                3.18,
                                0.19,
                                bed["turn"] + (0.48 if i == 0 else -0.48),
                            ],
                        ):
                            await p.wait_for_timeout(540)
                            await p.screenshot(path=out / f"entry{i}.png")
                    assert not e, e
                    await p.keyboard.press("Escape")
                    storage = await c.storage_state()
                    await c.close()
                    c = await game_context(
                        browser,
                        storage_state=storage,
                        viewport=dict(width=1200, height=750),
                    )
                    p = await c.new_page()
                    p.on("pageerror", lambda err: e.append(str(err)))
                    await p.goto(url, wait_until="domcontentloaded")
                    await p.get_by_role("button", name="Continuer", exact=True).click()
                    await playing(p, (9, 25))
                    await p.wait_for_timeout(1450)
                    assert (await studio(0))["open"] == 1 and (await studio(1))[
                        "open"
                    ] == 0
                    for item in desks:
                        assert await p.evaluate(
                            f"a=>{fixture}.faceItem(...a)",
                            [home["id"], item["id"], 0, 1.42, 0.37, item["turn"]],
                        )
                        await p.wait_for_timeout(360)
                        await (
                            p.locator("#game-door:visible")
                            .filter(has_text="Déjà fouillé")
                            .wait_for(timeout=3500)
                        )
                    assert not e, e
                    print("Separate desks restored PASS", flush=True)
                    gate = await studio(1, 1.42)
                    await p.wait_for_timeout(360)
                    await p.keyboard.press("Escape")
                    saved = await p.evaluate("JSON.parse(localStorage['zerana.save'])")
                    assert saved["checkpoint"].get("interiorHeight", 0) > 2
                    await c.close()
                    saved["shelter"]["elapsed"] = 505
                    c, p, e = await setup(
                        browser,
                        url,
                        saved["checkpoint"],
                        allow_provider=True,
                        extra_save=dict(
                            camera="first",
                            shelter=saved["shelter"],
                            zombie=gate["zombie"],
                            doors=saved["doors"],
                        ),
                    )
                    await p.set_viewport_size(dict(width=1200, height=750))
                    await p.get_by_role("button", name="Continuer", exact=True).click()
                    await playing(p, (9, 25))
                    await p.wait_for_timeout(1650)
                    assert (await studio(1))["hits"] == 0
                    await p.screenshot(path=out / "quiet.png")
                    await p.keyboard.down("Space")
                    try:
                        await p.wait_for_function(
                            "!window.__ZERANA_PLAYER_DEBUG__.state.grounded",
                            timeout=1800,
                        )
                    finally:
                        await p.keyboard.up("Space")
                    await p.wait_for_function(
                        "window.__ZERANA_PLAYER_DEBUG__.state.grounded", timeout=1900
                    )
                    previous = 0
                    for j in range(50):
                        await p.wait_for_timeout(390)
                        now = await studio(1)
                        if j % 5 == 0:
                            print(
                                "walker",
                                await p.evaluate(
                                    "window.__ZERANA_NIGHT_DEBUG__()?.active[0]?.state"
                                ),
                                round(now["depth"], 2),
                                flush=True,
                            )
                        if now["hits"] != previous:
                            print("impacts", now["hits"], flush=True)
                            previous = now["hits"]
                            await p.screenshot(path=out / f"impact{previous}.png")
                        if now["broken"]:
                            break
                    assert now["broken"] and now["hits"] == 6
                    assert (await studio(0))["hits"] == 0
                    await p.wait_for_timeout(1050)
                    await p.screenshot(path=out / "breach.png")
                    await p.keyboard.press("Escape")
                    record = await p.evaluate("JSON.parse(localStorage['zerana.save'])")
                    assert [gate["key"], 6] in record["doorDamage"]
                    assert not e, e
                    assert record.get("health", 100) > 0
                    metrics = await p.evaluate("window.__ZERANA_NIGHT_DEBUG__()")
                    counts = {
                        k: v for k, v in metrics.items() if isinstance(v, (int, float))
                    }
                    (out / "navigation.json").write_text(json.dumps(counts, indent=2))
                    print("Studio breach PASS", counts, flush=True)
                    # Use the recorded damage at dawn with a single supplied board.
                    await c.close()
                    record["shelter"]["elapsed"] = 784
                    c, p, e = await setup(
                        browser,
                        url,
                        saved["checkpoint"],
                        allow_provider=True,
                        extra_save=dict(
                            camera="first",
                            shelter=record["shelter"],
                            doorDamage=record["doorDamage"],
                            doors=record["doors"],
                            inventory=dict(items=dict(wood=1, radio=1)),
                        ),
                    )
                    await p.set_viewport_size(dict(width=1200, height=750))
                    await p.get_by_role("button", name="Continuer", exact=True).click()
                    await playing(p, (9, 25))
                    await p.wait_for_timeout(900)
                    assert (await studio(1))["broken"]
                    await p.screenshot(path=out / "dawn.png")
                    await p.keyboard.press("KeyR")
                    await p.wait_for_function(
                        f"a=>!{fixture}.studio(...a).broken",
                        arg=[home["id"], 1, 1],
                        timeout=2300,
                    )
                    await p.wait_for_timeout(650)
                    await p.screenshot(path=out / "repair.png")
                    saved = await p.evaluate("JSON.parse(localStorage['zerana.save'])")
                    assert [gate["key"], 0, True] in saved["doorDamage"]
                    assert not saved["inventory"]["items"].get("wood")
                    assert not e, e
                    print("Repair PASS")
                    return
                raise AssertionError("no pair")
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
