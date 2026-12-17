---
guideId: radiology.clinician.share-report
taskId: rad.report.share
persona: clinician
product: radiology
locale: fr
dir: ltr
riskTier: clinical
reviewStatus: MACHINE_DRAFT
nativeReview: NEEDS_NATIVE_REVIEW
route: /app/#rad
deepLink: /app/#rad
sourceVersion: 6d4334d
lastVerified: 2026-12-17
lastVerifiedResult: SOURCE_CHECKED_NOT_RUN_LIVE
---

# Partager un rapport délivré par un lien limité dans le temps

> À faire relire par un locuteur natif avant publication (étapes de résultats, de diffusion ou financières).

## 1. Ce que vous allez faire

Créer un lien sécurisé vers le rapport scellé pour le patient, le prescripteur ou un tiers, avec une base de consentement enregistrée et une expiration.

**À qui s'adresse ce guide:** Le personnel ayant la permission de délivrance.

**Résultat:** Un lien existe sous « Liens existants » avec son destinataire, son expiration et son nombre d'ouvertures, et peut être retiré à tout moment.

## 2. Par où commencer

- **Chemin:** Radiologue
- **Ouverture rapide:** Cet onglet a sa propre adresse : le nom de l'onglet après le signe # (voir le lien direct dans l'en-tête du guide). La barre latérale a aussi un bouton de recherche (loupe) en haut pour trouver un écran par son nom.
- **Sur téléphone ou tablette:** Cette tâche est conçue pour un écran d'ordinateur avec la barre d'onglets complète. Sur téléphone, demandez à un collègue au poste de la terminer.

## 3. Avant de commencer

- « Le partage exige un consentement enregistré. Le lien ouvre uniquement le compte rendu scellé, expire et peut être retiré à tout moment. »
- Permissions requises: `radiology.view`, `radiology.release`
- Interrupteurs à activer: `radiology.enabled`

## 4. Étapes

1. Ouvrez l'onglet « Radiologue » dans la barre latérale. Si la barre n'affiche que des icônes, survolez une icône pour voir son nom, ou développez la barre avec le premier bouton en haut.
2. Vérifiez « Compte rendu » : sélectionnez le rapport délivré dans la liste.
3. Sélectionnez « Partager ».
4. Choisissez « Le patient », « Le clinicien adresseur » ou « Un tiers » dans « Qui ».
5. Choisissez « À la demande du patient », « Clinicien adresseur au dossier » ou « Legal requirement » dans « Base du consentement ».
6. Saisissez le nom de la personne qui a accepté le partage dans le champ « Who gave consent ».
7. Saisissez la durée de validité du lien, de 1 à 168 heures dans le champ « Lien valable (heures, de 1 à 168) ».
8. Sélectionnez « Créer le lien ». Copiez le lien maintenant : « Copiez ce lien maintenant. Il n'est affiché qu'une seule fois. »

## 5. Quand votre écran est différent

- **Si un lien doit être retiré** (après l'étape 8): Sélectionnez « Retirer ». Trouvez le lien sous « Liens existants » et confirmez la question.
- **Si le rapport est déjà délivré:** Seul un rapport délivré peut être partagé ; le lien n'ouvre que le rapport scellé.
- **Si vous n'avez pas la permission radiology.release:** Sans la permission de délivrance, « Partager » est refusé.
- **Si votre radiologie est un département d'un hôpital ou d'une clinique:** Dans un département d'hôpital ou de clinique, le partage avec le prescripteur référent est le cas habituel ; le patient peut aussi lire ses rapports délivrés dans son application.

## 6. Comment savoir que c'est réussi

- Le lien apparaît une seule fois dans la fenêtre. Envoyez-le vous-même à la personne ; l'application ne l'envoie pas à votre place.

## 7. Corriger, annuler ou revenir en arrière

- Retirez un lien avec « Retirer » et confirmez la question ; il cesse de fonctionner aussitôt et la ligne est marquée « retiré ».

## 8. Problèmes fréquents

- **Ce que vous voyez:** « Tick the consent box to continue. »
  - **Cause probable:** La base de consentement ou la personne qui a consenti est manquante.
  - **Prochaine étape sûre:** Remplissez les deux avant de créer le lien.
- **Ce que vous voyez:** « Seuls les comptes rendus délivrés peuvent être envoyés. »
  - **Cause probable:** Le rapport n'est pas délivré.
  - **Prochaine étape sûre:** Délivrez-le d'abord.
- **Ce que vous voyez:** « Choisissez entre 1 et 168 heures. »
  - **Cause probable:** La durée est hors de 1 à 168 heures.
  - **Prochaine étape sûre:** Saisissez un nombre de 1 à 168.
- **Ce que vous voyez:** « Vous n'avez pas l'autorisation d'effectuer cette action. »
  - **Cause probable:** Votre rôle ne détient pas la permission pour cette action.
  - **Prochaine étape sûre:** N'essayez pas un autre compte. Demandez à l'administrateur de votre centre de vérifier votre rôle.

## 9. Guides liés

- [Signer un rapport et le délivrer](../clinician/sign-release.md)

### Questions fréquentes

**La personne peut-elle ouvrir les images avec ce lien ?**

« Le partage exige un consentement enregistré. Le lien ouvre uniquement le compte rendu scellé, expire et peut être retiré à tout moment. »

**Dernière vérification:** 6d4334d · 2026-12-17

**Votre avis:** Un élément de ce guide ne correspond pas à votre écran ? Signalez-le à l'administrateur de votre centre ou à l'équipe d'assistance Kiorly, en indiquant le nom du guide et la version ci-dessus.
