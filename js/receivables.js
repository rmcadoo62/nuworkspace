// ============================================================================
// receivables.js — Accounting → Receivables (Dec 15, 2026)
//
// One page: the aged receivables list IS where money is received.
//   Aged Receivables — open invoices by customer (INV- and Peachtree together),
//                      credits as negatives, dated follow-up notes, print.
//   Receive Money    — check or wire → mark the invoices it pays.
//   Receipts         — what was logged, with Undo.
//   All Invoices     — master list, INV- and Peachtree back to 2010, by year and
//                      month (view invoice_list, 2026-12-15i_invoice_list.sql).
//
// SQL: 2026-12-15c_receivables.sql, 2026-12-15e_receivables_notes.sql,
// 2026-12-15f_receivables_view_only.sql. The list comes from the ar_open_items view,
// which works balances out from the payments. All money is written by SQL
// functions (receive_money / apply_credit / undo_receipt / undo_credit); this
// file never changes a balance itself and reloads after every save.
// Xero (2026-12-15h_receipts_to_xero.sql, xero edge function): each receipt dated
// Jan 1, 2027 or later is sent right after it is saved, and again nightly if it failed.
// Aging is by invoice date.
// Live (2026-12-17_receivables_live.sql): a payment, credit, undo or invoice saved by
// someone else shows here on its own. See arLive. Follow-up notes still need a refresh.
//
// Permissions: view_receivables = look only; record_payments = look, receive,
// apply, undo and write notes.
// ============================================================================

let arItems = [];            // ar_open_items rows
let arNotes = [];            // ar_notes rows, newest first
let arReceipts = [];         // customer_receipts with what they paid
let arCredits = [];          // Peachtree credits applied (no receipt behind them)
let arClients = null;        // [{id,name}] for the customer picker
let arTab = 'aging';
let arSearch = '';
let arForm = null;           // open Receive Money / Apply Credit form

const AR_BUCKETS = ['0–30', '31–60', '61–90', '90+'];
const AR_NOTE_KINDS = { note: 'Note', email: 'Emailed', call: 'Called', promise: 'Promised' };

function arCanView()    { return typeof can === 'function' && (can('view_receivables') || can('record_payments')); }
function arCanReceive() { return typeof can === 'function' && can('record_payments'); }

function arEsc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
// Money is handled in whole cents so sums are exact
function arC(n) { return Math.round((Number(n) || 0) * 100); }
function arFmt(c) {
  const s = (Math.abs(c) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return c < 0 ? '-' + s : s;
}
function arParse(v) {
  const t = String(v == null ? '' : v).replace(/[$,\s]/g, '');
  return /^\d*\.?\d{0,2}$/.test(t) && /\d/.test(t) ? Math.round(parseFloat(t) * 100) : null;
}
function arToday() {
  const d = new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}
function arDate(iso) {
  if (!iso) return '';
  const p = String(iso).slice(0, 10).split('-');
  return p[1] + '/' + p[2] + '/' + p[0].slice(2);
}
function arAge(iso) { return Math.round((new Date(arToday() + 'T12:00:00') - new Date(iso + 'T12:00:00')) / 86400000); }
function arBucket(iso) { const a = arAge(iso); return a <= 30 ? 0 : a <= 60 ? 1 : a <= 90 ? 2 : 3; }
function arIsInv(i) { return i.item_type === 'invoice' || i.item_type === 'opening'; }
function arUuid() {
  if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
  return '10000000-1000-4000-8000-100000000000'.replace(/[018]/g, c => (c ^ crypto.getRandomValues(new Uint8Array(1))[0] & 15 >> c / 4).toString(16));
}
function arWho(email) {
  if (!email) return '';
  const e = (typeof employees !== 'undefined' ? employees : []).find(x => (x.email || '').toLowerCase() === email);
  return e ? e.name : email.split('@')[0];
}

// ---------------------------------------------------------------------------
// Open + load
// ---------------------------------------------------------------------------
async function openReceivablesPanel(el) {
  if (typeof activeProjectId !== 'undefined') activeProjectId = null;
  document.querySelectorAll('.nav-item').forEach(n => n.classList.remove('active'));
  (el || document.getElementById('navReceivables'))?.classList.add('active');
  const tb = document.getElementById('topbarName');
  if (tb) tb.textContent = 'Receivables';
  document.querySelectorAll('.view-panel').forEach(p => p.classList.remove('active'));
  document.getElementById('panel-receivables')?.classList.add('active');
  const body = document.getElementById('receivablesBody');
  if (!body) return;
  if (!arCanView()) { body.innerHTML = '<div class="ar-empty">Your role does not include Receivables.</div>'; return; }
  if (!body.innerHTML) body.innerHTML = '<div class="ar-empty">Loading…</div>';
  arLiveStart();
  await arReload();
}

// ---------------------------------------------------------------------------
// Live updates. One save writes several rows, so wait for them to settle and
// reload once. Only the list is redrawn: the tab, the search box and any open
// window are left alone.
// ---------------------------------------------------------------------------
let arLiveCh = null, arLiveTimer = null, arLiveDown = false;
function arLiveStart() {
  if (arLiveCh || !sb) return;
  arLiveCh = sb.channel('rt-receivables')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'customer_receipts' }, arLive)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'receipt_applications' }, arLive)
    // Sent from the Billing Queue, voided, or marked in Xero
    .on('postgres_changes', { event: '*', schema: 'public', table: 'invoices' }, arLive)
    .subscribe(status => {
      if (status === 'SUBSCRIBED') { if (arLiveDown) { arLiveDown = false; arLive(); } }
      else arLiveDown = true;      // dropped: catch up when it is back
    });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') arLive(); });
}
function arLive() {
  clearTimeout(arLiveTimer);
  arLiveTimer = setTimeout(() => {
    // Opening the page always reloads, so nothing to do while it is closed
    if (document.getElementById('panel-receivables')?.classList.contains('active') && arCanView()) arReload(true);
  }, 500);
}

async function arAll(make) {           // past the 1,000-row limit
  const out = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await make().range(from, from + 999);
    if (error) throw error;
    out.push(...(data || []));
    if (!data || data.length < 1000) return out;
  }
}

let arRun = 0, arShown = 0;
async function arReload(quiet) {       // quiet = live update, see arLive
  const run = ++arRun;
  try {
    const what = 'id,amount,applied_date,from_credit,undone_at,xero_status,xero_error,xero_attempt,invoices(invoice_number,invoice_date,due_date),opening:ar_opening_items!receipt_applications_opening_item_id_fkey(doc_number,doc_date,due_date)';
    const [items, notes, rec, cred, prom] = await Promise.all([
      arAll(() => sb.from('ar_open_items').select('*').order('client_name').order('doc_date').order('doc_number').order('item_id')),
      arAll(() => sb.from('ar_notes').select('*').order('note_date', { ascending: false }).order('created_at', { ascending: false }).order('id')),
      sb.from('customer_receipts').select('*,clients(name),receipt_applications(' + what + ')')
        .order('received_date', { ascending: false }).order('created_at', { ascending: false }).limit(300),
      sb.from('receipt_applications').select(what + ',created_by_email,undo_reason,credit:ar_opening_items!receipt_applications_credit_item_id_fkey(doc_number,clients(name))')
        .not('credit_item_id', 'is', null).order('created_at', { ascending: false }).limit(100),
      sb.from('task_releases').select('id,task_id,project_id,doc_number,invoice_id,check_no,promised_on,reminded_at,tasks(name,task_num)'),   // sent on a promised check (job-holds.js)
    ]);
    if (rec.error) throw rec.error;
    if (cred.error) throw cred.error;
    if (run < arShown) return;         // a newer load is already on screen
    arShown = run;
    arAllYears = null; arAllRows = {}; arAllHits = null;   // All Invoices reloads too
    if (typeof prStale === 'function') prStale();          // how customers pay (pay-rating.js)
    if (typeof jhStale === 'function') jhStale();          // job header and Billing Queue re-check what is unpaid
    arItems = items; arNotes = notes; arReceipts = rec.data || []; arCredits = cred.data || [];
    if (prom.error) console.warn('[receivables] promises', prom.error.message);
    arPromises = prom.data || [];
    await arLoadProcs(items);
    if (quiet && document.getElementById('arList')) await arRefreshList(); else arRender();
  } catch (e) {
    console.error('[receivables]', e);
    if (quiet) return;                 // keep what is on screen
    const body = document.getElementById('receivablesBody');
    if (body) body.innerHTML = `<div class="ar-empty">Could not load receivables: ${arEsc(e.message || e)}<br><button class="btn btn-ghost" onclick="arReload()">Try again</button></div>`;
  }
}

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------
function arRender() {
  const body = document.getElementById('receivablesBody');
  if (!body) return;
  body.innerHTML = `
    <div class="ar-head">
      <div class="ar-title">Receivables</div>
      <div class="ar-tabs">
        <button class="ar-tab ${arTab === 'aging' ? 'active' : ''}" onclick="arSetTab('aging')">Aged Receivables</button>
        <button class="ar-tab ${arTab === 'receipts' ? 'active' : ''}" onclick="arSetTab('receipts')">Receipts</button>
        <button class="ar-tab ${arTab === 'all' ? 'active' : ''}" onclick="arSetTab('all')">All Invoices</button>
      </div>
      <div class="ar-spacer"></div>
      <input class="ar-input ar-search" id="arSearch" type="search" aria-label="Search receivables" placeholder="Customer, invoice, PO, job or check #" value="${arEsc(arSearch)}" oninput="arSearch=this.value;arTab==='all'?arAllSoon():arRenderList()">
      ${arTab === 'aging' ? '<button class="btn btn-ghost" onclick="arPrint()">Print</button>' : ''}
      ${arCanReceive() ? '<button class="btn ar-btn-green" onclick="arReceive()">Receive Money</button>' : ''}
    </div>
    <div id="arXero">${arXeroBanner()}</div>
    ${arTab === 'all' ? arAllBar() : ''}
    <div id="arList"></div>`;
  arRenderList();
}
// ---------------------------------------------------------------------------
// Xero
// ---------------------------------------------------------------------------
function arXeroRows() {
  return arReceipts.filter(r => r.status === 'posted').flatMap(r => [r, ...(r.receipt_applications || []).filter(a => a.from_credit && !a.undone_at)])
    .concat(arCredits.filter(a => !a.undone_at)).filter(x => x.xero_status === 'pending');
}
function arXeroBanner() {
  const bad = arXeroRows().filter(x => x.xero_error);
  if (!bad.length) return '';
  return `<div class="ar-xbar"><div style="flex:1"><b>${bad.length} receipt${bad.length !== 1 ? 's' : ''} not in Xero yet</b>
    ${[...new Set(bad.map(x => x.xero_error))].slice(0, 4).map(e => `<div>${arEsc(e)}</div>`).join('')}</div>
    ${arCanReceive() ? '<button class="btn ar-btn-sm" id="arXeroBtn" style="background:var(--red);color:#fff" onclick="arPushXero(true)">Send to Xero</button>' : ''}</div>`;
}
function arXeroTag(x) {
  if (x.status === 'undone' || x.undone_at) return '';
  if (x.xero_status === 'posted') return '<span class="ar-neg">In Xero</span>';
  if (x.xero_status === 'skip') return '<span class="ar-sub">December, not sent</span>';
  return x.xero_error ? `<span class="ar-late">Not in Xero</span><div class="ar-sub">${arEsc(x.xero_error)}</div>` : '<span class="ar-sub">Sending</span>';
}
// Calls the xero edge function. Returns { data } or { error: text }.
async function arXeroCall(body) {
  try {
    const r = await sb.functions.invoke('xero', { body });
    if (r.error) {
      let m = r.error.message || 'Xero did not answer';
      try { const j = await r.error.context.json(); if (j && j.error) m = j.error; } catch (_) {}
      return { error: m };
    }
    return r.data && r.data.error ? { error: r.data.error } : { data: r.data || {} };
  } catch (e) { return { error: e.message || 'Xero did not answer' }; }
}
let arPushing = false;
async function arPushXero(asked) {
  if (arPushing || !arCanReceive() || !arXeroRows().length) return;
  arPushing = true;
  const b = document.getElementById('arXeroBtn');
  if (b) { b.disabled = true; b.textContent = 'Sending…'; }
  const r = await arXeroCall({ action: 'push_receipts' });
  arPushing = false;
  const sum = (r.data && r.data.summary) || {};
  if (r.error) toast('⚠ Saved in Workspace, but not sent to Xero: ' + r.error);
  else if (r.data.skipped) toast('⚠ Saved in Workspace. Xero is not connected');
  else if (sum.failed) toast(`⚠ ${sum.failed} receipt${sum.failed !== 1 ? 's' : ''} not in Xero yet. The reason is at the top of Receivables`);
  else if (asked) toast('✓ Sent to Xero');
  await arReload();
}

