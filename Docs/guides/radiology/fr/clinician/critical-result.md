---
guideId: radiology.clinician.critical-result
taskId: rad.critical.raise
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

# Signaler un résultat critique que quelqu'un doit acquitter

> À faire relire par un locuteur natif avant publication (étapes de résultats, de diffusion ou financières).

## 1. Ce que vous allez faire

Enregistrer une découverte critique avec un clinicien responsable, une escalade et un secours téléphone ou SMS.

**À qui s'adresse ce guide:** Radiologues et cliniciens rapporteurs. Ce guide enregistre seulement la notification ; il ne remplace pas un appel téléphonique là où la procédure de votre centre l'exige.

**Résultat:** La découverte apparaît dans « Résultats critiques » avec l'état « En attente de prise en compte ».

## 2. Par où commencer

- **Chemin:** Radiologue
- **Ouverture rapide:** Cet onglet a sa propre adresse : le nom de l'onglet après le signe # (voir le lien direct dans l'en-tête du guide). La barre latérale a aussi un bouton de recherche (loupe) en haut pour trouver un écran par son nom.
- **Sur téléphone ou tablette:** Cette tâche est conçue pour un écran d'ordinateur avec la barre d'onglets complète. Sur téléphone, demandez à un collègue au poste de la terminer.

## 3. Avant de commencer

- Vous connaissez les identifiants utilisateur des personnes à notifier.
- Permissions requises: `radiology.view`, `radiology.report`
- Interrupteurs à activer: `radiology.enabled`

## 4. Étapes

1. Ouvrez l'onglet « Radiologue » dans la barre latérale. Si la barre n'affiche que des icônes, survolez une icône pour voir son nom, ou développez la barre avec le premier bouton en haut.
2. Vérifiez « Compte rendu » : ouvrez le rapport qui contient la découverte critique.
3. Sélectionnez « Critical result ».
4. Saisissez ce qui a été trouvé, en mots simples dans le champ « Ce qui a été constaté ».
5. Saisissez l'identifiant utilisateur du clinicien responsable dans le champ « Clinicien responsable (identifiant utilisateur) ».
6. Saisissez l'identifiant utilisateur de la personne à qui escalader dans le champ « Escalader à (identifiant utilisateur) ».
7. Saisissez le nombre de minutes avant l'escalade dans le champ « Prendre acte dans un délai de (minutes) ».
8. Cochez « Appel téléphonique ». Cochez au moins un canal téléphone ou SMS (« SMS ») ; ce secours est obligatoire.
9. Sélectionnez « Envoyer ».

## 5. Quand votre écran est différent

- **Si la découverte est critique:** Un résultat critique reste dans l'onglet « Résultats critiques » jusqu'à acquittement. Les résultats non acquittés s'escaladent seuls ; après la dernière étape, l'onglet affiche « Appeler maintenant » et une personne doit téléphoner.
- **Si vous n'avez pas la permission radiology.report:** Sans la permission de rapport, « Critical result » est refusé. Toute personne pouvant voir la radiologie peut lire la liste et utiliser « Prendre acte ».

## 6. Comment savoir que c'est réussi

- Une confirmation apparaît et, dans « Résultats critiques », l'élément affiche « En attente de prise en compte » jusqu'à son acquittement (« Pris en compte »).

## 7. Corriger, annuler ou revenir en arrière

- Un résultat critique émis ne peut pas être retiré d'ici ; il reste jusqu'à son acquittement. Avant « Envoyer », appuyez sur « Annuler ».

## 8. Problèmes fréquents

- **Ce que vous voyez:** « Ajoutez un SMS ou un appel téléphonique : une notification d'application seule ne suffit pas. »
  - **Cause probable:** Aucun canal téléphone ou SMS n'est coché.
  - **Prochaine étape sûre:** Cochez-en un, puis envoyez.
- **Ce que vous voyez:** « Indiquez le clinicien responsable. »
  - **Cause probable:** Le clinicien responsable est vide.
  - **Prochaine étape sûre:** Saisissez son identifiant utilisateur.
- **Ce que vous voyez:** « Une étape d'escalade est requise. »
  - **Cause probable:** Une étape d'escalade est requise.
  - **Prochaine étape sûre:** Indiquez à qui escalader.
- **Ce que vous voyez:** « Vous n'avez pas l'autorisation d'effectuer cette action. »
  - **Cause probable:** Votre rôle ne détient pas la permission pour cette action.
  - **Prochaine étape sûre:** N'essayez pas un autre compte. Demandez à l'administrateur de votre centre de vérifier votre rôle.

## 9. Guides liés

- [Rédiger et enregistrer un brouillon de rapport](../clinician/report-draft.md)

### Questions fréquentes

**Qui peut acquitter ?**

« Seul le clinicien responsable ou un destinataire de l'escalade peut prendre acte. » signifie que seules les personnes désignées le peuvent ; les autres voient le message.

**Dernière vérification:** 6d4334d · 2026-12-17

**Votre avis:** Un élément de ce guide ne correspond pas à votre écran ? Signalez-le à l'administrateur de votre centre ou à l'équipe d'assistance Kiorly, en indiquant le nom du guide et la version ci-dessus.
