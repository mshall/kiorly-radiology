---
guideId: radiology.clinician.addendum
taskId: rad.report.amend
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

# Ajouter un addendum ou rectifier un rapport signé

> À faire relire par un locuteur natif avant publication (étapes de résultats, de diffusion ou financières).

## 1. Ce que vous allez faire

Démarrer une nouvelle version d'un rapport signé comme addendum ou rectification, avec un motif, et la faire passer de nouveau par la signature.

**À qui s'adresse ce guide:** Les radiologues.

**Résultat:** Une nouvelle version brouillon existe ; l'original signé reste inchangé.

## 2. Par où commencer

- **Chemin:** Radiologue
- **Ouverture rapide:** Cet onglet a sa propre adresse : le nom de l'onglet après le signe # (voir le lien direct dans l'en-tête du guide). La barre latérale a aussi un bouton de recherche (loupe) en haut pour trouver un écran par son nom.
- **Sur téléphone ou tablette:** Cette tâche est conçue pour un écran d'ordinateur avec la barre d'onglets complète. Sur téléphone, demandez à un collègue au poste de la terminer.

## 3. Avant de commencer

- Le rapport est signé. « Seul un compte rendu signé peut être révisé. »
- Permissions requises: `radiology.view`, `radiology.report`
- Interrupteurs à activer: `radiology.enabled`

## 4. Étapes

1. Ouvrez l'onglet « Radiologue » dans la barre latérale. Si la barre n'affiche que des icônes, survolez une icône pour voir son nom, ou développez la barre avec le premier bouton en haut.
2. Vérifiez « Compte rendu » : sélectionnez le rapport signé ou délivré dans la liste.
3. Sélectionnez « Rectifier ou ajouter un addendum ».
4. Choisissez « Addendum » pour ajouter une information, ou « Rectificatif » pour corriger le rapport dans « Type ».
5. Saisissez pourquoi le rapport est modifié dans le champ « Motif ».
6. Sélectionnez « Créer ».

## 5. Quand votre écran est différent

- **Si ** (après l'étape 6): Saisissez le nouveau texte de l'addendum ou de la rectification dans le champ « Findings ».
- **Si ** (après l'étape 6): Sélectionnez « Enregistrer le brouillon ». La nouvelle version est un brouillon. Signez-la et délivrez-la comme dans le guide de signature.
- **Si pas (le rapport est déjà signé):** Un brouillon non signé se modifie directement ; addendum et rectification n'existent que pour un rapport signé (« Seul un compte rendu signé peut être révisé. »).
- **Si le rapport est déjà délivré:** Si le rapport a déjà été délivré, la version d'origine reste telle qu'elle a été vue ; le patient ne voit la version corrigée qu'après sa délivrance.
- **Si vous n'avez pas la permission radiology.report:** Sans la permission de rapport, « Rectifier ou ajouter un addendum » est refusé.

## 6. Comment savoir que c'est réussi

- La fenêtre se ferme, une confirmation apparaît et le rapport s'ouvre comme nouveau brouillon.

## 7. Corriger, annuler ou revenir en arrière

- Avant « Créer », appuyez sur « Annuler ». Après la signature de la nouvelle version, toute autre modification exige un nouvel addendum ; rien n'est écrasé.

## 8. Problèmes fréquents

- **Ce que vous voyez:** « Seul un compte rendu signé peut être révisé. »
  - **Cause probable:** Seul un rapport signé peut être révisé.
  - **Prochaine étape sûre:** Modifiez plutôt le brouillon directement.
- **Ce que vous voyez:** « Un motif est obligatoire. »
  - **Cause probable:** La zone du motif est vide.
  - **Prochaine étape sûre:** Écrivez le motif, puis créez.
- **Ce que vous voyez:** « Un compte rendu signé ne peut pas être modifié. Créez un rectificatif ou un addendum. »
  - **Cause probable:** Une version signée ne se modifie pas en place.
  - **Prochaine étape sûre:** Utilisez le bouton addendum ou rectification.
- **Ce que vous voyez:** « Vous n'avez pas l'autorisation d'effectuer cette action. »
  - **Cause probable:** Votre rôle ne détient pas la permission pour cette action.
  - **Prochaine étape sûre:** N'essayez pas un autre compte. Demandez à l'administrateur de votre centre de vérifier votre rôle.

## 9. Guides liés

- [Signer un rapport et le délivrer](../clinician/sign-release.md)

### Questions fréquentes

**Quelle différence entre les deux types ?**

Un addendum ajoute une information ; une rectification corrige une erreur. Les deux conservent l'original.

**Dernière vérification:** 6d4334d · 2026-12-17

**Votre avis:** Un élément de ce guide ne correspond pas à votre écran ? Signalez-le à l'administrateur de votre centre ou à l'équipe d'assistance Kiorly, en indiquant le nom du guide et la version ci-dessus.
