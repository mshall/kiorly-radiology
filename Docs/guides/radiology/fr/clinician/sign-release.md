---
guideId: radiology.clinician.sign-release
taskId: rad.report.sign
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

# Signer un rapport et le délivrer

> À faire relire par un locuteur natif avant publication (étapes de résultats, de diffusion ou financières).

## 1. Ce que vous allez faire

Signer le rapport terminé sous votre nom, puis le délivrer pour que le patient et le prescripteur puissent le lire.

**À qui s'adresse ce guide:** Radiologues avec accréditation vérifiée et licence valide.

**Résultat:** Le rapport affiche « Signé » puis « Délivré ». La signature est réservée à une personne ; la signature automatique est refusée.

## 2. Par où commencer

- **Chemin:** Radiologue
- **Ouverture rapide:** Cet onglet a sa propre adresse : le nom de l'onglet après le signe # (voir le lien direct dans l'en-tête du guide). La barre latérale a aussi un bouton de recherche (loupe) en haut pour trouver un écran par son nom.
- **Sur téléphone ou tablette:** Cette tâche est conçue pour un écran d'ordinateur avec la barre d'onglets complète. Sur téléphone, demandez à un collègue au poste de la terminer.

## 3. Avant de commencer

- Le rapport contient observations et impression, et c'est votre rapport ou il vous est attribué.
- Votre accréditation professionnelle est vérifiée et votre licence n'est pas expirée.
- Permissions requises: `radiology.view`, `radiology.report`, `radiology.sign`, `radiology.release`
- Interrupteurs à activer: `radiology.enabled`

## 4. Étapes

1. Ouvrez l'onglet « Radiologue » dans la barre latérale. Si la barre n'affiche que des icônes, survolez une icône pour voir son nom, ou développez la barre avec le premier bouton en haut.
2. Vérifiez « Compte rendu » : sélectionnez le brouillon dans la liste ; la barre de progression affiche « Brouillon », « Signé » et « Délivré ».
3. Sélectionnez « Signer (radiologues uniquement) ». Confirmez la question « Signer ce compte rendu ? » « La signature scelle cette version sous votre nom. Après la signature, toute modification passe par un addendum ou un rectificatif. »
4. Sélectionnez « Délivrer ». Confirmez la question « Délivrer ce compte rendu ? »

## 5. Quand votre écran est différent

- **Si votre centre exige une relecture par un confrère avant la signature** (après l'étape 2): Sélectionnez « Approuver ». C'est fait par un second radiologue sur un rapport reçu dans « File de relecture par un confrère » ; l'auteur ne peut pas approuver son propre rapport. « Renvoyer à l'auteur » le renvoie avec un commentaire.
- **Si votre centre exige une relecture par un confrère avant la signature:** Votre centre exige une relecture approbatrice d'un autre radiologue avant la signature : « Une relecture favorable par un autre radiologue est requise avant la signature. » Envoyez le brouillon avec « Envoyer pour relecture par un confrère », attendez l'approbation, puis signez.
- **Si le rapport est déjà signé:** Après la signature, le formulaire est scellé. Le bouton « Délivrer » apparaît ; un rapport signé mais non délivré n'est pas encore lisible par le patient.
- **Si vous n'avez pas la permission radiology.release:** Si vous pouvez signer mais pas délivrer, arrêtez-vous après la signature et prévenez la personne qui délivre les rapports.
- **Si vous n'avez pas la permission radiology.sign:** Seul un radiologue avec une accréditation vérifiée peut signer : « Signer (radiologues uniquement) ». Les autres transmettent le brouillon.
- **Si votre radiologie est un département d'un hôpital ou d'une clinique:** Dans un département d'hôpital ou de clinique, la signature et la délivrance ne s'appliquent qu'aux rapports de votre département.

## 6. Comment savoir que c'est réussi

- Après la signature, la barre affiche « Signé » ; après la délivrance, elle affiche « Délivré ».

## 7. Corriger, annuler ou revenir en arrière

- Avant de confirmer la question, appuyez sur « Annuler ». Après la signature ou la délivrance, le rapport ne peut être ni modifié ni repris : utilisez un addendum ou une rectification (voir le guide de l'addendum).

## 8. Problèmes fréquents

- **Ce que vous voyez:** « Votre qualification professionnelle n'est pas vérifiée. »
  - **Cause probable:** Votre accréditation professionnelle n'est pas vérifiée.
  - **Prochaine étape sûre:** Demandez à votre administrateur de la faire vérifier par une seconde personne.
- **Ce que vous voyez:** « Your licence has expired. »
  - **Cause probable:** Votre licence a expiré.
  - **Prochaine étape sûre:** Ne signez pas. Demandez à votre administrateur d'enregistrer la licence renouvelée.
- **Ce que vous voyez:** « Une relecture favorable par un autre radiologue est requise avant la signature. »
  - **Cause probable:** Le centre exige d'abord l'approbation d'un confrère.
  - **Prochaine étape sûre:** Envoyez-le pour relecture et attendez.
- **Ce que vous voyez:** « Vous ne pouvez pas relire votre propre compte rendu. »
  - **Cause probable:** Vous avez essayé de relire votre propre rapport.
  - **Prochaine étape sûre:** Demandez à un autre radiologue.
- **Ce que vous voyez:** « Le compte rendu ne peut pas encore être délivré. »
  - **Cause probable:** Le rapport n'est pas signé ou quelque chose bloque la délivrance.
  - **Prochaine étape sûre:** Vérifiez la barre de progression : signez d'abord, puis délivrez.
- **Ce que vous voyez:** « Les comptes rendus ne sont signés que par une personne. »
  - **Cause probable:** Les rapports ne sont signés que par une personne.
  - **Prochaine étape sûre:** Signez avec votre propre compte connecté.
- **Ce que vous voyez:** « Vous n'avez pas l'autorisation d'effectuer cette action. »
  - **Cause probable:** Votre rôle ne détient pas la permission pour cette action.
  - **Prochaine étape sûre:** N'essayez pas un autre compte. Demandez à l'administrateur de votre centre de vérifier votre rôle.

## 9. Guides liés

- [Rédiger et enregistrer un brouillon de rapport](../clinician/report-draft.md)
- [Ajouter un addendum ou rectifier un rapport signé](../clinician/addendum.md)
- [Partager un rapport délivré par un lien limité dans le temps](../clinician/share-report.md)

### Questions fréquentes

**Pourquoi ne puis-je pas délivrer mon propre rapport signé ?**

La délivrance est une permission distincte. Certains centres la confient à une autre personne ; demandez à votre administrateur.

**Dernière vérification:** 6d4334d · 2026-12-17

**Votre avis:** Un élément de ce guide ne correspond pas à votre écran ? Signalez-le à l'administrateur de votre centre ou à l'équipe d'assistance Kiorly, en indiquant le nom du guide et la version ci-dessus.
