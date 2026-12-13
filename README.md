# Zerana

Monde procédural basé sur des données géographiques réelles, rendu avec Three.js.

## Version web

[Ouvrir Zerana](https://amir-afkir.github.io/Zerana/) donne accès à la V2.
Les liens directs vers `/Zerana/v2/` restent utilisables.

Le jour, explore les maisons avec `E`, dégage le tapis et établis ton refuge.
La maison verte sur la mini-carte indique le chemin du retour. Fouille les
caisses en bois pour récupérer des planches. Devant une porte fermée ou
cassée, `R` consomme une planche pour la renforcer ou la réparer. Sur le
tapis d’un refuge fermé, une bouteille d’eau et une conserve permettent
d’attendre le soir.

La nuit, les zombies peuvent attendre derrière les façades. Ils réagissent
à la vue et au bruit, y compris celui des fouilles et des réparations.
Les dormeurs restent invisibles sur la mini-carte. Survis jusqu’à l’aube
et passe au moins 30 secondes dans ton refuge sécurisé pour réussir
« Un toit avant la nuit ».

La souris dirige la caméra. Le clic droit resserre la vue et `C` change
de perspective. `B` ouvre le sac, `X` la roue rapide et `Échap` la pause.
Les voitures garées s’utilisent avec `E` et se freinent avec `Espace`.
La progression reste dans le navigateur.

Le prototype historique est accessible depuis la branche `legacy/v1`, au commit
`0e06c350b6c3d07699600e0003609790d60661c4`.

```sh
npm ci
npm --prefix v2 ci
npm run dev
```

Le token **public** Mapbox `VITE_MAPBOX_API_KEY` est configuré dans `.env.local`
en local, et dans l'environnement GitHub `Production` pour le build. Une variable
Vite embarquée est visible dans le JavaScript du navigateur : ne jamais utiliser
un token privé. Sans clé Mapbox, la V2 démarre avec le quartier procédural hors ligne.

Pour essayer le [démonstrateur local du Flatiron](docs/IMMERSION_FLATIRON.md),
ajoute `?demo=flatiron` à l’adresse de la V2 sur le serveur de développement
avec Mapbox configuré. Le quartier utilise une sauvegarde indépendante.
Pour comparer la météo au même endroit, ajoute `&weather=storm` ou `&weather=snow`.

## Développement et validation V2

Le noyau CPU TypeScript reste indépendant de Three.js et du navigateur. Le renderer
et les adaptateurs navigateur sont isolés dans `v2/demo/`. Node 22/24 en CI.

```sh
npm --prefix v2 ci
npm --prefix v2 run check
```

Pour construire et servir le site Pages depuis un clone Git.

```sh
npm run build
npm run preview
```

Le build vérifie les fichiers publiés et produit un manifeste qui identifie le
commit et les empreintes des fichiers. Le workflow Pages publie `main` après les
tests, puis vérifie le commit servi par GitHub Pages.

## Références

- [Direction artistique et identité narrative](docs/ZERANA_DIRECTION_ARTISTIQUE.md)
- [Architecture normative fournie](docs/architecture/ZERANA_WORLD_ENGINE.md)
- [Historique des premières tranches](docs/REFONTE_STATUS.md)
- [Étape 3 : raster et altitudes](docs/REFONTE_STAGE3.md)
- [Étape 4 : préversion et état des validations](docs/REFONTE_STAGE4.md)
- [Historique de la préversion isolée](docs/adr/ADR-004-isolated-public-preview.md)
- [Guide du noyau](v2/README.md)
- [Guide des providers](v2/demo/RASTER_PROVIDER_GUIDE.md)

Les altitudes Mapbox sont des estimations, étiquetées `UNRESOLVED_DATUM_PREVIEW`.
