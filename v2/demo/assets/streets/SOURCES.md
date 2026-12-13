# Sources des matériaux et modèles

Les ressources suivantes sont distribuées par Poly Haven sous [CC0](https://polyhaven.com/license).

- [White Plaster 02](https://polyhaven.com/a/white_plaster_02) — Rob Tuytel
- [White Sandstone Bricks](https://polyhaven.com/a/white_sandstone_bricks) — Rob Tuytel
- [Roof Tiles](https://polyhaven.com/a/roof_tiles) — Stephan Seeliger
- [Gravel Floor](https://polyhaven.com/a/gravel_floor) — Jenelle van Heerden, Matterfield
- [Red Brick 03](https://polyhaven.com/a/red_brick_03) — Rob Tuytel
- [Roof Slates 02](https://polyhaven.com/a/roof_slates_02) — Rob Tuytel
- [Concrete Floor 02](https://polyhaven.com/a/concrete_floor_02) — Rob Tuytel
- [Asphalt 04](https://polyhaven.com/a/asphalt_04) — Jenelle van Heerden, Sergej Majboroda
- [Leafy Grass](https://polyhaven.com/a/leafy_grass) — Charlotte Baglioni
- [Cobblestone Square](https://polyhaven.com/a/cobblestone_square) — Rob Tuytel
- [Sand 02](https://polyhaven.com/a/sand_02) — Charlotte Baglioni
- [Forest Floor](https://polyhaven.com/a/forest_floor) — eye-candy.xyz
- [Fern 02](https://polyhaven.com/a/fern_02) — Rob Tuytel et Rico Cilliers. Les quatre spécimens partagent un atlas.
- [Island Tree 01](https://polyhaven.com/a/island_tree_01) — Rob Tuytel et Rico Cilliers. Les ressources d’origine comprennent l’atlas `woodland-canopy.webp` et le recadrage du scan `woodland-bark.webp`.
- [Tree Small 02](https://polyhaven.com/a/tree_small_02) — Rico Cilliers
- [Shrub 01](https://polyhaven.com/a/shrub_01) — Rico Cilliers
- [Painted Wooden Bench](https://polyhaven.com/a/painted_wooden_bench) — Kirill Sannikov
- [Kloofendal 48d Partly Cloudy Pure Sky](https://polyhaven.com/a/kloofendal_48d_partly_cloudy_puresky)

Les douze premières ressources composent les couches de couleur, de normale et de rugosité de `street-materials.webp`. L’arbre, le buisson et la fougère sont précalculés en trois projections de trois tranches. Le buisson regroupe plusieurs tiges du modèle Shrub 01. Le banc embarque ses textures réduites dans le GLB. Le ciel est une conversion du panorama HDR en WebP.

Les trois textures `door-wood*.webp` reprennent [Wood Peeling Paint Weathered](https://polyhaven.com/a/wood_peeling_paint_weathered) de Dimitrios Savva et Rob Tuytel (CC0). La couleur a été éclaircie pour les variations de teinte en jeu. La normale OpenGL et la rugosité sont stockées sans correction colorimétrique.

`interior-wood.webp` reprend la couleur de [Wood Planks](https://polyhaven.com/a/wood_planks) par Amal Kumar (CC0). La même texture est projetée en mètres sur les marches, les rampes, les planchers et les volets. La luminance du scan fait ressortir les veines du bois peint sur les volets.

`refuge-props.glb` réunit quatre modèles Poly Haven sous CC0, simplifiés et ajustés aux volumes de collision du refuge. Les textures WebP sont intégrées et les maillages sont compressés avec meshoptimizer.

- [Cardboard Box 01](https://polyhaven.com/a/cardboard_box_01) par Rahul Chaudhary
- [Painted Wooden Chair 02](https://polyhaven.com/a/painted_wooden_chair_02) par Kirill Sannikov. Le jeu redresse une copie du maillage à la réparation, ajuste sa hauteur à 92 cm et conserve sa peinture.
- [Wooden Crate 02](https://polyhaven.com/a/wooden_crate_02) par James Ray Cock et Jurita Burger
- [Wooden Stool 01](https://polyhaven.com/a/wooden_stool_01) par Kuutti Siitonen
- [Dirty Carpet](https://polyhaven.com/a/dirty_carpet) par Rohit Seervi, utilisé sur le tapis original de Zerana

Le mobilier utilisé en jeu provient de `street-furniture.glb`. Les douze modèles sont originaux et peuvent être régénérés avec `node v2/scripts/build-street-furniture.mjs`.

## Voitures stationnées

`parked-cars.glb` réunit deux modèles adaptés aux dimensions du jeu, avec deux niveaux de détail par carrosserie, des textures WebP intégrées et des maillages compressés avec meshoptimizer.

- [Hot Hatchback](https://vinish.dev/free-3d-models/realistic-cars#hot-hatchback) par vinish.dev, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Le maillage extérieur et les roues ont été fusionnés et simplifiés. Les matériaux ont été regroupés dans un atlas et la peinture peut changer de teinte en jeu.
- [Gray Station Wagon](https://mint.gg/free-3d-models/gray-station-wagon) par Mint, [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/). Le maillage a été simplifié et les textures ont été redimensionnées.

## Végétation 3D

- `oak-tree.glb` et `pine-tree.glb` reprennent [Oak Tree et Pine Tree de vinish.dev](https://vinish.dev/free-3d-models/trees) sous licence [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Les maillages ont été simplifiés pour Zerana. `oak-canopy.webp` et `pine-canopy.webp` sont des projections des modèles optimisés en huit directions et en vue aérienne.
- `forest-fern.glb` est la [Woodland Bracken Fern de SceneCrate](https://scenecrate.com/), version légère sous [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/). La scène contient quatre spécimens Fern 02 de Rob Tuytel et Rico Cilliers (Poly Haven).

Le fichier `biome-materials.webp` contient trois surfaces CC0, chargées à la première cellule concernée. La neige utilise la couleur, la normale OpenGL et la rugosité de [Snow 010 A](https://ambientcg.com/view?id=Snow010A) par ambientCG. Le littoral utilise [Coast Sand Rocks 02](https://polyhaven.com/a/coast_sand_rocks_02) et les parois rocheuses [Aerial Rocks 02](https://polyhaven.com/a/aerial_rocks_02) de Poly Haven. Les deux surfaces rocheuses utilisent la rugosité du scan et une normale de détail dérivée localement de la luminance. Versions sources obtenues dans les miroirs [Claude of Tanks](https://github.com/Kevin-Liu-01/Claude-of-Tanks/tree/main/public/textures/terrain/512) et [game-visual-assets](https://github.com/OmniTender-Systems/game-visual-assets/tree/main/vendor/polyhaven).

Le fichier `urban-facade.webp` rassemble trois projections orthographiques des modules de [Modular Urban Apartments Facade](https://polyhaven.com/a/modular_urban_apartments_facade) de James Ray Cock (CC0). De gauche à droite, `window_centered_small_03`, `door_centered_large_01` et `cornice_standard_standard_01`. Les projections utilisent les UV et les couleurs d'origine. La fenêtre provient de la [copie modulaire de Job or Not Job](https://github.com/1122414/job-or-not-job/blob/038c9c77f0a7d2e75ef85b58a71f5e3550a71039/assets/city_architecture/centered_small_03.res). La porte, la corniche et les textures proviennent du [kit glTF optimisé de Headshotz](https://github.com/jdubb357/headshotz/blob/725947fa2a9917f30fd4e5c875b81a1ff2e0a839/assets/models/buildings/facade_kit.glb).

`architecture-materials.webp` ajoute [Plaster Stone Wall 02](https://polyhaven.com/a/plaster_stone_wall_02), [White Sandstone Blocks 02](https://polyhaven.com/a/white_sandstone_blocks_02) et [Wood Shutter](https://polyhaven.com/a/wood_shutter), sous CC0, pour les soubassements, les seuils en pierre et la menuiserie peinte. Les sources 1K sont réduites à 256 pixels par couche. La luminance de la couleur est linéarisée et normalisée pour la palette du jeu. La deuxième rangée stocke les composantes X et Y de la normale OpenGL et la rugosité.

Les variantes KTX2 de oak-canopy et pine-canopy proviennent des deux atlas WebP du même nom. Elles conservent leurs licences respectives. Pour chaque atlas, décompresser en PNG avec dwebp, puis encoder avec Basis Universal 1.16.3 et les paramètres `-ktx2 -q 186 -mipmap -y_flip`. L’inversion verticale compense la différence d’orientation entre les textures WebP et KTX2. Le transcodeur [Basis Universal](https://github.com/BinomialLLC/basis_universal) est livré par Three.js sous licence Apache 2.0.
