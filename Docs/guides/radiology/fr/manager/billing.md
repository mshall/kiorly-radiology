---
guideId: radiology.manager.billing
taskId: rad.billing.invoice
persona: manager
product: radiology
locale: fr
dir: ltr
riskTier: financial
reviewStatus: MACHINE_DRAFT
nativeReview: NEEDS_NATIVE_REVIEW
route: /app/#billing
deepLink: /app/#billing
sourceVersion: 6d4334d
lastVerified: 2026-12-17
lastVerifiedResult: SOURCE_CHECKED_NOT_RUN_LIVE
---

# Facturer ou annuler une charge saisie

> À faire relire par un locuteur natif avant publication (étapes de résultats, de diffusion ou financières).

## 1. Ce que vous allez faire

Examiner les charges saisies des examens et transformer une charge en facture, ou annuler une charge qui ne doit pas être facturée.

**À qui s'adresse ce guide:** Les responsables du centre et le personnel financier ayant la permission financière.

**Résultat:** Un numéro de facture s'affiche et la charge quitte la liste des saisies, ou la charge apparaît annulée avec votre motif enregistré.

## 2. Par où commencer

- **Chemin:** Billing
- **Ouverture rapide:** Cet onglet a sa propre adresse : le nom de l'onglet après le signe # (voir le lien direct dans l'en-tête du guide). La barre latérale a aussi un bouton de recherche (loupe) en haut pour trouver un écran par son nom.
- **Sur téléphone ou tablette:** Cette tâche est conçue pour un écran d'ordinateur avec la barre d'onglets complète. Sur téléphone, demandez à un collègue au poste de la terminer.

## 3. Avant de commencer

- L'examen a été réalisé et sa charge saisie. Les encaissements en espèces enregistrés à l'accueil apparaissent aussi ici.
- Permissions requises: `radiology.view`, `radiology.finance.view`
- Interrupteurs à activer: `radiology.enabled`

## 4. Étapes

1. Ouvrez l'onglet « Billing » dans la barre latérale. Si la barre n'affiche que des icônes, survolez une icône pour voir son nom, ou développez la barre avec le premier bouton en haut.
2. Sélectionnez « Actualiser ». Utilisez le filtre de statut en haut à droite de la page pour voir les charges saisies, facturées ou annulées.

## 5. Quand votre écran est différent

- **Si la charge est saisie et pas encore facturée** (après l'étape 2): Sélectionnez « Invoice ». Sur la ligne d'une charge saisie.
- **Si la charge est saisie et pas encore facturée** (après l'étape 2): Sélectionnez « Annuler (invalider) ». Seulement pour une charge qui ne doit pas être facturée. Donnez le motif demandé : « Annuler ces frais ? » « Les frais sont annulés et enregistrés avec votre motif. Ils ne pourront plus être facturés. »
- **Si vous n'avez pas la permission radiology.finance.view:** Sans la permission financière, la liste et chaque bouton ici sont refusés avec un message de permission.
- **Si votre radiologie est un département d'un hôpital ou d'une clinique:** Dans un département d'hôpital ou de clinique, les charges sont celles de votre département ; leur transmission à la comptabilité de l'hôpital est hors de cette page.
- **Si votre radiologie est un centre autonome:** Un centre autonome facture ses propres charges ici et voit ses chiffres sous « Pilotage financier » : « Chaque chiffre indique comment il est calculé et d'où il provient. Un chiffre dont une donnée manque est inconnu, pas nul. »

## 6. Comment savoir que c'est réussi

- Après « Invoice », un message indique le numéro de facture (« Invoice ») et la liste se rafraîchit.

## 7. Corriger, annuler ou revenir en arrière

- Une charge s'annule avec « Annuler (invalider) » et un motif, avant d'être facturée. Une facture émise ne se supprime pas depuis cette page ; demandez à votre comptable comment la corriger.

## 8. Problèmes fréquents

- **Ce que vous voyez:** « Rien à facturer pour cette réservation. »
  - **Cause probable:** La réservation n'a pas de charge saisie.
  - **Prochaine étape sûre:** Vérifiez le filtre de statut et la réservation, puis rafraîchissez.
- **Ce que vous voyez:** « This plan has no price in your market yet. Kiorly will confirm it. »
  - **Cause probable:** Le service n'a pas de prix actif.
  - **Prochaine étape sûre:** Demandez à votre administrateur de fixer le prix dans la configuration.
- **Ce que vous voyez:** « A different person must approve this refund first. »
  - **Cause probable:** Un remboursement exige l'approbation d'une seconde personne.
  - **Prochaine étape sûre:** Demandez à un autre utilisateur financier de l'approuver dans la liste des demandes de remboursement.
- **Ce que vous voyez:** « Vous n'avez pas l'autorisation d'effectuer cette action. »
  - **Cause probable:** Votre rôle ne détient pas la permission pour cette action.
  - **Prochaine étape sûre:** N'essayez pas un autre compte. Demandez à l'administrateur de votre centre de vérifier votre rôle.

## 9. Guides liés

- [Réserver un examen sur une machine](../frontdesk/schedule-booking.md)

### Questions fréquentes

**Pourquoi un chiffre est-il inconnu et non zéro ?**

« Chaque chiffre indique comment il est calculé et d'où il provient. Un chiffre dont une donnée manque est inconnu, pas nul. »

**Dernière vérification:** 6d4334d · 2026-12-17

**Votre avis:** Un élément de ce guide ne correspond pas à votre écran ? Signalez-le à l'administrateur de votre centre ou à l'équipe d'assistance Kiorly, en indiquant le nom du guide et la version ci-dessus.
