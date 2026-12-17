---
guideId: radiology.clinician.report-draft
taskId: rad.report.draft
persona: clinician
product: radiology
locale: es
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

# Redactar y guardar un borrador de informe

> Debe revisarlo un hablante nativo antes de publicarse (pasos de resultados, entrega o financieros).

## 1. Qué va a hacer

Iniciar el informe de un examen, redactar técnica, hallazgos e impresión y guardar el borrador.

**A quién va dirigido:** Radiólogos y clínicos informantes.

**Resultado:** El informe muestra el paso «Borrador» y el borrador queda guardado; está listo para firmar (vea la guía siguiente).

## 2. Dónde empezar

- **Ruta:** Radiólogo
- **Apertura rápida:** Esta pestaña tiene su propia dirección: el nombre de la pestaña después del signo # (vea el enlace directo en el encabezado de la guía). La barra lateral también tiene un botón de búsqueda (lupa) en su parte superior para buscar una pantalla por nombre.
- **En teléfono o tableta:** Esta tarea está pensada para una pantalla de computadora con la barra de pestañas completa. En el teléfono, pida a un colega en un puesto que la termine.

## 3. Antes de empezar

- Las imágenes están vinculadas al examen (vea la guía de estudios) y el control de calidad se aprobó.
- Permisos necesarios: `radiology.view`, `radiology.report`
- Interruptores que deben estar activados: `radiology.enabled`

## 4. Pasos

1. Abra la pestaña «Radiólogo» en la barra lateral. Si la barra solo muestra iconos, pase el puntero sobre un icono para ver su nombre, o amplíe la barra con el primer botón de su parte superior.
2. Seleccione «Iniciar el informe». Úselo en un examen con la etiqueta «Listo para informar». Para seguir un borrador existente, selecciónelo en la lista.
3. Seleccione «Abrir las imágenes». Revise las imágenes en el visor y vuelva al informe.
4. Elija un diseño, o «En blanco». Un diseño solo añade encabezados vacíos; usted escribe los hallazgos en «Plantilla de informe».
5. Escriba cómo se realizó el examen en el campo «Técnica».
6. Escriba lo que ve en las imágenes en el campo «Findings».
7. Escriba su conclusión en el campo «Impresión diagnóstica».
8. Seleccione «Guardar borrador».

## 5. Cuando su pantalla es distinta

- **Si su centro exige una revisión de un colega antes de firmar** (después del paso 8): Seleccione «Enviar a revisión por pares».
- **Si el borrador fue asistido por una herramienta de IA:** Si una herramienta de IA ayudó con el borrador, la página pide confirmar que revisó el contenido asistido por IA antes de continuar. El diagnóstico principal es siempre su propia lectura.
- **Si el informe ya está firmado:** Un informe firmado no se edita aquí; el formulario es de solo lectura. Use la guía de adendas.
- **Si su radiología es un departamento dentro de un hospital o clínica:** En un departamento de hospital o clínica solo ve los informes de los exámenes de su departamento.
- **Si usted no tiene el permiso radiology.report:** Sin el permiso de informes la lista queda vacía y el formulario se rechaza.

## 6. Cómo saber que funcionó

- Aparece una confirmación y la barra de progreso queda en «Borrador». Al reabrir el informe se ve lo guardado.

## 7. Corregir, cancelar o revertir

- Un borrador se puede guardar una y otra vez; se conserva el último guardado. Un borrador no se borra desde aquí.

## 8. Problemas frecuentes

- **Qué ve:** «Los hallazgos y la impresión diagnóstica son obligatorios.»
  - **Causa probable:** Hallazgos o impresión vacíos.
  - **Siguiente paso seguro:** Escriba ambos y guarde.
- **Qué ve:** «Confirme primero que revisó el contenido asistido por IA.»
  - **Causa probable:** El borrador fue asistido por IA y no confirmó su revisión.
  - **Siguiente paso seguro:** Revise el contenido y confirme.
- **Qué ve:** «Solo el radiólogo asignado puede hacer esto.»
  - **Causa probable:** El informe está asignado a otro radiólogo.
  - **Siguiente paso seguro:** Pida al administrador que lo reasigne.
- **Qué ve:** «Otra persona modificó esto. Actualice e inténtelo de nuevo.»
  - **Causa probable:** Alguien guardó el informe después de que usted lo abrió.
  - **Siguiente paso seguro:** Reabra el informe, revise el último texto y repita su cambio.
- **Qué ve:** «No está asignado a este departamento.»
  - **Causa probable:** En un departamento de hospital o clínica solo puede actuar sobre el trabajo de su departamento.
  - **Siguiente paso seguro:** Pida al administrador que lo asigne al departamento, o pase el asunto a quien lo esté.
- **Qué ve:** «No tiene permiso para esto.»
  - **Causa probable:** Su rol no tiene el permiso para esta acción.
  - **Siguiente paso seguro:** No use otra cuenta. Pida al administrador de su centro que revise su rol.

## 9. Guías relacionadas

- [Abrir las imágenes y vincular el estudio correcto](../technician/viewer-study.md)
- [Firmar un informe y entregarlo](../clinician/sign-release.md)

### Preguntas frecuentes

**¿Puede el diseño escribir mis hallazgos?**

«Una plantilla solo añade encabezados de sección vacíos. Los hallazgos siempre los redacta el radiólogo.»

**Última verificación:** 6d4334d · 2026-12-17

**Comentarios:** ¿Algo de esta guía no coincide con su pantalla? Avise al administrador de su centro o al equipo de soporte de Kiorly e indique el nombre de la guía y la versión que figura arriba.
