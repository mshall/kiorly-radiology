---
guideId: radiology.frontdesk.day-schedule
taskId: rad.schedule.view
persona: frontdesk
product: radiology
locale: fr
dir: ltr
riskTier: standard
reviewStatus: MACHINE_DRAFT
route: /app/#schedule
deepLink: /app/#schedule
sourceVersion: 6d4334d
lastVerified: 2026-12-17
lastVerifiedResult: SOURCE_CHECKED_NOT_RUN_LIVE
---

# Voir le planning d'une journée par machine

> Brouillon automatique : pas encore relu par un locuteur natif.

## 1. Ce que vous allez faire

Consulter les réservations d'une journée par machine ou salle avant de promettre une heure à un patient.

**À qui s'adresse ce guide:** Le personnel d'accueil et toute personne pouvant voir la radiologie.

**Résultat:** Le planning du jour apparaît sous le formulaire.

## 2. Par où commencer

- **Chemin:** Planning
- **Ouverture rapide:** Cet onglet a sa propre adresse : le nom de l'onglet après le signe # (voir le lien direct dans l'en-tête du guide). La barre latérale a aussi un bouton de recherche (loupe) en haut pour trouver un écran par son nom.
- **Sur téléphone ou tablette:** Cette tâche est conçue pour un écran d'ordinateur avec la barre d'onglets complète. Sur téléphone, demandez à un collègue au poste de la terminer.

## 3. Avant de commencer

- Votre centre a des machines et des services configurés.
- Permissions requises: `radiology.view`
- Interrupteurs à activer: `radiology.enabled`

## 4. Étapes

1. Ouvrez l'onglet « Planning » dans la barre latérale. Si la barre n'affiche que des icônes, survolez une icône pour voir son nom, ou développez la barre avec le premier bouton en haut.
2. Saisissez le jour que vous voulez voir dans le champ « Date ».
3. Sélectionnez « Afficher le jour ».

## 5. Quand votre écran est différent

- **Si votre radiologie est un département d'un hôpital ou d'une clinique:** Dans un département d'hôpital ou de clinique, la journée n'affiche que les machines de votre département.
- **Si votre radiologie est un centre autonome:** Un centre autonome voit toutes ses machines et salles, une ligne par machine.

## 6. Comment savoir que c'est réussi

- La ligne d'état indique le nombre de réservations du jour et la liste les affiche.

## 7. Corriger, annuler ou revenir en arrière

- Cette page est en lecture seule. Pour modifier une réservation, utilisez l'onglet des réservations.

## 8. Problèmes fréquents

- **Ce que vous voyez:** « Saisissez une date valide. »
  - **Cause probable:** La date est vide ou invalide.
  - **Prochaine étape sûre:** Choisissez une date dans le sélecteur.
- **Ce que vous voyez:** « Saisissez d'abord un jeton d'accès valide. »
  - **Cause probable:** La session est terminée ou le jeton d'accès est absent.
  - **Prochaine étape sûre:** Reconnectez-vous, puis vérifiez si votre dernière action a été enregistrée avant de la répéter.
- **Ce que vous voyez:** « Vous n'avez pas l'autorisation d'effectuer cette action. »
  - **Cause probable:** Votre rôle ne détient pas la permission pour cette action.
  - **Prochaine étape sûre:** N'essayez pas un autre compte. Demandez à l'administrateur de votre centre de vérifier votre rôle.

## 9. Guides liés

- [Réserver un examen sur une machine](../frontdesk/schedule-booking.md)

### Questions fréquentes

**Quelle différence avec l'onglet des réservations ?**

L'onglet des réservations sert à créer et modifier. Cet onglet montre seulement la journée.

**Dernière vérification:** 6d4334d · 2026-12-17

**Votre avis:** Un élément de ce guide ne correspond pas à votre écran ? Signalez-le à l'administrateur de votre centre ou à l'équipe d'assistance Kiorly, en indiquant le nom du guide et la version ci-dessus.
