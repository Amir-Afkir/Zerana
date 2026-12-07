# Boutique Zerana

« Nouvelle partie » ouvre le choix de l’adresse de départ de la démo. L’entrée « Jeu complet » ouvre la modale d’achat, d’activation et de gestion de la licence. L’accès à l’édition complète passe par un compte vérifié par e-mail, un paiement de 19,99 € et une clé liée au compte. « Supprimer mon compte » révoque la licence et ferme toutes les sessions. Une référence de commande sans adresse est conservée pour traiter les notifications Stripe.

## Mise en service sur Vercel

1. Appliquer [schema.sql](schema.sql) à la base PostgreSQL. Passer son URL au serveur via `DATABASE_URL`.
2. Renseigner `ZERANA_SITE_URL` avec l’URL HTTPS canonique du jeu, chemin `/v2/` compris. Renseigner `RESEND_API_KEY` et `ZERANA_MAIL_FROM` avec l’expéditeur vérifié. Générer un secret stable propre à l’environnement avec `openssl rand -base64 32` et le stocker dans `ZERANA_LICENSE_SECRET`. Conserver ce secret pour permettre le renvoi des clés émises avant leur activation.
3. Renseigner `STRIPE_SECRET_KEY` et `STRIPE_WEBHOOK_SECRET` pour le même environnement Stripe. Configurer l’endpoint HTTPS `/api/zerana?action=webhook` pour les événements `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `charge.refunded` et `charge.dispute.created`.
4. Publier le build jouable de l’édition complète sur un hébergement HTTPS privé. Il doit servir ses fichiers uniquement avec l’en-tête `Authorization: Bearer …`. Renseigner l’URL de son répertoire racine, slash final compris, dans `ZERANA_FULL_GAME_ORIGIN`, et son secret d’accès dans `ZERANA_FULL_GAME_TOKEN`. Le build doit référencer ses ressources privées sous `/edition-complete/` ou via des chemins relatifs. Pour reprendre la démo, il doit lire la sauvegarde locale `zerana.save` sur la même origine.
5. Pour ouvrir les ventes, renseigner `ZERANA_SALES_ENABLED=1`. Laisser la variable désactivée pendant la préparation de l’édition complète. La démo fonctionne aussi sur l’hébergement statique GitHub Pages et l’ouverture de la boutique y affiche la disponibilité de l’édition.

Aucune variable de la boutique ne doit être préfixée par `VITE_`. Le webhook signé confirme l’achat et déclenche l’envoi de la clé. Un échec d’envoi laisse la commande payée et permet le renvoi de la même clé.

Le test d’intégration peut tourner avec `ZERANA_TEST_DATABASE_URL=… node --test server/commerce/service.test.mjs`. Il crée puis supprime un schéma temporaire et utilise des réponses Stripe, courrier et stockage simulées. Les liens de paiement et de courrier réels sont à valider avec les comptes de test avant l’ouverture.
