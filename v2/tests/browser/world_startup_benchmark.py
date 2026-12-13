"""Measure fresh and in-session resumes on the compiled game and its real provider."""
import argparse
import asyncio
import functools
import hashlib
import http.server
import json
import math
import os
from pathlib import Path
import re
import tempfile
import threading

from playwright.async_api import async_playwright
from playwright.async_api import TimeoutError as BrowserTimeout

from game_streaming_smoke import game_context, ROOT, STREET
from provider_smoke import QuietHandler


SECTORS = {
    'district': ('Quartier de test', 'district', STREET),
    'semoy': ('Semoy', 'mapbox', dict(longitude=1.94986988, latitude=47.9320312, heading=0)),
    'semoy-jardins': ('Semoy', 'mapbox', dict(longitude=1.9508, latitude=47.93075, heading=0)),
    'orleans': ('Orléans', 'mapbox', dict(longitude=1.905035, latitude=47.906345, heading=0)),
    'converse': ('Converse Street', 'mapbox', dict(longitude=-122.4075973, latitude=37.7721662,
                                                 heading=math.radians(-63.42))),
    'tetouan': ('Place Moulay El Mehdi', 'mapbox', dict(longitude=-5.37431, latitude=35.57018, heading=0)),
}
DEFAULT_SECTORS = ('district', 'semoy', 'orleans')
VIEWPORT = {'width': 1200, 'height': 750}
TIMEOUT = 85000
ROOF_ASSET = re.compile(r'(?:semoy|loire|combleux)-roofs-.*\.json')
PARCEL_ASSET = re.compile(r'(?:converse|orleans-centre)-parcels-.*\.js')


class BenchHandler(QuietHandler):
    def __init__(self, *args, directory, download_log, **kwargs):
        self.download_log = download_log
        super().__init__(*args, directory=directory, **kwargs)

    def send_head(self):
        stream = super().send_head()
        name = self.path.rsplit('/', 1)[-1]
        if stream and self.command == 'GET' and (ROOF_ASSET.fullmatch(name) or PARCEL_ASSET.fullmatch(name)):
            self.download_log.append((name, os.fstat(stream.fileno()).st_size))
        return stream


async def sample(page, source, full):
    # Measure from the same user action, including world bootstrap and presentation.
    await page.get_by_role('button', name='Continuer', exact=True).evaluate("""button => {
        window.benchmarkResume = performance.now();
        button.click();
    }""")
    state = page.locator('#game[data-state="playing"], #game[data-state="error"]')
    try:
        await state.wait_for(timeout=TIMEOUT)
    except BrowserTimeout as error:
        diagnostics = await page.evaluate("""() => ({
            state: document.querySelector('#game')?.dataset.state,
            view: window.__ZERANA_GAME_VIEW_DEBUG__,
            stream: window.__ZERANA_STREAM_DEBUG__?.error,
            startup: window.__ZERANA_STARTUP_DEBUG__
        })""")
        raise AssertionError(diagnostics) from error
    report = await page.evaluate("""() => ({
        pressToPlayableMs: Math.round(performance.now() - window.benchmarkResume),
        game: document.querySelector('#game').dataset.state,
        view: window.__ZERANA_GAME_VIEW_DEBUG__,
        source: window.__ZERANA_STREAM_DEBUG__?.source,
        streamError: window.__ZERANA_STREAM_DEBUG__?.error,
        grounded: window.__ZERANA_PLAYER_DEBUG__?.state?.grounded,
        preparation: window.__ZERANA_DISTRICT_DEBUG__?.preparation,
        parkedVehicles: window.__ZERANA_DISTRICT_DEBUG__?.cells.reduce((count,cell)=>count+cell.parkedVehicles,0),
        terrain: window.__ZERANA_STARTUP_DEBUG__
    })""")
    expected_source = 'mapbox' if source == 'mapbox' else 'synthetic'
    assert (report['game'] == 'playing' and report['source'] == expected_source
            and report['grounded'] and report['view']['ready'] and report['view']['cellCount'] in (9, 25)), report
    if full and source == 'mapbox':
        await page.wait_for_function('window.__ZERANA_STARTUP_DEBUG__?.fullWindowMs != null', timeout=TIMEOUT)
        report['fullWindowMs'] = await page.evaluate('window.__ZERANA_STARTUP_DEBUG__.fullWindowMs')
        # Terrain seam diagnostics are throttled independently of window admission.
        await page.wait_for_function('window.__ZERANA_TERRAIN_DEBUG__?.cellCount === 25', timeout=10000)
    stream = await page.evaluate("""() => {
        const {epoch, maxCellWorkMs, sourceCacheBytes, httpActual, maxStageMs} = window.__ZERANA_STREAM_DEBUG__;
        return {epoch, maxCellWorkMs, sourceCacheBytes, httpActual, maxStageMs};
    }""")
    return {**report, 'stream': stream}


