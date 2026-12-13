"""One continuous take from the street into Semoy bakery, in an isolated profile.

Requires the driving benchmark build. Position the character once at the
start. From there only the camera and regular key bindings are controlled.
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
import time

from game_streaming_smoke import game_context, playing
from playwright.async_api import async_playwright
from provider_smoke import QuietHandler
from semoy_bakery_smoke import BAKERY, FIXTURE, START

root, out = map(pathlib.Path, sys.argv[1:3])
out.mkdir(exist_ok=True, parents=True)


def report_steps(rows):
    # A roll from heel to toe is expected. Compare the same physical
    # marker while pressed against the surface in consecutive frames.
    samples = []
    gaps = []
    for a, b in zip(rows, rows[1:]):
        dt = (b["t"] - a["t"]) / 1000
        if not (0 < dt < 0.05 and a["grounded"] and b["grounded"]):
            continue
        for left, right in zip(a["legs"], b["legs"]):
            if min(left["pressure"], right["pressure"]) < 0.7:
                continue
            pads = [
                key
                for key in ("heel", "toe")
                if right[key][3] is not None and left[key][3] is not None
            ]
            if not pads:
                continue
            k = min(pads, key=lambda k: right[k][3])
            gaps.append(max(0, -right[k][3]) * 100)
            if max(abs(right[k][3]), abs(left[k][3])) > 0.06:
                continue
            move = math.hypot(*(left[k][i] - right[k][i] for i in (0, 2)))
            samples.append(move / dt * 100)
    assert samples

    def q(v, n):
        return round(sorted(v)[int(n * len(v))], 2)

    result = dict(
        samples=len(samples),
        slideMedianCmPerSec=q(samples, 0.5),
        slideP85CmPerSec=q(samples, 0.85),
        penetrationP85Cm=q(gaps, 0.85),
        worstCm=max(gaps),
    )
    print(result, flush=True)
    (out / "steps-summary.json").write_text(json.dumps(result))


async def run(url):
    async with async_playwright() as pw:
        async with await pw.chromium.launch(
            executable_path=os.getenv("CHROMIUM_PATH"),
            args=[
                "--use-gl=angle",
                "--use-angle=" + os.getenv("ZERANA_TEST_ANGLE", "metal"),
            ],
        ) as b:
            c = await game_context(
                b,
                viewport=dict(width=1088, height=612),
                record_video_dir=out,
                record_video_size=dict(width=1088, height=612),
            )
            save = dict(
                name="Camille",
                homeQuery="Centre",
                version=1,
                introComplete=True,
                health=100,
                camera="third",
                checkpoint={**START, "pitch": 0},
                shelter=dict(seed=42, elapsed=78, nightSeconds=300, changes=[]),
            )
            await c.add_init_script(
                f'localStorage.setItem("zerana.save",{json.dumps(json.dumps(save))})'
            )
            p = await c.new_page()
            e = []
            p.on("pageerror", lambda error: e.append(str(error)))
            await p.goto(url, wait_until="domcontentloaded")
            try:
                await p.get_by_role("button", name="Continuer", exact=True).click()
                await playing(p, (9, 25))
                await p.wait_for_function(
                    "window.__ZERANA_STARTUP_DEBUG__?.fullWindowMs != null",
                    timeout=65000,
                )
                await p.wait_for_timeout(2100)
                bakery = await p.evaluate(BAKERY)
                door = next(d for d in bakery["entrances"] if d["edge"] == 3)

                def target(side, depth, pitch=0, limit=0.095):
                    h = door["heading"]
                    return dict(
                        longitude=door["longitude"]
                        + (math.cos(h) * side + math.sin(h) * (depth + 1.65))
                        / (111320 * math.cos(math.radians(door["latitude"]))),
                        latitude=door["latitude"]
                        + (-math.sin(h) * side + math.cos(h) * (depth + 1.65)) / 111200,
                        pitch=pitch,
                        limit=limit,
                    )

                async def look(q):
                    return await p.evaluate(f"a=>{FIXTURE}.aimAt(a)", q)

                async def turn(q):
                    await p.wait_for_function(
                        f"a=>Math.abs({FIXTURE}.aimAt(a).angle)<.05",
                        arg=q,
                        timeout=4200,
                    )

                async def walk(q, dist, run=False):
                    if run:
                        await p.keyboard.down("ShiftLeft")
                    await p.keyboard.down("KeyW")
                    try:
                        await p.wait_for_function(
                            f"a=>{FIXTURE}.aimAt(a).distance<{dist}",
                            arg=q,
                            timeout=7600,
                        )
                    except Exception:
                        print("STOP", await look(q), flush=True)
                        raise
                    finally:
                        if run:
                            await p.keyboard.up("ShiftLeft")
                        await p.keyboard.up("KeyW")

                sign = -1
                initial = target(sign * 10, -6)
                await p.evaluate(
                    f"a=>{FIXTURE}.visit(a)",
                    {
                        **initial,
                        "heading": door["heading"] - sign * math.pi / 2,
                        "pitch": 0.09,
                    },
                )
                await p.wait_for_timeout(900)
                measure = "--steps" in sys.argv
                if measure:
                    await p.evaluate(
                        f"()=>{{window.finishSteps={FIXTURE}.traceSteps()}}"
                    )
                start = time.monotonic()
                await p.wait_for_timeout(680)
                await walk(target(0, -6, 0.12), 0.9, True)
                await turn(target(0, 0.1, 0.09))
                await walk(target(0, -1.7, 0.1), 0.18)
                await turn(target(0, 0, 0.1))
                await p.get_by_role(
                    "button", name="Ouvrir la porte", exact=True
                ).wait_for(timeout=3600)
                await p.wait_for_timeout(350)
                await p.keyboard.press("KeyE")
                await p.wait_for_function(
                    f"key=>{BAKERY}.entrances.some(d=>d.id===key&&d.progress>.98)",
                    arg=door["id"],
                    timeout=5500,
                )
                await walk(target(0, 1.22, 0.13), 0.18)
                assert await p.evaluate(f"{BAKERY}.occupied")
                await walk(target(0, 2.95, 0.2), 0.18)
                home = await p.evaluate(
                    f"{FIXTURE}.shelters().find(h=>h.id.includes('/building/345781527/'))"
                )
                options = []
                for i in home["items"]:
                    if (
                        i.get("visible")
                        and not i["level"]
                        and i["kind"]
                        in (
                            "shelving",
                            "counter",
                            "box",
                            "crate",
                            "bag",
                            "desk",
                            "cooler",
                        )
                    ):
                        state = await look(dict(i, pitch=0, limit=0))
                        options.append((state["distance"], i))
                assert options
                dist, item = min(options, key=lambda pair: pair[0])
                await turn(dict(item, pitch=0.69, limit=0.069))
                if dist > 1.8:
                    await walk(dict(item, pitch=0.69, limit=0.09), 1.53)
                await (
                    p.locator("#game-door:visible")
                    .filter(has_text="Fouiller")
                    .wait_for(timeout=2500)
                )
                await p.keyboard.press("KeyE")
                await p.locator("#game-work:visible").wait_for(timeout=2200)
                await p.locator("#game-work").wait_for(state="hidden", timeout=5500)
                await p.wait_for_timeout(800)
                if measure:
                    rows = await p.evaluate("window.finishSteps()")
                    (out / "steps.json").write_text(json.dumps(rows))
                    assert len(rows) > 60
                    report_steps(rows)
                await p.keyboard.press("Escape")
                await p.wait_for_timeout(240)
                data = await p.evaluate(
                    "JSON.parse(localStorage.getItem('zerana.save'))"
                )
                assert data["checkpoint"]["interior"] == home["id"]
                assert any(
                    r["room"] == home["id"]
                    and r["item"] == item["id"]
                    and r.get("searched")
                    for r in data["shelter"]["changes"]
                )
                assert not e, e
                print(
                    "Street to bakery PASS",
                    round(time.monotonic() - start, 2),
                    flush=True,
                )
            except Exception:
                await p.screenshot(path=out / "failure.png")
                raise
            finally:
                await c.close()
                await p.video.save_as(out / "bakery.webm")


if __name__ == "__main__":
    with http.server.ThreadingHTTPServer(
        ("127.0.0.1", 0), functools.partial(QuietHandler, directory=root)
    ) as srv:
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        try:
            asyncio.run(run(f"http://127.0.0.1:{srv.server_port}/Zerana/v2/"))
        finally:
            srv.shutdown()