async function arRefreshList() {       // live update: redraw the list only
  const x = document.getElementById('arXero');
  if (x && !arPushing) x.innerHTML = arXeroBanner();
  if (arTab !== 'all') { arRenderList(); return; }
  await arAllRender(true);
  const docs = [...arAllOpenD];        // open invoices show their payments, so reload those too
  if (!docs.length) return;
  await Promise.all(docs.map(arAllLoadDetail));
  if (arTab === 'all') arAllRender(true);
}
function arSetTab(t) { arTab = t; arRender(); }
function arRenderList() {
  if (arTab === 'all') { arAllRender(); return; }
  const el = document.getElementById('arList');
  if (el) el.innerHTML = arTab === 'aging' ? arAgingHtml() : arReceiptsHtml();
}

function arGroups() {
  const q = arSearch.trim().toLowerCase();
  const by = new Map();
  arItems.forEach(i => {
    if (!by.has(i.client_id)) by.set(i.client_id, { id: i.client_id, name: i.client_name || '(no customer)', code: i.peachtree_customer_id, phone: i.client_phone, items: [] });
    by.get(i.client_id).items.push(i);
  });
  let g = [...by.values()];
  // A customer hit shows all their invoices; otherwise only the matching lines
  if (q) g = g.map(x => (x.name + ' ' + (x.code || '')).toLowerCase().includes(q) ? x
    : { ...x, items: x.items.filter(i => [i.doc_number, i.customer_po, i.job_number, i.memo].join(' ').toLowerCase().includes(q)) })
    .filter(x => x.items.length);
  return g.sort((a, b) => a.name.localeCompare(b.name));
}
function arSums(items) {
  const s = [0, 0, 0, 0];
  items.forEach(i => { s[arBucket(i.doc_date)] += arC(i.balance); });
  const credit = items.reduce((a, i) => a + (arIsInv(i) ? 0 : arC(i.balance)), 0), t = s.reduce((a, x) => a + x, 0);
  return { b: s, t, credit, open: t - credit };   // t is net: open invoices less credits
}
function arItemNotes(i) {
  return arNotes.filter(n => i.item_type === 'invoice' ? n.invoice_id === i.item_id
    : i.item_type.startsWith('opening') ? n.opening_item_id === i.item_id : false);
}
// A procedure on this invoice went out on a promised check: show the check and date.
// One check covers the invoice, so Edit changes every procedure released on it.
// The release itself is made from the procedure's tag on the job (job-holds.js).
let arPromises = [];
function arCanPromise() { return typeof can === 'function' && (can('record_payments') || can('create_invoices')); }
function arPromiseRows(i) {
  if (!arIsInv(i)) return [];
  return arPromises.filter(x => i.item_type === 'invoice' ? x.invoice_id === i.item_id : (x.project_id === i.project_id && x.doc_number === i.doc_number));
}
function arPromise(i) {
  const rows = arPromiseRows(i), p = rows[0];
  if (!p) return '';
  const late = new Date(p.promised_on + 'T12:00:00'); late.setDate(late.getDate() + 3);
  const what = rows.map(x => x.tasks ? x.tasks.name : '').filter(Boolean).join(', ');
  return `<div class="ar-sub${late.toISOString().slice(0, 10) < arToday() ? ' ar-late' : ''}" title="Sent before payment: ${arEsc(what)}">Check${p.check_no ? ' ' + arEsc(p.check_no) : ''} promised ${arDate(p.promised_on)}${arCanPromise() ? ` <button class="ar-link" onclick="arPromiseEdit('${i.item_id}')">Edit</button>` : ''}</div>`;
}
// Procedures (cat 42/44) billed on open invoices of C.O.D. jobs that haven't gone out
// yet: these get a "Send on promise" link on the invoice. Same record as the tag on
// the job's Tasks tab.
let arProcs = [];
async function arLoadProcs(items) {
  const docs = [...new Set((items || []).filter(arIsInv).map(i => i.doc_number).filter(Boolean))];
  if (!docs.length) { arProcs = []; return; }
  const { data, error } = await sb.from('tasks').select('id,project_id,name,task_num,peachtree_inv,invoice_id')
    .eq('status', 'billed').in('sales_category', ['42', '44']).in('peachtree_inv', docs);
  if (error) { console.warn('[receivables] procedures', error.message); arProcs = []; return; }
  arProcs = (data || []).filter(t => typeof jhHold !== 'function' || jhHold(t.project_id));
}
function arProcRows(i) {
  if (!arIsInv(i) || !i.project_id) return [];
  const done = new Set(arPromises.map(x => x.task_id));
  return arProcs.filter(t => t.project_id === i.project_id && !done.has(t.id)
    && (i.item_type === 'invoice' ? (t.invoice_id === i.item_id || (!t.invoice_id && t.peachtree_inv === i.doc_number)) : t.peachtree_inv === i.doc_number));
}
function arSendLink(i) {
  if (!arCanPromise() || !arProcRows(i).length) return '';
  return `<div><button class="ar-link" title="A procedure on this invoice can go out before payment, on a promised check" onclick="arSendOpen('${i.item_id}')">Send on promise</button></div>`;
}
function arSendOpen(itemId) {
  const i = arItems.find(x => x.item_id === itemId), procs = i ? arProcRows(i) : [];
  if (!procs.length) return;
  const p = arPromiseRows(i)[0];   // a check already promised on this invoice: start from it
  document.getElementById('jhRelModal')?.remove();
  const m = document.createElement('div');
  m.id = 'jhRelModal'; m.className = 'jh-modal-bg';
  m.onclick = ev => { if (ev.target === m) m.remove(); };
  m.innerHTML = `<div class="jh-modal">
    <div class="jh-modal-t">Send on a promised check · ${arEsc(i.doc_number)}</div>
    <div class="jh-modal-s"><b>${arEsc(i.client_name || '')}</b>${i.job_number ? ' · Job ' + arEsc(i.job_number) : ''} · $${arFmt(arC(i.balance))} unpaid. The invoice stays open. Reports on the job still wait until everything is paid.</div>
    <div class="jh-f">Procedures to send now
      ${procs.sort((a, b) => (a.task_num || 0) - (b.task_num || 0)).map(t => `<label style="font-weight:400;color:var(--text);display:flex;gap:7px;align-items:center"><input type="checkbox" class="arSendT" value="${t.id}" checked> ${t.task_num ? '#' + t.task_num + ' ' : ''}${arEsc(t.name)}</label>`).join('')}</div>
    <label class="jh-f">Check number<input id="arSendCk" type="text" maxlength="40" value="${arEsc(p ? p.check_no || '' : '')}"></label>
    <label class="jh-f">Promised by<input id="arSendDt" type="date" value="${arEsc(p ? p.promised_on : '')}"></label>
    <label class="jh-f">Note<input id="arSendNote" type="text" maxlength="300" placeholder="Who promised it, how"></label>
    <div class="jh-modal-b"><span class="jh-sp"></span>
      <button class="btn btn-ghost" onclick="document.getElementById('jhRelModal').remove()">Cancel</button>
      <button class="btn btn-primary" onclick="arSendSave('${itemId}')">Release to send</button></div></div>`;
  document.body.appendChild(m);
  document.getElementById('arSendCk').focus();
}
async function arSendSave(itemId) {
  if (!arCanPromise()) { toast('⚠ You need the Record Payments permission'); return; }
  const i = arItems.find(x => x.item_id === itemId);
  const ids = [...document.querySelectorAll('.arSendT:checked')].map(x => x.value);
  const ck = document.getElementById('arSendCk').value.trim(), dt = document.getElementById('arSendDt').value;
  const note = document.getElementById('arSendNote').value.trim();
  if (!i || !ids.length) { toast('⚠ Check at least one procedure'); return; }
  if (!dt) { toast('⚠ Enter the date the check was promised by'); return; }
  const rows = ids.map(id => ({ task_id: id, project_id: i.project_id, doc_number: i.doc_number,
    invoice_id: i.item_type === 'invoice' ? i.item_id : null, check_no: ck || null, promised_on: dt, note: note || null }));
  const { error } = await sb.from('task_releases').insert(rows);
  if (error) { toast('⚠ Not saved: ' + error.message); return; }
  document.getElementById('jhRelModal')?.remove();
  if (typeof jhStale === 'function') jhStale();   // job tags turn amber
  toast(`Released: OK to send ${ids.length} procedure${ids.length !== 1 ? 's' : ''}`);
  await arReload(true);
}
function arPromiseEdit(itemId) {
  const i = arItems.find(x => x.item_id === itemId), rows = i ? arPromiseRows(i) : [];
  if (!rows.length) return;
  const p = rows[0];
  document.getElementById('jhRelModal')?.remove();
  const m = document.createElement('div');
  m.id = 'jhRelModal'; m.className = 'jh-modal-bg';
  m.onclick = ev => { if (ev.target === m) m.remove(); };
  m.innerHTML = `<div class="jh-modal">
    <div class="jh-modal-t">Promised check · ${arEsc(i.doc_number)}</div>
    <div class="jh-modal-s">Sent before payment: <b>${arEsc(rows.map(x => x.tasks ? x.tasks.name : '').filter(Boolean).join(', '))}</b>. Logging the payment with Receive Money clears it.</div>
    <label class="jh-f">Check number<input id="arPrCk" type="text" maxlength="40" value="${arEsc(p.check_no || '')}"></label>
    <label class="jh-f">Promised by<input id="arPrDt" type="date" value="${arEsc(p.promised_on)}"></label>
    <div class="jh-modal-b"><span class="jh-sp"></span>
      <button class="btn btn-ghost" onclick="document.getElementById('jhRelModal').remove()">Cancel</button>
      <button class="btn btn-primary" onclick="arPromiseSave('${itemId}')">Save</button></div></div>`;
  document.body.appendChild(m);
  document.getElementById('arPrCk').focus();
}
async function arPromiseSave(itemId) {
  if (!arCanPromise()) { toast('⚠ You need the Record Payments permission'); return; }
  const i = arItems.find(x => x.item_id === itemId), rows = i ? arPromiseRows(i) : [];
  const ck = document.getElementById('arPrCk').value.trim(), dt = document.getElementById('arPrDt').value;
  if (!dt) { toast('⚠ Enter the date the check was promised by'); return; }
  const upd = { check_no: ck || null, promised_on: dt };
  if (dt !== rows[0].promised_on) upd.reminded_at = null;   // new date: remind again if this one is missed
  const { data, error } = await sb.from('task_releases').update(upd).in('id', rows.map(x => x.id)).select('id,check_no,promised_on,reminded_at');
  if (error) { toast('⚠ Not saved: ' + error.message); return; }
  (data || []).forEach(d => Object.assign(arPromises.find(x => x.id === d.id) || {}, d));
  document.getElementById('jhRelModal')?.remove();
  if (typeof jhStale === 'function') jhStale();   // task tags pick up the new check number
  toast('Saved');
  await arRefreshList();
}
function arLabel(i) {
  if (i.item_type === 'on_account') return 'On account · ' + i.doc_number;
  if (i.item_type === 'opening_credit') return 'Credit · ' + i.doc_number;
  return i.doc_number;
}
function arRef(i) {
  return [i.job_number ? `<button class="ar-link" onclick="selectProjectById('${arEsc(i.project_id)}')">Job ${arEsc(i.job_number)}</button>` : '',
    i.customer_po ? 'PO ' + arEsc(i.customer_po) : '', i.memo ? arEsc(i.memo) : ''].filter(Boolean).join(' · ');
}

