# Mission Codex — Zerana, survivre dans sa propre ville

Travaille directement dans le dépôt Zerana ouvert dans l’espace de travail. Prends en charge la conception, le code, les assets, l’intégration, les essais en jeu, les corrections et la documentation. Tu as la liberté de choisir les solutions techniques compatibles avec ce projet. Commence par lire le code et mesurer l’existant, puis passe à l’implémentation dans la même session. Poursuis les étapes dans l’ordre sans attendre ma validation à chaque étape. Un plan, une maquette, un test isolé ou une capture arrangée ne suffisent pas à livrer une fonctionnalité.

## Expérience recherchée

Je veux pouvoir saisir mon adresse, reconnaître mon quartier, explorer ses bâtiments, y trouver des ressources, transformer une maison en refuge et constater chaque matin les conséquences de la nuit. Le joueur doit avoir une raison de ressortir dès le deuxième jour. Une décision prise le matin doit pouvoir changer le déroulement de la nuit.

Garde une identité originale. Inspire-toi de la crédibilité urbaine de GTA IV et V, de la narration par le décor de The Last of Us, de la profondeur de Project Zomboid, de la mobilité et de la tension de Dying Light, de la réactivité des commandes de Fortnite et du souci du détail de Red Dead Redemption 2. Crée tes propres personnages, interfaces, histoires et assets. Préserve l’échelle humaine et vise un rendu réaliste, lisible et fluide sur navigateur.

## Contraintes à préserver

- Conserve le monde géographique réel, Three.js et le fonctionnement actuel dans le navigateur. Respecte les emprises, les cours, les hauteurs connues, le relief, les voies, les trottoirs et les ouvertures observées. Les données mesurées priment sur les estimations. Identifie clairement les éléments inventés pour le jeu. N’infère aucune information personnelle sur les habitants.
- Aucun passant humain ni trafic automobile autonome en journée. Les véhicules abandonnés et la conduite par le joueur restent disponibles. Les zombies sont actifs uniquement la nuit. Préserve leur apparition hors champ, les embuscades, les réactions au bruit et à la vue, les portes destructibles, l’infection traitable et la disparition au soleil.
- Conserve « Un toit avant la nuit », la radio de Nadir, les deux perspectives, la caméra à la souris, le sac, les interactions existantes et les déplacements naturels du survivant. Toute modification d’une commande doit être expliquée en jeu.
- Développe des règles réutilisables à Semoy, Orléans, Manhattan et ailleurs. Évite les exceptions bâtiment par bâtiment. Les données locales documentées et les traitements propres aux fournisseurs restent possibles. Assure un repli jouable quand les données manquent.
- Travaille en local. Inspecte les modifications existantes, préserve-les et établis un point de restauration local du code et des fichiers de travail touchés avant toute modification importante. Aucun reset, nettoyage destructif, ajout à l’index, commit, push ni déploiement sans demande explicite. Ne touche pas à ma sauvegarde de jeu. Utilise des profils de test et des sauvegardes isolées.
- Utilise uniquement des ressources gratuites avec une licence compatible avec leur utilisation et leur redistribution dans Zerana. Vérifie et documente auteur, lien, licence, attribution et transformations. Évalue Sculta pour les composants modulaires si disponible. N’introduis aucun service payant supplémentaire. Ne divulgue aucune clé ni adresse privée.

## Départ et méthode

Lis les consignes du dépôt, README.md, docs/IMMERSION_FLATIRON.md, docs/VOIRIE_MANHATTAN.md et les scripts réellement disponibles. Examine notamment v2/demo/game, v2/demo/buildings, v2/demo/render, v2/demo/runtime, v2/demo/streaming, v2/src et les tests. Vérifie quelles fonctions sont déjà jouables. Réutilise les kits d’intérieur, les collisions, la sauvegarde, la météo, la lumière, les véhicules et le streaming existants.

Avant de modifier le rendu, conserve une version compilée de référence, enregistre les paramètres et filme ou capture les parcours de référence. Si une zone est inaccessible, documente la cause et poursuis les validations possibles ailleurs. Ne présente jamais un terrain synthétique comme un relevé réel.

Tiens à jour un court fichier de suivi dans docs avec les étapes, leur état, les preuves, les mesures et les problèmes encore ouverts. Après chaque étape, vérifie le jeu dans un navigateur, ajoute les tests de régression et corrige les défauts observés. Si une piste échoue, essaie une autre approche. Continue les travaux indépendants en cas de blocage. Ne déclare achevé que ce qui est intégré et vérifié.

## Première livraison jouable

Réalise d’abord une partie cohérente de trois jours à Semoy, puis rejoue-la sur une autre carte sans modifier le code. Utilise les bâtiments disponibles à proximité et prévois des alternatives quand un commerce précis manque.

