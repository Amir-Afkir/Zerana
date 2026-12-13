"""Start in a prepared vehicle, drive across real cells and reload in place."""

import asyncio
import base64
import functools
import http.server
import json
import math
import os
import pathlib
import sys
import threading

from driving_benchmark import ROUTE
from flatiron_benchmark import CASES
from game_streaming_smoke import game_context, playing, setup
from playwright.async_api import async_playwright
from provider_smoke import QuietHandler


async def mirror_pixels(page, path):
    # Fixed 1200x750 view, compact, straight ahead. Decode the actual screenshot,
    # not a copy of the input texture. Exclude the frame and the mounting arm.
    return await page.evaluate(
        """async raw=>{
      const img=new Image();
      img.src='data:image/png;base64,'+raw;
      await img.decode();
      const c=document.createElement('canvas');
      c.width=210;c.height=42;
      const ctx=c.getContext('2d');
      ctx.drawImage(img,863,109,210,42,0,0,210,42);
      const data=ctx.getImageData(0,0,210,42).data;
      const colors=[];
      for(let i=0;i<data.length;i+=4)colors.push((data[i]+2*data[i+1]+data[i+2])/4);
      const mean=colors.reduce((s,v)=>s+v,0)/colors.length;
      return {mean,spread:Math.sqrt(colors.reduce((s,v)=>s+(v-mean)**2,0)/colors.length)};
    }""",
        base64.b64encode(path.read_bytes()).decode(),
    )


