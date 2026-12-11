"""Verify that the standard interior still connects all three Semoy bakery doors."""

import argparse
import asyncio
import math
import os
from pathlib import Path
import sys

from playwright.async_api import Error as BrowserError, async_playwright

from game_streaming_smoke import playing, setup


START = dict(source='mapbox', longitude=1.94986988, latitude=47.9320312, heading=0)
FIXTURE = 'window.__ZERANA_REAL_DRIVE_FIXTURE__'
BAKERY = f"{FIXTURE}.inspectBuildings(['345781527'])[0]"


async def cross(page, key, inside):
    await page.keyboard.down(key)
    try:
        await page.wait_for_function(f'expected => {BAKERY}.occupied === expected',
                                     arg=inside, polling=100, timeout=10000)
    finally:
        await page.keyboard.up(key)


async def visit_approach(page, door):
    east, north = math.sin(door['heading']), math.cos(door['heading'])
    lon_scale = 111320 * math.cos(math.radians(door['latitude']))
    for forward, lateral in [(0, 0), (.35, 0), (.65, 0), (.35, -.25), (.35, .25), (-.4, 0)]:
        target = {**door,
                  'longitude': door['longitude'] + (forward * east + lateral * north) / lon_scale,
                  'latitude': door['latitude'] + (forward * north - lateral * east) / 111200,
                  'heading': math.atan2((1.65 - forward) * east - lateral * north,
                                        (1.65 - forward) * north + lateral * east)}
        try:
            await page.evaluate(f'target => {FIXTURE}.visit(target)', target)
            return
        except BrowserError as error:
            if 'STREET_FIXTURE_GROUND_NOT_FOUND' not in str(error) and 'STREET_FIXTURE_PLAYER_NOT_SEATED' not in str(error):
                raise
    raise AssertionError(f'No walkable approach to door {door["edge"]}')


async def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('url', help='URL of a v2 build in driving-benchmark mode')
    parser.add_argument('--output', type=Path)
    args = parser.parse_args()
    if args.output:
        args.output.mkdir(parents=True, exist_ok=True)

    chrome = os.environ.get('ZERANA_CHROME')
    config = {'executable_path': chrome} if chrome else {}
    if sys.platform == 'darwin':
        config['args'] = ['--use-gl=angle', '--use-angle=metal']

    async with async_playwright() as pw:
        async with await pw.chromium.launch(**config) as browser:
            context, page, errors = await setup(browser, args.url, START, allow_provider=True,
                                                extra_save={'shelter': {'seed': 42, 'elapsed': 0, 'changes': []}})
            await page.set_viewport_size(dict(width=1280, height=800))
            page.on('console', lambda message: errors.append(message.text)
                    if message.type == 'error' and 'Shader Error' in message.text else None)
            try:
                await page.get_by_role('button', name='Continuer', exact=True).click()
                await playing(page, cell_counts=(9, 25))
                await page.wait_for_function(f'Boolean({FIXTURE}?.inspectBuildings)')
                await page.wait_for_function(f'Boolean({BAKERY}?.entrances.length === 3)')
                await page.wait_for_function('window.__ZERANA_STARTUP_DEBUG__?.fullWindowMs != null',timeout=45000)
                bakery = await page.evaluate(BAKERY)
                assert bakery['entryEdge'] == 3 and sorted(bakery['doors']) == [1, 3, 11], bakery
                for door in sorted(bakery['entrances'], key=lambda door: [3, 1, 11].index(door['edge'])):
                    await visit_approach(page, door)
                    await page.get_by_role('button', name='Ouvrir la porte', exact=True).wait_for(timeout=10000)
                    await page.keyboard.press('KeyE')
                    await page.wait_for_function(
                        f"key => {BAKERY}.entrances.some(door => door.id === key && door.progress >= .99)",
                        arg=door['id'], polling=100, timeout=10000)
                    await cross(page, 'ArrowUp', True)
                    if args.output and door['edge'] == 3:
                        await page.screenshot(path=args.output/'interieur-standard.png')
                    if door['edge'] != 11:
                        await cross(page, 'ArrowDown', False)
                    print(f"Access {door['edge']} passed.", flush=True)

                await page.keyboard.press('Escape')
                await page.get_by_role('button', name='Menu principal', exact=True).click()
                await page.get_by_role('button', name='Continuer', exact=True).click()
                await playing(page, cell_counts=(9, 25))
                assert await page.evaluate(f'{BAKERY}.occupied')
                assert not errors, errors
                print('Restored the standard interior from a save.', flush=True)
            except Exception:
                if args.output:
                    await page.screenshot(path=args.output/'echec.png')
                raise
            finally:
                await context.close()


if __name__ == '__main__':
    asyncio.run(main())
