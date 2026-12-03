// Integrations workspace (PACS and Google Drive). Presentation only: the API enforces permissions, flags, consent and secrecy.
// Secrets are write-only: no value is ever shown. All server text is written with textContent only.
export function initIntegrations({ api, tr, errText, el, $, show, getLang, confirm = async () => true }) {
  const root = $("#integrations");
  const pacsStatus = $("#ixpacsstatus"), driveStatus = $("#ixdrivestatus"), msg = $("#ixmsg");
  const pacsForm = $("#ixpacsform"), secretForm = $("#ixsecretform"), studyForm = $("#ixstudyform"), driveForm = $("#ixdriveform"), driveOffForm = $("#ixdriveoffform"), pacsOffForm = $("#ixpacsoffform");
  let lastPacs = null, lastDrive = null, lastSecrets = [], lastAttach = [], lastExports = [];
  const say = (k, extra) => { msg.textContent = extra ? `${tr(k)} ${extra}` : tr(k); };
  const fail = (e) => { msg.textContent = errText(e); };
  const tag = (text, cls) => el("span", text, cls ? `tag ${cls}` : "tag");

  function renderPacs() {
    const p = lastPacs; pacsStatus.replaceChildren(); if (!p) return;
    pacsStatus.append(tag(p.flagOn ? tr("ixFlagOn") : tr("ixFlagOff"), p.flagOn ? "ok" : "warn"), document.createTextNode(" "), tag(!p.configured ? tr("ixNotConfigured") : p.enabled ? tr("ixEnabled") : tr("ixDisabled"), p.enabled ? "ok" : ""));
    if (p.lastTest) pacsStatus.append(document.createTextNode(" "), tag(`${tr("ixLastTest")}: ${p.lastTest.ok ? tr("ixOk") : tr("ixFailed") + " " + (p.lastTest.code ?? "")}`, p.lastTest.ok ? "ok" : "warn"));
    if (!p.flagOn) pacsStatus.append(el("p", tr("ixFlagOffHint"), "hint"));
    const c = p.config; if (c) {
      const f = pacsForm.elements; f.baseUrl.value = c.baseUrl ?? ""; f.authType.value = c.auth?.type ?? "basic";
      f.usernameRef.value = c.auth?.usernameRef ?? ""; f.secretRef.value = c.auth?.passwordRef ?? c.auth?.tokenRef ?? "";
      f.caRef.value = c.tls?.caRef ?? ""; f.clientCertRef.value = c.tls?.clientCertRef ?? ""; f.clientKeyRef.value = c.tls?.clientKeyRef ?? "";
      f.timeoutMs.value = c.timeoutMs ?? ""; f.viewer.value = c.viewer?.urlTemplate ?? ""; f.autoAttach.checked = !!p.settings?.autoAttachReports; f.enabled.checked = !!p.enabled;
    }
    syncAuthFields();
  }
  function syncAuthFields() {
    const t = pacsForm.elements.authType.value;
    pacsForm.querySelector("[data-for=user]").hidden = t !== "basic";
    pacsForm.querySelector("[data-for=secret]").hidden = t === "none";
    pacsForm.elements.secretRef.labels[0].querySelector("span").textContent = tr(t === "bearer" ? "ixTokenRef" : "ixPassRef");
  }
  function renderSecrets() {
    const ul = $("#ixsecrets"); ul.replaceChildren();
    if (!lastSecrets.length) ul.append(el("li", tr("ixSecretNone")));
    for (const n of lastSecrets) { const li = el("li", undefined, "cand"); li.append(el("span", `secret://${n}`, "mono")); const b = el("button", tr("ixDelete"), "go"); b.type = "button"; b.addEventListener("click", () => api("DELETE", `/v1/integrations/secrets/${encodeURIComponent(n)}`).then(() => loadSecrets()).catch(fail)); li.append(b); ul.append(li); }
  }
  function renderAttach() {
    const ul = $("#ixattach"); ul.replaceChildren(); if (!lastAttach.length) ul.append(el("li", tr("ixNone")));
    for (const a of lastAttach) {
      const li = el("li", undefined, "cand"); li.append(el("span", `${a.reportId.slice(0, 8)} v${a.versionNo}`, "mono"), tag(tr("ixa_" + a.state), a.state === "DONE" ? "ok" : a.state === "DEAD" || a.state === "FAILED" ? "warn" : ""));
      if (a.lastError) li.append(tag(a.lastError, "warn"));
      if (a.state === "DEAD" || a.state === "FAILED") { const b = el("button", tr("ixRetry"), "go"); b.type = "button"; b.addEventListener("click", () => api("POST", `/v1/integrations/pacs/attachments/${encodeURIComponent(a.reportId)}/${a.versionNo}/retry`).then(loadPacs).catch(fail)); li.append(b); }
      ul.append(li);
    }
  }
  function renderDrive() {
    const d = lastDrive; driveStatus.replaceChildren(); if (!d) return;
    if (d.mode === "off") driveStatus.append(tag(tr("ixDriveOff"), "warn"));
    if (d.mode === "mock") driveStatus.append(tag(tr("ixTestMode"), "warn"), document.createTextNode(" "));
    driveStatus.append(tag(d.flagOn ? tr("ixFlagOn") : tr("ixFlagOff"), d.flagOn ? "ok" : "warn"), document.createTextNode(" "), tag(tr("ixds_" + d.state), d.state === "CONNECTED" ? "ok" : d.state === "AUTH_LOST" ? "warn" : ""));
    if (d.folderName) driveStatus.append(document.createTextNode(" "), tag(`${tr("ixFolder")}: ${d.folderName}`));
    if (d.consent) driveStatus.append(el("p", `${tr("ixConsentGiven")}: ${d.consent.version} · ${new Date(d.consent.at).toISOString().slice(0, 10)}`, "hint"));
    if (!d.flagOn) driveStatus.append(el("p", tr("ixFlagOffHint"), "hint"));
    const connected = d.state === "CONNECTED";
    $("#ixconsentblock").hidden = connected; driveOffForm.hidden = !connected && d.state !== "AUTH_LOST"; $("#ixdrivesettings").hidden = !connected;
    $("#ixauto").checked = !!d.settings?.autoExportReports;
    $("#ixdriveexportform").hidden = !connected;
  }
  function renderExports() {
    const ul = $("#ixexports"); ul.replaceChildren(); if (!lastExports.length) ul.append(el("li", tr("ixNone")));
    for (const x of lastExports.slice(0, 30)) {
      const li = el("li", undefined, "cand"); li.append(el("span", x.fileName, "mono"), tag(tr("ixe_" + x.state), x.state === "DONE" ? "ok" : x.state === "DEAD" ? "warn" : ""));
      if (x.lastError) li.append(tag(x.lastError, "warn"));
      if (x.totalBytes) li.append(tag(`${Math.round((x.uploadedBytes / x.totalBytes) * 100)}%`));
      if (x.state === "DEAD" || x.state === "FAILED" || x.state === "CANCELLED") { const b = el("button", tr("ixRetry"), "go"); b.type = "button"; b.addEventListener("click", () => api("POST", `/v1/integrations/drive/exports/${encodeURIComponent(x.id)}/retry`).then(loadDrive).catch(fail)); li.append(b); }
      ul.append(li);
    }
  }
  const loadSecrets = () => api("GET", "/v1/integrations/secrets").then((r) => { lastSecrets = r.names; renderSecrets(); }).catch(fail);
  const loadPacs = () => Promise.all([api("GET", "/v1/integrations/pacs"), api("GET", "/v1/integrations/pacs/attachments")]).then(([p, a]) => { lastPacs = p; lastAttach = a; renderPacs(); renderAttach(); }).catch(fail);
  const loadDrive = () => Promise.all([api("GET", "/v1/integrations/drive"), api("GET", "/v1/integrations/drive/exports").catch(() => [])]).then(([d, e]) => { lastDrive = d; lastExports = e; renderDrive(); renderExports(); }).catch(fail);
  const loadAll = () => { msg.textContent = ""; void loadPacs(); void loadSecrets(); void loadDrive(); };

  pacsForm.elements.viewer.placeholder = "https://viewer.example/viewer?StudyInstanceUIDs={studyUid}#token={token}";
  $("#ixrefresh").addEventListener("click", loadAll);
  pacsForm.elements.authType.addEventListener("change", syncAuthFields);
  document.addEventListener("kx-lang", () => { syncAuthFields(); renderPacs(); renderSecrets(); renderAttach(); renderDrive(); renderExports(); });
  document.querySelector("[data-tab=integrations]").addEventListener("click", loadAll);

  pacsForm.addEventListener("submit", (e) => {
    e.preventDefault(); const f = pacsForm.elements; const t = f.authType.value;
    const auth = t === "none" ? { type: "none" } : t === "basic" ? { type: "basic", usernameRef: f.usernameRef.value.trim(), passwordRef: f.secretRef.value.trim() } : { type: "bearer", tokenRef: f.secretRef.value.trim() };
    const tls = Object.fromEntries([["caRef", f.caRef.value.trim()], ["clientCertRef", f.clientCertRef.value.trim()], ["clientKeyRef", f.clientKeyRef.value.trim()]].filter(([, v]) => v));
    const config = { baseUrl: f.baseUrl.value.trim(), auth, ...(Object.keys(tls).length ? { tls } : {}), ...(f.timeoutMs.value ? { timeoutMs: Number(f.timeoutMs.value) } : {}), ...(f.viewer.value.trim() ? { viewer: { urlTemplate: f.viewer.value.trim() } } : {}) };
    api("PUT", "/v1/integrations/pacs", { config, settings: { autoAttachReports: f.autoAttach.checked }, enabled: f.enabled.checked }).then(() => { say("ixSaved"); return loadPacs(); }).catch(fail);
  });
  $("#ixtest").addEventListener("click", () => api("POST", "/v1/integrations/pacs/test").then((r) => { msg.textContent = r.ok ? `${tr("ixOk")} (${r.ms} ms)` : `${tr("ixFailed")}: ${tr("e_" + r.code) === "e_" + r.code ? r.code : tr("e_" + r.code)}`; return loadPacs(); }).catch(fail));
  pacsOffForm.addEventListener("submit", async (e) => { e.preventDefault(); if (!(await confirm({ title: "cfDisablePacs", body: "cfDisablePacsBody", confirmKey: "ixDisable" }))) return; api("POST", "/v1/integrations/pacs/disable", { reason: pacsOffForm.elements.reason.value }).then(() => { pacsOffForm.reset(); say("ixSaved"); return loadPacs(); }).catch(fail); });
  secretForm.addEventListener("submit", (e) => {
    e.preventDefault(); const f = secretForm.elements;
    api("PUT", `/v1/integrations/secrets/${encodeURIComponent(f.name.value.trim())}`, { value: f.value.value }).then((r) => { secretForm.reset(); say("ixSecretStored", r.ref); return loadSecrets(); }).catch(fail);
  });
  studyForm.addEventListener("click", (e) => {
    const act = e.target?.dataset?.act3; if (!act) return; const f = studyForm.elements; const exam = encodeURIComponent(f.examId.value.trim()), report = encodeURIComponent(f.reportId.value.trim());
    if (act === "sync") api("POST", `/v1/exams/${exam}/pacs/sync`).then((r) => { show(r); say("ixDone"); }).catch(fail);
    else if (act === "study") api("GET", `/v1/exams/${exam}/study`).then((r) => { show(r); say("ixDone"); }).catch(fail);
    else if (act === "viewer") api("POST", `/v1/exams/${exam}/viewer-launch`).then((r) => { say("ixViewerNote"); window.open(r.url, "_blank", "noopener,noreferrer"); }).catch(fail);
    else if (act === "attach") api("POST", `/v1/reports/${report}/attach-to-pacs`).then((r) => { show(r); say("ixDone"); return loadPacs(); }).catch(fail);
  });

  $("#ixconsent").addEventListener("change", () => { $("#ixconnect").disabled = !$("#ixconsent").checked; });
  $("#ixconnect").addEventListener("click", () => {
    if (!$("#ixconsent").checked) return;
    api("POST", "/v1/integrations/drive/connect", { consent: { accepted: true, version: lastDrive.consentVersion } }).then((r) => { window.location.assign(r.authUrl); }).catch(fail);
  });
  driveOffForm.addEventListener("submit", async (e) => { e.preventDefault(); if (!(await confirm({ title: "cfDisconnectDrive", body: "cfDisconnectDriveBody", confirmKey: "ixDisconnect" }))) return; api("POST", "/v1/integrations/drive/disable", { reason: driveOffForm.elements.reason.value }).then(() => { driveOffForm.reset(); $("#ixconsent").checked = false; $("#ixconnect").disabled = true; say("ixDisconnected"); return loadDrive(); }).catch(fail); });
  $("#ixauto").addEventListener("change", () => api("PUT", "/v1/integrations/drive/settings", { autoExportReports: $("#ixauto").checked }).then(() => say("ixSaved")).catch((e) => { fail(e); void loadDrive(); }));
  $("#ixdriveexportform").addEventListener("click", (e) => {
    const act = e.target?.dataset?.act4; if (!act) return; const f = $("#ixdriveexportform").elements; const id = encodeURIComponent(f.sourceId.value.trim());
    api("POST", act === "report" ? `/v1/reports/${id}/drive-export` : `/v1/exams/${id}/drive-export`).then(() => { say("ixQueued"); return loadDrive(); }).catch(fail);
  });

  // returning from Google (or the mock): the redirect carries only a status, never a code
  const q = new URLSearchParams(window.location.search);
  if (q.get("drive")) {
    document.querySelector("[data-tab=integrations]").click();
    if (q.get("drive") === "connected") say("ixConnected"); else msg.textContent = errText({ data: { error: q.get("code") ?? "" }, message: q.get("code") ?? "" });
    window.history.replaceState(null, "", window.location.pathname);
  }
  return { loadAll, root, getLang };
}
