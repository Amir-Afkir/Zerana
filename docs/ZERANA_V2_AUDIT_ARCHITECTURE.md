# Zerana V2 — Audit du moteur urbain

Référence mesurée sur la version publique `3b36808`, avant les changements décrits ici. Les lieux servent d’échantillons du moteur mondial. Les captures et les mesures utilisent des sauvegardes identiques pour pouvoir rejouer les vues.

## Données cartographiques observées

| Échantillon | Tuiles vectorielles distinctes | Entités bâties | Hauteur positive | Parties de bâtiment | Entités avec `min_height` > 1,50 m |
| --- | ---: | ---: | ---: | ---: | ---: |
| Semoy | 12 | 2 077 | 2 077 | 0 | 0 |
| Orléans | 16 | 6 872 | 6 872 | 47 | 8 |
| Paris | 16 | 4 873 | 4 873 | 724 | 229 |
| Tétouan | 16 | 2 848 | 2 848 | 0 | 0 |
| Tokyo | 12 | 7 567 | 7 567 | 0 | 0 |
| New York | 12 | 5 388 | 5 388 | 2 704 | 438 |
| Rural (Ille-et-Vilaine) | 16 | 397 | 397 | 0 | 0 |
| Industrie (Lyon sud) | 12 | 867 | 867 | 35 | 30 |
| Montagne (Chamonix) | 12 | 2 270 | 2 270 | 6 | 0 |
| Buenos Aires | 12 | 9 629 | 9 629 | 7 | 0 |
| Le Cap | 16 | 5 018 | 5 018 | 64 | 8 |

