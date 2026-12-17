---
guideId: radiology.clinician.addendum
taskId: rad.report.amend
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

# Añadir una adenda o rectificar un informe firmado

> Debe revisarlo un hablante nativo antes de publicarse (pasos de resultados, entrega o financieros).

## 1. Qué va a hacer

Iniciar una nueva versión de un informe firmado como adenda o rectificación, con un motivo, y llevarla otra vez por la firma.

**A quién va dirigido:** Radiólogos.

**Resultado:** Existe una nueva versión borrador; el original firmado se conserva sin cambios.

## 2. Dónde empezar

- **Ruta:** Radiólogo
- **Apertura rápida:** Esta pestaña tiene su propia dirección: el nombre de la pestaña después del signo # (vea el enlace directo en el encabezado de la guía). La barra lateral también tiene un botón de búsqueda (lupa) en su parte superior para buscar una pantalla por nombre.
- **En teléfono o tableta:** Esta tarea está pensada para una pantalla de computadora con la barra de pestañas completa. En el teléfono, pida a un colega en un puesto que la termine.

## 3. Antes de empezar

- El informe está firmado. «Solo se puede revisar un informe firmado.»
- Permisos necesarios: `radiology.view`, `radiology.report`
- Interruptores que deben estar activados: `radiology.enabled`

## 4. Pasos

1. Abra la pestaña «Radiólogo» en la barra lateral. Si la barra solo muestra iconos, pase el puntero sobre un icono para ver su nombre, o amplíe la barra con el primer botón de su parte superior.
2. Revise «Informe»: seleccione el informe firmado o entregado en la lista.
3. Seleccione «Enmendar o añadir un anexo».
4. Elija «Anexo» para añadir información o «Enmienda» para corregir el informe en «Tipo».
5. Escriba por qué se cambia el informe en el campo «Motivo».
6. Seleccione «Crear».

## 5. Cuando su pantalla es distinta

- **Si ** (después del paso 6): Escriba el nuevo texto de la adenda o rectificación en el campo «Findings».
- **Si ** (después del paso 6): Seleccione «Guardar borrador». La nueva versión es un borrador. Fírmela y entréguela como en la guía de firma.
- **Si no (el informe ya está firmado):** Un borrador sin firmar se edita directamente; las adendas y rectificaciones solo existen para un informe firmado («Solo se puede revisar un informe firmado.»).
- **Si el informe ya está entregado:** Si el informe ya fue entregado, la versión original queda como se vio; el paciente ve la versión corregida solo después de que usted la entregue.
- **Si usted no tiene el permiso radiology.report:** Sin el permiso de informes «Enmendar o añadir un anexo» se rechaza.

## 6. Cómo saber que funcionó

- La ventana se cierra, aparece una confirmación y el informe se abre como borrador nuevo.

## 7. Corregir, cancelar o revertir

- Antes de «Crear», pulse «Cancelar». Tras firmar la nueva versión, otros cambios requieren otra adenda; no se sobrescribe nada.

## 8. Problemas frecuentes

- **Qué ve:** «Solo se puede revisar un informe firmado.»
  - **Causa probable:** Solo se puede revisar un informe firmado.
  - **Siguiente paso seguro:** Edite el borrador directamente.
- **Qué ve:** «Se requiere un motivo.»
  - **Causa probable:** El cuadro de motivo está vacío.
  - **Siguiente paso seguro:** Escriba el motivo y cree.
- **Qué ve:** «Un informe firmado no se puede editar. Cree una enmienda o un anexo.»
  - **Causa probable:** Una versión firmada no se edita en el sitio.
  - **Siguiente paso seguro:** Use el botón de adenda o rectificación.
- **Qué ve:** «No tiene permiso para esto.»
  - **Causa probable:** Su rol no tiene el permiso para esta acción.
  - **Siguiente paso seguro:** No use otra cuenta. Pida al administrador de su centro que revise su rol.

## 9. Guías relacionadas

- [Firmar un informe y entregarlo](../clinician/sign-release.md)

### Preguntas frecuentes

**¿Cuál es la diferencia entre los dos tipos?**

Una adenda añade información nueva; una rectificación corrige un error. Ambas conservan el original.

**Última verificación:** 6d4334d · 2026-12-17

**Comentarios:** ¿Algo de esta guía no coincide con su pantalla? Avise al administrador de su centro o al equipo de soporte de Kiorly e indique el nombre de la guía y la versión que figura arriba.
