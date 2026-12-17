---
guideId: radiology.technician.worklist-exam
taskId: rad.exam.perform
persona: technician
product: radiology
locale: fr
dir: ltr
riskTier: clinical
reviewStatus: MACHINE_DRAFT
nativeReview: NEEDS_NATIVE_REVIEW
route: /app/#tech
deepLink: /app/#tech
sourceVersion: 6d4334d
lastVerified: 2026-12-17
lastVerifiedResult: SOURCE_CHECKED_NOT_RUN_LIVE
---

# Réaliser un examen depuis la liste de travail du technicien

> À faire relire par un locuteur natif avant publication (étapes de résultats, de diffusion ou financières).

## 1. Ce que vous allez faire

Mener un examen du contrôle d'identité jusqu'à un contrôle qualité réussi, puis le transmettre au radiologue. Le guide s'arrête quand l'examen est prêt à être rapporté.

**À qui s'adresse ce guide:** Les manipulateurs et techniciens.

**Résultat:** L'examen est dans la liste de rapports du radiologue avec l'étiquette « Prêt à être interprété ».

## 2. Par où commencer

- **Chemin:** Technicien
- **Ouverture rapide:** Cet onglet a sa propre adresse : le nom de l'onglet après le signe # (voir le lien direct dans l'en-tête du guide). La barre latérale a aussi un bouton de recherche (loupe) en haut pour trouver un écran par son nom.
- **Sur téléphone ou tablette:** Cette tâche est conçue pour un écran d'ordinateur avec la barre d'onglets complète. Sur téléphone, demandez à un collègue au poste de la terminer.

## 3. Avant de commencer

- Le patient est enregistré et l'examen a été ouvert par l'accueil. Si la liste indique « Rien n'attend le technicien. », rien n'attend.
- Permissions requises: `radiology.view`, `radiology.acquire`
- Interrupteurs à activer: `radiology.enabled`

## 4. Étapes

1. Ouvrez l'onglet « Technicien » dans la barre latérale. Si la barre n'affiche que des icônes, survolez une icône pour voir son nom, ou développez la barre avec le premier bouton en haut.
2. Sélectionnez « Placer sur la machine réservée ».
3. Sélectionnez « Démarrer l'examen ».
4. Sélectionnez « Acquisition terminée ».
5. Sélectionnez « Contrôle qualité réussi ».

## 5. Quand votre écran est différent

- **Si vous avez la permission radiology.register** (après l'étape 1): Sélectionnez « Identité vérifiée ». Seulement après avoir vu la pièce d'identité du patient à la machine.
- **Si vous avez la permission radiology.screen** (après l'étape 1): Sélectionnez « Dépistage de sécurité ».
- **Si vous n'avez pas la permission radiology.screen:** La décision de dépistage de sécurité n'est pas la vôtre : quand un examen affiche « Dépistage de sécurité », transmettez-le à un radiologue ou clinicien de dépistage et ne continuez qu'une fois l'examen dépisté. Si le dépistage est suspendu, ne démarrez pas.
- **Si l'acquisition est incomplète:** Si l'acquisition est incomplète, utilisez « Marquer comme incomplet » au lieu de « Acquisition terminée » ; l'examen affiche alors « Demander une répétition », qui demande un motif avant de répéter l'examen.
- **Si les images ne correspondent pas à l'examen:** Si les images ne correspondent pas, l'examen s'arrête avec « Les images ne correspondent pas à ce patient ni à cette accession. Vérifiez-les auprès de l'archive avant de les rattacher. » Utilisez le guide des études pour le résoudre.
- **Si votre radiologie est un département d'un hôpital ou d'une clinique:** Dans un département d'hôpital ou de clinique, la liste n'affiche que les examens de votre département.
- **Si vous n'avez pas la permission radiology.acquire:** Sans la permission d'acquisition, les boutons sont refusés avec un message de permission.

## 6. Comment savoir que c'est réussi

- Après chaque action, la ligne de l'examen affiche une nouvelle étiquette d'état et le bouton suivant.

## 7. Corriger, annuler ou revenir en arrière

- Un contrôle qualité échoué s'enregistre avec « Contrôle qualité échoué » après confirmation. Un examen incomplet se répète avec « Demander une répétition » et un motif. Rien n'est supprimé.

## 8. Problèmes fréquents

- **Ce que vous voyez:** « L'examen ne peut pas encore commencer : vérifiez l'identité, le dépistage, l'adressage et la machine. »
  - **Cause probable:** L'identité, le dépistage, la demande ou la machine n'est pas prêt.
  - **Prochaine étape sûre:** Regardez l'étiquette d'état de l'examen et terminez d'abord l'étape manquante.
- **Ce que vous voyez:** « Ce n'est pas la bonne machine pour la réservation. »
  - **Cause probable:** L'examen est réservé sur une autre machine.
  - **Prochaine étape sûre:** Demandez à l'accueil de déplacer la réservation, ou utilisez la machine réservée.
- **Ce que vous voyez:** « Le contraste est arrêté pour ce patient. Seul un radiologue peut l'autoriser. »
  - **Cause probable:** Le produit de contraste est suspendu pour ce patient.
  - **Prochaine étape sûre:** Seul un radiologue peut le lever. Ne continuez pas avant.
- **Ce que vous voyez:** « Le contrôle qualité doit d'abord être réussi. »
  - **Cause probable:** Le contrôle qualité n'est pas réussi.
  - **Prochaine étape sûre:** Enregistrez d'abord le contrôle qualité.
- **Ce que vous voyez:** « Vous n'êtes pas affecté(e) à ce service. »
  - **Cause probable:** Dans un département d'hôpital ou de clinique, vous ne pouvez agir que sur le travail de votre département.
  - **Prochaine étape sûre:** Demandez à votre administrateur de vous affecter au département, ou transmettez l'élément à une personne qui l'est.
- **Ce que vous voyez:** « Vous n'avez pas l'autorisation d'effectuer cette action. »
  - **Cause probable:** Votre rôle ne détient pas la permission pour cette action.
  - **Prochaine étape sûre:** N'essayez pas un autre compte. Demandez à l'administrateur de votre centre de vérifier votre rôle.

## 9. Guides liés

- [Ouvrir les images et lier la bonne étude](../technician/viewer-study.md)
- [radiology.clinician.report-sign](../technician/radiology.clinician.report-sign.md)

### Questions fréquentes

**Pourquoi le bouton de dépistage ne fonctionne-t-il pas pour moi ?**

Le dépistage de sécurité est enregistré par une personne ayant la permission de dépistage, généralement le radiologue. Attendez que l'examen soit dépisté.

**Dernière vérification:** 6d4334d · 2026-12-17

**Votre avis:** Un élément de ce guide ne correspond pas à votre écran ? Signalez-le à l'administrateur de votre centre ou à l'équipe d'assistance Kiorly, en indiquant le nom du guide et la version ci-dessus.
