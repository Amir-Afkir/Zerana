# Zerana · Mesures et parcours de validation

[Retour au suivi](SUIVI_SURVIE.md)

## Vitres, façades et arrivée dans une pièce

Depuis la rue, les vitres des logements montrent une pièce fictive calculée en perspective, avec des rideaux, une suspension et un éclairage lié au réseau électrique. Sur les fenêtres de rez-de-chaussée compatibles, viser la baie à moins de 4,80 m prépare la pièce. Le reflet laisse apparaître les meubles effectivement chargés. La commande reste à 1,65 m. Les autres vitrages peuvent conserver une pièce simulée. Les reliefs en pierre et les garde-corps du premier étage sont décoratifs et estimés sur les façades compatibles du Val de Loire. Les ouvertures et les emprises restent en place.

Dans j89/approach, les treize vitres du logement sont prêtes à 4,10 m. À 1,14 m, le lit, la cloison et l’évier sont visibles avant la casse. Le test séparé j89/glass vérifie les deux planches, les trois impacts d’un rôdeur préparé, la casse et la réparation. La préparation du plan commence à l’envoi des maillages. Un changement de budget ou un meuble déplacé force le recalcul. L’annulation ne publie aucune pièce. La compilation anticipée évite de lier tous les matériaux au premier regard.

Trois approches par version en alternance, en première personne à Semoy, graine 42, ciel clair, 1 200 × 750, Chrome sur M1. Nouveau processus à chaque passage. Le banc place la caméra à 5,60 m, puis avance au clavier environ 4,5 m jusqu’à l’invite. Le chronomètre d’approche exclut le démarrage et la casse. Les deux dernières colonnes utilisent le même début au clic sur Continuer. Données dans preuves/vitrage.csv et preuves/vitrage90.csv. Chaque chiffre est une médiane de trois essais.

| Série | FPS | p95 / p99 en ms | Pire intervalle en ms | Pauses > 50 ms | Contrôle en s | Zone prête en s |
|---|---:|---:|---:|---:|---:|---:|
| j75, première série | 58,49 | 16,8 / 16,8 | 99,9 | 1 | 6,70 | 6,76 |
| j89 | 60,00 | 16,7 / 16,8 | 16,8 | 0 | 7,26 | 7,29 |
| j75, deuxième série | 58,49 | 16,8 / 16,8 | 100,0 | 1 | 5,74 | 5,87 |
| j90 | 59,70 | 16,7 / 16,8 | 33,4 | 0 | 6,63 | 6,80 |

Sur j90, la prise de contrôle se dégrade de 899 ms. Les requêtes réseau et la compilation sont comprises. Dans j90/grain.log, calcul isolé de l’enduit sous Node, première création de 80,97 à 24,80 ms, médianes à chaud de 49,62 à 11,36 ms et RGBA identiques. Ce gain isolé ne démontre aucun gain de démarrage.

Sur quinze vues fixes en trois villes, médiane des médianes GPU de 8,40 à 9,08 ms et appels de rendu de 190 à 191. Les séries courtes j76/views et j89/views utilisent une attente différente avant la première vue. Rue Jeanne-d’Arc, de 454,65 à 455,12 m sur onze cellules centrales, 59,95 à 58,78 images/s, p95 de 16,7 et p99 de 16,8 ms. Avec les dix captures du parcours, une pause de 66,6 ms avant, trois de 66,7, 616,7 et 566,6 ms après. Le parvis et les abords de la cathédrale restent sommaires.

Dans j91, quatre trajets sans capture en ordre j90, j75, j75, j90 donnent 59,93 → 59,90 images/s en moyenne, de 450 à 456 m, onze cellules et 16,8 ms au p99 à chaque fois. Une seule pause de plus de 50 ms pour chaque paire de trajets. Les pics de 617 et 567 ms ne sont pas reproduits. Les captures, la charge de la machine ou les accès réseau ont pu intervenir. Les versions j89 et j90 diffèrent aussi par le grain et le cri du hurleur. Voir preuves/jeanne.csv.

## Appels nocturnes

Un hurleur engagé qui appelle les autres infectés déclenche aussi un cri en deux temps. Les rappels sont espacés de douze secondes. Le cri reste audible à moins de 34 m, les réactions des infectés dépendent aussi de la météo. Le calcul de direction suit la rotation de la caméra en gardant l’horizon horizontal. Le point d’émission est plus bas pour le rampant. Les effets ont été synthétisés dans le moteur, sans nouvel enregistrement externe.

Dans j91/game.log et j91/mix/heard.png, un hurleur placé dans la rue fictive déclenche les quatre notes au cours du jeu. Dans preuves/Hurleur.wav, cinq scènes synthétisées hors ligne dans Chrome utilisent le mixeur du jeu. Rôdeur à gauche, hurleur à droite, porte, appel filtré à droite puis appel lointain. Niveau efficace du canal droit de 0,0223 à 4 m, 0,0105 sous filtre et 0,0056 à 28 m. Signal nul en journée et volume à zéro. L’obstacle est simulé. Le test Node vérifie deux rappels, un demi-tour et l’écart d’étage. Une écoute humaine au casque reste à faire.

## Préparation des textures et des véhicules à Manhattan

Lors des sprints de la 22ᵉ Rue, les premières utilisations du zombie, du break et des grandes textures végétales peuvent immobiliser le fil de rendu. La trace j97 montre 24 ms pour le premier infecté et 46 ms pour le break. La préparation avant l’installation de la lumière du quartier laissait des variantes à compiler. Le moteur prépare désormais les deux textures communes du chêne et de l’arbuste, puis les véhicules sous la lumière du jeu. Il réserve la préparation de l’infecté au crépuscule et à la nuit. Le traçage détaillé des appels WebGL reste dans la compilation de test.

Chrome 158 et Metal sur Apple M1, définition fixe de 1 200 × 750, vue subjective, graine 42, départ à 78 s de jour et 540 s sous l’orage. Même trajet de 42 s, sept changements de cellule. Les comparaisons j95 et j100 isolent cette optimisation. Voir j100/repeat.log et preuves/22e.csv. Chaque essai démarre un processus Chrome distinct, avec une reprise dans ce processus. Une paire le jour, médianes de trois passages par version la nuit. Le temps de fenêtre complète et le délai depuis le clic ont des origines différentes.

| 22ᵉ Rue | FPS | p95 / p99, ms | Pauses > 50 ms par passage | Clic à froid / reprise, ms | Fenêtre complète, ms | CPU / GPU p95, ms |
|---|---:|---:|---:|---:|---:|---:|
| Jour j95 | 59,93 | 16,8 / 16,8 | 0 | 6506 / 100 | 5428 | 4,9 / 21,48 |
| Jour j100 | 59,98 | 16,7 / 16,8 | 0 | 5968 / 101 | 4980 | 4,2 / 19,29 |
| Nuit j95 | 59,23 | 16,8 / 16,8 | 4 / 1 / 1 | 6538 / 134 | 5382 | 3,9 / 32,41 |
| Nuit j100 | 59,53 | 16,8 / 16,8 | 0 / 0 / 0 | 6207 / 110 | 5021 | 3,5 / 32,67 |

La nuit, le GPU mesuré ne gagne pas de temps et le nombre médian d’appels reste à 171. Le tas JavaScript en fin de trajet passe de 341,93 à 366,30 Mio sans collecte forcée. Contrôle distinct de jour avec collecte forcée, trois allers-retours sur la même rue et 18 transitions. Au premier, deuxième et troisième retour, j95 donne 212,69, 213,03 et 212,84 Mio. J101 donne 212,48, 212,53 et 213,22 Mio. Les compteurs de textures et de géométries restent à 89 et 233 à chaque retour sur j101. Une fuite lente reste possible. Journaux return22.json dans j95 et j101.

## Contrôle de production j101

La partie de démonstration et la reprise ont démarré. Les neuf fenêtres de 25 cellules recouvrent 100 cellules distinctes et 180 raccords autour du Flatiron. Écart de position maximal de 0,00191 mm. Aucun trou constaté sur les captures de contrôle. Les façades restent répétitives, la végétation clairsemée et la vue sous l’orage est courte. Images dans j101/grid, day et night.

| Trajet | FPS | p95 / p99, ms | Pauses > 50 ms | Clic à froid, ms | CPU / GPU p95, ms | Appels |
|---|---:|---:|---:|---:|---:|---:|
| 5ᵉ Avenue · jour | 60,00 | 16,7 / 16,8 | 0 | 7362 | 4,5 / 13,71 | 156 |
| 22ᵉ Rue · jour | 59,93 | 16,7 / 16,8 | 0 | 4818 | 5,3 / 18,21 | 175 |
| 5ᵉ Avenue · nuit | 59,93 | 16,7 / 16,8 | 0 | 8360 | 3,2 / 28,05 | 153 |
| 22ᵉ Rue · nuit | 59,30 | 16,8 / 33,3 | 0 | 6204 | 3,7 / 33,77 | 171 |

