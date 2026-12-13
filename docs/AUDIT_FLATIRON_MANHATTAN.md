# Zerana · Manhattan à hauteur de rue

**12 décembre 2026 · Flatiron, Broadway, Fifth Avenue, East 22nd et East 23rd Streets**

La pointe aveugle du Flatiron était le défaut le plus visible de face. Depuis le trottoir, l'écart le plus important vient de la répartition des surfaces entre les façades. Sur Fifth Avenue, Zerana laisse plus de dix mètres de chaussée hors du ruban d'asphalte. Le vide devant les commerces et le manque de profondeur des vitrines s'additionnent. La version locale modifie les bâtiments. Les dimensions de voirie sont celles de la version précédente.

## 1. Lire le plan

Le [plan Google Maps](https://www.google.com/maps/@40.74104,-73.98993,19z?hl=en) place Fifth Avenue à l'ouest, Broadway à l'est, la 22ᵉ Rue au sud et la 23ᵉ au nord. L'ancien point de vue nommé « Broadway » dans les comparaisons de Zerana est du côté de Fifth Avenue. Les nouvelles prises de vue distinguent les deux côtés. La [vue oblique Google Earth](https://earth.google.com/web/@40.74104,-73.98993,15a,340d,35y,26h,55t,0r) sert de référence pour les volumes et toitures du quartier. Les panoramas Street View tentés ne se sont pas affichés. Les vues de rue de référence proviennent donc des [photos du DOT](https://www.nyc.gov/html/dot/downloads/pdf/flatiron-major-concession-ulurp-land-use-app-feb2026.pdf#page=9) et des [relevés du bâtiment](https://www.nyc.gov/assets/lpc/downloads/pdf/presentation-materials/20240521/175-Fifth-Avenue.pdf#page=25).

### Largeurs transversales en mètres

Les largeurs municipales viennent des polygones [Roadbed](https://data.cityofnewyork.us/d/i36f-5ih7) et [Sidewalk](https://data.cityofnewyork.us/d/52n9-sdep) de NYC Open Data. Trois coupes à 25 %, 50 % et 75 % de chaque extrait. Les écarts comparent la valeur centrale au profil nominal du moteur. La chaussée municipale peut comprendre stationnement, piste cyclable et espace partagé. Les nombres sont arrondis au décimètre, sans garantie de précision cadastrale.

| Extrait | Ville aux trois coupes | Zerana | Manque au milieu | Espaces latéraux mesurés au milieu |
|---|---|---:|---:|---|
| Fifth Avenue entre 22nd et 23rd | 16,9 / 16,8 / 16,7 | 6,5 | **10,3** | 5,0 côté Flatiron et 6,9 en face |
| East 22nd Street, côté sud de l'îlot | 9,0 / 9,1 / 9,2 | 3,5 | **5,6** | 2,7 au nord et 3,8 au sud |
| East 23rd Street, au nord de la pointe | 16,6 / 16,6 / 16,7 | 6,5 | **10,1** | Plus de 20 m de surfaces publiques sur chaque côté de la coupe, avec des places |
| Broadway, tronçon longeant la place | 9,7 / 9,2 / 9,1 | 3,5 | **5,7** | 21,9 côté Flatiron et 9,8 en face, parvis inclus |

**Trottoirs.** Le générateur réserve 1,65 m par trottoir déduit, avec une bordure haute de 12 cm et large de 16 cm. Les chemins piétons cartographiés ont un ruban nominal de 1,80 m à niveau dans ce secteur. Le pavage de fond peut prolonger la surface praticable. Sur Fifth Avenue, la bande surélevée standard est donc plus étroite de 3,35 m côté Flatiron et 5,25 m côté ouest. La largeur utile entre obstacles reste à contrôler sur place. Les 12 cm de hauteur sont une convention du jeu.

**Position de l'axe.** Sur Fifth Avenue, les bords tombent à environ 10,5 m côté bâtiment et 6,3 m côté ouest à mi-parcours. Le milieu est décalé de 2,1 m vers le bâtiment. L'approximation en ligne droite donnait 1,7 m. La valeur de 2,1 m suit le coude de l'axe vectoriel. Élargir à 16,8 m autour de l'axe actuel laisserait les deux bordures mal placées.

**Broadway.** La [configuration partagée documentée par NYC DOT](https://www.nyc.gov/html/dot/downloads/pdf/broadway-vision-update-aug2022.pdf#page=6) sépare les flux piétons, cyclables et de desserte. Le jeu traite cette rue comme une petite voie à sens unique. La bande cyclable, les îlots, le mobilier mobile et les plantations manquent pour comprendre la place. Les [propositions de 2026](https://www.nyc.gov/html/dot/downloads/pdf/broadway-vision-cb5-sept2026.pdf#page=23) restent distinctes de l'état observé.

### Reproduire les coupes

Tuile Streets v8 z16, x19298, y24633, grille 4096. Projeter les points dans un repère local centré à 73,99° O, 40,741° N, avec environ 84 460 m par degré de longitude et 111 050 m par degré de latitude. À chaque station, couper les polygones sur 30 m de part et d'autre perpendiculairement à l'axe local. Retenir la chaussée traversée par l'axe puis les polygones piétons adjacents. Une surface qui atteint la limite de coupe fournit une borne inférieure. © [Mapbox](https://www.mapbox.com/about/maps/) © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright).

| Extrait | Identifiant vectoriel | Points locaux de l'axe |
|---|---|---|
| Fifth Avenue | 7886022611 | (2426,1612) → (2269,1888) → (2146,2117) |
| East 22nd | 56708761 | (2209,2227) → (2474,2372) |
| East 23rd | 10906339561 | (2565,1567) → (2764,1674) |
| Broadway | 12980570191 | (2792,1815) → (2722,2107) |

Les règles du jeu sont dans `v2/src/providers/vectors/mapbox-roads.ts`, `v2/src/generation/roads/surface-style.ts` et `street-layout.ts`. L'adaptateur laisse la largeur inconnue. La catégorie secondaire reçoit 6,5 m et la rue à sens unique 3,5 m. Le plafond de 10,5 m intervient aussi dans la sélection des géométries proches des bords de cellule. Toute correction doit mettre à jour ces marges et les raccordements.

## 2. Architecture et profondeur

Le [descriptif historique du National Park Service](https://npgallery.nps.gov/NRHP/GetAsset/NRHP/79001603_text#page=2) distingue socle, corps central et couronnement. Le [dossier de la Landmarks Preservation Commission](https://www.nyc.gov/assets/lpc/downloads/pdf/presentation-materials/20201020/175-Fifth-Avenue.pdf#page=35) distingue les modules de devanture et les halls des deux grandes façades. Les 23 modules numérotés ne donnent pas un nombre de portes.

| Élément | Diagnostic | Version locale et limites |
|---|---|---|
| Silhouette | 27 rangées sur la tour, 28 sur le volume intérieur plus haut | 21 et 22 sur les deux volumes existants, hauteurs conservées à 86 et 88 m. Convention de rendu entre les décomptes des sources. Le second volume reste imbriqué et ne constitue pas 22 étages supplémentaires. |
| Pointe | Les petits pans sous le seuil de 1,08 m perdaient les fenêtres | Baies étroites sur la courbe, joints de corniche calculés au sommet commun. Les vitrages en hauteur utilisent encore en partie le shader. |
| Façades | Répétition uniforme et absence de silhouette en relief | Pilastres, chapiteaux, bandeaux, corniche supérieure de 1,04 m de saillie, tons de calcaire et bronze. Profondeurs interprétées. Les oriels sur huit niveaux, sculptures et grands arcs des halls restent à modéliser. |
| Devantures | Fenêtres de bureaux identiques jusqu'au sol | Travées visées de 4,12 m, vitrines à 26 cm en retrait, impostes, montants, soubassements. Assortiment derrière les vitrines encore répétitif. Une porte jouable testée sur le modèle de contrôle. Les deux halls réels ne sont pas recalés sur leurs coordonnées. |
| Tours voisines | Couronnements plats, façades uniformes | Corniches et pilastres sur les tours éligibles à toit plat. Budget supplémentaire de 1 800 triangles par cellule pour les voisines. Traitement distinct du monument. Les volumes éloignés restent simplifiés. |
| Toits et lointain | Google Earth montre des retraits, châteaux d'eau, installations techniques et terrasses | Les silhouettes du jeu restent très régulières. Le fond varie encore pendant le chargement. Les premiers plans sont plus lisibles que les arrière-plans. |
| Sol et usages | La place manque de repères et le kiosque ressemble à un bloc | Revoir en priorité les bordures, traversées, accès au métro, assises et plantations avant de densifier les accessoires. La nuit, les fenêtres restent peu différenciées. |

**Emprise.** L'enveloppe principale fournie au jeu couvre environ 1 008 m² contre 1 025 m² pour le [polygone municipal BIN 1016278](https://data.cityofnewyork.us/d/5zhs-2jue). L'intersection divisée par l'union vaut 91,8 %. Le contour municipal se prolonge de 7,2 m vers le nord. L'[historique LPC](https://www.nyc.gov/assets/lpc/downloads/pdf/presentation-materials/20201020/175-Fifth-Avenue.pdf#page=10) documente la petite extension commerciale « Cowcatcher ». Elle explique vraisemblablement cette différence. Conserver la pointe haute et relever le volume bas séparément avant d'ajouter sa collision. Les deux polygones ne décrivent pas forcément le même niveau.

## 3. Coût dans le jeu

Chrome avec Metal, 1 200 × 750, résolution dynamique neutralisée sur deux copies de mesure. Tuiles Mapbox en cache local, même sauvegarde, départ sur Fifth Avenue à 73,990115° O, 40,740944° N, cap 0,46 rad. Marche de 29 s, une traversée par version. Le profil de rendu échantillonne les images. Le 95ᵉ centile des intervalles provient de requestAnimationFrame sur le trajet entier.

| Mesure en traversée | Avant | Après |
|---|---:|---:|
| Déplacement entre les deux positions | 39,56 m | 39,20 m |
| Bascule de cellule centrale / nouvelles cellules visibles | 1 / 5 | 1 / 5 |
| Intervalle entre images, 95ᵉ centile | 33,4 ms | 33,4 ms |
| Triangles médians | 464 203 | 471 297 |
| Appels de rendu médians | 162 | 164 |
| Mémoire résidente du district à l'arrivée | 22,59 Mo | 23,68 Mo |
| Temps GPU médian / 95ᵉ centile | 13,12 / 44,14 ms | 10,49 / 28,80 ms |
| Temps CPU au 95ᵉ centile | 4,8 ms | 5,8 ms |
| Du clic à la prise de contrôle | 7,23 s | 8,67 s |

**Interprétation.** Environ 1,53 % de triangles supplémentaires et 1,09 Mo de plus à l'arrivée. La prise de contrôle a demandé 1,44 s de plus sur cet essai. Avec la résolution adaptative habituelle, elle a pris 7,20 s avant et 6,11 s après. Les variations de chargement et du fond de scène empêchent d'attribuer un gain ou une perte systématique au relief. La fluidité au 95ᵉ centile reste identique sur ce parcours. Les 40 paires de bords testées à l'arrivée ont 1 320 sommets comparés sans divergence de clé. Ce contrôle concerne le terrain et laisse ouverte la question de la continuité visuelle des marquages et des bâtiments distants.

**Vérifications.** Compilation de démonstration réussie, avec avertissement de taille de certains fichiers JavaScript. 703 tests du noyau et 348 tests d'adaptation réussis. Les deux contrôles ajoutés couvrent la priorité des niveaux explicites, la localisation, la courbe vitrée, la corniche, le seuil et la conservation du contour.

## 4. Priorités pour la suite

1. **Raccorder les rues.** Découper les chaussées et trottoirs municipaux par cellule avec un bord partagé, synchroniser visuel et collision, puis déplacer marquages, traversées et mobilier. Viser moins de 50 cm d'écart aux trois coupes par tronçon et contrôler quatre entrées de carrefour.
2. **Redonner une fonction à la place.** Séparer cheminement piéton, piste et desserte. Placer les accès au métro et les objets fixes d'après relevé. Laisser libres les portes et les axes de marche.
3. **Renforcer le bâtiment à hauteur d'œil.** Relever l'extension vitrée, les halls, les deux arches et les oriels. Diversifier les vitrines par activité et les éclairages par groupe de pièces. Vérifier les portes à pied.
4. **Stabiliser les lointains.** Garder la silhouette et les corniches principales lors des changements de détail. Refaire plusieurs passages dans les deux sens, à pied et en voiture, cache froid puis chaud.