function arAgingHtml() {
  const g = arGroups();
  if (!arItems.length) return '<div class="ar-empty">No open invoices yet.<br>The Peachtree list gets loaded here, and invoices sent from the Billing Queue show up on their own.</div>';
  if (!g.length) return '<div class="ar-empty">Nothing open matches that search.</div>';
  const all = arSums(g.flatMap(x => x.items));
  const age = arSums(g.flatMap(x => x.items).filter(arIsInv)).b;   // credits left out, so this row adds up to Open invoices
  const money = c => `<span class="${c < 0 ? 'ar-neg' : ''}">${arFmt(c)}</span>`;
  return `
    <div class="ar-totals">
      <div class="ar-tot main"><div class="ar-tot-l">Open invoices</div><div class="ar-tot-v">$${arFmt(all.open)}</div></div>
      <div class="ar-tot"><div class="ar-tot-l">Credits</div><div class="ar-tot-v">${money(all.credit)}</div></div>
      <div class="ar-tot"><div class="ar-tot-l">Net</div><div class="ar-tot-v">${all.t < 0 ? '-' : ''}$${arFmt(Math.abs(all.t))}</div></div>
    </div>
    <div class="ar-totals"><div class="ar-tot ar-tot-cap">Open invoices by age</div>
      ${AR_BUCKETS.map((l, k) => `<div class="ar-tot"><div class="ar-tot-l">${l} days</div><div class="ar-tot-v">${arFmt(age[k])}</div></div>`).join('')}
    </div>
    ${g.map(c => {
      const s = arSums(c.items);
      return `<div class="ar-cust">
        <div class="ar-cust-h">
          <div><span class="ar-cust-n">${arEsc(c.name)}</span> <span class="ar-sub">${[c.code, c.phone].filter(Boolean).map(arEsc).join(' · ')}</span></div>
          <div class="ar-spacer"></div>
          ${s.credit && s.open ? `<span class="ar-sub">Open ${arFmt(s.open)} · Credits ${arFmt(s.credit)} · Net</span>` : ''}
          <div class="ar-cust-t">${money(s.t)}</div>
          ${arCanReceive() && c.id ? `<button class="btn ar-btn-green ar-btn-sm" onclick="arReceive('${c.id}')">Receive Money</button>` : ''}
        </div>
        <div class="ar-scroll"><table class="ar-table">
          <colgroup><col style="width:130px"><col style="width:74px"><col style="width:180px"><col style="width:102px"><col style="width:92px"><col style="width:92px"><col style="width:92px"><col style="width:92px"><col></colgroup>
          <thead><tr><th>Invoice</th><th>Date</th><th>Job / PO</th><th>Terms</th>${AR_BUCKETS.map(b => `<th class="n">${b}</th>`).join('')}<th>Follow-up</th></tr></thead>
          <tbody>${c.items.map(i => {
            const k = arBucket(i.doc_date), bal = arC(i.balance), n = arItemNotes(i)[0], cnt = arItemNotes(i).length;
            const part = arIsInv(i) && bal !== arC(i.original_amount) ? `<div class="ar-sub">of ${arFmt(arC(i.original_amount))}</div>` : '';
            const late = arIsInv(i) && i.due_date && i.due_date < arToday();
            return `<tr>
              <td class="ar-doc">${arEsc(arLabel(i))}${arPromise(i)}${arSendLink(i)}</td>
              <td>${arDate(i.doc_date)}</td>
              <td>${arRef(i)}</td>
              <td>${arEsc(i.terms || '')}${late ? `<div class="ar-sub ar-late">due ${arDate(i.due_date)}</div>` : ''}</td>
              ${AR_BUCKETS.map((_, x) => `<td class="n">${x === k ? money(bal) + part : ''}</td>`).join('')}
              <td>${arIsInv(i) || i.item_type === 'opening_credit'
                ? `${n ? `<div><b>${arDate(n.note_date)}</b> ${n.kind !== 'note' ? AR_NOTE_KINDS[n.kind] + ': ' : ''}${arEsc(n.note)}</div>` : ''}${arCanReceive() ? (n ? `<button class="ar-link" onclick="arOpenNotes('${i.item_id}','${n.group_id}')">Edit</button> &nbsp;` : '') + `<button class="ar-link" onclick="arOpenNotes('${i.item_id}')">Add note</button>` : ''}${cnt > 1 ? `${arCanReceive() ? ' &nbsp;' : ''}<button class="ar-link" onclick="arOpenNotes('${i.item_id}')">All ${cnt}</button>` : ''}` : ''}
                ${!arIsInv(i) && arCanReceive() ? `<div><button class="ar-link" onclick="arApply('${i.item_id}')">Apply to invoices</button></div>` : ''}</td>
            </tr>`;
          }).join('')}</tbody>
        </table></div></div>`;
    }).join('')}`;
}

