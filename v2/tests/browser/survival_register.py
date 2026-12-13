"""Revisit a looted school desk in Semoy on day 10. Only the clock and return
positions are prepared. The two inputs are actual game saves from other tests.
"""

import asyncio
import functools
import http.server
import json
import os
import sys
import threading
from pathlib import Path

from game_streaming_smoke import playing, setup
from playwright.async_api import async_playwright
from provider_smoke import QuietHandler
from survival_campus import FIXTURE, verify


async def run(url, folder, out):
    home = json.loads((folder / "interieur.json").read_text())
    resume = json.loads((folder / "retour.json").read_text())
    async with async_playwright() as pw:
        async with await pw.chromium.launch(
            executable_path=os.getenv("CHROMIUM_PATH"),
            args=[
                "--use-gl=angle",
                "--use-angle=" + os.getenv("ZERANA_TEST_ANGLE", "metal"),
            ],
        ) as browser:
            school, face = await verify(browser, url, "bourg", out)
            desks = school["shelter"]["expedition"]["desks"]
            assert desks[0]["room"] == face[0] and desks[0]["item"] == face[1]
            state = resume["shelter"]
            state["changes"].extend(school["shelter"]["changes"])
            state["expedition"]["desks"] = desks
            state.update(elapsed=9 * 780 + 53)
            read = "JSON.parse(localStorage['zerana.save'])"
            # Try the detour with a separate copy of the exact pre-visit save.
            c, p, errors = await setup(
                browser,
                url,
                dict(longitude=1.949845, latitude=47.93288, heading=0, source="mapbox"),
                allow_provider=True,
                extra_save=resume,
            )
            try:
                await p.set_viewport_size(dict(width=1200, height=750))
                await p.get_by_role("button", name="Continuer", exact=True).click()
                await playing(p, (9, 25))
                await p.wait_for_timeout(900)
                await p.keyboard.press("KeyB")
                await p.get_by_role(
                    "button", name="Recevoir une copie par radio", exact=True
                ).click(timeout=4000)
                await p.wait_for_timeout(280)
                await p.screenshot(path=out / "copie.png")
                copy = (await p.evaluate(read))["shelter"]["expedition"]
                assert (
                    copy["journal"]["received"] == 10
                    and not copy["original"]
                    and "target" not in copy
                )
                assert not errors, errors
                print("Detour PASS", flush=True)
            except Exception:
                await p.screenshot(path=out / "detour-err.png")
                raise
            finally:
                await c.close()
            for step in ["visit", "return"]:
                checkpoint = (
                    school["checkpoint"]
                    if step == "visit"
                    else dict(
                        **home["camp"],
                        heading=home["heading"],
                        pitch=0.12,
                        source="mapbox",
                        interior=home["id"],
                    )
                )
                c, p, errors = await setup(
                    browser, url, checkpoint, allow_provider=True, extra_save=resume
                )
                try:
                    await p.set_viewport_size(dict(width=1200, height=750))
                    await p.get_by_role("button", name="Continuer", exact=True).click()
                    await playing(p, (9, 25))
                    await p.wait_for_timeout(1050)
                    if step == "visit":
                        assert await p.evaluate(f"a=>{FIXTURE}.faceItem(...a)", face)
                        await (
                            p.locator("#game-door:visible")
                            .filter(has_text="Récupérer le registre bleu")
                            .wait_for(timeout=5500)
                        )
                        await p.wait_for_timeout(400)
                        await p.screenshot(path=out / "registre.png")
                        await p.keyboard.press("KeyE")
                        await p.locator("#game-work:visible").wait_for(timeout=2000)
                        await p.locator("#game-work").wait_for(
                            state="hidden", timeout=5500
                        )
                        await (
                            p.locator("#game-door:visible")
                            .filter(has_text="Déjà fouillé")
                            .wait_for(timeout=3200)
                        )
                        await p.keyboard.press("KeyE")
                        await p.wait_for_timeout(330)
                        await p.screenshot(path=out / "vide.png")
                        done = await p.evaluate(read)
                        assert (
                            done["inventory"]["items"] == resume["inventory"]["items"]
                        )
                        assert done["shelter"]["expedition"]["original"]
                        assert (
                            done["shelter"]["expedition"]["journal"]["received"] == 10
                        )
                        for key in resume:
                            resume[key] = done[key]
                    else:
                        await p.keyboard.press("KeyB")
                        await p.get_by_role(
                            "button", name="Répondre à Nadir · Antidote", exact=True
                        ).click(timeout=5000)
                        await p.locator(".radio-log summary").click()
                        await p.get_by_text(
                            "Registre original", exact=False
                        ).scroll_into_view_if_needed(timeout=3000)
                        await p.screenshot(path=out / "archive.png")
                        now = (await p.evaluate(read))["shelter"]["expedition"]
                        assert now["journal"]["done"].count(10) == 1
                        assert now["bases"][0]["stock"]["medicine"] == 1 + state[
                            "expedition"
                        ]["bases"][0]["stock"].get("medicine", 0)
                    assert not errors, errors
                    print(step, "PASS", flush=True)
                except Exception:
                    await p.screenshot(path=out / "err.png")
                    raise
                finally:
                    await c.close()


if __name__ == "__main__":
    root, folder, out = map(Path, sys.argv[1:4])
    out.mkdir(exist_ok=True, parents=True)
    with http.server.ThreadingHTTPServer(
        ("127.0.0.1", 0), functools.partial(QuietHandler, directory=root)
    ) as srv:
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        asyncio.run(
            run(
                f"http://127.0.0.1:{srv.server_port}/Zerana/v2/?weather=clear&fixed-resolution=1",
                folder,
                out,
            )
        )
        srv.shutdown()
