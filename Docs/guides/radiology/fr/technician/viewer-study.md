---
guideId: radiology.technician.viewer-study
taskId: rad.study.link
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

# Ouvrir les images et lier la bonne étude

> À faire relire par un locuteur natif avant publication (étapes de résultats, de diffusion ou financières).

## 1. Ce que vous allez faire

Ouvrir les images d'un examen, trouver l'étude dans l'archive et traiter une étude suspendue ou manquante. Le guide s'arrête quand la bonne étude est liée à l'examen.

**À qui s'adresse ce guide:** Les manipulateurs et techniciens.

**Résultat:** L'examen affiche ses images et passe au contrôle qualité puis au rapport.

## 2. Par où commencer

- **Chemin:** Technicien
- **Ouverture rapide:** Cet onglet a sa propre adresse : le nom de l'onglet après le signe # (voir le lien direct dans l'en-tête du guide). La barre latérale a aussi un bouton de recherche (loupe) en haut pour trouver un écran par son nom.
- **Sur téléphone ou tablette:** Cette tâche est conçue pour un écran d'ordinateur avec la barre d'onglets complète. Sur téléphone, demandez à un collègue au poste de la terminer.

## 3. Avant de commencer

- L'examen est dans un état où des images peuvent exister : l'acquisition est terminée.
- Permissions requises: `radiology.view`, `radiology.acquire`, `radiology.images.view`
- Interrupteurs à activer: `radiology.enabled`

## 4. Étapes

1. Ouvrez l'onglet « Technicien » dans la barre latérale. Si la barre n'affiche que des icônes, survolez une icône pour voir son nom, ou développez la barre avec le premier bouton en haut.
2. Sélectionnez « Ouvrir les images ». La visionneuse s'ouvre dans un nouvel onglet du navigateur. Elle sert uniquement à la relecture et à la comparaison.

## 5. Quand votre écran est différent

- **Si pas (les images ne correspondent pas à l'examen)** (après l'étape 2): Sélectionnez « Rechercher l'étude dans l'archive ». Utilisez-le quand l'examen n'affiche pas encore d'images.
- **Si les images ne correspondent pas à l'examen** (après l'étape 2): Sélectionnez « Vérifier à nouveau l'archive ».
- **Si les images ne correspondent pas à l'examen** (après l'étape 2): Sélectionnez « Examiner l'étude retenue ».
- **Si les images ne correspondent pas à l'examen** (après l'étape 2): Sélectionnez « Mettre de côté ». Seulement pour une étude qui appartient à un autre patient ou examen. Donnez le motif demandé. L'étude reste dans l'archive.
- **Si le centre n'a pas d'archive d'images liée** (après l'étape 2): Sélectionnez « Téléverser des images ». Choisissez le fichier d'images à l'ouverture de la fenêtre. Seuls les types de fichiers acceptés sont autorisés.
- **Si aucune image n'est arrivée pour l'examen** (après l'étape 2): Sélectionnez « Actualiser ». Le second bouton « Actualiser » appartient à la liste « Études sans demande » plus bas sur la page.
- **Si aucune image n'est arrivée pour l'examen:** Si aucune image n'est arrivée : consultez la liste « Études sans demande ». « Images présentes aujourd'hui dans l'archive dont le numéro d'accession ne correspond à aucun examen ici. Corrigez l'accession sur la machine ou dans l'archive, puis utilisez Rechercher l'étude. » Si la liste indique « Cette liste nécessite une connexion à une archive réservée à votre centre. », le centre n'a pas de connexion d'archive propre ; utilisez l'envoi manuel ou demandez à votre administrateur.
- **Si les images ne correspondent pas à l'examen:** « Les images ne correspondent pas à ce patient ni à cette accession. Vérifiez-les auprès de l'archive avant de les rattacher. » Un patient affiché comme « Patient différent dans l'archive » ne doit jamais être lié. L'examen reste suspendu jusqu'à l'arrivée d'une étude correcte.
- **Si votre radiologie est un département d'un hôpital ou d'une clinique:** Dans un département d'hôpital ou de clinique, l'archive peut être celle de l'hôpital ; les étapes et libellés sont les mêmes. Le diagnostic suit la station de diagnostic validée de votre centre.
- **Si vous n'avez pas la permission radiology.images.view:** Sans la permission d'images, le bouton de la visionneuse est refusé avec un message de permission.

## 6. Comment savoir que c'est réussi

- La visionneuse s'ouvre dans un nouvel onglet, ou l'examen passe de l'attente à reçu avec l'étude liée.

## 7. Corriger, annuler ou revenir en arrière

- Une étude erronée est écartée avec « Mettre de côté » et un motif ; elle reste dans l'archive et la piste d'audit, et n'est jamais rattachée à cet examen.

## 8. Problèmes fréquents

- **Ce que vous voyez:** « Aucune étude n'est encore associée à cet examen. »
  - **Cause probable:** Aucune étude n'est encore arrivée dans l'archive pour cet examen.
  - **Prochaine étape sûre:** Vérifiez que la machine l'a envoyée, puis relancez la recherche dans l'archive.
- **Ce que vous voyez:** « Aucune adresse de visionneuse n'est configurée. »
  - **Cause probable:** Le centre n'a pas de visionneuse d'images configurée.
  - **Prochaine étape sûre:** Demandez à votre administrateur. Utilisez entre-temps le poste de votre centre.
- **Ce que vous voyez:** « Ces images appartiennent à un autre examen. »
  - **Cause probable:** Les images appartiennent à un autre examen.
  - **Prochaine étape sûre:** Écartez l'étude et corrigez le numéro d'accession à la machine.
- **Ce que vous voyez:** « L'archive est injoignable. »
  - **Cause probable:** L'archive est injoignable.
  - **Prochaine étape sûre:** Réessayez dans une minute. Si cela persiste, utilisez l'envoi manuel et prévenez votre administrateur.
- **Ce que vous voyez:** « Vous n'avez pas l'autorisation d'effectuer cette action. »
  - **Cause probable:** Votre rôle ne détient pas la permission pour cette action.
  - **Prochaine étape sûre:** N'essayez pas un autre compte. Demandez à l'administrateur de votre centre de vérifier votre rôle.
- **Ce que vous voyez:** « Cette fonction est désactivée pour votre organisation. »
  - **Cause probable:** Le centre a désactivé cette capacité.
  - **Prochaine étape sûre:** Demandez à votre administrateur si elle doit être activée. En attendant, suivez votre routine manuelle habituelle.

## 9. Guides liés

- [Réaliser un examen depuis la liste de travail du technicien](../technician/worklist-exam.md)
- [Rédiger et enregistrer un brouillon de rapport](../clinician/report-draft.md)

### Questions fréquentes

**Puis-je poser un diagnostic avec cette visionneuse ?**

« La visionneuse d'images sert à la consultation et à la comparaison. Le diagnostic principal se fait sur le poste de diagnostic validé de votre centre, sauf si votre autorité de régulation a validé cette visionneuse. »

**Dernière vérification:** 6d4334d · 2026-12-17

**Votre avis:** Un élément de ce guide ne correspond pas à votre écran ? Signalez-le à l'administrateur de votre centre ou à l'équipe d'assistance Kiorly, en indiquant le nom du guide et la version ci-dessus.