async def run(url, out, cabin=False):
    async with async_playwright() as pw:
        async with await pw.chromium.launch(
            executable_path=os.getenv("CHROMIUM_PATH"),
            args=[
                "--use-gl=angle",
                "--use-angle=" + os.getenv("ZERANA_TEST_ANGLE", "metal"),
            ],
        ) as browser:
            lon, lat, h, pitch = CASES["run5"]
            pt = dict(
                longitude=lon, latitude=lat, source="mapbox", heading=h, pitch=pitch
            )
            state = None
            read = "JSON.parse(localStorage['zerana.save'])"

            async def play():
                await page.set_viewport_size(dict(width=1200, height=750))
                await page.get_by_role("button", name="Continuer", exact=True).click()
                await playing(page, (9, 25))
                await page.wait_for_function(
                    "window.__ZERANA_STARTUP_DEBUG__?.fullWindowMs != null",
                    timeout=65000,
                )

            c, page, e = await setup(
                browser,
                url,
                pt,
                allow_provider=True,
                extra_save=dict(
                    camera="third",
                    shelter=dict(seed=42, nightSeconds=300, changes=[], elapsed=78),
                ),
            )
            try:
                await play()
                await page.keyboard.press("Escape")
                source = await page.evaluate(read)
                key = await page.evaluate("window.__ZERANA_STREAM_DEBUG__.centerKey")
                pos = source["checkpoint"]
                car = dict(
                    id=key + ":4235611",
                    body="hatchback",
                    lon=pos["longitude"],
                    lat=pos["latitude"],
                    alt=pos["altitudeMeters"],
                    heading=h,
                    tilt=0,
                    roll=0,
                    condition=0.93,
                    fuel=0.86,
                    battery=0.67,
                    tyres=0.89,
                    occupied=True,
                    cargo=dict(searched=True, stock=dict(parts=5)),
                )
                assert not e, e
            finally:
                await c.close()
            c, page, e = await setup(
                browser,
                url,
                pos,
                allow_provider=True,
                extra_save=dict(camera="third", shelter=source["shelter"], fleet=[car]),
            )
            try:
                await play()
                await page.get_by_role("button", name="Sortir de la voiture").wait_for(
                    timeout=4000
                )
                await page.wait_for_timeout(600)
                if cabin:
                    await page.keyboard.press("KeyC")
                    await page.wait_for_timeout(2150)
                await page.screenshot(path=out / "start.png")
                start = await page.evaluate(
                    "window.__ZERANA_PLAYER_DEBUG__.state.ecefPosition"
                )
                a, b = math.radians(lon), math.radians(lat)
                east = (-math.sin(a), math.cos(a), 0)
                north = (
                    -math.sin(b) * math.cos(a),
                    -math.sin(b) * math.sin(a),
                    math.cos(b),
                )
                end = {
                    k: start[k] + 185 * (x * math.sin(h) + y * math.cos(h))
                    for k, x, y in zip(["xMeters", "yMeters", "zMeters"], east, north)
                }
                if cabin:
                    await page.evaluate("window.__ZERANA_RENDER_PROFILE__.reset()")
                report = await page.evaluate(
                    ROUTE,
                    dict(
                        duration=18000,
                        longitude=math.radians(lon),
                        latitude=math.radians(lat),
                        path=dict(startEcef=start, endEcef=end),
                    ),
                )
                if cabin:
                    report["render"] = await page.evaluate(
                        "window.__ZERANA_RENDER_PROFILE__.snapshot()"
                    )
                await page.keyboard.down("Space")
                await page.wait_for_function(
                    "document.querySelector('#game-driving-speed').textContent==='0 km/h'",
                    timeout=6300,
                )
                await page.keyboard.up("Space")
                await page.screenshot(path=out / "parked.png")
                if cabin and "--verify-mirror" in sys.argv:
                    report["mirror"] = {
                        name: await mirror_pixels(page, out / (name + ".png"))
                        for name in ("start", "parked")
                    }
                    print("rear view", report["mirror"], flush=True)
                await page.keyboard.press("Escape")
                at = await page.evaluate(read)
                state = await c.storage_state()
                print(
                    {
                        k: report[k]
                        for k in (
                            "speedMaxKmh",
                            "distanceMeters",
                            "switches",
                            "supportWaitMs",
                            "frameP95Ms",
                            "frameP99Ms",
                            "runtimeError",
                        )
                    },
                    flush=True,
                )
                (out / "measure.json").write_text(json.dumps(report))
                assert not e and not report["runtimeError"], e
                for pixels in report.get("mirror", {}).values():
                    assert pixels["mean"] > 12 and pixels["spread"] > 7, pixels
                assert report["switches"] >= 2 and report["distanceMeters"] > 88
                assert len(at["fleet"]) == 1 and at["fleet"][0]["occupied"]
            finally:
                await c.close()
            c = await game_context(browser, storage_state=state)
            try:
                page = await c.new_page()
                page.on("pageerror", lambda error: e.append(str(error)))
                await page.goto(url, wait_until="domcontentloaded")
                await play()
                await page.get_by_role("button", name="Sortir de la voiture").wait_for(
                    timeout=4000
                )
                if cabin:
                    await page.keyboard.press("KeyC")
                    await page.wait_for_timeout(2150)
                await page.screenshot(path=out / "resumed.png")
                await page.keyboard.press("KeyE")
                await page.get_by_role("button", name="Monter en voiture").wait_for(
                    timeout=4000
                )
                final = await page.evaluate(read)
                assert len(final["fleet"]) == 1
                restored = final["fleet"][0]
                assert (
                    restored["id"] == car["id"]
                    and not restored.get("occupied")
                    and restored["cargo"] == car["cargo"]
                )
                for k in ["lon", "lat", "fuel", "condition", "tyres", "battery"]:
                    assert abs(restored[k] - at["fleet"][0][k]) < (
                        0.000004 if k in ["lon", "lat"] else 0.003
                    ), k
                assert not e, e
                print("drive and restore PASS")
            finally:
                await c.close()


if __name__ == "__main__":
    root, out = map(pathlib.Path, sys.argv[1:3])
    out.mkdir(parents=True, exist_ok=True)
    with http.server.ThreadingHTTPServer(
        ("127.0.0.1", 0), functools.partial(QuietHandler, directory=root)
    ) as srv:
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        asyncio.run(
            run(
                f"http://127.0.0.1:{srv.server_port}/Zerana/v2/?weather=clear&fixed-resolution=1"
                + ("&render-profile=1" if "--cabin" in sys.argv else ""),
                out,
                "--cabin" in sys.argv,
            )
        )
        srv.shutdown()
