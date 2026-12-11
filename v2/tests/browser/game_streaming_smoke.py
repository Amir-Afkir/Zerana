"""Verify the cold and warm resume and a street crossing in the playable game."""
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
from provider_smoke import QuietHandler


ROOT = Path(__file__).resolve().parents[2]
HOUSE = 'zerana-synthetic-district/v1/zerana-synthetic-district/v1/264982/182397/0/1'
INTERIOR = dict(longitude=1.9489434165248045, latitude=47.932332261388716, heading=0, interior=HOUSE)
# The centreline of the staircase in the same synthetic house, facing uphill.
STAIR = dict(longitude=1.9489434165243, latitude=47.93237705, heading=math.pi, interior=HOUSE)
# Start less than two metres before the east edge of the current terrain cell,
# on the east-west street that crosses it.
STREET = dict(longitude=1.9493645966796875, latitude=47.9324465364409, heading=math.pi / 2)
# On the sidewalk next to a generated car, facing along the street.
PARKING = dict(longitude=1.949271205219017, latitude=47.93241164169907, heading=math.pi / 2)


async def setup(browser, url, location, delay_material=None, *, extra_save=None, allow_provider=False):
    context = await browser.new_context(viewport={'width': 800, 'height': 540})
    save = dict(version=1, introComplete=True, name='Camille', homeQuery='Quartier de test', health=100,
                checkpoint={'source':'district','pitch':0,**location}, **(extra_save or {}))
    await context.add_init_script(f'localStorage.setItem("zerana.save",{json.dumps(json.dumps(save))})')
    if not allow_provider:
        await context.route('https://api.mapbox.com/**', lambda route: route.abort())
    if delay_material:
        await context.route('**/assets/street-materials-*.webp', delay_material)
    page = await context.new_page()
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    await page.goto(url, wait_until='domcontentloaded')
    return context, page, errors


async def playing(page, cell_counts=(9,)):
    await page.locator('#game[data-state="playing"]').wait_for(timeout=40000)
    result = await page.evaluate('window.__ZERANA_GAME_VIEW_DEBUG__')
    assert result['ready'] and result['cellCount'] in cell_counts, result
    assert await page.evaluate('window.__ZERANA_PLAYER_DEBUG__.state.grounded')
    return result


async def verify_resume(browser, url):
    requested, release = asyncio.Event(), asyncio.Event()

    async def delay_material(route):
        requested.set()
        await release.wait()
        await route.continue_()

    context, page, errors = await setup(browser, url, INTERIOR, delay_material)
    try:
        await page.get_by_role('button', name='Continuer', exact=True).click()
        await asyncio.wait_for(requested.wait(), 20)
        await page.wait_for_function('window.__ZERANA_STREAM_DEBUG__?.active')
        assert await page.locator('#game').get_attribute('data-state') == 'loading'
        assert await page.locator('#viewport').evaluate('el => getComputedStyle(el).visibility') == 'hidden'
        release.set()
        cold = await playing(page)
        assert await page.evaluate('window.__ZERANA_DISTRICT_DEBUG__.importedFurnitureModels >= 12')
        assert await page.evaluate('''() => {
            const d=window.__ZERANA_DISTRICT_DEBUG__;
            return d.doorWood==='poly-haven' && d.interiorWood==='poly-haven' && d.cells.some(cell=>cell.interiors>0);
        }''')
        checkpoint = await page.evaluate("JSON.parse(localStorage.getItem('zerana.save')).checkpoint")
        assert checkpoint['interior'] == HOUSE
        assert abs(checkpoint['latitude'] - INTERIOR['latitude']) < 1e-8
        await page.keyboard.press('Escape')
        await page.get_by_role('button', name='Menu principal', exact=True).click()
        await page.get_by_role('button', name='Continuer', exact=True).click()
        warm = await playing(page)
        assert warm['revision'] == cold['revision'], (warm, cold)
        assert not errors, errors
    finally:
        release.set()
        await context.close()


