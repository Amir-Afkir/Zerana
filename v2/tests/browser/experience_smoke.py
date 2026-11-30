"""Automatic lab UX, staged colliders, progressive imagery and bounded walking.

Default: intercept all provider requests with deterministic fixtures. Live mode is
an explicit release opt-in, limits actual Mapbox requests and never logs a token.
"""
import asyncio
import base64
import functools
import hashlib
import http.server
import json
import math
import os
from pathlib import Path
import shutil
import tempfile
import threading
import time
from urllib.parse import urlsplit, parse_qs, urlencode, urlunsplit
from playwright.async_api import async_playwright
from provider_smoke import png, QuietHandler
from roads_smoke import field, mvt, varint

ROOT = Path(__file__).resolve().parents[2]
LIVE = os.getenv('ZERANA_LIVE_STREAM') == '1'
OUTPUT = ROOT / 'browser-results' / ('experience-live' if LIVE else 'experience')
MAX_LIVE_REQUESTS = 96
FACADE_LOCATION = {'lon': '2.381', 'lat': '48.837'}
FACADE_TILE = '/16/33201/22551.vector.pbf'


def facade_mvt():
    def layer(name, properties, geometry_type, geometry):
        content = field(1, 2, name.encode()) + field(15, 0, 2) + field(5, 0, 4096)
        tags = b''
        for index, (key, value) in enumerate(properties.items()):
            content += field(3, 2, key.encode())
            encoded = field(5, 0, value) if isinstance(value, int) else field(1, 2, value.encode())
            content += field(4, 2, encoded)
            tags += varint(index) * 2
        feature = field(1, 0, 42) + field(2, 2, tags) + field(3, 0, geometry_type)
        feature += field(4, 2, b''.join(varint(value) for value in geometry))
        return field(3, 2, content + field(2, 2, feature))

    # Coordinate (1834, 2734) in this tile is the player spawn. Put the front
    # wall about 25 m north, with the access road between the camera and the block.
    properties = {'building': 'apartments', 'building:use': 'residential',
                  'building:material': 'concrete', 'roof:shape': 'flat',
                  'height': 16, 'building:levels': 5}
    # Clockwise closed rectangle in Mapbox Vector Tile coordinates.
    geometry = [9, 1630 * 2, 2180 * 2, 26, 408 * 2, 0, 0, 300 * 2, 408 * 2 - 1, 0, 15]
    frontage = [9, 800 * 2, 2565 * 2, 10, 2400 * 2, 0]
    return (layer('road', {'class': 'street', 'type': 'residential', 'structure': 'none', 'surface': 'paved'}, 2, frontage)
            + layer('building', properties, 3, geometry))