// ' · 34 days' from invoice to payment. Not for credits: those aren't a payment.
function arAppDays(a) {
  const i = a.invoices || a.opening;
  if (!i || a.from_credit || a.credit) return '';
  return arAllDays({ doc_date: i.invoice_date || i.doc_date, due_date: i.due_date, paid_date: a.applied_date, status: 'paid' });
}
function arAppsText(list) {
  return list.map(a => `<span class="ar-doc">${arEsc((a.invoices && a.invoices.invoice_number) || (a.opening && a.opening.doc_number) || 'invoice')}</span> ${arFmt(arC(a.amount))}${arAppDays(a)}${a.from_credit ? ` <span class="ar-sub">(from on account)</span>${a.undone_at ? '' : `${arCanReceive() ? ` <button class="ar-link" onclick="arUndo('credit','${a.id}')">Undo</button>` : ''}${a.xero_status === 'pending' && a.xero_error ? ' <span class="ar-sub ar-late">not in Xero</span>' : ''}`}` : ''}`).join('<br>');
}
function arReceiptsHtml() {
  const q = arSearch.trim().toLowerCase();
  const rows = arReceipts.map(r => {
    const apps = (r.receipt_applications || []).filter(a => r.status === 'undone' || !a.undone_at);
    const left = arC(r.amount) - apps.reduce((s, a) => s + arC(a.amount), 0);
    const name = (r.clients && r.clients.name) || '';
    return {
      date: r.received_date, undone: r.status === 'undone',
      find: [name, r.reference, r.method, r.notes, arFmt(arC(r.amount)), ...apps.map(a => (a.invoices && a.invoices.invoice_number) || (a.opening && a.opening.doc_number))].join(' ').toLowerCase(),
      html: `<td>${arDate(r.received_date)}</td><td>${arEsc(name)}</td><td>${r.method === 'check' ? 'Check' : 'Wire'} ${arEsc(r.reference || '')}${r.notes ? `<div class="ar-sub">${arEsc(r.notes)}</div>` : ''}</td>
        <td class="n">${arFmt(arC(r.amount))}</td><td>${arAppsText(apps)}${left > 0 && r.status !== 'undone' ? `${apps.length ? '<br>' : ''}On account ${arFmt(left)}` : ''}</td>
        <td class="keep">${arEsc(arWho(r.created_by_email))}</td><td class="keep">${arXeroTag(r)}</td>
        <td class="keep">${r.status === 'undone' ? `Undone: ${arEsc(r.undo_reason || '')}` : arCanReceive() ? `<button class="ar-link" onclick="arUndo('receipt','${r.id}')">Undo</button>` : ''}</td>`,
    };
  }).concat(arCredits.map(a => {
    const name = (a.credit && a.credit.clients && a.credit.clients.name) || '';
    return {
      date: a.applied_date, undone: !!a.undone_at,
      find: [name, a.credit && a.credit.doc_number, (a.invoices && a.invoices.invoice_number) || (a.opening && a.opening.doc_number)].join(' ').toLowerCase(),
      html: `<td>${arDate(a.applied_date)}</td><td>${arEsc(name)}</td><td>Credit ${arEsc((a.credit && a.credit.doc_number) || '')}</td><td class="n">${arFmt(arC(a.amount))}</td>
        <td>${arAppsText([{ ...a, from_credit: false }])}</td><td class="keep">${arEsc(arWho(a.created_by_email))}</td><td class="keep">${arXeroTag(a)}</td>
        <td class="keep">${a.undone_at ? `Undone: ${arEsc(a.undo_reason || '')}` : arCanReceive() ? `<button class="ar-link" onclick="arUndo('credit','${a.id}')">Undo</button>` : ''}</td>`,
    };
  })).filter(r => !q || r.find.includes(q)).sort((a, b) => b.date.localeCompare(a.date));
  if (!rows.length) return `<div class="ar-empty">${q ? 'No receipts match that search.' : 'No money logged yet.'}</div>`;
  return `<div class="ar-cust"><div class="ar-scroll"><table class="ar-table">
    <colgroup><col style="width:80px"><col style="width:190px"><col style="width:150px"><col style="width:105px"><col style="width:270px"><col style="width:115px"><col style="width:150px"><col></colgroup>
    <thead><tr><th>Received</th><th>Customer</th><th>Payment</th><th class="n">Amount</th><th>Paid</th><th>Logged by</th><th>Xero</th><th></th></tr></thead>
    <tbody>${rows.map(r => `<tr class="${r.undone ? 'ar-undone' : ''}">${r.html}</tr>`).join('')}</tbody></table></div></div>`;
}

// ---------------------------------------------------------------------------
// Receive Money / Apply credit (same form; a credit has a fixed amount)
// ---------------------------------------------------------------------------
function arModal(html) {
  let m = document.getElementById('arModal');
  if (!m) {
    m = document.createElement('div');
    m.className = 'modal-backdrop'; m.id = 'arModal';
    document.body.appendChild(m);
    document.addEventListener('keydown', e => { if (e.key === 'Escape' && m.classList.contains('open')) arClose(); });
  }
  m.innerHTML = html;
  m.classList.add('open');
  return m;
}
function arClose() { if (arForm && arForm.saving) return; document.getElementById('arModal')?.classList.remove('open'); arForm = null; }

async function arReceive(clientId) {
  if (!arCanReceive()) { toast('⚠ You need the Receive Money permission'); return; }
  arForm = { mode: 'receive', reqId: arUuid(), clientId: null, clientName: '', method: 'check', ref: '', date: arToday(), amt: '', notes: '', rest: false, lines: [] };
  if (clientId) { const i = arItems.find(x => x.client_id === clientId); arPick(clientId, i ? i.client_name : ''); } else arFormRender();
  if (!arClients) {
    try { arClients = await arAll(() => sb.from('clients').select('id,name').order('name').order('id')); } catch (e) { arClients = null; }
    if (arForm && !arForm.clientId) arPickList();
  }
}
function arApply(itemId) {
  const c = arItems.find(x => x.item_id === itemId && !arIsInv(x));
  if (!c || !arCanReceive()) return;
  arForm = { mode: 'credit', src: c, clientId: c.client_id, clientName: c.client_name, amt: String(-arC(c.balance) / 100), lines: arLinesFor(c.client_id) };
  arFormRender();
}
function arLinesFor(clientId) {
  return arItems.filter(i => i.client_id === clientId && arIsInv(i))
    .sort((a, b) => a.doc_date.localeCompare(b.doc_date) || a.doc_number.localeCompare(b.doc_number))
    .map(i => ({ i, on: false, pay: '' }));
}
function arPick(id, name) {
  arForm.clientId = id; arForm.clientName = name; arForm.lines = arLinesFor(id); arForm.err = '';
  arFormRender();
}
function arUnpick() { arForm.clientId = null; arForm.clientName = ''; arForm.lines = []; arFormRender(); }

function arPickList() {
  const el = document.getElementById('arPickList');
  if (!el) return;
  const q = (document.getElementById('arPickInput')?.value || '').trim().toLowerCase();
  const open = new Map();
  arItems.filter(i => i.client_id).forEach(i => { const o = open.get(i.client_id) || { id: i.client_id, name: i.client_name || '', t: 0, docs: '' }; o.t += arC(i.balance); o.docs += ' ' + i.doc_number; open.set(i.client_id, o); });
  // Customers with something open first; an invoice number finds its customer too
  const a = [...open.values()].filter(o => !q || (o.name + o.docs).toLowerCase().includes(q)).sort((x, y) => x.name.localeCompare(y.name));
  const b = q ? (arClients || []).filter(c => !open.has(c.id) && (c.name || '').toLowerCase().includes(q)).slice(0, 20) : [];
  const rows = a.concat(b);
  el.innerHTML = rows.length
    ? rows.map(r => `<button class="ar-pick-row" data-id="${r.id}" data-name="${arEsc(r.name)}" onclick="arPick(this.dataset.id,this.dataset.name)"><span>${arEsc(r.name)}</span><span class="ar-sub">${r.t != null ? arFmt(r.t) + ' open' : 'nothing open'}</span></button>`).join('')
    : `<div class="ar-empty" style="padding:14px">${q ? 'No customer matches.' : 'Type a customer name or invoice number.'}</div>`;
}

