---
guideId: radiology.technician.worklist-exam
taskId: rad.exam.perform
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

# Realizar un examen desde la lista de trabajo del técnico

> Debe revisarlo un hablante nativo antes de publicarse (pasos de resultados, entrega o financieros).

## 1. Qué va a hacer

Llevar un examen desde la comprobación de identidad hasta un control de calidad aprobado y pasarlo al radiólogo. La guía termina cuando el examen figura listo para informar.

**A quién va dirigido:** Técnicos de radiología.

**Resultado:** El examen está en la lista de informes del radiólogo con la etiqueta «Listo para informar».

## 2. Dónde empezar

- **Ruta:** Técnico
- **Apertura rápida:** Esta pestaña tiene su propia dirección: el nombre de la pestaña después del signo # (vea el enlace directo en el encabezado de la guía). La barra lateral también tiene un botón de búsqueda (lupa) en su parte superior para buscar una pantalla por nombre.
- **En teléfono o tableta:** Esta tarea está pensada para una pantalla de computadora con la barra de pestañas completa. En el teléfono, pida a un colega en un puesto que la termine.

## 3. Antes de empezar

- El paciente tiene la llegada registrada y recepción abrió el examen. Si la lista dice «No hay nada esperando al técnico.», no hay nada pendiente.
- Permisos necesarios: `radiology.view`, `radiology.acquire`
- Interruptores que deben estar activados: `radiology.enabled`

## 4. Pasos

1. Abra la pestaña «Técnico» en la barra lateral. Si la barra solo muestra iconos, pase el puntero sobre un icono para ver su nombre, o amplíe la barra con el primer botón de su parte superior.
2. Seleccione «Colocar en la máquina reservada».
3. Seleccione «Iniciar el examen».
4. Seleccione «Adquisición completada».
5. Seleccione «Control de calidad superado».

## 5. Cuando su pantalla es distinta

- **Si usted tiene el permiso radiology.register** (después del paso 1): Seleccione «Identidad comprobada». Solo después de ver la identificación del paciente en la máquina.
- **Si usted tiene el permiso radiology.screen** (después del paso 1): Seleccione «Cribado de seguridad».
- **Si usted no tiene el permiso radiology.screen:** La decisión del cribado de seguridad no es suya: cuando un examen muestra «Cribado de seguridad», pásela a un radiólogo o clínico de cribado y continúe solo cuando el examen figure como evaluado. Si el cribado está en espera, no inicie.
- **Si la adquisición quedó incompleta:** Si la adquisición quedó incompleta, use «Marcar como incompleto» en lugar de «Adquisición completada»; el examen muestra entonces «Solicitar repetición», que pide un motivo antes de repetirlo.
- **Si las imágenes no coinciden con el examen:** Si las imágenes no coinciden, el examen se detiene con «Las imágenes no coinciden con este paciente ni con este acceso. Compruébelas con el archivo antes de vincularlas.» Use la guía de estudios para resolverlo.
- **Si su radiología es un departamento dentro de un hospital o clínica:** En un departamento de hospital o clínica la lista muestra solo los exámenes de su departamento.
- **Si usted no tiene el permiso radiology.acquire:** Sin el permiso de adquisición los botones se rechazan con un mensaje de permiso.

## 6. Cómo saber que funcionó

- Tras cada acción la fila del examen muestra una etiqueta de estado nueva y el botón siguiente.

## 7. Corregir, cancelar o revertir

- Un control de calidad fallido se registra con «Control de calidad no superado» tras una confirmación. Un examen incompleto se repite con «Solicitar repetición» y un motivo. No se borra nada.

## 8. Problemas frecuentes

- **Qué ve:** «El examen aún no puede comenzar: compruebe la identidad, el cribado, la derivación y la máquina.»
  - **Causa probable:** La identidad, el cribado, la derivación o la máquina no está lista.
  - **Siguiente paso seguro:** Mire la etiqueta de estado del examen y complete primero el paso que falta.
- **Qué ve:** «Esta no es la máquina correcta para la reserva.»
  - **Causa probable:** El examen está reservado en otra máquina.
  - **Siguiente paso seguro:** Pida a recepción que mueva la reserva, o use la máquina reservada.
- **Qué ve:** «El contraste está detenido para este paciente. Solo un radiólogo puede autorizarlo.»
  - **Causa probable:** El contraste está detenido para este paciente.
  - **Siguiente paso seguro:** Solo un radiólogo puede liberarlo. No continúe hasta entonces.
- **Qué ve:** «Primero debe superarse el control de calidad.»
  - **Causa probable:** El control de calidad no está aprobado.
  - **Siguiente paso seguro:** Registre primero el control de calidad.
- **Qué ve:** «No está asignado a este departamento.»
  - **Causa probable:** En un departamento de hospital o clínica solo puede actuar sobre el trabajo de su departamento.
  - **Siguiente paso seguro:** Pida al administrador que lo asigne al departamento, o pase el asunto a quien lo esté.
- **Qué ve:** «No tiene permiso para esto.»
  - **Causa probable:** Su rol no tiene el permiso para esta acción.
  - **Siguiente paso seguro:** No use otra cuenta. Pida al administrador de su centro que revise su rol.

## 9. Guías relacionadas

- [Abrir las imágenes y vincular el estudio correcto](../technician/viewer-study.md)
- [radiology.clinician.report-sign](../technician/radiology.clinician.report-sign.md)

### Preguntas frecuentes

**¿Por qué el botón de cribado no funciona para mí?**

El cribado de seguridad lo registra una persona con el permiso de cribado, normalmente el radiólogo. Espere a que el examen esté evaluado.

**Última verificación:** 6d4334d · 2026-12-17

**Comentarios:** ¿Algo de esta guía no coincide con su pantalla? Avise al administrador de su centro o al equipo de soporte de Kiorly e indique el nombre de la guía y la versión que figura arriba.
