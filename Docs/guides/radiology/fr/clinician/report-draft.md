---
guideId: radiology.clinician.report-draft
taskId: rad.report.draft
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

# Rédiger et enregistrer un brouillon de rapport

> À faire relire par un locuteur natif avant publication (étapes de résultats, de diffusion ou financières).

## 1. Ce que vous allez faire

Démarrer le rapport d'un examen, rédiger technique, observations et impression, puis enregistrer le brouillon.

**À qui s'adresse ce guide:** Les radiologues et cliniciens rapporteurs.

**Résultat:** Le rapport affiche l'étape « Brouillon » et le brouillon est enregistré ; il est prêt à signer (voir le guide suivant).

## 2. Par où commencer

- **Chemin:** Radiologue
- **Ouverture rapide:** Cet onglet a sa propre adresse : le nom de l'onglet après le signe # (voir le lien direct dans l'en-tête du guide). La barre latérale a aussi un bouton de recherche (loupe) en haut pour trouver un écran par son nom.
- **Sur téléphone ou tablette:** Cette tâche est conçue pour un écran d'ordinateur avec la barre d'onglets complète. Sur téléphone, demandez à un collègue au poste de la terminer.

## 3. Avant de commencer

- Les images sont liées à l'examen (voir le guide des études) et le contrôle qualité est réussi.
- Permissions requises: `radiology.view`, `radiology.report`
- Interrupteurs à activer: `radiology.enabled`

## 4. Étapes

1. Ouvrez l'onglet « Radiologue » dans la barre latérale. Si la barre n'affiche que des icônes, survolez une icône pour voir son nom, ou développez la barre avec le premier bouton en haut.
2. Sélectionnez « Commencer le compte rendu ». Utilisez-le sur un examen portant l'étiquette « Prêt à être interprété ». Pour reprendre un brouillon existant, sélectionnez-le dans la liste.
3. Sélectionnez « Ouvrir les images ». Relisez les images dans la visionneuse, puis revenez au rapport.
4. Choisissez une mise en page, ou « Vierge ». Elle n'ajoute que des titres vides ; vous écrivez les observations dans « Modèle de compte rendu ».
5. Saisissez comment l'examen a été réalisé dans le champ « Technique ».
6. Saisissez ce que vous voyez sur les images dans le champ « Findings ».
7. Saisissez votre conclusion dans le champ « Conclusion ».
8. Sélectionnez « Enregistrer le brouillon ».

## 5. Quand votre écran est différent

- **Si votre centre exige une relecture par un confrère avant la signature** (après l'étape 8): Sélectionnez « Envoyer pour relecture par un confrère ».
- **Si le brouillon a été assisté par un outil d'IA:** Si un outil d'IA a aidé pour le brouillon, la page demande de confirmer que vous avez relu le contenu assisté par IA avant de continuer. Le diagnostic principal reste toujours votre propre lecture.
- **Si le rapport est déjà signé:** Un rapport signé ne se modifie pas ici ; le formulaire est en lecture seule. Utilisez le guide de l'addendum.
- **Si votre radiologie est un département d'un hôpital ou d'une clinique:** Dans un département d'hôpital ou de clinique, vous ne voyez que les rapports des examens de votre département.
- **Si vous n'avez pas la permission radiology.report:** Sans la permission de rapport, la liste reste vide et le formulaire est refusé.

## 6. Comment savoir que c'est réussi

- Une confirmation apparaît et la barre de progression reste sur « Brouillon ». Rouvrir le rapport montre ce que vous avez enregistré.

## 7. Corriger, annuler ou revenir en arrière

- Un brouillon peut être enregistré à répétition ; le dernier enregistrement est conservé. Un brouillon ne se supprime pas d'ici.

## 8. Problèmes fréquents

- **Ce que vous voyez:** « Les constatations et la conclusion sont obligatoires. »
  - **Cause probable:** Observations ou impression vides.
  - **Prochaine étape sûre:** Rédigez les deux, puis enregistrez.
- **Ce que vous voyez:** « Confirmez d'abord que vous avez relu le contenu assisté par IA. »
  - **Cause probable:** Le brouillon a été assisté par IA et vous n'avez pas confirmé votre relecture.
  - **Prochaine étape sûre:** Relisez le contenu, puis confirmez.
- **Ce que vous voyez:** « Seul le radiologue assigné peut faire cela. »
  - **Cause probable:** Le rapport est attribué à un autre radiologue.
  - **Prochaine étape sûre:** Demandez à votre administrateur de le réattribuer.
- **Ce que vous voyez:** « Quelqu'un d'autre a modifié ceci. Actualisez et réessayez. »
  - **Cause probable:** Quelqu'un a enregistré le rapport après votre ouverture.
  - **Prochaine étape sûre:** Rouvrez le rapport, vérifiez le dernier texte, puis refaites votre modification.
- **Ce que vous voyez:** « Vous n'êtes pas affecté(e) à ce service. »
  - **Cause probable:** Dans un département d'hôpital ou de clinique, vous ne pouvez agir que sur le travail de votre département.
  - **Prochaine étape sûre:** Demandez à votre administrateur de vous affecter au département, ou transmettez l'élément à une personne qui l'est.
- **Ce que vous voyez:** « Vous n'avez pas l'autorisation d'effectuer cette action. »
  - **Cause probable:** Votre rôle ne détient pas la permission pour cette action.
  - **Prochaine étape sûre:** N'essayez pas un autre compte. Demandez à l'administrateur de votre centre de vérifier votre rôle.

## 9. Guides liés

- [Ouvrir les images et lier la bonne étude](../technician/viewer-study.md)
- [Signer un rapport et le délivrer](../clinician/sign-release.md)

### Questions fréquentes

**La mise en page peut-elle rédiger mes observations ?**

« Un modèle n'ajoute que des titres de section vides. Les constatations sont toujours rédigées par le radiologue. »

**Dernière vérification:** 6d4334d · 2026-12-17

**Votre avis:** Un élément de ce guide ne correspond pas à votre écran ? Signalez-le à l'administrateur de votre centre ou à l'équipe d'assistance Kiorly, en indiquant le nom du guide et la version ci-dessus.
