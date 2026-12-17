---
guideId: radiology.technician.viewer-study
taskId: rad.study.link
persona: technician
product: radiology
locale: es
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

# Abrir las imágenes y vincular el estudio correcto

> Debe revisarlo un hablante nativo antes de publicarse (pasos de resultados, entrega o financieros).

## 1. Qué va a hacer

Abrir las imágenes de un examen, encontrar el estudio en el archivo y tratar un estudio en espera o ausente. La guía termina cuando el estudio correcto queda vinculado al examen.

**A quién va dirigido:** Técnicos de radiología.

**Resultado:** El examen muestra sus imágenes y pasa al control de calidad y al informe.

## 2. Dónde empezar

- **Ruta:** Técnico
- **Apertura rápida:** Esta pestaña tiene su propia dirección: el nombre de la pestaña después del signo # (vea el enlace directo en el encabezado de la guía). La barra lateral también tiene un botón de búsqueda (lupa) en su parte superior para buscar una pantalla por nombre.
- **En teléfono o tableta:** Esta tarea está pensada para una pantalla de computadora con la barra de pestañas completa. En el teléfono, pida a un colega en un puesto que la termine.

## 3. Antes de empezar

- El examen está en un estado en el que puede haber imágenes: la adquisición está completa.
- Permisos necesarios: `radiology.view`, `radiology.acquire`, `radiology.images.view`
- Interruptores que deben estar activados: `radiology.enabled`

## 4. Pasos

1. Abra la pestaña «Técnico» en la barra lateral. Si la barra solo muestra iconos, pase el puntero sobre un icono para ver su nombre, o amplíe la barra con el primer botón de su parte superior.
2. Seleccione «Abrir las imágenes». El visor se abre en una pestaña nueva del navegador. Es solo para revisión y comparación.

## 5. Cuando su pantalla es distinta

- **Si no (las imágenes no coinciden con el examen)** (después del paso 2): Seleccione «Buscar el estudio en el archivo». Úselo cuando el examen aún no muestre imágenes.
- **Si las imágenes no coinciden con el examen** (después del paso 2): Seleccione «Comprobar de nuevo el archivo».
- **Si las imágenes no coinciden con el examen** (después del paso 2): Seleccione «Revisar el estudio retenido».
- **Si las imágenes no coinciden con el examen** (después del paso 2): Seleccione «Apartar». Solo para un estudio que pertenece a otro paciente o examen. Indique el motivo cuando se pida. El estudio permanece en el archivo.
- **Si el centro no tiene archivo de imágenes vinculado** (después del paso 2): Seleccione «Subir imágenes». Elija el archivo de imágenes cuando se abra la ventana. Solo se permiten los tipos de archivo aceptados.
- **Si no llegaron imágenes para el examen** (después del paso 2): Seleccione «Actualizar». El segundo botón «Actualizar» pertenece a la lista «Estudios sin orden» más abajo en la página.
- **Si no llegaron imágenes para el examen:** Si no llegaron imágenes: revise la lista «Estudios sin orden». «Imágenes en el archivo de hoy cuyo número de acceso no corresponde a ningún examen aquí. Corrija el acceso en la máquina o en el archivo y luego use Buscar el estudio.» Si la lista dice «Esta lista requiere una conexión a un archivo que pertenezca solo a su centro.», el centro no tiene conexión propia al archivo; use la carga manual o consulte al administrador.
- **Si las imágenes no coinciden con el examen:** «Las imágenes no coinciden con este paciente ni con este acceso. Compruébelas con el archivo antes de vincularlas.» Un paciente mostrado como «Paciente distinto en el archivo» nunca debe vincularse. El examen queda en espera hasta que llegue un estudio correcto.
- **Si su radiología es un departamento dentro de un hospital o clínica:** En un departamento de hospital o clínica el archivo puede ser el del hospital; los pasos y rótulos son los mismos. El diagnóstico sigue la estación diagnóstica autorizada de su centro.
- **Si usted no tiene el permiso radiology.images.view:** Sin el permiso de imágenes el botón del visor se rechaza con un mensaje de permiso.

## 6. Cómo saber que funcionó

- El visor se abre en una pestaña nueva, o el examen pasa de espera a recibido con el estudio vinculado.

## 7. Corregir, cancelar o revertir

- Un estudio equivocado se aparta con «Apartar» y un motivo; permanece en el archivo y en la pista de auditoría y nunca se vincula a este examen.

## 8. Problemas frecuentes

- **Qué ve:** «Aún no hay un estudio asociado a este examen.»
  - **Causa probable:** Aún no llegó ningún estudio al archivo para este examen.
  - **Siguiente paso seguro:** Compruebe que la máquina la envió y vuelva a buscar en el archivo.
- **Qué ve:** «No hay ninguna dirección de visor configurada.»
  - **Causa probable:** El centro no tiene un visor de imágenes configurado.
  - **Siguiente paso seguro:** Pregunte al administrador. Mientras tanto use la estación de su centro.
- **Qué ve:** «Estas imágenes pertenecen a otro examen.»
  - **Causa probable:** Las imágenes pertenecen a otro examen.
  - **Siguiente paso seguro:** Aparte el estudio y corrija el número de acceso en la máquina.
- **Qué ve:** «No se puede acceder al archivo.»
  - **Causa probable:** No se pudo acceder al archivo.
  - **Siguiente paso seguro:** Reintente en un minuto. Si persiste, use la carga manual y avise al administrador.
- **Qué ve:** «No tiene permiso para esto.»
  - **Causa probable:** Su rol no tiene el permiso para esta acción.
  - **Siguiente paso seguro:** No use otra cuenta. Pida al administrador de su centro que revise su rol.
- **Qué ve:** «Esta función está desactivada para su organización.»
  - **Causa probable:** El centro tiene desactivada esta capacidad.
  - **Siguiente paso seguro:** Pregunte al administrador si debe activarse. Mientras tanto use su rutina manual habitual.

## 9. Guías relacionadas

- [Realizar un examen desde la lista de trabajo del técnico](../technician/worklist-exam.md)
- [Redactar y guardar un borrador de informe](../clinician/report-draft.md)

### Preguntas frecuentes

**¿Puedo diagnosticar con este visor?**

«El visor de imágenes sirve para revisar y comparar. El diagnóstico principal se realiza en la estación de diagnóstico autorizada de su centro, salvo que su regulador haya autorizado este visor.»

**Última verificación:** 6d4334d · 2026-12-17

**Comentarios:** ¿Algo de esta guía no coincide con su pantalla? Avise al administrador de su centro o al equipo de soporte de Kiorly e indique el nombre de la guía y la versión que figura arriba.
