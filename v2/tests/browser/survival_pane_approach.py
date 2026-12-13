"""Look through a real Semoy site's fictional pane, then break it with E."""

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

from game_streaming_smoke import playing, setup
from playwright.async_api import async_playwright
from provider_smoke import QuietHandler
from semoy_bakery_smoke import FIXTURE


async def run(url, home, out):
    entry = home["entry"]
    async with async_playwright() as pw:
        async with await pw.chromium.launch(
            executable_path=os.getenv("CHROMIUM_PATH"),
            args=[
                "--use-gl=angle",
                "--use-angle=" + os.getenv("ZERANA_TEST_ANGLE", "metal"),
            ],
        ) as browser:
            c, p, errors = await setup(
                browser,
                url,
                dict(
                    **{
                        **entry,
                        "heading": entry["heading"] + math.pi,
                        "source": "mapbox",
                    }
                ),
                allow_provider=True,
                extra_save=dict(
                    camera="first",
                    shelter=dict(seed=42, nightSeconds=300, changes=[], elapsed=78),
                ),
            )
            p.on(
                "console",
                lambda msg: (
                    errors.append(msg.text[:240])
                    if "Shader Error" in msg.text
                    else None
                ),
            )
            try:
                await p.set_viewport_size(dict(width=1200, height=750))
                clicked = time.monotonic()
                await p.get_by_role("button", name="Continuer", exact=True).click()
                await playing(p, (9, 25))
                control = time.monotonic() - clicked
                await p.wait_for_function(
                    "window.__ZERANA_STARTUP_DEBUG__?.fullWindowMs != null",
                    timeout=85000,
                )
                full = time.monotonic() - clicked
                await p.wait_for_timeout(1450)
                query = f"id=>{FIXTURE}.shelters().find(r=>r.id===id).panes"

                async def panes():
                    return await p.evaluate(query, home["id"])

                initial = await panes()
                assert initial
                g = initial[0]["outside"]

                async def shot(label):
                    await p.screenshot(path=out / (label + ".png"))
                    state = await panes()
                    prompt = await p.evaluate(
                        "()=>document.querySelector('#game-door').hidden?'':document.querySelector('#game-door-label').textContent"
                    )
                    print(
                        label,
                        sum(bool(i.get("ready")) for i in state),
                        prompt,
                        flush=True,
                    )
                    assert not errors, errors[:1]
                    return prompt, state[0].get("ready")

                continuous = "--walk" in sys.argv
                for d in (5.6,) if continuous else (5.6, 4.1, 2.7, 1.14):
                    lon = g["longitude"] - (d - 1) * math.sin(g["heading"]) / (
                        111320 * math.cos(math.radians(g["latitude"]))
                    )
                    lat = g["latitude"] - (d - 1) * math.cos(g["heading"]) / 111200
                    await p.evaluate(
                        f"a=>{FIXTURE}.visit(a)",
                        dict(
                            longitude=lon,
                            latitude=lat,
                            heading=g["heading"],
                            pitch=0.10,
                        ),
                    )
                    await p.wait_for_timeout(2150 if d == 5.6 else 900)
                    prompt, ready = await shot(str(d))
                    if "--baseline" not in sys.argv:
                        assert ready == (d < 4.8), (d, ready)
                    if d > 1.65:
                        assert "Briser" not in prompt
                if continuous:
                    if "--trace" in sys.argv:
                        await p.evaluate(
                            f"()=>{{window.stopInteriorTrace={FIXTURE}.traceInterior?.()}}"
                        )
                    await p.evaluate("""()=>{window.approachFrames=[];requestAnimationFrame(function tick(t){
                    if(!window.approachFrames)return;
                    const s=window.__ZERANA_PLAYER_DEBUG__.state;
                    window.approachFrames.push([t,...Object.values(s.ecefPosition)]);requestAnimationFrame(tick);
                    })}""")
                    await p.keyboard.down("KeyW")
                    try:
                        await (
                            p.locator("#game-door:visible")
                            .filter(has_text="Briser la vitre")
                            .wait_for(timeout=4500)
                        )
                    finally:
                        await p.keyboard.up("KeyW")
                    frames = await p.evaluate(
                        "()=>{const v=window.approachFrames;window.approachFrames=null;return v}"
                    )
                    trace = await p.evaluate("()=>window.stopInteriorTrace?.()")
                    (out / "timeline.json").write_text(
                        json.dumps(
                            {
                                "playingSeconds": control,
                                "fullSeconds": full,
                                "samples": trace,
                                "frames": [
                                    [t, round(math.dist(frames[0][1:], point), 2)]
                                    for t, *point in frames
                                ],
                            }
                        )
                    )
                    intervals = sorted(b[0] - a[0] for a, b in zip(frames, frames[1:]))
                    dist = math.dist(frames[0][1:], frames[-1][1:])
                    print(
                        "walk",
                        round(dist, 2),
                        len(frames),
                        "p95",
                        round(intervals[int(len(intervals) * 0.95)], 2),
                        "max",
                        round(intervals[-1], 2),
                        flush=True,
                    )
                    assert 3.45 < dist < 5.55
                    (out / "frames.json").write_text(json.dumps(intervals))
                    prompt, ready = await shot("walk")
                    if "--baseline" not in sys.argv:
                        assert ready
                assert "Briser" in prompt
                await p.keyboard.press("KeyE")
                await p.wait_for_function(
                    "key=>JSON.parse(localStorage['zerana.save']).brokenPanes?.includes(key)",
                    arg=initial[0]["id"],
                    timeout=4500,
                )
                await p.wait_for_timeout(580)
                await shot("broken")
                print("PASS", flush=True)
            except Exception:
                await p.screenshot(path=out / "stop.png")
                print(errors[:1], flush=True)
                raise
            finally:
                await c.close()


if __name__ == "__main__":
    root, reference, out = map(Path, sys.argv[1:4])
    out.mkdir(exist_ok=True, parents=True)
    with http.server.ThreadingHTTPServer(
        ("127.0.0.1", 0), functools.partial(QuietHandler, directory=root)
    ) as srv:
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        asyncio.run(
            run(
                f"http://127.0.0.1:{srv.server_port}/Zerana/v2/?render-profile=1&fixed-resolution=1&weather=clear",
                json.loads((reference / "interieur.json").read_text()),
                out,
            )
        )
        srv.shutdown()