function arFormRender() {
  const f = arForm, cr = f.mode === 'credit';
  const title = cr ? `Apply ${arEsc(arLabel(f.src))}` : 'Receive Money';
  const m = arModal(`<div class="modal ar-modal" role="dialog" aria-label="${title}">
    <div class="modal-header"><div class="modal-title">${title}${f.clientId ? ` <span class="ar-sub" style="font-size:14px">${arEsc(f.clientName)}</span>` : ''}</div>
      <button class="modal-close" aria-label="Close" onclick="arClose()">&#x2715;</button></div>
    <div class="modal-body">
      ${!f.clientId ? `<div class="ar-pick"><label class="ar-lbl" for="arPickInput">Customer</label>
          <input class="ar-input" id="arPickInput" autocomplete="off" placeholder="Customer name or invoice number" oninput="arPickList()">
          <div class="ar-pick-list" id="arPickList" style="position:static;box-shadow:none"></div></div>` : `
      ${cr ? '' : `<div class="ar-form">
        <div><span class="ar-lbl">Paid by</span><div class="ar-seg"><button type="button" class="${f.method === 'check' ? 'on' : ''}" onclick="arSetMethod('check')">Check</button><button type="button" class="${f.method === 'wire' ? 'on' : ''}" onclick="arSetMethod('wire')">Wire</button></div></div>
        <div><label class="ar-lbl" for="arRef" id="arRefLbl">${f.method === 'check' ? 'Check number' : 'Wire reference (optional)'}</label><input class="ar-input" id="arRef" autocomplete="off" value="${arEsc(f.ref)}" oninput="arForm.ref=this.value;arSumRender()"></div>
        <div><label class="ar-lbl" for="arDateIn">Date received</label><input class="ar-input" id="arDateIn" type="date" max="${arToday()}" value="${f.date}" oninput="arForm.date=this.value;arSumRender()"></div>
        <div><label class="ar-lbl" for="arAmt">Amount</label><input class="ar-input" id="arAmt" inputmode="decimal" autocomplete="off" placeholder="0.00" style="text-align:right;font-family:'JetBrains Mono',monospace" value="${arEsc(f.amt)}" oninput="arForm.amt=this.value;arSumRender()"></div>
      </div>`}
      ${f.lines.length ? `<div class="ar-lines"><table class="ar-table">
        <colgroup><col style="width:40px"><col style="width:110px"><col style="width:78px"><col><col style="width:80px"><col style="width:110px"><col style="width:136px"></colgroup>
        <thead><tr><th></th><th>Invoice</th><th>Date</th><th>Job / PO</th><th>Due</th><th class="n">Open</th><th class="n">Paying</th></tr></thead>
        <tbody>${f.lines.map((l, k) => `<tr id="arL${k}">
          <td><input type="checkbox" aria-label="Pay ${arEsc(l.i.doc_number)}" id="arK${k}" onchange="arTick(${k},this.checked)"></td>
          <td class="ar-doc"><label for="arK${k}" style="cursor:pointer">${arEsc(l.i.doc_number)}</label></td><td>${arDate(l.i.doc_date)}</td>
          <td>${[l.i.job_number && 'Job ' + arEsc(l.i.job_number), l.i.customer_po && 'PO ' + arEsc(l.i.customer_po)].filter(Boolean).join(' · ')}</td>
          <td class="${l.i.due_date && l.i.due_date < arToday() ? 'ar-late' : ''}">${arDate(l.i.due_date)}</td><td class="n">${arFmt(arC(l.i.balance))}</td>
          <td class="n"><input class="ar-input ar-pay" id="arP${k}" aria-label="Amount for ${arEsc(l.i.doc_number)}" inputmode="decimal" autocomplete="off" oninput="arPay(${k},this.value)"></td></tr>`).join('')}</tbody></table></div>`
        : `<div class="ar-empty" style="padding:18px">This customer has no open invoices.${cr ? '' : ' You can still put the money on account.'}</div>`}
      <div class="ar-sum" id="arSum"></div>
      ${cr ? '' : `<div style="margin-top:12px"><label class="ar-lbl" for="arNotesIn">Note (optional)</label><input class="ar-input" id="arNotesIn" autocomplete="off" value="${arEsc(f.notes)}" oninput="arForm.notes=this.value"></div>`}
      `}
      <div class="ar-err" id="arErr" role="alert">${arEsc(f.err || '')}</div>
    </div>
    <div class="modal-footer">
      ${f.clientId && !cr ? '<button class="btn btn-ghost" style="margin-right:auto" onclick="arUnpick()">Change customer</button>' : ''}
      <button class="btn btn-ghost" onclick="arClose()">Cancel</button>
      ${f.clientId ? `<button class="btn ar-btn-green" id="arSave" onclick="arSave()">${cr ? 'Apply Credit' : 'Save Receipt'}</button>` : ''}
    </div></div>`);
  if (!f.clientId) { arPickList(); setTimeout(() => m.querySelector('#arPickInput')?.focus(), 60); return; }
  f.lines.forEach((l, k) => arShowLine(k));
  arSumRender();
  if (!cr) setTimeout(() => m.querySelector('#arRef')?.focus(), 60);
}
function arSetMethod(v) {
  arForm.method = v;
  document.querySelectorAll('#arModal .ar-seg button').forEach((b, k) => b.classList.toggle('on', (k === 0) === (v === 'check')));
  document.getElementById('arRefLbl').textContent = v === 'check' ? 'Check number' : 'Wire reference (optional)';
  arSumRender();
}
function arShowLine(k) {
  const l = arForm.lines[k];
  document.getElementById('arK' + k).checked = l.on;
  document.getElementById('arP' + k).value = l.pay;
  document.getElementById('arL' + k).classList.toggle('on', l.on);
}
function arCalc() {
  const f = arForm;
  const got = arParse(f.amt), used = f.lines.reduce((s, l) => s + (l.on ? arParse(l.pay) || 0 : 0), 0);
  return { got, used, left: (got || 0) - used };
}
// Ticking pays the invoice in full, or with whatever money is left
function arTick(k, on) {
  const l = arForm.lines[k], bal = arC(l.i.balance);
  l.on = false; l.pay = '';
  if (on) {
    const { got, left } = arCalc();
    const pay = got == null ? bal : Math.min(bal, Math.max(left, 0));
    l.on = true; l.pay = pay > 0 ? (pay / 100).toFixed(2) : '';
  }
  arShowLine(k); arSumRender();
}
function arPay(k, v) {
  const l = arForm.lines[k];
  l.pay = v; l.on = v.trim() !== '';
  document.getElementById('arK' + k).checked = l.on;
  document.getElementById('arL' + k).classList.toggle('on', l.on);
  arSumRender();
}
// What is stopping Save, in words ('' = ready)
function arProblem() {
  const f = arForm, { got, used, left } = arCalc(), cr = f.mode === 'credit';
  const bad = f.lines.find(l => l.on && !(arParse(l.pay) > 0));
  const over = f.lines.find(l => l.on && arParse(l.pay) > arC(l.i.balance));
  if (!cr) {
    if (f.method === 'check' && !f.ref.trim()) return 'Enter the check number.';
    if (!f.date) return 'Enter the date received.';
    if (f.date > arToday()) return 'The date received is in the future.';
    if (!(got > 0)) return 'Enter the amount received.';
  }
  if (bad) return `Enter an amount for ${bad.i.doc_number}, or uncheck it.`;
  if (over) return `${over.i.doc_number} has only ${arFmt(arC(over.i.balance))} open.`;
  if (left < 0) return `That is ${arFmt(-left)} more than the ${cr ? 'credit' : 'money received'}.`;
  if (cr && !used) return 'Check the invoices to pay.';
  if (!cr && left > 0 && !f.rest) return used ? `${arFmt(left)} is not applied yet.` : 'Check the invoices this pays.';
  return '';
}
function arSumRender() {
  const el = document.getElementById('arSum');
  if (!el) return;
  const f = arForm, { got, used, left } = arCalc(), cr = f.mode === 'credit', p = arProblem();
  el.innerHTML = `<span>${cr ? 'Credit' : 'Received'}<b>${arFmt(got || 0)}</b></span><span>Applied<b>${arFmt(used)}</b></span>
    <span>Left<b class="${left < 0 ? 'ar-late' : ''}">${arFmt(left)}</b></span>
    ${!cr && left > 0 ? `<label style="display:flex;gap:7px;align-items:center;cursor:pointer"><input type="checkbox" id="arRest" ${f.rest ? 'checked' : ''} onchange="arForm.rest=this.checked;arSumRender()"> Put the rest on account</label>` : ''}
    <span class="ar-sub" style="margin-left:auto">${arEsc(p)}</span>`;
  const b = document.getElementById('arSave');
  if (b) b.disabled = !!p || !!f.saving;
}

async function arSave() {
  const f = arForm;
  if (!f || f.saving || arProblem()) return;
  const { got, left } = arCalc(), cr = f.mode === 'credit';
  const lines = f.lines.filter(l => l.on).map(l => ({ item_type: l.i.item_type, item_id: l.i.item_id, amount: (arParse(l.pay) / 100).toFixed(2) }));
  const paid = f.lines.filter(l => l.on && arParse(l.pay) === arC(l.i.balance)).length;
  f.saving = true;
  const b = document.getElementById('arSave'); b.disabled = true; b.textContent = 'Saving…';
  let data, error;
  try {
    ({ data, error } = cr
      ? await sb.rpc('apply_credit', { p: { source_type: f.src.item_type, source_id: f.src.item_id, lines } })
      : await sb.rpc('receive_money', { p: { request_id: f.reqId, client_id: f.clientId, method: f.method, reference: f.ref.trim(), received_date: f.date,
          amount: (got / 100).toFixed(2), on_account: left > 0 && f.rest, notes: f.notes, lines } }));
  } catch (e) { error = e; }
  f.saving = false;
  if (error) {
    document.getElementById('arErr').textContent = error.message || 'Could not save. Try again.';
    b.textContent = cr ? 'Apply Credit' : 'Save Receipt'; arSumRender();
    return;
  }
  arClose();
  toast(data && data.already_saved ? '✓ That receipt was already saved. Check it on the Receipts tab'
    : `✓ ${cr ? 'Credit applied' : '$' + arFmt(got) + ' received'}${paid ? ` · ${paid} invoice${paid !== 1 ? 's' : ''} paid` : ''}`);
  await arReload();
  arPushXero();
}

