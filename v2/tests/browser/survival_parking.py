"""Load an isolated fictional garage with the game's driving and building modules."""

import os
import subprocess
import sys
from pathlib import Path

from playwright.sync_api import sync_playwright

z = Path(sys.argv[1]).resolve()
z.mkdir(exist_ok=True, parents=True)
subprocess.run(
    [
        "node",
        "-e",
        """require("esbuild").buildSync({
  entryPoints:["tests/browser/fixtures/parking-ramp.mjs"],bundle:true,format:"iife",
  define:{"import.meta.env":"{}","import.meta.url":JSON.stringify("http://localhost/")},external:["*?url"],
  outfile:process.argv[1]})""",
        str(z / "parking.js"),
    ],
    check=True,
)
with sync_playwright() as pw:
    with pw.chromium.launch(
        executable_path=os.getenv("CHROMIUM_PATH"),
        args=[
            "--use-gl=angle",
            f"--use-angle={os.getenv('ZERANA_TEST_ANGLE', 'default')}",
        ],
    ) as b:
        p = b.new_page(viewport=dict(width=1040, height=650))
        p.on("pageerror", lambda e: print(e.stack))
        p.on(
            "console",
            lambda msg: print(msg.text[:170]) if msg.type == "error" else None,
        )
        p.add_script_tag(path=str(z / "parking.js"))
        for label, d in [
            ("entry", -4.9),
            ("toe", 3),
            ("up", 12),
            ("top", 26),
            ("park", "bay"),
            ("reverse", 17),
            ("exit", -4),
        ]:
            state = p.evaluate(
                "a=>window.run(...a)", [d, -1 if label in ("reverse", "exit") else 1]
            )
            print(label, state, flush=True)
            p.screenshot(path=z / (label + ".png"))
            if label == "park":
                resume = p.evaluate("window.resumeAtBay()")
                print("resume", resume)
                p.evaluate("z=>window.run(z)", resume["after"][2])
                p.screenshot(path=z / "chase.png")