Un parcours abouti de 42 s par ligne, sept transitions chacun. Sur cinq départs, une expiration au bout de 22,2 s avant le premier sprint nocturne de la 22ᵉ Rue. Motif précis indisponible. Relance séparée sur la même compilation. Voir j101/night.log, retry-night.log et preuves/Manhattan-j101.csv. La reprise à chaud et le tas ne sont pas mesurés dans cette série. Ces mesures précèdent la réparation des chaises et le correctif de fermeture de page.

## Refuges secondaires et tension nocturne

Dans j101/secondary, la sauvegarde isolée de Semoy prépare deux bases, 70 points de vie et deux rations par base. À la troisième nuit, le contrôle des portes, du tapis et des intrus porte sur le logement occupé. La ration de cet abri donne 90 points de vie. Après un repos de huit secondes et un rechargement, il y reste une ration et la réserve principale en conserve deux. La mission initiale reste attachée au refuge principal.

Le stress augmente après un appel proche, un choc ou une brèche. Le cœur devient audible à forte tension. Dans le quartier fictif, le test j101/mix relève les quatre notes de l’appel puis deux pulsations à 135 ms d’intervalle. La sourdine conserve le stress et coupe ces sons. Vérification des événements audio dans Chrome, sans écoute humaine au casque.

Le bilan de Nadir et le sac séparent maintenant chocs, portes brisées et vitres cassées dans les refuges enregistrés. Une ancienne sauvegarde sans compteur de vitres commence à zéro. Dans j102/window, deux planches arrachées et une vitre brisée sont enregistrées, puis la vitre figure au bilan après le matin simulé. Les réparations du verre et des planches sont distinctes et testées.

## Une chaise réparée, puis la page rechargée

La première version j102 substituait une chaise marron à la chaise bleue. La version j105 redresse et ajuste une copie partagée du modèle chargé, en gardant la matière et une solution géométrique de secours. Le test du maillage retrouve quatre appuis à moins de 8 mm du sol. Le volume de collision reste à 46 × 68 cm au sol et passe de 47 à 92 cm de haut. Cette réparation concerne les chaises mobiles renversées. Un meuble démonté ne réapparaît pas.

En j103, après une réparation dans la maison, un rechargement en pleine partie faisait perdre la référence du bâtiment. La page pouvait réécrire l’état après la libération de la scène. Maintenant la dernière sauvegarde précède la libération et les écritures suivantes de ce document sont bloquées. Dans j105/chair à Semoy, position et deux pièces préparées, annulation sans perte, réparation par le sac, puis reprise par Continuer sans déplacer la caméra. Même logement, même inventaire, une pièce restante, chaise de 92 cm encore transportable. Le bonus de repos, le changement de cible, la rotation et le démontage sont contrôlés par tests automatisés séparés.

## Contrôle précédent à Manhattan, j90

Comparaison j90 et compilation de référence initiale, un passage par version, par rue et par condition. Même machine, réglages et parcours que la série de trois passages ci-dessous. Versions alternées dans des processus Chrome séparés. Sept changements de cellule à chaque passage. Le clic à froid et la reprise à chaud partent du menu. Données dans j90/repeat.log, preuves/controle90.csv et Comparatif.html. Le réseau dépend des compteurs que Chrome peut exposer. Le tas JS ne comprend pas toute la mémoire GPU.

| Trajet | FPS | p95 / p99 après, ms | Pauses > 50 ms | Clic à froid, ms | Reprise, ms | CPU p95, ms | GPU p95, ms | Appels |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| 5ᵉ Av. · jour | 59,96 → 60,0 | 16,7 / 16,8 | 0 → 0 | 6388 → 5635 | 50 → 76 | 4,1 → 4 | 12,87 → 14,1 | 156 → 156 |
| 22ᵉ Rue · jour | 59,98 → 58,48 | 16,7 / 16,8 | 0 → 3 | 5440 → 5882 | 55 → 95 | 4,1 → 4,7 | 14,54 → 18,19 | 175 → 175 |
| 5ᵉ Av. · nuit | 59,91 → 59,93 | 16,8 / 16,8 | 0 → 0 | 6675 → 5858 | 128 → 152 | 3,8 → 3,4 | 27,37 → 25,81 | 154 → 153 |
| 22ᵉ Rue · nuit | 59,77 → 58,65 | 16,8 / 33,3 | 0 → 5 | 6661 → 5829 | 101 → 111 | 4,1 → 3,5 | 31,35 → 33,81 | 171 → 171 |

La 5ᵉ Avenue garde une cadence régulière. Sur la 22ᵉ Rue, les deux passages de la nouvelle version montrent des pauses, trois le jour et cinq sous l’orage. Sur ce dernier passage, le p99 double, de 16,8 à 33,3 ms. Cette paire ne permet pas d’attribuer les pauses à un seul changement. Le test utilise une compilation instrumentée et une résolution fixe.

## Mesures comparables

Apple M1, Chrome 158, Metal, 1 200 × 750 fixes, première personne, graine 42, 42 secondes de sprint. Horloge initiale à 78 s ou 540 s avec orage la nuit. Sept changements de cellule centrale par trajet. Médianes de trois passages par colonne sauf reprise à chaud et mémoire, deux passages. Données dans base et j14, fichiers jour.log et nuit.log, et dans j17/repeat.log. Le comparatif porte sur ces versions intermédiaires. Les ajustements d’habitacle et d’intérieur ultérieurs ont leurs propres essais. Tableau complet et fichiers CSV et JSON dans la galerie.

| Manhattan | FPS avant → après | p95 / p99 après, ms | Pauses > 50 ms avant → après | Clic à froid, s | Menu à chaud, ms | Fenêtre complète, s |
|---|---:|---:|---:|---:|---:|---:|
| 5ᵉ Avenue, jour | 59,96 → 59,86 | 16,8 / 16,8 | 0 → 0 | 6,73 → 5,89 | 57 → 77 | 5,59 → 5,30 |
| 22ᵉ Rue, jour | 59,86 → 59,91 | 16,7 / 16,8 | 0 → 1 | 4,95 → 5,48 | 73 → 55 | 4,27 → 4,43 |
| 5ᵉ Avenue, nuit | 59,88 → 59,93 | 16,8 / 16,8 | 0 → 0 | 6,70 → 5,88 | 107 → 118 | 5,52 → 5,27 |
| 22ᵉ Rue, nuit | 59,70 → 59,77 | 16,8 / 16,8 | 2 → 1 | 6,62 → 5,05 | 101 → 103 | 5,51 → 4,23 |

Le clic inclut le lancement, la fenêtre complète utilise le chronomètre interne. Le réseau varie. Sur la 22ᵉ Rue de jour, le clic jusqu’à la prise de contrôle se dégrade de 524 ms. De nuit sur cette rue, le GPU p95 augmente de 28,95 à 30,76 ms. Les requêtes GPU et les rappels d’affichage mesurent des choses différentes. Le profil de rendu garde les 256 dernières images. Le profil simulé en 896 × 560 avec CPU ralenti trois fois atteint 57,96 FPS avec quatre pauses au-delà de 50 ms sur la 5ᵉ Avenue. Aucun autre matériel testé.

La grille j17 couvre 100 cellules et 180 raccords autour du Flatiron, écart maximal 0,00191 mm. Sur les cinq vues françaises, les 25 cellules sont présentes. Le critère de trottoir surélevé de Manhattan échoue sur certains secteurs français. À Semoy, 20 cellules ont ces collisions et 22 rue Royale. Les voies projetées au sol et les emprises sans rue demandent un contrôle spécifique.

## Contrôle après les intérieurs et les garages

Un passage supplémentaire par trajet sur j38, avant le réglage de soif par forte chaleur. Même graine, horaires, météo, distances visées et résolution. La machine effectuait aussi d’autres tâches. Données dans j38/repeat.log et preuves/controle.csv. À lire séparément des médianes.

| Parcours | FPS | p95 / p99, ms | Pauses > 50 ms | Clic à froid, ms | Reprise, ms | GPU p95, ms |
|---|---:|---:|---:|---:|---:|---:|
| 5ᵉ Av. · jour | 59,98 | 16,7 / 16,8 | 0 | 7358 | 58 | 14,94 |
| 22ᵉ Rue · jour | 59,77 | 16,8 / 16,8 | 2 | 5994 | 55 | 14,2 |
| 5ᵉ Av. · nuit | 59,98 | 16,8 / 16,8 | 0 | 6322 | 107 | 28,23 |
| 22ᵉ Rue · nuit | 59,25 | 16,8 / 16,8 | 4 | 5944 | 106 | 29,67 |

Nouveau contrôle sur j50 après la correction des enveloppes et des terrasses, avant la cave. Un essai par trajet, pendant d’autres travaux. Les données détaillées et les mesures de mémoire sont dans j50/repeat.log et preuves/toits.csv.

