# Référence de la gare d’Orléans et de Place d’Arc

Les générateurs communs traitent le quartier par défaut. Ce dossier conserve le relevé du hall et du parvis, les règles propres aux passages et aux dalles de Place d’Arc, l’arrivée piétonne dédiée et l’ancien profil local des balcons. Les données cartographiques habituelles et les autres catalogues régionaux restent disponibles.

Pour ouvrir la version de référence en parallèle de la démo, depuis la racine du dépôt :

```sh
ZERANA_DEMO_ORLEANS_SITE=1 npm --prefix v2 run demo:dev -- --port 5183
```

Le relevé du hall associe le bâtiment OpenStreetMap `118763273` à son emprise Mapbox et à l’emprise BD TOPO `BATIMENT0000000006211582`. Le profil transversal et la grille de terrain proviennent des rasters MNS et MNT du LiDAR HD sur le cadre Lambert-93 `618060,6756800,618392,6757130`. Le script [fit-station-survey.py](./fit-station-survey.py) recalcule ce profil et cette grille. Le [catalogue](./catalog/orleans-station.json) contient aussi les accès du hall. La façade vitrée est interprétée d’après les archives de la ville. [Emprise OpenStreetMap](https://www.openstreetmap.org/way/118763273) · [Notice architecturale de la Ville d’Orléans](https://www.orleans.fr/fileadmin/orleans/MEDIA/kiosque/ville_art_histoire/vdh_focus-architecture.pdf#page=27)

## Génération avec les données existantes

Les emprises restituent les grands volumes et les axes cartographiés restituent le réseau de surface. Les volumes classés comme gare ont des toits plats et aucun accès de gare renseigné. La référence donne au hall son toit en berceau et onze accès. Aux mêmes cotes de caméra, le passage bus et la liaison piétonne se retrouvent sous le terrain général. La comparaison dans le navigateur charge 25 cellules routières autour de chaque point de départ dans les deux modes, sans erreur signalée par le chargement des routes et des bâtiments.

1. Représenter les niveaux et leurs liaisons dans un format commun aux gares, centres commerciaux et échangeurs. Utiliser les tracés, emprises, entrées et attributs de niveau disponibles. Un croisement en plan relie deux tronçons seulement si les données indiquent un raccord.
2. Ancrer les profils aux altitudes mesurées lorsque les relevés en donnent. Échantillonner le terrain découvert et généraliser l’ajustement des toitures à partir des emprises et des hauteurs visibles. Pour un passage couvert ou une liaison intérieure, importer les cotes, ouvertures et connexions connues dans le même format.
3. Générer les rampes, dalles, murs de soutènement et portails à partir de ces profils. Réutiliser les [primitives de coupe communes](../../grade-separated-section.mjs) et les mêmes sections pour le rendu et les collisions.
4. Valider sur Place d’Arc et un second site avec des circulations sur plusieurs niveaux. Comparer les cotes aux mesures, les raccords aux limites des tuiles et la traversée de chaque liaison avant d’étendre la génération.
