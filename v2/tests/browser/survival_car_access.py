"""One continuous take at the first synthetic parking space, with real controls."""

import argparse
import asyncio
import functools
import http.server
import json
import os
import threading
from pathlib import Path

from game_streaming_smoke import PARKING, game_context, playing
from playwright.async_api import async_playwright
from provider_smoke import QuietHandler


async def run(browser, url, out, args):
    record = not args.no_video
    video = (
        dict(record_video_dir=out, record_video_size=dict(width=1088, height=612))
        if record
        else {}
    )
    ctx = await game_context(browser, viewport=dict(width=1088, height=612), **video)
    p = await ctx.new_page()
    errors = []
    p.on("pageerror", lambda e: errors.append(str(e)))
    slot = dict(
        version=1,
        introComplete=True,
        name="Camille",
        homeQuery="District",
        health=100,
        camera="third",
        checkpoint=dict(source="district", pitch=0.15, **PARKING),
        shelter=dict(seed=42, nightSeconds=300, elapsed=78, changes=[]),
    )
    await p.add_init_script(
        'if(!localStorage.getItem("zerana.save"))localStorage.setItem("zerana.save",'
        + json.dumps(json.dumps(slot))
        + ")"
    )
    try:
        await p.goto(url, wait_until="domcontentloaded")
        await p.locator("#game-continue").click()
        await playing(p)
        await p.get_by_role("button", name="Monter en voiture").wait_for(timeout=5000)
        if args.body:
            await p.keyboard.press("KeyE")
            await p.get_by_role("button", name="Sortir de la voiture").wait_for(
                timeout=5000
            )
            await p.keyboard.press("Escape")
            saved = await p.evaluate("JSON.parse(localStorage['zerana.save'])")
            assert saved["fleet"][0]["occupied"]
            saved["fleet"][0]["body"] = args.body
            await p.evaluate(
                "s=>localStorage.setItem('zerana.save',JSON.stringify(s))", saved
            )
            await p.reload(wait_until="domcontentloaded")
            await p.locator("#game-continue").click()
            await playing(p)
        await p.wait_for_function(
            "window.__ZERANA_PLAYER_DEBUG__?.character?.loaded", timeout=20000
        )
        await p.wait_for_timeout(760)
        keys = []
        tracing = args.trace or args.side is not None

        async def hit(key):
            keys.append((key, await p.evaluate("performance.now()")))
            await p.keyboard.press(key)

        if not args.body:
            await hit("KeyE")
        await p.get_by_role("button", name="Sortir de la voiture").wait_for(
            timeout=4000
        )
        await p.wait_for_timeout(1470)
        await hit("KeyC")
        await p.wait_for_timeout(2700)
        await p.keyboard.down("KeyW")
        await p.wait_for_timeout(1670)
        await p.keyboard.up("KeyW")
        await p.keyboard.down("Space")
        await p.wait_for_function(
            "parseInt(document.querySelector('#game-driving-speed').textContent)===0"
        )
        await p.keyboard.up("Space")
        await hit("KeyC")
        await p.wait_for_timeout(1050)
        if tracing:
            await p.evaluate(
                "s=>{window.endAccess=window.__ZERANA_REAL_DRIVE_FIXTURE__.traceAccess(s)}",
                args.side,
            )
        await hit("KeyE")
        await p.get_by_role("button", name="Monter en voiture").wait_for(timeout=4500)
        await p.wait_for_timeout(1240)
        await hit("KeyE")
        await p.wait_for_timeout(1170)
        await hit("KeyE")
        await p.wait_for_timeout(1220)
        if tracing:
            trace = await p.evaluate("window.endAccess()")
            (out / "contact.json").write_text(json.dumps(trace))
            contact = [r["gap"] for r in trace if r["gap"] is not None and r["visible"]]
            print(
                "handle samples",
                len(contact),
                "closest",
                min(contact, default=None),
                flush=True,
            )
            # Re-enter from the near side after the first validated exit.
            # Do not accept a missing animation or a hand that reaches the
            # car only after the door has swung into the survivor.
            if args.side:
                assert {r["side"] for r in trace} == {args.side}
            assert len(contact) >= 3 and min(contact) < 0.025, contact
            assert any(
                r["enter"]
                and r["visible"]
                and r["gap"] is not None
                and r["gap"] < 0.025
                and abs(r["angle"]) < 0.05
                for r in trace
            )
            assert any(not r["enter"] and r["visible"] for r in trace)
        state = await p.evaluate("JSON.parse(localStorage['zerana.save'])")
        assert not state["fleet"][0].get("occupied") and not errors, errors
        if args.body:
            assert state["fleet"][0]["body"] == args.body
        events = dict(keys=keys, ms=await p.evaluate("performance.now()"))
        (out / "events.json").write_text(json.dumps(events))
        print(state["fleet"][0]["body"], events, flush=True)
    finally:
        await ctx.close()
        if record:
            await p.video.save_as(out / "car.webm")


async def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path)
    parser.add_argument("out", type=Path)
    parser.add_argument("--body", choices=["hatchback", "estate", "cab"])
    parser.add_argument("--side", type=int, choices=[-1, 1])
    parser.add_argument("--trace", action="store_true")
    parser.add_argument("--no-video", action="store_true")
    args = parser.parse_args()
    root, out = args.root, args.out
    out.mkdir(exist_ok=True, parents=True)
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
                    f"http://127.0.0.1:{srv.server_port}/Zerana/v2/?fixed-resolution=1&weather=clear",
                    out,
                    args,
                )
        srv.shutdown()


if __name__ == "__main__":
    asyncio.run(main())
