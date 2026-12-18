// ============================================================================
// job-holds.js — job buttons that say what can be billed or sent (Dec 15, 2026)
//
//   Need Updated PO          can't bill until the PO comes in. A task whose own PO
//                            says so holds just that task, and lights the button.
//   Bill When Complete       can't bill until every task is done.
//   Send Reports After Paid  nothing goes to the customer until it is paid for. Finish
//                            it, invoice it (C.O.D.), get paid, send it. Procedures,
//                            testing and reports are each billed as they are done, the
//                            way Linda does it. The report goes out when everything on
//                            the job is paid. On by itself for C.O.D. customers
//                            (clients.terms). It never stops billing, and it never
//                            stops WORK: the tag only shows once a task is done.
//
// Send on promise (Dec 18): a procedure can go out before its invoice is paid when the
// customer promises a check. The tag turns amber with the check number and date; a
// daily job tells Linda and Russ if it is 3+ days late. Reports can't be released:
// they wait until nothing on the job is unpaid.
//
// SQL: 2026-12-15k_job_holds.sql, 2026-12-18_send_after_paid.sql (task_releases). Used by the job header (project-detail.js), the
// Tasks tab (tasks.js), the Billing Queue (reports.js) and Create Invoice.
// ============================================================================

const JH_NEED_PO = /need(s)?\s+(an?\s+)?(updated|new)\s+po\b/i;
const JH_DONE = ['complete', 'billed', 'cancelled'];
let jhDocs = [];        // unpaid invoices: {project_id, doc_number, doc_date, total, balance, invoice_id}
let jhLoaded = false;   // false = not known yet, so nothing is shown as paid
let jhTime = 0;
let jhPending = null;
let jhRel = {};         // task id -> task_releases row (sent on a promised check)

function jhEsc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function jhCanSet() { return typeof can === 'function' && can('create_invoices'); }
function jhStale() { jhTime = 0; }

// Reloads the unpaid list if it is over a minute old. True when it fetched.
async function jhLoad() {
  if (!sb || Date.now() - jhTime < 60000) return false;
  if (!jhPending) {
    jhPending = (async () => {
      const [{ data, error }, rel] = await Promise.all([sb.rpc('job_open_invoices'), sb.from('task_releases').select('*')]);
      jhTime = Date.now();
      if (error) { console.warn('[job holds]', error.message); jhLoaded = false; }
      else { jhDocs = data || []; jhLoaded = true; }
      if (rel.error) console.warn('[job holds] releases', rel.error.message);
      else { jhRel = {}; (rel.data || []).forEach(r => { jhRel[r.task_id] = r; }); }
    })().catch(e => { jhTime = Date.now(); jhLoaded = false; console.warn('[job holds]', e); }).finally(() => { jhPending = null; });
  }
  await jhPending;
  return true;
}

function jhTasks(projId) { return taskStore.filter(t => t.proj === projId && t.status !== 'cancelled'); }
function jhIsDone(t) { return JH_DONE.includes(t.status); }
function jhAuto(projId) {
  const id = (projectInfo[projId] || {}).clientId;
  const c = id && typeof clientStore !== 'undefined' && clientStore.find(x => x.id === id);
  return !!c && /^c\.?o\.?d/i.test(String(c.terms || '').trim());
}
function jhHold(projId) {
  const v = (projectInfo[projId] || {}).holdReports;
  return v == null ? jhAuto(projId) : !!v;
}
function jhUnpaid(projId) { return jhDocs.filter(d => d.project_id === projId); }

// 'off' | 'unpaid' (invoiced, waiting on money) | 'paid' (everything can go) | 'hold' (not billed yet)
function jhState(projId) {
  if (!jhHold(projId)) return 'off';
  if (jhUnpaid(projId).length) return 'unpaid';
  const priced = jhTasks(projId).filter(t => t.fixedPrice && t.revenueType !== 'nocharge');
  const ok = jhLoaded && priced.length && priced.every(t => t.status === 'billed' && (t.invoiceId || String(t.peachtreeInv || '').trim()));
  return ok ? 'paid' : 'hold';
}

