import { L, guide, step } from "../../../../tools/guides/author.mjs";
export default guide({
  guideId: "radiology.clinician.report-draft", slug: "report-draft", taskId: "rad.report.draft", persona: "clinician", module: "reporting", riskTier: "clinical",
  surfaces: ["apps/web/public/index.html", "apps/web/public/ris-ui.js"],
  route: "/app/#rad", deepLink: "/app/#rad", breadcrumb: ["rad"],
  requires: { predicate: { allPerm: ["radiology.view", "radiology.report"] }, flags: ["radiology.enabled"] }, device: "web", mobile: "desktopOnly",
  related: ["radiology.technician.viewer-study", "radiology.clinician.sign-release"],
  steps: [
    step("s1", "open", "rad"),
    step("s2", "click", "startReport", null, { note: L("Use it on an exam tagged {{readyToReport}}. To continue an existing draft, select the draft in the list instead.", "استخدمه على فحص بعلامة {{readyToReport}}. ولمتابعة مسودة موجودة اخترها من القائمة بدلًا من ذلك.", "Utilisez-le sur un examen portant l'étiquette {{readyToReport}}. Pour reprendre un brouillon existant, sélectionnez-le dans la liste.", "Úselo en un examen con la etiqueta {{readyToReport}}. Para seguir un borrador existente, selecciónelo en la lista."), api: ["POST /v1/exams/:id/report"] }),
    step("s3", "click", "viewImages", null, { note: L("Review the images in the viewer, then come back to the report.", "راجع الصور في العارض ثم ارجع إلى التقرير.", "Relisez les images dans la visionneuse, puis revenez au rapport.", "Revise las imágenes en el visor y vuelva al informe.") }),
    step("s4", "choose", "tplLabel", L("a layout, or {{tplNone}}. A layout only adds empty headings; you write the findings", "تخطيطًا أو {{tplNone}}. التخطيط يضيف عناوين فارغة فقط؛ وأنت تكتب النتائج", "une mise en page, ou {{tplNone}}. Elle n'ajoute que des titres vides ; vous écrivez les observations", "un diseño, o {{tplNone}}. Un diseño solo añade encabezados vacíos; usted escribe los hallazgos"), { api: ["POST /v1/reports/:id/apply-template"] }),
    step("s5", "enter", "technique", L("how the examination was done", "كيف أُجري الفحص", "comment l'examen a été réalisé", "cómo se realizó el examen")),
    step("s6", "enter", "findings", L("what you see on the images", "ما تراه في الصور", "ce que vous voyez sur les images", "lo que ve en las imágenes")),
    step("s7", "enter", "impression", L("your conclusion", "خلاصتك", "votre conclusion", "su conclusión")),
    step("s8", "click", "saveDraft", null, { api: ["PUT /v1/reports/:id/draft"] }),
    step("s9", "click", "submitReview", null, { when: { state: "peerReviewRequired" }, insertAfter: "s8", api: ["POST /v1/reports/:id/submit-review"] }),
  ],
  branches: [
    { when: { state: "aiAssisted" }, text: L("If an AI tool helped with the draft, the page asks you to confirm that you reviewed the AI-assisted content before you can go on. Primary diagnosis is always your own reading.", "إذا ساعدت أداة ذكاء اصطناعي في المسودة فتطلب الصفحة تأكيد مراجعتك للمحتوى المدعوم بالذكاء الاصطناعي قبل المتابعة. التشخيص الأساسي دائمًا قراءتك أنت.", "Si un outil d'IA a aidé pour le brouillon, la page demande de confirmer que vous avez relu le contenu assisté par IA avant de continuer. Le diagnostic principal reste toujours votre propre lecture.", "Si una herramienta de IA ayudó con el borrador, la página pide confirmar que revisó el contenido asistido por IA antes de continuar. El diagnóstico principal es siempre su propia lectura.") },
    { when: { state: "reportSigned" }, text: L("A signed report cannot be edited here; the form is read-only. Use the addendum guide.", "التقرير الموقَّع لا يُعدَّل هنا؛ والنموذج للقراءة فقط. استخدم دليل الملحق.", "Un rapport signé ne se modifie pas ici ; le formulaire est en lecture seule. Utilisez le guide de l'addendum.", "Un informe firmado no se edita aquí; el formulario es de solo lectura. Use la guía de adendas.") },
    { when: { state: "integratedDepartment" }, text: L("In a hospital or clinic department you only see reports of exams in your own department.", "في قسم داخل مستشفى أو عيادة ترى تقارير فحوص قسمك فقط.", "Dans un département d'hôpital ou de clinique, vous ne voyez que les rapports des examens de votre département.", "En un departamento de hospital o clínica solo ve los informes de los exámenes de su departamento.") },
    { when: { not: { perm: "radiology.report" } }, text: L("Without the reporting permission the list stays empty and the form is refused.", "بدون صلاحية التقارير تبقى القائمة فارغة ويُرفض النموذج.", "Sans la permission de rapport, la liste reste vide et le formulaire est refusé.", "Sin el permiso de informes la lista queda vacía y el formulario se rechaza.") },
  ],
  title: L("Write and save a report draft", "كتابة مسودة تقرير وحفظها", "Rédiger et enregistrer un brouillon de rapport", "Redactar y guardar un borrador de informe"),
  outcome: L("Start the report for an exam, write technique, findings and impression, and save the draft.", "تبدأ تقرير فحص وتكتب التقنية والنتائج والانطباع وتحفظ المسودة.", "Démarrer le rapport d'un examen, rédiger technique, observations et impression, puis enregistrer le brouillon.", "Iniciar el informe de un examen, redactar técnica, hallazgos e impresión y guardar el borrador."),
  who: L("Radiologists and reporting clinicians.", "أخصائيو الأشعة والأطباء كاتبو التقارير.", "Les radiologues et cliniciens rapporteurs.", "Radiólogos y clínicos informantes."),
  result: L("The report shows the step {{stepDraft}} and the draft is saved; it is ready to sign (see the next guide).", "يعرض التقرير الخطوة {{stepDraft}} وتُحفظ المسودة؛ وهي جاهزة للتوقيع (راجع الدليل التالي).", "Le rapport affiche l'étape {{stepDraft}} et le brouillon est enregistré ; il est prêt à signer (voir le guide suivant).", "El informe muestra el paso {{stepDraft}} y el borrador queda guardado; está listo para firmar (vea la guía siguiente)."),
  prereq: [
    L("The images are linked to the exam (see the study guide) and the quality check passed.", "الصور مرتبطة بالفحص (راجع دليل الدراسة) واجتاز فحص الجودة.", "Les images sont liées à l'examen (voir le guide des études) et le contrôle qualité est réussi.", "Las imágenes están vinculadas al examen (vea la guía de estudios) y el control de calidad se aprobó."),
  ],
  confirm: [
    L("A confirmation appears and the progress strip stays at {{stepDraft}}. Reopening the report shows what you saved.", "يظهر تأكيد ويبقى شريط التقدم عند {{stepDraft}}. وعند إعادة فتح التقرير ترى ما حفظته.", "Une confirmation apparaît et la barre de progression reste sur {{stepDraft}}. Rouvrir le rapport montre ce que vous avez enregistré.", "Aparece una confirmación y la barra de progreso queda en {{stepDraft}}. Al reabrir el informe se ve lo guardado."),
  ],
  undo: [
    L("A draft can be saved again and again; the latest save is kept. A draft is not deleted from here.", "يمكن حفظ المسودة مرارًا؛ ويُحتفظ بآخر حفظ. ولا تُحذف المسودة من هنا.", "Un brouillon peut être enregistré à répétition ; le dernier enregistrement est conservé. Un brouillon ne se supprime pas d'ici.", "Un borrador se puede guardar una y otra vez; se conserva el último guardado. Un borrador no se borra desde aquí."),
  ],
  errors: [
    { see: { key: "e_EMPTY_REPORT" }, why: L("Findings or impression is empty.", "النتائج أو الانطباع فارغ.", "Observations ou impression vides.", "Hallazgos o impresión vacíos."), next: L("Write both, then save.", "اكتب الاثنين ثم احفظ.", "Rédigez les deux, puis enregistrez.", "Escriba ambos y guarde.") },
    { see: { key: "e_AI_REVIEW_REQUIRED" }, why: L("The draft was AI-assisted and you have not confirmed your review.", "المسودة بمساعدة الذكاء الاصطناعي ولم تؤكد مراجعتك.", "Le brouillon a été assisté par IA et vous n'avez pas confirmé votre relecture.", "El borrador fue asistido por IA y no confirmó su revisión."), next: L("Review the content, then confirm.", "راجع المحتوى ثم أكّد.", "Relisez le contenu, puis confirmez.", "Revise el contenido y confirme.") },
    { see: { key: "e_NOT_ASSIGNED_RADIOLOGIST" }, why: L("The report is assigned to another radiologist.", "التقرير مُسند لأخصائي آخر.", "Le rapport est attribué à un autre radiologue.", "El informe está asignado a otro radiólogo."), next: L("Ask your administrator to reassign it.", "اطلب من المسؤول إعادة إسناده.", "Demandez à votre administrateur de le réattribuer.", "Pida al administrador que lo reasigne.") },
    { see: { key: "e_VERSION_CONFLICT" }, why: L("Someone saved the report after you opened it.", "شخص آخر حفظ التقرير بعد أن فتحته.", "Quelqu'un a enregistré le rapport après votre ouverture.", "Alguien guardó el informe después de que usted lo abrió."), next: L("Reopen the report, check the latest text, then repeat your change.", "أعد فتح التقرير وراجع آخر نص ثم كرر تعديلك.", "Rouvrez le rapport, vérifiez le dernier texte, puis refaites votre modification.", "Reabra el informe, revise el último texto y repita su cambio.") },
    { ref: "wrongDepartment" }, { ref: "noAccess" },
  ],
  faq: [
    { q: L("Can the layout write my findings?", "هل يكتب التخطيط نتائجي؟", "La mise en page peut-elle rédiger mes observations ?", "¿Puede el diseño escribir mis hallazgos?"), a: L("{{tplHint}}", "{{tplHint}}", "{{tplHint}}", "{{tplHint}}") },
  ],
});
