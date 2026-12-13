"""Measure street streaming on two perpendicular routes through Flatiron."""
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
import time

from playwright.async_api import async_playwright

from game_streaming_smoke import ROOT, STREET, playing, setup
from provider_smoke import QuietHandler
from world_startup_benchmark import sample

CASES = {
    'run5': (-73.990034, 40.740942, .502, .055),
    'run22': (-73.990640, 40.741121, 2.076, .035),
    'road': (-73.990065, 40.740898, .51, .055),
    'corner': (-73.98982, 40.74149, 2.30, .07),
    'plaza': (-73.98925, 40.74084, -.08, .065),
}


def grid_cases():
    # Overlap the four 5x5 corners with five windows across their seams.
    # This covers all 180 adjacent pairs of the 10x10 grid.
    for x in (154386, 154388, 154391):
        for y in (197064, 197066, 197069):
            lon = (x+.5)*360/2**19-180
            lat = math.degrees(math.atan(math.sinh(math.pi*(1-2*(y+.5)/2**19))))
            yield f'grid-{x}-{y}', (lon, lat, .5, .08)


async def traverse(page):
    async def snapshot():
        return await page.evaluate("""() => {
            const s = window.__ZERANA_STREAM_DEBUG__;
            return {key:s.centerKey, cells:s.shownKeys, switches:s.windowSwitches,
                error:s.error, foot:Object.values(window.__ZERANA_PLAYER_DEBUG__.state.ecefPosition)};
        }""")
    start = await snapshot()
    shown = set(start['cells'])
    centers = {start['key']}
    errors = set()
    await page.evaluate("""() => {
        window.routeFrames = [];
        requestAnimationFrame(function tick(t) {
            if (window.routeFrames) {
                window.routeFrames.push(t);
                requestAnimationFrame(tick);
            }
        });
    }""")
    await page.keyboard.down('ShiftLeft')
    await page.keyboard.down('KeyW')
    try:
        until = time.monotonic() + 42
        while time.monotonic() < until:
            await page.wait_for_timeout(750)
            end = await snapshot()
            shown.update(end['cells'])
            centers.add(end['key'])
            if end['error']:
                errors.add(str(end['error']))
    finally:
        await page.keyboard.up('KeyW')
        await page.keyboard.up('ShiftLeft')
    frames = await page.evaluate('() => {const a=window.routeFrames; window.routeFrames=null; return a}')
    costs = sorted(b-a for a, b in zip(frames, frames[1:]))
    assert costs, 'no animation frames sampled'
    return dict(frames=len(costs), fps=1000*len(costs)/sum(costs),
                p95Frame=costs[int(len(costs)*.95)], p99=costs[int(len(costs)*.99)],
                slow=sum(cost > 50 for cost in costs), centers=sorted(centers),
                distance=math.dist(start['foot'], end['foot']),
                transitions=end['switches']-start['switches'],
                revealed=len(shown-set(start['cells'])), errors=sorted(errors))


async def verify_demo(browser, url, output):
    context, page, errors = await setup(browser, url.split('?')[0]+'?demo=flatiron', STREET,
                                        allow_provider=True)
    try:
        await page.set_viewport_size(dict(width=1200, height=750))
        assert await page.locator('#game-continue').is_disabled()
        original = await page.evaluate("localStorage.getItem('zerana.save')")
        for resuming, button in enumerate(('Jouer au Flatiron', 'Continuer au Flatiron')):
            if resuming:
                await page.reload(wait_until='domcontentloaded')
            await page.get_by_role('button', name=button, exact=True).click()
            await page.locator('#game[data-state="playing"], #game[data-state="error"]').wait_for(timeout=70000)
            assert await page.locator('#game').get_attribute('data-state') == 'playing', await page.locator('#game').inner_text()
            await playing(page, (9, 25))
            await page.wait_for_function("() => !!localStorage.getItem('zerana.save.flatiron')")
            saved = await page.evaluate("JSON.parse(localStorage.getItem('zerana.save.flatiron'))")
            assert original == await page.evaluate("localStorage.getItem('zerana.save')")
            assert saved['shelter']['seed'] == 42
            for key, value in zip(('longitude', 'latitude'), CASES['road']):
                assert abs(saved['checkpoint'][key]-value) < .001
            if output:
                await page.wait_for_timeout(5000)
                await page.screenshot(path=output / ('continued.png' if resuming else 'new.png'))
            assert not errors, errors
        print(json.dumps(dict(case='demo', isolated=True, resumed=True, errors=errors)), flush=True)
    finally:
        await context.close()


