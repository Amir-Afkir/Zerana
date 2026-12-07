# Laboratoire terrain Zerana V2

Préversion jouable avec terrain synthétique hors ligne ou relief et satellite Mapbox.

Prérequis : Node >=22, dépendances verrouillées du dépôt racine installées (`npm ci`).
Le noyau n'importe ni Three.js ni Vite ; seule cette démo utilise leurs dépendances racine.

Depuis la racine du dépôt :

```sh
npm ci
npm --prefix v2 ci --ignore-scripts
npm --prefix v2 run check
npm --prefix v2 run demo:dev
```

Ouvrir `http://127.0.0.1:5174/Zerana/v2/`.
Pour démarrer directement dans le monde réel, renseigner `VITE_MAPBOX_API_KEY`
dans `.env.local` à la racine du dépôt ou dans l’environnement de lancement.
Tu peux aussi saisir le token public dans les réglages du monde réel.

Le **quartier généré** (`?source=district`) démarre en vue subjective sur une rue. Le
terrain, les parcelles, les façades, les toits, les arbres, les lampadaires et les matériaux de rue
sont calculés autour du joueur, puis réinstallés à mesure des déplacements.
Le choix du lieu influence la palette architecturale. Les rues de ce mode sont fictives.
Dans le monde réel, les empreintes cartographiées disponibles servent d’entrée aux
mêmes générateurs de bâtiments. Les façades ajoutées rapprochent l’apparence de la région.
En jeu, une entrée dégagée dans l’axe du joueur déclenche la préparation visuelle
de la pièce jusqu’à 4,20 m avant le seuil. L’ouverture reste disponible à 2,45 m.

### Données régionales

Prépare des exports GeoJSON WGS84 de la zone jouable. Le générateur accepte les
collections `buildings`, `landCover`, `trees`, `hedges` et `bridges` avec leurs
propres dates et attributions. Exemple de configuration pour un export IGN BD TOPO.

```json
{
  "revision": "semoy-2025-05",
  "levels": [16],
  "sources": [{
    "id": "ign-bdtopo-batiments",
    "provider": "IGN BD TOPO",
    "attribution": "© IGN — BD TOPO",
    "collection": "buildings",
    "input": "batiments.geojson",
    "observedAt": "2025-05-01",
    "idProperty": "cleabs",
    "buildingHeightReference": "eave"
  }]
}
```

```sh
node v2/scripts/prepare-regional-data.mjs sources.json /tmp/zerana-regional
```

Renseigne le millésime des données. `featureDateProperty` permet de lire la date
par objet quand elle est disponible. `landCover` accepte les couverts naturels et
les revêtements comme `CONCRETE`, `PAVERS`, `ASPHALT` et `GRAVEL`. Le champ OSM
`surface` est lu s’il est présent. `kindProperty`, `kind` ou `kindValues`
permettent de choisir la classe pour d’autres exports. Filtre les arbres,
alignements et haies avant l’export.
Découpe les grands exports géographiques avant compilation s’ils dépassent le budget.

`bridges` accepte des axes `LineString` ou `MultiLineString` avec `bridge:structure`,
`bridge:movable`, `bridge=viaduct` ou `bridgeStyle`. Ces données précisent la forme
du pont quand l’axe régional correspond au tracé du monde reconstruit.

Sers le dossier produit sur le domaine de la démo ou un hôte HTTP(S) avec CORS.
Indique son URL dans `ZERANA_DEMO_REGIONAL_URL` au lancement ou au build.
Mapbox couvre les cellules sans données régionales.