// What on this job can be billed now.
// { ready:[tasks], held:[{t, why}], open:[tasks not done], why:'' } — why = nothing can be billed, and the reason
function jhBill(projId, complete) {
  const info = projectInfo[projId] || {};
  const whole = !!info.billWhenComplete;
  const ownPo = t => t.poNumber && !JH_NEED_PO.test(t.poNumber);
  if (info.needUpdatedPo || (JH_NEED_PO.test(info.po || '') && !complete.some(ownPo)))
    return { ready: [], held: complete.map(t => ({ t, why: '' })), open: [], why: 'Need Updated PO' };
  const open = whole ? jhTasks(projId).filter(t => !jhIsDone(t) && t.revenueType !== 'nocharge') : [];
  const ready = [], held = [];
  complete.forEach(t => {
    if (t.poNumber && JH_NEED_PO.test(t.poNumber)) held.push({ t, why: 'Need Updated PO' });
    else if (open.length) held.push({ t, why: 'Waiting for the rest of the job' });
    else ready.push(t);
  });
  const why = ready.length ? '' : open.length ? 'Bill When Complete' : 'Need Updated PO';
  return { ready, held, open, why };
}

// ---------------------------------------------------------------------------
// Buttons on the job header
// ---------------------------------------------------------------------------
function jhChips(projId) {
  const info = projectInfo[projId] || {};
  jhLoad().then(got => {
    if (!got || typeof activeProjectId === 'undefined' || activeProjectId !== projId) return;
    renderProjStickyHeader(projId);
    if (jhHold(projId) && typeof renderTasksPanel === 'function' && document.getElementById('sub-tasks')?.classList.contains('active')) renderTasksPanel(projId);
  });
  const chip = (on, cls, label, fn, tip) => `<button type="button" class="jh-chip ${on ? cls : ''}" aria-pressed="${!!on}" title="${jhEsc(tip)}" onclick="${fn}('${projId}')">${label}</button>`;
  const poTasks = info.needUpdatedPo ? [] : jhTasks(projId).filter(t => t.status !== 'billed' && t.poNumber && JH_NEED_PO.test(t.poNumber));
  const st = jhState(projId), docs = jhUnpaid(projId).map(d => d.doc_number);
  const list = docs.slice(0, 3).join(', ') + (docs.length > 3 ? ` +${docs.length - 3}` : '');
  const who = jhAuto(projId) ? 'C.O.D. customer. ' : '';
  return (info.needUpdatedPo ? chip(1, 'amber', '⚠ Need Updated PO', 'toggleNeedUpdatedPo', 'Nothing on this job can be billed until the PO comes in. Click to turn off.')
    : poTasks.length ? chip(1, 'amber', `⚠ Need Updated PO · ${poTasks.length} task${poTasks.length !== 1 ? 's' : ''}`, 'toggleNeedUpdatedPo', `Held until the PO on the task is updated: ${poTasks.map(t => '#' + (t.taskNum || '') + ' ' + t.name).join('; ')}. Click to hold the whole job.`)
    : chip(0, '', 'Need Updated PO', 'toggleNeedUpdatedPo', 'Click to hold all billing on this job until the PO is updated.'))
    + chip(info.billWhenComplete, 'amber', 'Bill When Complete', 'jhToggleWhole', info.billWhenComplete ? 'Nothing on this job is billed until every task is done. Click to turn off.' : 'Click to bill this job only when every task is done.')
    + chip(st !== 'off', st === 'paid' ? 'green' : st === 'unpaid' ? 'blue' : 'amber',
      st === 'paid' ? '✓ Paid · OK to send' : st === 'unpaid' ? 'Send After Paid · ' + jhEsc(list) : 'Send Reports After Paid', 'jhToggleHold',
      st === 'off' ? 'Click so procedures and reports go out only after the customer pays.' : st === 'paid' ? who + 'Everything billed on this job is paid.' : st === 'unpaid' ? who + 'Keep working. Only sending waits: what was billed here goes out when it is paid. It clears when the payment is logged in Receivables.' : who + 'Keep working. Procedures and reports are finished, invoiced and paid, then sent.');
}

