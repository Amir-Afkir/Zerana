"""Compare the distant scenery layer with and without it, using offline Mapbox fixtures.

Build with `npm --prefix v2 run demo:build`, then run this file with Playwright.
"""
import asyncio
import base64
import functools
import http.server
import json
import os
from pathlib import Path
import tempfile
import threading
from urllib.parse import urlsplit

from playwright.async_api import async_playwright

from environment_smoke import environmental_mvt
from experience_smoke import FACADE_LOCATION, facade_mvt, query
from provider_smoke import QuietHandler, png
from roads_smoke import field, mvt, varint

ROOT = Path(__file__).resolve().parents[2]
TIMEOUT = 120_000
LAYERS = ('cover', 'road', 'water', 'buildings', 'trees')
STATE = '''({scenery:window.__ZERANA_SCENERY_DEBUG__, stream:window.__ZERANA_STREAM_DEBUG__,
    terrain:window.__ZERANA_TERRAIN_DEBUG__, startup:window.__ZERANA_STARTUP_DEBUG__})'''
READY = '''enabled => {
    const s=window.__ZERANA_STREAM_DEBUG__, d=window.__ZERANA_SCENERY_DEBUG__;
    const error=document.querySelector('#status.error')?.textContent ?? s?.error ?? s?.scheduler?.errors?.[0];
    if(error)throw Error(error);
    const q=s?.scheduler?.states;
    return s?.active && !s.waitingForWindow && s.shownKeys.length===25 &&
        q && q.QUEUED===0 && q.GENERATING===0 && q.CPU_READY===0 &&
        (!enabled || d?.sectors>=4) && window.__ZERANA_STARTUP_DEBUG__?.fullWindowMs!=null;
}'''


def scenery_mvt():
    # The deterministic facade and road are near the player, the pond is farther
    # north-east, and the forest crosses the edge of the 5×5 gameplay window.
    land = environmental_mvt(dry=True)[len(mvt()):]
    geometry = [9, 2750*2, 1250*2, 26, 640*2, 0, 0, 500*2, 640*2-1, 0, 15]
    feature = field(1, 0, 17) + field(3, 0, 3) + field(4, 2, b''.join(map(varint, geometry)))
    water = field(1, 2, b'water') + field(15, 0, 2) + field(5, 0, 4096) + field(2, 2, feature)
    return facade_mvt() + land + field(3, 2, water)


async def changed_pixels(page, before, after):
    return await page.evaluate('''async samples => {
        const canvas=document.createElement('canvas'),ctx=canvas.getContext('2d',{willReadFrequently:true});
        const pixels=await Promise.all(samples.map(async src=>{
            const image=new Image();image.src='data:image/png;base64,'+src;await image.decode();
            canvas.width=image.width;canvas.height=image.height;ctx.drawImage(image,0,0);
            return ctx.getImageData(0,0,canvas.width,canvas.height).data;
        }));
        let changed=0;
        for(let i=0;i<pixels[0].length;i+=4){
            if([0,1,2].some(c=>Math.abs(pixels[0][i+c]-pixels[1][i+c])>25))changed++;
        }
        return changed;
    }''', [base64.b64encode(image).decode() for image in (before, after)])