| Parcours | FPS | p95 / p99, ms | Pauses > 50 ms | Clic à froid, ms | Reprise, ms | GPU p95, ms |
|---|---:|---:|---:|---:|---:|---:|
| 5ᵉ Av, · jour | 59,98 | 16,7 / 16,8 | 0 | 6483 | 64 | 14,18 |
| 22ᵉ Rue · jour | 59,88 | 16,8 / 16,8 | 1 | 5607 | 92 | 18,0 |
| 5ᵉ Av, · nuit | 59,88 | 16,8 / 16,8 | 0 | 7273 | 122 | 27,54 |
| 22ᵉ Rue · nuit | 59,53 | 16,8 / 16,8 | 3 | 5040 | 123 | 32,58 |

## Traversées sous charge variable

Sur la version intermédiaire j58 et la référence conservée avant modification, un essai par trajet et par version, en alternant l’ordre des versions. Conditions de parcours identiques au tableau des médianes. Autres applications ouvertes. Les variations de charge et de réseau peuvent peser sur ces observations. Voir j58/repeat.log et preuves/final.csv.

| Trajet | Version | FPS | p95 / p99, ms | Pauses > 50 ms | Cellules franchies | Froid, ms | Reprise, ms |
|---|---|---:|---:|---:|---:|---:|---:|
| 5ᵉ Av. · jour | Avant | 41,94 | 50,0 / 66,7 | 42 | 7 | 10814 | 82 |
| 5ᵉ Av. · jour | Après | 44,24 | 33,4 / 66,7 | 37 | 7 | 10805 | 105 |
| 22ᵉ Rue · jour | Avant | 51,21 | 33,4 / 50,0 | 14 | 7 | 7580 | 205 |
| 22ᵉ Rue · jour | Après | 38,71 | 50,0 / 66,7 | 40 | 7 | 9127 | 108 |
| 5ᵉ Av. · nuit | Avant | 35,97 | 50,0 / 83,4 | 57 | 7 | 12389 | 127 |
| 5ᵉ Av. · nuit | Après | 35,02 | 50,0 / 83,4 | 69 | 7 | 13279 | 130 |
| 22ᵉ Rue · nuit | Avant | 32,62 | 50,1 / 83,3 | 81 | 7 | 10246 | 124 |
| 22ᵉ Rue · nuit | Après | 59,36 | 16,8 / 16,8 | 3 | 7 | 7176 | 145 |

Les quatre premiers lancements de nuit de cette série ont échoué avant la prise de contrôle, deux sur chaque version. Les quatre nouveaux essais ont abouti dans des processus Chrome séparés. Cause indéterminée. Les huit traversées réussies franchissent sept limites de cellule chacune. La 22ᵉ Rue de jour régresse de 51,2 à 38,7 images/s sur cet essai. La nuit sur cette rue, le temps GPU p95 varie de 81 à 18,1 ms. Les résultats sous charge sont trop dispersés pour attribuer ces écarts au seul code. Ne pas en déduire une garantie de fluidité.

## Nouvelle comparaison sur la 22ᵉ Rue

Une traversée supplémentaire par version et condition, sans autre test ni compilation en parallèle. Processus Chrome séparés. Référence et j65, avant la modification de la physique des bordures. Mesures détaillées dans preuves/controle65.csv et j65/repeat.log. Même protocole que pour les médianes de Manhattan.

| Moment | FPS | p99 en ms | Pauses > 50 ms | Clic à froid en s | GPU p95 en ms | Cellules franchies |
|---|---:|---:|---:|---:|---:|---:|
| Jour | 59,91 → 59,91 | 16,8 → 16,8 | 0 → 0 | 6,09 → 5,87 | 15,66 → 14,72 | 7 → 7 |
| Nuit et orage | 59,79 → 59,49 | 16,8 → 16,8 | 2 → 2 | 7,32 → 6,61 | 28,73 → 31,72 | 7 → 7 |

La lenteur diurne du passage j58 ne se reproduit pas ici. En revanche, la hausse du temps GPU en queue de distribution sous l’orage réapparaît. Ces mesures n’établissent aucun gain général de FPS ou de chargement.

## Incidents de démarrage et pause

Sur la 22ᵉ Rue de nuit, le test navigateur j59 intercepte la première tuile vectorielle pour provoquer une indisponibilité temporaire. Sur j58 le jeu s’arrête après la réponse HTTP 503. Sur j59 la tuile est redemandée une fois. Le joueur retrouve ses appuis et les 25 cellules sont visibles. Même résultat avec une déconnexion simulée. Les réponses 403, 404 et 429 donnent des messages différents et ne provoquent aucune requête supplémentaire sur la tuile. Le test ne permet pas de retrouver la cause des quatre erreurs antérieures.

Le démarrage autorise une reprise par lot pour les erreurs passagères identifiées, après 500 ms, dans le même worker et sur la seule cellule interrompue. La limite initiale de 256 appels inclut les échecs. Sur la route, le planificateur peut aussi reprendre après une indisponibilité temporaire de la voirie. L’ancien sol reste actif. Aucun changement de fournisseur, de cache disque ou de coût d’accès autorisé. Tests dans j59/after.log et adapters.log. Les images du test utilisent les données cartographiques habituelles.

Sur une rue fictive, pendant 1,5 s de mesure après stabilisation, les appels WebGL de dessin passent de 7 920 à 0 en pause et de 4 928 à 0 sac ouvert. Le jeu actif donne 7 920 appels avant et après. Un redimensionnement demande une nouvelle image. Dans le test j60, l’appui sur avancer juste après fermeture du sac donne 1,25 m de déplacement en 920 ms après correction. Avant, la commande était perdue. Seul le rendu 3D est compté. Le navigateur, l’interface et les téléchargements déjà engagés restent actifs.

## Trois matins dans deux villes

Sur la compilation j67, le parcours j68/live/semoy atteint le troisième jour **sans avancer l’horloge**. Une seule position préparée au départ, pas de téléportation en cours de jeu. Le carton est fouillé puis déplacé, la chaise est déplacée et le refuge établi. Sortie pour le bois au jour 2 et relais au jour 3. Après chaque rechargement de page, les deux meubles, l’inventaire et le choix en cours sont conservés. Les trois sauvegardes sont prises à 33,92, 812,53 et 1 596,54 secondes de jeu. Il reste 100 points de vie. Aucun impact ou effraction sur les deux nuits de cette graine. Les 132 observations de l’attente figurent dans timeline.jsonl. Ce parcours se distingue du test statique de trente minutes et des assauts provoqués.

Dans j62/8/semoy et j62/10/royale, le navigateur rejoue le parcours avec un point de départ préparé par ville et une caméra guidée. Le personnage se déplace au clavier et interagit avec E et B. Aucun changement de position, de stock ou de temps passé à l’abri dans la sauvegarde. Deux avances d’horloge, à 39 s de la première aube et à 11 s de la suivante, évitent l’attente et une partie des dangers. La première nuit exige toujours 30 s de protection effective. Les deux parties se terminent ici au jour 3, avec la cale posée, le relais actif et les deux meubles déplacés. Les trois reprises conservent le sac et les changements du logement. Aucun infecté n’a forcé l’entrée pendant ces deux parcours. Les intrusions ont leurs propres essais. Le développement utilise les mêmes règles partout. Les coordonnées de marche guidée de ces deux tests sont propres à leurs lieux.

Le premier trajet passait trop près du battant pour le fermer. Le test vérifie à présent la fermeture effective avant de poursuivre. À Orléans, lors d’un retour près du bord du trottoir, le personnage s’est arrêté à 17 m du but. Le parcours validé traverse la bordure de face et emprunte la chaussée. Le diagnostic a ensuite reproduit l’arrêt dans cinq trajectoires sur neuf en longeant la bordure, à environ 17,22 m de l’objectif. Le joueur avait toujours un sol actif. En arrivant en biais, la capsule glissait contre le bord de la dalle et perdait sa progression le long du trottoir. La physique j66 teste le premier contact vertical et la surface juste derrière le bord avant de valider le pas. Les neuf départs passent dans Chrome sur la même voie, avec décalages de −39 à +39 cm. Les deux journaux figurent dans j65/curb.log et j66/curb.log. Le test numérique vérifie trois angles, cinq hauteurs et la limite de marche à 22 cm. L’ancien trajet de trois jours et cet essai de franchissement sont deux contrôles distincts.

Dans le test j65/workshop, un refuge et des matériaux préparés à Semoy permettent de vérifier quatorze actions avec leur durée normale. Une annulation garde le stock intact. Un bandage, les deux vêtements, la lampe torche, les huit installations et le repos fonctionnent dans cette séquence. Après reprise avec une veilleuse à 40 % pour le test, le remplacement des piles la ramène à 100 %. Les six types de composants sont épuisés comme prévu. Le test j58/glass couvre la réparation de vitre.

Les incidents simulés sont rejoués dans j65/retry. Respectivement 23 et 24 appels réseau comptés pour la reprise sur erreur 503 et la reprise après déconnexion. Les cas 403, 429 et 404 affichent le message français attendu avec une seule requête sur la tuile concernée.

## Accès au refuge et portée des interactions

