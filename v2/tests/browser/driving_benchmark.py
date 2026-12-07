"""Repeat the same drive on the compiled procedural district and emit timings as JSON."""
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

from game_streaming_smoke import PARKING, ROOT, playing, setup
from provider_smoke import QuietHandler


ROUTE = """({duration, longitude, latitude}) => new Promise(resolve => {
  const player = () => window.__ZERANA_PLAYER_DEBUG__;
  const stream = () => window.__ZERANA_STREAM_DEBUG__;
  const panels = () => window.__ZERANA_DISTRICT_DEBUG__;
  const getPosition = () => {
    const {xMeters,yMeters,zMeters}=player().state.ecefPosition;
    return [xMeters,yMeters,zMeters];
  };
  const initial = getPosition(), heading = player().state.headingRad;
  const before = stream();
  const east = [-Math.sin(longitude), Math.cos(longitude), 0];
  const north = [-Math.sin(latitude)*Math.cos(longitude), -Math.sin(latitude)*Math.sin(longitude), Math.cos(latitude)];
  const left = east.map((x, i) => -x*Math.cos(heading) + north[i]*Math.sin(heading));
  const keys = new Set();
  const change = (code, down) => {
    if (keys.has(code) === down) return;
    if (down) keys.add(code);
    else keys.delete(code);
    window.dispatchEvent(new KeyboardEvent(down ? 'keydown' : 'keyup', {code, bubbles:true}));
  };
  const frames = [];
  let started, previousTime, previousPosition = initial, distance = 0, speedMax = 0, supportWait = 0;
  const frame = now => {
    started ??= now;
    const foot = getPosition();
    const progress = foot.map((x, i) => x - initial[i]);
    const lateral = progress.reduce((sum, x, i) => sum + x*left[i], 0);
    const bearing = player().state.headingRad - heading;
    const turn = Math.max(-.64, Math.min(.64, (lateral - 4.33)*.27)) - bearing;
    const speed = Number.parseInt(document.getElementById('game-driving-speed').textContent, 10);
    change('ArrowRight', turn > .03);
    change('ArrowLeft', turn < -.03);
    change('ArrowUp', (Math.abs(lateral - 4.33) < .62 && Math.abs(bearing) < .25) || speed < 15);
    if (previousTime !== undefined) {
      frames.push(now - previousTime);
      if (player().state.boundaryBlocked) supportWait += now - previousTime;
    }
    previousTime = now;
    distance += Math.hypot(...foot.map((x, i) => x - previousPosition[i]));
    previousPosition = foot;
    speedMax = Math.max(speedMax, speed);
    if (now - started < duration && player().active) return void requestAnimationFrame(frame);
    for (const key of keys) change(key, false);
    const after = stream();
    const sorted = frames.slice().sort((a,b) => a-b);
    const percentile = p => sorted[Math.ceil(sorted.length*p) - 1];
    resolve({durationMs:now-started, distanceMeters:distance, speedMaxKmh:speedMax, supportWaitMs:supportWait,
      width:innerWidth, height:innerHeight, drawingWidth:document.querySelector('#viewport canvas')?.width,
      drawingHeight:document.querySelector('#viewport canvas')?.height, frameCount:frames.length,
      frameP50Ms:percentile(.5), frameP95Ms:percentile(.95), frameP99Ms:percentile(.99), frameMaxMs:sorted.at(-1),
      framesOver50Ms:frames.filter(ms=>ms>50).length, installedTiles:after.installed-before.installed,
      switches:after.windowSwitches-before.windowSwitches, maxSwitchMs:after.maxSwitchMs,
      districtPreparation:panels().preparation, runtimeError:player().runtimeError});
  };
  requestAnimationFrame(frame);
})"""


async def run(url):
    async with async_playwright() as playwright:
        args = ['--no-sandbox', '--use-gl=angle', '--use-angle=' + os.getenv('ZERANA_TEST_ANGLE', 'swiftshader')]
        executable = os.getenv('CHROMIUM_PATH')
        options = {'executable_path': executable} if executable else {}
        browser = await playwright.chromium.launch(args=args, **options)
        try:
            context, page, errors = await setup(browser, url + '?render-profile=1', PARKING)
            await page.set_viewport_size({'width': 1200, 'height': 750})
            await page.get_by_role('button', name='Continuer', exact=True).click()
            initial = await playing(page)
            await page.get_by_role('button', name='Monter en voiture').wait_for()
            await page.keyboard.press('KeyE')
            await page.get_by_role('button', name='Sortir de la voiture').wait_for()
            await page.wait_for_timeout(1500)
            await page.evaluate('window.__ZERANA_RENDER_PROFILE__.reset()')
            report = await page.evaluate(ROUTE, {'duration': int(os.getenv('ZERANA_DRIVE_MS', '26000')),
                                                'longitude': math.radians(PARKING['longitude']),
                                                'latitude': math.radians(PARKING['latitude'])})
            profile = await page.evaluate('window.__ZERANA_RENDER_PROFILE__.snapshot()')
            prepared_hits = await page.evaluate('window.__ZERANA_STREAM_DEBUG__.preparedHits')
            report.update(viewReady=initial, browser=browser.version, render=profile, preparedHits=prepared_hits, errors=errors)
            print(json.dumps(report, indent=2))
            assert not errors and not report['runtimeError'] and report['switches'] >= 2, report
            if os.getenv('ZERANA_TEST_PREPARED_DIR'):
                assert prepared_hits >= 9, report
            await context.close()
        finally:
            await browser.close()


if __name__ == '__main__':
    with tempfile.TemporaryDirectory() as folder:
        base = Path(folder) / 'Zerana'
        base.mkdir()
        (base / 'v2').symlink_to(ROOT / 'demo-dist', target_is_directory=True)
        if os.getenv('ZERANA_TEST_PREPARED_DIR'):
            (Path(folder) / 'prepared').symlink_to(Path(os.environ['ZERANA_TEST_PREPARED_DIR']).resolve(),
                                                  target_is_directory=True)
        server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), functools.partial(QuietHandler, directory=folder))
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            asyncio.run(run(f'http://127.0.0.1:{server.server_port}/Zerana/v2/'))
        finally:
            server.shutdown()