async def verify_optional_texture_does_not_block_resume(browser, url):
    requested, release = asyncio.Event(), asyncio.Event()

    async def hold_door_texture(route):
        requested.set()
        await release.wait()
        await route.continue_()

    context, page, errors = await setup(browser, url, STREET)
    try:
        await context.route('**/assets/door-wood-*.webp', hold_door_texture)
        await page.get_by_role('button', name='Continuer', exact=True).click()
        await asyncio.wait_for(requested.wait(), 20)
        ready = await playing(page)
        assert await page.locator('#viewport').evaluate('el => getComputedStyle(el).visibility') == 'visible'
        assert await page.evaluate('window.__ZERANA_DISTRICT_DEBUG__.doorWood') == 'fallback'
        before = await page.evaluate('window.__ZERANA_STREAM_DEBUG__.epoch')
        release.set()
        await page.wait_for_function('window.__ZERANA_DISTRICT_DEBUG__.doorWood === "poly-haven"')
        assert await page.evaluate('window.__ZERANA_STREAM_DEBUG__.epoch') == before
        assert (await playing(page))['revision'] == ready['revision']
        assert not errors, errors
    finally:
        release.set()
        await context.close()


async def verify_crossing(browser, url):
    context, page, errors = await setup(browser, url, STREET)
    try:
        await page.get_by_role('button', name='Continuer', exact=True).click()
        await playing(page)
        assert await page.evaluate('window.__ZERANA_DISTRICT_DEBUG__.preparation.workerAdoptions > 0')
        assert await page.evaluate('window.__ZERANA_DISTRICT_DEBUG__.preparation.workerPlantCells > 0')
        assert await page.evaluate('window.__ZERANA_TERRAIN_DEBUG__.scanWorkerDecodes > 0')
        await page.wait_for_function('''() => {
          const stream=window.__ZERANA_STREAM_DEBUG__, ready=window.__ZERANA_DISTRICT_DEBUG__.prefetchedKeys;
          return stream.prefetchKeys.length===3 && stream.prefetchKeys.every(key=>ready.includes(key));
        }''', timeout=20000)
        before = await page.evaluate('window.__ZERANA_STREAM_DEBUG__')
        assert await page.evaluate('window.__ZERANA_DISTRICT_DEBUG__.cells.every(cell=>cell.interiors===0)')
        await page.wait_for_function('window.__ZERANA_SCENERY_DEBUG__?.sectors >= 9')
        horizon = await page.evaluate('window.__ZERANA_SCENERY_DEBUG__')
        assert horizon['sectors'] >= 9 and all(horizon['visible'].get(kind, 0) > 0
                                               for kind in ('cover','road','buildings','trees')), horizon
        await page.keyboard.down('ArrowUp')
        try:
            await page.wait_for_function('''count => window.__ZERANA_STREAM_DEBUG__.windowSwitches>count''',
                                         arg=before['windowSwitches'], timeout=20000)
        finally:
            await page.keyboard.up('ArrowUp')
        after = await page.evaluate('window.__ZERANA_STREAM_DEBUG__')
        entering = set(after['shownKeys']) - set(before['shownKeys'])
        assert len(after['shownKeys']) == 9 and len(entering) == 3, after
        assert entering == set(before['prefetchKeys'])
        after_horizon = await page.evaluate('window.__ZERANA_SCENERY_DEBUG__')
        assert set(horizon['loadedKeys']).issubset(after_horizon['loadedKeys'])
        assert await page.evaluate('''() => {
          const details=window.__ZERANA_DISTRICT_DEBUG__.cells;
          return window.__ZERANA_STREAM_DEBUG__.shownKeys.every(key=>details.some(cell=>cell.key===key&&cell.stage==='ready'));
        }''')
        assert not errors, errors
    finally:
        await context.close()


