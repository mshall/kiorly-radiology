---
guideId: radiology.frontdesk.schedule-booking
taskId: rad.booking.create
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

# Reservar un examen en una máquina

> Borrador automático: aún no revisado por un hablante nativo.

## 1. Qué va a hacer

Reservar a un paciente para un servicio de imagen en una máquina y hora concretas y luego confirmar la reserva.

**A quién va dirigido:** Personal de recepción.

**Resultado:** La reserva aparece en el calendario del día de esa máquina y, una vez confirmada, se puede registrar la llegada del paciente.

## 2. Dónde empezar

- **Ruta:** Recepción
- **Apertura rápida:** Esta pestaña tiene su propia dirección: el nombre de la pestaña después del signo # (vea el enlace directo en el encabezado de la guía). La barra lateral también tiene un botón de búsqueda (lupa) en su parte superior para buscar una pantalla por nombre.
- **En teléfono o tableta:** Esta tarea está pensada para una pantalla de computadora con la barra de pestañas completa. En el teléfono, pida a un colega en un puesto que la termine.

## 3. Antes de empezar

- El paciente existe. Si no, regístrelo antes en la pestaña Pacientes: busque antes de registrar, porque un teléfono compartido no es la misma persona.
- Para un servicio que requiere derivación, la derivación se reclama o recibe antes (vea la guía de derivaciones).
- Permisos necesarios: `radiology.view`, `radiology.register`
- Interruptores que deben estar activados: `radiology.enabled`

## 4. Pasos

1. Abra la pestaña «Recepción» en la barra lateral. Si la barra solo muestra iconos, pase el puntero sobre un icono para ver su nombre, o amplíe la barra con el primer botón de su parte superior.
2. Seleccione «Nueva reserva».
3. Elija el servicio de imagen (fija la modalidad, por ejemplo ecografía o radiografía) en «Servicio».
4. Escriba la clave del paciente que se muestra tras buscarlo o registrarlo en la pestaña Pacientes en el campo «Paciente».
5. Elija la máquina o sala que corresponde al servicio en «Máquina».
6. Escriba la fecha y la hora de inicio en el campo «Iniciar».
7. Seleccione «Crear».

## 5. Cuando su pantalla es distinta

- **Si la derivación es digital con una referencia** (después del paso 6): Escriba el ID de la derivación impreso en la derivación en el campo «ID de la derivación».
- **Si ** (después del paso 7): Seleccione «Confirmar». Seleccione primero la nueva reserva en el calendario; los botones dependen de su estado.
- **Si su radiología es un departamento dentro de un hospital o clínica:** En un departamento de hospital o clínica solo ve y reserva los servicios y máquinas de su departamento. Si aparece el mensaje de departamento, pida al administrador que lo asigne.
- **Si su radiología es un centro independiente:** Un centro independiente reserva todos sus servicios y máquinas. Un paciente sin cita se reserva de la misma forma.
- **Si usted no tiene el permiso radiology.register:** Sin el permiso de reserva el calendario no está disponible; esta guía no aplica.
- **Si sin conexión:** No hay modo sin conexión: el servidor comprueba cada franja. Reintente cuando haya conexión.

## 6. Cómo saber que funcionó

- La ventana se cierra y la reserva aparece en el calendario a la hora elegida en la máquina elegida.
- Tras confirmar, la etiqueta de estado pasa de solicitada a confirmada.

## 7. Corregir, cancelar o revertir

- Para cambiar la hora o la máquina, seleccione la reserva y use «Mover», o arrástrela en el calendario. Para detenerla, selecciónela, use «Cancelar» y confirme; la franja se libera y se necesita una reserva nueva.

## 8. Problemas frecuentes

- **Qué ve:** «Esa hora o esa máquina no está disponible.»
  - **Causa probable:** Otra reserva o bloqueo ya usa esa máquina y hora.
  - **Siguiente paso seguro:** Elija otra hora o máquina en la misma ventana.
- **Qué ve:** «La máquina no realiza este tipo de examen.»
  - **Causa probable:** La máquina no realiza la modalidad del servicio.
  - **Siguiente paso seguro:** Elija una máquina del tipo correcto.
- **Qué ve:** «This examination needs a referral.»
  - **Causa probable:** Este servicio requiere derivación y no se indicó ninguna.
  - **Siguiente paso seguro:** Reclame o reciba la derivación y luego escriba su ID.
- **Qué ve:** «No está asignado a este departamento.»
  - **Causa probable:** En un departamento de hospital o clínica solo puede actuar sobre el trabajo de su departamento.
  - **Siguiente paso seguro:** Pida al administrador que lo asigne al departamento, o pase el asunto a quien lo esté.
- **Qué ve:** «No tiene permiso para esto.»
  - **Causa probable:** Su rol no tiene el permiso para esta acción.
  - **Siguiente paso seguro:** No use otra cuenta. Pida al administrador de su centro que revise su rol.

## 9. Guías relacionadas

- [Reclamar la derivación digital de un paciente](../frontdesk/referral-claim.md)
- [Realizar un examen desde la lista de trabajo del técnico](../technician/worklist-exam.md)
- [Facturar o anular un cargo registrado](../manager/billing.md)

### Preguntas frecuentes

**¿Puedo reservar a un paciente no registrado?**

No. La reserva necesita la clave del paciente, que solo existe tras el registro.

**Última verificación:** 6d4334d · 2026-12-17

**Comentarios:** ¿Algo de esta guía no coincide con su pantalla? Avise al administrador de su centro o al equipo de soporte de Kiorly e indique el nombre de la guía y la versión que figura arriba.
