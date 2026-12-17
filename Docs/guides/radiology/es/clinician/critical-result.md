---
guideId: radiology.clinician.critical-result
taskId: rad.critical.raise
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

# Notificar un resultado crítico que alguien debe reconocer

> Debe revisarlo un hablante nativo antes de publicarse (pasos de resultados, entrega o financieros).

## 1. Qué va a hacer

Registrar un hallazgo crítico con un clínico responsable, una escalada y un respaldo de teléfono o SMS.

**A quién va dirigido:** Radiólogos y clínicos informantes. Esta guía solo registra la notificación; no sustituye una llamada telefónica donde el procedimiento de su centro la exija.

**Resultado:** El hallazgo aparece en «Resultados críticos» como «A la espera de confirmación».

## 2. Dónde empezar

- **Ruta:** Radiólogo
- **Apertura rápida:** Esta pestaña tiene su propia dirección: el nombre de la pestaña después del signo # (vea el enlace directo en el encabezado de la guía). La barra lateral también tiene un botón de búsqueda (lupa) en su parte superior para buscar una pantalla por nombre.
- **En teléfono o tableta:** Esta tarea está pensada para una pantalla de computadora con la barra de pestañas completa. En el teléfono, pida a un colega en un puesto que la termine.

## 3. Antes de empezar

- Conoce los ID de usuario de las personas a notificar.
- Permisos necesarios: `radiology.view`, `radiology.report`
- Interruptores que deben estar activados: `radiology.enabled`

## 4. Pasos

1. Abra la pestaña «Radiólogo» en la barra lateral. Si la barra solo muestra iconos, pase el puntero sobre un icono para ver su nombre, o amplíe la barra con el primer botón de su parte superior.
2. Revise «Informe»: abra el informe que tiene el hallazgo crítico.
3. Seleccione «Critical result».
4. Escriba lo que se encontró, en palabras claras en el campo «Qué se encontró».
5. Escriba el ID de usuario del clínico responsable en el campo «Médico responsable (ID de usuario)».
6. Escriba el ID de usuario de la persona a quien escalar en el campo «Escalar a (ID de usuario)».
7. Escriba los minutos permitidos antes de escalar en el campo «Confirmar en un plazo de (minutos)».
8. Marque «Llamada telefónica». Marque al menos un canal de teléfono o SMS («SMS»); este respaldo es obligatorio.
9. Seleccione «Enviar».

## 5. Cuando su pantalla es distinta

- **Si el hallazgo es crítico:** Un resultado crítico permanece en la pestaña «Resultados críticos» hasta que alguien lo reconozca. Los no reconocidos escalan solos; tras el último paso la pestaña muestra «Llamar ahora» y una persona debe llamar.
- **Si usted no tiene el permiso radiology.report:** Sin el permiso de informes «Critical result» se rechaza. Quien pueda ver radiología puede leer la lista y usar «Confirmar recepción».

## 6. Cómo saber que funcionó

- Aparece una confirmación y en «Resultados críticos» el elemento muestra «A la espera de confirmación» hasta que se reconozca («Recepción confirmada»).

## 7. Corregir, cancelar o revertir

- Un resultado crítico notificado no se puede retirar desde aquí; permanece hasta que alguien lo reconozca. Antes de «Enviar», pulse «Cancelar».

## 8. Problemas frecuentes

- **Qué ve:** «Añada un SMS o una llamada telefónica: una notificación de la aplicación por sí sola no basta.»
  - **Causa probable:** No se marcó ningún canal de teléfono o SMS.
  - **Siguiente paso seguro:** Marque uno y envíe.
- **Qué ve:** «Indique el médico responsable.»
  - **Causa probable:** El clínico responsable está vacío.
  - **Siguiente paso seguro:** Escriba su ID de usuario.
- **Qué ve:** «Se requiere un paso de escalado.»
  - **Causa probable:** Se requiere un paso de escalada.
  - **Siguiente paso seguro:** Indique a quién escalar.
- **Qué ve:** «No tiene permiso para esto.»
  - **Causa probable:** Su rol no tiene el permiso para esta acción.
  - **Siguiente paso seguro:** No use otra cuenta. Pida al administrador de su centro que revise su rol.

## 9. Guías relacionadas

- [Redactar y guardar un borrador de informe](../clinician/report-draft.md)

### Preguntas frecuentes

**¿Quién puede reconocer?**

«Solo el médico responsable o un destinatario del escalado puede confirmar la recepción.» significa que solo pueden las personas designadas; los demás ven el mensaje.

**Última verificación:** 6d4334d · 2026-12-17

**Comentarios:** ¿Algo de esta guía no coincide con su pantalla? Avise al administrador de su centro o al equipo de soporte de Kiorly e indique el nombre de la guía y la versión que figura arriba.
