# Génération des toitures de Zerana V2

La toiture suit les volumes du bâtiment. Pour chaque volume, le générateur estime la forme, la hauteur à l’égout, la montée jusqu’au faîtage et la direction de la pente. Les relevés influent sur ces paramètres selon leur résolution et la qualité du rattachement à l’emprise.

## 1. Rattacher les observations à la bonne emprise

- Assembler les fragments d’emprise avant de calculer la forme. Conserver les volumes distincts renseignés par la source et les parties surélevées. Utiliser les contours bâtis et leurs recouvrements pour rattacher le relevé au bâtiment.
- Donner la priorité aux paramètres de toiture explicitement renseignés et aux profils de toiture déjà mesurés. Une forme renseignée, par exemple un toit à deux pans, peut encore recevoir une direction et une hauteur de toit tirées du LiDAR si ces valeurs manquent. Un rattachement ambigu laisse la géométrie au mode estimé.
- Exploiter les points classés bâtiment ou la grille de hauteurs dérivée du LiDAR. Comparer le niveau de la couverture au terrain pour estimer les hauteurs relatives. Les cours ouvertes et les points étrangers à l’emprise sont exclus du calcul. Les arbres, cheminées et lucarnes peuvent laisser des valeurs aberrantes à filtrer. [Documentation du LiDAR HD de l’IGN](https://geoservices.ign.fr/lidarhd)

## 2. Déterminer les volumes et la direction

- Tester une couverture unique, puis les séparations plausibles aux angles rentrants de l’emprise. Si elles échouent, chercher des ruptures de hauteur le long des axes des murs, y compris entre deux sommets cartographiés. Une emprise compacte peut aussi contenir une couverture basse et un toit à pans. Dans ce cas, exiger une rupture locale et une couverture basse dont les cotes sont stables. Une séparation demande un meilleur ajustement au relevé.
- Quand le relevé distingue un socle bas et un étage en retrait, tester une limite droite et, pour une emprise complexe, une limite à deux segments. La seconde doit mieux retrouver les zones observées et suivre les axes dominants. Le même contour d’étage sert au toit, aux façades, au plancher haut et aux collisions.
- Quand le nombre d’étages manque, une rupture nette entre deux égouts peut établir un étage sur un seul corps. Il faut que le volume haut permette un niveau jouable complet et que le toit du volume bas s’arrête sous son égout. Le toit bas est ensuite ajusté à ses propres mesures, avec une séparation supplémentaire si ces mesures le justifient.
- Regrouper les murs presque parallèles et les pondérer par leur longueur cumulée. Tester les pentes associées à ces axes sur les points mesurés. Un faîtage suit généralement la longueur du volume qu’il couvre. Pour un appentis, comparer les deux sens de pente. Le champ `roofDirectionDegrees` décrit la direction de descente. Le faîtage d’un toit à deux pans est perpendiculaire à cette direction. [Convention des toitures OpenStreetMap](https://wiki.openstreetmap.org/wiki/Simple_3D_Buildings)
- Ajuster les profils compatibles, notamment toit plat, deux pans, croupe et appentis. Pondérer les écarts extrêmes pour qu’un pic isolé ne dicte ni le faîtage ni la pente. Pour un appentis peu incliné, exiger des mesures hautes et basses et une erreur nettement inférieure à celle du toit plat. Sur une aile basse d’un bâtiment de plain-pied, la hauteur d’égout peut descendre jusqu’au dégagement minimal nécessaire au niveau jouable.
- Réestimer la hauteur des murs quand le LiDAR observe les deux versants et que les cotes ajustées expliquent nettement mieux le toit. Si les deux égouts d’un bâtiment composé sont plus hauts que les murs estimés, prendre le plus bas des deux comme haut des façades communes. Lors de la préparation du catalogue, tester un faîtage décentré avant de valider une forte monopente.
- Sans données de pente, employer les axes de l’emprise pour les volumes réguliers. Pour les emprises ambiguës, conserver la variante simple du profil local. L’orientation de la voie peut servir de comparaison visuelle.

## 3. Construire et vérifier les raccords

- Découper les versants à l’aplomb des murs et produire une seule couverture par volume. Sur leur jonction, calculer les deux profils de hauteur à partir des mêmes points. Si les profils diffèrent, fermer la portion de mur exposée et subdiviser le raccord là où les profils se croisent.
- Employer les mêmes plans de toiture près du joueur et dans le décor distant. Le décor peut simplifier une couverture quand il atteint son budget de géométrie. Le terrain, les seuils et les planchers conservent leur position de référence.
- Vérifier la direction de la pente, les altitudes d’égout et de faîtage et l’absence de fuite entre les faces. Tester une longère avec appentis, deux ailes perpendiculaires et un socle bas surmonté de plusieurs corps. Vérifier également l’ouverture et le franchissement des portes après une modification de la hauteur des murs.

## Mise en service

Le calcul des ailes d’une même emprise prend en charge une séparation en deux volumes mesurés. Lorsqu’un seul corps possède un étage, le volume bas peut être scindé à son tour. Pour les ensembles plus complexes, le générateur s’appuie sur les parties décrites dans les données. À Semoy, la longère combine un toit principal à deux pans et un appentis qui descend vers la rue. Sur la place François-Mitterrand, le retrait de l’étage de la boulangerie suit le retour de la terrasse basse. Près de la bibliothèque, le plain-pied porte son propre faîtage et la couverture arrière reste plate. Le plancher de l’étage se limite au corps haut voisin. Les lucarnes et cheminées demandent des observations et des règles de placement propres.

Le diagnostic `window.__ZERANA_ROOF_DEBUG__(id)` indique la forme, l’origine du choix, la direction de la pente, le sommet et les cotes des ailes pour les bâtiments chargés. [Ajustement des toits](../../v2/src/generation/buildings/roof.ts) · [Ailes et appentis](../../v2/src/generation/buildings/roof-wings.ts) · [Maillage des raccords](../../v2/demo/buildings/roof-planes.mjs)
