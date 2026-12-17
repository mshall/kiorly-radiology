import { L, guide, step } from "../../../../tools/guides/author.mjs";
export default guide({
  guideId: "radiology.frontdesk.day-schedule", slug: "day-schedule", taskId: "rad.schedule.view", persona: "frontdesk", module: "scheduling", riskTier: "standard",
  surfaces: ["apps/web/public/index.html", "apps/web/public/ris-ui.js"],
  route: "/app/#schedule", deepLink: "/app/#schedule", breadcrumb: ["schedule"],
  requires: { predicate: { allPerm: ["radiology.view"] }, flags: ["radiology.enabled"] }, device: "web", mobile: "desktopOnly",
  related: ["radiology.frontdesk.schedule-booking"],
  steps: [
    step("s1", "open", "schedule"),
    step("s2", "enter", "schedDate", L("the day you want to see", "اليوم الذي تريد رؤيته", "le jour que vous voulez voir", "el día que quiere ver")),
    step("s3", "click", "schedShow", null, { api: ["GET /v1/schedule"] }),
  ],
  branches: [
    { when: { state: "integratedDepartment" }, text: L("In a hospital or clinic department the day shows your own department's machines only.", "في قسم داخل مستشفى أو عيادة يعرض اليوم أجهزة قسمك فقط.", "Dans un département d'hôpital ou de clinique, la journée n'affiche que les machines de votre département.", "En un departamento de hospital o clínica el día muestra solo las máquinas de su departamento.") },
    { when: { state: "standaloneCentre" }, text: L("A standalone centre sees all of its machines and rooms, one row per machine.", "المركز المستقل يرى كل أجهزته وغرفه بصف لكل جهاز.", "Un centre autonome voit toutes ses machines et salles, une ligne par machine.", "Un centro independiente ve todas sus máquinas y salas, una fila por máquina.") },
  ],
  title: L("See a day's schedule by machine", "عرض جدول يوم حسب الجهاز", "Voir le planning d'une journée par machine", "Ver la agenda de un día por máquina"),
  outcome: L("Look at one day's bookings per machine or room before you promise a time to a patient.", "تطلع على حجوزات يوم واحد لكل جهاز أو غرفة قبل أن تعد المريض بموعد.", "Consulter les réservations d'une journée par machine ou salle avant de promettre une heure à un patient.", "Consultar las reservas de un día por máquina o sala antes de prometer una hora a un paciente."),
  who: L("Front desk staff and anyone who can view radiology.", "موظفو الاستقبال وكل من يملك عرض الأشعة.", "Le personnel d'accueil et toute personne pouvant voir la radiologie.", "Personal de recepción y cualquiera que pueda ver radiología."),
  result: L("The day's schedule appears under the form.", "يظهر جدول اليوم أسفل النموذج.", "Le planning du jour apparaît sous le formulaire.", "La agenda del día aparece debajo del formulario."),
  prereq: [L("Your centre has machines and services set up in configuration.", "مركزك لديه أجهزة وخدمات مضبوطة في الإعدادات.", "Votre centre a des machines et des services configurés.", "Su centro tiene máquinas y servicios configurados.")],
  confirm: [L("The status line says how many bookings the day has, and the list shows them.", "يذكر سطر الحالة عدد حجوزات اليوم وتعرضها القائمة.", "La ligne d'état indique le nombre de réservations du jour et la liste les affiche.", "La línea de estado indica cuántas reservas tiene el día y la lista las muestra.")],
  undo: [L("This page only reads. To change a booking, use the Bookings tab.", "هذه الصفحة للقراءة فقط. لتغيير حجز استخدم تبويب الحجوزات.", "Cette page est en lecture seule. Pour modifier une réservation, utilisez l'onglet des réservations.", "Esta página solo lee. Para cambiar una reserva use la pestaña de reservas.")],
  errors: [
    { see: { key: "e_DATE_INVALID" }, why: L("The date is empty or not valid.", "التاريخ فارغ أو غير صحيح.", "La date est vide ou invalide.", "La fecha está vacía o no es válida."), next: L("Pick a date from the date picker.", "اختر تاريخًا من منتقي التاريخ.", "Choisissez une date dans le sélecteur.", "Elija una fecha del selector.") },
    { ref: "sessionEnded" }, { ref: "noAccess" },
  ],
  faq: [{ q: L("What is the difference from the Bookings tab?", "ما الفرق عن تبويب الحجوزات؟", "Quelle différence avec l'onglet des réservations ?", "¿Qué diferencia hay con la pestaña de reservas?"), a: L("The Bookings tab is where you create and change bookings. This tab only shows the day.", "تبويب الحجوزات لإنشاء الحجوزات وتغييرها. وهذا التبويب يعرض اليوم فقط.", "L'onglet des réservations sert à créer et modifier. Cet onglet montre seulement la journée.", "La pestaña de reservas sirve para crear y cambiar. Esta pestaña solo muestra el día.") }],
});