1. Jour 1 — Établir un refuge, fouiller des pièces, déplacer les meubles, sécuriser les accès et survivre à la première nuit. Préserve les conditions de réussite actuelles.
2. Jour 2 — Au réveil, montrer les dégâts et proposer une sortie utile via Nadir. Le joueur peut chercher des vivres ou des matériaux, choisir son itinéraire, revenir stocker ses trouvailles et améliorer le refuge. La nuit suivante doit tenir compte de son choix.
3. Jour 3 — Recevoir un signal radio lié à un lieu accessible. Donner plusieurs moyens de s’y rendre, une conséquence persistante et une piste pour la suite. Si le joueur ignore le signal, la survie continue.

Vérifie une sauvegarde et une reprise au milieu de chaque journée, après une intrusion, après un changement de cellule et après la mort. Cette première livraison sert de base pour poursuivre tous les chantiers ci-dessous.

## 1. Intérieurs procéduraux complets

Construis un générateur déterministe de plans à partir de l’emprise utilisable de chaque étage. Respecte les trous, murs mitoyens, façades, ouvertures, paliers, hauteurs libres et volumes irréguliers. Réserve d’abord les circulations, escaliers, débattements de portes et passages du joueur. Puis distribue les pièces et enfin les meubles. Utilise les dimensions de la capsule réelle pour vérifier le chemin entre entrée, objectifs, objets utiles et sortie. Les zombies doivent pouvoir emprunter les chemins autorisés.

- Maisons et appartements — entrée, séjour, cuisine, chambres, sanitaires, rangements, garage si compatible.
- Immeubles — hall, boîtes aux lettres, circulation commune, appartements distincts et escaliers.
- Écoles — salles de classe, cantine, sanitaires, infirmerie et couloirs.
- Commerces et pharmacies — vitrines, comptoir, rayons, réserves, caisses et espaces réfrigérés adaptés.
- Hôpitaux — accueil, urgences, chambres et locaux de soins.
- Hôtels — réception, casiers à clés, couloirs et chambres.
- Bureaux — accueil, bureaux ouverts, salles de réunion et archives.
- Parkings et bâtiments industriels — accès, rampes si la pente le permet, stationnement, atelier et locaux techniques.

Ajoute les étages meublés, caves et toits lorsque la géométrie et les accès le permettent. Prévois une variante compacte pour les petites emprises. Simplifie un plan impossible avant de renoncer à une pièce. Évite les salles inaccessibles, les cloisons devant les fenêtres et les clôtures traversant les bâtiments.

Génère les pièces progressivement à l’approche et selon la visibilité. De loin, conserve l’illusion derrière les vitrages. Teste les transitions porte ouverte et vitre cassée. Donne des identifiants persistants aux pièces, meubles et conteneurs. Préserve les objets déplacés et les fouilles lors des changements de détail.

## 2. Collecte, inventaire et fabrication

Crée des ressources cohérentes selon les lieux. Une cuisine fournit des vivres, une pharmacie des soins, une école des piles et fournitures, un garage des pièces et outils, un entrepôt des matériaux. Varie la rareté selon le quartier, les jours écoulés et les fouilles déjà réalisées. Garantir une solution accessible aux besoins indispensables, même dans une zone rurale.

Permets de fouiller tiroirs, armoires, réfrigérateurs, caisses et coffres de véhicules. Anime l’ouverture, indique clairement un contenant vide et rends les actions interruptibles. Une interruption, un double clic ou une reprise ne doit jamais dupliquer ni perdre des objets. Préserve les emplacements rapides.

Ajoute empilement, encombrement raisonnable, transfert rapide entre sac, véhicule et refuge, équipement, réparation et fabrication. Commence par des recettes utiles telles qu’un pansement, un rangement, une lampe, un récupérateur de pluie et une réparation de fenêtre. Affiche les composants disponibles, les manques, le résultat et le temps nécessaire.

Fais évoluer faim, soif, sommeil, fatigue, température, stress, infection et blessures. Rends leurs effets perceptibles par les gestes, le son et des indications discrètes. Évite la multiplication de jauges permanentes. Mesure la fréquence des interruptions et ajuste les besoins pour laisser du temps à l’exploration.

## 3. Refuge modifiable et persistant

Permets au joueur de s’établir dans une habitation compatible, d’y revenir et d’aménager plusieurs refuges secondaires. Ajoute placement, rotation, déplacement, démontage, récupération et réparation du mobilier. Prévisualise les collisions et explique les placements invalides. Protège les escaliers, le passage utile et les sorties indispensables.

Implémente barricades de fenêtres, portes renforcées, rangements, couchages, éclairage, batteries, panneaux solaires, récupération d’eau, potager et alertes sonores. Relie-les à la météo, aux coupures de courant, au bruit et à l’usure. Donne aux objets un impact réel sur la nuit. Les protections doivent pouvoir céder et laisser des dégâts visibles à l’aube.

