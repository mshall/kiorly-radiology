---
guideId: radiology.clinician.sign-release
taskId: rad.report.sign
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

# Firmar un informe y entregarlo

> Debe revisarlo un hablante nativo antes de publicarse (pasos de resultados, entrega o financieros).

## 1. Qué va a hacer

Firmar el informe terminado con su nombre y entregarlo para que el paciente y el remitente puedan leerlo.

**A quién va dirigido:** Radiólogos con credencial verificada y licencia vigente.

**Resultado:** El informe muestra «Firmado» y luego «Entregado». La firma es solo de una persona; la firma automática se rechaza.

## 2. Dónde empezar

- **Ruta:** Radiólogo
- **Apertura rápida:** Esta pestaña tiene su propia dirección: el nombre de la pestaña después del signo # (vea el enlace directo en el encabezado de la guía). La barra lateral también tiene un botón de búsqueda (lupa) en su parte superior para buscar una pantalla por nombre.
- **En teléfono o tableta:** Esta tarea está pensada para una pantalla de computadora con la barra de pestañas completa. En el teléfono, pida a un colega en un puesto que la termine.

## 3. Antes de empezar

- El informe tiene hallazgos e impresión y es suyo o está asignado a usted.
- Su credencial profesional está verificada y su licencia no ha vencido.
- Permisos necesarios: `radiology.view`, `radiology.report`, `radiology.sign`, `radiology.release`
- Interruptores que deben estar activados: `radiology.enabled`

## 4. Pasos

1. Abra la pestaña «Radiólogo» en la barra lateral. Si la barra solo muestra iconos, pase el puntero sobre un icono para ver su nombre, o amplíe la barra con el primer botón de su parte superior.
2. Revise «Informe»: seleccione el borrador en la lista; la barra de progreso muestra «Borrador», «Firmado» y «Entregado».
3. Seleccione «Firmar (solo radiólogos)». Confirme la pregunta «¿Firmar este informe?» «Firmar sella esta versión a su nombre. Tras firmar, los cambios requieren un anexo o una enmienda.»
4. Seleccione «Entregar». Confirme la pregunta «¿Entregar este informe?»

## 5. Cuando su pantalla es distinta

- **Si su centro exige una revisión de un colega antes de firmar** (después del paso 2): Seleccione «Aprobar». Lo hace un segundo radiólogo sobre un informe recibido en «Cola de revisión por pares»; el autor no puede aprobar su propio informe. «Devolver al autor» lo devuelve con un comentario.
- **Si su centro exige una revisión de un colega antes de firmar:** Su centro exige una revisión aprobatoria de otro radiólogo antes de firmar: «Se requiere una revisión favorable de otro radiólogo antes de firmar.» Envíe el borrador con «Enviar a revisión por pares», espere la aprobación y firme.
- **Si el informe ya está firmado:** Tras firmar, el formulario queda sellado. Aparece el botón «Entregar»; un informe firmado pero no entregado aún no puede leerlo el paciente.
- **Si usted no tiene el permiso radiology.release:** Si puede firmar pero no entregar, deténgase tras firmar y avise a quien entrega los informes.
- **Si usted no tiene el permiso radiology.sign:** Solo un radiólogo con credencial verificada puede firmar: «Firmar (solo radiólogos)». Los demás pasan el borrador.
- **Si su radiología es un departamento dentro de un hospital o clínica:** En un departamento de hospital o clínica, la firma y la entrega solo se aplican a los informes de su departamento.

## 6. Cómo saber que funcionó

- Tras firmar la barra muestra «Firmado»; tras entregar muestra «Entregado».

## 7. Corregir, cancelar o revertir

- Antes de confirmar la pregunta, pulse «Cancelar». Tras firmar o entregar, el informe no se puede cambiar ni retirar: use una adenda o una rectificación (vea la guía de adendas).

## 8. Problemas frecuentes

- **Qué ve:** «Su credencial profesional no está verificada.»
  - **Causa probable:** Su credencial profesional no está verificada.
  - **Siguiente paso seguro:** Pida al administrador que la verifique una segunda persona.
- **Qué ve:** «Your licence has expired.»
  - **Causa probable:** Su licencia venció.
  - **Siguiente paso seguro:** No firme. Pida al administrador que registre la licencia renovada.
- **Qué ve:** «Se requiere una revisión favorable de otro radiólogo antes de firmar.»
  - **Causa probable:** El centro exige primero la aprobación de un colega.
  - **Siguiente paso seguro:** Envíelo a revisión y espere.
- **Qué ve:** «No puede revisar su propio informe.»
  - **Causa probable:** Intentó revisar su propio informe.
  - **Siguiente paso seguro:** Pida a otro radiólogo.
- **Qué ve:** «El informe aún no se puede entregar.»
  - **Causa probable:** El informe no está firmado o algo bloquea la entrega.
  - **Siguiente paso seguro:** Revise la barra de progreso: firme primero y luego entregue.
- **Qué ve:** «Los informes solo los firma una persona.»
  - **Causa probable:** Los informes solo los firma una persona.
  - **Siguiente paso seguro:** Firme con su propia cuenta iniciada.
- **Qué ve:** «No tiene permiso para esto.»
  - **Causa probable:** Su rol no tiene el permiso para esta acción.
  - **Siguiente paso seguro:** No use otra cuenta. Pida al administrador de su centro que revise su rol.

## 9. Guías relacionadas

- [Redactar y guardar un borrador de informe](../clinician/report-draft.md)
- [Añadir una adenda o rectificar un informe firmado](../clinician/addendum.md)
- [Compartir un informe entregado con un enlace de duración limitada](../clinician/share-report.md)

### Preguntas frecuentes

**¿Por qué no puedo entregar mi propio informe firmado?**

La entrega es un permiso aparte. Algunos centros se lo dan a otra persona; pregunte al administrador.

**Última verificación:** 6d4334d · 2026-12-17

**Comentarios:** ¿Algo de esta guía no coincide con su pantalla? Avise al administrador de su centro o al equipo de soporte de Kiorly e indique el nombre de la guía y la versión que figura arriba.
