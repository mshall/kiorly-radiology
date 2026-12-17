---
guideId: radiology.clinician.share-report
taskId: rad.report.share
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

# Compartir un informe entregado con un enlace de duración limitada

> Debe revisarlo un hablante nativo antes de publicarse (pasos de resultados, entrega o financieros).

## 1. Qué va a hacer

Crear un enlace seguro al informe sellado para el paciente, el remitente u otra parte, con una base de consentimiento registrada y un vencimiento.

**A quién va dirigido:** Personal con permiso de entrega.

**Resultado:** Existe un enlace en «Enlaces existentes» con su destinatario, vencimiento y número de aperturas, y se puede retirar en cualquier momento.

## 2. Dónde empezar

- **Ruta:** Radiólogo
- **Apertura rápida:** Esta pestaña tiene su propia dirección: el nombre de la pestaña después del signo # (vea el enlace directo en el encabezado de la guía). La barra lateral también tiene un botón de búsqueda (lupa) en su parte superior para buscar una pantalla por nombre.
- **En teléfono o tableta:** Esta tarea está pensada para una pantalla de computadora con la barra de pestañas completa. En el teléfono, pida a un colega en un puesto que la termine.

## 3. Antes de empezar

- «Compartir requiere un consentimiento registrado. El enlace abre solo el informe sellado, caduca y puede retirarse en cualquier momento.»
- Permisos necesarios: `radiology.view`, `radiology.release`
- Interruptores que deben estar activados: `radiology.enabled`

## 4. Pasos

1. Abra la pestaña «Radiólogo» en la barra lateral. Si la barra solo muestra iconos, pase el puntero sobre un icono para ver su nombre, o amplíe la barra con el primer botón de su parte superior.
2. Revise «Informe»: seleccione el informe entregado en la lista.
3. Seleccione «Compartir».
4. Elija «El paciente», «El médico remitente» o «Otra parte» en «Quién».
5. Elija «A petición del paciente», «Médico remitente registrado» o «Legal requirement» en «Base del consentimiento».
6. Escriba el nombre de la persona que aceptó compartir en el campo «Who gave consent».
7. Escriba cuánto tiempo funciona el enlace, de 1 a 168 horas en el campo «Enlace válido (horas, de 1 a 168)».
8. Seleccione «Crear el enlace». Copie el enlace ahora: «Copie este enlace ahora. Solo se muestra una vez.»

## 5. Cuando su pantalla es distinta

- **Si hay que retirar un enlace** (después del paso 8): Seleccione «Retirar». Busque el enlace en «Enlaces existentes» y confirme la pregunta.
- **Si el informe ya está entregado:** Solo se puede compartir un informe entregado; el enlace abre solo el informe sellado.
- **Si usted no tiene el permiso radiology.release:** Sin el permiso de entrega «Compartir» se rechaza.
- **Si su radiología es un departamento dentro de un hospital o clínica:** En un departamento de hospital o clínica lo habitual es compartir con el médico remitente de referencia; el paciente también puede leer sus informes entregados en su aplicación.

## 6. Cómo saber que funcionó

- El enlace aparece una sola vez en la ventana. Envíelo usted a la persona; la aplicación no lo envía por usted.

## 7. Corregir, cancelar o revertir

- Retire un enlace con «Retirar» y confirme la pregunta; deja de funcionar al instante y la fila se marca «retirado».

## 8. Problemas frecuentes

- **Qué ve:** «Tick the consent box to continue.»
  - **Causa probable:** Falta la base de consentimiento o la persona que consintió.
  - **Siguiente paso seguro:** Rellene ambos antes de crear el enlace.
- **Qué ve:** «Solo se pueden enviar los informes entregados.»
  - **Causa probable:** El informe no está entregado.
  - **Siguiente paso seguro:** Entréguelo primero.
- **Qué ve:** «Elija entre 1 y 168 horas.»
  - **Causa probable:** La duración está fuera de 1 a 168 horas.
  - **Siguiente paso seguro:** Escriba un número de 1 a 168.
- **Qué ve:** «No tiene permiso para esto.»
  - **Causa probable:** Su rol no tiene el permiso para esta acción.
  - **Siguiente paso seguro:** No use otra cuenta. Pida al administrador de su centro que revise su rol.

## 9. Guías relacionadas

- [Firmar un informe y entregarlo](../clinician/sign-release.md)

### Preguntas frecuentes

**¿Puede la persona abrir imágenes con este enlace?**

«Compartir requiere un consentimiento registrado. El enlace abre solo el informe sellado, caduca y puede retirarse en cualquier momento.»

**Última verificación:** 6d4334d · 2026-12-17

**Comentarios:** ¿Algo de esta guía no coincide con su pantalla? Avise al administrador de su centro o al equipo de soporte de Kiorly e indique el nombre de la guía y la versión que figura arriba.