Les comptes portent sur les entrées de la couche `building` des tuiles reçues à la reprise et pendant la marche. Les marges des tuiles peuvent contenir plusieurs exemplaires d’une même empreinte. Une partie est identifiée par le champ `building_id` ou le type `building:part`. Dans ces tuiles, la couverture de `height` est complète mais la précision de la hauteur varie. Le fournisseur documente un arrondi au mètre et des hauteurs dérivées des étages ou estimées. Aucun de ces enregistrements ne contient de champ d’entrée, de nombre d’étages, de matériau ou de forme de toit. Les étiquettes d’adresse et de lieux sont des indices d’usage ou de façade. Elles ne localisent pas avec certitude une porte. [Spécification Mapbox Streets v8](https://docs.mapbox.com/data/tilesets/reference/mapbox-streets-v8/#building)

Les chargements observés comprennent 10 à 13 tuiles Terrain-RGB et 12 à 16 tuiles Streets selon la vue, avec une requête de métadonnées. Aucune requête satellite n’a été observée sur ces reprises. Terrain-RGB encode l’altitude. Les couvertures de sol sont générées depuis des polygones d’occupation du sol, avec des matériaux de rue projetés à l’échelle métrique. Les relevés régionaux versionnés complètent certaines zones pour les toits, le sol, les structures et la végétation. Leur couverture est distincte de celle du fournisseur mondial. [Spécification Mapbox Terrain-RGB](https://docs.mapbox.com/data/tilesets/reference/mapbox-terrain-rgb-v1/)

## Chaîne de production et écarts

| Système | Fonctionnement constaté | Écart à traiter |
| --- | --- | --- |
| Sources et empreintes | `mapbox-buildings.mjs` décode la couche Streets. L’empreinte vectorielle entière appartient à la cellule de son centre. Des points d’intérêt qualifient certains bâtiments génériques. | La version de référence écartait les pièces dont `min_height` dépasse 1,50 m. Les groupes sont désormais lus via `building_id`. Une hauteur fournie par la carte ne suffit pas à prouver un relevé de terrain. |
| Hauteurs, toits et étages | `generator.ts` choisit l’altitude d’appui puis combine hauteur, niveaux et toit. `roof.ts` et `roof-planes.mjs` résolvent l’orientation et la forme. | Le budget vertical du toit pouvait prendre la place d’un étage connu. Le rendu lointain utilisait tous les étages demandés, même lorsque le rendu proche en retenait moins. Les formes complexes et les volumes superposés restent incomplets. |
| Façades et accessibilité | `building-view.mjs` distingue l’avant, les côtés, l’arrière et les murs mitoyens. Les entrées s’appuient sur les voies et les approches disponibles. Les ouvertures, les paliers et les escaliers partagent le plan de porte. La pièce visitable se prépare à l’approche du seuil. | Une porte est souvent inférée. La qualité dépend du relief au droit du seuil, de la présence des chemins et des parois voisines. Les cours, façades latérales et petites ouvertures sont simplifiées. |
| Architecture régionale | Le générateur utilise les codes administratifs lorsqu’ils sont présents, la typologie et la latitude, puis une palette déterministe. | Une région peut couvrir des morphologies urbaines incompatibles entre elles. Le moteur exploite encore peu la densité, les mitoyennetés et la continuité d’alignement pour donner une identité commune à une rue. |
| PBR | Les surfaces procédurales et les scans mutualisés fournissent couleurs, normales et rugosité. Le vitrage, le bois, les salissures et les joints possèdent déjà des rendus spécialisés. | À l’échelle d’un pâté de maisons, les murs génériques ont souvent la même lecture. Les répétitions et le choix de finitions restent visibles même lorsque le grain est détaillé. Les crédits et licences des assets existants figurent dans `v2/demo/assets/streets/SOURCES.md`. |
| Voirie et mobilier | La géométrie des voies vient du réseau vectoriel et porte marquages, traversées, raccords et trottoirs selon les indices disponibles. Le mobilier combine objets cartographiés et placements inférés. Les modèles proches sont mutualisés. | Plusieurs vues urbaines présentent une bande de gazon uniforme entre chaussée et bâtiment. Mesurer la présence de surfaces et d’accès avant de déduire un trottoir, une zone de service, un porche ou un petit jardin. |
| Végétation | Les classes de sol et les arbres cartographiés alimentent les peuplements. Les arbres utilisent des niveaux de détail et les plantes du sol sont instanciées et filtrées par distance. | Les relevés fins n’ont pas la même couverture que les empreintes. Le passage entre un jardin, une parcelle minérale et une bande plantée doit davantage suivre le contexte urbain. |
| Lumière et ambiance | `district-atmosphere.mjs` pilote lumière directionnelle, ciel, brume, ombres de proximité et cycle jour/nuit. Les surfaces humides et l’eau ont des reflets spécialisés. | Les captures de référence montrent des espaces trop uniformes dans les tissus denses. Évaluer les ombres, la patine et le mobilier au niveau de la rue avant de changer la brume ou l’exposition. |
| Streaming | Workers pour les paquets proches et le décor de fond, caches LRU bornés, IndexedDB pour les paquets synthétiques seulement, préchargement directionnel et admission par étapes. Le décor de fond est masqué par les zones détaillées prêtes. | Une couverture continue de 25 cellules n’exclut pas les longues images. À Semoy et Paris, certaines images dépassent 800 ms pendant la marche de référence. Attribuer ces pics avant de fixer un budget supplémentaire pour les façades. |

## Performances de référence

Chromium sans interface sur MacBook Air M1, fenêtre 1 240 × 750, contexte neuf par lieu. Le temps de reprise va de l’action « Continuer » jusqu’à l’état jouable. Le p95 est le 95e centile du temps entre deux images. La mesure fixe dure 3 s, la marche 9,5 s en ligne droite. Un faible déplacement peut indiquer un obstacle au bout de la trajectoire, donc ce test ne suffit pas à valider un itinéraire complet. Les 25 cellules sont restées affichées lors de chaque marche et ces reprises se sont terminées sans erreur de page ou de rendu Three.js.

| Échantillon | Reprise (s) | P95 fixe (ms) | P95 marche (ms) | Plus longue image en marche (ms) | Distance (m) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Semoy | 9,50 | 16,8 | 66,6 | 833,3 | 20,30 |
| Orléans | 11,19 | 16,7 | 16,8 | 33,4 | 35,05 |
| Paris | 14,27 | 16,7 | 16,8 | 816,6 | 32,90 |
| Tétouan | 6,47 | 16,8 | 33,3 | 83,4 | 19,55 |
| Tokyo | 6,61 | 16,8 | 16,7 | 16,8 | 7,48 |
| New York | 8,59 | 16,7 | 16,8 | 133,4 | 20,01 |
| Rural | 4,25 | 16,8 | 16,8 | 16,8 | 38,06 |
| Industrie | 7,40 | 16,7 | 16,7 | 16,8 | 38,22 |
| Montagne | 9,08 | 16,7 | 33,3 | 116,7 | 24,59 |
| Buenos Aires | 6,06 | 16,7 | 16,8 | 16,8 | 1,99 |
| Le Cap | 9,28 | 16,7 | 16,8 | 50,0 | 3,54 |

## Fondations mises en œuvre

Le plan vertical des façades passe par `storeys.ts`. La hauteur disponible sous un toit détermine quelles rangées peuvent exister. Une pente inventée utilise l’espace restant une fois réservés les étages renseignés, lorsque la hauteur totale le permet. Une hauteur de toit fournie est prioritaire. Les intérieurs et le rendu proche réutilisent les mêmes paliers.

Les bâtiments à distance reçoivent leurs ouvertures sur les murs orientés vers les rues accessibles, partout où le réseau vectoriel le permet. La hauteur du rez-de-chaussée et le nombre de rangées suivent le même plan qu’à proximité. Les coordonnées des fenêtres utilisent six octets par sommet au lieu de douze. Ce calcul garde une seule surface par mur, sans géométrie ni texture supplémentaire pour les ouvertures. Un index de voisinage borné évite de comparer toutes les rues à tous les murs.

À Tokyo et New York, les douze secteurs de décor livrés lors des reprises locales contiennent ce plan de fenêtres. Leur poids total passe respectivement de 10,33 à 9,50 Mo et de 10,26 à 9,39 Mo entre les versions à coordonnées 32 et 16 bits. Le même nombre de bâtiments, de portes, de cellules visibles et de requêtes cartographiques a été observé pour les vues comparées. Les mesures de cadence au cours des essais alternés varient entre les reprises. Elles ne suffisent pas à établir un gain de fréquence sur l’ensemble des appareils.

## Volumes superposés

Les dimensions des parties sont définies par `min_height` pour la face inférieure et `height` pour leur sommet. Le moteur relie les parties à leur parent via `building_id` lorsqu’il est présent. Il réutilise alors les informations de type et de matériau qui manquent à la partie. Les volumes partageant un parent complet utilisent un même repère altimétrique. Sur les parties qui touchent le sol, le repère ajuste la hauteur haute et le seuil reste appuyé sur son terrain local.

Les contours qui dépassent le budget sont réduits uniquement si la simplification conserve leurs limites, l’orientation et les cours intérieures, avec une tolérance maximale de 0,72 m. La cellule propriétaire et l’identifiant reposent sur l’empreinte source. Les parties suspendues sont fermées par dessous et le plan de ce plafond fournit les triangles de collision. Les façades ne reçoivent pas de porte suspendue. Plusieurs étages peuvent traverser une voie ou un plan d’eau lorsque la source indique cette superposition.

Pour limiter le coût, les pièces hautes utilisent le rendu de fenêtres simplifié. Les pièces suspendues les plus basses ont un budget de géométrie dédié. Les contours dont la simplification ne respecte pas le budget sont encore écartés. Les relevés qui ne permettent pas de relier une pièce à un parent complet utilisent le relief local.

Sur les vues comparées, le rendu proche comporte deux pièces suspendues autour de l’Hôtel de Ville, deux au-dessus du passage parisien et 33 dans la vue de Manhattan. Le décor lointain du secteur industriel lyonnais en reçoit également. Lors des quatre marches instrumentées, les 25 cellules sont restées affichées. Le p95 est de 33,4 ms sur la machine de test avant et après. Les tests de mouvement sous le passage retrouvent le plafond dans la nouvelle version tout en permettant de continuer au sol.

L’examen des identifiants confirme que les deux portes procédurales perdues dans la vue du passage appartenaient à des pièces d’un édifice religieux. Une pièce est désormais reconnue comme mitoyenne sur tout son contour. L’autre garde le même seuil et la même façade de référence, avec les règles d’accès d’un bâtiment public. Les entrées cartographiées restent un axe de travail pour résoudre les accès de ces ensembles avec de meilleures données.

## Tours et lignes de toit

L’échantillon de tuiles de Manhattan comprend neuf volumes au-dessus de l’ancienne limite de 350 m. La partie qui forme le sommet de l’Empire State Building commence à 330 m et culmine à 443,2 m dans la source. Le moteur accepte désormais des hauteurs jusqu’à 1 024 m et peut encoder jusqu’à 480 rangées. Un volume très fin, déjà surélevé et dépourvu de nombre d’étages dans la source, peut garder l’aspect plein d’une flèche.

La composition des entrées au niveau de la rue est indépendante de la grille des étages supérieurs. Un mur mitoyen retrouve des fenêtres à partir du premier étage entièrement dégagé au-dessus d’un voisin dont la hauteur est connue. La façade lointaine conserve aussi le rythme des fenêtres sur les faces latérales. Les coordonnées restent sur six octets par sommet, près comme loin, et les étages supérieurs détaillent leurs fenêtres sans ajouter de géométrie par rangée.

Les quatre parcours appariés à Manhattan et Tokyo affichent 25 cellules et un temps de trame au 95e centile de 33,4 ms dans les deux versions de l’essai. Un ralentissement ponctuel dans la première capture autour du Chrysler Building ne s’est pas reproduit lors du même parcours instrumenté.

## Toits composés mesurés

Le levé IGN autour de la boulangerie de Semoy regroupe environ 879 m² dans un contour, qui enveloppe plusieurs volumes Mapbox. Les hauteurs LiDAR classées bâtiment varient de près de 7 m entre les parties basses et hautes à l’intérieur de l’empreinte de la boulangerie. Un toit à deux versants ajusté à l’ensemble ne rendait pas compte de ces écarts.

Les catalogues de Semoy et Combleux conservent les hauteurs classées bâtiment sur les contours pour lesquels l’ajustement initial n’a pas trouvé de toit simple. Une seule grille de relevé peut renseigner plusieurs emprises lorsque le recouvrement est suffisant et que le rattachement est clair. Les échantillons guident le choix entre toit plat, monopente, deux pans et croupe. Les variantes sont ajustées aux directions des murs extérieurs, avec une influence limitée pour les points isolés et une préférence tenant compte de l’usage du bâtiment. La forme, la hauteur et l’orientation explicitement renseignées gardent la priorité. [Attributs de toiture OpenStreetMap](https://wiki.openstreetmap.org/wiki/Key:roof:shape)

Les deux distances de rendu reçoivent la forme, l’orientation et la hauteur retenues. Les mêmes plans sont découpés sur le contour réel, y compris les cours. Les échantillons restent dans le catalogue régional et leur taille est comptée dans le budget des tuiles. Les paquets de bâtiments transmettent les paramètres nécessaires au rendu.

## Orientation des toits et volumes distincts

1. La forme, l’orientation, la pente et les hauteurs documentées guident la reconstruction. Une hauteur de toiture explicite prime sur la montée calculée à partir d’un angle.
2. Si le LiDAR est disponible, le générateur compare les hauteurs aux formes compatibles avec les axes des murs. Il recherche des volumes distincts lorsqu’il dispose d’un contour et d’indices altimétriques suffisants. Le type du bâtiment détermine quelles formes essayer.
3. En l’absence de levé exploitable, une emprise compacte fournit ses axes. Les entrepôts et ateliers bas explicitement identifiés peuvent recevoir une monopente peu profonde. Le type de construction et les pratiques régionales guident l’estimation. La proximité d’une route aide à placer les entrées.

À Semoy, la carte identifie l’église et le relevé classé bâtiment permet de suivre le faîtage de la nef et de repérer une concentration de hauteurs de 14,6 à 22,4 m dans la grille. Le générateur ajuste la nef sur l’axe des longs murs, puis inscrit un clocher dans l’emprise à proximité de cette concentration. La flèche est une approximation géométrique fondée sur le relevé. Le voisinage compte encore des emprises agrégées dont la toiture et les façades sont estimées. [Description du LiDAR HD de l’IGN](https://geoservices.ign.fr/sites/default/files/2025-03/DC_LiDAR_HD_1-0.pdf)

Le moteur prend en charge les demi-croupes, les toits à pente brisée ou dissymétrique, les toits papillon, les sheds à redents et les toits en berceau lorsque la forme est renseignée. Les sheds ferment les changements de niveau de part et d’autre des cours.

## Deux toitures sur une même emprise

Sur les emprises concaves, le moteur prolonge les murs des angles rentrants et cherche une coupe qui laisse deux ailes suffisamment grandes. Les hauteurs LiDAR doivent couvrir les deux parties et l’ajustement doit améliorer celui d’une toiture unique. Chaque aile peut avoir son orientation, sa pente et son égout. Le contrôle porte sur les emprises renseignées à Semoy et à Combleux, avec un test géométrique supplémentaire pour les plans en L.

Les deux distances de rendu réutilisent les mêmes coupes et les mêmes profils. À leur jonction, seuls les écarts de hauteur effectivement exposés reçoivent un mur de raccord. Les planchers, le contour extérieur au niveau du sol et les positions des portes gardent leurs données. Le relief de référence et le transfert des grilles LiDAR restent identiques. Les noues inclinées d’ailes qui s’interpénètrent et les ensembles de plus de deux toitures demandent encore une géométrie dédiée.

## Ailes basses et retraits d’étage

Sur l’empreinte de la boulangerie de Semoy, 46,5 % des 932 points classés bâtiment se trouvent sous 4,5 m. Le bord ouest contient la plus forte proportion de points bas. Les murs côté place portant la vitrine se trouvent dans le volume plus haut.

Lorsque les hauteurs mesurées séparent deux zones suffisamment étendues, le générateur ajuste une ligne de retrait entre deux points de l’empreinte. Les deux positions se mesurent le long des arêtes d’origine et sont reprises par le rendu proche, le décor distant et les collisions. Le volume bas reçoit un toit au niveau du premier plancher. La forme du toit haut est ajustée aux mesures présentes sur son propre contour. Les formes qui exigent un retrait plus complexe utilisent encore une hauteur de façade commune.

Le rez-de-chaussée reprend tout le contour et dessert les accès existants. La cage d’escalier, les planchers supérieurs et le mur du retrait suivent le volume haut. À la reprise, une ancienne position enregistrée au-dessus de l’aile basse est recherchée au rez-de-chaussée dans la même pièce. Une position encore valide à l’étage reste prioritaire.

## Temps de génération des bâtiments proches

Le générateur limite la recherche de voisins à la portée maximale d’un bâtiment dont le centre appartient à la cellule, augmentée du dégagement nécessaire à ses entrées. Cette marge conserve les murs mitoyens et les approches qui traversent plusieurs cellules. Les bâtiments suspendus sautent la recherche au sol. Le coût mémoire des bâtiments retenus est cumulé à mesure que le paquet est rempli.

Un essai local sur 150 cellules a rejoué les empreintes des tuiles réellement reçues, avec un relief de test fixe. Les paquets de bâtiments sont identiques avant et après à Manhattan, Tokyo, Paris et Semoy. Sur les six secteurs, la durée médiane des lots de génération diminue de 51 à 60 %. Cette mesure porte sur le calcul des bâtiments du décor proche.

## Coût des collisions pendant la marche

Le profil du parcours de Tokyo sur `78c079b` concentre le coût des trames longues dans les calculs de contact entre la capsule du joueur et les triangles, notamment pendant le franchissement des marches. Le solveur réutilise maintenant les arêtes d’une face et la direction de la capsule tant que le calcul les conserve. La distance entre leurs volumes englobants fournit une borne inférieure. Une face dont cette borne dépasse la portée possible du déplacement courant ne peut pas raccourcir l’avance calculée. Les rayons qui vérifient l’appui du joueur gardent leur tolérance aux arêtes communes.

Le banc de comparaison retrouve les mêmes résultats sur 23 995 calculs de géométrie valides, cinq entrées dégénérées rejetées et 1 200 déplacements. Sur un maillage dense de rue et de trottoir avec un mur, la durée médiane d’un lot de 240 déplacements passe de 485 à 170 ms. Cette mesure isole le solveur de collision.

Au même départ à Tokyo, deux marches instrumentées de 18 s ont affiché 25 cellules et gardé le joueur au sol. Dans cet essai, le p95 passe de 50 à 33,3 ms, le p99 de 250 à 66,7 ms et la trame la plus longue de 400 à 100 ms. La distance parcourue passe de 52 à 67 m. Les 40 cellules communes produisent les mêmes données de bâtiments.

## Forme du quartier et finitions

L’analyse de 152 tuiles déjà téléchargées montre que la couverture des usages varie fortement. Les emprises industrielles et commerciales sont présentes dans les secteurs étudiés. Les types des bâtiments restent souvent génériques à Tokyo et Tétouan. Les exports de la couche des bâtiments n’offrent qu’une marge de 33 unités MVT autour du cœur de la tuile. Cette marge représente environ trois à cinq mètres dans ces échantillons.

Le contexte est calculé dans la tuile propriétaire à partir de la surface au sol, des gabarits bas et hauts, de la longueur des rues et de l’occupation des sols. Les statistiques agrégées sont interpolées à partir de mailles d’environ 48 m. Un bâtiment industriel renseigné ou un gabarit compatible au sein d’une emprise industrielle peut recevoir un bardage. Les îlots serrés reprennent des travées plus rapprochées aux étages et les maisons plus espacées utilisent des finitions plus claires. Le modelé des pierres de taille en maçonnerie dense réutilise la texture fine existante et des joints à l’échelle métrique.

La façade et le décor de fond reprennent le même contexte de la source. Une palette interpolée dans le repère mondial corrèle les teintes des bâtiments voisins. Les finitions renseignées passent avant les déductions. Le gabarit, le plan du rez-de-chaussée, la position des seuils et les matériaux explicitement renseignés conservent leurs données d’origine. La classification s’appuie sur les observations disponibles dans chaque tuile. La transition des teintes est continue au sein d’une même catégorie.

Les 152 tuiles ont gardé les mêmes empreintes, hauteurs, identifiants et autres propriétés de source. Parmi les bâtiments décodés sur ces échantillons, 3 567 à Paris, 1 467 à Tétouan et 5 937 à Tokyo sont classés en tissu compact. Semoy compte 1 303 bâtiments de contexte résidentiel et Lyon sud 298 de contexte industriel. Le calcul du contexte, isolé sur 80 tuiles, atteint une médiane de 0,86 ms par tuile et un p95 de 4,96 ms sur la machine de test. Il intervient au décodage de la tuile dans le worker, sans requête cartographique ni texture supplémentaire.

## Abords de rue et parkings de surface

La scène de référence à Paris comprend un polygone `parking` dépourvu de revêtement et une voie `service:parking_aisle` à niveau du sol qui le traverse. La voie porte une restriction d’accès. Les zones de Tétouan comprennent des polygones de parc dépourvus de classe de revêtement. Ces deux cas nécessitent de distinguer l’usage du terrain, son matériau et l’accès du joueur.

Les bandes d’accès longent la portion de façade qui recouvre une rue de surface suffisamment parallèle. Elles joignent le bord estimé de la voie, avec une portée maximale de 9 m dans les îlots compacts et de 16 m pour une façade commerciale ou industrielle. Un bâtiment interposé écarte la proposition. Les parkings ambigus peuvent recevoir de l’asphalte si une voie de parking de surface parcourt au moins 6 m à l’intérieur de leur polygone. L’accès indiqué par la carte garde sa valeur.

Le revêtement est peint sur les masques de terrain déjà utilisés de près et de loin. Les surfaces renseignées, les réserves vertes, les zones humides et une marge au droit des berges restent prioritaires. Les textures et la géométrie des collisions sont partagées avec le pipeline existant. Les estimations restent dans leur tuile source, puis se raccordent entre les cellules de rendu de cette tuile.

Au décodage, le calcul des bandes a pris 1,80 ms par tuile en médiane et 14,72 ms au 95e centile sur 108 tuiles enregistrées. Les échantillons comprennent des secteurs denses et des secteurs ruraux. Les séries de 32, 40 et 30 cellules comparables à Paris, Lyon sud et Tétouan conservent les mêmes nombres de texels d’herbe, de bois, de zones humides et d’eau. Les nouveaux revêtements sont éligibles dans les espaces dont la surface était indéterminée.

Les deux mesures appariées en marche sur le parking parisien gardent 25 cellules visibles et donnent un p95 de 66,7 et 66,6 ms. Les résultats à l’arrêt varient entre les prises. Les budgets de surface et de cache de tuiles restent bornés, et les inférences urbaines passent après la couverture cartographiée et l’eau.

## Places et cheminements cartographiés

Dans les 58 tuiles vectorielles des vues appariées de Paris, New York, Orléans, Semoy et Chamonix, la couche de voirie contient des polygones de places piétonnes, de trottoirs et de cheminements. Le décodeur utilise les contours, leurs découpes intérieures et le matériau renseigné. Une place simplement déclarée pavée reçoit des pavés et un trottoir reçoit du béton. Une emprise sans matériau ne peut habiller que le sol peu renseigné. Les cheminements sans matériau, les surfaces déclarées non revêtues et les plateformes, ponts et niveaux souterrains sont écartés. Les 37 tuiles témoins de Tétouan, Tokyo et d'une zone rurale n'ont fourni aucun contour admissible.

Le terrain peint ces surfaces dans sa texture de matériaux existante. Les découpes cartographiées écartent les revêtements estimés. Les jardins et pelouses identifiés, les relevés précis, les berges et l'eau gardent leur priorité. Un cheminement au matériau renseigné peut traverser l'emprise générale d'un parc. Les mêmes contours servent au terrain proche et distant. La lecture réutilise le passage sur la couche de voirie et se limite à 96 contours et 4 096 points par tuile source, dans le budget de mémoire du décor.

Les reprises appariées à hauteur de joueur montrent le nouveau pavage à Paris et New York et un changement de matériau dans les tuiles voisines à Orléans, Semoy et Chamonix. Les cinq reprises conservent 25 cellules visibles et les mêmes effectifs de bâtiments et d'entrées. Chacune garde le même nombre de réponses vectorielles. Les vues de Paris, Semoy et Chamonix où le compteur de rendu est disponible des deux côtés gardent respectivement 107, 172 et 118 appels.

## Façades sur les places piétonnes

Les places de plain-pied portées par la couche de voirie peuvent orienter l'entrée d'un commerce, d'un hall, d'un bureau ou d'un équipement public. Les chemins étroits, les espaces à accès restreint et les sols végétalisés restent des indications de revêtement. Pour retenir une façade, le générateur vérifie plusieurs points au droit des travées, y compris devant le centre. Il respecte les découpes du contour, écarte les murs mitoyens et contrôle le dégagement et le dénivelé du seuil. Une entrée explicite, une allée qui débouche sur la porte et un parvis issu d'un relevé précis restent prioritaires. Les maisons et les immeubles pouvant servir de refuge conservent le repère utilisé par leurs aménagements sauvegardés.

Le décor distant réutilise le test géométrique de la façade. Les fenêtres sont encodées sur les mêmes murs et le décodeur conserve les anneaux du sol déjà disponibles. Le test de proximité vérifie l'enveloppe des contours avant de vérifier l'intérieur du polygone. Les contours utilisés proviennent de la tuile vectorielle qui porte le bâtiment.

La première comparaison sur cinq reprises a repéré des changements de façade à Paris, New York et Chamonix. Le test de passage parisien a trouvé un mur d'un second volume issu de la tuile vectorielle adjacente, exactement au droit de la porte ouverte. Les approches vérifient désormais le passage de part et d'autre du seuil et les contours voisins qui recoupent les abords de la place. Ces contours restent soumis au budget de mémoire de la région. La porte vise la travée proche du centre contrôlé.

Sur les 95 tuiles de l'échantillon urbain, périurbain et rural, la couche de structures contient des points d'entrée marqués `main`, `yes`, `home` ou `staircase`. Un essai de rattachement a retenu 176 des 2 605 points distincts des trois premières catégories à moins de 1,25 m d'un mur extérieur. Il écarte les cas où deux bâtiments sont presque à la même distance. Vingt-cinq bâtiments présentent plusieurs points séparés d'au moins deux mètres et 21 en présentent sur différentes façades.

Le générateur exploite désormais les trois premières catégories directement à partir des tuiles déjà chargées. Une entrée principale cartographiée est prioritaire lorsque son seuil est praticable. Pour un commerce, la façade publique tient compte de l’orientation et du dégagement par rapport à la rue ou à la place. Un second accès peut utiliser un point cartographié sur une autre façade ou, pour un commerce, un cheminement de service distinct. Chaque porte a son propre état d’ouverture et les accès partagent le même intérieur sauvegardé.

À Semoy, le point de la boulangerie indique un commerce au rez-de-chaussée. La rue devant la place François Mitterrand oriente la devanture vitrée et la porte publique, ce qui correspond à la façade visible sur la photo de référence. Un cheminement à l’arrière permet de déduire une porte de service sur l’autre façade. Les tuiles ne contiennent aucun point d’entrée pour ce bâtiment. L’emplacement précis et l’usage réel de cette seconde porte restent à confirmer.

La vitrine suit les pans contigus d’un angle lorsque plusieurs travées font face à une voie publique et que le champ est libre devant elles. La vérification s’arrête quand le mur se retourne, lorsqu’un obstacle coupe l’approche ou à la façade de service. À Semoy, deux pans supplémentaires côté voie principale reçoivent des vitrines.

La boulangerie de Semoy dispose de deux portes clients au niveau des passages piétons d’après le repère fourni par le joueur. Les tuiles représentent ces passages par plusieurs segments qui partagent leurs extrémités. Le moteur regroupe les segments d’un même passage, cherche deux approches distinctes vers des pans publics dégagés et réserve une travée assez large à chaque porte. Les vérifications du sol et des collisions s’appliquent aux trois accès. Les deux portes vitrées et la porte de service estimée desservent la même pièce.

## Marquage des parkings

Les couches examinées donnent des emprises de parking et des voies de circulation internes. Les tuiles étudiées ne contiennent aucun emplacement individuel exploitable. Le moteur déduit des rangées de places de 2,5 × 4,8 m lorsqu’une voie au sol passe dans un parking de surface et laisse le dégagement nécessaire. Les croisements, cheminements, empreintes de bâtiments, îlots et ouvertures d’accès interrompent les rangées. Un parking souterrain ou en gravier reste sans marquage déduit. La déduction s’appuie sur la tuile source, puis les cellules de rendu adjacentes reprennent les mêmes coordonnées métriques.

Le matériau du sol calcule l’usure et la couverture de chaque ligne à partir des données de surface déjà présentes. Il n’y a ni géométrie, ni texture, ni téléchargement supplémentaire. Le transfert s’élève à 32 octets par rangée et au maximum à 192 octets par cellule. Les marquages s’estompent entre 48 et 85 m. Le worker retire le marquage avant les données de terrain existantes lorsque le budget du paquet est atteint. L’inférence écarte les bords qui ne peuvent pas couper une place avant de calculer les intersections exactes.

Les mêmes rangées sont produites avec et sans ce filtrage sur les 156 tuiles archivées. Sur les 40 tuiles qui produisent des rangées, le calcul isolé passe de 1,11 à 0,95 ms en médiane et de 4,31 à 3,88 ms au 95e centile. Ces mesures concernent le calcul du marquage dans le worker.

À Paris, Orléans et Lyon sud, les vues appariées affichent respectivement 108, 119 et 86 appels de dessin dans les deux versions. Chacune garde 25 cellules visibles, 16 réponses de tuiles vectorielles et un temps de trame au 95e centile de 33,4 ms à l’arrêt sur la machine de test. Les cellules comparables gardent les mêmes matériaux du sol. Les captures vérifient la lecture du marquage à hauteur du joueur sur l’asphalte. Le décompte des appels mesure ces scènes et le temps de trame reflète leur cadence sur cette machine.

## Véhicules abandonnés en stationnement

Les vecteurs fournissent des emprises et des allées, sans inventaire des véhicules stationnés. L’occupation est fictive, déterministe et clairsemée. Elle utilise les rangées déjà validées pour le marquage. Chaque véhicule doit tenir dans une seule cellule avec une marge de dégagement. La carrosserie reste sur un revêtement dur. Le plan de pose s’appuie sur les quatre roues et écarte les supports trop irréguliers ainsi que les emprises bâties, les seuils et le mobilier.

Deux silhouettes originales partagent un matériau avec des teintes d’instance. Les roues, les vitrages, les optiques et les traces d’usure sont fabriqués localement. Les groupes de véhicules utilisent une version allégée des roues à distance en conservant la carrosserie. Le budget est de six véhicules par cellule. Le rendu et les volumes de collision sont préparés avec les détails existants de la cellule, sans requête ou fichier de modèle supplémentaire. Une ancienne sauvegarde située à l’intérieur d’un véhicule peut être replacée à côté.

Les scènes de contrôle comptent 12 véhicules dans les cellules visibles à Orléans et 30 dans la zone industrielle lyonnaise. Le petit parking parisien retenu conserve ses places libres dans cette configuration. Le 95e centile du temps de trame est resté à 33,4 ms dans les prises comparées sur la machine de test. L’essai a franchi 28 m dans l’allée lyonnaise avec 25 cellules visibles. À Orléans, le personnage s’arrête devant le véhicule et la reprise depuis son emplacement le replace à côté. Les comptages dépendent du point de vue et des cellules chargées.

## Signalisation des carrefours

Sur 100 tuiles archivées autour de sept secteurs, les cœurs de tuiles contiennent 618 points de feux et 37 points STOP dans la couche routière. Ces points étaient auparavant ignorés par le décodeur des segments. Certains repères désignent le centre d’un carrefour ou une voie. Ils donnent rarement la position exacte du poteau. L’orientation de circulation du segment et le code pays disponible aident à choisir le côté de pose.

Le moteur propose des supports pour les approches documentées et utilise les bords de chaussée du réseau pour les orienter. Les STOP ambigus peuvent être écartés. Les contrôles de placement vérifient la chaussée, l’eau, les bâtiments et les accès. Les feux ont des lentilles teintées et restent éteints dans le décor abandonné. Le Japon reçoit une variante horizontale lorsque son code est fourni. Le modèle et le poteau de collision utilisent le même appui, ajusté au trottoir lorsqu’il existe.

Les repères proviennent des tuiles déjà téléchargées. Le calcul principal est réutilisé à l’échelle de la région source. Les modèles sont produits localement puis regroupés par type, avec un plafond de huit supports par cellule. Le décodage des points est indépendant du graphe routier et du marquage existant des passages piétons.

## Reprise avec des détails en cours de chargement

Un essai contrôlé sur `1aba7b0` a retardé une texture de porte. Le personnage avait un appui et les neuf cellules du quartier d’essai étaient déjà montées. Le contrôle a expiré après 30 s avec les détails encore en préparation. Le bouton de reprise a relancé le monde, changé sa révision de 1 à 2 et remplacé les douze géométries préparées, y compris les trois cellules préchargées.

Quand le joueur a déjà un appui et que le streaming du même monde peut se poursuivre, l’écran de reprise peut attendre jusqu’à 15 s supplémentaires. Il garde le terrain, les collisions et les ressources déjà préparées, y compris si le joueur doit relancer l’attente après cette limite. Le point d’apparition, les détails proches, l’eau et les premiers rendus sont vérifiés avant de dévoiler la scène. Un échec définitif passe par la procédure normale de reconstruction.

En libérant les textures retardées après 35 s sur la version corrigée, le jeu passe automatiquement à la marche. L’écran de jeu est resté masqué jusqu’au contrôle final. La révision du monde, le cycle de streaming et les douze géométries préparées sont conservés.

À Combleux, la reprise près de la rive bloquait sur une cellule alors que les tuiles répondaient. Le calcul du plancher autorisait un retrait d’étage à 2,458 m, tandis que le contrôle des bâtiments exigeait 2,55 m. La génération et le contrôle appliquent maintenant les mêmes minima de hauteur intérieure, de dalle et d’étage supérieur. Le bâtiment mesuré et la cellule sont acceptés par les contrôles de reprise.

## Vitrages et devantures abandonnées

Le relevé des 152 tuiles archivées représente 47 806 entités bâties, marges de tuiles comprises. Aucun attribut des bâtiments ne décrit l’état d’un vitrage. Le jeu applique une dégradation fictive, déterministe par bâtiment, façade et travée. Elle forme des groupes au rez-de-chaussée des façades tournées vers la rue. Une partie des fenêtres reste intacte au sein de chaque groupe. Les planches concernent les commerces et les bâtiments industriels. Les accès restent praticables.

Les vitres détaillées et les fenêtres peintes sur le mur partagent la sélection procédurale. Les anciennes coordonnées de vitrage encodent aussi les fissures, les éclats et les planches. La mise à jour conserve les sommets, les matériaux mutualisés, les ombres des rideaux, les collisions et les budgets de téléchargement. Les éclats atténuent le reflet du vitrage à l’endroit où le verre manque. Les motifs s’estompent avec la distance avant la transition vers les façades lointaines.

Les prises à hauteur de joueur montrent une devanture condamnée à Orléans, des éclats à Semoy et Tétouan, et une fissure à Paris. Les quatre marches appariées gardent 25 cellules visibles et les mêmes effectifs de bâtiments et d’entrées. Le 95e centile du temps entre images reste entre 16,7 et 16,8 ms dans ces parcours sur la machine de test. L’indicateur de rendu donne 144 appels à Tétouan et 132 à Orléans dans les vues appariées. Ces observations portent sur les trajets instrumentés.

## Coulures et enduits

Sur 49 tuiles vectorielles de Semoy, Orléans, Tétouan et Tokyo, les 14 630 entités de la couche des bâtiments décrivent notamment le type, la hauteur et la relation entre volumes. La couche fournit des indices de construction et l’usure est simulée. La descente en zinc et sa coulure partagent la même position. Sous les appuis de fenêtre, l’écoulement descend progressivement sur le panneau qui prolonge chaque ouverture. L’humidité est plus diffuse à la sortie des descentes et au pied des murs. Elle obscurcit les surfaces minérales et change la couleur et la rugosité de l’enduit par plaques.

Les panneaux proches réemploient les deux valeurs de 16 bits déjà allouées aux baies. Les façades simplifiées suivent leur propre grille de fenêtres pour prolonger les traces sous les baies visibles. Le matériau réutilise le grain et les scans déjà en mémoire pendant le rendu de la façade. Les marques s’estompent à mesure que le bâtiment s’éloigne.

## Enseignes des commerces

Les 152 tuiles archivées contiennent 37 954 points de lieux, dont 3 116 restaurants, 1 373 cafés et 308 boulangeries. Les points strictement à l’intérieur de l’empreinte alimentent la catégorie de la devanture. Les cours sont exclues. Une catégorie explicitement renseignée sur un commerce reste prioritaire. Plusieurs catégories différentes sous une même emprise donnent une enseigne générique. Ce relevé a fourni une catégorie à 2 754 des 43 235 empreintes décodées. Sur ces tuiles, 91 rez-de-chaussée ont aussi été reconnus comme commerces grâce aux catégories supplémentaires.

Le lettrage désigne une activité. Les données de pays et de région sélectionnent le français, l’anglais, l’espagnol, l’arabe, le japonais ou le portugais lorsque l’association est connue. Un pictogramme sert de repli dans les autres cas. Une enseigne vieillie réutilise le bandeau ou la retombée du store existant de l’entrée principale. Les 63 inscriptions et pictogrammes partagent une texture générée une fois sur l’appareil, de 432 Kio avant les niveaux de détail. Les sommets, les collisions et les appels de rendu de la façade sont les mêmes. Le lettrage disparaît progressivement dans le décor distant.

Le décodage recherche les commerces dans les cases qui recoupent l’empreinte. Sur le même lot de tuiles, le temps médian de décodage mesuré passe de 7,02 à 7,03 ms et le 95e centile de 28,04 à 27,48 ms. Les quatre trajets comparés à Orléans, Tétouan et Tokyo gardent 25 cellules visibles et les mêmes effectifs de bâtiments et de portes. Le nombre d’appels mesuré reste de 132 à Orléans et 144 à Tétouan sur les vues de rue appariées.

## Paliers, perrons et abris d’entrée

Le dénivelé entre le seuil et le sol détermine le raccord. La génération réserve une profondeur selon l’axe de la chaussée, sa largeur estimée et les obstacles voisins. Dans une rue étroite, le recul s’appuie sur la distance à l’axe quand la largeur par défaut de la chaussée chevauche la façade. Côté rendu, le terrain et le trottoir servent à ajuster le raccord. Une maison reçoit un perron minéral si son seuil est surélevé. Quand la forme du toit, la place sur la façade et le recul le permettent, deux poteaux portent un porche et reposent sur le même palier. Les immeubles et commerces ont un palier plus compact. Les halls et certains équipements publics peuvent recevoir une marquise. Un accès de service surélevé reçoit des marches en béton. Les garages dont le seuil est au niveau de l’accès débouchent directement sur leur allée.

Le seuil reste à la hauteur du plancher intérieur. Les marches visibles sont horizontales. La collision simplifie leur profil sous les pieds du personnage pour franchir les nez de marche sans accrocher. Les côtés et les poteaux restent solides et les poteaux se placent hors de l’ouverture. Si le dénivelé ne laisse pas de place pour le porche, le générateur essaie un perron simple. Les surfaces rejoignent le maillage existant de la cellule avec ses matériaux.

Sur les emprises résidentielles en pente, les entrées déduites passent par le même calcul de palier et de marches que le rendu. Le générateur cherche une travée praticable sur la façade retenue, puis examine les façades accessibles. La chaussée voisine et les volumes bâtis réduisent l’espace disponible. Les emprises déjà téléchargées de l’autre côté d’une bordure de tuile participent au contrôle du dégagement. Faute de passage praticable, la façade reçoit ses ouvertures ordinaires. Les entrées cartographiées et les devantures commerciales conservent leurs propres règles. À Semoy, l’écart d’environ 1,9 m côté rue laisse place à un perron côté cour qui rattrape environ 54 cm.

Quand le pied du perron sort de la cellule qui porte le bâtiment, il est ajusté au terrain résident de la cellule voisine et à sa surface de marche lorsqu'elle est prête. À Chamonix, ce raccord a supprimé un ressaut qui bloquait la montée avant la première marche. Le contrôle a parcouru le perron et la porte dans les deux sens.

## Régularité du streaming

La végétation et le mobilier des cellules en préparation envoient les vrais buffers d’instances à la carte graphique, par groupes de trois maillages au plus. Les maillages partagent une passe hors écran par groupe. Le calcul des collisions et le raccord au terrain se font à l’étape suivante. Une cellule préchargée garde ses groupes masqués jusqu’à la publication du décor. Ses changements d’ombre sont intégrés lorsqu’elle entre dans la fenêtre visible.

Les scripts, styles, modèles, textures et relevés locaux dont le nom contient une empreinte de version utilisent un cache navigateur d’un an sur Vercel. Le point d’entrée et les métadonnées de version conservent leur revalidation. Le nombre de cellules visibles, les distances de rendu, les textures et le flux de données géographiques restent identiques.

Sur un trajet apparié d’environ 82 m à Semoy, 25 cellules restent visibles et les 20 requêtes cartographiques de la session couvrent le départ comme l’arrivée. Dans la comparaison locale, les images de plus de 50 ms passent de 18 à 4 et le 99e centile de 50,1 à 33,4 ms. Les résultats varient selon le chargement à froid et l’activité de la machine. Sur le site public, les six modèles et textures contrôlés sont servis localement par le navigateur lors de leur seconde lecture. Ils déclenchaient six revalidations avant le changement.

Sur 180 m à Semoy, le profil Chromium a isolé le premier dessin des enseignes dans l’image du jeu et des transferts GPU pouvant dépasser 185 ms. La préparation des attributs de terrain, de route et d’eau utilise désormais des objets écartés de la liste de rendu. Leurs shaders sont préparés pour l’écran par l’étape de compilation existante. Les indices restent pris en charge par le premier dessin de Three.js. Le mobilier et la végétation réutilisent directement leurs buffers de placement et de couleur.

Le lettrage est dessiné dans un worker à la première cellule qui en a besoin. La cellule attend l’atlas avant de présenter la devanture. Sur Chromium, les 442 368 octets du masque sont identiques à ceux du canvas d’origine dans les sept variantes de langue ou de pictogramme. Le profil de la version locale ne montre plus l’appel de dessin du lettrage sur le fil principal. Les couches environnement et eau réutilisent les contrôles d’admission, et l’eau chargée indépendamment vérifie toujours ses révisions lors des changements de terrain.

### Placement de la végétation basse

Quand plusieurs points de plantation partagent un texel, le worker détermine leur habitat une fois à partir du couvert et de l’humidité. Les points trop peu probables pour atteindre la densité maximale sont écartés avant le calcul des motifs de végétation. L’exclusion des routes et de l’eau consulte des cases plus fines lorsque leur maillage est dense. La position et le rayon des plants restants sont calculés avec les mêmes tests de contact.

Le banc alterne les deux versions dans le même processus, sur cinq fenêtres de 25 cellules reconstruites avec des données vectorielles enregistrées et un relief de test fixe. À Semoy, la médiane du placement passe de 65 à 45 ms. Elle passe de 25 à 17 ms à Orléans et de 8,5 à 6,5 ms à Converse Street. Les sorties sont identiques octet pour octet. Un cas humide synthétique ajoute 64 788 plants sur la fenêtre de Combleux, avec la même sortie et une médiane qui passe de 224 à 160 ms. Ces mesures isolent le placement de la végétation.

En conduite, les résultats du worker concordent avec le recalcul local sur les cellules détaillées contrôlées. Le p99 des passages appariés reste à 16,8 ms à Semoy et à 33,3 ms à Orléans. Les quatre cadrages fixes gardent les mêmes signatures de toiture et des raccords de terrain concordants.

## Comparaison visuelle de référence

Les chaussées des zones géographiques utilisent un asphalte sec par défaut. Le matériau garde le grain, les reprises d’enrobé et les variations d’usure. Le ciel dynamique peut éclairer le sol à toute heure. Les flaques et leur réflexion du ciel restent disponibles dans le quartier synthétique, qui sert à vérifier cet effet en l’absence de météo de jeu.

À Converse Street, les grandes plaques réfléchissantes disparaissent du cadrage fixe. Semoy, Orléans, Converse Street et Tétouan conservent leurs signatures de toiture respectives et chacun des 40 raccords de relief concorde. Le quartier synthétique charge aussi avec son matériau mouillé. [Matériau des chaussées](../v2/demo/render/road-surface-view.mjs)

Les parcours de 125 m à Semoy et 202 m à Orléans gardent respectivement un 99e centile de 16,8 ms et de 33,3 ms, sans attente de terrain. Une image dépasse 50 ms sur chacun des deux parcours après le changement. Les mesures de cadence ne montrent pas d’accélération sur ces essais.

La vidéo de Rockstar montre des plans de l’édition de 2001 à côté du remaster. Pour la comparaison, retenir les plans identifiés comme originaux et des rues de même ordre de largeur, densité et lumière. Évaluer la lecture des entrées, la cohérence des alignements, le rôle des abords et la profondeur lumineuse sur plusieurs segments de marche. Les captures de départ de Zerana montrent déjà du grain et de la géométrie proche, avec un déficit de trottoirs lisibles, d’usages visibles au rez-de-chaussée et de variation à l’échelle d’une rue. La comparaison finale à hauteur de personnage et les trajets prolongés restent à effectuer. [Comparaison vidéo officielle de Rockstar](https://www.youtube.com/watch?v=lEQ4XD8KuUs)

## Continuité des pieds de façade

Chaque mur exposé peut alimenter le côté du tronçon de rue qui lui fait face. Une bande déjà justifiée de part et d’autre d’un intervalle le referme si le vide au pied du mur mesure au plus 1,8 m et si aucun autre bâtiment ne l’occupe. Le calcul déduit les raccords à partir des fragments vectoriels disponibles autour de la tuile. Le résultat est découpé au contour de la tuile avant son utilisation par le terrain. Le masque du sol conserve la priorité des revêtements observés et des réserves cartographiées.

Sur les voies sans trottoir résidentiel par défaut, un segment de bordure et de trottoir peut être monté lorsque la bande couvre la largeur requise entre la chaussée et le mur. Le trottoir cartographié garde la priorité. Les bordures, les abaissés de passages piétons et les surfaces de marche sont produits par le maillage routier existant.

Le banc de démarrage accepte les points de vue fixes de Converse Street et de la place Moulay El Mehdi en plus des points existants. L’option `--screenshots` enregistre le cadrage après le chargement de la fenêtre complète. À Converse Street, le revêtement et la bordure forment un trottoir le long de la façade gauche. Le raccord au coin laisse encore une portion de sol vert au premier plan. Les quatre cadrages ont conservé les signatures des toits visibles entre les deux versions de la voirie. [Repère de la place Moulay El Mehdi](https://fr.maps.me/maps/country-maroc-lmgrb/city-tetouan-ttwn-421432226/)

Le banc de conduite réel utilise une compilation en mode `driving-benchmark` pour embarquer son véhicule et son trajet instrumentés. Il accepte un départ à neuf ou vingt-cinq cellules selon la disponibilité du décor. Sur trois passages avant et trois après à Semoy, puis autant à Orléans, le p99 est de 33,4 ms pour chaque passage. Le test relève zéro image au-delà de 50 ms et zéro attente de support du véhicule pendant ces trajets de 125 et 202 m. Ces mesures concernent les parcours existants et la configuration locale du navigateur. [Banc de conduite](../v2/tests/browser/driving_benchmark.py)

### Portée des contrôles sur les quatre cadrages réels

Sur `8312387`, le banc de démarrage a chargé 25 cellules par site. Les 40 bords de terrain de chaque fenêtre ont des clés identiques de part et d’autre. L’écart maximal entre sommets en coordonnées communes est de 0,0019 mm et l’estimation après transformation en Float32 se situe entre 0,017 et 0,024 mm. Le calcul porte sur les sommets communs du relief. Les quatre cadrages gardent l’autorité altimétrique de prévisualisation. [Cadrages reproductibles](../v2/tests/browser/world_startup_benchmark.py) · [Calcul des écarts](../v2/src/debug/seam-metrics.ts)

| Cadrage | Observation à hauteur de joueur | Vérification encore ouverte |
| --- | --- | --- |
| Converse Street | Le béton atteint le mur du commerce. Au premier plan, le trottoir et sa bordure s’arrêtent sur une surface verte. La référence Street View fournie montre un trottoir minéral qui tourne à l’angle. | Mesurer la longueur interrompue entre les deux branches du trottoir. Identifier l’emprise et le matériau retenus à l’endroit de la coupure. |
| Semoy | Le dallage rejoint le trottoir de la rue. Une bande verte subsiste au pied de la maison et dans l’intervalle entre deux façades. | Examiner l’emprise observée du dallage et du seuil pour établir si la bande correspond à un retrait réel. |
| Orléans | Une zone verte sépare la chaussée des volumes en face du point de départ. Le point fixe couvre le secteur au sud de la gare. | Vérifier les usages du sol et le cheminement de chaque côté sur un cadrage apparié. Le dossier métropolitain date le projet d’aménagement et aide à distinguer le projet de l’état observé. [Dossier de concertation des Mails](https://www.orleans-metropole.fr/fileadmin/orleans-metropole/MEDIA/document/urbanisme/mails/Projet_Transformation_Mails_-_Dossier_concertation_publique.pdf#page=8) |
| Tétouan | La chaussée circulaire encadre un îlot vert. La pelouse et le bassin central figurent sur la référence du site. | Conserver le couvert végétal et vérifier la présence et les dimensions du bassin et des bordures dans une vue d’ensemble. [Office national marocain du tourisme](https://www.visitmorocco.com/sites/default/files/atoms/files/Tetouan%20FR.pdf#page=5) |

Les 88 tests ciblés de voirie, de contact, d’ingénierie routière et de sol urbain réussissent sur la même révision. À Converse Street, le banc réussit malgré la coupure visible. Le test de continuité des bandes couvre les petits intervalles le long du même tronçon. Le raccord entre deux branches d’un carrefour demande son propre contrôle. Quand la source ne décrit pas le revêtement, le relevé doit l’indiquer pour permettre de confirmer l’écart avec la référence. [Tests de contact route-terrain](../v2/tests/road-terrain-contact.test.mjs) · [Tests des raccords de pont](../v2/tests/bridge-surface-contact.test.mjs) · [Tests du sol urbain](../v2/tests/urban-ground.test.mjs)

### Végétation relevée sur la place de Tétouan

Le bassin couvre environ 193 m² en jeu, répartis entre deux cellules à la même cote de prévisualisation. Deux vues depuis la chaussée montrent le plan d’eau et la bordure de terre. La référence du site montre un bassin construit entouré de pelouse et de plantations. [Office national marocain du tourisme](https://www.visitmorocco.com/sites/default/files/atoms/files/Tetouan%20FR.pdf#page=5)

Les points d’arbres OpenStreetMap peuvent alimenter la décoration proche et l’horizon avec leur type botanique cartographié. Le premier extrait contient quinze palmiers autour du bassin. Leurs coordonnées et leur type proviennent du relevé. Leur hauteur et leur rayon sont estimés. Les deux maillages proches partagent la position et l’échelle de chaque arbre. Le décor à distance conserve une silhouette de palmier et reprend la même position. Le relevé est chargé à la demande depuis les fichiers du jeu. [Extrait OpenStreetMap](../v2/demo/regional/catalog/tetouan-osm-trees.json) · [Licence des données](https://www.openstreetmap.org/copyright)

Les cadrages depuis le sud et l’est passent de zéro à quinze arbres proches et montrent leurs ombres. Le fichier du relevé pèse 1 144 octets et se charge une fois par reprise à Tétouan. Les trois autres secteurs comparés ne le demandent pas. Les cadrages de Semoy, Orléans, Converse Street et Tétouan retrouvent les mêmes signatures de toiture et aucun écart de clé sur les 160 raccords de terrain comparés.

### Raccord autour d’une devanture et accès au passage piéton

Quand les deux pans d’une même façade ont chacun une bande revêtue jusqu’à un angle saillant, le moteur comble l’intervalle extérieur si ses bords sont à 6 m au plus. Une emprise bâtie voisine bloque ce raccord. Les reculs plus ouverts et les allées de parking gardent leurs propres règles. Le masque du sol conserve la priorité des revêtements observés et des espaces naturels cartographiés.

Un trottoir cartographié qui débouche sur un passage piéton peut rejoindre le trottoir déduit d’une façade si les deux extrémités se font face à moins de 3,8 m. Le raccord reprend la hauteur des deux trottoirs et abaisse la bordure du côté du passage. La chaussée reste prioritaire dans le découpage des surfaces. [Tests du raccord piéton](../v2/tests/road-surface.test.mjs)

Le relevé des emprises générées à Converse Street retrouve 20 points couverts sur 20 le long de la jonction d’environ 3 m, contre zéro avant le changement. Les points sont tous hors de la chaussée générée. Les quatre cadrages réels gardent le même relevé des toits affichés et les 40 raccords de terrain concordent à chaque départ.

Sur les essais de conduite appariés, les parcours de 125 m à Semoy et de 202 m à Orléans ont un p99 de 16,8 ms avant et après. Les quatre passages relèvent zéro image de plus de 50 ms et zéro attente de terrain. Les résultats portent sur ces deux trajets et la configuration locale du navigateur.

## Devantures de commerce et rues latérales

Un commerce d’angle peut prolonger ses vitrines sur une voie de service sans usage spécialisé lorsque celle-ci longe la façade à moins de 7 m et que plusieurs points de la façade y sont exposés. L’entrée principale garde sa priorité. Les accès identifiés, les voies signalées comme restreintes et les murs mitoyens conservent leurs propres règles. Le revêtement inféré entre les murs et la chaussée utilise le béton en Californie. Les revêtements observés restent prioritaires.

Les vitrines réutilisent le maillage de façade. Elles ont un vitrage en retrait, une imposte, des montants et un appui. Les commerces californiens de faible hauteur mesurée peuvent recevoir un rez-de-chaussée haut et une finition de brique en l’absence de données plus précises. Les hauteurs totales, matériaux renseignés et nombres d’étages renseignés restent prioritaires.

La vue de Converse Street recense 75 vitrines détaillées dans les 25 cellules chargées, dont des vitrines sur le côté du commerce d’angle. Les signatures des toitures visibles concordent entre les deux versions à Converse Street, Semoy, Orléans et Tétouan.

## Façades et mitoyenneté des volumes

Dans la vue du secteur gare à Orléans, des façades tournées vers la rue apparaissaient aveugles alors que les 25 cellules du décor détaillé étaient prêtes. Dans la source vectorielle, une emprise du centre commercial mesure environ 247 m dans sa plus grande dimension. Elle dépasse le gabarit de 192 m du générateur de bâtiments et englobait plusieurs volumes détaillés. Le dossier métropolitain décrit le secteur comme un ensemble de commerces, de logements et d’infrastructures de transport. [Description de l’état initial](https://www.orleans-metropole.fr/fileadmin/orleans-metropole/MEDIA/document/urbanisme/mails/enquete-publique-dossier/Piece_9_-_Notice_du_projet_d_amenagement.pdf#page=44)

Le générateur applique les mêmes limites d’emprise à un volume bâti et à un voisin candidat à la mitoyenneté. Au-dessus d’un voisin plus bas de hauteur connue, les étages entièrement dégagés peuvent recevoir leurs ouvertures. Le profil de toit et les hauteurs de source restent les données de référence. L’emprise générale du centre commercial dépasse toujours les limites de génération du volume principal.

Sur une fenêtre de 25 cellules rejouée avec les tuiles sources d’Orléans et un relief de test fixe, les deux versions génèrent 110 bâtiments. Le nombre de murs entièrement mitoyens passe de 388 à 272 et celui des murs partiellement mitoyens de 3 à 85. La médiane de génération se situe autour de 50 ms pour la fenêtre dans ce test. Les deux valeurs sont mesurées en alternant les versions dans le même processus. [Générateur de bâtiments](../v2/src/generation/buildings/generator.ts) · [Test de mitoyenneté](../v2/tests/buildings.test.mjs)

Les cadrages fixes de Semoy, Orléans, Converse Street et Tétouan conservent leurs signatures de toiture respectives et leurs 40 raccords de terrain concordent. La vue détaillée d’Orléans retrouve le même total de 98 bâtiments. Elle passe de 1 176 à 1 512 travées détaillées dans les 25 cellules chargées.

Les 247 m étaient la dimension d’un fragment. Les quatre tuiles sources adjacentes réunissent une emprise de 199 × 298 m, avec 61 sommets après simplification. Quatre chargements centrés chacun sur une tuile différente retrouvent la même emprise, le même identifiant et la même tuile propriétaire. La fusion d’une grande emprise attend que toutes les tuiles qui la couvrent aient une couche bâtie disponible pour la même version de la source.

L’assemblage rétablit l’enveloppe dans les données géographiques. Dans le rejeu de douze tuiles d’Orléans, la médiane de l’assemblage était d’environ 148 ms pour chaque version. [Assemblage des tuiles de bâtiments](../v2/demo/buildings/building-seams.mjs)

## Grandes emprises et passages publics

Le générateur peut construire une grande emprise complète avec une hauteur cartographique et un volume de toiture simple. Il estime une cote de toit commune à partir des points bas du périmètre, puis découpe les faces aux limites des cellules. Seuls les bords réels de l’enveloppe et les bords des passages créent des murs. Les surfaces visibles et les collisions utilisent les mêmes triangles. Une voie de surface qui traverse l’emprise conserve un couloir ouvert. Les voies de tunnel peuvent ouvrir un passage dans la façade sous la couverture. La largeur et la hauteur des ouvertures restent estimées d’après le type de voie. La géométrie existante des tunnels continue à déterminer leur sol et les raccords aux approches. [Générateur des grandes emprises](../v2/demo/buildings/large-building-shells.mjs)

Sur un toit partagé entre deux cellules, les mesures synthétiques concordent à moins d’un millimètre. Un rayon au niveau d’un véhicule traverse l’ouverture du tunnel et rencontre le mur au-dessus. Le même test vérifie l’ouverture à ciel ouvert d’une voie de surface, la collision des façades latérales et l’absence de mur à la jonction des cellules. Les quatre cadrages géographiques gardent leurs signatures de toiture de proximité et leurs 40 raccords de terrain concordent.

Le budget des tuiles peut supprimer les bâtiments détaillés de tuiles périphériques. Les fragments de bord nécessaires aux grandes emprises sont conservés dans un budget temporaire de 256 Kio. Dans la vue aérienne de Place d’Arc, l’enveloppe se répartit sur 17 cellules et ajoute 586 triangles en collision. Trois tronçons de tunnel restent présents dans la même fenêtre. Les trajectoires souterraines et les finitions du centre commercial demandent encore une validation dédiée.

Les tunnels cartographiés peuvent comporter une bifurcation interne. Si exactement deux extrémités de la composante rejoignent une voie de surface compatible, le générateur retient un tracé entre elles en tenant compte de la longueur et des changements de direction. Les tracés restent sur les segments cartographiés. Les cas à plus de deux débouchés demandent une reconstruction de leur carrefour souterrain. [Générateur de profils routiers](../v2/src/generation/bridges/profiles.ts)

À Place d’Arc, cette règle ajoute le passage Copernic sur environ 100 m entre ses deux portails. Les sondes du moteur physique sur le passage relèvent une baisse de 0,47 à 2,80 m par rapport à la surface précédente aux points comparés. La vérification des quatre cadrages retrouve les mêmes signatures de toiture et aucun écart sur les 160 raccords de terrain comparés. Sur les parcours distincts en surface de 125 m à Semoy et de 202 m à Orléans, le 99e centile est de 16,8 ms et le véhicule n’attend jamais le terrain sur ces deux essais.

Le contact entre le terrain et la chaussée est calculé avec un débord de 22 cm aux bords des cellules pour les routes encaissées. Le calcul couvre ainsi la petite différence entre le bord géographique de la chaussée et le bord du maillage de terrain. Le maillage routier reste découpé à la limite exacte de la cellule. À Copernic, le véhicule traverse les deux portails dans les deux sens et parcourt environ 118 m avec les approches, sans attente du terrain. Avant ce changement, une mince paroi de terrain au débouché nord arrêtait la voiture. [Maillage des passages et des raccords](../v2/src/generation/bridges/mesh.ts)

## Géométrie lointaine pendant le passage au décor détaillé

Lorsqu’une cellule détaillée reprend l’affichage des bâtiments, le moteur écarte les triangles du décor lointain entièrement inclus dans un texel couvert. Les triangles à cheval sur un bord gardent le masque déjà utilisé par le shader. La même géométrie lointaine reprend le relais lorsque la cellule est libérée. La copie des indices dispose d’un budget séparé de 768 Kio sur le CPU et réutilise le tampon d’indices GPU.

Les cadrages fixes retirent 2 499 triangles à Semoy, 2 492 à Orléans, 1 283 à Converse Street et 2 823 à Tétouan. Les deux modes produisent la même image pixel pour pixel quand on les compare dans la même scène figée. Les quatre vues conservent les mêmes signatures de toiture et le contrôle de leurs raccords retrouve zéro écart. Dans un essai synthétique de neuf secteurs et 36 594 triangles, le 95e centile du changement de couverture passe de 0,024 à 0,108 ms. Les durées GPU varient entre les passages et le gain de cadence reste à établir.

Les trajets ont validé deux changements de fenêtre sans attente de support à Semoy et à Orléans, avec rotation de la caméra en roulant. Les temps d’image restent irréguliers à Orléans sur la machine de test.

## Parcelles et clôtures résidentielles

L’extrait cadastral de Converse Street fournit 112 polygones distincts après regroupement des géométries identiques. Le centre d’Orléans en fournit 303 et le catalogue existant de Semoy complète la couverture pilote. Les extraits d’Orléans et de Converse Street sont chargés à la demande. Les contours entiers restent disponibles aux limites des cellules, y compris les découpes intérieures. [Cadastre Etalab](https://www.data.gouv.fr/datasets/cadastre) · [DataSF](https://data.sf.gov/d/acdm-wktn)

Un court raccord privé reste dans la parcelle associée à la maison. Les plantations déduites à proximité d’une habitation utilisent aussi cette association. Deux côtés cadastraux communs peuvent recevoir des panneaux de clôture lorsque les usages et les surfaces sont compatibles avec une séparation résidentielle. Les clôtures déduites utilisent le rendu instancié existant et un volume de collision de mêmes dimensions. Les raccords aux chemins, les seuils, les surfaces dures et les séparations déjà représentées interrompent la pose.

Le navigateur a chargé 69 panneaux près du centre de Semoy et 35 dans la vue des jardins. Le test de collision vérifie qu’un panneau arrête le joueur et qu’un chemin qui coupe la clôture reste franchissable. Les reprises de conduite à Semoy et Orléans ont parcouru 125 et 202 m avec rotation de caméra, zéro attente de support et zéro image de plus de 50 ms sur ces essais.
