"""Emit drive timings as JSON. Real sectors require a build with --mode driving-benchmark."""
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

from game_streaming_smoke import PARKING, ROOT, playing, setup
from provider_smoke import QuietHandler


REAL_ROUTES = {
    'semoy': {'start': [1.951366193, 47.931543675], 'end': [1.949587342, 47.931627280]},
    'orleans': {'start': [1.906691048, 47.906353109], 'end': [1.903925449, 47.906680998]},
}

ROUTE = """({duration, longitude, latitude, path}) => new Promise(resolve => {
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
  const project = (v, axis) => v.reduce((sum, x, i) => sum + x*axis[i], 0);
  const deltaAngle = (x, y) => Math.atan2(Math.sin(x-y), Math.cos(x-y));
  const clamp = (x, limit) => Math.max(-limit, Math.min(limit, x));
  const left = east.map((x, i) => -x*Math.cos(heading) + north[i]*Math.sin(heading));
  const axes = ['xMeters','yMeters','zMeters'];
  const target = path && axes.map(axis=>path.endEcef[axis]-path.startEcef[axis]);
  const length = path && Math.hypot(project(target,east),project(target,north));
  const axis = path && Math.atan2(project(target,east),project(target,north));
  const keys = new Set();
  const change = (code, down) => {
    if (keys.has(code) === down) return;
    if (down) keys.add(code);
    else keys.delete(code);
    window.dispatchEvent(new KeyboardEvent(down ? 'keydown' : 'keyup', {code, bubbles:true}));
  };
  const frames = [];
  const longFrames = [];
  const recordLongFrames = entries => {
    for (const {startTime,duration,blockingDuration,scripts} of entries) {
      if (longFrames.length >= 30) return;
      if (started === undefined || startTime < started) continue;
      longFrames.push({startOffsetMs:startTime-started,duration,blockingDuration,
        scripts:scripts.slice(0,4).map(({duration,sourceFunctionName})=>({duration,sourceFunctionName}))});
    }
  };
  const observer = PerformanceObserver.supportedEntryTypes.includes('long-animation-frame')
    ? new PerformanceObserver(list=>recordLongFrames(list.getEntries())) : null;
  observer?.observe({entryTypes:['long-animation-frame']});
  let started, previousTime, previousPosition = initial, distance = 0, speedMax = 0, supportWait = 0, travelled = 0;
  const frame = now => {
    started ??= now;
    const foot = getPosition();
    const progress = foot.map((x, i) => x - initial[i]);
    const lateral = progress.reduce((sum, x, i) => sum + x*left[i], 0);
    const playerHeading = player().state.headingRad;
    const speed = Number.parseInt(document.getElementById('game-driving-speed').textContent, 10);
    let turn, throttle;
    if (path) {
      const e = project(progress,east), n = project(progress,north);
      travelled = e*Math.sin(axis)+n*Math.cos(axis);
      const crossTrack = e*Math.cos(axis)-n*Math.sin(axis);
      const lookAhead = 4+speed*.17;
      turn = deltaAngle(axis-Math.atan2(crossTrack,lookAhead),playerHeading);
      throttle = travelled < length-8 && (Math.abs(turn)<.22 || speed<12);
    } else {
      const bearing = playerHeading - heading;
      turn = clamp((lateral - 4.33)*.27,.64) - bearing;
      throttle = (Math.abs(lateral - 4.33) < .62 && Math.abs(bearing) < .25) || speed < 15;
    }
    change('ArrowRight', turn > .03);
    change('ArrowLeft', turn < -.03);
    change('ArrowUp', throttle);
    if (previousTime !== undefined) {
      frames.push(now - previousTime);
      if (player().state.boundaryBlocked) supportWait += now - previousTime;
    }
    previousTime = now;
    distance += Math.hypot(...foot.map((x, i) => x - previousPosition[i]));
    previousPosition = foot;
    speedMax = Math.max(speedMax, speed);
    if (now - started < duration && player().active && (!path || travelled<length-8)) return void requestAnimationFrame(frame);
    for (const key of keys) change(key, false);
    if (observer) {
      recordLongFrames(observer.takeRecords());
      observer.disconnect();
    }
    const after = stream();
    const sorted = frames.slice().sort((a,b) => a-b);
    const percentile = p => sorted[Math.ceil(sorted.length*p) - 1];
    resolve({durationMs:now-started, distanceMeters:distance, speedMaxKmh:speedMax, supportWaitMs:supportWait,
      plannedMeters:length||null, travelledMeters:path?travelled:null,
      width:innerWidth, height:innerHeight, drawingWidth:document.querySelector('#viewport canvas')?.width,
      drawingHeight:document.querySelector('#viewport canvas')?.height, frameCount:frames.length,
      frameP50Ms:percentile(.5), frameP95Ms:percentile(.95), frameP99Ms:percentile(.99), frameMaxMs:sorted.at(-1),
      framesOver50Ms:frames.filter(ms=>ms>50).length, installedTiles:after.installed-before.installed,
      switches:after.windowSwitches-before.windowSwitches, maxSwitchMs:after.maxSwitchMs,
      windowBefore:before.shownKeys.length, windowAfter:after.shownKeys.length,
      waitingForWindow:after.waitingForWindow, presentationBlock:after.presentationBlock,
      longFrames:observer?longFrames:null,
      districtPreparation:panels().preparation, runtimeError:player().runtimeError});
  };
  requestAnimationFrame(frame);
})"""