async def sector(browser, url, key, iteration, download_log, screenshots):
    name, source, location = SECTORS[key]
    context = await game_context(browser, viewport=VIEWPORT)
    save = dict(version=1, introComplete=True, name='Camille', homeQuery=name, health=100,
                checkpoint={'source': source, 'pitch': 0, **location})
    errors = []
    first_download = len(download_log)
    try:
        await context.add_init_script(f'localStorage.setItem("zerana.save",{json.dumps(json.dumps(save))})')
        page = await context.new_page()
        page.on('pageerror', lambda error: errors.append(type(error).__name__))
        await page.goto(url, wait_until='domcontentloaded', timeout=TIMEOUT)
        await page.get_by_role('button', name='Continuer', exact=True).wait_for(timeout=TIMEOUT)
        cold = await sample(page, source, full=True)
        if screenshots:
            await page.screenshot(path=screenshots / f'{key}-{iteration}.png')
        fidelity = await page.evaluate("""() => {
            const cells = new Set(window.__ZERANA_STREAM_DEBUG__.shownKeys);
            const terrain = window.__ZERANA_TERRAIN_DEBUG__;
            const details = window.__ZERANA_DISTRICT_DEBUG__.cells.filter(cell => cells.has(cell.key));
            const scenery = window.__ZERANA_SCENERY_DEBUG__;
            return {roofs: window.__ZERANA_ROOF_DEBUG__().filter(roof => cells.has(roof.cell)),
                    fences: window.__ZERANA_PARCEL_FENCES__?.() ?? [],
                    cadastralHomes: window.__ZERANA_FACADE_DEBUG__()
                        .filter(home => cells.has(home.cell) && home.access.parcel === 'observed').length,
                    parcelFencePanels: details.reduce((sum, cell) => sum + (cell.parcelFencePanels ?? 0), 0),
                    shopDisplays: details.reduce((sum, cell) => sum + (cell.shopDisplays ?? 0), 0),
                    scenery: {sectors: scenery?.sectors ?? 0, triangles: scenery?.triangles ?? 0,
                        coveredBuildingTriangles: scenery?.coveredBuildingTriangles ?? 0,
                        buildingIndexBytes: scenery?.buildingIndexBytes ?? 0},
                    seams: terrain.seams, altitudeAuthority: terrain.altitudeAuthority,
                    spawn: window.__ZERANA_PLAYER_DEBUG__.state.ecefPosition};
        }""")
        roofs = fidelity.pop('roofs')
        fences = fidelity.pop('fences')
        if source == 'mapbox':
            seams = fidelity['seams']
            assert seams['edgePairs'] == 40 and seams['mismatchedKeys'] == 0, seams
        # Ordering of independently prepared cells can vary between identical builds.
        roofs.sort(key=lambda roof: (roof['cell'], roof['id']))
        if screenshots:
            (screenshots / f'{key}-{iteration}-roofs.json').write_text(
                json.dumps(roofs, indent=2), encoding='utf-8')
            if fences:
                (screenshots / f'{key}-{iteration}-fences.json').write_text(
                    json.dumps(fences, indent=2), encoding='utf-8')
        roof_hash = hashlib.sha256(json.dumps(roofs, sort_keys=True).encode()).hexdigest()
        await page.keyboard.press('Escape')
        await page.get_by_role('button', name='Menu principal', exact=True).click()
        await page.get_by_role('button', name='Continuer', exact=True).wait_for(timeout=TIMEOUT)
        warm = await sample(page, source, full=False)
        assert warm['view']['revision'] == cold['view']['revision'] and not errors, (warm, errors)
        assets = download_log[first_download:]
        print(json.dumps({'sector': key, 'run': iteration, 'cold': cold, 'warm': warm,
                          'roofCount': len(roofs), 'roofHash': roof_hash,
                          'roofAssets': [asset for asset in assets if ROOF_ASSET.fullmatch(asset[0])],
                          'parcelAssets': [asset for asset in assets if PARCEL_ASSET.fullmatch(asset[0])],
                          'fidelity': fidelity,
                          'viewport': VIEWPORT, 'browser': browser.version}), flush=True)
    finally:
        await context.close()


async def run(url, options, download_log):
    async with async_playwright() as playwright:
        backend = os.getenv('ZERANA_TEST_ANGLE', 'swiftshader')
        browser = await playwright.chromium.launch(
            executable_path=os.getenv('CHROMIUM_PATH'),
            args=['--no-sandbox', '--use-gl=angle', '--use-angle=' + backend])
        failures = []
        async with browser:
            for iteration in range(1, options.repeat + 1):
                for key in options.sector or DEFAULT_SECTORS:
                    try:
                        await sector(browser, url, key, iteration, download_log, options.screenshots)
                    except (AssertionError, BrowserTimeout) as error:
                        failures.append((key, iteration))
                        print(json.dumps({'sector': key, 'run': iteration, 'failure': str(error)}), flush=True)
        if failures:
            raise SystemExit(1)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--sector', action='append', choices=SECTORS)
    parser.add_argument('--repeat', type=int, choices=range(1, 21), default=1, metavar='1–20')
    parser.add_argument('--build', type=Path, default=ROOT / 'demo-dist')
    parser.add_argument('--screenshots', type=Path, help='save each fixed view and its visible roof diagnostics')
    options = parser.parse_args()
    build = options.build.resolve()
    if not (build / 'index.html').is_file():
        parser.error('compile the demo or pass a complete build directory')
    if options.screenshots:
        options.screenshots.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as folder:
        base = Path(folder) / 'Zerana'
        base.mkdir()
        (base / 'v2').symlink_to(build, target_is_directory=True)
        downloads = []
        handler = functools.partial(BenchHandler, directory=folder, download_log=downloads)
        server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), handler)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            asyncio.run(run(f'http://127.0.0.1:{server.server_port}/Zerana/v2/', options, downloads))
        finally:
            server.shutdown()
