"""Cross a public entrance on real data and check fitted, reachable fixtures."""

import asyncio
import functools
import http.server
import json
import math
import os
import sys
import threading
from pathlib import Path

from game_streaming_smoke import playing, setup
from playwright.async_api import async_playwright
from provider_smoke import QuietHandler
from semoy_bakery_smoke import FIXTURE, visit_approach

places = {
    "luneau": (1.947520, 47.933093, "school"),
    "bourg": (1.949845, 47.93288, "school"),
    "jeanne": (1.90536, 47.901458, "market"),
}


async def verify(browser, url, site, output):
    lon, lat, program = places[site]
    c, p, errors = await setup(
        browser,
        url,
        dict(longitude=lon, latitude=lat, source="mapbox", heading=0),
        allow_provider=True,
        extra_save=dict(
            camera="first",
            shelter=dict(seed=42, elapsed=67, nightSeconds=300, changes=[]),
        ),
    )
    try:
        await p.set_viewport_size(dict(width=1200, height=750))
        await p.get_by_role("button", name="Continuer", exact=True).click()
        await playing(p, (9, 25))
        await p.wait_for_function(
            "window.__ZERANA_STARTUP_DEBUG__?.fullWindowMs != null", timeout=65000
        )
        await p.wait_for_timeout(1750)
        data = await p.evaluate(f"{FIXTURE}.shelters()")

        def distance(r):
            return ((r["entry"]["longitude"] - lon) * 74000) ** 2 + (
                (r["entry"]["latitude"] - lat) * 111200
            ) ** 2

        room = min((r for r in data if r.get("program") == program), key=distance)
        assert distance(room) < 32**2
        if site == "luneau":
            assert max(room["span"]) > 60
        model = room["id"].split("/building/")[-1].split("/")[0]
        if "--trace" in sys.argv:
            await p.evaluate(f"""()=>{{
              const trace={FIXTURE}.traceInterior(),frames=[];
              let id=requestAnimationFrame(function next(t){{frames.push(t);id=requestAnimationFrame(next)}});
              window.endCampus=()=>{{cancelAnimationFrame(id);
                return {{frames,events:trace(),request:window.requestAt,opened:window.openedAt}}}};
            }}""")
        approach = {**room["entry"], "edge": 0}
        if "--walk" in sys.argv:
            h = room["heading"]
            approach["longitude"] -= (
                3.3 * math.sin(h) / (111320 * math.cos(math.radians(lat)))
            )
            approach["latitude"] -= 3.3 * math.cos(h) / 111200
            await visit_approach(p, approach)
            await p.wait_for_timeout(650)
            await p.keyboard.down("KeyW")
            try:
                await p.get_by_role(
                    "button", name="Ouvrir la porte", exact=True
                ).wait_for(timeout=5200)
            finally:
                await p.keyboard.up("KeyW")
        else:
            await visit_approach(p, approach)
        await p.get_by_role("button", name="Ouvrir la porte", exact=True).wait_for(
            timeout=9000
        )
        if "--trace" in sys.argv:
            # The game's capturing handler consumes KeyE. Mark the request
            # just before sending it, including Playwright input latency.
            await p.evaluate("window.requestAt=performance.now()")
        await p.keyboard.press("KeyE")
        await p.wait_for_function(
            f"k=>{FIXTURE}.inspectBuildings([k])[0].entrances.some(d=>d.progress>=.97)",
            arg=model,
            timeout=8900,
        )
        if "--trace" in sys.argv:
            await p.evaluate("window.openedAt=performance.now()")
        await p.keyboard.down("KeyW")
        try:
            await p.wait_for_function(
                f"k=>{FIXTURE}.inspectBuildings([k])[0].occupied",
                arg=model,
                timeout=6100,
            )
        finally:
            await p.keyboard.up("KeyW")
        if "--trace" in sys.argv:
            timing = await p.evaluate("window.endCampus()")
            (output / (site + "-trace.json")).write_text(json.dumps(timing))
            times = timing["frames"]
            print(
                site,
                "approach",
                len(times),
                "peak",
                round(max(b - a for a, b in zip(times, times[1:])), 1),
                [
                    e
                    for e in timing["events"]
                    if e[0]
                    in [
                        "prepareLayout",
                        "updateInterior",
                        "furnish",
                        "collide",
                        "mount",
                        "compileInterior",
                        "commitInterior",
                        "stageInterior",
                    ]
                ],
                flush=True,
            )
        await p.wait_for_timeout(620)
        info = await p.evaluate(
            f"id=>{FIXTURE}.shelters().find(x=>x.id===id)", room["id"]
        )
        await p.screenshot(path=output / (site + "-hall.png"))
        floor = info["floors"][0]
        if program == "school":
            h = info["heading"]

            def local(point):
                u = (
                    (point["longitude"] - info["entry"]["longitude"])
                    * 111320
                    * math.cos(math.radians(lat))
                )
                v = (point["latitude"] - info["entry"]["latitude"]) * 111200
                return [
                    round(u * math.cos(h) - v * math.sin(h), 3),
                    round(u * math.sin(h) + v * math.cos(h) - 1.7, 3),
                ]

            outline = await p.evaluate(f"k=>{FIXTURE}.inspectBuildings([k])[0]", model)
            entrances = []
            for door in outline["entrances"]:
                x, z = local(door)
                a = door["heading"] - h
                entrances.append(
                    [
                        round(x + math.sin(a) * 1.65, 2),
                        round(z + math.cos(a) * 1.65, 2),
                        round(a, 2),
                    ]
                )
            plan = dict(
                vertices=[
                    local(dict(longitude=x, latitude=y)) for x, y in outline["vertices"]
                ],
                entrances=entrances,
                items=[
                    [i["kind"], i["id"], *local(i), i.get("zone"), i["visible"]]
                    for i in info["items"]
                    if not i["level"]
                ],
                floor=floor,
            )
            (output / (site + "-plan.json")).write_text(
                json.dumps(plan, ensure_ascii=False, indent=2)
            )
        assert (
            floor["level"] == 0
            and floor["accessible"]
            and floor["walkable"]
            and floor["labels"]
        ), floor
        if "--trace" in sys.argv and "--wings" not in sys.argv:
            assert not errors, errors
            return
        if program == "school" and "--wings" in sys.argv:
            print(
                site, len(floor["passages"]), floor["fixtures"], floor["ms"], flush=True
            )

            async def gate(i, side=None):
                return await p.evaluate(
                    f"a=>{FIXTURE}.studio(...a)", [room["id"], 0, i, side]
                )

            assert len(floor["passages"]) >= 2, floor
            for i, passage in enumerate(floor["passages"]):
                assert passage["open"] == 0
                state = await gate(i, -1.16)
                await p.wait_for_timeout(490)
                await p.screenshot(path=output / f"{site}-{i}-door.jpg", quality=90)
                assert -0.1 > state["depth"] and abs(state["level"]) < 0.2
                await (
                    p.locator("#game-door:visible")
                    .filter(has_text="Ouvrir la porte")
                    .wait_for(timeout=3600)
                )
                await p.keyboard.press("KeyE")
                await p.wait_for_function(
                    f"a=>{FIXTURE}.studio(...a)?.open>.97",
                    arg=[room["id"], 0, i],
                    timeout=4600,
                )
                await p.wait_for_timeout(240)
                await p.screenshot(path=output / f"{site}-{i}-open.jpg", quality=92)
                if i == 0:
                    await p.keyboard.press("Escape")
                    await p.locator('#game[data-state="paused"]').wait_for()
                    await p.wait_for_timeout(380)
                    sample = await p.evaluate(
                        f"id=>{FIXTURE}.wingProfile(id)", room["id"]
                    )
                    print(site, "batch", json.dumps(sample), flush=True)
                    assert sample["batches"] < sample["meshes"]
                    assert sample["calls"][1] < sample["calls"][0], sample
                    assert (
                        sample["delta"]["diffs"] < sample["delta"]["pixels"] * 0.002
                    ), sample
                    await p.get_by_role("button", name="Reprendre", exact=True).click()
                    await p.locator('#game[data-state="playing"]').wait_for(
                        timeout=2900
                    )
                await p.keyboard.down("KeyW")
                try:
                    await p.wait_for_function(
                        f"a=>{FIXTURE}.studio(...a)?.depth>1.36",
                        arg=[room["id"], 0, i],
                        timeout=4600,
                    )
                finally:
                    await p.keyboard.up("KeyW")
                await p.wait_for_timeout(280)
                await p.screenshot(path=output / f"{site}-{i}-room.jpg", quality=92)
                await p.keyboard.press("KeyB")
                await (
                    p.locator("#game-field")
                    .filter(has_text=passage["label"].upper())
                    .wait_for(timeout=3000)
                )
                await p.keyboard.press("KeyB")
                await p.wait_for_timeout(360)
                await p.keyboard.down("KeyS")
                try:
                    await p.wait_for_function(
                        f"a=>{FIXTURE}.studio(...a)?.depth<-.61",
                        arg=[room["id"], 0, i],
                        timeout=4600,
                    )
                finally:
                    await p.keyboard.up("KeyS")
                print(site, passage["label"], "there and back", flush=True)
            assert not errors, errors
        if program == "school" and "--services" in sys.argv:
            await verify_services(p, info, site, output)
            assert not errors, errors
            return
        for obj in info["items"]:
            if program == "school" and "--wings" in sys.argv and obj["id"] < 2048:
                continue
            if (
                obj["kind"]
                not in ["schoolDesk", "counter", "shelving", "cabinet", "desk"]
                or obj.get("level")
                or not obj.get("visible")
            ):
                continue
            label = {
                "schoolDesk": "le pupitre",
                "counter": "le comptoir",
                "shelving": "le rayon",
                "cabinet": "l’armoire médicale",
                "desk": "le bureau",
            }[obj["kind"]]
            for side, turn in [
                (0, 0),
                (0, 1.57),
                (0, -1.57),
                (0, 3.14159),
                (0.38, 0),
                (-0.38, 0),
            ]:
                if not await p.evaluate(
                    f"a=>{FIXTURE}.faceItem(...a)",
                    [
                        room["id"],
                        obj["id"],
                        side,
                        1.3
                        if obj["id"] >= 2048
                        else 1.22
                        if obj["kind"] == "shelving"
                        else 1.65,
                        0.70 if obj["id"] >= 2048 else 0.44,
                        obj["turn"] + turn,
                    ],
                ):
                    continue
                await p.wait_for_timeout(430)
                if (
                    not await p.locator("#game-door:visible")
                    .filter(has_text="Fouiller " + label)
                    .count()
                ):
                    continue
                await p.keyboard.press("KeyE")
                await p.locator("#game-work:visible").wait_for(timeout=1800)
                await p.wait_for_timeout(370)
                await p.screenshot(path=output / (site + "-search.png"))
                await p.locator("#game-work").wait_for(state="hidden", timeout=6500)
                changes = await p.evaluate(
                    "JSON.parse(localStorage['zerana.save']).shelter.changes"
                )
                assert any(
                    a.get("searched")
                    and a["room"] == room["id"]
                    and a["item"] == obj["id"]
                    for a in changes
                )
                assert not errors, errors
                print(site, "PASS", label, floor, flush=True)
                saved = await p.evaluate("JSON.parse(localStorage['zerana.save'])")
                return saved, [
                    room["id"],
                    obj["id"],
                    side,
                    1.65,
                    0.44,
                    obj["turn"] + turn,
                ]
        raise AssertionError("No accessible container")
    except Exception:
        await p.screenshot(path=output / f"{site}-stop.jpg")
        print(site, errors[:1], flush=True)
        raise
    finally:
        await c.close()


