"""Verify the summons reaches the Web Audio output in a playing synthetic street."""

import asyncio
import math
import os
import re
import sys
from pathlib import Path

from game_streaming_smoke import STREET, playing, setup
from playwright.async_api import async_playwright


async def run(url, out, muted=False):
    out.mkdir(exist_ok=True, parents=True)
    async with async_playwright() as pw:
        async with await pw.chromium.launch(
            executable_path=os.getenv("CHROMIUM_PATH"),
            args=[
                "--use-gl=angle",
                "--use-angle=" + os.getenv("ZERANA_TEST_ANGLE", "metal"),
            ],
        ) as browser:
            zombie = dict(
                longitude=STREET["longitude"] + 0.000076,
                latitude=STREET["latitude"],
                yaw=-math.pi / 2,
                health=3,
                kind="screamer",
            )
            ctx, page, errors = await setup(
                browser,
                url,
                STREET,
                extra_save=dict(
                    camera="first",
                    needs=dict(stress=0.51),
                    shelter=dict(seed=42, elapsed=515, changes=[]),
                    zombie=zombie,
                ),
            )
            try:
                # Read scheduled pitches without replacing or generating any sound.
                await page.evaluate("""()=>{
                  window.notes=[];
                  const schedule=AudioParam.prototype.setValueAtTime;
                  AudioParam.prototype.setValueAtTime=function(value,when){
                    if([184,379,230,504,81,69].includes(value))notes.push([value,when]);
                    return schedule.call(this,value,when);
                  };
                }""")
                if muted:
                    await page.evaluate("""()=>{
                      const el=document.querySelector('#game-sound');
                      el.checked=false;
                      el.dispatchEvent(new Event('change'));
                    }""")
                await page.get_by_role("button", name="Continuer", exact=True).click()
                await playing(page)
                await page.locator('#game-shelter[data-phase="night"]').wait_for()
                await page.keyboard.press("Space")
                if muted:
                    await page.wait_for_timeout(1750)
                else:
                    await page.wait_for_function(
                        "[184,379,230,504,81,69].every(x=>notes.some(n=>n[0]===x))",
                        timeout=6500,
                    )
                pitches = await page.evaluate("notes")
                notes = {pitch: time for pitch, time in pitches}
                if muted:
                    assert not pitches, pitches
                else:
                    assert abs(notes[230] - notes[184] - 0.46) < 0.002
                    assert abs(notes[504] - notes[379] - 0.44) < 0.002
                    assert abs(notes[69] - notes[81] - 0.135) < 0.002
                label = "muted" if muted else "heard"
                await page.screenshot(path=out / (label + ".png"))
                await page.keyboard.press("KeyB")
                field = page.locator("#game-field")
                status = await field.inner_text()
                stress = int(re.search(r"Stress (\d+) %", status)[1])
                assert 62 <= stress <= 100, stress
                print(label, "pitches", list(notes), "stress", stress, flush=True)
                assert not errors, errors[:1]
            except Exception:
                print(
                    await page.evaluate(
                        "()=>[notes,document.querySelector('#game-sound').checked,JSON.parse(localStorage['zerana.save']).zombie?.kind]"
                    ),
                    flush=True,
                )
                await page.screenshot(path=out / "failed.png")
                raise
            finally:
                await ctx.close()


if __name__ == "__main__":
    for mute in [False, True]:
        asyncio.run(run(sys.argv[1], Path(sys.argv[2]), mute))