Versionne les sauvegardes. Conserve des changements locaux associés à des identifiants géographiques stables. Gère les limites de stockage, les données partielles, les migrations et les interruptions d’écriture. Teste une ancienne sauvegarde, une reprise après fermeture complète et un retour dans un quartier précédemment déchargé.

## 4. Progression et radio de Nadir

Crée un système d’objectifs conditionnels avec prérequis, lieux candidats, récompenses, conséquences et alternatives. Vérifie qu’un lieu et ses objets de mission sont accessibles avant de le proposer. Une ressource déjà rapportée doit pouvoir valider l’objectif. La survie libre continue même après une mission manquée.

Développe une progression de référence modulable sur trente jours. Les jours 1 à 3 suivent la première livraison. Les jours 4 à 6 introduisent recherche de soins, remise en état d’un véhicule et autonomie électrique. Le jour 7 apporte une première grande horde. Les jours 8 à 10 mènent à un signal et un ancien centre d’évacuation. Le jour 14 apporte une crise sanitaire, le jour 21 des indices sur l’infection et le jour 30 une décision durable pour le quartier. Prévois plusieurs issues et la poursuite de la partie.

Écris des messages radio courts, des notes et des indices visuels en français. Préserve la liberté du joueur. Évite les répétitions d’objectifs et les trajets identiques. Ajoute des événements liés au monde tels qu’une panne, une alarme lointaine, une tempête, une réserve pillée ou un appel interrompu.

## 5. Zombies et hordes

Fais évoluer les comportements existants vers des dormeurs, rôdeurs, coureurs, hurleurs, rampants, colosses et traqueurs reconnaissables à leurs mouvements et à leurs sons. Donne à chacun des forces, des limites et des signes que le joueur peut comprendre. Équilibre leur apparition selon les nuits, le lieu et les possibilités de fuite.

Développe la mémoire de la dernière position observée, la recherche après perte de contact, les obstacles, les escaliers, les portes, la coordination et les bruits transmis entre pièces. Empêche la détection à travers les murs opaques, les apparitions à vue et les attaques à travers un étage ou une porte intacte.

Simule les hordes lointaines à coût réduit par secteur. Conserve les effectifs et les déplacements lors du passage à la simulation locale. Vérifie qu’une même horde ne se duplique pas et qu’elle ne disparaît pas en franchissant une cellule. À l’aube, respecte la disparition solaire. Mesure le coût des recherches de chemin, des animations, de la perception et des collisions.

## 6. Direction artistique, végétation, lumière et son

Donne l’impression d’une ville abandonnée depuis plusieurs mois. Définis un degré d’abandon stable par quartier et par bâtiment. Combine herbes entre les dalles, lierre, feuilles, poussière, traces d’humidité, affiches, vitrines abîmées, meubles renversés et scènes d’évacuation. Évite les motifs répétés et les objets qui flottent ou bloquent les entrées. Conserve les repères géographiques. Réserve les dégâts importants aux volumes pour lesquels rendu, navigation et collisions peuvent rester cohérents.

Enrichis les kits architecturaux régionaux, relief des fenêtres, matériaux, corniches, équipements techniques et silhouettes lointaines. Varie les arbres, les strates végétales, le vent et les saisons. Améliore ombres de contact, lumière indirecte, reflets, pluie, brouillard et adaptation intérieur-extérieur. Vérifie la lisibilité nocturne sans éclairer artificiellement tout le quartier.

Étends la bibliothèque de sons enregistrés et le son spatial. Différencie matériaux, volumes intérieurs, étages, ouvertures, vent, respiration, véhicule et distance des zombies. Teste au casque la direction d’une menace et l’effet d’une porte qui se ferme. Respecte les réglages audio, la pause et la mise en sourdine.

## 7. Personnage et interactions

Préserve le squelette et les appuis déjà travaillés. Évalue le motion matching sur les animations compatibles disponibles. Compare le résultat et le coût avec les transitions actuelles avant de l’adopter. Améliore départs, arrêts, demi-tours, déplacement latéral, sprint, pentes, marches, regard, inertie du sac, fatigue et boiterie.

Ajoute accroupissement, déplacement furtif, fouille, manipulation de meubles, ouverture de rideaux, franchissement des fenêtres adaptées, escalade de murets et réactions physiques aux chutes. Aligne les mains et les pieds avec le monde par cinématique inverse. Ajoute des vêtements modulaires compatibles et des chutes physiques avec une variante légère à distance.

Vérifie au ralenti le trajet depuis un départ arrêté jusqu’à la boulangerie de Semoy, avec virage serré, marches, ouverture de porte et interaction intérieure. Contrôle les deux caméras, le glissement des pieds et les traversées de géométrie.