async def turn_camera(page):
    await page.wait_for_function("parseInt(document.querySelector('#game-driving-speed').textContent) >= 20")
    offset = """() => {
        const {cameraEcef,state:{ecefPosition,headingRad}}=window.__ZERANA_PLAYER_DEBUG__;
        return {heading:headingRad,speed:parseInt(document.querySelector('#game-driving-speed').textContent),
                offset:['xMeters','yMeters','zMeters'].map(axis=>cameraEcef[axis]-ecefPosition[axis])};
    }"""
    before = await page.evaluate(offset)
    await page.mouse.move(450, 155)
    await page.mouse.down()
    await page.mouse.move(640, 205, steps=6)
    await page.mouse.up()
    after = await page.evaluate(offset)
    return {'cameraShiftMeters': math.dist(before['offset'], after['offset']),
            'cameraHeadingChangeRad': abs(math.remainder(after['heading'] - before['heading'], 2 * math.pi)),
            'cameraTurnSpeedKmh': after['speed']}


async def run(url, sector):
    async with async_playwright() as playwright:
        args = ['--no-sandbox', '--use-gl=angle', '--use-angle=' + os.getenv('ZERANA_TEST_ANGLE', 'swiftshader')]
        executable = os.getenv('CHROMIUM_PATH')
        options = {'executable_path': executable} if executable else {}
        browser = await playwright.chromium.launch(args=args, **options)
        try:
            route = REAL_ROUTES.get(sector)
            location = {'source': 'mapbox', 'longitude': route['start'][0], 'latitude': route['start'][1], 'heading': 0} if route else PARKING
            context, page, errors = await setup(browser, url + '?render-profile=1', location, allow_provider=bool(route))
            await page.set_viewport_size({'width': 1200, 'height': 750})
            await page.get_by_role('button', name='Continuer', exact=True).click()
            initial = await playing(page, cell_counts=(9, 25) if route else (9,))
            path = None
            if route:
                await page.wait_for_function('window.__ZERANA_STARTUP_DEBUG__?.fullWindowMs != null',timeout=85000)
                await page.wait_for_function('Boolean(window.__ZERANA_REAL_DRIVE_FIXTURE__)')
                path = await page.evaluate('route => window.__ZERANA_REAL_DRIVE_FIXTURE__.park(route)', route)
            await page.get_by_role('button', name='Monter en voiture').wait_for()
            await page.keyboard.press('KeyE')
            await page.get_by_role('button', name='Sortir de la voiture').wait_for()
            await page.wait_for_timeout(1500)
            await page.evaluate('window.__ZERANA_RENDER_PROFILE__.reset()')
            run = page.evaluate(ROUTE, {'duration': int(os.getenv('ZERANA_DRIVE_MS', '26000')),
                                        'longitude': math.radians(location['longitude']),
                                        'latitude': math.radians(location['latitude']), 'path': path})
            if route:
                report, camera = await asyncio.gather(run, turn_camera(page))
                report.update(camera)
            else:
                report = await run
            profile = await page.evaluate('window.__ZERANA_RENDER_PROFILE__.snapshot()')
            prepared_hits = await page.evaluate('window.__ZERANA_STREAM_DEBUG__.preparedHits')
            report.update(sector=sector, viewReady=initial, browser=browser.version, render=profile,
                          preparedHits=prepared_hits, errors=errors)
            if route:
                report['vegetation'] = await page.evaluate('window.__ZERANA_REAL_DRIVE_FIXTURE__.compareGroundPlants()')
            print(json.dumps(report, indent=2))
            assert not errors and not report['runtimeError'], report
            if route:
                assert (report['switches'] >= (1 if sector == 'semoy' else 2)
                        and report['cameraShiftMeters'] > 1.5 and report['cameraHeadingChangeRad'] < .22
                        and report['cameraTurnSpeedKmh'] > 0 and report['speedMaxKmh'] >= 60
                        and report['supportWaitMs'] == 0 and report['travelledMeters'] >= report['plannedMeters'] - 9
                        and report['vegetation']['cells'] > 0 and not report['vegetation']['mismatches']), report
            else:
                assert report['switches'] >= 2, report
            if os.getenv('ZERANA_TEST_PREPARED_DIR'):
                assert prepared_hits >= 9, report
            await context.close()
        finally:
            await browser.close()


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--sector', choices=('district', *REAL_ROUTES), default='district')
    parser.add_argument('--build', type=Path, default=ROOT / 'demo-dist')
    options = parser.parse_args()
    with tempfile.TemporaryDirectory() as folder:
        base = Path(folder) / 'Zerana'
        base.mkdir()
        (base / 'v2').symlink_to(options.build.resolve(), target_is_directory=True)
        if os.getenv('ZERANA_TEST_PREPARED_DIR'):
            (Path(folder) / 'prepared').symlink_to(Path(os.environ['ZERANA_TEST_PREPARED_DIR']).resolve(),
                                                  target_is_directory=True)
        server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), functools.partial(QuietHandler, directory=folder))
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            asyncio.run(run(f'http://127.0.0.1:{server.server_port}/Zerana/v2/', options.sector))
        finally:
            server.shutdown()