async function jhSave(projId, key, col, val) {
  const info = projectInfo[projId];
  if (!info) return;
  const old = info[key];
  info[key] = val;
  renderProjStickyHeader(projId);
  const { error } = await sb.from('project_info').upsert({ project_id: projId, [col]: val }, { onConflict: 'project_id' });
  if (error) { info[key] = old; renderProjStickyHeader(projId); toast('⚠ Not saved: ' + error.message); return; }
  if (document.getElementById('sub-tasks')?.classList.contains('active') && typeof renderTasksPanel === 'function') renderTasksPanel(projId);
}
function jhToggleWhole(projId) {
  if (!jhCanSet()) { toast('⚠ You need the Create & Send Invoices permission'); return; }
  jhSave(projId, 'billWhenComplete', 'bill_when_complete', !(projectInfo[projId] || {}).billWhenComplete);
}
function jhToggleHold(projId) {
  if (!jhCanSet()) { toast('⚠ You need the Create & Send Invoices permission'); return; }
  const on = jhHold(projId);
  if (on && jhState(projId) !== 'paid' && !confirm((jhAuto(projId) ? 'This is a C.O.D. customer. ' : '') + 'Turn off Send Reports After Paid, so procedures and reports can go out before they are paid for?\n\nTo send one procedure on a promised check, click its tag on the Tasks tab instead.')) return;
  // Back to what the customer's terms say = automatic again
  jhSave(projId, 'holdReports', 'hold_reports', !on === jhAuto(projId) ? null : !on);
}