Un carton visible entre les barreaux d’un escalier pouvait être fouillé à travers la rampe. Désormais, le même rectangle qui réserve la trémie pour la navigation bloque les gestes qui la traversent, en gardant les paliers libres. L’essai utilise le hall pour contourner l’escalier. L’approche est calculée depuis la porte du logement de test. L’attribution des meubles et les règles de circulation du jeu restent communes aux villes.

Sur la version j65, une expiration du worker garde son motif de panne. Son budget réseau est compté en entier si le compteur n’a pas été transmis. Pour le relief et l’imagerie, le chargeur tient déjà compte des délais du serveur et des réponses HTTP temporaires. Après épuisement de ses essais, le planificateur ne relance plus cette erreur.

## Rendu pendant le recyclage des cellules

Les neuf courses le long du trottoir aboutissaient déjà dans j66. Une reprise du test signalait aussi une exception asynchrone lors de la lecture de isReady. Avec Three.js 0.177.0, l’attente de compilation peut consulter un matériau déjà libéré. Le rendu de Zerana suit maintenant les matériaux encore actifs et ignore ceux dont le programme a été libéré. Les erreurs des programmes actifs sont transmises à l’appelant. Le moteur conserve la compilation parallèle si elle est disponible. La solution dépend des propriétés WebGL de cette version de Three.js et devra être contrôlée lors d’une mise à jour.

Les deux tests de l’adaptateur vérifient le retrait d’un matériau pendant l’attente d’un voisin, une erreur du pilote et le chemin sans compilation parallèle. Les neuf trajectoires du test j67/kerb.log aboutissent aussi sans erreur de page. La course de 42 s à Manhattan sur j65 a été mesurée avant cette dernière modification.

## Ordre de dessin

Essai j61, caméra immobile, 1 200 × 750, matériaux du jeu, six séries de 144 images par ordre. À Manhattan, aucune différence de pixels sur les trois scènes. Dessiner le sol après les façades donne des médianes de temps GPU de 7,44 → 7,44 ms sur la 22ᵉ Rue de jour, 7,93 → 7,44 ms de nuit, et 6,99 → 7,08 ms sur la 5ᵉ Avenue de jour. Dans le quartier fictif, le p95 monte de 12 à 28 ms. L’ordre usuel est conservé. Le comparateur reste limité à la compilation de test.

## Semoy en une prise

À la boulangerie, la première prise j52 a montré que le battant pouvait cacher la caisse sans bloquer sa fouille. La visée teste désormais le segment entre l’œil et l’objet avec la position courante de chaque vantail. La régression couvre la rotation, les portes coulissantes, celles de garage et les battants cassés.

Dans j53, le personnage est placé une fois à 10 m sur le côté et 6 m devant la porte. Une prise continue de 14 s avec commandes clavier et rotation guidée couvre le départ arrêté, le sprint, le virage, les marches, l’ouverture, le changement de caméra, le passage derrière le battant et la planche récupérée. Le ralenti double la durée des images capturées. Aucun changement de position après le départ. Une deuxième exécution du parcours j53/second.log confirme que le bon conteneur est enregistré comme fouillé. Ce contrôle visuel des deux perspectives ne mesure pas un glissement en centimètres.

## Appuis au freinage

Les versions j92 et j95 reprennent le parcours de la boulangerie. Les deux parties aboutissent en 13,72 s avec la fouille validée. La pression de l’appui dépend du mélange d’animations réellement affiché, avec un maintien jusqu’au déroulé du pied et une sortie progressive quand le genou se tend. Le premier essai j93 dégradait la course droite. Le réglage retenu conserve la course droite capturée. En simulation à 60 Hz, avec 18 phases de relâchement du sprint, le pic de déplacement du point d’appui passe de 9,53 à 4,12 cm. Le test vérifie aussi la course droite sur les sommets de la semelle.

Dans Chrome, preuves/Appuis.mp4 place les deux prises indépendantes côte à côte à demi-vitesse jusqu’au seuil. Commandes identiques et caméra guidée. Les légers écarts de trajectoire et de phase sont conservés. Comparaison des mêmes repères de talon ou de pointe pendant deux images consécutives, pression estimée ≥ 70 %, appui à moins de 6 cm du sol, intervalle inférieur à 50 ms. Les repères sont attachés aux os, pas à l’ensemble des sommets de la chaussure. Le test ne mesure que le temps où le personnage est visible. La pression estimée varie avec la correction. Les échantillons des deux exécutions ne sont donc pas strictement identiques.

| Version | Échantillons | Médiane en cm/s | p85 en cm/s | Pic en cm par image |
|---|---:|---:|---:|---:|
| j92 | 215 | 1,54 | 35,34 | 6,77 |
| j95 | 213 | 0,99 | 11,11 | 2,84 |

Aucun des points retenus pendant ces appuis ne passe sous le sol. Le départ conserve un glissement visible. La mesure ne couvre ni les doigts ni toutes les intersections du corps. Les journaux sont dans j92/steps et j95/steps. La série j101 inclut cette correction.

## Pression des besoins

Le script compare-survival-needs.mjs simule trois cycles avec la graine 42, vingt secondes de course par minute de jour et une nuit au sec. À chaque alerte, le personnage boit ou mange immédiatement avec des provisions illimitées. Le changement de soif réduit les alertes de cinq à trois pour l’eau. Les deux alertes de faim et l’autre avertissement restent inchangés. Sur huit minutes de course en pleine chaleur, neuf demandes de boisson deviennent deux. Par temps clair, aucune dans les deux cas. Ces valeurs comptent les seuils dans une simulation. La fréquence en partie libre dépend des actions et des ressources. Dans le quartier fictif de j39, le personnage à 62,5 % de soif a reçu une alerte puis utilisé une des deux bouteilles. L’interface indique 0 % et la reprise enregistrée contient une bouteille.

## Deux logements sur le même palier

Sur un étage compatible d’un immeuble, le générateur essaie deux studios de 4,20 × 5,60 m, avec deux passages de 1,26 m. Ils partagent l’escalier. Chaque logement a une porte coulissante à deux vantaux, un évier, un lavabo, une commode, un lit et un bureau. Si le palier, les accès ou le budget ne conviennent pas, le plan ordinaire reste prioritaire. Les studios sont estimés et assez symétriques. Les portes intérieures peuvent être fermées et renforcées. Elles ne se verrouillent pas à clé.

Dans j29/pair.log, la position a été préparée près de chaque bureau. L’interface indique Studio 101 et Studio 102. Le premier bureau fournit un tissu, le second des piles. Après fermeture du contexte et reprise, les deux sont signalés vides. Les chemins sont vérifiés par la grille de navigation. Le trajet complet à pied a été testé pour le 102. Le premier étage a demandé 9,9 ms pour 20 éléments sur ce passage.

Dans j33/studios.log, une porte fermée arrête le joueur à 31,5 cm. Les deux seuils ont été traversés dans les deux sens et les deux bureaux restent vides à la reprise. Un rôdeur préparé derrière le 102 ne réagit pas au joueur immobile. Après un saut, six impacts marquent et brisent la bonne porte. Au matin simulé, elle reste au sol. Avec une planche fournie, R la répare et porte sa résistance à dix coups. Le premier essai relâchait la touche de saut avant le décollage. Le contrôle attend désormais le décollage et la réception. Le test des adaptateurs vérifie la traversée de la baie par le rôdeur, la reprise, la réparation et la libération des objets graphiques.

Dans j36/round.log, une fois placé à 1,70 m devant l’entrée, le survivant ouvre, monte les deux volées, rejoint le 102 à 4,50 m, fouille le bureau puis ressort dans la rue. Le script oriente la vue et appuie sur les touches, sans changement de position forcé en chemin. Les pivots automatiques visent parfois le mur avant de tourner. Le test j35 avec encodage vidéo parallèle s’est bloqué après la capture du retour et a été interrompu. Le parcours isolé j36 a validé le retour. Le clip Studio-102.mp4 montre l’essai de nuit séparé. Les vues de jour sont réunies dans preuves/Retour.jpg.

## Des salles au-delà du hall

Le plan à l’entrée laissait de grandes ailes vides. Dans les écoles, hôtels, bureaux, commerces, pharmacies, bâtiments industriels et hôpitaux assez larges, le générateur cherche désormais des emplacements libres orientés vers les circulations. Les cloisons, ouvertures et usages sont fictifs. Chaque lot comprend les meubles, les dégagements de part et d’autre de la porte et l’accès à la fouille. Le test de connexité porte sur toute la dalle, avec la marge de la capsule et les sorties. La tolérance de recherche du point de grille voisin suit la demi-diagonale d’une case. Sans ce réglage, une seule salle passait à Luneau.

Le budget est de dix emplacements candidats par niveau, sur les douze premiers niveaux compatibles. Un meuble déplacé ou le budget de la cellule peut faire omettre une salle. Les identifiants de fouille 2048 à 3967 restent réservés aux extensions. Les numéros manquants correspondent à des emplacements refusés. Les tests sur plans synthétiques couvrent les sept programmes, une cour, une emprise en U, deux sorties, les obstacles sauvegardés et un budget insuffisant. La géométrie lointaine reste inchangée.