async def verify_services(page, info, site, output):
    # After the gate walk, place the eye on each interaction approach.
    # Searching and saving still run via normal game controls.
    targets = [
        ("Cantine", "cooler", "le réfrigérateur", 1.04, 0.52),
        ("Infirmerie", "cabinet", "l’armoire médicale", 0.96, 0.6),
        ("Sanitaires", "basin", "le lavabo", 1.0, 0.79),
    ]
    room = info["id"]
    saved = []
    read = "JSON.parse(localStorage['zerana.save'])"

    async def face(obj, depth, pitch, label):
        assert await page.evaluate(
            f"a=>{FIXTURE}.faceItem(...a)",
            [room, obj["id"], 0, depth, pitch, obj["turn"]],
        ), obj["kind"]
        await page.wait_for_timeout(420)
        await (
            page.locator("#game-door:visible")
            .filter(has_text=label)
            .wait_for(timeout=2600)
        )

    for zone, kind, label, depth, pitch in targets:
        obj = next(
            i
            for i in info["items"]
            if i["kind"] == kind
            and i.get("zone") == zone
            and i["id"] >= 2048
            and not i["level"]
        )
        if kind in ("cabinet", "cooler"):
            assert obj["depleted"] is False
        await face(obj, depth, pitch, "Fouiller " + label)
        await page.keyboard.press("KeyE")
        await page.locator("#game-work:visible").wait_for(timeout=1800)
        await page.wait_for_timeout(410)
        await page.screenshot(path=output / f"{site}-{kind}.jpg", quality=92)
        await page.locator("#game-work").wait_for(state="hidden", timeout=6500)
        state = await page.evaluate(read)
        assert any(
            c["room"] == room and c["item"] == obj["id"] and c.get("searched")
            for c in state["shelter"]["changes"]
        )
        saved.append((obj, depth, pitch))
        print(site, zone, kind, obj["id"], "searched", flush=True)
    await page.reload(wait_until="domcontentloaded")
    await page.locator("#game-continue").click()
    await playing(page, (9, 25))
    await page.wait_for_function(
        f"id=>{FIXTURE}.shelters().some(r=>r.id===id&&r.occupied)",
        arg=room,
        timeout=14000,
    )
    restored = await page.evaluate(f"id=>{FIXTURE}.shelters().find(r=>r.id===id)", room)
    assert (await page.evaluate(read))["inventory"] == state["inventory"]
    for obj, depth, pitch in saved:
        assert any(
            i["id"] == obj["id"]
            and i["kind"] == obj["kind"]
            and i.get("zone") == obj["zone"]
            and (obj["kind"] == "basin" or i["depleted"])
            for i in restored["items"]
        )
        await face(obj, depth, pitch, "Déjà fouillé")
        await page.screenshot(
            path=output / f"{site}-{obj['kind']}-empty.jpg", quality=92
        )
    print(site, "three empty containers after reload", flush=True)


async def run(url, output):
    async with async_playwright() as pw:
        async with await pw.chromium.launch(
            executable_path=os.getenv("CHROMIUM_PATH"),
            args=[
                "--use-gl=angle",
                "--use-angle=" + os.getenv("ZERANA_TEST_ANGLE", "metal"),
            ],
        ) as browser:
            for site in [
                s
                for s in sys.argv[3:]
                if s not in ("--wings", "--services", "--trace", "--walk")
            ] or places:
                await verify(browser, url, site, output)


if __name__ == "__main__":
    root, output = map(Path, sys.argv[1:3])
    output.mkdir(exist_ok=True, parents=True)
    with http.server.ThreadingHTTPServer(
        ("127.0.0.1", 0), functools.partial(QuietHandler, directory=root)
    ) as srv:
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        asyncio.run(
            run(
                f"http://127.0.0.1:{srv.server_port}/Zerana/v2/?weather=clear&fixed-resolution=1",
                output,
            )
        )
        srv.shutdown()