async def compare_facades(page, url, ready_window):
    async def sample(label, options):
        await page.goto(query(url, source='mapbox', hydro='0', level='19', side='5',
                              view='walk', **FACADE_LOCATION, **options), wait_until='domcontentloaded')
        await ready_window(5)
        await page.wait_for_function('''on => {
            const d=window.__ZERANA_DISTRICT_DEBUG__, p=window.__ZERANA_PLAYER_DEBUG__;
            if (d?.failedCells || p?.runtimeError) throw Error('Facade district or player failed');
            const built=d?.cells.filter(c=>c.buildings>0)??[];
            return p?.active && p.state.grounded && built.some(c=>c.collidable&&c.facadeOpenings>0)
              && (!on || d.facadeAssets==='poly-haven' && built.some(c=>c.facadeModules>0));
        }''', arg=label == 'after', timeout=90000)
        frames = await asyncio.wait_for(page.evaluate('''() => new Promise(resolve=>{
            const samples=[];
            let previous;
            function frame(time){
              if(previous!==undefined)samples.push(time-previous);
              previous=time;
              if(samples.length<60)requestAnimationFrame(frame);
              else resolve(samples.sort((a,b)=>a-b));
            }
            requestAnimationFrame(frame);
        })'''), 30)
        image = await page.locator('#viewport canvas').screenshot(path=str(OUTPUT/f'facades-{label}.png'))
        district = await page.evaluate('window.__ZERANA_DISTRICT_DEBUG__')
        startup = await page.evaluate('window.__ZERANA_STARTUP_DEBUG__')
        stream = await page.evaluate('window.__ZERANA_STREAM_DEBUG__')
        transfer = await page.evaluate("""performance.getEntriesByType('resource')
          .reduce((total, entry) => total + entry.transferSize, 0)""")
        modules = sum(cell['facadeModules'] for cell in district['cells'])
        assert (modules > 0) == (label == 'after'), district
        assert 0 < district['residentBytes'] <= district['maxGeometryBytes']
        await walk(page, 'ArrowUp', 4)
        assert await page.evaluate('window.__ZERANA_PLAYER_DEBUG__.state.grounded')
        return image, {
            'modules': modules, 'assetSource': district.get('facadeAssets'),
            'geometryBytes': district['residentBytes'], 'frameP95Ms': frames[56],
            'spawnReadyMs': startup['spawnReadyMs'], 'fullWindowMs': startup['fullWindowMs'],
            'transferBytes': transfer, 'cellKeys': stream['shownKeys'],
            'buildingCounts': {cell['key']:cell['buildings'] for cell in district['cells'] if cell['buildings']},
        }

    before_image, before = await sample('before', {'facades': '0'})
    after_image, after = await sample('after', {})
    assert set(before['cellKeys']) == set(after['cellKeys']) and before['buildingCounts'] == after['buildingCounts']
    changed = await page.evaluate('''async inputs => {
      const load = src => new Promise((ok,no)=>{const img=new Image();img.onload=()=>ok(img);
        img.onerror=no;img.src='data:image/png;base64,'+src;});
      const [a,b]=await Promise.all(inputs.map(load)),canvas=document.createElement('canvas');
      canvas.width=a.width;canvas.height=a.height;
      const ctx=canvas.getContext('2d',{willReadFrequently:true});
      const x=Math.floor(a.width*.25),y=Math.floor(a.height*.18);
      const width=Math.floor(a.width*.5),height=Math.floor(a.height*.56);
      ctx.drawImage(a,0,0);const aa=ctx.getImageData(x,y,width,height).data;
      ctx.drawImage(b,0,0);const bb=ctx.getImageData(x,y,width,height).data;
      let changed=0;
      for(let i=0;i<aa.length;i+=4)
        if(Math.max(Math.abs(aa[i]-bb[i]),Math.abs(aa[i+1]-bb[i+1]),Math.abs(aa[i+2]-bb[i+2]))>12)changed++;
      return changed;
    }''', [base64.b64encode(img).decode() for img in (before_image, after_image)])
    assert changed >= 100, 'Facade modules did not visibly change the street view'
    return {'before': before, 'after': after, 'changedCentralPixels': changed}


def query(url, **values):
    p = urlsplit(url)
    q = {k: v[-1] for k, v in parse_qs(p.query).items()}
    q.update(values)
    return urlunsplit((p.scheme, p.netloc, p.path, urlencode(q), p.fragment))


async def walk(page, key, distance, timeout=60000):
    begin = await page.evaluate('window.__ZERANA_PLAYER_DEBUG__.state.ecefPosition')
    await page.keyboard.down('ShiftLeft')
    await page.keyboard.down(key)
    try:
        await page.wait_for_function('''args => { const s=window.__ZERANA_PLAYER_DEBUG__;
          if(s.runtimeError) throw Error(s.runtimeError);
          const p=s.state.ecefPosition,a=args.start;
          return Math.hypot(p.xMeters-a.xMeters,p.yMeters-a.yMeters,p.zMeters-a.zMeters)>args.distance;
        }''', arg={'start': begin, 'distance': distance}, timeout=timeout)
    finally:
        await page.keyboard.up(key)
        await page.keyboard.up('ShiftLeft')


