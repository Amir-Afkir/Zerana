# Zerana

Monde procédural basé sur des données géographiques réelles, rendu avec Three.js.

## Version web

[Ouvrir Zerana](https://amir-afkir.github.io/Zerana/) donne accès à la V2.
Les liens directs vers `/Zerana/v2/` restent utilisables.

Le jour, ouvre le carnet avec `J` pour faire des livraisons, des collectes, des
courses de taxi et des chronos sur les rues chargées. Le garage vend des voitures avec les crédits
gagnés en jeu. `V` appelle ta voiture, `E` permet d’y monter et `Espace` la freine.
`C` bascule de la vue à l’épaule à la vue subjective.

La chasse commence à la nuit. Frappe avec `F` et obtiens une prime toutes les
trois éliminations. Le Défi de la Loire se débloque après trois contrats, l’achat
d’une deuxième voiture et une prime de nuit. La progression se sauvegarde
localement dans le navigateur.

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
