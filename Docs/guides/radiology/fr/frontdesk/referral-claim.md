---
guideId: radiology.frontdesk.referral-claim
taskId: rad.referral.claim
persona: frontdesk
product: radiology
locale: fr
dir: ltr
riskTier: standard
reviewStatus: MACHINE_DRAFT
route: /app/#reception
deepLink: /app/#reception
sourceVersion: 6d4334d
lastVerified: 2026-12-17
lastVerifiedResult: SOURCE_CHECKED_NOT_RUN_LIVE
---

# Prendre en charge la demande numérique d'un patient

> Brouillon automatique : pas encore relu par un locuteur natif.

## 1. Ce que vous allez faire

Rattacher une demande d'imagerie numérique à votre centre avec sa référence et la preuve du patient, afin de l'utiliser dans une réservation.

**À qui s'adresse ce guide:** Le personnel d'accueil.

**Résultat:** La demande est prise en charge et son identifiant peut être saisi dans une nouvelle réservation.

## 2. Par où commencer

- **Chemin:** Accueil
- **Ouverture rapide:** Cet onglet a sa propre adresse : le nom de l'onglet après le signe # (voir le lien direct dans l'en-tête du guide). La barre latérale a aussi un bouton de recherche (loupe) en haut pour trouver un écran par son nom.
- **Sur téléphone ou tablette:** Cette tâche est conçue pour un écran d'ordinateur avec la barre d'onglets complète. Sur téléphone, demandez à un collègue au poste de la terminer.

## 3. Avant de commencer

- Le patient est présent ou vous a donné la référence et la preuve.
- Permissions requises: `radiology.view`, `radiology.register`
- Interrupteurs à activer: `radiology.enabled`

## 4. Étapes

1. Ouvrez l'onglet « Accueil » dans la barre latérale. Si la barre n'affiche que des icônes, survolez une icône pour voir son nom, ou développez la barre avec le premier bouton en haut.
2. Saisissez la référence imprimée sur la demande numérique du patient dans le champ « Référence ».
3. Saisissez la preuve donnée par le patient, par exemple le code reçu avec la demande dans le champ « Justificatif du patient ».
4. Sélectionnez « Prendre en charge ». C'est le bouton sous le formulaire, pas le titre au-dessus.

## 5. Quand votre écran est différent

- **Si la demande est arrivée sur papier:** Une demande papier ne se prend pas en charge ici. Elle se reçoit comme demande papier avec confirmation des coordonnées du prescripteur ; cette page web n'a pas encore d'écran pour cela, transmettez-la à votre administrateur.
- **Si votre radiologie est un département d'un hôpital ou d'une clinique:** Quand votre radiologie est un département d'un hôpital ou d'une clinique, des demandes peuvent aussi être annoncées par le système de la clinique et attendre dans une boîte de réception. Cette boîte n'est pas sur cette page web ; utilisez l'application mobile du personnel ou demandez à votre administrateur.
- **Si votre radiologie est un centre autonome:** Un centre autonome reçoit des demandes de cliniciens externes, numériques ou sur papier. Les deux mènent à la même étape de réservation.
- **Si vous n'avez pas la permission radiology.register:** Sans la permission d'enregistrement, la prise en charge est refusée avec un message de permission.

## 6. Comment savoir que c'est réussi

- Une confirmation apparaît et la zone de résultat montre la demande prise en charge.

## 7. Corriger, annuler ou revenir en arrière

- Une prise en charge ne peut pas être annulée depuis cette page. Si vous avez pris en charge la mauvaise demande, prévenez votre administrateur ; ne la reprenez pas.

## 8. Problèmes fréquents

- **Ce que vous voyez:** « Cet adressage est déjà pris en charge. »
  - **Cause probable:** La demande a déjà été prise en charge.
  - **Prochaine étape sûre:** Demandez au patient si un autre centre l'a utilisée ; ne répétez pas la prise en charge.
- **Ce que vous voyez:** « Demandez au patient une pièce d'identité. »
  - **Cause probable:** La preuve du patient est absente ou erronée.
  - **Prochaine étape sûre:** Redemandez le code au patient et saisissez-le avec soin.
- **Ce que vous voyez:** « A valid referral is required for this examination. »
  - **Cause probable:** La demande est expirée, annulée ou non valide pour ce centre.
  - **Prochaine étape sûre:** Demandez une nouvelle demande au prescripteur.
- **Ce que vous voyez:** « Vous n'avez pas l'autorisation d'effectuer cette action. »
  - **Cause probable:** Votre rôle ne détient pas la permission pour cette action.
  - **Prochaine étape sûre:** N'essayez pas un autre compte. Demandez à l'administrateur de votre centre de vérifier votre rôle.
- **Ce que vous voyez:** « Saisissez d'abord un jeton d'accès valide. »
  - **Cause probable:** La session est terminée ou le jeton d'accès est absent.
  - **Prochaine étape sûre:** Reconnectez-vous, puis vérifiez si votre dernière action a été enregistrée avant de la répéter.

## 9. Guides liés

- [Réserver un examen sur une machine](../frontdesk/schedule-booking.md)

### Questions fréquentes

**Faut-il toujours une demande ?**

Seulement pour les services qui l'exigent. La réservation vous l'indique par un message.

**Dernière vérification:** 6d4334d · 2026-12-17

**Votre avis:** Un élément de ce guide ne correspond pas à votre écran ? Signalez-le à l'administrateur de votre centre ou à l'équipe d'assistance Kiorly, en indiquant le nom du guide et la version ci-dessus.
