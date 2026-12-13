"""Continuous clock soak. Starts from the day-one checkpoint of survival_journey."""

import asyncio
import functools
import http.server
import json
import os
import sys
import threading
import time
from pathlib import Path

from game_streaming_smoke import playing, setup
from playwright.async_api import async_playwright
from provider_smoke import QuietHandler


async def soak(url, inputs, out, duration):
    save = json.loads((inputs / "jour1.json").read_text())
    home = json.loads((inputs / "interieur.json").read_text())
    location = {
        **home["camp"],
        "heading": home["heading"],
        "source": "mapbox",
        "interior": home["id"],
    }
    async with async_playwright() as pw:
        async with await pw.chromium.launch(
            executable_path=os.environ.get("CHROMIUM_PATH"),
            args=[
                "--use-gl=angle",
                "--use-angle=" + os.environ.get("ZERANA_TEST_ANGLE", "metal"),
            ],
        ) as browser:
            context, page, errors = await setup(
                browser, url, location, extra_save=save, allow_provider=True
            )
            await page.set_viewport_size(dict(width=960, height=600))
            await page.get_by_role("button", name="Continuer", exact=True).click()
            await playing(page, (9, 25))
            await page.evaluate("""() => {
              const stats=window.soak={frames:0,slow:0,worst:0};
              let last=performance.now();
              requestAnimationFrame(function tick(t){
                stats.frames++; stats.slow+=Number(t-last>50);
                stats.worst=Math.max(stats.worst,t-last); last=t; requestAnimationFrame(tick);
              });
            }""")
            start = time.monotonic()
            index = 0
            while True:
                result = await page.evaluate("""() => {
                  const {shelter,health,needs}=JSON.parse(localStorage['zerana.save']);
                  const s=window.__ZERANA_STREAM_DEBUG__;
                  return {...window.soak,memory:performance.memory?.usedJSHeapSize,
                    visible:s.shownKeys.length,switches:s.windowSwitches,health,needs,seconds:shelter.elapsed,
                    phase:document.querySelector('#game-shelter').dataset.phase,
                    complete:shelter.complete,day:shelter.expedition?.day,state:document.querySelector('#game').dataset.state};
                }""")
                elapsed = time.monotonic() - start
                print(
                    json.dumps(
                        dict(**result, elapsed=round(elapsed, 2), errors=len(errors))
                    ),
                    flush=True,
                )
                if (
                    index % 5 == 0
                    or elapsed >= duration
                    or result["state"] != "playing"
                ):
                    await page.screenshot(path=out / f"session-{index:03d}.png")
                assert not errors and result["state"] == "playing"
                if elapsed >= duration:
                    break
                index += 1
                await page.wait_for_timeout(min(30000, (duration - elapsed) * 1000))
            await context.close()


if __name__ == "__main__":
    root, inputs, out = map(Path, sys.argv[1:4])
    out.mkdir(parents=True, exist_ok=True)
    with http.server.ThreadingHTTPServer(
        ("127.0.0.1", 0), functools.partial(QuietHandler, directory=root)
    ) as srv:
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        asyncio.run(
            soak(
                f"http://127.0.0.1:{srv.server_port}/Zerana/v2/",
                inputs,
                out,
                int(sys.argv[4]) if len(sys.argv) > 4 else 1830,
            )
        )
        srv.shutdown()
