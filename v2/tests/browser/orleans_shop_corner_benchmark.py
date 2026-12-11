"""Capture and profile the Rue Royale / Rue d'Avignon corner in a driving-benchmark build."""
import argparse
import asyncio
import functools
import http.server
import json
import math
import os
from pathlib import Path
import tempfile
import threading

from playwright.async_api import async_playwright

from game_streaming_smoke import playing, setup
from provider_smoke import QuietHandler


def point(east, north, heading=-math.pi / 2):
    return dict(longitude=1.904020 + east / 74500, latitude=47.899770 + north / 111200,
                heading=heading, pitch=0)


VIEWS = {
    'corner': point(12, 8, -1.78),
    'bakery': point(6, 6, -2.04),
    'cafe': point(7, 24),
    'shutter': point(7, -22),
}
START = point(4, -26)
BUILDINGS = ['113997647', '113997802', '113998202']
VIEWPORT = {'width': 1200, 'height': 750}

SAMPLE_WALK = """duration => new Promise(resolve => {
    const key = type => window.dispatchEvent(new KeyboardEvent(type, {code:'KeyD', bubbles:true}));
    const pose = () => window.__ZERANA_PLAYER_DEBUG__.state.ecefPosition;
    const start = pose(), frames = [];
    const profile = window.__ZERANA_RENDER_PROFILE__;
    let first, previous;
    requestAnimationFrame(function tick(now){
        if(first === undefined){
            first = now;
            profile.reset();
            key('keydown');
        }
        if(previous !== undefined)frames.push(now-previous);
        previous = now;
        if(now-first < duration && window.__ZERANA_PLAYER_DEBUG__.active)return requestAnimationFrame(tick);
        key('keyup');
        const end = pose(), sorted=frames.toSorted((a,b)=>a-b);
        const p = value => sorted[Math.ceil(sorted.length*value)-1];
        resolve({distanceMeters:Math.hypot(end.xMeters-start.xMeters,end.yMeters-start.yMeters,end.zMeters-start.zMeters),
            frames:frames.length, frameP50Ms:p(.50), frameP95Ms:p(.95), frameP99Ms:p(.99),
            framesOver50Ms:frames.filter(ms=>ms>50).length, render:profile.snapshot()});
    });
})"""


async def run(url, folder, runs, expect_corner):
    async with async_playwright() as playwright:
        args = ['--no-sandbox', '--use-gl=angle', '--use-angle=' + os.getenv('ZERANA_TEST_ANGLE', 'swiftshader')]
        executable = os.getenv('CHROMIUM_PATH')
        browser = await playwright.chromium.launch(args=args, **({'executable_path': executable} if executable else {}))
        try:
            context, page, errors = await setup(browser, url + '?render-profile=1',
                                                {'source': 'mapbox', **VIEWS['corner']}, allow_provider=True)
            await page.set_viewport_size(VIEWPORT)
            await page.get_by_role('button', name='Continuer', exact=True).click()
            await playing(page, cell_counts=(9, 25))
            await page.wait_for_function('window.__ZERANA_STARTUP_DEBUG__?.fullWindowMs != null', timeout=85000)
            await page.wait_for_function('Boolean(window.__ZERANA_REAL_DRIVE_FIXTURE__?.visit)')
            diagnostics = await page.evaluate('ids => window.__ZERANA_REAL_DRIVE_FIXTURE__.inspectBuildings(ids)', BUILDINGS)
            assert len(diagnostics) == len(BUILDINGS), diagnostics
            roofs = await page.evaluate('ids => window.__ZERANA_ROOF_DEBUG__().filter(b => ids.some(id => b.id.includes(`/building/${id}/`)))', BUILDINGS)
            (folder / 'footprints.json').write_text(json.dumps(diagnostics, indent=2) + '\n')

            async def visit(location):
                await page.evaluate('location => window.__ZERANA_REAL_DRIVE_FIXTURE__.visit(location)', location)
                await page.wait_for_timeout(450)
                assert await page.evaluate('window.__ZERANA_PLAYER_DEBUG__.state.grounded')

            for name, location in VIEWS.items():
                await visit(location)
                await page.screenshot(path=folder / f'{name}.png')
            if expect_corner:
                faces = [face for building in diagnostics for face in building['storefronts'] if not face['trimOnly']]
                assert sorted(face['family'] for face in faces) == ['aluminium', 'shutter', 'timber', 'timber'], diagnostics
                assert all(face['joined'] for face in faces if face['family'] == 'timber'), diagnostics
                assert any(face['family'] == 'aluminium' and face['awnings'] > 0 for face in faces), diagnostics
            async def walk():
                await visit(START)
                sample = await page.evaluate(SAMPLE_WALK, 13000)
                assert sample['distanceMeters'] > 35, sample
                return sample

            await walk()
            samples = [await walk() for _ in range(runs)]
            diagnostics_after = await page.evaluate('ids => window.__ZERANA_REAL_DRIVE_FIXTURE__.inspectBuildings(ids)', BUILDINGS)
            result = dict(browser=browser.version, backend=os.getenv('ZERANA_TEST_ANGLE', 'swiftshader'),
                          viewport=VIEWPORT, buildings=diagnostics, buildingsAfterWalk=diagnostics_after, roofs=roofs,
                          errors=errors, samples=samples)
            (folder / 'benchmark.json').write_text(json.dumps(result, indent=2) + '\n')
            assert not errors, errors
            await context.close()
        finally:
            await browser.close()


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--build', type=Path, required=True)
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--runs', type=int, default=3)
    parser.add_argument('--expect-corner', action='store_true')
    options = parser.parse_args()
    if options.runs < 1:
        parser.error('--runs must be positive')
    options.output.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as folder:
        base = Path(folder) / 'Zerana'
        base.mkdir()
        (base / 'v2').symlink_to(options.build.resolve(), target_is_directory=True)
        server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), functools.partial(QuietHandler, directory=folder))
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            asyncio.run(run(f'http://127.0.0.1:{server.server_port}/Zerana/v2/', options.output, options.runs,
                            options.expect_corner))
        finally:
            server.shutdown()