async def verify_lazy_door(browser, url):
    # Follow the generated doorway's centerline through the garden opening.
    door = dict(longitude=1.9489434165242092, latitude=47.93242839903084,
                heading=math.pi, pitch=.16)
    loaded = 'window.__ZERANA_DISTRICT_DEBUG__.cells.reduce((n,cell)=>n+cell.interiors,0)'
    context, page, errors = await setup(browser, url, door, extra_save={'shelter': {'seed':42,'elapsed':359,'changes':[]}})
    try:
        await page.get_by_role('button', name='Continuer', exact=True).click()
        await playing(page)
        assert await page.evaluate(loaded) == 0
        prompt = page.get_by_role('button', name='Ouvrir la porte', exact=True)
        actor = 'window.__ZERANA_PLAYER_DEBUG__.state.ecefPosition'
        start = await page.evaluate(actor)
        # Stop on the same animation frame as the distance check to avoid
        # overshooting into interaction range while the browser returns to Python.
        await page.evaluate(f"""origin => new Promise((resolve,reject) => {{
            const input=kind=>window.dispatchEvent(new KeyboardEvent(kind,{{code:'ArrowUp',bubbles:true}}));
            const deadline=performance.now()+8000;
            input('keydown');
            const next=now=>{{
                const distance=Math.hypot(...Object.keys(origin).map(key=>origin[key]-{actor}[key]));
                if(distance>1.3){{input('keyup');resolve();}}
                else if(now>=deadline){{input('keyup');reject(new Error('Door approach did not advance'));}}
                else requestAnimationFrame(next);
            }};
            requestAnimationFrame(next);
        }})""", start)
        await page.wait_for_function(loaded + ' === 1', timeout=9000)
        assert not await prompt.is_visible()
        assert not await page.evaluate('JSON.parse(localStorage.getItem("zerana.save")).doors?.length')
        await page.keyboard.down('ArrowUp')
        try:
            await prompt.wait_for(timeout=9000)
        finally:
            await page.keyboard.up('ArrowUp')
        assert await page.evaluate(loaded) == 1
        await page.keyboard.press('KeyE')
        await page.wait_for_function(
            'key=>Boolean(JSON.parse(localStorage.getItem("zerana.save")).doors?.includes(key))', arg=HOUSE,
        )
        await page.keyboard.down('ArrowUp')
        try:
            await page.wait_for_function(
                'key=>JSON.parse(localStorage.getItem("zerana.save")).checkpoint.interior===key',
                arg=HOUSE, timeout=6000,
            )
        finally:
            await page.keyboard.up('ArrowUp')
        assert await page.evaluate(loaded) == 1
        assert not errors, errors
    finally:
        await context.close()


async def verify_vehicle(browser, url):
    context, page, errors = await setup(browser, url, PARKING)
    try:
        await page.get_by_role('button', name='Continuer', exact=True).click()
        await playing(page)
        enter = page.get_by_role('button', name='Monter en voiture')
        exit_car = page.get_by_role('button', name='Sortir de la voiture')
        speed = page.locator('#game-driving-speed')
        await enter.wait_for(timeout=5000)
        await page.keyboard.press('KeyE')
        await exit_car.wait_for(timeout=5000)
        await page.keyboard.down('ArrowLeft')
        await page.keyboard.down('ArrowUp')
        try:
            await page.wait_for_function(
                "() => parseInt(document.querySelector('#game-driving-speed').textContent) >= 8")
            await page.keyboard.up('ArrowLeft')
            before = await page.evaluate('window.__ZERANA_PLAYER_DEBUG__')
            await page.mouse.move(438, 170)
            await page.mouse.down()
            await page.mouse.move(645, 215, steps=6)
            await page.mouse.up()
            after = await page.evaluate('window.__ZERANA_PLAYER_DEBUG__')
            assert abs(before['state']['headingRad'] - after['state']['headingRad']) < .08
            difference = lambda sample: [sample['cameraEcef'][axis] - sample['state']['ecefPosition'][axis]
                                         for axis in ('xMeters','yMeters','zMeters')]
            assert math.dist(difference(before), difference(after)) > 1.5
        finally:
            await page.keyboard.up('ArrowLeft')
            await page.keyboard.up('ArrowUp')
        await page.keyboard.down('Space')
        await page.wait_for_function("() => document.querySelector('#game-driving-speed').textContent === '0 km/h'")
        await page.keyboard.up('Space')
        await page.keyboard.press('KeyE')
        await enter.wait_for(timeout=5000)
        assert not await speed.is_visible()
        await page.keyboard.press('KeyE')
        await exit_car.wait_for(timeout=5000)
        assert not errors, errors
    finally:
        await context.close()