Dans j75/wings.log, les deux écoles de Semoy passent de zéro à cinq nouvelles salles desservies par des portes coulissantes. Les objets ajoutés par le plan passent de 6 à 81 et de 8 à 83, hors mobilier initial. Une entrée extérieure franchie dans chaque école, position préparée devant chacune des dix portes intérieures, ouverture avec E, marche en avant, contrôle du nom de la pièce avec B puis retour au clavier. Une fouille d’un pupitre de l’extension par école vérifie le changement du bon identifiant dans la sauvegarde. Ces essais ne mesurent pas une traversée autonome des couloirs.

Les pupitres, chaises et cloisons répétés sont regroupés par forme et par salle. Chaque objet conserve son point d’interaction pour la main et le tiroir. Les dessins à la craie sont générés en local. L’idée des modules instanciés est aussi illustrée dans [ProceduralBuildingsThreeJS](https://github.com/achrefelouafi/ProceduralBuildingsThreeJS). Aucune de ses ressources ni ligne de code n’a été importée.

| Même vue en pause, 1 200 × 750, j75 | Objets répétés → lots | Appels avant → après | Triangles dans les deux cas | Pixels différents |
|---|---:|---:|---:|---:|
| Luneau | 65 → 15 | 195 → 165 | 166 275 | 55 sur 900 000 |
| Bourg | 65 → 15 | 200 → 190 | 377 123 | 15 sur 900 000 |

Les deux rendus témoins sans regroupement sont identiques. Les écarts après regroupement restent localisés, maximum de 19 et 20 niveaux par canal. Ce contrôle isole l’instanciation dans une scène déjà meublée. Il ne chiffre ni un gain de FPS ni le coût total des nouvelles pièces. En parallèle des compilations, la préparation du niveau atteint 188 et 221 ms. L’invite de fermeture masque une partie du tableau depuis le seuil, puis disparaît en avançant.

Dans j74, une nouvelle mesure sur les compilations j67 et j72, sans autre scénario ni compilation en parallèle, donne 9,4 → 82,1 ms à Luneau et 18,3 → 130,1 ms au Bourg, un seul lancement par site et par version. Le temps est celui de la création du niveau, pas celui du parcours complet. La hausse motive une préparation progressive des salles et des textures. Les images j74/67 et j74/72 reprennent le même angle demandé près de la première porte. Pour la photo avant, le banc d’essai seul autorise le placement loin du pupitre de référence dans le hall. La visibilité du pupitre reste contrôlée dans les tests de fouille. Le placement depuis des coordonnées géographiques est approximatif.

Sur j75, les textures de tableau sont dessinées directement sans relecture des pixels. Pour trois leçons sous Chrome, la médiane de huit fabrications après la première passe de 41,2 à 1,2 ms, hors transfert GPU. Mesure dans j75/canvas.log. Nouvelle mesure du niveau dans j75/view.log sur les mêmes deux sites, 57,6 ms et 47 ms, puis nouvelle traversée dans j75/wings. Il subsiste un surcoût face aux ailes vides. Les curseurs de comparaison utilisent j74/67 et j75/view. Le changement de dessin des craies est postérieur au passage des 14 scénarios de production sur j73.

## Écoles de Semoy

**Contrôle du plan.** Les captures j117/wings et j125/wings utilisent les mêmes emprises et le même départ à Semoy. Les tableaux de sommets, les entrées et les identifiants des cinq passages intérieurs par école sont identiques. Les pièces ne proviennent d’aucun relevé intérieur. Sur ces grandes emprises, le premier local validé reste une classe. Les trois portes suivantes les plus proches de l’entrée desservent, si le dégagement le permet, les sanitaires, la cantine et l’infirmerie. Les ailes ne redéfinissent pas les zones de l’ancien hall. Une aile courte peut manquer d’équipements. Les étages gardent leur programme initial.

**Fouille.** Les pupitres déjà fouillés conservent leur classe pour que le registre de Nadir reste accessible. Les rangements spécialisés utilisent les deux derniers identifiants libres de chaque lot de seize. Les objets déplacés et les limites de budget sont appliqués après la sélection des fonctions. Une pièce est retirée en bloc si la place manque. Le test unitaire couvre aussi le plan en U et les dégagements devant les rangements. Dans j125/wings, passage des dix portes dans les deux sens et contrôle du nom de la pièce dans le sac. Le script place le personnage devant chaque seuil, puis utilise E et les déplacements ordinaires. Les positions face aux rangements sont préparées séparément. Trois fouilles par école avec E, puis rechargement, comparaison du sac et contrôle du message « Déjà fouillé ». Les géométries vides du réfrigérateur et de l’armoire sont également vérifiées. Les battants partagent la géométrie fermée tant que le meuble reste au repos. Les plans j122 visibles dans le carnet précèdent l’étalement du calcul.

**Mesure en marchant.** Même contenu entre j122 et j125, avec 69 éléments supplémentaires du plan à Luneau et 73 au Bourg, contre 81 et 83 avant les services en j117. Graine 42, première personne, 1 200 × 750, Chrome sur M1 avec Metal. Les douze tests alternent les compilations par paire, avec un nouveau contexte par site. Pas de purge du cache GPU. Après le chargement du quartier, placement demandé à 5 m, attente de 650 ms, approche au clavier jusqu’à l’invite, E, puis marche jusqu’à l’entrée. La plage mesurée va du début de préparation à 90 ms après la détection de 97 % d’ouverture. Sur un passage au Bourg, le début de la géométrie n’a pas franchi le seuil de journalisation de 1 ms. Le début du calcul du plan sert alors de borne, la durée totale de préparation reste vide dans le CSV. Le délai depuis E comprend l’envoi de la commande et la détection navigateur. Les deux essais préliminaires sans horodatage de la touche sont exclus. Fichiers j123/walk122_2 à walk122_4 et walk125_2 à walk125_4. [Mesures brutes](<file:///Users/Amir/Desktop/Zerana%20-%20Survie/preuves/Ecoles.csv>).

| École | Version | Pic médian, ms | p95 médian, ms | Intervalles > 50 ms cumulés | E à ouverture, médiane en ms |
|---|---|---:|---:|---:|---:|
| Luneau | j122 | 66,7 | 16,8 | 2 | 414,8 |
| Luneau | j125 | 33,3 | 16,7 | 1 | 410,7 |
| Bourg | j122 | 50,1 | 16,7 | 2 | 415,1 |
| Bourg | j125 | 50,1 | 16,8 | 2 | 434,3 |

Le calcul du plan cède la main entre groupes de travail. Le budget visé est de 4 ms à l’approche et de 7 ms si l’ouverture est déjà demandée. Une étape peut dépasser ce budget. L’installation des collisions et l’affichage restent simultanés. La reprise depuis une pièce existante conserve le calcul immédiat. La préparation du programme graphique des battants coulissants est lancée après les matériaux, hors attente des commandes. Les deux modifications sont mesurées ensemble. Elles augmentent la durée totale de préparation qui reste achevée au moins 1,18 s avant E sur ces trajets. Le pire intervalle observé au Bourg est passé de 66,6 à 83,4 ms. Les résultats ne permettent pas d’affirmer un gain général.

## Jour 10 et registre

Jusqu’au jour 9, le jeu retient au plus huit bâtiments où une fouille de pupitre, de bureau ou de comptoir a réussi au rez-de-chaussée. Il privilégie les écoles, puis les lieux de soins et d’accueil dans un rayon de 350 m. Si le losange bleu mène à un accès condamné, ouvre le sac à pied dehors de jour, à au moins 38 m du refuge, pour demander une copie. Sans lieu compatible, la réception reste automatique sur un trajet connu ou à distance. Le registre ne renouvelle pas le butin du meuble. La lecture de l’original et la demande de copie sont exclusives.

Dans j37/register, le test combine deux états de jeu isolés, celui du refuge du jour 3 et celui d’une fouille à l’école du Bourg. L’horloge et les positions de retour ont été préparées. Après une nouvelle interaction sur le pupitre vide, le stock du sac reste identique. Une reprise près du tapis puis la transmission octroient un antidote et inscrivent le registre original dans le journal. Une branche distincte vérifie la copie radio sans visite.

## Toits et caves

Les terrasses accessibles sont des hypothèses de jeu. Un escalier dessert les toits plats estimés de certaines habitations à un ou deux niveaux. Le contour et la cote de la dalle restent ceux du bâtiment. Les garde-corps ajoutés font 1,54 m. La terrasse est à découvert et ne compte pas comme un refuge pour la nuit. L’ouverture reste à ciel ouvert. La servante rouge donne une pièce une seule fois, quand le budget et un accès libre le permettent. L’espace de circulation tient compte du récupérateur d’eau, du panneau solaire et du potager.

Dans Chrome, j47/walk, double et orleans, puis j50/flatiron, départ à 1,70 m devant une porte, ouverture et marche au clavier, fouille, fermeture du contexte de test, reprise et retour dans la rue. Les hauteurs relatives mesurées à l’arrivée sont de 3,60 et 5,30 m à Semoy, 3,10 m à Orléans et 5,10 m à Manhattan. Le déplacement à 1,36 m/s rendait le délai de six secondes trop court en montée. Le contrôle final conserve la pente originale. La position de fouille doit être praticable devant la servante, ce qui évite de viser au-delà du bord du toit à Orléans. Le contrôle j48/equipped utilise une copie équipée à la reprise, avec préparation de l’étage en 1,6 ms sur un seul passage.

À Manhattan, le test j48/trace révélait une porte qui ouvrait sur une vitre. Une enveloppe générique de 3 203 m² doublait les volumes de trois immeubles. Avant de partager les emprises entre les cellules, le générateur retire les enveloppes basses sans usage précis couvertes par au moins deux volumes mesurés. La tolérance de surface résiduelle est de 0,05 % avec un plafond de 1 m². Les entrées observées, les cours et les socles non couverts sont conservés. Le contrôle j50/doors vérifie les trois immeubles, puis traverse le seuil de celui de huit étages. Les anciens objets liés à une enveloppe retirée ne sont pas transférés à un autre immeuble.

Une cave de 6,40 × 6,70 m est proposée sous un plain-pied si le soubassement offre déjà 2,46 m de dénivelé et que tous les triangles de terrain dans la zone restent au-dessous. Elle ne modifie ni le terrain ni les emprises. Le test de pente fictive vérifie la descente, la reprise, la montée et le parcours d’un infecté. Le rendu Chrome j51 utilise la géométrie du jeu sous un éclairage simplifié. Aucune cave vérifiée à une adresse réelle.

## Fenêtres du refuge

L’atelier du tapis propose deux planches par fenêtre compatible avec un coût global de deux planches et une pièce. Chaque fenêtre conserve ses propres dégâts. Les cales restent réservées aux portes. Si un rôdeur alerté se trouve à portée d’une fenêtre au rez-de-chaussée, il peut arracher les protections puis faire céder le vitrage. Les impacts sont contrôlés au moment du contact. Le bruit du verre attire d’autres infectés. La fenêtre ne devient pas un itinéraire pour eux. Ils reprennent leur recherche de porte. Chaque cellule contenant du verre cassé reçoit un seul lot d’éclats, libéré à la réparation de la dernière vitre ou au déchargement.

Dans j58/glass, contrôle à Semoy sur une maison de treize fenêtres. Le test fournit les matériaux, place un rôdeur à un mètre de la baie et prépare l’horloge. Les commandes ordinaires de l’atelier installent la protection. Un saut alerte le rôdeur. Les trois écritures successives conservent la perte de la première planche, celle de la seconde puis la vitre brisée. Les douze autres fenêtres et les cales de porte restent intactes. Après reprise au matin dans un nouveau contexte, la réparation du vitrage laisse les protections à refaire. Une seconde reprise au tapis permet de les remplacer. Images dans preuves/Fenetre.jpg. Le test j56 n’a pas fini sa reprise. Une capture a manqué le deuxième impact en j57, d’où le contrôle supplémentaire sur les écritures en j58.

## Vue conducteur et comportement des voitures

Avec C, la compacte affiche deux cadrans turquoise, le break reprend des tons ambrés et le taxi utilise un panneau numérique. Le régime suit les mêmes rapports que le synthétiseur audio. Les avertissements portent sur l’essence, la batterie, le moteur et les pneus. Le coffre du véhicule se gère depuis B à l’arrêt et à l’extérieur. Le chargement est pris en compte à la montée dans le véhicule. Ce sont des valeurs de jeu, sans lien avec les caractéristiques des véhicules photographiés.

| Modèle | Masse de jeu à vide | Coffre | Adhérence de base | Accélération à vide sur sol sec, m/s² |
|---|---:|---:|---:|---:|
| Compacte | 1 120 kg | 18 kg | 1 | 4,00 |
| Break | 1 490 kg | 38 kg | 0,96 | 3,44 |
| Taxi | 1 370 kg | 25 kg | 0,98 | 4,00 |

Les forces sont ajustées à la masse chargée. Les modèles gardent des empattements et des distances de freinage distincts. L’usure des pneus, la pluie et la neige continuent de modifier l’adhérence. Les tests de physique comparent accélération et freinage à vide et à pleine charge pour chaque carrosserie. Les réglages de météo sont contrôlés séparément. Le test sonore j108/sound.log donne 97, 92 et 94 Hz à 18 km/h sous accélération, un niveau plus faible à bord et un signal nul moteur en panne à l’arrêt et en sourdine. Écoute synthétisée dans Chrome, fichier preuves/Moteurs.wav. Géométries, affichages et sons de ce lot sont générés en code avec les outils déjà intégrés.

Les essuie-glaces s’activent selon les précipitations et reviennent en bas à la fin du cycle. Les trois rétroviseurs recadrent une seule vue arrière de 384 × 112 au maximum sur 56 m. Leurs angles sont approximatifs. La vue est rafraîchie environ onze fois par seconde en roulant, six sous charge, cinq à l’arrêt la nuit et une de jour. Le réglage des miroirs au pixel près, le nettoyage des gouttes et la prise du volant par les mains restent à travailler.

Le premier rendu hors écran j108 pouvait bloquer plus d’une seconde en roulant. Une trace de diagnostic distincte indique 140 ms de compilation d’un matériau de bâtiment. La capture j109 se faisait dans le tampon principal mais le miroir restait noir. Cette version est exclue des résultats. J110 utilise le format de la surface affichée et décode ensuite la couleur. Le test vérifie sur capture que la surface du miroir est lumineuse et contrastée au départ et au freinage. Sur la 5ᵉ Avenue, le taxi jaune apparaît du bon côté après le déplacement et reste présent après rechargement. Une tentative de diagnostic j109 n’a pas atteint le jeu en 40 s.

Mesures de conduite sur la 5ᵉ Avenue. Chrome 158, Metal, Apple M1, définition fixe de 1 200 × 750, vue conducteur de la compacte, graine 42, heure de départ 78 s, ciel clair. Le véhicule est placé sur la route à partir d’une sauvegarde préparée. La trajectoire utilise les commandes du jeu. Vitesse maximale de 62 km/h, quatre changements de cellule et 0 ms d’attente du terrain dans chaque cas.

| Trajet | FPS | p95 / p99, ms | Pauses > 50 ms | Pire intervalle, ms | GPU p95, ms | CPU rendu p95, ms |
|---|---:|---:|---:|---:|---:|---:|
| j105 · référence 1 | 58,82 | 16,7 / 16,8 | 3 | 116,6 | 12,69 | 4,9 |
| j105 · référence 2 | 60,00 | 16,7 / 16,8 | 0 | 16,8 | 12,58 | 3,9 |
| j108 · premier miroir | 46,73 | 16,8 / 50,0 | 6 | 1 216,6 | 22,27 | 9,3 |
| j110 · corrigé 1 | 59,14 | 16,8 / 16,8 | 1 | 183,3 | 15,05 | 7,7 |
| j110 · corrigé 2 | 59,21 | 16,8 / 16,8 | 1 | 83,3 | 14,35 | 5,9 |

Même sortie, reprise dans la voiture, position, identité, état, batterie et cinq pièces au coffre vérifiés pour les deux trajets j110. Le premier trajet j110 présente la plus longue interruption des deux versions retenues. Sur deux essais, aucune preuve d’un gain de cadence par rapport à la référence sans reflet. Le GPU et le CPU de rendu coûtent davantage avec le miroir. Mesures dans j105/cabin5 et ride, j108/cabin5, j110/ride et ride2. Synthèse dans preuves/Conduite.csv. Aucune mesure séparée de VRAM.

À l’arrêt dans le quartier fictif, deux passages alternés par version sur j105 et j108, puis un sur j110. Compacte de jour et taxi de nuit sous l’orage, 240 intervalles par essai, cadence arrondie à 60 images/s, p99 à 16,8 ms. Les résultats à l’arrêt ne décrivent pas une traversée. Voir preuves/Habitacles.csv. Les deux autres captures de jour, break et taxi, sont issues de j108.

La portière reste ouverte pendant le passage. Le survivant fait un pas de côté si le volume de collision le permet et les commandes restent disponibles. Les deux prises enregistrées à proximité montrent un meilleur dégagement du battant dans le quartier fictif. La transition vers le siège reste simulée. La main vise un point estimé sur le battant à la remontée. Il peut rester des intersections, en particulier si l’on entre par une position éloignée ou si l’on repart sans attendre. Extraits muets preuves/Conduite.mp4 et Portieres.mp4.

Dans j114/contacts.csv, le test sur le quartier fictif prépare chaque carrosserie et le côté de sortie préféré. Le jeu valide le dégagement, puis le personnage remonte avec E. Six prises sur trois modèles, les deux bras testés. Pour chaque prise, quatre images avant une rotation de 0,05 rad montrent la paume à moins de 25 mm du point estimé. Premier contact entre 202 et 213 ms. Le plus grand des six écarts minimaux vaut 12 mm. Cette mesure ne garantit ni le placement des doigts sur une poignée réelle ni une prise sur le volant. Le mouvement est omis quand le personnage est trop loin ou le passage encombré.

Le premier contrôle sonore isolait le moteur. Dans j115/before.log, le mixeur de rue ajoutait encore une deuxième motorisation, même à l’arrêt en panne. Après suppression, à météo calme et sans souffle, le niveau efficace à l’arrêt passe de 0,0253 à zéro. En roue libre à 18 km/h il reste 0,00094 de roulement. Le test Chrome couvre désormais les deux circuits ensemble. Les trois extraits produits avec ce contrôle sont identiques au fichier Moteurs.wav.

## Atelier du véhicule

Le scénario service de j65, repris sur j66, part d’une place du quartier fictif. Le test ouvre le coffre, conserve son contenu puis prépare un break avec batterie vide, moteur à 15 % et pneus à 35 %. Entrée refusée, remplacement de la batterie, révision, pneus, entrée et repos de dix secondes à l’arrêt. À la fin du test, le besoin de sommeil est sous 1 %, le coffre et l’identifiant sont conservés. Le scénario trunk couvre le ravitaillement. L’animation de portière dure environ 0,7 s.

## Garages

Une place libre est réservée au rez-de-chaussée derrière une ouverture de garage jouable de 2,35 m ou plus. Le marquage demande une emprise disponible de 2,36 × 4,88 m, dégagée des trous et de l’escalier. La rampe extérieure suit le terrain des deux côtés avec une pente maximale de 16 % sur 1,50 m au plus. Les seuils de 9 cm ou moins conservent leur traitement initial. Les essais de j38/walk-apron.log contrôlent la pente, les dévers, une cour, une porte latérale et le passage dans les deux sens avec le moteur de déplacement. Le premier test a révélé un bord trop haut malgré un centre acceptable. Les deux bords sont désormais vérifiés.

Dans les cinq fenêtres de j38/bays.log à Semoy, Orléans et Manhattan, aucune baie visitée ne justifiait un marquage. Les images j38/garage, stall et ramp sont des rendus de contrôle sous Chrome sur un garage **fictif**, avec les générateurs du jeu, un éclairage simplifié et une baie ouverte de 3 m. Le cas d’un parking réel à plusieurs niveaux reste à vérifier.

Quand les données indiquent un garage à étages avec une entrée carrossable, le générateur cherche une bande libre d’environ 4,38 m de large. Il vérifie la cour, les autres ouvertures, les dégagements de l’escalier indépendant et la hauteur disponible. Les niveaux explicites du bâtiment priment sur le nombre de niveaux du stationnement. Sans voie reliée, aucune rampe n’est déduite du seul nombre d’étages. Le modèle dessert une place au premier étage. Les autres niveaux restent piétons.

Le test de j55 combine deux contrôles. Le premier part de propriétés de bâtiment et d’un graphe de rues fictifs. L’autre fait passer une compacte, un break et un taxi dans les deux sens sur une pente maximale de 15 % avec raccords à 7,5 %. Le rendu de j55/restore utilise une seule compacte et le moteur de conduite dans Chrome, une porte déjà ouverte et une vitesse de manœuvre plafonnée par le test. Après freinage et restauration de l’état du véhicule en mémoire, la position reste à 3,908 m, soit 3,75 m au-dessus du rez-de-chaussée. Les cinq pièces du coffre sont conservées. Le personnage descend à l’étage, puis reprend la même voiture en marche arrière. Pas de rechargement du quartier dans ce contrôle.

## Façades hautes à Orléans

Le contrôle de la rue a révélé un volume presque aveugle à son extrémité. La nef est représentée par le fournisseur sur une seule rangée de fenêtres, le modèle ordinaire limite leurs hauteurs à 2,60 m. Pour les grandes nefs compatibles du profil Loire, le moteur dessine des baies hautes, des panneaux de bois, des pilastres et des rosaces. Les décors sont fictifs, les baies sont aveugles, les hauteurs et les emprises restent celles du modèle. La version détaillée laisse ouverts les accès jouables et ignore les murs mitoyens connus. La prévisualisation réutilise les proportions sur 340 sommets au maximum par face. La pente du parvis, la tour, la silhouette de la toiture et la fidélité des ornements restent à travailler. Vues de contrôle j23/cat et j24/mid, puis j27/church-run et j27/mid. Les mesures de rue sont distinctes des vues fixes.

## Coût des infectés

Sur la version j67 après les corrections d’appui et de compilation, le test repart au septième soir sur la 5ᵉ Avenue sous l’orage. Sur les 19 échantillons, les quatre secteurs conservent 41 infectés au total. Au maximum, 15 sont simulés localement. Le personnage a parcouru 115,73 m avant la dernière capture et changé trois fois de cellule centrale. La reprise le situe à 117,60 m de son point de départ. Le dernier échantillon avant la pause est pris en courant. La position de reprise peut donc avancer légèrement. Journaux j67/sectors.json et j67/sectors.log. Le brouillard et le faible contraste limitent la visibilité des volumes lointains. Ce parcours ne valide pas les performances sur une machine plus modeste.

Dans j18/wave.json, sur 6 792 mises à jour individuelles, les compteurs cumulent 17,8 ms de perception, 192,4 ms d’animation, 516,4 ms de navigation et 535,5 ms pour 4 035 requêtes de collision. Ces durées se recouvrent. La vague en extérieur ne sollicite pas le guidage du mobilier. Ce relevé ne mesure pas un assaut simultané dans plusieurs pièces.

Sur le palier d’Orléans, j58/studios/navigation.json compte 5 227 mises à jour, dont 250 ms de perception, 164,4 ms d’animation, 408,4 ms de navigation et 354,6 ms de collisions. Le rôdeur préparé à 93 cm du panneau casse le 102 en six coups sans toucher le 101. Il est déjà à portée et n’a pas besoin de calculer de chemin. Dans j58/guide.log, le microtest Node séparé sur un couloir d’école fictif de 58 m donne 2,20 µs par appel avec une même destination et 58,25 µs avec des destinations alternées. Médiane de 32 lots de 256 recherches après quatre lots de chauffe. Coût du guidage seul, hors construction du plan.

## Choix techniques

Le moteur conserve la préparation par workers, les instances, les atlas, la sélection par distance, Meshopt, le chemin KTX2 disponible et la résolution adaptative hors mesure. Les collisions de sol restent actives avant l’arrivée du joueur. Aucun cache de données fournisseur supplémentaire. Les détails d’étage sont demandés à proximité, avec un budget par cellule. Les tests ne permettent pas d’isoler le gain de chaque technique. Les coûts de la horde j18 sur environ 12 s cumulent 516,4 ms de navigation, 17,8 ms de perception, 192,4 ms d’animation et 535,5 ms sur 4 035 requêtes de collision. Ces durées se recouvrent. Aucun recalcul de chemin intérieur sur ce parcours extérieur.

Le prototype de sélection de poses réduit l’écart moyen de 24,21 à 15,11 cm mais ne retient que deux poses sur les candidats. L’essai reste hors du jeu. Sur le microtest de 4 096 emplacements, 13 µs en JavaScript, 9,2 µs en WebAssembly et 500 µs avec soumission et retour WebGPU. Ce seul calcul ne justifie pas un changement du moteur. Mesures dans motion.log et compute.log.

[Audio et licences](../v2/demo/assets/audio/SOURCES.md) · [Personnages](../v2/demo/assets/characters/SOURCES.md) · [Mobilier et véhicules](../v2/demo/assets/streets/SOURCES.md) · [Données de Manhattan](VOIRIE_MANHATTAN.md). Les nouveaux meubles et l’habitacle sont générés en code. Sculta n’était pas disponible en ligne de commande. Les quatre nouveaux sons de neige proviennent de Corsica_S et Iwan Gabovitch sous CC0.

## Contrôles et reproduction

- J105, journal later.log et six captures dans later. Profil isolé sur disque à Semoy, progression accélérée, fermeture et réouverture de Chrome au jour 4, étapes des jours 6 et 14, maintien du phare au jour 30, puis historique et choix conservés au jour 31. L’autre décision est vérifiée en simulation. La vue du sac au jour 4 tient sur 390 pixels de large.
- J105, journal after.log. Après la série complète, le scénario d’infection a été rejoué en ajoutant un rechargement après la défaite. La sauvegarde reste marquée perdue et Continuer reste désactivé.
- Le carnet local a été relu dans Chrome à 390 pixels de large. Il contient 116 images, 12 vidéos décodées et trois fichiers audio. Les séquences ont été enregistrées à plusieurs étapes du développement. Le contrôle final de la chaise est dans j105/chair et celui de l’attaque de fenêtre dans j102/window.

- 748 tests du noyau et de la démo et 419 tests des adaptateurs au contrôle j125, sans échec ni test ignoré. Les tests comprennent le franchissement de la rampe, la cave, le toit, le filtrage des emprises et le battant de porte. Compilation de production réussie. Vite signale encore des morceaux JavaScript supérieurs à 500 ko. Les 15 scénarios de jeu dans Chrome passent sur la compilation de production j125 avec les protections de souris j129, journal j129/smoke.log. Sur les essais précédents, le contrôle de santé intervenait parfois après la première morsure et le délai entre deux actions ne tenait pas compte du plafonnement des images longues. Le test relève la santé dès l’entrée en jeu et attend 550 ms de simulation entre deux actions, avec les mêmes assertions finales. Le contrôle de la voiture en garage passe aussi après les changements de vitrage. Les quatre démarrages ont été repris après rechargement avec la sauvegarde principale de test intacte.
- Les deux écoles ont trois et quatre entrées générées. Une entrée par bâtiment a été traversée avec les commandes du jeu. L’approche et la position face au meuble ont été préparées. La grande aile dépassait la grille de 40 m et n’avait aucun chemin validé. Après extension et optimisation du parcours de grille, infirmerie, cantine et classe sont desservies. À emprise égale et sans meubles initiaux, le microtest Node passe de 3,16 à 2,76 ms, médiane de 32 essais après échauffement. En jeu, 20,6 et 18 ms pour les deux écoles et 7,2 ms pour le commerce sur le passage j22. Cette préparation ponctuelle peut dépasser une image à 60 Hz. La première tentative j20 se mettait en marche avant l’ouverture complète. Le test attend désormais 97 % d’ouverture.
- Dans le quartier de la rue Jeanne-d’Arc, un commerce a été traversé, avec zone de réserve, caisse, étage et rayon fouillé. Le test j22 vérifie l’identifiant du meuble effectivement fouillé. Un meuble haut peut bloquer la fouille et le débattement des battants dépend de la distance à la caméra. Le sprint de la rue Jeanne-d’Arc parcourt 452,11 m avant et 453,04 m après sur 11 cellules centrales. Les 10 captures par test sont comprises. Dans base/jeanne puis j27/jeanne, 59,32 puis 59,91 images/s, p95 de 16,7 ms, p99 de 16,8 ms et trois puis un intervalle supérieur à 50 ms. Un seul essai par version. Les intérieurs de tous les bâtiments de la rue n’ont pas été contrôlés. La galerie a été vérifiée au clavier et à 390 px sur j66, décodage de 65 images, lecture des neuf clips et de la piste stéréo comprise.
- Le test sonore envoie le même signal à gauche, à droite, avec obstacle, puis en sourdine. Niveaux efficaces respectifs de 0,219 / 0,057 puis 0,057 / 0,219 puis 0,007 / 0,027 puis 0 / 0. Un obstacle virtuel dans ce test active le filtre utilisé en jeu. Dans preuves/Canal7.wav, le son de rôdeur du jeu donne un niveau efficace gauche/droite de 749/533 puis 533/749. Après le son de porte, le même signal masqué à droite donne 252/345. Quatre événements rendus séparément en PCM stéréo 16 bits puis assemblés. Il ne s’agit pas d’une capture en direct.
- Les tests de G et T figurent dans le clip de fouille. Les tests de journée accélérée utilisent un foyer de référence par ville. Les identifiants sont propres aux tests. L’algorithme de génération est partagé.

Commandes depuis v2 avec Chrome, Node, uv et les accès cartographiques configurés. Utiliser un dossier de résultats privé, en dehors du dépôt.

```sh
export CHROMIUM_PATH="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
export ZERANA_TEST_ANGLE=metal
ROOT="$(mktemp -d)"
npm run check
node scripts/test-road-adapters.mjs
npm run demo:build
uv run --with playwright python tests/browser/game_streaming_smoke.py
npm run demo:build -- --mode driving-benchmark --outDir "$ROOT/Zerana/v2"
uv run --with playwright python tests/browser/survival_journey.py "$ROOT" "$ROOT/tests" semoy royale
uv run --with playwright python tests/browser/survival_on_foot.py "$ROOT" "$ROOT/tests" "$ROOT/foot" semoy royale
uv run --with playwright python tests/browser/survival_on_foot.py "$ROOT" "$ROOT/tests" "$ROOT/live" --live semoy
uv run --with playwright python tests/browser/survival_curb.py "$ROOT" "$ROOT/tests/royale" "$ROOT/kerb"
uv run --with playwright python tests/browser/survival_recovery.py "$ROOT" "$ROOT/recovery"
uv run --with playwright python tests/browser/survival_idle.py "$ROOT" "$ROOT/idle"
uv run --with playwright python tests/browser/survival_depth.py "$ROOT" "$ROOT/depth"
uv run --with playwright python tests/browser/survival_parking.py "$ROOT/parking"
uv run --with playwright python tests/browser/survival_secondary.py "$ROOT" "$ROOT/tests/semoy" "$ROOT/secondary"
uv run --with playwright python tests/browser/survival_chair.py "$ROOT" "$ROOT/tests/semoy" "$ROOT/chair"
uv run --with playwright python tests/browser/survival_stream.py "$ROOT" return22
uv run --with playwright python tests/browser/survival_workshop.py "$ROOT" "$ROOT/tests/semoy" "$ROOT/workshop"
uv run --with playwright python tests/browser/survival_window.py "$ROOT" "$ROOT/tests/semoy" "$ROOT/glass"
uv run --with playwright python tests/browser/survival_later.py "$ROOT" "$ROOT/tests/semoy" "$ROOT/later"
uv run --with playwright python tests/browser/survival_cases.py "$ROOT"
uv run --with playwright python tests/browser/survival_campus.py "$ROOT" "$ROOT/campus" --wings --services luneau bourg
uv run --with playwright python tests/browser/survival_campus.py "$ROOT" "$ROOT/marche" --trace --walk luneau bourg
uv run --with playwright python tests/browser/survival_campus.py "$ROOT" "$ROOT/orleans" jeanne
uv run --with playwright python tests/browser/survival_street.py "$ROOT" "$ROOT/rue"
uv run --with playwright python tests/browser/survival_street.py "$ROOT" "$ROOT/rue-sans-images" --no-shots
uv run --with playwright python tests/browser/survival_facades.py "$ROOT" "$ROOT/facades"
uv run --with playwright python tests/browser/survival_pane_approach.py "$ROOT" "$ROOT/tests/semoy" "$ROOT/vitre"
uv run --with playwright python tests/browser/survival_pane_approach.py "$ROOT" "$ROOT/tests/semoy" "$ROOT/approche" --walk
uv run --with playwright python tests/browser/survival_studios.py "$ROOT" "$ROOT/studios"
uv run --with playwright python tests/browser/survival_landing.py "$ROOT" "$ROOT/round"
uv run --with playwright python tests/browser/survival_bakery.py "$ROOT" "$ROOT/boulangerie" --steps
uv run --with playwright python tests/browser/survival_roof.py "$ROOT" "$ROOT/toit" semoy 345782737
uv run --with playwright python tests/browser/survival_roof.py "$ROOT" "$ROOT/terrasse" semoy 345783505 --equipped
uv run --with playwright python tests/browser/survival_roof.py "$ROOT" "$ROOT/orleans-toit" royale 113999082
uv run --with playwright python tests/browser/survival_roof.py "$ROOT" "$ROOT/flatiron-toit" flatiron 264645742
uv run --with playwright python tests/browser/survival_register.py "$ROOT" "$ROOT/tests/semoy" "$ROOT/register"
uv run --with playwright python tests/browser/survival_stream.py "$ROOT"
uv run --with playwright python tests/browser/survival_drive.py "$ROOT" "$ROOT/car"
uv run --with playwright python tests/browser/survival_drive.py "$ROOT" "$ROOT/volant" --cabin --verify-mirror
uv run --with playwright python tests/browser/survival_cabin.py "$ROOT" "$ROOT/cabines"
uv run --with playwright python tests/browser/survival_car_access.py "$ROOT" "$ROOT/portieres" --trace
for body in hatchback estate cab; do
  for side in -1 1; do
    uv run --with playwright python tests/browser/survival_car_access.py "$ROOT" "$ROOT/$body-$side" --body "$body" --side "$side" --no-video
  done
done
uv run --with playwright python tests/browser/survival_soak.py "$ROOT" "$ROOT/tests/semoy" "$ROOT/soak" 1830
node scripts/compare-stop-poses.mjs
node scripts/compare-survival-needs.mjs
node scripts/compare-indoor-guide.mjs
```

Avec le serveur de développement actif, lancer aussi les contrôles suivants.

```sh
uv run --with playwright python tests/browser/survival_engine.py http://127.0.0.1:5174/Zerana/v2/ "$ROOT/moteurs.wav"
uv run --with playwright python tests/browser/survival_audio.py http://127.0.0.1:5174/Zerana/v2/ "$ROOT/hurleur.wav"
uv run --with playwright python tests/browser/survival_summons.py http://127.0.0.1:5174/Zerana/v2/ "$ROOT/appel"
uv run --with playwright python tests/browser/survival_starts.py http://127.0.0.1:5174/Zerana/v2/ "$ROOT/starts"
```

Les commandes du [protocole Flatiron](IMMERSION_FLATIRON.md) couvrent en complément la grille et les sprints.
