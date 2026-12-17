---
guideId: radiology.frontdesk.referral-claim
taskId: rad.referral.claim
persona: frontdesk
product: radiology
locale: es
dir: ltr
riskTier: standard
reviewStatus: MACHINE_DRAFT
route: /app/#reception
deepLink: /app/#reception
sourceVersion: 6d4334d
lastVerified: 2026-12-17
lastVerifiedResult: SOURCE_CHECKED_NOT_RUN_LIVE
---

# Reclamar la derivación digital de un paciente

> Borrador automático: aún no revisado por un hablante nativo.

## 1. Qué va a hacer

Vincular una derivación de imagen digital a su centro con su referencia y la prueba del paciente, para usarla en una reserva.

**A quién va dirigido:** Personal de recepción.

**Resultado:** La derivación queda reclamada y su ID se puede escribir en una reserva nueva.

## 2. Dónde empezar

- **Ruta:** Recepción
- **Apertura rápida:** Esta pestaña tiene su propia dirección: el nombre de la pestaña después del signo # (vea el enlace directo en el encabezado de la guía). La barra lateral también tiene un botón de búsqueda (lupa) en su parte superior para buscar una pantalla por nombre.
- **En teléfono o tableta:** Esta tarea está pensada para una pantalla de computadora con la barra de pestañas completa. En el teléfono, pida a un colega en un puesto que la termine.

## 3. Antes de empezar

- El paciente está presente o le dio la referencia y la prueba.
- Permisos necesarios: `radiology.view`, `radiology.register`
- Interruptores que deben estar activados: `radiology.enabled`

## 4. Pasos

1. Abra la pestaña «Recepción» en la barra lateral. Si la barra solo muestra iconos, pase el puntero sobre un icono para ver su nombre, o amplíe la barra con el primer botón de su parte superior.
2. Escriba la referencia impresa en la derivación digital del paciente en el campo «Referencia».
3. Escriba la prueba que le da el paciente, por ejemplo el código recibido con la derivación en el campo «Comprobante del paciente».
4. Seleccione «Reclamar». Es el botón debajo del formulario, no el título de arriba.

## 5. Cuando su pantalla es distinta

- **Si la derivación llegó en papel:** Una derivación en papel no se reclama aquí. Se recibe como derivación en papel y se confirman los datos del médico remitente; esta página web aún no tiene pantalla para eso, pásela a su administrador.
- **Si su radiología es un departamento dentro de un hospital o clínica:** Cuando su radiología es un departamento de un hospital o clínica, las derivaciones también pueden anunciarse desde el sistema de la clínica y esperar en una bandeja de entrada. Esa bandeja no está en esta página web; use la aplicación móvil del personal o consulte al administrador.
- **Si su radiología es un centro independiente:** Un centro independiente recibe derivaciones de clínicos externos, digitales o en papel. Ambas llevan al mismo paso de reserva.
- **Si usted no tiene el permiso radiology.register:** Sin el permiso de registro la reclamación se rechaza con un mensaje de permiso.

## 6. Cómo saber que funcionó

- Aparece una confirmación y el área de resultado muestra la derivación reclamada.

## 7. Corregir, cancelar o revertir

- Una reclamación no se puede deshacer desde esta página. Si reclamó la derivación equivocada, avise al administrador; no intente reclamarla otra vez.

## 8. Problemas frecuentes

- **Qué ve:** «Esta derivación ya fue reclamada.»
  - **Causa probable:** La derivación ya fue reclamada.
  - **Siguiente paso seguro:** Pregunte al paciente si otro centro la usó; no repita la reclamación.
- **Qué ve:** «Pida al paciente un documento de identidad.»
  - **Causa probable:** Falta la prueba del paciente o es incorrecta.
  - **Siguiente paso seguro:** Pida otra vez el código al paciente y escríbalo con cuidado.
- **Qué ve:** «A valid referral is required for this examination.»
  - **Causa probable:** La derivación está vencida, cancelada o no es válida para este centro.
  - **Siguiente paso seguro:** Pida una derivación nueva al médico remitente.
- **Qué ve:** «No tiene permiso para esto.»
  - **Causa probable:** Su rol no tiene el permiso para esta acción.
  - **Siguiente paso seguro:** No use otra cuenta. Pida al administrador de su centro que revise su rol.
- **Qué ve:** «Primero introduzca un token de acceso válido.»
  - **Causa probable:** La sesión terminó o falta el token de acceso.
  - **Siguiente paso seguro:** Vuelva a iniciar sesión y compruebe si se guardó su última acción antes de repetirla.

## 9. Guías relacionadas

- [Reservar un examen en una máquina](../frontdesk/schedule-booking.md)

### Preguntas frecuentes

**¿Siempre se necesita derivación?**

Solo para los servicios que la exigen. La reserva se lo indica con un mensaje.

**Última verificación:** 6d4334d · 2026-12-17

**Comentarios:** ¿Algo de esta guía no coincide con su pantalla? Avise al administrador de su centro o al equipo de soporte de Kiorly e indique el nombre de la guía y la versión que figura arriba.