async def run(base):
    async with async_playwright() as playwright:
        options = {'headless': True, 'args': ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader',
                                               '--enable-unsafe-swiftshader']}
        if os.getenv('CHROMIUM_PATH'):
            options['executable_path'] = os.environ['CHROMIUM_PATH']
        browser = await playwright.chromium.launch(**options)
        context = await browser.new_context(viewport={'width': 1200, 'height': 800}, service_workers='block')
        page = await context.new_page()
        errors, unexpected, requests = [], [], []
        page.on('pageerror', lambda error: errors.append(str(error)))
        mvt_body = scenery_mvt()
        tilejson = json.dumps({'scheme': 'xyz', 'maxzoom': 16, 'modified': 123, 'attribution': '© Mapbox',
                               'vector_layers': [{'id': k} for k in ['road', 'water', 'waterway', 'landuse',
                                                                     'landuse_overlay', 'building']]})

        async def intercept(route):
            parts = urlsplit(route.request.url)
            if parts.netloc == urlsplit(base).netloc:
                await route.continue_()
                return
            if parts.hostname != 'api.mapbox.com':
                unexpected.append(parts.hostname)
                await route.abort()
                return
            requests.append(parts.path)
            if parts.path.endswith('.json'):
                content_type, body = 'application/json', tilejson
            elif parts.path.endswith('.vector.pbf'):
                content_type, body = 'application/x-protobuf', mvt_body
            else:
                content_type = 'image/png'
                body = png((1, 150, 136) if 'terrain-rgb/' in parts.path else (70, 110, 95))
            await route.fulfill(content_type=content_type, body=body, headers={'access-control-allow-origin': '*'})

        await context.route('**/*', intercept)
        canvas = page.locator('#viewport canvas')

        async def sample(enabled):
            requests.clear()
            await page.goto(query(base, source='mapbox', hydro='1', level='19', side='5', view='map',
                                  scenery='1' if enabled else '0', **FACADE_LOCATION), wait_until='domcontentloaded')
            await page.wait_for_function("document.body.dataset.ready || !!document.querySelector('#status.error')",
                                         timeout=TIMEOUT)
            if 'PUBLIC_MAPBOX_TOKEN_REQUIRED' in await page.locator('#status').inner_text():
                await page.locator('#world-options').evaluate('(e)=>e.open=true')
                await page.locator('#mapbox-token').fill('pk.offline-fixture-token')
                await page.locator('#build').click()
            await page.wait_for_function(READY, arg=enabled, timeout=TIMEOUT)
            state = await page.evaluate(STATE)
            stream, terrain = state['stream'], state['terrain']
            assert 0 < stream['httpActual'] <= stream['httpLimit'], stream
            assert terrain['seams']['maxGapMeters'] < .001, terrain['seams']
            return state, set(requests), await canvas.screenshot()

        try:
            before, base_paths, image_before = await sample(False)
            after, scenery_paths, image_after = await sample(True)
            d = after['scenery']
            assert not (before['scenery'] or {}).get('sectors'), before['scenery']
            assert base_paths == scenery_paths, scenery_paths - base_paths
            assert set(before['stream']['shownKeys']) == set(after['stream']['shownKeys'])
            assert 0 < d['sectors'] == len(set(d['loadedKeys'])) <= d['maxSectors'], d
            assert 0 < d['bytes'] <= d['maxBytes'] and d['triangles'] > 0, d
            assert all(d['visible'].get(layer, 0) > 0 for layer in LAYERS), d
            changed = await changed_pixels(page, image_before, image_after)
            assert changed >= 1_000, f'Only {changed} scenery pixels changed'

            await page.locator('#diagnostics').evaluate('(e)=>e.open=true')
            await page.uncheck('#road-auto')
            await page.uncheck('#water-visible')
            await page.wait_for_function('''() => {
                const d=window.__ZERANA_SCENERY_DEBUG__;
                return !d?.visible.road && !d?.visible.water && d?.visible.buildings;
            }''', timeout=TIMEOUT)
            await page.check('#road-auto')
            await page.check('#water-visible')
            assert set(requests) == scenery_paths

            box = await canvas.bounding_box()
            await page.mouse.move(box['x'] + box['width'] / 2, box['y'] + box['height'] / 2)
            await page.mouse.wheel(0, -350)
            await page.evaluate('() => new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))')
            # Compare the synchronous rebase itself while ordinary background
            # sectors can still arrive during the previous camera movement.
            prior, rebased = await page.evaluate(f'''() => {{
                const snapshot = () => {STATE};
                const prior = snapshot();
                document.querySelector('#rebase').click();
                return [prior,snapshot()];
            }}''')
            assert rebased['terrain']['rebases'] == prior['terrain']['rebases'] + 1
            assert rebased['scenery']['loadedKeys'] == prior['scenery']['loadedKeys']
            assert rebased['terrain']['geometryIds'] == prior['terrain']['geometryIds']
            assert abs(rebased['terrain']['markerNdc'][2] - after['terrain']['markerNdc'][2]) > 1e-5

            await page.click('#map-satellite')
            await page.click('#map-reference')
            await page.wait_for_function('Object.keys(window.__ZERANA_SCENERY_DEBUG__.visible).length === 0', timeout=TIMEOUT)
            await page.click('#map-reference')
            await page.wait_for_function('window.__ZERANA_SCENERY_DEBUG__.visible.buildings > 0', timeout=TIMEOUT)
            assert not errors and not unexpected, (errors, unexpected)
            print(json.dumps({'changedPixels': changed, 'sectors': d['sectors'], 'providerPaths': len(scenery_paths),
                              'spawnReadyMs': [row['startup']['spawnReadyMs'] for row in (before, after)],
                              'frameP95Ms': [row['terrain']['frameP95Ms'] for row in (before, after)]}))
        finally:
            await browser.close()


if __name__ == '__main__':
    base = os.getenv('ZERANA_PREVIEW_URL')
    if base:
        asyncio.run(run(base))
    else:
        with tempfile.TemporaryDirectory() as directory:
            demo = Path(os.getenv('ZERANA_DEMO_DIR', ROOT / 'demo-dist')).resolve(strict=True)
            (Path(directory) / 'Zerana').mkdir()
            (Path(directory) / 'Zerana' / 'v2').symlink_to(demo, target_is_directory=True)
            handler = functools.partial(QuietHandler, directory=directory)
            with http.server.ThreadingHTTPServer(('127.0.0.1', 0), handler) as server:
                threading.Thread(target=server.serve_forever, daemon=True).start()
                try:
                    asyncio.run(run(f'http://127.0.0.1:{server.server_port}/Zerana/v2/'))
                finally:
                    server.shutdown()