Le catalogue des bâtiments de Semoy utilise les [contours BD TOPO](https://geoservices.ign.fr/bdtopo) et les modèles [LiDAR HD de l’IGN](https://geoservices.ign.fr/lidarhd), sous [Licence Ouverte 2.0](https://www.etalab.gouv.fr/licence-ouverte-open-licence/). Les données téléchargées le 3 décembre 2026 couvrent 522 emprises retenues, dont 196 avec un toit ajusté et 293 avec un relevé de toiture composé. Les dates d’apparition et les matériaux des gros murs servent à estimer l’apparence des façades. Le jeu associe les emprises IGN et Mapbox par recouvrement, en conservant les identifiants Mapbox et leurs matériaux explicitement renseignés. [Codes et limites des matériaux du bâti](https://doc-datafoncier.cerema.fr/doc/guide/ff/dmatgm-dmatto-materiaux-des-murs-et-des-toits)

Le calcul des versants et des raccords est décrit dans le [protocole des toitures](../../docs/architecture/ZERANA_TOITURES_PROCEDURALES.md).

Le script `v2/scripts/fit-roof-survey.py` reconstruit le catalogue à partir de la couche WFS `BDTOPO_V3:batiment` et des rasters `IGNF_LIDAR-HD_MNS_ELEVATION.ELEVATIONGRIDCOVERAGE.LAMB93` et `IGNF_LIDAR-HD_MNT_ELEVATION.ELEVATIONGRIDCOVERAGE.LAMB93`. L’extrait BD TOPO couvre `1.945,47.929,1.955,47.936` en CRS84. Les deux rasters couvrent `621180,6759230,622050,6760090` en Lambert-93 à 50 cm.

L’option `--compound-classes` reçoit le GeoTIFF `IGNF_LIDAR-HD_CLASS` aligné sur la même grille, dans le style `cartes-classes`. Elle complète les emprises complexes avec la hauteur des pixels de classe bâtiment. Les profils ajustés gardent la priorité. À Combleux, le catalogue ajoute 129 relevés composés avec cette option et conserve son réglage `--classes`, `--total-heights` et `--asymmetric-gables`. Les requêtes d’origine et les empreintes des fichiers figurent dans `combleux-roofs.json`.

Le catalogue des deux rives de la Loire à Orléans utilise ces mêmes couches et ajoute `IGNF_LIDAR-HD_CLASS` avec les options `--classes` et `--total-heights`. L’extrait WFS téléchargé le 3 décembre 2026 couvre `1.8915,47.8918,1.9288,47.9019` en CRS84. Les trois mosaïques sont échantillonnées à 1 m sur le cadre Lambert-93 `617162,6755143,619965,6756305`. Les ajustements utilisent les pixels classés bâtiment. Une hauteur totale documentée peut compléter une emprise lorsque le relevé ne permet pas de choisir une forme de toit.

La gare d’Orléans et Place d’Arc passent par les générateurs communs par défaut. Les relevés et règles dédiés au complexe sont conservés dans le [dossier de référence d’Orléans](./regional/sites/orleans/README.md), avec la commande qui permet de les réactiver localement.

Le relief des quais complète la grille LiDAR d’origine avec la mosaïque MNT sur les deux rives. Le catalogue `loire-elevation.json` conserve ses mesures d’origine et étend la même grille Mercator jusqu’à la rive sud. Le relief de décor est densifié sur les deux tuiles centrales et retrouve les arêtes du maillage ordinaire aux limites de cette zone.

Le script `v2/scripts/fit-quay-survey.py` ajoute les murs de soutènement à ce catalogue. Il utilise un extrait CRS84 de `BDTOPO_V3:construction_lineaire` sur `1.894,47.8918,1.923,47.8998` et la mosaïque MNT. Il retient les tronçons où des coupes LiDAR confirment une rupture de niveau. Le jeu partage les cotes et le tracé entre le décor distant et les murs jouables. Le parement en pierre est estimé.

Le catalogue des berges ajoute des sujets bas mesurés dans les zones inondables à partir des couches LiDAR, CoSIA et des photographies aériennes. Sur la rive sud, le sentier `TRONROUT0000000291067630` (BD TOPO) et un extrait BD ORTHO à 20 cm sur `618180,6755440,618490,6755600` permettent d'estimer une largeur de 1,15 m et un sol en terre compactée pour les portions concordantes. Le jeu conserve les raccords du tracé diffusé et calcule une bande de végétation et de sol humide du côté sec de la rive.

Le catalogue `loire-current.json` reprend les tronçons permanents de la Loire (`BDTOPO_V3:troncon_hydrographique`, filtre CRS84 `1.889,47.891,2.004,47.902`). Les lignes sont orientées par `sens_de_l_ecoulement`. La classe de largeur détermine la portée visuelle du courant. Le bruit de surface se déplace dans le sens relevé avec une vitesse d'apparence estimée. Les bassins fermés gardent un clapot léger et le calcul des hauteurs d'eau conserve son profil propre.

Le catalogue de paysage de Semoy estime la hauteur et l’envergure des arbres et arbustes à partir de la [carte de classes LiDAR HD](https://www.data.gouv.fr/datasets/carte-de-classe-lidar-hd) et des modèles d’altitude IGN. Il réunit les haies de la BD TOPO et des continuités végétales estimées le long des limites du [Cadastre Etalab](https://cadastre.data.gouv.fr/datasets/cadastre-etalab), millésime de septembre 2026. Un segment estimé exige une végétation basse continue dans le LiDAR, avec des interruptions sur les zones pavées de [CoSIA](https://geoservices.ign.fr/cosia). Les données IGN et le cadastre sont diffusés sous Licence Ouverte 2.0.

Pour régénérer ce catalogue, passe au script `v2/scripts/fit-landscape-survey.py` les rasters MNS et MNT ci-dessus, puis la carte `IGNF_LIDAR-HD_CLASS` (style `cartes-classes`) et la carte `IGNF_COSIA_2021-2023` (style `normal`) sur le même cadre Lambert-93. Termine avec les extraits GeoJSON WFS `BDTOPO_V3:haie` et `BDTOPO_V3:batiment` en CRS84, le fichier compressé `cadastre-45308-parcelles.json.gz` et le chemin `v2/demo/regional/catalog/semoy-landscape.json`.

Les façades résidentielles et la végétation utilisent la collection régionale facultative `parcels`. Les polygones WGS84 sont préparés sans découper les limites. Les extraits intégrés couvrent le secteur pilote de Semoy, le centre d’Orléans et les environs de Converse Street. Les deux nouveaux extraits chargent séparément en approchant de leur secteur. Le script `v2/scripts/prepare-parcel-catalog.py` produit les extraits depuis les GeoJSON des fournisseurs et conserve le millésime et l’attribution. [Cadastre Etalab](https://www.data.gouv.fr/datasets/cadastre) · [DataSF](https://data.sf.gov/d/acdm-wktn)

Le générateur emploie la limite pour contrôler le court raccord privé entre une allée et un seuil et pour garder les plantations déduites dans la propriété de la maison. Les limites communes entre terrains résidentiels compatibles peuvent recevoir une clôture déduite avec collision. Les accès, les surfaces dures et les haies ou clôtures déjà placées interrompent les panneaux. Le diagnostic `window.__ZERANA_FACADE_DEBUG__(id)` indique les maisons rattachées à une parcelle unique. [Protocole des façades](../../docs/architecture/ZERANA_FACADES_MAISONS.md)

| Mode | Comportement |
| --- | --- |
| `source=district` | Quartier procédural hors ligne, avec façades, arbres et collisions des murs. Démarrage par défaut en l’absence de token. |
| `source=bridges` | Ponts d’essai hors ligne. Choisis le type dans le sélecteur ou avec `bridge=overpass`, `bridge=railway` ou `bridge=arch`. `bridge-open=1` ouvre un pont levant ou basculant au chargement. |
| Mapbox en exploration automatique | Relief, eau et collisions calculés ensemble. Fenêtre 5×5 par défaut. La résolution effective est L19 avec 32 subdivisions, ou L21 si sélectionné. |
| `hydro=1` | Active explicitement cette même filière, y compris dans le laboratoire manuel. |
| `hydro=0` | Affiche l’eau en couche séparée sur le relief Mapbox brut. |
| `water=0` | Charge le relief brut et désactive la couche d’eau. La combinaison avec `hydro=1` est refusée en mode Mapbox ordinaire. |
| `engineering=1` | Priorité au terrassement routier expérimental en mode Mapbox. |
| `lab=manual` | Démarre dans le laboratoire synthétique et conserve le parcours statique de diagnostic après sélection de la source. |

Build séparé, sans remplacer `dist/` du jeu existant :

```sh
npm --prefix v2 run demo:build
```

Sortie : `v2/demo-dist/`, prévue pour `/Zerana/v2/`.
Une branche de feature n'est **pas** publiée sur GitHub Pages par cette étape.
La CI conserve un artifact avec le build et les captures, sans clé de production.

Test navigateur du build avec un serveur HTTP strict au même sous-chemin :

```sh
python -m pip install -r v2/tests/browser/requirements.txt
python -m playwright install chromium
npm --prefix v2 run demo:test
```

Sous Linux sans dépendances système, utiliser `python -m playwright install --with-deps chromium`.
Les captures et résultats sont dans `v2/browser-results/`.

## Contrôles

Les touches ZQSD, WASD ou les flèches déplacent le joueur. Les réglages permettent
de choisir les coordonnées, la source, la taille du patch de départ et sa résolution.
Le bouton Échelle humaine cadre une capsule de 1,80 m.
Déplacer l'origine applique la transformation rigide aux cellules et à la caméra,
sans recréer leurs buffers. La donnée exposée à `window.__ZERANA_TERRAIN_DEBUG__`
sert aux vérifications, sans accès à un secret ou à un provider.

Le quadrillage UV est synthétique et répété dans chaque cellule. Couleurs des coins :
NO rouge, NE bleu, SO jaune, SE blanc. La grille métrique est tangente, pas géodésique.
`flat` signifie altitude ellipsoïdale nulle : la courbure terrestre reste présente.

## Mesurer le streaming en roulant

Construire la démo, puis lancer le parcours du quartier procédural. Il traverse
plusieurs fenêtres à la vitesse maximale et produit un rapport JSON avec les
temps d’image, les tuiles installées, les attentes et le coût de publication des détails.

```sh
npm --prefix v2 run demo:build
uv run --with playwright python v2/tests/browser/driving_benchmark.py
```

Le parcours utilise un tampon de 1 200 × 750 pixels. Pour comparer le rendu sur
le même GPU, utiliser le même navigateur et le même backend via `CHROMIUM_PATH`
et `ZERANA_TEST_ANGLE`. Sur macOS, `ZERANA_TEST_ANGLE=metal` sollicite le backend
Metal de Chromium. Le test fonctionne aussi avec SwiftShader pour contrôler le
parcours et les raccords.

Le parcours active `?render-profile=1`. Quand le navigateur propose un compteur
GPU WebGL, le rapport donne séparément le coût de la scène sur le CPU et le GPU,
avec et sans rafraîchissement des ombres. Le temps GPU de la scène exclut la
passe de réflexion de l’eau, qui la précède.
Les images longues indiquent également le temps CPU passé dans l’intégration
des tuiles, la simulation et le rendu complet, reflets compris.

### Conduire dans les secteurs réels

Construire la variante de test avec le fournisseur réel configuré. Elle place
une voiture de benchmark au début des deux trajets de référence. Le joueur
monte à bord par l’interaction habituelle. Le test utilise ensuite les touches
et la souris sur les routes et les collisions du secteur chargé. La voiture de
benchmark est propre à ce build.

```sh
npm --prefix v2 run demo:build -- --mode driving-benchmark --outDir /tmp/zerana-drive
uv run --with playwright python v2/tests/browser/driving_benchmark.py --sector semoy --build /tmp/zerana-drive
uv run --with playwright python v2/tests/browser/driving_benchmark.py --sector orleans --build /tmp/zerana-drive
```

Le rapport mesure le déplacement, les changements de fenêtre, l’attente de
terrain et le mouvement de caméra pendant la conduite. Les variations du
réseau et de la charge GPU restent visibles dans les temps d’image.

### Mesurer un démarrage sur les secteurs réels

Compiler avec la configuration du fournisseur déjà décrite ci-dessus. Le
benchmark ouvre le jeu sur des sauvegardes de référence à Semoy et à Orléans.
Il mesure de « Continuer » au jeu prêt, dans un nouveau contexte navigateur
puis lors d’une reprise du même monde. Il relève aussi la disponibilité des
25 cellules, les raccords du terrain et une empreinte des toitures affichées.

```sh
uv run --with playwright python v2/tests/browser/world_startup_benchmark.py \
  --sector semoy --sector orleans --repeat 3
```

Le rapport contient un objet JSON par secteur et par répétition. Passer
`--build <dossier>` permet de mesurer un build de référence conservé à part.
Garder le même navigateur, le même backend et la même résolution pour comparer
les temps. Les secteurs réels utilisent le fournisseur actif et incluent la
variabilité du réseau. Le champ `roofAssets` donne les fichiers statiques
servis et leur taille à la source.

## Publier du terrain précalculé

Le terrain procédural hors ligne peut être compilé en tuiles statiques. Chaque
tuile inclut les positions, les hauteurs et l’index de collision. Le lecteur
vérifie la révision, le contenu et le schéma avant admission. Les cellules hors
du manifeste ou indisponibles sont générées avec le chemin habituel.

```sh
node v2/scripts/prepare-terrain-tiles.mjs --out /tmp/zerana-tiles \
  --revision district-v1 --longitude 1.94927 --latitude 47.93241 --radius 2
```

Servir le dossier produit sous une URL statique, puis définir
`ZERANA_DEMO_PREPARED_TILES_URL` et `ZERANA_DEMO_PREPARED_TILES_REVISION` lors de la
compilation de la démo. L’URL peut être relative à la racine du site. Une révision
publiée est immuable. Utiliser une nouvelle révision après un changement du
générateur ou des données. Le manifeste ne contient que les tuiles de l’archive.
Le format est compressé avec gzip. La sélection des objets et les modèles du
quartier restent produits par le pipeline normal.

Le build compile aussi les catalogues IGN de toitures en fichiers indexés par
tuile source. Le worker ne prépare que les observations des tuiles demandées.
Les petits catalogues gardent un fichier commun, et les catalogues étendus
sont découpés. Les relevés d’origine restent accessibles en secours. Ce
précalcul contient uniquement les relevés régionaux distribuables.

Pour contrôler le parcours complet avec l’archive dans le navigateur, compiler
avec l’URL `/prepared/` et passer le dossier produit au benchmark via
`ZERANA_TEST_PREPARED_DIR`.

## Limites

Le monde réel reconstruit génère les ponts routiers, piétons et ferroviaires
cartographiés qui disposent d’approches compatibles et franchissent de l’eau,
une voie inférieure ou un creux du terrain. Le tablier, les trottoirs et les
garde-corps utilisent la même géométrie pour le rendu et les collisions. Les
hauteurs du tablier et la position des piles sont estimées. Quand les données
précisent la forme, le générateur s’en sert. Un profil à poutres ou un viaduc est
estimé à partir du tracé si la forme manque.

Les ponts levants et basculants sont fermés par défaut. Le réglage de prévisualisation
ouvre le tablier et bloque ses accès au prochain chargement.

Les altitudes Mapbox et les niveaux d’eau restent des estimations. Le streaming
commence avec un budget Mapbox de 256 tentatives. Lorsque ce budget bloque le
chargement, le bouton de reprise autorise un nouveau lot sur place. La fluidité
sur GPU matériel reste à mesurer.

Décision et formules : `../../docs/adr/ADR-002-synthetic-terrain-patches.md`.