async def verify_summoned_vehicle(browser, url):
    context, page, errors = await setup(browser, url, STREET)
    try:
        await page.get_by_role('button', name='Continuer', exact=True).click()
        await playing(page)
        await page.keyboard.press('KeyV')
        await page.get_by_text('Élan est garée près de toi.', exact=True).wait_for(timeout=5000)
        await page.get_by_role('button', name='Monter en voiture').wait_for(timeout=5000)
        await page.keyboard.press('KeyE')
        await page.get_by_role('button', name='Sortir de la voiture').wait_for(timeout=5000)
        await page.keyboard.press('KeyV')
        await page.get_by_text('Descends de la voiture pour en faire apparaître une.', exact=True).wait_for(timeout=5000)
        await page.keyboard.down('ArrowUp')
        try:
            await page.wait_for_function(
                "() => parseInt(document.querySelector('#game-driving-speed').textContent) >= 5")
        finally:
            await page.keyboard.up('ArrowUp')
        assert not errors, errors
    finally:
        await context.close()


async def verify_city_and_hunt(browser, url):
    read_save = "JSON.parse(localStorage.getItem('zerana.save'))"
    zombie = dict(longitude=STREET['longitude']+.0000215, latitude=STREET['latitude'], yaw=-math.pi/2, health=3)
    context, page, errors = await setup(browser, url, STREET, extra_save={'zombie':zombie})
    try:
        await page.get_by_role('button', name='Continuer', exact=True).click()
        await playing(page)
        assert await page.locator('#game-strike').is_hidden()
        assert 'zombie' not in await page.evaluate(read_save)
        await page.keyboard.press('KeyC')
        assert (await page.evaluate(read_save))['career']['camera'] == 'first'
        await page.keyboard.press('KeyJ')
        await page.get_by_role('button', name='Collecte des ateliers', exact=False).click()
        await page.locator('#game-city-objective').wait_for()
        contract = (await page.evaluate(read_save))['career']['active']
        assert contract['kind'] == 'pickup' and len(contract['gates']) == 3 and contract['meters'] >= 60
        await page.keyboard.press('KeyJ')
        await page.get_by_role('button', name='Abandonner le contrat').click()
        assert 'active' not in (await page.evaluate(read_save))['career']
        await page.get_by_role('button', name='Attendre le soir').click()
        await page.locator('#game-activity[data-phase="night"]').wait_for(timeout=15000)
        assert await page.locator('#game-strike').is_visible()
        assert not errors, errors
    finally:
        await context.close()

    context, page, errors = await setup(browser, url, STREET, extra_save={
        'shelter': {'seed':42,'elapsed':481,'changes':[]}, 'zombie':zombie,
    })
    try:
        await page.get_by_role('button', name='Continuer', exact=True).click()
        await playing(page)
        await page.locator('#game-activity[data-phase="night"]').wait_for()
        for _ in range(3):
            await page.keyboard.press('KeyF')
            await page.wait_for_timeout(550)
        assert (await page.evaluate(read_save))['career']['kills'] == 1
        assert await page.locator('#game-city-money').inner_text() == '120 €'
        assert not errors, errors
    finally:
        await context.close()