// ---------------------------------------------------------------------------
// Undo
// ---------------------------------------------------------------------------
function arUndo(kind, id) {
  arModal(`<div class="modal" style="width:460px" role="dialog" aria-label="Undo">
    <div class="modal-header"><div class="modal-title">${kind === 'receipt' ? 'Undo this receipt?' : 'Undo this credit?'}</div><button class="modal-close" aria-label="Close" onclick="arClose()">&#x2715;</button></div>
    <div class="modal-body"><div style="font-size:13.5px;line-height:1.5;margin-bottom:12px">${kind === 'receipt' ? 'The invoices it paid go back to open. It stays on the Receipts tab, crossed out.' : 'The invoice goes back to open and the credit can be used again.'}</div>
      <label class="ar-lbl" for="arWhy">Reason</label><input class="ar-input" id="arWhy" autocomplete="off" placeholder="e.g. wrong customer"><div class="ar-err" id="arErr" role="alert"></div></div>
    <div class="modal-footer"><button class="btn btn-ghost" onclick="arClose()">Keep it</button><button class="btn" id="arUndoBtn" style="background:var(--red);color:#fff" onclick="arDoUndo('${kind}','${id}')">Undo</button></div></div>`);
  setTimeout(() => document.getElementById('arWhy')?.focus(), 60);
}
async function arDoUndo(kind, id) {
  const why = document.getElementById('arWhy').value.trim(), err = document.getElementById('arErr');
  if (!why) { err.textContent = 'Give a reason.'; return; }
  const b = document.getElementById('arUndoBtn'); b.disabled = true;
  // In Xero already? Take it out there first (refused once it is reconciled to the bank)
  const row = kind === 'receipt' ? arReceipts.find(x => x.id === id) : arReceipts.flatMap(x => x.receipt_applications || []).concat(arCredits).find(x => x.id === id);
  if (row && (row.xero_status === 'posted' || row.xero_id || row.xero_overpayment_id || row.xero_attempt)) {
    b.textContent = 'Removing from Xero…';
    const x = await arXeroCall(kind === 'receipt' ? { action: 'remove_receipt_xero', receiptId: id } : { action: 'remove_credit_xero', applicationId: id });
    if (x.error) { err.textContent = x.error; b.disabled = false; b.textContent = 'Undo'; return; }
  }
  const { error } = kind === 'receipt'
    ? await sb.rpc('undo_receipt', { p_id: id, p_reason: why })
    : await sb.rpc('undo_credit', { p_application_id: id, p_reason: why });
  if (error) { err.textContent = error.message || 'Could not undo.'; b.disabled = false; b.textContent = 'Undo'; return; }
  arClose(); toast('✓ Undone'); await arReload();
}

// ---------------------------------------------------------------------------
// Follow-up notes
// ---------------------------------------------------------------------------
// One note can cover several of the customer's invoices: it is saved as one row
// per invoice with the same group_id, so editing or deleting changes them all.
let arNF = null;            // open note form: { itemId, items, group, kind, date, note, on:Set, had:Set }

