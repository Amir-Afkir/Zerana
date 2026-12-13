"""Repair a chair in a driving-benchmark build. Semoy saves from survival_journey,
components and viewpoints are prepared. Crafting and carrying use the game UI.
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
    save["inventory"] = {"items": dict(parts=2)}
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

    fixture = "window.__ZERANA_REAL_DRIVE_FIXTURE__"
    room = home["id"]
    slot = next(i["id"] for i in home["items"] if i["kind"] == "chair")

    async def item():
        return await p.evaluate(
            f"a=>{fixture}.shelters().find(r=>r.id===a[0]).items.find(i=>i.id===a[1])",
            [room, slot],
        )

    async def face(params):
        if not await p.evaluate(f"a=>{fixture}.faceItem(...a)", [room, slot, *params]):
            return False
        await p.wait_for_timeout(470)
        return await p.evaluate(
            f"id=>{fixture}.shelters().some(r=>r.id===id&&r.occupied)", room
        )

    try:
        await open_world()
        original = await item()
        assert not original["restored"]
        for turn in [0, 1.57, -1.57, 3.14, 0.785, -0.785, 2.356, -2.356]:
            params = [0, 1.36, 0.74, turn]
            if (
                await face(params)
                and await p.get_by_text(
                    "Réparable dans le sac", exact=False
                ).first.is_visible()
            ):
                break
        else:
            raise AssertionError("chair not reachable")
        await p.screenshot(path=out / "avant.png")
        name = "Réparer la chaise"
        initial = await p.evaluate(read)
        cancelled = await craft(name, True)
        assert (
            cancelled["inventory"] == initial["inventory"]
            and not (await item())["restored"]
        )
        result = await craft(name)
        assert result["inventory"]["items"]["parts"] == 1
        assert result["checkpoint"].get("interior") == room
        await p.wait_for_timeout(1500)
        await p.screenshot(path=out / "apres.png")
        after = await item()
        assert after["restored"] and abs(after["top"] - 0.92) < 0.001
        await p.reload(wait_until="domcontentloaded")
        saved = await p.evaluate(read)
        assert saved["checkpoint"].get("interior") == room
        assert saved["shelter"]["changes"] == result["shelter"]["changes"]
        assert saved["inventory"] == result["inventory"]
        await open_world()
        await p.wait_for_function(
            f"id=>{fixture}.shelters().some(r=>r.id===id&&r.occupied)",
            arg=room,
            timeout=5000,
        )
        await p.screenshot(path=out / "retour.png")
        returned = await item()
        print("top", original["top"], after["top"], returned["top"], flush=True)
        assert (
            returned["restored"]
            and returned["visible"]
            and after["top"] == returned["top"]
        )
        await p.keyboard.press("KeyB")
        await p.locator("#game-bag").wait_for()
        assert not await p.get_by_role("button", name=name).count()
        await p.keyboard.press("KeyB")
        await p.wait_for_timeout(300)
        await p.keyboard.press("KeyE")
        await p.wait_for_timeout(400)
        held = (await p.evaluate(read))["shelter"]["carried"]
        assert held["item"] == slot and held["room"] == room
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
