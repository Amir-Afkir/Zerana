# Zerana · Les rues de Manhattan au ras du sol

12 décembre 2026 · Mesures locales dans le jeu, secteur Flatiron

La 5ᵉ Avenue retrouve **16,79 m de chaussée** au milieu de l’extrait. La bordure côté Flatiron se trouve à environ 10,5 m de l’axe vectoriel et celle d’en face à 6,3 m. Centrer une bande de 16,8 m sur cet axe aurait décalé les deux bords d’environ 2,1 m. Les deux côtés sont donc issus directement des contours.

## Dimensions

Les largeurs de référence proviennent de [NYC Roadbed](https://data.cityofnewyork.us/d/i36f-5ih7) et [NYC Sidewalk](https://data.cityofnewyork.us/d/52n9-sdep), dans la composante principale de [Manhattan](https://data.cityofnewyork.us/d/gthc-hcne). Le périmètre couvre l’île principale et exclut notamment Roosevelt Island. Les [règles de saisie de New York](https://github.com/CityOfNewYork/nyc-planimetrics/blob/master/Capture_Rules.md) distinguent les intersections. La chaussée inclut des espaces de desserte et de stationnement. Les surfaces piétonnes comprennent certains parvis.

| Section | Avant, profil du moteur | Ville à 25 / 50 / 75 % | Maillage à 25 / 50 / 75 % | Surfaces piétonnes au milieu |
|---|---:|---|---|---|
| 5ᵉ Avenue | 6,50 m | 16,9 / 16,8 / 16,7 | 16,87 / 16,79 / 16,71 | 5,04 m côté Flatiron et 6,87 m en face |
| Est 22ᵉ Rue | 3,50 m | 9,0 / 9,1 / 9,2 | 9,06 / 9,12 / 9,17 | 2,69 m au nord et 3,84 m au sud |
| Est 23ᵉ Rue | 6,50 m | 16,6 / 16,6 / 16,7 | 16,59 / 16,61 / 16,67 | plus de 20 m de chaque côté, places incluses |
| Broadway | 3,50 m | 9,7 / 9,2 / 9,1 | 9,65 / 9,15 / 9,11 | 21,94 m côté Flatiron et 9,78 m en face |

Les valeurs avant sont les profils nominaux des axes retenus dans l’audit Flatiron. Les trottoirs déduits avaient une largeur standard de 1,65 m. Les valeurs après viennent des intersections de douze normales avec les triangles du moteur sur terrain plat de test, en assemblant les cellules voisines. Les mêmes coordonnées sont utilisées dans les deux séries. L’écart maximal aux références de chaussée arrondies au décimètre est inférieur à 6 cm. Ce test contrôle la reproduction des emprises et ne donne aucune garantie centimétrique sur le terrain réel. Les vues en jeu utilisent le relief du fournisseur.

## Traversées dans le jeu

Deux sprints de 42 secondes par version dans Chrome sans interface, Metal, 1 200 × 750, résolution dynamique neutralisée uniquement dans les copies de mesure. Vue à la première personne, même graine et même heure au départ. Les réponses du fournisseur cartographique ont été rejouées depuis un cache local commun. Les fichiers de voirie sont servis avec le jeu. Un passage par trajet et par version dans la comparaison finale, après optimisation. La dispersion entre essais empêche de conclure à un gain de vitesse général.

| Mesure avant → après | 5ᵉ Avenue vers le nord | 22ᵉ Rue vers l’est |
|---|---:|---:|
| Déplacement entre les positions de départ et d’arrivée | 296,6 → 296,6 m | 297,8 → 297,6 m |
| Basculements de fenêtre | 7 → 7 | 7 → 7 |
| Nouvelles cellules montrées | 35 → 35 | 35 → 35 |
| Images/s moyennes | 30,0 → 30,0 | 30,0 → 30,0 |
| Temps par image au 95ᵉ centile | 33,4 → 33,4 ms | 33,4 → 33,4 ms |
| Images au-delà de 50 ms | 0 → 0 | 0 → 0 |
| GPU médian | 10,62 → 10,61 ms | 10,92 → 9,95 ms |
| GPU au 95ᵉ centile | 14,24 → 15,71 ms | 15,28 → 14,77 ms |
| Appels de rendu médians | 146 → 144 | 163 → 159 |
| Triangles médians, scène entière | 468 219 → 372 481 | 313 674 → 313 173 |
| Du clic au jeu | 5,948 → 5,938 s | 5,391 → 5,398 s |
| Chargement de la fenêtre complète | 5,550 → 5,375 s | 5,229 → 5,030 s |

Départs en longitude, latitude et cap en radians, respectivement (−73,990034, 40,740942, 0,502) et (−73,990640, 40,741121, 2,076). Les temps d’image suivent les rappels du navigateur sur toute la course. Le coût GPU provient du profileur du jeu, environ 158 échantillons par course. Aucun incident de streaming signalé. Aux deux arrivées, 25 cellules visibles sur 25 utilisaient les relevés avec des triangles praticables. Les 40 paires de bords du terrain concordaient dans chaque fenêtre finale. Un test dédié vérifie aussi le relief de bordure sur une limite synthétique. Cela ne couvre pas toutes les rues de l’île.

Les vues fixes demandent davantage de temps GPU médian sur les trois points de comparaison. Il passe de 9,89 à 11,58 ms sur la 5ᵉ Avenue, de 10,44 à 11,37 ms à la pointe et de 9,43 à 10,89 ms sur Broadway. La cadence observée avoisine 30 images/s. La tenue à 60 images/s et les téléchargements sur réseau mobile restent à mesurer.

## Intégration et limites

Les 33 secteurs occupent 5 086 864 octets au total, dont 257 904 pour Flatiron. Ils contiennent les contours de 7 350 sections de chaussée, 2 397 intersections et 5 229 surfaces piétonnes avant duplication aux limites. Les secteurs sont chargés à la demande avec cache borné. Les aperçus distants réemploient les contours déjà en mémoire sur une grille de relief plus grossière. Le maillage détaillé partage ses triangles de trottoir avec la collision. La mini-carte écarte les parvis de la couche routière. Les bordures de 12 cm, les rampes et les marquages restent des estimations. Les lignes de voies sont réservées aux chaussées larges et suffisamment rectilignes. Le mobilier généré prend le bord mesuré pour repère lorsque celui-ci est disponible.

En cas de budget insuffisant, le moteur essaie les contours sans relief de bordure puis les tracés estimés. Les secteurs manquants conservent le générateur classique. Les espaces hors relevé et les raccordements avec les ponts peuvent donc encore différer du terrain. Le guide de réemploi et de reconstruction se trouve dans v2/scripts/streets/README.md. Les tests de dimensions et de raccordement sont dans v2/tests/adapters/roads.test.mjs.