async def verify_curb(browser, url):
    street = dict(longitude=1.9489589622273198, latitude=47.932445846698315, heading=math.pi)
    position = 'window.__ZERANA_PLAYER_DEBUG__.state.ecefPosition'
    context, page, errors = await setup(browser, url, street)
    try:
        await page.get_by_role('button', name='Continuer', exact=True).click()
        await playing(page)
        assert await page.evaluate('''() => {
            const cells=window.__ZERANA_ROAD_SURFACE_DEBUG__.cells.filter(cell=>cell.visible);
            return cells.length===9 && cells.every(cell=>cell.walkableTriangles>0);
        }''')
        assert await page.evaluate('window.__ZERANA_DISTRICT_DEBUG__.cells.some(cell=>cell.gardenWalls>0)')

        altitude = f'Math.hypot(...Object.values({position}))'
        start = await page.evaluate(altitude)

        async def move_to_height(key, low, high):
            await page.keyboard.down(key)
            try:
                await page.wait_for_function(f'''([origin,low,high])=>{{
                    const height={altitude}-origin;
                    return height>low && height<high && window.__ZERANA_PLAYER_DEBUG__.state.grounded;
                }}''', arg=[start,low,high], timeout=8000)
            finally:
                await page.keyboard.up(key)

        await move_to_height('ArrowUp', .10, .16)
        await move_to_height('ArrowDown', -.035, .035)
        assert not errors, errors
    finally:
        await context.close()


async def verify_stairs(browser, url):
    position = 'window.__ZERANA_PLAYER_DEBUG__.state.ecefPosition'
    context, page, errors = await setup(browser, url, STAIR)
    try:
        await page.get_by_role('button', name='Continuer', exact=True).click()
        await playing(page)
        ground = await page.evaluate(position)
        await page.keyboard.down('ArrowUp')
        try:
            await page.wait_for_function(f'''ground => {{
                const foot = {position}, keys = ['xMeters','yMeters','zMeters'];
                return Math.hypot(...keys.map(k=>foot[k]-ground[k])) > 5.5 &&
                    Math.hypot(...keys.map(k=>foot[k]))-Math.hypot(...keys.map(k=>ground[k])) > 2.55;
            }}''',arg=ground,timeout=14000)
        finally:
            await page.keyboard.up('ArrowUp')
        await page.keyboard.press('Escape')
        checkpoint = await page.evaluate("JSON.parse(localStorage.getItem('zerana.save')).checkpoint")
        assert checkpoint['interior'] == HOUSE and 2.6 < checkpoint['interiorHeight'] < 2.75, checkpoint
        assert not errors, errors
    finally:
        await context.close()

    location = {key:value for key,value in checkpoint.items() if key not in ('source','pitch')}
    context, page, errors = await setup(browser, url, location)
    try:
        await page.get_by_role('button', name='Continuer', exact=True).click()
        await playing(page)
        resumed = await page.evaluate("JSON.parse(localStorage.getItem('zerana.save')).checkpoint")
        assert resumed['interior'] == HOUSE and abs(resumed['interiorHeight']-checkpoint['interiorHeight']) < .04, resumed
        await page.keyboard.down('ArrowDown')
        try:
            await page.wait_for_function(f'''ground => {{
                const foot = {position}, keys = ['xMeters','yMeters','zMeters'];
                return Math.hypot(...keys.map(k=>foot[k]))-Math.hypot(...keys.map(k=>ground[k])) < .1;
            }}''',arg=ground,timeout=14000)
        finally:
            await page.keyboard.up('ArrowDown')
        assert not errors, errors
    finally:
        await context.close()


