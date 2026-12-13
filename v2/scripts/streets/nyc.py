"""Download the three NYC Open Data extracts used by pack.py, outside the game."""
import argparse
from pathlib import Path
import subprocess
from urllib.parse import urlencode

# Coarse spatial prefilter. The actual boundary is applied by pack.py.
WINDOW = ('POLYGON ((-74.022 40.697,-73.955 40.697,-73.907 40.779,-73.907 40.882,'
          '-73.959 40.882,-74.022 40.771,-74.022 40.697))')


def fetch(directory, dataset, params):
    url = f'https://data.cityofnewyork.us/resource/{dataset}.geojson?{urlencode(params)}'
    path = directory / (dataset + '.geojson')
    subprocess.run(['curl', '--fail', '--location', '--retry', '2', '--max-time', '180',
                    '--output', str(path.with_suffix('.part')), url], check=True)
    path.with_suffix('.part').replace(path)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('directory', type=Path)
    target = parser.parse_args().directory
    target.mkdir(parents=True, exist_ok=True)
    for dataset in ('i36f-5ih7', '52n9-sdep'):
        fetch(target, dataset, {'$where': f"intersects(the_geom,'{WINDOW}')", '$limit': 50000,
                                '$select': 'the_geom,source_id,feat_code,sub_code'})
    fetch(target, 'gthc-hcne', {'borocode': '1'})
