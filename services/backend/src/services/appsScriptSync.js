// Lab side of the Google Apps Script hybrid.
//
// Faculty prepare in their own Google Sheet/Drive. Their Apps Script web
// app publishes signed exam packages; this lab server pulls a package
// with a pairing key, imports it (tally + auto-seating + readiness),
// runs the exam offline in the lab kiosk, then pushes the signed
// results package back to the faculty Sheet/Drive. There is no online
// student mode: students never touch Apps Script or Drive.
//
// Configuration (backend/.env on the lab server only):
//   CBT_APPS_SCRIPT_URL=https://script.google.com/macros/s/.../exec
//   CBT_APPS_SCRIPT_PAIRING_KEY=<same key as Script Property in Apps Script>
//   CBT_SYNC_PACKAGE_KEY=<same 32-byte key as Apps Script property>
const svc = require('./hybridSync');

function config() {
  return {
    url: (process.env.CBT_APPS_SCRIPT_URL || '').trim(),
    pairingKey: (process.env.CBT_APPS_SCRIPT_PAIRING_KEY || '').trim(),
  };
}
function status() {
  const c = config();
  return {
    configured: !!(c.url && c.pairingKey),
    url_configured: !!c.url,
    pairing_key_configured: !!c.pairingKey,
    online_student_mode: false,
    setup: 'Set CBT_APPS_SCRIPT_URL and CBT_APPS_SCRIPT_PAIRING_KEY in backend/.env, '
      + 'deploy apps-script/Code.gs as a web app in the faculty account, restart Proctify.',
  };
}
async function callAppsScript(action, payload = {}, fetchImpl = fetch) {
  const c = config();
  if (!c.url || !c.pairingKey) {
    throw Object.assign(new Error('Apps Script hybrid is not configured on this lab server. '
      + 'Set CBT_APPS_SCRIPT_URL and CBT_APPS_SCRIPT_PAIRING_KEY in backend/.env and restart.'),
    { status: 400 });
  }
  let res;
  try {
    res = await fetchImpl(c.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, pairing_key: c.pairingKey, ...payload }),
      redirect: 'follow',
    });
  } catch (e) {
    throw Object.assign(new Error(`Cannot reach Apps Script web app: ${e.message}. `
      + 'Check lab internet and CBT_APPS_SCRIPT_URL (must end /exec).'), { status: 502 });
  }
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch {
    throw Object.assign(new Error('Apps Script returned a non-JSON response. '
      + 'Check the web app deployment access is "Anyone with the link" and the URL ends /exec.'),
    { status: 502 });
  }
  if (!res.ok || data.ok === false) {
    throw Object.assign(new Error(data.error || `Apps Script request failed (${res.status}).`),
      { status: res.status === 401 || res.status === 403 ? 401 : 502 });
  }
  return data;
}
async function listPackages(fetchImpl) {
  const data = await callAppsScript('list', {}, fetchImpl);
  return data.packages || [];
}
// Pull one published package (latest when packageId omitted) and import
// it into this lab: class tally, auto-seating on this lab's systems,
// readiness/pre-exam preview. Exam then runs fully offline.
async function pullAndImport(db, packageId, fetchImpl) {
  const data = await callAppsScript('pull', packageId ? { package_id: packageId } : {}, fetchImpl);
  if (!data.package) throw Object.assign(new Error('No published package found in faculty Drive.'), { status: 404 });
  const result = svc.importExamPackage(db, data.package);
  return { package_id: data.package.package_id, ...result };
}
// Push signed results back; Apps Script writes Results sheet rows and a
// results JSON file into the faculty Drive folder.
async function pushResults(db, examId, fetchImpl) {
  const pkg = svc.buildResultsPackage(db, examId);
  const data = await callAppsScript('results', { package: pkg }, fetchImpl);
  return { package_id: pkg.package_id, summary: pkg.summary, faculty: data };
}
module.exports = { config, status, callAppsScript, listPackages, pullAndImport, pushResults };
