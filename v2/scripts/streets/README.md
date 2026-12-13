# Relevés de voirie

Le jeu utilise les fichiers de `demo/regional/streets/manhattan/`. Les exports bruts ne sont nécessaires que pour reconstruire les secteurs. Depuis `v2`, avec Python, curl et uv disponibles, exécuter

```sh
d=$(mktemp -d)
python3 scripts/streets/nyc.py "$d"
uv run --with shapely --with numpy python scripts/streets/pack.py \
  --roads "$d/i36f-5ih7.geojson" --walks "$d/52n9-sdep.geojson" \
  --boundary "$d/gthc-hcne.geojson" --out demo/regional/streets/manhattan
```

Les exports évoluent. Comparer les compteurs, la révision générée et les tests avant de remplacer les données distribuées. La révision dépend du contenu et invalide les cellules du cache concernées.

Le relevé utilise [Roadbed](https://data.cityofnewyork.us/d/i36f-5ih7) et [Sidewalk](https://data.cityofnewyork.us/d/52n9-sdep) de NYC Open Data, avec le contour [Borough Boundaries](https://data.cityofnewyork.us/d/gthc-hcne). Le code de sous-type 350010 désigne les carrefours dans les [règles de saisie de la ville](https://github.com/CityOfNewYork/nyc-planimetrics/blob/master/Capture_Rules.md). Seule la plus grande composante de la limite du borough est conservée.

## Réemploi

Préparer deux collections GeoJSON de polygones ou multipolygones WGS84 avec leurs trous, chaussées et surfaces piétonnes, et une limite de territoire. Séparer les carrefours en polygones portant la propriété `sub_code` égale à `350010`. Exporter les surfaces au sol et garder les ponts dans le système existant. Chaque collection doit contenir moins de 50 000 objets. Pour une zone plus grande, paginer la collecte et adapter la garde de `load` au nombre attendu. Ajuster la sélection de la limite pour les archipels.

Générer dans un autre dossier, enregistrer son index, sa révision et son crédit dans `survey.mjs`. Deux sources qui partagent un même secteur z14 doivent être fusionnées avant empaquetage ou arbitrées à la lecture. Aucun réglage par rue dans le maillage. Le format ZSP1 contient un en-tête little-endian avec x, y, nombre de polygones en uint32, puis le type et le nombre d’anneaux en uint16, suivis du nombre de points et des paires Mercator en uint32 à l’échelle 2³¹. Les contours sont dupliqués entiers en bordure, avec une marge de 2 400 unités. Pour les hautes latitudes, recalculer la marge et la tolérance de simplification en fonction du facteur local.

`node scripts/test-road-adapters.mjs` vérifie entre autres les coupes, les trous et les raccordements. Les tests de dimensions utilisent les coupes de l’audit du 12 décembre 2026. Si les données évoluent, contrôler les nouveaux écarts contre la source brute.

## Accès au métro

La commande `python3 scripts/streets/subway.py` prépare les points de la [MTA, Subway Entrances and Exits 2024](https://data.ny.gov/Transportation/MTA-Subway-Entrances-and-Exits-2024/i9wp-a4ja). Elle accepte aussi un chemin vers un export CSV. Les entrées de type Stair situées à Manhattan sont dédoublonnées et regroupées en tuiles de zoom 16. Le worker les utilise dans le périmètre du kit de Manhattan. Incrémenter `MANHATTAN_STREET_REVISION` lors d'une nouvelle livraison.

Chaque point identifie un accès. Le modèle fermé est une interprétation, comme ses dimensions et son orientation. Le générateur essaie les deux directions de la bordure, contrôle les dimensions disponibles et réserve une voie piétonne. Il écarte les configurations ambiguës, notamment celles à cheval sur deux cellules. Pour une autre ville, fournir `streetStairs` avec les points en Mercator normalisé, les contours des chaussées et une fonction de test du trottoir.