async def verify_shelter(browser, url):
    # Two viewpoints in the same fixture house, facing the objects on the mat.
    box = dict(longitude=1.94891758774577, latitude=47.93234733623239, heading=0, pitch=.8935021986, interior=HOUSE)
    chair = dict(box, longitude=1.94892909694259, latitude=47.93234580730427)
    read_save = "JSON.parse(localStorage.getItem('zerana.save'))"
    actor = 'window.__ZERANA_PLAYER_DEBUG__.state.ecefPosition'

    async def open_room(location, extra):
        context, page, errors = await setup(browser, url, location, extra_save=extra)
        await page.get_by_role('button', name='Continuer', exact=True).click()
        await playing(page)
        return context, page, errors

    async def use(page, label):
        await page.get_by_role('button', name=label, exact=True).wait_for(timeout=5000)
        await page.keyboard.press('KeyE')

    async def move(page, key, distance):
        origin = await page.evaluate(actor)
        await page.keyboard.down(key)
        try:
            await page.wait_for_function(f'origin=>Math.hypot(...Object.keys(origin).map(k=>origin[k]-{actor}[k]))>{distance}',
                                         arg=origin, timeout=8000)
        finally:
            await page.keyboard.up(key)

    context, page, errors = await open_room(box, {'shelter': {'seed':42,'elapsed':0,'changes':[]}})
    try:
        assert await page.evaluate('window.__ZERANA_DISTRICT_DEBUG__.detailedRefugeProps === 5')
        await use(page,'Fouiller le carton')
        assert (await page.evaluate(read_save))['inventory']['items']['bat'] == 1
        await use(page,'Prendre le carton')
        assert (await page.evaluate(read_save))['shelter']['carried']['item'] == 0
        await move(page,'ArrowDown',2.12)
        await use(page,'Poser le carton')
        record = await page.evaluate(read_save)
        assert 'carried' not in record['shelter'] and record['shelter']['changes'][0]['position']
        assert not errors, errors
    finally:
        await context.close()

    extra = {key:record[key] for key in ('shelter','inventory')}
    context, page, errors = await open_room(chair, extra)
    try:
        await page.wait_for_function("document.getElementById('game-shelter-objective').textContent.endsWith('(1).')")
        await use(page,'Prendre la chaise')
        await move(page,'ArrowLeft',1.55)
        await move(page,'ArrowDown',1.35)
        await use(page,'Poser la chaise')
        record = await page.evaluate(read_save)
        assert len(record['shelter']['changes']) == 2 and 'carried' not in record['shelter']
        assert not errors, errors
    finally:
        await context.close()

    mat = dict(box, longitude=1.948923342344, latitude=47.932367, heading=math.pi)
    extra = {key:record[key] for key in ('shelter','inventory')}
    context, page, errors = await open_room(mat, extra)
    try:
        await use(page,'Établir le refuge')
        record = await page.evaluate(read_save)
        assert record['shelter']['refuge'] == HOUSE and len(record['shelter']['changes']) == 2
        assert not errors, errors
    finally:
        await context.close()

    extra = {'shelter': dict(record['shelter'], elapsed=479.25), 'inventory': record['inventory']}
    context, page, errors = await open_room(record['checkpoint'], extra)
    try:
        assert not (await page.evaluate(read_save)).get('zombie')
        await page.locator('#game-shelter[data-phase="night"]').wait_for(timeout=7000)
        await page.wait_for_function(f'Boolean(({read_save}).zombie)',timeout=14000)
        assert not errors, errors
    finally:
        await context.close()

    extra['shelter'] = dict(record['shelter'], elapsed=584.1, sheltered=31)
    context, page, errors = await open_room(record['checkpoint'], extra)
    try:
        await page.locator('#game-shelter[data-complete]').wait_for(timeout=7000)
        assert (await page.evaluate(read_save))['shelter']['complete']
        assert not errors, errors
    finally:
        await context.close()