function arOpenNotes(itemId, editGroup) {
  const i = arItems.find(x => x.item_id === itemId);
  if (!i) return;
  arNF = { itemId, items: arItems.filter(x => x.client_id === i.client_id && x.item_type !== 'on_account')
    .sort((a, b) => (b.item_id === itemId) - (a.item_id === itemId) || a.doc_date.localeCompare(b.doc_date) || a.doc_number.localeCompare(b.doc_number)),
    group: null, kind: 'note', date: arToday(), note: '', on: new Set([itemId]), had: new Set() };
  if (editGroup) arEditNote(editGroup); else arNotesRender();
}
function arNoteLinks(group) { return arNotes.filter(n => n.group_id === group).map(n => n.invoice_id || n.opening_item_id); }
function arNotesRender(err) {
  const f = arNF, i = arItems.find(x => x.item_id === f.itemId), list = arItemNotes(i);
  arModal(`<div class="modal" style="width:620px" role="dialog" aria-label="Follow-up notes">
    <div class="modal-header"><div class="modal-title">${f.group ? 'Edit note' : 'Follow-up'} <span class="ar-sub" style="font-size:14px">${arEsc(i.client_name)}</span></div><button class="modal-close" aria-label="Close" onclick="arClose()">&#x2715;</button></div>
    <div class="modal-body" style="overflow-y:auto">
      ${!arCanReceive() ? '' : `<div style="display:grid;grid-template-columns:130px 150px 1fr;gap:10px;margin-bottom:12px">
        <div><label class="ar-lbl" for="arNK">Type</label><select class="ar-input" id="arNK" onchange="arNF.kind=this.value">${Object.entries(AR_NOTE_KINDS).map(([k, l]) => `<option value="${k}" ${k === f.kind ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
        <div><label class="ar-lbl" for="arND">Date</label><input class="ar-input" id="arND" type="date" max="${arToday()}" value="${f.date}" onchange="arNF.date=this.value"></div>
        <div><label class="ar-lbl" for="arNT">Note</label><input class="ar-input" id="arNT" autocomplete="off" placeholder="e.g. to be paid EFT" value="${arEsc(f.note)}" oninput="arNF.note=this.value" onkeydown="if(event.key==='Enter')arSaveNote()"></div></div>
      ${f.items.length > 1 ? `<div class="ar-lbl">Invoices this note covers</div>
        <div class="ar-ticks"><label><input type="checkbox" id="arNAll" onchange="arNoteAll(this.checked)"> All ${f.items.length}</label>
        ${f.items.map(x => `<label><input type="checkbox" data-id="${x.item_id}" ${f.on.has(x.item_id) ? 'checked' : ''} onchange="arNoteTick(this.dataset.id,this.checked)"> <span class="ar-doc">${arEsc(arLabel(x))}</span> <span class="ar-sub">${arFmt(arC(x.balance))}</span></label>`).join('')}</div>` : ''}`}
      <div class="ar-err" id="arErr" role="alert">${arEsc(err || '')}</div>
      ${list.length && !f.group ? `<div class="ar-lbl" style="margin-top:14px">Notes on ${arEsc(arLabel(i))}</div>` : ''}
      ${f.group ? '' : list.map(n => {
        const c = arNoteLinks(n.group_id).length;
        return `<div class="ar-note"><b>${arDate(n.note_date)}</b><div style="flex:1">${n.kind !== 'note' ? AR_NOTE_KINDS[n.kind] + ': ' : ''}${arEsc(n.note)}
          <div class="ar-sub">${arEsc(arWho(n.created_by_email))}${c > 1 ? ` · covers ${c} invoices` : ''}</div></div>
          ${arCanReceive() ? (f.del === n.group_id
            ? `<span>Delete${c > 1 ? ` from all ${c}` : ''}? <button class="ar-link ar-late" onclick="arDeleteNote('${n.group_id}')">Yes, delete</button> &nbsp;<button class="ar-link" onclick="arNF.del=null;arNotesRender()">No</button></span>`
            : `<span><button class="ar-link" onclick="arEditNote('${n.group_id}')">Edit</button> &nbsp;<button class="ar-link" onclick="arNF.del='${n.group_id}';arNotesRender()">Delete</button></span>`) : ''}</div>`;
      }).join('')}
    </div>
    <div class="modal-footer">${f.group ? `<button class="btn btn-ghost" onclick="arOpenNotes('${f.itemId}')">Cancel edit</button>` : '<button class="btn btn-ghost" onclick="arClose()">Close</button>'}
      ${arCanReceive() ? `<button class="btn btn-primary" id="arNB" onclick="arSaveNote()">${f.group ? 'Save Changes' : 'Add as New Note'}</button>` : ''}</div></div>`);
  arNoteAllBox();
  if (!f.del) setTimeout(() => document.getElementById('arNT')?.focus(), 60);
}
function arNoteAllBox() {
  const a = document.getElementById('arNAll');
  if (a) { a.checked = arNF.on.size === arNF.items.length; a.indeterminate = arNF.on.size > 0 && !a.checked; }
}
function arNoteTick(id, on) { if (on) arNF.on.add(id); else arNF.on.delete(id); arNoteAllBox(); }
function arNoteAll(on) {
  arNF.on = new Set(on ? arNF.items.map(x => x.item_id) : []);
  document.querySelectorAll('.ar-ticks input[data-id]').forEach(c => { c.checked = on; });
}
function arEditNote(group) {
  const n = arNotes.find(x => x.group_id === group), f = arNF;
  if (!n) return;
  const open = new Set(f.items.map(x => x.item_id)), had = arNoteLinks(group).filter(id => open.has(id));
  Object.assign(f, { group, kind: n.kind, date: n.note_date, note: n.note, on: new Set(had), had: new Set(had), del: null });
  arNotesRender();
}
async function arSaveNote() {
  const f = arNF, b = document.getElementById('arNB'), err = m => { document.getElementById('arErr').textContent = m; };
  if (b.disabled) return;
  if (!f.note.trim()) return err('Type a note.');
  if (!f.date) return err('Enter the date.');
  if (f.date > arToday()) return err('The note date is in the future.');
  if (!f.on.size) return err('Tick at least one invoice.');
  const ref = x => ({ item_type: x.item_type, item_id: x.item_id });
  b.disabled = true;
  const { error } = await sb.rpc('save_ar_note', { p: { group_id: f.group, client_id: f.items[0].client_id, kind: f.kind, note: f.note.trim(), note_date: f.date,
    add: f.items.filter(x => f.on.has(x.item_id) && !f.had.has(x.item_id)).map(ref),
    remove: f.items.filter(x => !f.on.has(x.item_id) && f.had.has(x.item_id)).map(ref) } });
  if (error) { err(error.message || 'Could not save the note.'); b.disabled = false; return; }
  arClose(); await arReload();
}
async function arDeleteNote(group) {
  const { error } = await sb.rpc('delete_ar_note', { p_group: group });
  if (error) { arNF.del = null; arNotesRender(error.message || 'Could not delete the note.'); return; }
  arClose(); toast('✓ Note deleted'); await arReload();
}

// ---------------------------------------------------------------------------
// Print (what is on screen, search included)
// ---------------------------------------------------------------------------
function arPrint() {
  const g = arGroups();
  if (!g.length) { toast('Nothing to print'); return; }
  const w = window.open('', '_blank');
  if (!w) { toast('⚠ The browser blocked the print window'); return; }
  const all = arSums(g.flatMap(x => x.items));
  const cells = s => s.b.map(x => `<td class="n">${x ? arFmt(x) : ''}</td>`).join('') + `<td class="n">${arFmt(s.t)}</td>`;
  w.document.write(`<!DOCTYPE html><html><head><title>Aged Receivables ${arDate(arToday())}</title><style>
    @page{size:letter landscape;margin:.5in}body{font:10.5px Arial,sans-serif;color:#000}h1{font-size:16px;margin:0}p{margin:2px 0 10px}
    table{width:100%;border-collapse:collapse}th{text-align:left;border-bottom:1.5px solid #000;padding:3px 5px}td{padding:3px 5px;vertical-align:top}
    .n{text-align:right;white-space:nowrap}.c td{font-weight:bold;padding-top:9px}.s td{border-top:1px solid #777;font-weight:bold}.t td{border-top:2px solid #000;font-weight:bold;font-size:12px;padding-top:6px}tr{break-inside:avoid}thead{display:table-header-group}
    </style></head><body><h1>NU Laboratories, Inc. Aged Receivables</h1><p>As of ${arDate(arToday())}, by invoice date${arSearch.trim() ? ` · only "${arEsc(arSearch.trim())}"` : ''}</p>
    <table><thead><tr><th>Invoice</th><th>Date</th><th>Job / PO</th><th>Terms</th>${AR_BUCKETS.map(b => `<th class="n">${b}</th>`).join('')}<th class="n">Amount due</th><th>Follow-up</th></tr></thead><tbody>
    ${g.map(c => `<tr class="c"><td colspan="10">${[c.name, c.code, c.phone].filter(Boolean).map(arEsc).join(' · ')}</td></tr>` + c.items.map(i => {
      const n = arItemNotes(i)[0];
      return `<tr><td>${arEsc(arLabel(i))}</td><td>${arDate(i.doc_date)}</td><td>${[i.job_number && 'Job ' + i.job_number, i.customer_po && 'PO ' + i.customer_po, i.memo].filter(Boolean).map(arEsc).join(' · ')}</td><td>${arEsc(i.terms || '')}</td>${cells(arSums([i]))}<td>${n ? arDate(n.note_date) + ' ' + (n.kind !== 'note' ? AR_NOTE_KINDS[n.kind] + ': ' : '') + arEsc(n.note) : ''}</td></tr>`;
    }).join('') + `<tr class="s"><td colspan="4"></td>${cells(arSums(c.items))}<td></td></tr>`).join('')}
    <tr class="t"><td colspan="4">Net total</td>${cells(all)}<td></td></tr>
    ${all.credit ? `<tr class="c"><td colspan="8">Open invoices</td><td class="n">${arFmt(all.open)}</td><td></td></tr><tr class="c"><td colspan="8">Credits</td><td class="n">${arFmt(all.credit)}</td><td></td></tr>` : ''}</tbody></table></body></html>`);
  w.document.close();
  setTimeout(() => { if (!w.closed) { w.focus(); w.print(); } }, 300);
}

// ---------------------------------------------------------------------------
// All Invoices: master list by year and month. Only the years that are open are
// loaded. A search, status or date looks through every year.
// ---------------------------------------------------------------------------
const AR_ALL_COLS = 'client_id,due_date,source,invoice_id,opening_item_id,doc_number,doc_date,year,client_name,project_id,job_number,customer_po,total,balance,status,paid_date,paid_ref,xero_invoice_id,xero_status,xero_push_error,has_pdf';
const AR_ALL_MAX = 1000;
const AR_MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
let arAllYears = null;       // [{year,n,total,balance}]
let arAllRows = {};          // year -> rows
let arAllHits = null;        // { key, rows, more } for a search or filter
let arAllOpenY = null;       // Set of open years
let arAllOpenM = new Set();  // open months, '2026-12'
let arAllOpenD = new Set();  // open invoices
let arAllDet = {};           // doc_number -> detail html
let arAllF = { status: '', from: '', to: '' };
let arAllTimer = null, arAllRun = 0;

function arAllKey() { return JSON.stringify([arSearch.trim().toLowerCase(), arAllF]); }
function arAllFiltered() { return !!(arSearch.trim() || arAllF.status || arAllF.from || arAllF.to); }
function arAllSoon() { clearTimeout(arAllTimer); arAllTimer = setTimeout(() => { if (arTab === 'all') arAllRender(); }, 250); }
function arAllSet(k, v) { arAllF[k] = v; arAllRender(); }
function arAllClear() { arSearch = ''; arAllF = { status: '', from: '', to: '' }; arRender(); }
function arAllBar() {
  const opt = [['', 'All statuses'], ['due', 'Open and partly paid'], ['paid', 'Paid'], ['void', 'Void']];
  return `<div class="ar-all-bar">
    <select class="ar-input" aria-label="Status" onchange="arAllSet('status',this.value)">${opt.map(o => `<option value="${o[0]}" ${arAllF.status === o[0] ? 'selected' : ''}>${o[1]}</option>`).join('')}</select>
    <label>From <input class="ar-input" type="date" value="${arAllF.from}" onchange="arAllSet('from',this.value)"></label>
    <label>To <input class="ar-input" type="date" value="${arAllF.to}" onchange="arAllSet('to',this.value)"></label>
    <button class="ar-link" onclick="arAllClear()">Clear</button>
  </div>`;
}

async function arAllRender(quiet) {     // quiet: no Loading… in between
  const el = document.getElementById('arList');
  if (!el) return;
  const run = ++arAllRun, stale = () => run !== arAllRun || arTab !== 'all' || !document.getElementById('arList');
  try {
    if (arAllFiltered()) {
      const key = arAllKey();
      if (!arAllHits || arAllHits.key !== key) {
        if (!quiet) el.innerHTML = '<div class="ar-empty">Looking…</div>';
        let q = sb.from('invoice_list').select(AR_ALL_COLS);
        const t = arSearch.trim().toLowerCase();
        if (t) q = q.ilike('find', '%' + t.replace(/[\\%_]/g, '\\$&').replace(/\*/g, '_') + '%');
        if (arAllF.status === 'due') q = q.in('status', ['open', 'partial']);
        else if (arAllF.status) q = q.eq('status', arAllF.status);
        if (arAllF.from) q = q.gte('doc_date', arAllF.from);
        if (arAllF.to) q = q.lte('doc_date', arAllF.to);
        const { data, error } = await q.order('doc_date', { ascending: false }).order('doc_number', { ascending: false }).limit(AR_ALL_MAX);
        if (stale()) return;
        if (error) throw error;
        arAllHits = { key, rows: data || [], more: (data || []).length >= AR_ALL_MAX };
      }
      const r = arAllHits.rows;
      if (!r.length) { el.innerHTML = '<div class="ar-empty">No invoices match.</div>'; return; }
      if (typeof prLoad === 'function') { await prLoad(); if (stale()) return; }
      const s = arAllSum(r), few = r.length <= 200;
      el.innerHTML = arAllPays(r) + `<div class="ar-all-sum"><b>${arAllHits.more ? 'Newest ' + AR_ALL_MAX.toLocaleString('en-US') : r.length.toLocaleString('en-US')} invoice${r.length !== 1 ? 's' : ''}</b>
        <span>Total <b>$${arFmt(s.t)}</b></span><span>Still owed <b>$${arFmt(s.b)}</b></span>${arAllHits.more ? '<span class="ar-late">There are more. Narrow the dates to see them.</span>' : ''}
        <div class="ar-spacer"></div><button class="ar-link" onclick="arAllExport()">Export to Excel</button></div>` + arAllMonths(r, few, true);
      return;
    }
    if (!arAllYears) {
      if (!quiet) el.innerHTML = '<div class="ar-empty">Loading…</div>';
      const { data, error } = await sb.from('invoice_list_years').select('*').order('year', { ascending: false });
      if (stale()) return;
      if (error) throw error;
      arAllYears = data || [];
      if (!arAllOpenY) {     // first time: the newest year, at its newest month
        arAllOpenY = new Set(arAllYears.length ? [arAllYears[0].year] : []);
        arAllOpenM.add('newest');
      }
    }
    if (!arAllYears.length) { el.innerHTML = '<div class="ar-empty">No invoices yet.</div>'; return; }
    const need = [...arAllOpenY].filter(y => !arAllRows[y] && arAllYears.some(x => x.year === y));
    if (need.length) {
      if (!quiet) arAllDraw(el);
      const got = await Promise.all(need.map(y => arAll(() => sb.from('invoice_list').select(AR_ALL_COLS).eq('year', y).order('doc_date', { ascending: false }).order('doc_number', { ascending: false }))));
      need.forEach((y, k) => { arAllRows[y] = got[k]; });
      if (arAllOpenM.delete('newest') && got[0] && got[0][0]) arAllOpenM.add(got[0][0].doc_date.slice(0, 7));
      if (stale()) return;
    }
    arAllDraw(el);
  } catch (e) {
    console.error('[all invoices]', e);
    if (!stale()) el.innerHTML = `<div class="ar-empty">Could not load the invoices: ${arEsc(e.message || e)}<br><button class="btn btn-ghost" onclick="arAllRender()">Try again</button></div>`;
  }
}
function arAllSum(rows) {
  return rows.reduce((a, r) => ({ t: a.t + (r.status === 'void' ? 0 : arC(r.total)), b: a.b + arC(r.balance) }), { t: 0, b: 0 });
}
function arAllHead(label, n, t, b, open, click, cls) {
  return `<button class="ar-all-h ${cls}" aria-expanded="${open}" onclick="${click}"><span class="ar-all-c">${open ? '▾' : '▸'}</span><span class="ar-all-l">${label}</span>
    <span class="ar-sub">${n} invoice${n !== 1 ? 's' : ''}</span><span class="ar-spacer"></span>${b > 0 ? `<span class="ar-sub">Still owed ${arFmt(b)}</span>` : ''}<span class="ar-all-t">${arFmt(t)}</span></button>`;
}
function arAllDraw(el) {
  el.innerHTML = arAllYears.map(y => {
    const open = arAllOpenY.has(y.year), rows = arAllRows[y.year];
    return `<div class="ar-cust">${arAllHead(y.year, y.n, arC(y.total), arC(y.balance), open, `arAllTogY(${y.year})`, '')}
      ${open ? (rows ? `<div class="ar-all-in">${arAllMonths(rows, false, false)}<button class="ar-link ar-all-x" onclick="arAllExport(${y.year})">Export ${y.year} to Excel</button></div>` : '<div class="ar-empty">Loading…</div>') : ''}</div>`;
  }).join('');
}
function arAllMonths(rows, allOpen, hits) {
  const by = new Map();
  rows.forEach(r => { const k = r.doc_date.slice(0, 7); if (!by.has(k)) by.set(k, []); by.get(k).push(r); });
  return [...by].map(([k, list], n) => {
    const key = (hits ? 'h' : '') + k;
    // In a search, months start open (all if few, else the first); a click flips that
    const open = hits ? (allOpen || n === 0) !== arAllOpenM.has(key) : arAllOpenM.has(key);
    const s = arAllSum(list);
    return `<div class="ar-all-m">${arAllHead(AR_MONTHS[Number(k.slice(5)) - 1] + ' ' + k.slice(0, 4), list.length, s.t, s.b, open, `arAllTogM('${key}')`, 'm')}
      ${open ? arAllTable(list) : ''}</div>`;
  }).join('');
}
function arAllTogY(y) { if (!arAllOpenY.delete(y)) arAllOpenY.add(y); arAllRender(); }
function arAllTogM(k) { if (!arAllOpenM.delete(k)) arAllOpenM.add(k); arAllRender(); }

function arAllDays(r) {                // ' · 34 days', amber when it ran past the due date
  const d = typeof prDays === 'function' && prDays(r);
  return d ? ` <span class="ar-sub"${d.over ? ` style="color:var(--amber)" title="${d.over} day${d.over !== 1 ? 's' : ''} past terms"` : ''}>· ${d.text}</span>` : '';
}
// One customer in the search: how they pay
function arAllPays(rows) {
  const id = rows[0].client_id;
  if (!id || typeof prFor !== 'function' || rows.some(r => r.client_id !== id)) return '';
  const c = (typeof clientStore !== 'undefined' ? clientStore : []).find(x => x.id === id), p = prFor(id);
  return `<div class="ar-all-sum"><b>${arEsc(rows[0].client_name || '')}</b>${c && c.terms ? `<span>${arEsc(c.terms)}</span>` : ''}${prBadge(id)}${p ? `<span>${arEsc(prText(p))}</span>` : ''}</div>`;
}
function arAllStatus(r) {
  if (r.status === 'void') return '<span class="ar-sub">Void</span>';
  if (r.status === 'paid') return `<span class="ar-neg">Paid</span>${r.paid_date ? ` <span class="ar-sub">${arDate(r.paid_date)}</span>${arAllDays(r)}` : ''}`;
  if (r.status === 'partial') return 'Partly paid';
  if (r.status === 'unknown') return '<span class="ar-sub" title="Billed in Peachtree after the last load. Paid or open shows after the next load.">See Peachtree</span>';
  return 'Open';
}
function arAllWhere(r) {
  if (r.source === 'peachtree') return 'Peachtree';
  if (r.xero_invoice_id) return r.xero_status === 'VOIDED' ? 'Void in Xero' : 'In Xero';
  if (r.status === 'void') return 'Workspace';
  if (r.xero_push_error) return 'Not in Xero';
  return r.doc_date < '2027-01-01' ? 'Workspace (Dec)' : 'Xero tonight';
}
function arAllTable(rows) {
  return `<div class="ar-scroll"><table class="ar-table ar-all-tb">
    <colgroup><col style="width:104px"><col style="width:86px"><col><col style="width:230px"><col style="width:112px"><col style="width:112px"><col style="width:184px"><col style="width:120px"></colgroup>
    <thead><tr><th>Invoice</th><th>Date</th><th>Customer</th><th>Job / PO</th><th class="n">Total</th><th class="n">Balance</th><th>Status</th><th>Where</th></tr></thead>
    <tbody>${rows.map(r => {
      const open = arAllOpenD.has(r.doc_number), multi = /,/.test(r.job_number || ''), late = r.source === 'workspace' && !r.xero_invoice_id && r.xero_push_error && r.status !== 'void';
      return `<tr class="${open ? 'ar-all-on' : ''}"><td><button class="ar-link ar-doc" aria-expanded="${open}" onclick="arAllDetail('${arEsc(r.doc_number)}')">${arEsc(r.doc_number)}</button></td>
        <td>${arDate(r.doc_date)}</td><td>${arEsc(r.client_name || '')}</td>
        <td>${[r.job_number ? (r.project_id ? `<button class="ar-link" onclick="selectProjectById('${arEsc(r.project_id)}')">Job${multi ? 's' : ''} ${arEsc(r.job_number)}</button>` : 'Job ' + arEsc(r.job_number)) : '', r.customer_po ? 'PO ' + arEsc(r.customer_po) : ''].filter(Boolean).join(' · ')}</td>
        <td class="n">${arFmt(arC(r.total))}</td><td class="n">${r.balance != null && arC(r.balance) ? arFmt(arC(r.balance)) : ''}</td>
        <td>${arAllStatus(r)}</td><td><span class="${late ? 'ar-late' : 'ar-sub'}" title="${arEsc(late ? r.xero_push_error : '')}">${arAllWhere(r)}</span></td></tr>
        ${open ? `<tr class="ar-all-d"><td></td><td colspan="7">${arAllDet[r.doc_number] || 'Loading…'}</td></tr>` : ''}`;
    }).join('')}</tbody></table></div>`;
}
function arAllFind(doc) {
  return [...(arAllHits ? arAllHits.rows : []), ...Object.values(arAllRows).flat()].find(r => r.doc_number === doc);
}
async function arAllDetail(doc) {
  if (arAllOpenD.delete(doc)) { arAllRender(); return; }
  arAllOpenD.add(doc);
  delete arAllDet[doc];
  arAllRender();
  await arAllLoadDetail(doc);
  if (arTab === 'all' && arAllOpenD.has(doc)) arAllRender();
}
async function arAllLoadDetail(doc) {
  const r = arAllFind(doc);
  if (!r) return;
  try {
    const money = r.invoice_id || r.opening_item_id;
    const [lines, pays] = await Promise.all([
      r.invoice_id ? sb.from('invoice_lines').select('description,amount,sort_order').eq('invoice_id', r.invoice_id).order('sort_order')
        : sb.from('tasks').select('name,fixed_price,task_num,projects(name)').eq('peachtree_inv', doc).order('task_num'),
      money ? sb.from('receipt_applications').select('amount,applied_date,customer_receipts(method,reference),credit:ar_opening_items!receipt_applications_credit_item_id_fkey(doc_number)')
        .eq(r.invoice_id ? 'invoice_id' : 'opening_item_id', money).is('undone_at', null).order('applied_date') : { data: [] },
    ]);
    if (lines.error) throw lines.error;
    if (pays.error) throw pays.error;
    const L = (lines.data || []).map(x => ({ d: r.invoice_id ? x.description : x.name, a: arC(r.invoice_id ? x.amount : x.fixed_price) }));
    const sum = L.reduce((a, x) => a + x.a, 0);
    let pay = (pays.data || []).map(p => `<div>${arDate(p.applied_date)} ${p.credit ? 'Credit ' + arEsc(p.credit.doc_number) : p.customer_receipts ? (p.customer_receipts.method === 'check' ? 'Check ' : 'Wire ') + arEsc(p.customer_receipts.reference || '') : ''} <b>${arFmt(arC(p.amount))}</b></div>`).join('');
    if (!pay && r.source === 'peachtree' && r.status === 'paid') pay = r.paid_date ? `<div>${arDate(r.paid_date)} ${arEsc(r.paid_ref || '')}</div>` : '<div class="ar-sub">Closed in Peachtree</div>';
    arAllDet[doc] = `<div class="ar-all-dg"><div>${L.length ? `<table class="ar-all-lines">${L.map(x => `<tr><td>${arEsc(x.d || '')}</td><td class="n">${x.a ? arFmt(x.a) : 'No Charge'}</td></tr>`).join('')}</table>` : '<span class="ar-sub">No Workspace tasks carry this invoice number.</span>'}
      ${r.source === 'peachtree' && L.length && sum !== arC(r.total) ? `<div class="ar-sub">The tasks here add up to ${arFmt(sum)}. Peachtree billed ${arFmt(arC(r.total))}.</div>` : ''}</div>
      <div><b>Payments</b>${pay || '<div class="ar-sub">Nothing yet</div>'}${r.has_pdf && typeof invViewPdfById === 'function' ? `<div style="margin-top:8px"><button class="ar-link" onclick="invViewPdfById('${arEsc(r.invoice_id)}')">View PDF</button></div>` : ''}</div></div>`;
  } catch (e) { arAllDet[doc] = `<span class="ar-late">Could not load the details: ${arEsc(e.message || e)}</span>`; }
}

function arAllExport(year) {
  const rows = year ? arAllRows[year] : (arAllHits ? arAllHits.rows : []);
  if (!rows || !rows.length) return;
  // Text that Excel would turn into a number or a formula is kept as text
  const tx = v => { const s = String(v == null ? '' : v); return '"' + (/^[=+\-@]|^\d+$/.test(s) ? `=""${s.replace(/"/g, '""""')}""` : s.replace(/"/g, '""')) + '"'; };
  const st = { paid: 'Paid', partial: 'Partly paid', open: 'Open', void: 'Void', unknown: 'See Peachtree' };
  const out = ['Invoice,Date,Customer,Job,PO,Total,Balance,Status,Paid date,Payment,Where'].concat(rows.map(r =>
    [tx(r.doc_number), r.doc_date, tx(r.client_name), tx(r.job_number), tx(r.customer_po), Number(r.total).toFixed(2), r.balance == null ? '' : Number(r.balance).toFixed(2), st[r.status], r.paid_date || '', tx(r.paid_ref), tx(arAllWhere(r))].join(',')));
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob(['\ufeff' + out.join('\r\n')], { type: 'text/csv' }));
  a.download = `invoices-${year || arToday()}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