async def run(url):
    OUTPUT.mkdir(parents=True, exist_ok=True)
    report = {'mode': 'LIVE_MAPBOX_EXPERIENCE' if LIVE else 'MOCKED_AUTOMATIC_EXPERIENCE', 'checks': []}
    errors, http_errors, unexpected, requests, worker_paths = [], [], [], [], []
    state = {'block_images': False, 'forbid_provider': False, 'facade_fixture': False}
    gate = asyncio.Event()
    blocked_image = asyncio.Event()
    gate.set()
    async with async_playwright() as p:
        options = {'headless': True, 'args': ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--enable-precise-memory-info']}
        if os.getenv('CHROMIUM_PATH'):
            options['executable_path'] = os.environ['CHROMIUM_PATH']
        browser = await p.chromium.launch(**options)
        context = await browser.new_context(viewport={'width': 1440, 'height': 1000}, service_workers='block')
        page = await context.new_page()
        page.on('pageerror', lambda error: errors.append(str(error)))
        async def route_request(route):
            parts = urlsplit(route.request.url)
            if parts.hostname == 'api.mapbox.com':
                if state['forbid_provider']:
                    unexpected.append('provider-in-synthetic-mode')
                    await route.abort()
                    return
                if LIVE:
                    if len(requests) >= MAX_LIVE_REQUESTS:
                        unexpected.append('live-request-cap-reached')
                        await route.abort()
                        return
                    expected_token = os.getenv('ZERANA_EXPECTED_TOKEN_SHA256')
                    token = parse_qs(parts.query).get('access_token', [''])[0]
                    if expected_token and hashlib.sha256(token.encode()).hexdigest() != expected_token:
                        unexpected.append('configured-token-fingerprint-mismatch')
                        await route.abort()
                        return
                requests.append(parts.path)  # Never retain the query / access token.
                if LIVE:
                    await route.continue_()
                    return
                try:
                    if state['block_images'] and 'mapbox.satellite/' in parts.path:
                        blocked_image.set()
                        await asyncio.wait_for(gate.wait(), 40)
                    if parts.path.endswith('.json'):
                        credit = '© <a href="https://www.mapbox.com/about/maps">Mapbox</a> <a href="https://www.mapbox.com/contribute/">Improve this map</a> '
                        credit += '© <a href="https://www.openstreetmap.org/copyright/">OpenStreetMap</a> © <a href="https://www.maxar.com/">Maxar</a>'
                        layers = ['road', 'building'] if state['facade_fixture'] else ['road']
                        await route.fulfill(content_type='application/json', body=json.dumps({'attribution': credit,'scheme':'xyz','maxzoom':16,'modified':123,'vector_layers':[{'id':layer} for layer in layers]}), headers={'access-control-allow-origin': '*'})
                    elif 'mapbox.mapbox-streets-v8/' in parts.path:
                        body = facade_mvt() if state['facade_fixture'] and parts.path.endswith(FACADE_TILE) else mvt()
                        await route.fulfill(content_type='application/x-protobuf',body=body,headers={'access-control-allow-origin':'*'})
                    else:
                        await route.fulfill(content_type='image/png', body=png((1,150,136) if 'terrain-rgb/' in parts.path else (70,130,100)), headers={'access-control-allow-origin': '*'})
                except Exception:
                    pass  # An intentional worker cancellation can precede the response.
                return
            if parts.netloc != urlsplit(url).netloc:
                unexpected.append(parts.hostname)
                await route.abort()
                return
            if 'terrain.worker-' in parts.path:
                worker_paths.append(parts.path)
            await route.continue_()
        await context.route('**/*', route_request)
        page.on('response', lambda r: http_errors.append({'status': r.status, 'path': urlsplit(r.url).path}) if r.status >= 400 else None)
        async def ready_window(side):
            await page.wait_for_function('''side => {
              const stream=window.__ZERANA_STREAM_DEBUG__,terrain=window.__ZERANA_TERRAIN_DEBUG__;
              if(stream?.error) throw Error(stream.error);
              return stream?.mode===`sliding-${side}x${side}` && !stream.waitingForWindow &&
                stream.shownKeys.length===side*side && terrain.cellCount===side*side &&
                terrain.seams.edgePairs===2*side*(side-1);
            }''', arg=side, timeout=90000)
            return await page.evaluate('window.__ZERANA_STREAM_DEBUG__')
        try:
            start_url = query(url, level='19', hydro='0')
            if LIVE:
                start_url = query(start_url, side='3')
            await page.goto(start_url, wait_until='domcontentloaded')
            await page.wait_for_function('window.__ZERANA_PLAYER_DEBUG__?.active && window.__ZERANA_STREAM_DEBUG__?.active', timeout=60000)
            expected = os.getenv('ZERANA_EXPECTED_SHA')
            if expected:
                assert await page.evaluate('window.__ZERANA_TERRAIN_DEBUG__.buildSha') == expected
            report['commit'] = await page.evaluate('window.__ZERANA_TERRAIN_DEBUG__.buildSha')
            assert await page.input_value('#source-mode') == 'mapbox'
            assert not await page.locator('#world-options').evaluate('(e)=>e.open')
            assert not await page.locator('#diagnostics').evaluate('(e)=>e.open')
            assert not await page.locator('#player-toggle').is_visible()
            assert not await page.locator('#stream-toggle').is_visible()
            report['checks'].append('site-token-default-mapbox-automatic-stream-and-player-collapsed-tools')
            if not LIVE:
                wide = await ready_window(5)
                assert await page.input_value('#side') == '5'
                assert await page.evaluate('window.__ZERANA_PLAYER_DEBUG__.activeColliderCount') == 25
                assert await page.evaluate('window.__ZERANA_TERRAIN_DEBUG__.seams.maxGapMeters') < .001
                report['checks'].append('default-mapbox-window-presents-25-cells-with-40-seams')
                options_summary = page.locator('#world-options summary')
                await options_summary.click()
                await page.select_option('#side', '3')
                await options_summary.click()
                compact = await ready_window(3)
                assert set(compact['shownKeys']).issubset(wide['shownKeys'])
                assert compact['centerKey'] == wide['centerKey']
                assert compact['bvhBuildCount'] == wide['bvhBuildCount']
                await page.wait_for_function('window.__ZERANA_STREAM_DEBUG__.recycledKeys.length <= 12')
                report['checks'].append('compact-window-reuses-the-center-and-existing-colliders')
            await page.wait_for_function('window.__ZERANA_STREAM_DEBUG__.preparedBvhAdoptions>=8 && !window.__ZERANA_STREAM_DEBUG__.waitingForWindow', timeout=60000)
            stream = await page.evaluate('window.__ZERANA_STREAM_DEBUG__')
            assert stream['mainThreadBvhBuildCount'] == 1, stream
            assert stream['preparedBvhAdoptions'] >= 8 and worker_paths
            assert not stream['imageryEnabled'] and stream['imageryCells'] == 0 and not any('mapbox.satellite' in path for path in requests)
            report['checks'].append('terrain-and-collision-ready-without-satellite-traffic')
            if not LIVE:
                state['block_images'] = True
                gate.clear()
                await page.click('#map-satellite')
                await asyncio.wait_for(blocked_image.wait(), 15)
                await page.wait_for_function('window.__ZERANA_STREAM_DEBUG__.imageryPending')
                await page.click('#map-satellite')
                state['block_images'] = False
                gate.set()
                await page.wait_for_function('!window.__ZERANA_STREAM_DEBUG__.imageryPending')
                off = await page.evaluate('window.__ZERANA_STREAM_DEBUG__')
                assert not off['imageryEnabled'] and off['imageryCells'] == 0 and off['active']
                assert off['imageryReservationBytes'] == 0 and off['httpActual'] <= off['httpCharged'] <= off['httpLimit']
                report['checks'].append('toggle-off-aborts-pending-satellite-without-stopping-streaming')
            geom = await page.evaluate('window.__ZERANA_TERRAIN_DEBUG__.geometryIds')
            await page.click('#map-satellite')
            await page.wait_for_function('window.__ZERANA_STREAM_DEBUG__.imageryCells>=1', timeout=60000)
            await page.click('#map-reference')
            assert await page.locator('#map-reference').get_attribute('aria-pressed') == 'true'
            await page.click('#map-walk')
            await page.wait_for_function('!window.__ZERANA_STREAM_DEBUG__.imageryEnabled && window.__ZERANA_STREAM_DEBUG__.imageryCells===0')
            assert set(geom).issubset(await page.evaluate('window.__ZERANA_TERRAIN_DEBUG__.geometryIds'))
            report['checks'].append('opt-in-satellite-photo-reference-and-material-only-return-to-foot')
            report['checks'].append('new-cell-bvhs-built-in-worker-validated-and-adopted')
            # Direct keyboard input, no click on a walk/start button.
            await walk(page, 'ArrowUp', 6)
            await page.keyboard.press('Escape')
            assert not await page.evaluate('window.__ZERANA_PLAYER_DEBUG__.active')
            await walk(page, 'ArrowUp', 6)
            assert await page.evaluate('window.__ZERANA_PLAYER_DEBUG__.active')
            report['checks'].append('walk-and-keyboard-resume-without-walk-button')
            labels = await page.locator('#provider-attribution a').all_text_contents()
            for label in ['© Mapbox', '© OpenStreetMap', '© Maxar', 'Improve this map']:
                assert labels.count(label) == 1, labels
            assert await page.locator('#attribution .mapbox-logo img').count() == 1
            assert await page.locator('#attribution').is_visible()
            report['checks'].append('single-visible-legible-provider-credit-strip-no-duplicates')
            # Keep every assertion on real input and served runtime diagnostics.
            await walk(page, 'ArrowUp', 60, timeout=90000)
            await page.keyboard.press('Escape')
            stream = await page.evaluate('window.__ZERANA_STREAM_DEBUG__')
            player = await page.evaluate('window.__ZERANA_PLAYER_DEBUG__')
            assert player['state']['grounded'] and player['runtimeError'] is None
            assert stream['preparedBvhAdoptions'] > 8 and stream['mainThreadBvhBuildCount'] == 1
            assert stream['httpCharged'] <= stream['httpLimit'] and stream['residentPayloadBytes'] <= stream['maxResidentPayloadBytes']
            report['stream'] = stream
            report['checks'].append('walking-real-cells-without-imagery-and-bounded-quota')
            await page.screenshot(path=str(OUTPUT/'experience.png'))
            if not LIVE:
                state['facade_fixture'] = True
                try:
                    report['facadeComparison'] = await compare_facades(page, url, ready_window)
                    report['checks'].append('same-paris-5x5-walking-view-visibly-upgraded-and-profiled')
                finally:
                    state['facade_fixture'] = False
                # Independent non-network soak. Force-GC probes are for retention
                # analysis only; they are not included in performance comparisons.
                await page.goto(query(url, source='synthetic', level='19'), wait_until='domcontentloaded')
                await page.wait_for_function('window.__ZERANA_STREAM_DEBUG__?.active && !window.__ZERANA_STREAM_DEBUG__?.waitingForWindow && window.__ZERANA_PLAYER_DEBUG__?.active', timeout=45000)
                state['forbid_provider'] = True
                cdp = await context.new_cdp_session(page)
                seconds = int(os.getenv('ZERANA_SOAK_SECONDS', '120'))
                assert 30 <= seconds <= 300
                samples = []
                start = time.monotonic()
                for segment in range(4):
                    key = 'ArrowUp' if segment % 2 == 0 else 'ArrowDown'
                    await page.keyboard.down('ShiftLeft'); await page.keyboard.down(key)
                    await page.wait_for_timeout(seconds*1000/4)
                    await page.keyboard.up(key); await page.keyboard.up('ShiftLeft')
                    await cdp.send('HeapProfiler.collectGarbage')
                    heap = await cdp.send('Runtime.getHeapUsage')
                    stream = await page.evaluate('window.__ZERANA_STREAM_DEBUG__')
                    player = await page.evaluate('window.__ZERANA_PLAYER_DEBUG__')
                    assert player['runtimeError'] is None and player['state']['grounded']
                    assert stream['active'] and stream['cells'] <= 64
                    assert stream['trackedResidentKeys'] <= stream['cells']
                    assert stream['residentPayloadBytes'] <= 32*1048576 and stream['cacheBytes'] <= 16*1048576
                    assert stream['mainThreadBvhBuildCount'] == 1
                    samples.append({'wallSeconds': time.monotonic()-start, 'heapAfterGC': heap, 'stream': stream})
                assert samples[-1]['heapAfterGC']['usedSize'] <= samples[0]['heapAfterGC']['usedSize']*1.75 + 16*1048576
                report['soak'] = {'wallSeconds': time.monotonic()-start, 'samples': samples, 'scope': 'bounded two-minute browser sample, not a multi-hour heap/VRAM proof'}
                report['checks'].append('timed-synthetic-out-and-back-soak-with-bounded-residency-and-post-gc-probes')
                await page.keyboard.press('Escape')
            assert not errors, errors
            assert not http_errors, http_errors
            assert not unexpected, unexpected
            report.update({'success': True, 'pageErrors': errors, 'httpFailures': http_errors,
                'unexpectedRequests': unexpected, 'providerRequests': len(requests),
                'providerResponses': 'REAL_BOUNDED' if LIVE else 'ALL_MOCKED'})
        except Exception as error:
            report.update({'success': False, 'failure': str(error), 'pageErrors': errors,
                'httpFailures': http_errors, 'unexpectedRequests': unexpected, 'providerRequests': len(requests)})
            try:
                report['lastStream'] = await page.evaluate('window.__ZERANA_STREAM_DEBUG__')
                report['lastPlayer'] = await page.evaluate('window.__ZERANA_PLAYER_DEBUG__')
                await page.screenshot(path=str(OUTPUT/'failure.png'))
            except Exception:
                pass
            raise
        finally:
            gate.set()
            (OUTPUT/'summary.json').write_text(json.dumps(report, indent=2))
            await browser.close()
    print(json.dumps({'success': report['success'], 'checks': report['checks'], 'providerResponses': report['providerResponses'], 'providerRequests': len(requests)}))


if __name__ == '__main__':
    published = os.getenv('ZERANA_PREVIEW_URL')
    if published:
        asyncio.run(run(published))
    else:
        assert not LIVE, 'Live tests run only on the deployed domain'
        with tempfile.TemporaryDirectory() as tmp:
            shutil.copytree(ROOT.parent/'dist', Path(tmp)/'Zerana')
            server = http.server.ThreadingHTTPServer(('127.0.0.1',0),functools.partial(QuietHandler,directory=tmp))
            threading.Thread(target=server.serve_forever,daemon=True).start()
            try:
                asyncio.run(run(f'http://127.0.0.1:{server.server_port}/Zerana/v2/'))
            finally:
                server.shutdown()
