# Zerana · Quartier du Flatiron

[Jouer au Flatiron](http://127.0.0.1:5174/Zerana/v2/?demo=flatiron) ouvre le quartier sur le serveur local. La partie démarre à la troisième personne. Le bouton Continuer au Flatiron reprend la sauvegarde séparée `zerana.save.flatiron`. Le jeu normal conserve sa propre partie.

Le terrain d’essai couvre un carré de 500 m de côté autour du Flatiron à Manhattan. Le jeu utilise les [contours de voirie municipaux et les emprises du fournisseur](VOIRIE_MANHATTAN.md). Les véhicules, les scènes de rue, les équipements des toits, la météo, la distribution des pièces et les stocks sont des interprétations de jeu. Aucun inventaire réel des véhicules ou des intérieurs ne les confirme.

## Ce qui change pour le joueur

- La ville reste évacuée en journée. Les véhicules arrêtés longent les bordures. La 5ᵉ Avenue et la 22ᵉ Rue se traversent à pied ou en voiture. De nuit, courir à proximité d’une voiture équipée d’une alarme peut attirer les zombies sur sa position.
- Le quartier change avec le temps de survie. La pluie couvre une partie des bruits et réduit l’adhérence. L’orage apporte éclairs et tonnerre. La chaleur accélère la soif. La neige ralentit le joueur, marque les pas et modifie la conduite. Les traces récentes sont temporaires. La saison des arbres reste fixe.
- Les escaliers du métro reprennent les points de la [MTA, Subway Entrances and Exits 2024](https://data.ny.gov/Transportation/MTA-Subway-Entrances-and-Exits-2024/i9wp-a4ja). Leur orientation et leur gabarit sont estimés. Sur les huit points de la station 23 St de Broadway, cinq modèles fermés ont pu être placés. Le jeu n’inclut aucun tunnel à cet endroit.
- Les fenêtres éclairées, les silhouettes, les affiches et les dégâts préexistants se répartissent selon le bâtiment. Les lampadaires les plus proches peuvent projeter des ombres de zombies simplifiées. La nuit sous l’orage est volontairement peu lisible au loin.
- Le joueur prend appui contre les murs et peut franchir un obstacle bas si la trajectoire est libre. Les voitures légères récupérables ont des portières animées, une jauge de carburant, un état mécanique, des feux, des réactions au sol et des dégâts visuels. Les poids lourds et les épaves restent des obstacles. La suspension suit quatre contacts au sol. Les chocs sont simulés par des déformations et des fissures sur la carrosserie, sans simulation de tôle.
- Les kits de pharmacie, commerce alimentaire, école, appartement, bureau, hôpital, hôtel et parking adaptent le mobilier et la fouille aux bâtiments accessibles. Le générateur réserve les entrées, la circulation et les escaliers. Les plans restent simplifiés. Le refuge de la première mission reste résidentiel.
- Les véhicules récupérés conservent leur position géographique, y compris après un changement de cellule, leur état et leur carburant. La sauvegarde limite la flotte à 48 véhicules, les dernières alarmes à 128, les changements d’objets à 1 024 et les vitres brisées à 1 024. La touche E brise les vitres interactives à portée, prépare l’intérieur et fait du bruit. Les cadres restent infranchissables. Ouvrir une nouvelle partie repart d’un nouvel état.

Dans les pièces assez grandes, un deuxième ensemble de meubles sépare les usages. Il inclut selon les lieux des paravents, un tableau, un réfrigérateur, une cloison, un casier à clés, un évier ou un établi. Les emplacements 20 et 21 de la sauvegarde leur sont réservés. Si une porte ou un escalier réduit l’espace disponible, les meubles facultatifs peuvent être omis. Les aménagements s’appliquent au niveau d’entrée. Les étages accessibles restent peu meublés.

Quand les 25 sondes de départ tombent toutes sur un bâtiment ou dans l’eau, ou si elles ne dégagent pas assez la vue, le jeu essaie les triangles praticables des cellules déjà chargées dans un rayon de 75 m. Il favorise les revêtements piétons. Le contrôleur vérifie ensuite la pente, les appuis et le volume libre. Ce cas s’est produit dans la cellule 19/154386/197066. Le jeu renouvelle le contrôle lors de l’arrivée des façades voisines. Les départs de secours privilégient une bande dégagée sur neuf mètres dans la direction du regard quand les données le permettent. Cette seconde vérification conserve les reprises en intérieur et les positions sauvegardées avec altitude. Les murs provisoirement exclus de la physique lors du placement sont réévalués après déplacement.

## Extension à d’autres villes

Le kit haussmannien vise les immeubles résidentiels compacts de quatre à sept niveaux en pierre ou enduit. La zone parisienne est approximative. Ailleurs, le générateur cherche une devanture francophone et une date comprise entre 1850 et 1914. Les bandeaux en pierre et garde-corps sont décoratifs. Les balcons existants ont priorité. Les tests de ce profil utilisent une emprise synthétique. Le comparatif en jeu porte sur Manhattan.


Les contours de chaussée et de trottoir sont traités dans le worker par le code de voirie régionale et `src/generation/dressing/curb-bays.ts`. Un candidat doit laisser libres les passages, les carrefours et les accès. Le contrôle final dans `src/physics/parking-vehicles.ts` tient compte du relief et des obstacles. Le placement de bordure exige une source de polygones compatible. Les places de parking du moteur restent utilisables ailleurs. Les taxis jaunes et le profil des toitures de Manhattan sont régionaux.

Les scènes de trottoir sont regroupées par cellule. Les voitures stationnées partagent des instances et des modèles simplifiés à distance. Les véhicules pris en charge par le joueur ont leur propre état visuel. Les modèles automobiles existants utilisent Meshopt. Les atlas de feuillage KTX2 sont réservés aux appareils compatibles déclarant au plus 4 Go de mémoire hors économie de données, avec repli WebP. Les deux fichiers compressés représentent environ 555 ko, contre 438 ko en WebP, auxquels s’ajoute le premier chargement du transcodeur. Le gain de mémoire vidéo dépend du format choisi par le GPU et n’a pas été mesuré.

Les surfaces réutilisent les matériaux et les ombres existants. La météo agit sur le sol, l’atmosphère et la végétation. L’audio combine des [échantillons de pas](../v2/demo/assets/audio/SOURCES.md) et des sons synthétisés. Le filtrage des obstacles et les réflexions précoces sont des approximations locales. Les distances de détail varient selon le type d’objet, les cellules disponibles et la caméra.

Les façades urbaines reçoivent des équipements selon la place disponible. Le kiosque sur Broadway est identifié par le point d’intérêt de la tuile. Les équipements des toits, les scènes de trottoir et les pièces de mobilier se construisent à partir de modules partagés. La fenêtre de 25 cellules entourant le départ sur la 5ᵉ Avenue contient 65 véhicules, 40 groupes d’objets de trottoir, 45 équipements de toit et 582 carreaux interactifs. Ces nombres décrivent le contenu chargé. Les objets affichés à chaque instant dépendent de la distance et de la caméra.

## Mesures

Chrome sur Apple M1, Metal, 1 200 × 750 pixels, caméra à la première personne, deux sprints de 42 secondes. Comparaison avec la version locale après la correction de voirie, données géographiques en cache. Ces mesures correspondent à la série des captures du comparateur.

| Parcours | Images/s avant → après | Intervalle p95 | Temps GPU médian | Intervalles > 50 ms |
|---|---:|---:|---:|---:|
| 5ᵉ Avenue | 59,9 → 60,0 | 16,8 → 16,7 ms | 7,78 → 8,13 ms | 1 → 0 |
| Est 22ᵉ Rue | 59,8 → 59,9 | 16,8 → 16,7 ms | 8,20 → 8,70 ms | 0 → 1 |

Le délai entre le clic et la prise de contrôle passe de 4,64 à 5,04 secondes sur la 5ᵉ Avenue et de 4,19 à 4,46 secondes sur la 22ᵉ Rue. Les cinq démarrages de contrôle avec le fournisseur en ligne prennent 6,5 à 13,9 secondes, dont deux en parallèle avec des prises de vue. Les immeubles lointains peuvent encore apparaître après la remise des commandes.

Sept changements de cellule centrale et 35 nouvelles cellules par parcours. Le débit est proche de la fréquence de l’écran, avec un coût graphique supérieur sur les deux trajets. Une autre session plus chargée donnait 38,9 et 34,0 images/s avant les ajouts puis 38,8 et 31,5 sur une version intermédiaire. Aucun minimum universel de 30 images/s ne peut être garanti.

Le contrôle final couvre le secteur avec neuf fenêtres de 5 × 5 cellules qui se chevauchent. Pour chacune, le navigateur vérifie la présence des 25 clés attendues, de triangles de voirie praticables et de 40 paires d’arêtes internes du terrain. Les 100 cellules et les 180 raccords distincts de la grille de 10 × 10 cellules ont été contrôlés. L’écart maximal est de 0,00191 mm dans le repère du moteur. Ce résultat mesure la continuité numérique du terrain. Il ne garantit ni la précision des relevés ni la traversée de chaque rue. Sur ces neuf positions et le départ de la 5ᵉ Avenue, le délai de prise de contrôle va de 4,58 à 6,65 secondes avec le fournisseur en ligne.

Sous l’orage de nuit, les mêmes sprints donnent 59,6 et 59,3 images/s, avec respectivement 2 et 2 intervalles de plus de 50 ms. Chaque trajet change sept fois de cellule centrale. La météo est imposée pour le test. La densité de zombies varie en cours de jeu.

## Reproduire les essais

Depuis `v2`, avec le fournisseur cartographique configuré comme pour le jeu, Chrome et Playwright disponibles. Régler `CHROMIUM_PATH` sur l’exécutable du navigateur et `ZERANA_TEST_ANGLE=metal` sur Mac. Le moteur logiciel utilisé par défaut fausse la comparaison avec un GPU.

```sh
npm run check
node scripts/test-road-adapters.mjs
npm run demo:build
uv run --with playwright python tests/browser/game_streaming_smoke.py
uv run --with playwright python tests/browser/flatiron_benchmark.py --demo --output /tmp/flatiron-demo
uv run --with playwright python tests/browser/flatiron_benchmark.py --grid --case run5 --case run22 --output /tmp/flatiron
uv run --with playwright python tests/browser/flatiron_benchmark.py --case road --case corner --case plaza --night --weather storm --output /tmp/flatiron-night
```

Un comparatif de version utilise les mêmes données et le même point de vue pour chaque couple d’images. Pour la neige, ajouter `--night --weather snow --case corner`. Les essais locaux avec cache reposent sur une interception Playwright des réponses du fournisseur. Le script fourni contacte le fournisseur en ligne.

Le script accepte un ancien dossier compilé avec `--build`. Les enregistrements JSON donnent les intervalles des trames, la distance entre les extrémités, les cellules révélées et les statistiques de rendu. La résolution fixe est réservée au profilage. Un chargement chez le fournisseur peut allonger le démarrage. Les variantes visuelles peuvent être forcées avec `?weather=storm`, `?weather=snow` ou `?canopy=ktx2`.

## Horizon et réseau électrique

Le worker publie d’abord la cellule jouable. Il réutilise ensuite les contours et les altitudes en mémoire pour construire jusqu’à neuf secteurs proches, avant la fin des détails de rue. Un secteur provisoire ne bloque pas la demande de sa version complète. Le remplacement attend la compilation et un échec conserve la géométrie précédente. Sur la 5ᵉ Avenue, le premier relevé après la prise de contrôle passe de zéro à 9 secteurs avec bâtiments. Auparavant, le premier arrivait après 550 ms. Le brouillard et le mobilier évoluent encore pendant les premières secondes. Les dix contrôles en ligne relèvent entre 8 et 9 secteurs chacun.

Pour les façades lointaines, le moteur conserve les baies, les teintes et l’éclairage simulé sur une même géométrie. Un contrôle de recouvrement élimine certaines enveloppes génériques presque entièrement doublées par des volumes plus précis. Il est limité au décor distant. Les collisions, les entrées et les identifiants de sauvegarde restent inchangés. Les murs proches remplissent le tampon de profondeur en premier. Les objets derrière les murs sont ainsi masqués, mais le moteur soumet encore leurs géométries au GPU.

Quatre circuits simulés alternent par carré géographique de niveau 17. Deux pannes de 78 secondes surviennent chaque nuit, en décalé, à des moments déterminés par la graine et le cycle. L’état est recalculé à la reprise. La coupure atténue les éclairages locaux, les reflets et les ombres. À pied, le joueur est moins visible pour les zombies endormis. Le bruit, les éclairs et une poursuite en cours restent dangereux.

Nouvelle série en cache, même protocole que les deux sprints précédents. La référence est ici le démonstrateur avec les premiers ajouts d’immersion, juste avant le travail sur l’horizon et les pannes locales.

| Parcours | Démarrage | Images/s | Intervalle p95 | GPU médian | Intervalles > 50 ms |
|---|---:|---:|---:|---:|---:|
| 5ᵉ Avenue | 5,22 s → 5,32 s | 60,0 → 59,8 | 16,7 ms → 16,8 ms | 8,40 ms → 7,50 ms | 0 → 2 |
| Est 22ᵉ Rue | 4,62 s → 4,69 s | 59,9 → 59,8 | 16,8 ms → 16,7 ms | 8,64 ms → 8,83 ms | 1 → 1 |

Pour exiger des bâtiments lointains dès la première image jouable sur les dix positions, lancer depuis `v2` la commande suivante.

```sh
uv run --with playwright python tests/browser/flatiron_benchmark.py --require-skyline --demo --case road --grid
```

## Contrôle après les derniers ajustements

Les deux sprints ont été répétés après les ajustements de mobilier, de sélection des volumes distants et de placement initial. Même machine, même définition et données géographiques en cache.

- 5ᵉ Avenue • 295 m, 7 changements de cellule, 59,9 images/s, p95 de 16,8 ms, aucun intervalle au-dessus de 50 ms et prise de contrôle en 5,59 s.
- Est 22ᵉ Rue • 299 m, 7 changements de cellule, 59,9 images/s, p95 de 16,8 ms, un intervalle au-dessus de 50 ms et prise de contrôle en 5,26 s.
