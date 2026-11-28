"""Exercise the generated quarter on the same Pages bundle used by the game."""
import asyncio
import functools
import http.server
import shutil
import tempfile
import threading
from pathlib import Path
from urllib.parse import urlsplit

from playwright.async_api import async_playwright

from experience_smoke import query, walk
from provider_smoke import QuietHandler

ROOT = Path(__file__).resolve().parents[2]
READY = """() => {
  const d = window.__ZERANA_DISTRICT_DEBUG__, s = window.__ZERANA_STREAM_DEBUG__;
  const p = window.__ZERANA_PLAYER_DEBUG__, r = window.__ZERANA_ROAD_SURFACE_DEBUG__;
  if (d?.failedCells || s?.error || p?.runtimeError || r?.error) throw Error('District layer failed');
  return p?.active && p.state.grounded && s?.active && !s.waitingForWindow &&
    d?.cells.length === 9 && d.cells.every(c => c.stage === 'ready') &&
    d.cells.some(c => c.facadeOpenings > 0 && c.collidable) &&
    d.cells.some(c => c.trees > 0) && d.cells.some(c => c.streetLamps > 0);
}"""


async def run(base):
    async with async_playwright() as p:
        browser = await p.chromium.launch(headless=True, args=[
            '--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader',
        ])
        try:
            context = await browser.new_context(viewport={'width': 1360, 'height': 850}, service_workers='block')
            page = await context.new_page()
            outside, errors = [], []
            page.on('pageerror', lambda error: errors.append(str(error)))
            page.on('console', lambda msg: errors.append(msg.text) if msg.type == 'error' else None)

            async def intercept(route):
                url = urlsplit(route.request.url)
                if url.netloc == urlsplit(base).netloc or url.scheme in ('data', 'blob'):
                    await route.continue_()
                else:
                    outside.append(url.hostname)
                    await route.abort()

            await context.route('**/*', intercept)
            url = query(base, source='district')
            await page.goto(url, wait_until='domcontentloaded')
            await page.wait_for_function(READY, timeout=90000)
            before = await page.evaluate('window.__ZERANA_DISTRICT_DEBUG__')
            centre = await page.evaluate('window.__ZERANA_STREAM_DEBUG__.centerKey')
            assert 0 < before['residentBytes'] <= before['maxGeometryBytes']
            assert sum(c['buildings'] for c in before['cells']) > 12

            await walk(page, 'ArrowUp', 42, timeout=90000)
            await page.wait_for_function('''key => window.__ZERANA_STREAM_DEBUG__?.centerKey !== key''', arg=centre)
            await page.wait_for_function(READY, timeout=90000)
            assert await page.evaluate('window.__ZERANA_STREAM_DEBUG__.windowSwitches') > 0

            await page.reload(wait_until='domcontentloaded')
            await page.wait_for_function(READY, timeout=90000)
            after = await page.evaluate('window.__ZERANA_DISTRICT_DEBUG__')
            assert sorted(before['cells'], key=lambda c: c['key']) == sorted(after['cells'], key=lambda c: c['key'])
            assert not outside, outside
            assert not errors, errors
        finally:
            await browser.close()


if __name__ == '__main__':
    with tempfile.TemporaryDirectory() as temp:
        shutil.copytree(ROOT.parent/'dist', Path(temp)/'Zerana')
        handler = functools.partial(QuietHandler, directory=temp)
        with http.server.ThreadingHTTPServer(('127.0.0.1', 0), handler) as server:
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            try:
                asyncio.run(run(f'http://127.0.0.1:{server.server_port}/Zerana/v2/'))
            finally:
                server.shutdown()
                thread.join()
