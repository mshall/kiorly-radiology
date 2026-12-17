---
guideId: radiology.frontdesk.schedule-booking
taskId: rad.booking.create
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

# Réserver un examen sur une machine

> Brouillon automatique : pas encore relu par un locuteur natif.

## 1. Ce que vous allez faire

Réserver un patient pour un service d'imagerie sur une machine et une heure précises, puis confirmer la réservation.

**À qui s'adresse ce guide:** Le personnel d'accueil.

**Résultat:** La réservation apparaît dans le calendrier du jour pour cette machine et, une fois confirmée, peut être enregistrée à l'arrivée du patient.

## 2. Par où commencer

- **Chemin:** Accueil
- **Ouverture rapide:** Cet onglet a sa propre adresse : le nom de l'onglet après le signe # (voir le lien direct dans l'en-tête du guide). La barre latérale a aussi un bouton de recherche (loupe) en haut pour trouver un écran par son nom.
- **Sur téléphone ou tablette:** Cette tâche est conçue pour un écran d'ordinateur avec la barre d'onglets complète. Sur téléphone, demandez à un collègue au poste de la terminer.

## 3. Avant de commencer

- Le patient existe. Sinon, enregistrez-le d'abord dans l'onglet Patients : recherchez avant d'enregistrer, car un téléphone partagé n'est pas la même personne.
- Pour un service qui exige une demande, la demande est d'abord prise en charge ou reçue (voir le guide des demandes).
- Permissions requises: `radiology.view`, `radiology.register`
- Interrupteurs à activer: `radiology.enabled`

## 4. Étapes

1. Ouvrez l'onglet « Accueil » dans la barre latérale. Si la barre n'affiche que des icônes, survolez une icône pour voir son nom, ou développez la barre avec le premier bouton en haut.
2. Sélectionnez « Nouvelle réservation ».
3. Choisissez le service d'imagerie (il fixe la modalité, par exemple échographie ou radiographie) dans « Service ».
4. Saisissez la clé patient affichée après la recherche ou l'enregistrement dans l'onglet Patients dans le champ « Patient ».
5. Choisissez la machine ou la salle qui correspond au service dans « Machine ».
6. Saisissez la date et l'heure de début dans le champ « Démarrer ».
7. Sélectionnez « Créer ».

## 5. Quand votre écran est différent

- **Si la demande est numérique avec une référence** (après l'étape 6): Saisissez l'identifiant de la demande imprimé sur la demande dans le champ « Identifiant de l'adressage ».
- **Si ** (après l'étape 7): Sélectionnez « Confirmer ». Sélectionnez d'abord la nouvelle réservation dans le calendrier ; les boutons dépendent de son état.
- **Si votre radiologie est un département d'un hôpital ou d'une clinique:** Dans un département d'hôpital ou de clinique, vous ne voyez et ne réservez que les services et machines de votre département. Si le message de département apparaît, demandez à votre administrateur de vous affecter.
- **Si votre radiologie est un centre autonome:** Un centre autonome réserve tous ses propres services et machines. Un patient sans rendez-vous est réservé de la même façon.
- **Si vous n'avez pas la permission radiology.register:** Sans la permission de réservation, le calendrier vous est masqué ; ce guide ne s'applique pas.
- **Si hors connexion:** Il n'y a pas de mode hors connexion : le serveur vérifie chaque créneau. Réessayez une fois connecté.

## 6. Comment savoir que c'est réussi

- La fenêtre se ferme et la réservation apparaît dans le calendrier à l'heure choisie sur la machine choisie.
- Après confirmation, l'étiquette d'état passe de demandée à confirmée.

## 7. Corriger, annuler ou revenir en arrière

- Pour changer l'heure ou la machine, sélectionnez la réservation et utilisez « Déplacer », ou faites-la glisser dans le calendrier. Pour l'arrêter, sélectionnez-la, utilisez « Annuler » et confirmez ; le créneau est libéré et une nouvelle réservation est nécessaire.

## 8. Problèmes fréquents

- **Ce que vous voyez:** « Cet horaire ou cette machine n'est pas disponible. »
  - **Cause probable:** Une autre réservation ou un blocage utilise déjà cette machine et cette heure.
  - **Prochaine étape sûre:** Choisissez une autre heure ou machine dans la même fenêtre.
- **Ce que vous voyez:** « La machine ne réalise pas ce type d'examen. »
  - **Cause probable:** La machine ne réalise pas la modalité du service.
  - **Prochaine étape sûre:** Choisissez une machine du bon type.
- **Ce que vous voyez:** « This examination needs a referral. »
  - **Cause probable:** Ce service exige une demande et aucune n'a été indiquée.
  - **Prochaine étape sûre:** Prenez en charge ou recevez la demande, puis saisissez son identifiant.
- **Ce que vous voyez:** « Vous n'êtes pas affecté(e) à ce service. »
  - **Cause probable:** Dans un département d'hôpital ou de clinique, vous ne pouvez agir que sur le travail de votre département.
  - **Prochaine étape sûre:** Demandez à votre administrateur de vous affecter au département, ou transmettez l'élément à une personne qui l'est.
- **Ce que vous voyez:** « Vous n'avez pas l'autorisation d'effectuer cette action. »
  - **Cause probable:** Votre rôle ne détient pas la permission pour cette action.
  - **Prochaine étape sûre:** N'essayez pas un autre compte. Demandez à l'administrateur de votre centre de vérifier votre rôle.

## 9. Guides liés

- [Prendre en charge la demande numérique d'un patient](../frontdesk/referral-claim.md)
- [Réaliser un examen depuis la liste de travail du technicien](../technician/worklist-exam.md)
- [Facturer ou annuler une charge saisie](../manager/billing.md)

### Questions fréquentes

**Puis-je réserver un patient non enregistré ?**

Non. La réservation exige la clé patient, qui n'existe qu'après l'enregistrement.

**Dernière vérification:** 6d4334d · 2026-12-17

**Votre avis:** Un élément de ce guide ne correspond pas à votre écran ? Signalez-le à l'administrateur de votre centre ou à l'équipe d'assistance Kiorly, en indiquant le nom du guide et la version ci-dessus.