async def verify_flashlight(browser, url):
    box = dict(longitude=1.94891758774577, latitude=47.93234733623239,
               heading=0, pitch=.8935021986, interior=HOUSE)
    read_save = "JSON.parse(localStorage.getItem('zerana.save'))"
    actor = 'window.__ZERANA_PLAYER_DEBUG__.state.ecefPosition'
    context, page, errors = await setup(browser, url, box, extra_save={'shelter': {'seed':67,'elapsed':472,'changes':[]}})
    try:
        await page.get_by_role('button', name='Continuer', exact=True).click()
        await playing(page)
        await page.get_by_role('button', name='Fouiller le carton', exact=True).wait_for(timeout=5000)
        await page.keyboard.press('KeyE')
        found = await page.evaluate(read_save)
        assert found['inventory']['items']['flashlight'] == 1
        assert 'flashlights' not in found['shelter']
        await page.get_by_role('button', name='Sac', exact=True).click()
        await page.get_by_role('button', name='Équiper Lampe torche', exact=True).click()
        clock = await page.locator('#game-shelter-clock').text_content()
        await page.locator('#game-bag').get_by_role('button', name='Fermer').click()
        await page.wait_for_function("before=>document.getElementById('game-shelter-clock').textContent!==before",
                                     arg=clock, timeout=6000)
        start = await page.evaluate(actor)
        await page.keyboard.down('ArrowDown')
        try:
            await page.wait_for_function(f'origin=>Math.hypot(...Object.keys(origin).map(k=>origin[k]-{actor}[k]))>2.12',
                                         arg=start, timeout=8000)
        finally:
            await page.keyboard.up('ArrowDown')
        await page.get_by_role('button', name='Poser la lampe torche', exact=True).wait_for(timeout=5000)
        await page.keyboard.press('KeyE')
        placed = await page.evaluate(read_save)
        assert placed['shelter']['flashlights'][0]['room'] == HOUSE, placed
        assert 'flashlight' not in placed['inventory']['items']
        assert not errors, errors
    finally:
        await context.close()

    location = {key:value for key,value in placed['checkpoint'].items() if key != 'source'}
    extra = {key:placed[key] for key in ('shelter','inventory')}
    context, page, errors = await setup(browser, url, location, extra_save=extra)
    try:
        await page.get_by_role('button', name='Continuer', exact=True).click()
        await playing(page)
        await page.get_by_role('button', name='Reprendre la lampe torche', exact=True).wait_for(timeout=5000)
        await page.keyboard.press('KeyE')
        retrieved = await page.evaluate(read_save)
        assert retrieved['inventory']['items']['flashlight'] == 1
        assert 'flashlights' not in retrieved['shelter']
        assert not errors, errors
    finally:
        await context.close()


async def run(url):
    async with async_playwright() as playwright:
        options = dict(headless=True, args=['--no-sandbox', '--use-gl=angle',
                        '--use-angle=' + os.getenv('ZERANA_TEST_ANGLE', 'swiftshader'), '--enable-unsafe-swiftshader'])
        if os.getenv('CHROMIUM_PATH'):
            options['executable_path'] = os.environ['CHROMIUM_PATH']
        browser = await playwright.chromium.launch(**options)
        try:
            await verify_resume(browser, url)
            await verify_optional_texture_does_not_block_resume(browser, url)
            await verify_crossing(browser, url)
            await verify_vehicle(browser, url)
            await verify_summoned_vehicle(browser, url)
            await verify_city_and_hunt(browser, url)
            await verify_curb(browser, url)
            await verify_lazy_door(browser, url)
            await verify_stairs(browser, url)
            await verify_shelter(browser, url)
            await verify_flashlight(browser, url)
        finally:
            await browser.close()


if __name__ == '__main__':
    with tempfile.TemporaryDirectory() as folder:
        base = Path(folder) / 'Zerana'
        base.mkdir()
        (base / 'v2').symlink_to(ROOT / 'demo-dist', target_is_directory=True)
        server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), functools.partial(QuietHandler, directory=folder))
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            asyncio.run(run(f'http://127.0.0.1:{server.server_port}/Zerana/v2/'))
            print('Resume, cell crossing, driving, city contracts, night hunt, curb, interiors, shelter, and flashlight placement passed.')
        finally:
            server.shutdown()