## 8. Véhicules

Améliore les modèles, les roues, la direction, les suspensions, les habitacles, les feux, les portières, les animations d’entrée et de sortie et les sons de moteur. Différencie les véhicules par leur masse, leur adhérence et leur capacité de stockage. Rends les coffres utilisables et ajoute ravitaillement, batteries, pneus, réparations, panne et possibilité de dormir dans un véhicule adapté.

Vérifie les sorties près d’un mur, les virages, les trottoirs, les sols mouillés, la neige et la reprise en conduite après plusieurs cellules. Une voiture déplacée conserve son emplacement, son état, ses objets et son identité. Évite de recréer son exemplaire initial au rechargement.

## 9. Performances et généralisation

Mesure chaque chantier. Vise 60 images/s sur la machine de référence et 30 images/s sur une configuration plus modeste clairement documentée. Ne promets aucun minimum universel.

Profile d’abord les coûts CPU, GPU, mémoire, réseau et génération. Évalue le regroupement des volumes lointains, les instances, les atlas, Meshopt, KTX2, le masquage des objets occultés, le préchargement selon la vitesse et la direction, les workers, le cache persistant versionné et la résolution dynamique. Le cache doit respecter les conditions du fournisseur. Active les collisions en avance sur la trajectoire, y compris à grande vitesse, et conserve l’ancien sol jusqu’à ce que le suivant soit prêt.

Évalue WebGPU et WebAssembly sur des tâches mesurées, en gardant un chemin compatible avec le navigateur actuel. Adopte seulement les optimisations dont le gain est démontré. Compare la qualité à résolution fixe avant d’utiliser la résolution adaptative en jeu. Surveille les fuites après des allers-retours entre quartiers.

## Validation et livrables

Reprends les commandes du dépôt et adapte-les aux changements réels. Depuis v2, utilise notamment les vérifications suivantes lorsque les prérequis sont disponibles.

```sh
npm run check
node scripts/test-road-adapters.mjs
npm run demo:build
uv run --with playwright python tests/browser/game_streaming_smoke.py
uv run --with playwright python tests/browser/flatiron_benchmark.py --require-skyline --demo --case road --grid --output /tmp/zerana-flatiron-grid
uv run --with playwright python tests/browser/flatiron_benchmark.py --case run5 --case run22 --output /tmp/zerana-flatiron-jour
uv run --with playwright python tests/browser/flatiron_benchmark.py --case run5 --case run22 --night --weather storm --output /tmp/zerana-flatiron-nuit
```

- Semoy — boulangerie, place, écoles, habitations, refuge et parcours complet sur trois jours. Vérifie les emprises, le passage des portes, les clôtures, les escaliers, les chambres et la reprise après une nuit.
- Orléans — rue Royale et une rue entière du centre. Contrôle les façades continues, les commerces, les murs mitoyens et la génération sans réglage individuel.
- Manhattan — quartier de 500 × 500 m autour du Flatiron, 100 cellules et 180 raccords de terrain. Reprends les deux sprints de 42 secondes sur la 5ᵉ Avenue et la 22ᵉ Rue. Ajoute une traversée rapide en voiture, un retour et des séquences de nuit avec une horde.
- Simule les trente jours pour tester la progression, les alternatives et la persistance. Distingue clairement la simulation accélérée des parties réellement jouées. Effectue une session continue de 30 à 60 minutes pour évaluer la stabilité.
- Compare avant et après à matériel, navigateur, résolution, graine, heure, météo, trajet et caméra identiques. Sépare cache froid et cache chaud. Effectue si possible trois répétitions par scénario. Conserve les mesures brutes, les médianes, le temps jusqu’à la prise de contrôle, le chargement complet, les FPS, les intervalles p95 et p99, les pauses supérieures à 50 ms, les changements de cellule, les coûts CPU/GPU, les appels de rendu et la mémoire disponible. Indique les mesures indisponibles.
- Inspecte réellement les captures. Un test vert peut encore cacher une caméra contre un mur, une route interrompue, un meuble qui flotte ou une porte inaccessible. Corrige les régressions et répète les essais concernés.

À la fin, fournis un lien local pour jouer, une liste courte des commandes et nouveautés, un comparatif visuel avant/après issu du jeu, des extraits de gameplay à vitesse normale et au ralenti, un tableau des performances, les résultats des tests, les sources et licences, ainsi que les limites restantes. Distingue les fonctionnalités intégrées, les prototypes, les éléments non vérifiés et les travaux encore nécessaires. Ne présente aucune amélioration comme terminée sur la seule base de son existence dans le code.

Commence maintenant par établir l’état initial, puis construis la première partie jouable de trois jours et poursuis les neuf chantiers.