async def measure(browser, url, key, options):
    lon, lat, heading, pitch = CASES[key]
    position = dict(longitude=lon, latitude=lat, heading=heading, pitch=pitch, source='mapbox')
    shelter = dict(seed=42, elapsed=540 if options.night else 78, nightSeconds=300, changes=[])
    context, page, errors = await setup(browser, url, position, allow_provider=True,
                                       extra_save=dict(camera='first', shelter=shelter))
    try:
        await page.set_viewport_size(dict(width=1200, height=750))
        try:
            await page.evaluate("""() => {
                requestAnimationFrame(function tick() {
                    if (document.querySelector('#game')?.dataset.state !== 'playing') {
                        requestAnimationFrame(tick);
                        return;
                    }
                    const view = window.__ZERANA_SCENERY_DEBUG__;
                    window.firstScenery = {
                        provisional: view?.skylineKeys ?? [], complete: view?.loadedKeys ?? [],
                        buildings: view?.visible?.buildings ?? 0
                    };
                });
            }""")
            report = await sample(page, 'mapbox', True)
            report['firstScenery'] = await page.evaluate('window.firstScenery')
            if options.require_skyline and not (report['firstScenery'] or {}).get('buildings'):
                errors.append('no distant buildings at first playable frame')
        except AssertionError as error:
            message = await page.locator('#game').inner_text()
            raise AssertionError((key, message[-500:], errors, str(error))) from error
        await page.wait_for_timeout(2500)
        await page.evaluate('window.__ZERANA_RENDER_PROFILE__.reset()')
        route = None
        if key.startswith('run'):
            route = await traverse(page)
            errors.extend(route['errors'])
            if route['transitions'] < 4 or route['distance'] < 200:
                errors.append('incomplete crossing')
        else:
            await page.wait_for_timeout(3000)
        result = await page.evaluate("""() => {
            const visible = window.__ZERANA_STREAM_DEBUG__.shownKeys;
            const cells = window.__ZERANA_DISTRICT_DEBUG__.cells.filter(c=>visible.includes(c.key));
            const roads = window.__ZERANA_ROAD_SURFACE_DEBUG__.cells.filter(c=>c.visible);
            return {visible, seams:window.__ZERANA_TERRAIN_DEBUG__.seams,
                walkable:roads.filter(c=>c.walkableTriangles>0).map(c=>c.key),
                unavailable:window.__ZERANA_DISTRICT_DEBUG__.unavailableKeys.map(c=>c.key),
                subway:cells.flatMap(c=>c.sidewalkScenes ?? []).filter(kind=>kind==='street-subway').length,
                panes:cells.reduce((n,c)=>n+c.panes,0),
                cells:cells.length, fleet:cells.flatMap(c=>c.fleet ?? []),
                sidewalkScenes:cells.reduce((n,c)=>n+(c.sidewalkScenes?.length??0),0),
                weather:window.__ZERANA_WEATHER_DEBUG__,
                render:window.__ZERANA_RENDER_PROFILE__.snapshot()};
        }""")
        if key.startswith('grid-'):
            x, y = map(int, key.split('-')[1:])
            expected = {f'web-mercator/19/{x+i}/{y+j}' for i in range(-2,3) for j in range(-2,3)}
            if expected != set(result['visible']) or expected != set(result['walkable']):
                errors.append('incomplete coverage')
            if (result['seams']['mismatchedKeys'] or result['seams']['edgePairs'] != 40 or
                    result['seams']['maxGapMeters'] > .001 or result['seams']['maxNormalDelta'] > .001):
                errors.append('terrain edge mismatch')
        if set(result['unavailable'] or []) & set(result['visible']):
            errors.append('unavailable detail')
        if set(result['visible']) != set(result['walkable']) or len(result['visible']) != 25:
            errors.append('incomplete street coverage')
        if result['render']['drawingWidth'] != 1200:
            errors.append('unexpected resolution')
        if options.output:
            await page.screenshot(path=options.output / (key + '.png'))
        print(json.dumps(dict(case=key, browser=browser.version, report=report, route=route,
                              data=result, errors=errors)), flush=True)
        return not errors
    finally:
        await context.close()


async def run(folder, options):
    handler = functools.partial(QuietHandler, directory=folder)
    with http.server.ThreadingHTTPServer(('127.0.0.1', 0), handler) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            url = (f'http://127.0.0.1:{server.server_port}/Zerana/v2/'
                   f'?render-profile=1&fixed-resolution=1&weather={options.weather}')
            async with async_playwright() as pw:
                backend = os.getenv('ZERANA_TEST_ANGLE', 'swiftshader')
                async with await pw.chromium.launch(executable_path=os.getenv('CHROMIUM_PATH'),
                        args=['--use-gl=angle', '--use-angle=' + backend]) as browser:
                    if options.demo:
                        await verify_demo(browser, url, options.output)
                    cases = options.case or ([] if options.demo else CASES)
                    passed = [await measure(browser, url, key, options) for key in cases]
                    return all(passed)
        finally:
            server.shutdown()


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--case', choices=CASES, action='append')
    parser.add_argument('--weather', default='', choices=['clear', 'breeze', 'haze', 'rain', 'storm', 'drizzle', 'heat', 'snow'])
    parser.add_argument('--night', action='store_true')
    parser.add_argument('--demo', action='store_true', help='check new game and resume in an isolated Flatiron slot')
    parser.add_argument('--require-skyline', action='store_true', help='require buildings at first playable frame')
    parser.add_argument('--grid', action='store_true', help='check 100 cells and all 180 shared edges')
    parser.add_argument('--output', type=Path)
    parser.add_argument('--build', type=Path, default=ROOT / 'demo-dist')
    args = parser.parse_args()
    if args.grid:
        grid = dict(grid_cases())
        CASES.update(grid)
        args.case = (args.case or []) + list(grid)
    if not (args.build / 'index.html').is_file():
        parser.error('compile the game first')
    if args.output:
        args.output.mkdir(exist_ok=True, parents=True)
    with tempfile.TemporaryDirectory() as root:
        base = Path(root) / 'Zerana'
        base.mkdir()
        (base / 'v2').symlink_to(args.build.resolve(), target_is_directory=True)
        if not asyncio.run(run(root, args)):
            raise SystemExit(1)
