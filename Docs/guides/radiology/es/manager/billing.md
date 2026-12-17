---
guideId: radiology.manager.billing
taskId: rad.billing.invoice
persona: manager
product: radiology
locale: es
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

# Facturar o anular un cargo registrado

> Debe revisarlo un hablante nativo antes de publicarse (pasos de resultados, entrega o financieros).

## 1. Qué va a hacer

Revisar los cargos registrados de los exámenes y convertir un cargo en factura, o anular un cargo que no debe facturarse.

**A quién va dirigido:** Responsables del centro y personal de finanzas con el permiso de finanzas.

**Resultado:** Se muestra un número de factura y el cargo sale de la lista de registrados, o el cargo aparece anulado con su motivo registrado.

## 2. Dónde empezar

- **Ruta:** Billing
- **Apertura rápida:** Esta pestaña tiene su propia dirección: el nombre de la pestaña después del signo # (vea el enlace directo en el encabezado de la guía). La barra lateral también tiene un botón de búsqueda (lupa) en su parte superior para buscar una pantalla por nombre.
- **En teléfono o tableta:** Esta tarea está pensada para una pantalla de computadora con la barra de pestañas completa. En el teléfono, pida a un colega en un puesto que la termine.

## 3. Antes de empezar

- El examen se realizó y su cargo se registró. Los cobros en efectivo registrados en recepción también aparecen aquí.
- Permisos necesarios: `radiology.view`, `radiology.finance.view`
- Interruptores que deben estar activados: `radiology.enabled`

## 4. Pasos

1. Abra la pestaña «Billing» en la barra lateral. Si la barra solo muestra iconos, pase el puntero sobre un icono para ver su nombre, o amplíe la barra con el primer botón de su parte superior.
2. Seleccione «Actualizar». Use el filtro de estado en la parte superior derecha de la página para ver cargos registrados, facturados o anulados.

## 5. Cuando su pantalla es distinta

- **Si el cargo está registrado y aún sin factura** (después del paso 2): Seleccione «Invoice». En la fila de un cargo registrado.
- **Si el cargo está registrado y aún sin factura** (después del paso 2): Seleccione «Anular». Solo para un cargo que no debe facturarse. Indique el motivo cuando se pida: «¿Anular este cargo?» «El cargo se anula y se registra con su motivo. Después no se podrá facturar.»
- **Si usted no tiene el permiso radiology.finance.view:** Sin el permiso de finanzas la lista y cada botón aquí se rechazan con un mensaje de permiso.
- **Si su radiología es un departamento dentro de un hospital o clínica:** En un departamento de hospital o clínica los cargos son los de su departamento; cómo llegan a las cuentas del hospital está fuera de esta página.
- **Si su radiología es un centro independiente:** Un centro independiente factura aquí sus propios cargos y ve sus cifras en «Inteligencia financiera»: «Cada cifra indica cómo se calcula y de dónde procede. Una cifra a la que le falta un dato es desconocida, no cero.»

## 6. Cómo saber que funcionó

- Tras «Invoice» un mensaje muestra el número de factura («Invoice») y la lista se actualiza.

## 7. Corregir, cancelar o revertir

- Un cargo se anula con «Anular» y un motivo, antes de facturarlo. Una factura emitida no se borra desde esta página; pregunte a su contador cómo corregirla.

## 8. Problemas frecuentes

- **Qué ve:** «No hay nada que facturar para esta reserva.»
  - **Causa probable:** La reserva no tiene cargo registrado.
  - **Siguiente paso seguro:** Revise el filtro de estado y la reserva y actualice.
- **Qué ve:** «This plan has no price in your market yet. Kiorly will confirm it.»
  - **Causa probable:** El servicio no tiene precio activo.
  - **Siguiente paso seguro:** Pida al administrador que fije el precio en la configuración.
- **Qué ve:** «A different person must approve this refund first.»
  - **Causa probable:** Un reembolso necesita la aprobación de una segunda persona.
  - **Siguiente paso seguro:** Pida a otro usuario de finanzas que lo apruebe en la lista de solicitudes de reembolso.
- **Qué ve:** «No tiene permiso para esto.»
  - **Causa probable:** Su rol no tiene el permiso para esta acción.
  - **Siguiente paso seguro:** No use otra cuenta. Pida al administrador de su centro que revise su rol.

## 9. Guías relacionadas

- [Reservar un examen en una máquina](../frontdesk/schedule-booking.md)

### Preguntas frecuentes

**¿Por qué una cifra aparece como desconocida y no cero?**

«Cada cifra indica cómo se calcula y de dónde procede. Una cifra a la que le falta un dato es desconocida, no cero.»

**Última verificación:** 6d4334d · 2026-12-17

**Comentarios:** ¿Algo de esta guía no coincide con su pantalla? Avise al administrador de su centro o al equipo de soporte de Kiorly e indique el nombre de la guía y la versión que figura arriba.