// Tag on procedures and reports in the Tasks tab. A procedure follows its own
// invoice; a report waits until nothing on the job is unpaid. No tag while the task
// is still being worked on, so nobody reads it as "stop work".
function jhToday() { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
function jhMD(iso) { if (!iso) return ''; const [, m, d] = String(iso).split('-'); return (+m) + '/' + (+d); }
function jhLate(r) {   // 3+ days past the promised date
  const d = new Date(r.promised_on + 'T12:00:00'); d.setDate(d.getDate() + 3);
  return d.toISOString().slice(0, 10) < jhToday();
}
function jhOwed(t) {
  const proc = t.salesCat === '42' || t.salesCat === '44', num = String(t.peachtreeInv || '').trim();
  return jhUnpaid(t.proj).filter(d => !proc || d.doc_number === num || (t.invoiceId && d.invoice_id === t.invoiceId));
}
function jhTaskTag(t) {
  const proc = t.salesCat === '42' || t.salesCat === '44';
  if (!(proc || t.salesCat === '41' || t.salesCat === '43') || t.status === 'cancelled' || t.revenueType === 'nocharge' || !jhHold(t.proj)) return '';
  if (t.status !== 'complete' && t.status !== 'billed') return '';
  const num = String(t.peachtreeInv || '').trim(), owed = jhOwed(t);
  if (jhLoaded && t.status === 'billed' && (num || t.invoiceId) && !owed.length) return '<span class="jh-tag green" title="Paid. OK to send to the customer.">OK TO SEND</span>';
  const docs = [...new Set(owed.map(d => d.doc_number))].join(', ');
  const click = `onclick="event.stopPropagation();jhReleaseOpen('${t._id}')"`;
  const r = proc && owed.length && jhRel[t._id];
  if (r) {
    const late = jhLate(r), e = (typeof employees !== 'undefined' && employees.find(x => x.id === r.released_by)) || {};
    const tip = `Sent before payment${e.name ? ' by ' + e.name : ''} on ${jhMD(String(r.released_at).slice(0, 10))}. ${r.doc_number} still unpaid. Check${r.check_no ? ' #' + r.check_no : ''} promised ${jhMD(r.promised_on)}.${r.note ? ' ' + r.note : ''} Click for details.`;
    return `<span class="jh-tag ${late ? 'red' : 'amber'} jh-click" title="${jhEsc(tip)}" ${click}>${late ? 'PROMISE OVERDUE · ' + jhEsc(r.doc_number) : 'SENT ON PROMISE' + (r.check_no ? ' · CK ' + jhEsc(r.check_no) : '') + ' · ' + jhMD(r.promised_on)}</span>`;
  }
  const canRel = proc && owed.length && jhCanSet();
  const tip = 'Keep working. Only sending waits: this goes to the customer after it is paid.' + (proc ? '' : ' A report waits until everything on the job is paid.') + (canRel ? ' Click to send it now on a promised check.' : '');
  return `<span class="jh-tag blue${canRel ? ' jh-click' : ''}" title="${jhEsc(tip)}" ${canRel ? click : ''}>SEND AFTER PAID${docs ? ' · ' + jhEsc(docs) : ''}</span>`;
}

// ---------------------------------------------------------------------------
// Send on promise — release one procedure before its invoice is paid
// ---------------------------------------------------------------------------
function jhReleaseClose() { document.getElementById('jhRelModal')?.remove(); }
function jhReleaseOpen(taskId) {
  const t = taskStore.find(x => x._id === taskId);
  if (!t) return;
  const r = jhRel[taskId], owed = jhOwed(t);
  if (!r && !owed.length) return;
  const edit = jhCanSet();
  if (!r && !edit) { toast('⚠ You need the Create & Send Invoices permission'); return; }
  const doc = r ? r.doc_number : owed[0].doc_number;
  const e = r && typeof employees !== 'undefined' && employees.find(x => x.id === r.released_by);
  const amt = owed.find(d => d.doc_number === doc);
  jhReleaseClose();
  const m = document.createElement('div');
  m.id = 'jhRelModal'; m.className = 'jh-modal-bg';
  m.onclick = ev => { if (ev.target === m) jhReleaseClose(); };
  const dis = edit ? '' : ' disabled';
  m.innerHTML = `<div class="jh-modal">
    <div class="jh-modal-t">${r ? 'Sent on promise' : 'Send on a promised check'}</div>
    <div class="jh-modal-s"><b>${jhEsc(t.name)}</b> · ${jhEsc(doc)}${amt && amt.balance != null ? ' · ' + jhMoney(amt.balance) + ' unpaid' : ''}</div>
    <div class="jh-modal-s">${r ? `Released${e ? ' by ' + jhEsc(e.name) : ''} on ${jhMD(String(r.released_at).slice(0, 10))}. ` : ''}The invoice stays open. Reports on this job still wait until everything is paid.</div>
    <label class="jh-f">Check number<input id="jhRelCk" type="text" maxlength="40" value="${jhEsc(r ? r.check_no || '' : '')}"${dis}></label>
    <label class="jh-f">Promised by<input id="jhRelDt" type="date" value="${jhEsc(r ? r.promised_on : '')}"${dis}></label>
    <label class="jh-f">Note<input id="jhRelNote" type="text" maxlength="300" placeholder="Who promised it, how" value="${jhEsc(r ? r.note || '' : '')}"${dis}></label>
    <div class="jh-modal-b">
      ${r && edit ? `<button class="btn btn-ghost" onclick="jhReleaseUndo('${taskId}')">Undo release</button>` : ''}
      <span class="jh-sp"></span>
      <button class="btn btn-ghost" onclick="jhReleaseClose()">${edit ? 'Cancel' : 'Close'}</button>
      ${edit ? `<button class="btn btn-primary" onclick="jhReleaseSave('${taskId}')">${r ? 'Save' : 'Release to send'}</button>` : ''}
    </div></div>`;
  document.body.appendChild(m);
  document.getElementById(r ? 'jhRelNote' : 'jhRelCk')?.focus();
}
async function jhReleaseSave(taskId) {
  if (!jhCanSet()) { toast('⚠ You need the Create & Send Invoices permission'); return; }
  const t = taskStore.find(x => x._id === taskId);
  if (!t) return;
  const ck = document.getElementById('jhRelCk').value.trim(), dt = document.getElementById('jhRelDt').value;
  const note = document.getElementById('jhRelNote').value.trim();
  if (!dt) { toast('⚠ Enter the date the check was promised by'); return; }
  const r = jhRel[taskId];
  let res;
  if (r) res = await sb.from('task_releases').update({ check_no: ck || null, promised_on: dt, note: note || null, reminded_at: dt !== r.promised_on ? null : r.reminded_at }).eq('id', r.id).select().single();
  else {
    const d = jhOwed(t)[0];
    if (!d) { toast('⚠ This procedure has no unpaid invoice'); return; }
    res = await sb.from('task_releases').insert({ task_id: taskId, project_id: t.proj, doc_number: d.doc_number, invoice_id: d.invoice_id || null, check_no: ck || null, promised_on: dt, note: note || null }).select().single();
  }
  if (res.error) { toast('⚠ Not saved: ' + res.error.message); return; }
  jhRel[taskId] = res.data;
  jhReleaseClose();
  toast(r ? 'Saved' : 'Released: OK to send ' + t.name);
  jhRedraw(t.proj);
}
async function jhReleaseUndo(taskId) {
  const r = jhRel[taskId], t = taskStore.find(x => x._id === taskId);
  if (!r || !confirm('Undo the release? The tag goes back to Send After Paid.')) return;
  const { error } = await sb.from('task_releases').delete().eq('id', r.id);
  if (error) { toast('⚠ Not saved: ' + error.message); return; }
  delete jhRel[taskId];
  jhReleaseClose();
  if (t) jhRedraw(t.proj);
}
function jhRedraw(projId) {
  if (typeof activeProjectId !== 'undefined' && activeProjectId === projId) renderProjStickyHeader(projId);
  if (document.getElementById('sub-tasks')?.classList.contains('active') && typeof renderTasksPanel === 'function') renderTasksPanel(projId);
}

// ---------------------------------------------------------------------------
// Billing Queue sections
// ---------------------------------------------------------------------------
function jhMoney(n) { return '$' + (Number(n) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
function jhNames(projId) {
  const info = projectInfo[projId] || {}, p = projects.find(x => x.id === projId) || {};
  const c = info.clientId && clientStore.find(x => x.id === info.clientId);
  return { job: p.name || '—', client: (c && c.name) || info.client || '—', clientId: info.clientId || null };
}
function jhJobLink(projId, name) {
  return `<a href="#" class="bq-proj-badge" style="font-size:12px;padding:3px 9px;text-decoration:none;color:var(--blue);cursor:pointer" onclick="event.preventDefault();selectProjectById('${projId}')">${jhEsc(name)} &#x2197;</a>`;
}
function jhSection(title, n, sub) {
  return `<div class="jh-sec"><span class="jh-sec-t">${title}</span><span class="jh-sec-n">${n}</span><span class="jh-sec-s">${sub}</span></div>`;
}
function jhWaitingHtml(groups) {
  if (!groups.length) return '';
  const label = { new: 'New', inprogress: 'In Progress', prohold: 'Production Hold' };
  return jhSection('Waiting to bill', groups.length, "Nothing on these can be billed yet. To bill anyway, turn the button off on the job.") + groups.map(g => `
    <div class="jh-card">
      <div class="jh-card-h">${jhJobLink(g.projId, g.projName)}<b>${jhEsc(g.clientName)}</b><span class="jh-tag amber">${jhEsc(g.b.why)}</span>
        <span class="jh-sp"></span><span class="jh-sub">${g.b.open.length ? `${g.b.open.length} task${g.b.open.length !== 1 ? 's' : ''} not done` : 'Waiting on a PO'}</span>
        <span class="jh-amt">${jhMoney(g.b.held.reduce((s, h) => s + (h.t.fixedPrice || 0), 0))}</span></div>
      <table class="bq-table"><tbody>${g.b.held.map(h => h.t).concat(g.b.open).sort((a, b) => (a.taskNum || 0) - (b.taskNum || 0)).map(t => {
        const done = t.status === 'complete';
        return `<tr${done ? '' : ' class="jh-dim"'}><td>${t.taskNum ? `<span class="jh-num">#${t.taskNum}</span>` : ''}${jhEsc(t.name)}</td><td style="width:150px">${done ? (t.poNumber && JH_NEED_PO.test(t.poNumber) ? '<span class="jh-tag amber">Need Updated PO</span>' : 'Complete') : label[t.status] || jhEsc(t.status)}</td><td style="width:120px;text-align:right;font-family:'JetBrains Mono',monospace">${t.fixedPrice ? jhMoney(t.fixedPrice) : '—'}</td></tr>`;
      }).join('')}</tbody></table>
    </div>`).join('');
}
