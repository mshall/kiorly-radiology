---
guideId: radiology.frontdesk.day-schedule
taskId: rad.schedule.view
persona: frontdesk
product: radiology
locale: es
dir: ltr
riskTier: standard
reviewStatus: MACHINE_DRAFT
route: /app/#schedule
deepLink: /app/#schedule
sourceVersion: 6d4334d
lastVerified: 2026-12-17
lastVerifiedResult: SOURCE_CHECKED_NOT_RUN_LIVE
---

# Ver la agenda de un día por máquina

> Borrador automático: aún no revisado por un hablante nativo.

## 1. Qué va a hacer

Consultar las reservas de un día por máquina o sala antes de prometer una hora a un paciente.

**A quién va dirigido:** Personal de recepción y cualquiera que pueda ver radiología.

**Resultado:** La agenda del día aparece debajo del formulario.

## 2. Dónde empezar

- **Ruta:** Agenda
- **Apertura rápida:** Esta pestaña tiene su propia dirección: el nombre de la pestaña después del signo # (vea el enlace directo en el encabezado de la guía). La barra lateral también tiene un botón de búsqueda (lupa) en su parte superior para buscar una pantalla por nombre.
- **En teléfono o tableta:** Esta tarea está pensada para una pantalla de computadora con la barra de pestañas completa. En el teléfono, pida a un colega en un puesto que la termine.

## 3. Antes de empezar

- Su centro tiene máquinas y servicios configurados.
- Permisos necesarios: `radiology.view`
- Interruptores que deben estar activados: `radiology.enabled`

## 4. Pasos

1. Abra la pestaña «Agenda» en la barra lateral. Si la barra solo muestra iconos, pase el puntero sobre un icono para ver su nombre, o amplíe la barra con el primer botón de su parte superior.
2. Escriba el día que quiere ver en el campo «Fecha».
3. Seleccione «Mostrar el día».

## 5. Cuando su pantalla es distinta

- **Si su radiología es un departamento dentro de un hospital o clínica:** En un departamento de hospital o clínica el día muestra solo las máquinas de su departamento.
- **Si su radiología es un centro independiente:** Un centro independiente ve todas sus máquinas y salas, una fila por máquina.

## 6. Cómo saber que funcionó

- La línea de estado indica cuántas reservas tiene el día y la lista las muestra.

## 7. Corregir, cancelar o revertir

- Esta página solo lee. Para cambiar una reserva use la pestaña de reservas.

## 8. Problemas frecuentes

- **Qué ve:** «Introduzca una fecha válida.»
  - **Causa probable:** La fecha está vacía o no es válida.
  - **Siguiente paso seguro:** Elija una fecha del selector.
- **Qué ve:** «Primero introduzca un token de acceso válido.»
  - **Causa probable:** La sesión terminó o falta el token de acceso.
  - **Siguiente paso seguro:** Vuelva a iniciar sesión y compruebe si se guardó su última acción antes de repetirla.
- **Qué ve:** «No tiene permiso para esto.»
  - **Causa probable:** Su rol no tiene el permiso para esta acción.
  - **Siguiente paso seguro:** No use otra cuenta. Pida al administrador de su centro que revise su rol.

## 9. Guías relacionadas

- [Reservar un examen en una máquina](../frontdesk/schedule-booking.md)

### Preguntas frecuentes

**¿Qué diferencia hay con la pestaña de reservas?**

La pestaña de reservas sirve para crear y cambiar. Esta pestaña solo muestra el día.

**Última verificación:** 6d4334d · 2026-12-17

**Comentarios:** ¿Algo de esta guía no coincide con su pantalla? Avise al administrador de su centro o al equipo de soporte de Kiorly e indique el nombre de la guía y la versión que figura arriba.
