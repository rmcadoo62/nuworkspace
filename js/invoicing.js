// ============================================================================
// invoicing.js — Phase 3a: create & send invoices from the Billing Queue
// (Dec 14, 2026)
//
// Flow: queue "Create Invoice" on a job → one draft per PO (task PO, falling
// back to the job PO) → review screen (Invoice 1 of n) → Send (email + PDF),
// Mark as Sent (WAWF / portal), or Send test to me (nothing saved).
// Nothing is written until Send; issue_invoice() (SQL) does the save, number,
// task links and Billed status in one step. Then: PDF built with the number,
// uploaded to storage bucket 'invoices', emailed via send-client-email.
//
// December pilot: Xero push starts at invoice_settings.xero_push_from (Jan 1).
// The Peachtree # box in the queue stays alongside this until month end.
// Permission: create_invoices (Setup → Permissions → Accounting).
// ============================================================================

const INV_CO = {
  name: 'NU Laboratories, Inc.',
  street: '312 Old Allerton Rd.',
  city: 'Annandale, New Jersey 08801',
  phones: 'Voice (908) 713-9300 · Fax (908) 713-9001',
  web: 'www.nulabs.com',
};
const INV_TERMS = ['Net 15', 'Net 30', 'Net 35', 'Net 45', 'Net 60', 'C.O.D.', 'Payment in Advance'];
const INV_RED = [181, 31, 38], INV_PINK = [251, 238, 238], INV_INK = [29, 29, 36], INV_GREY = [107, 107, 120];

let invSettings = null;        // invoice_settings row
let invAcctCache = {};         // sales category -> Xero account code
let invLogo = null;            // data URL of nu-logo-wide.png (logo + NU Laboratories wordmark, 591x147)
let invDrafts = [];            // review queue for this sitting
let invIdx = 0;                // which draft is on screen
let invDone = [];              // results this sitting: {inv, method, emailError, pdfPath, id, draft}
let invDocCache = {};          // invoice id -> jsPDF doc (for Resend this session)

function invEsc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}
function invMoney(n) { return '$' + (Number(n) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
function invNum(n)   { return (Number(n) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
function invToday() {
  const d = new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}
function invLongDate(iso) {
  if (!iso) return '';
  return new Date(iso + 'T00:00:00').toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
}
// Due date from terms: "Net 45" → +45 days; C.O.D. / Payment in Advance → today.
function invDueFor(terms, fromIso) {
  const base = new Date((fromIso || invToday()) + 'T00:00:00');
  const m = String(terms || '').match(/(\d+)/);
  if (m) base.setDate(base.getDate() + parseInt(m[1], 10));
  return base.getFullYear() + '-' + String(base.getMonth() + 1).padStart(2, '0') + '-' + String(base.getDate()).padStart(2, '0');
}
// An AP "email" that is really a portal note (Coupa portal, WAWF, Exostar…)
function invIsPortalNote(s) { s = String(s || '').trim(); return !!s && !s.includes('@'); }
function invEmails(s) { return String(s || '').split(/[;,]/).map(x => x.trim()).filter(x => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(x)); }
function invFill(tpl, vals) { return String(tpl || '').replace(/\{(\w+)\}/g, (_, k) => vals[k] != null ? vals[k] : ''); }
function invCanCreate() { return typeof can === 'function' && can('create_invoices'); }

async function invLoadSettings(force) {
  if (invSettings && !force) return invSettings;
  const { data, error } = await sb.from('invoice_settings').select('*').eq('id', 1).maybeSingle();
  if (error || !data) throw new Error('Invoice settings not found' + (error ? ': ' + error.message : ''));
  invSettings = data;
  return data;
}

async function invLoadLogo() {
  if (invLogo) return invLogo;
  try {
    const r = await fetch('nu-logo-wide.png');
    const b = await r.blob();
    invLogo = await new Promise(res => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.readAsDataURL(b); });
  } catch (e) { console.warn('invoice logo', e); invLogo = ''; }
  return invLogo;
}

async function invAccountsFor(cats) {
  const need = [...new Set(cats.filter(c => c && !(c in invAcctCache)))];
  await Promise.all(need.map(async c => {
    const { data, error } = await sb.rpc('invoice_account_for', { p_category: c });
    invAcctCache[c] = error ? null : (data || null);
  }));
}

// ---------------------------------------------------------------------------
// From the queue: build one draft per PO on the job
// ---------------------------------------------------------------------------
async function invCreateForJob(projId) {
  if (!invCanCreate()) { toast('⚠ You need the Create & Send Invoices permission'); return; }
  try { await invLoadSettings(true); } catch (e) { toast('⚠ ' + e.message); return; }

  const shown = (typeof bqGroupIds !== 'undefined' && bqGroupIds[projId]) || [];
  const picked = shown.filter(id => bqSelected.has(id));
  const ids = picked.length ? picked : shown;
  const info = projectInfo[projId] || {};
  const proj = projects.find(p => p.id === projId) || {};
  const jobPo = (info.po || '').trim();
  const needPoRe = (typeof BQ_NEED_PO_RE !== 'undefined') ? BQ_NEED_PO_RE : /need(s)?\s+(an?\s+)?(updated|new)\s+po\b/i;

  let tasks = ids.map(id => taskStore.find(t => t._id === id)).filter(t => t && t.status === 'complete');
  // No Charge tasks on the job ride along at $0.00 (they print on the invoice)
  const noCharge = taskStore.filter(t => t.proj === projId && t.status === 'complete' && t.revenueType === 'nocharge' && !t.invoiceId);
  const held = tasks.filter(t => t.poNumber && needPoRe.test(t.poNumber));
  tasks = tasks.filter(t => !held.includes(t));
  if (held.length) toast(`⚠ ${held.length} task${held.length !== 1 ? 's' : ''} held — task PO says Need Updated PO`);
  if (!tasks.length) {
    if (held.length) invBlocked(projId, 'Waiting on a PO', `The task${held.length !== 1 ? 's' : ''} you picked say${held.length !== 1 ? '' : 's'} "Need Updated PO". Enter the real PO on the task, then create the invoice.`);
    else toast('⚠ Nothing to invoice on this job');
    return;
  }
  if (jobPo && needPoRe.test(jobPo) && !tasks.some(t => t.poNumber)) {
    invBlocked(projId, 'The job PO needs fixing', `The PO on this job reads "${jobPo}". Change it to just the PO number on Project Info, then create the invoice. If only some tasks are waiting on a new PO, mark it on those tasks instead.`); return;
  }

  const poOf = t => ((t.poNumber && !needPoRe.test(t.poNumber)) ? t.poNumber.trim() : jobPo);
  const byPo = {};
  tasks.forEach(t => { (byPo[poOf(t)] = byPo[poOf(t)] || []).push(t); });
  noCharge.filter(t => !(t.poNumber && needPoRe.test(t.poNumber))).forEach(t => { if (byPo[poOf(t)]) byPo[poOf(t)].push(t); });

  const client = (info.clientId && clientStore.find(c => c.id === info.clientId)) || null;
  if (!client) { invBlocked(projId, 'No client on this job', 'Pick the client on Project Info, then create the invoice.'); return; }
  await invAccountsFor(Object.values(byPo).flat().map(t => t.salesCat));

  // No Charge tasks finished on or before the last billing were already shown then
  // (Peachtree invoices aren't linked to tasks), so they start left off. Linda can add them back.
  const lastBilled = taskStore.filter(t => t.proj === projId && t.status === 'billed' && t.billedDate).map(t => String(t.billedDate).slice(0, 10)).sort().pop() || '';
  const shownBefore = t => t.revenueType === 'nocharge' && !!t.completedDate && !!lastBilled && String(t.completedDate).slice(0, 10) <= lastBilled;

  const cod = typeof jhHold === 'function' && jhHold(projId);   // Hold Reports Until Paid
  const drafts = Object.keys(byPo).sort().map(po => {
    const ts = byPo[po].slice().sort((a, b) => (a.taskNum || 0) - (b.taskNum || 0));
    return {
      projId, jobNo: proj.name || '', clientId: client.id, po,
      cod, terms: cod ? 'C.O.D.' : (client.terms || 'Net 30'),
      lastBilled,
      off: ts.filter(shownBefore).map(line), lines: ts.filter(t => !shownBefore(t)).map(line),
    };
    function line(t) { return {
        order: ts.indexOf(t), taskId: t._id, description: t.name || '', noCharge: t.revenueType === 'nocharge',
        amount: t.revenueType === 'nocharge' ? 0 : (t.fixedPrice || 0),
        accountCode: invAcctCache[t.salesCat] || null, lineType: 'task',
      }; }
  });
  invOpenReview(drafts);
}

// ---------------------------------------------------------------------------
// Review & send
// ---------------------------------------------------------------------------
function invOpenReview(drafts) {
  invDrafts = drafts; invIdx = 0; invDone = [];
  invPrepDraft(invDrafts[0]);
  invRender();
}

function invPrepDraft(d) {
  if (!d || d._prepped) return;
  const client = clientStore.find(c => c.id === d.clientId) || {};
  const ap = (client.accountingEmail || '').trim();
  d.method = invIsPortalNote(ap) ? 'sent' : 'email';
  d.to = invIsPortalNote(ap) ? '' : ap;
  d.portalNote = invIsPortalNote(ap) ? ap : '';
  const vals = { po: d.po, inv: 'INV-####', job: d.jobNo };
  d.subject = invFill(d.po ? invSettings.subject_with_po : invSettings.subject_no_po, vals);
  d.body = invSettings.body + '\n\n' + invSettings.signature;
  d._prepped = true;
}

// Under the customer name on the invoice: the address it is emailed to, not the
// mailing address (Linda, Dec 15). Portal / WAWF invoices show the name only.
function invBillTo(d) { return d.method === 'email' ? invEmails(d.to) : []; }

// Take a No Charge line off this invoice, or put it back
function invNcOff(taskId) {
  const d = invDrafts[invIdx], i = d.lines.findIndex(l => l.taskId === taskId && l.noCharge);
  if (i >= 0) { d.off.push(d.lines.splice(i, 1)[0]); d.off.sort((a, b) => a.order - b.order); invRender(); }
}
function invNcOn(taskId) {
  const d = invDrafts[invIdx];
  const add = d.off.filter(l => !taskId || l.taskId === taskId);
  d.off = d.off.filter(l => !add.includes(l));
  d.lines = d.lines.concat(add).sort((a, b) => a.order - b.order);
  invRender();
}
function invNcHtml(d) {
  if (!d.off || !d.off.length) return '';
  const link = 'background:none;border:none;padding:0;color:var(--blue);font-size:12px;cursor:pointer;font-family:inherit';
  const old = !!d.lastBilled;
  return `<details ${d.offOpen ? 'open' : ''} ontoggle="invDrafts[invIdx].offOpen=this.open" style="font-size:12.5px;color:var(--text);border:1px solid var(--border);border-radius:8px;padding:9px 12px">
    <summary style="cursor:pointer">${d.off.length} No Charge task${d.off.length !== 1 ? 's' : ''} left off this invoice${old ? ` <span style="color:var(--muted)">(this job was last billed ${invLongDate(d.lastBilled)})</span>` : ''}</summary>
    ${d.off.map(l => `<div style="display:flex;gap:10px;padding:6px 0 0"><span style="flex:1">${invEsc(l.description)}</span><button style="${link}" onclick="invNcOn('${l.taskId}')">Add</button></div>`).join('')}
    ${d.off.length > 1 ? `<div style="text-align:right;padding-top:8px"><button style="${link}" onclick="invNcOn()">Add all</button></div>` : ''}
  </details>`;
}

// Why an invoice can't be made. Stays up until closed, with a link to the job.
function invBlocked(projId, title, msg) {
  let m = document.getElementById('invBlockedModal');
  if (!m) {
    m = document.createElement('div');
    m.className = 'modal-backdrop'; m.id = 'invBlockedModal';
    m.onclick = e => { if (e.target === m) m.classList.remove('open'); };
    document.body.appendChild(m);
  }
  m.innerHTML = `<div class="modal" style="width:460px">
    <div class="modal-header"><div class="modal-title">${invEsc(title)}</div><button class="modal-close" aria-label="Close" onclick="document.getElementById('invBlockedModal').classList.remove('open')">&#x2715;</button></div>
    <div class="modal-body" style="font-size:13.5px;line-height:1.55;color:var(--text)">${invEsc(msg)}</div>
    <div class="modal-footer"><button class="btn btn-ghost" onclick="document.getElementById('invBlockedModal').classList.remove('open')">Close</button>
      <button class="btn btn-primary" onclick="document.getElementById('invBlockedModal').classList.remove('open');selectProjectById('${projId}')">Open the job</button></div></div>`;
  m.classList.add('open');
}

function invTotal(d) { return d.lines.reduce((s, l) => s + (Number(l.amount) || 0), 0); }

function invModalEl() {
  let m = document.getElementById('invModal');
  if (!m) {
    m = document.createElement('div');
    m.className = 'modal-backdrop'; m.id = 'invModal';
    m.innerHTML = `<div class="modal" id="invModalBox" style="width:min(1180px,96vw);max-height:94vh;overflow:auto;padding:0"></div>`;
    document.body.appendChild(m);
  }
  return m;
}
function invClose() {
  const m = document.getElementById('invModal');
  if (m) m.classList.remove('open');
  invDrafts = []; invIdx = 0;
  if (typeof renderBillingQueue === 'function') renderBillingQueue();
}

function invRender() {
  const m = invModalEl();
  const box = document.getElementById('invModalBox');
  const d = invDrafts[invIdx];
  if (!d) { invRenderSummary(); m.classList.add('open'); return; }
  invPrepDraft(d);
  const client = clientStore.find(c => c.id === d.clientId) || {};
  const n = invDrafts.length;
  const total = invTotal(d);
  const due = invDueFor(d.terms);
  const lb = 'font-size:10px;letter-spacing:.8px;text-transform:uppercase;color:var(--muted);font-weight:600';
  const fld = 'width:100%;box-sizing:border-box;background:var(--surface2);border:1px solid var(--border);border-radius:6px;padding:7px 9px;font-size:13px;color:var(--text);outline:none';
  const isMail = d.method === 'email';

  box.innerHTML = `
  <div style="display:flex;align-items:center;gap:12px;padding:16px 22px;border-bottom:1px solid var(--border)">
    <div style="flex:1">
      <div style="font-size:11.5px;color:#c084fc;font-weight:700">${d.cod ? 'C.O.D. ' : ''}INVOICE ${invIdx + 1} OF ${n}</div>
      <div style="font-family:'DM Serif Display',serif;font-size:22px;color:var(--text)">Job ${invEsc(d.jobNo)} · ${invEsc(client.name || '')}</div>
    </div>
    <button class="btn btn-ghost" style="font-size:12px" onclick="invClose()">Cancel${n > 1 ? ' all' : ''}</button>
    ${invIdx + 1 < n ? `<button class="btn btn-ghost" style="font-size:12px" onclick="invSkip()">Skip → ${invIdx + 2} of ${n}</button>` : ''}
  </div>
  <div style="display:flex;gap:18px;align-items:flex-start;padding:18px 22px;flex-wrap:wrap">
    <div style="flex:1 1 520px;min-width:0;display:flex;flex-direction:column;gap:16px">
      <div style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px">
        <div>
          <div style="${lb}">Bill To</div>
          <div style="font-weight:600;margin-top:6px;color:var(--text)">${invEsc(client.name || '')}</div>
          <div id="invBillTo" style="font-size:12.5px;color:var(--muted);line-height:1.5;overflow-wrap:anywhere">${invBillTo(d).map(invEsc).join('<br>')}</div>
        </div>
        <div style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px 12px">
          <div><div style="${lb}">Invoice #</div><div style="font-size:13px;color:var(--muted);margin-top:6px">Assigned at Send</div></div>
          <div><div style="${lb}">Date</div><div style="font-size:13px;margin-top:6px;color:var(--text)">${invLongDate(invToday())}</div></div>
          <div><div style="${lb}">Terms</div>
            <input list="invTermsList" style="${fld};margin-top:4px" value="${invEsc(d.terms)}" oninput="invDrafts[invIdx].terms=this.value;document.getElementById('invDue').textContent=invLongDate(invDueFor(this.value))">
            <datalist id="invTermsList">${INV_TERMS.map(t => `<option value="${t}">`).join('')}</datalist></div>
          <div><div style="${lb}">Due</div><div id="invDue" style="font-size:13px;margin-top:10px;color:var(--text)">${invLongDate(due)}</div></div>
          <div><div style="${lb}">Customer PO</div>
            <input style="${fld};margin-top:4px;font-family:'JetBrains Mono',monospace" value="${invEsc(d.po)}" oninput="invDrafts[invIdx].po=this.value"></div>
          <div><div style="${lb}">Job #</div><div style="font-size:13px;margin-top:10px;font-family:'JetBrains Mono',monospace;color:var(--text)">${invEsc(d.jobNo)}</div></div>
        </div>
      </div>
      <table style="width:100%;border-collapse:collapse;font-size:13px">
        <thead><tr style="text-align:left"><th style="${lb};padding:8px 10px;border-bottom:1px solid var(--border)">Description</th><th style="${lb};padding:8px 10px;border-bottom:1px solid var(--border);text-align:right;width:130px">Amount</th></tr></thead>
        <tbody>${d.lines.map(l => `
          <tr${l.noCharge ? ' style="background:rgba(46,125,82,0.08)"' : ''}>
            <td style="padding:9px 10px;border-bottom:1px solid var(--border);color:var(--text)">${invEsc(l.description)}${l.noCharge ? ' <span style="font-size:10.5px;font-weight:700;color:#2e9d62;margin-left:6px">NO CHARGE</span>' : ''}${l.accountCode ? '' : ' <span style="font-size:10.5px;color:var(--amber);margin-left:6px" title="No Xero account for this task\'s sales category">no account</span>'}</td>
            <td style="padding:9px 10px;border-bottom:1px solid var(--border);text-align:right;font-family:'JetBrains Mono',monospace;color:var(--text)">${invNum(l.amount)}${l.noCharge ? ` <button title="Leave off this invoice" aria-label="Leave off this invoice" style="background:none;border:none;color:var(--muted);cursor:pointer;font-size:13px;padding:0 0 0 8px" onclick="invNcOff('${l.taskId}')">&#x2715;</button>` : ''}</td>
          </tr>`).join('')}</tbody>
      </table>
      ${invNcHtml(d)}
      <div style="font-size:11.5px;color:var(--muted)">Task names and prices are fixed — fix the task to change a line.</div>
      <div style="align-self:flex-end;width:280px;display:flex;justify-content:space-between;border-top:2px solid var(--text);padding-top:8px;font-weight:700;font-size:16px;color:var(--text)"><span>Total</span><span style="font-family:'JetBrains Mono',monospace">${invMoney(total)}</span></div>
    </div>

    <div style="flex:0 1 400px;min-width:300px;background:var(--surface2);border:1px solid var(--border);border-radius:10px;padding:18px;display:flex;flex-direction:column;gap:12px">
      <div style="font-family:'DM Serif Display',serif;font-size:18px;color:var(--text)">Send</div>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px">
        <label style="border:${isMail ? '2px solid #c084fc' : '1px solid var(--border)'};border-radius:8px;padding:9px;font-size:13px;display:flex;gap:8px;align-items:center;cursor:pointer;color:var(--text)"><input type="radio" name="invMethod" ${isMail ? 'checked' : ''} onchange="invSetMethod('email')"> Email</label>
        <label style="border:${!isMail ? '2px solid #c084fc' : '1px solid var(--border)'};border-radius:8px;padding:9px;font-size:13px;display:flex;gap:8px;align-items:center;cursor:pointer;color:var(--text)"><input type="radio" name="invMethod" ${!isMail ? 'checked' : ''} onchange="invSetMethod('sent')"> Mark as Sent <span style="font-size:10.5px;color:var(--muted)">(WAWF / portal)</span></label>
      </div>
      ${d.portalNote ? `<div style="font-size:12px;color:var(--amber)">Client AP note: <b>${invEsc(d.portalNote)}</b></div>` : ''}
      ${isMail ? `
      <div><div style="${lb}">From</div><div style="font-size:12.5px;margin-top:4px;color:var(--text)">${invEsc(invSettings.from_name)} &lt;${invEsc(invSettings.from_email)}&gt;</div>
        <div style="font-size:11px;color:var(--muted)">Replies go to ${invEsc(invSettings.reply_to)}${invSettings.bcc ? ' · BCC ' + invEsc(invSettings.bcc) : ''}</div></div>
      <div><div style="${lb}">To (client AP email)</div>
        <input id="invTo" style="${fld};margin-top:4px" value="${invEsc(d.to)}" placeholder="ap@company.com; second@company.com" oninput="invDrafts[invIdx].to=this.value;document.getElementById('invBillTo').innerHTML=invBillTo(invDrafts[invIdx]).map(invEsc).join('<br>')">
        <div style="font-size:11px;color:var(--muted);margin-top:3px">${(client.accountingEmail || '').trim() && !d.portalNote ? 'From the client card.' : 'Blank on the client card — what you type here is saved to the client.'}</div></div>
      <div><div style="${lb}">Subject</div><input style="${fld};margin-top:4px" value="${invEsc(d.subject)}" oninput="invDrafts[invIdx].subject=this.value"></div>
      <div><div style="${lb}">Message</div><textarea rows="7" style="${fld};margin-top:4px;resize:vertical;line-height:1.45" oninput="invDrafts[invIdx].body=this.value">${invEsc(d.body)}</textarea></div>
      ` : `
      <div style="font-size:12.5px;color:var(--muted);line-height:1.5">No email goes out. Send gives the invoice its number and saves the PDF; you then enter that number and tick these lines in the customer's portal.</div>`}
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        <button class="btn btn-ghost" style="font-size:12px" onclick="invPreviewPdf()">&#x1F4C4; Preview PDF</button>
        <button class="btn btn-ghost" style="font-size:12px" onclick="invSendTest()" title="Emails the PDF to you only — no number used, nothing saved">&#x2709; Send test to me</button>
      </div>
      ${d.cod ? '<div style="font-size:12.5px;line-height:1.5;color:var(--text);border:1px solid var(--amber);border-radius:8px;padding:9px 11px">The procedure or report on this invoice stays on hold until it is paid. Don\'t attach it or send it yet.</div>' : ''}
      <button id="invSendBtn" class="btn" style="background:#c084fc;color:#fff;font-size:14px;font-weight:700;padding:11px" onclick="invSend()">${isMail ? 'Send Invoice' : 'Mark as Sent'}${invIdx + 1 < n ? ' &amp; Next →' : ''}</button>
      <div style="font-size:11px;color:var(--muted);line-height:1.5">On Send: the invoice gets its INV- number, the tasks turn Billed and the invoice locks. December: also enter it in Peachtree under the same number. Xero sync starts ${invLongDate(invSettings.xero_push_from)}.</div>
    </div>
  </div>`;
  m.classList.add('open');
}

function invSetMethod(v) { invDrafts[invIdx].method = v; invRender(); }
function invSkip() { invIdx++; invRender(); }

function invRenderSummary() {
  const box = document.getElementById('invModalBox');
  const rows = invDone.map(r => {
    const client = clientStore.find(c => c.id === r.draft.clientId) || {};
    const status = r.method === 'email'
      ? (r.emailError ? `<span style="color:var(--red)">Email failed: ${invEsc(r.emailError)}</span> <button class="btn btn-ghost" style="font-size:11px;padding:3px 8px" onclick="invResend('${r.id}')">Resend</button>`
                      : `<span style="color:var(--green)">Emailed to ${invEsc(r.to)}</span>`)
      : `<span style="color:var(--blue)">Marked as Sent — enter <b>${invEsc(r.inv)}</b> in the portal and tick:</span>
         <ul style="margin:4px 0 0 18px;padding:0;font-size:12px;color:var(--text)">${r.draft.lines.map(l => `<li>${invEsc(l.description)} — ${invMoney(l.amount)}</li>`).join('')}</ul>`;
    return `<div style="border:1px solid var(--border);border-radius:8px;padding:12px 14px;margin-bottom:10px">
      <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap">
        <b style="font-family:'JetBrains Mono',monospace;color:var(--text)">${invEsc(r.inv)}</b>
        <span style="color:var(--text)">Job ${invEsc(r.draft.jobNo)} · ${invEsc(client.name || '')}</span>
        <span style="flex:1"></span>
        <b style="font-family:'JetBrains Mono',monospace;color:var(--green)">${invMoney(invTotal(r.draft))}</b>
        <button class="btn btn-ghost" style="font-size:11px;padding:3px 8px" onclick="invViewPdf('${r.pdfPath || ''}','${r.id}')">View PDF</button>
        ${r.voided ? '<span style="font-size:11px;font-weight:700;color:var(--red)">VOID</span>' : (invCanVoid() ? `<button class="btn btn-ghost" style="font-size:11px;padding:3px 8px;color:var(--red)" onclick="invVoidPrompt('${r.id}','${invEsc(r.inv)}','${r.draft.projId}')">Void</button>` : '')}
      </div>
      <div style="margin-top:6px;font-size:12.5px">${status}</div>
    </div>`;
  }).join('');
  box.innerHTML = `
  <div style="display:flex;align-items:center;gap:12px;padding:16px 22px;border-bottom:1px solid var(--border)">
    <div style="flex:1;font-family:'DM Serif Display',serif;font-size:22px;color:var(--text)">${invDone.length ? 'Invoices sent' : 'Nothing sent'}</div>
    <button class="btn" style="background:#c084fc;color:#fff;font-size:12.5px" onclick="invClose()">Done</button>
  </div>
  <div style="padding:18px 22px">
    ${rows || '<div style="color:var(--muted)">No invoices were sent. The tasks are still in the queue.</div>'}
    ${invDone.length ? '<div style="font-size:12px;color:var(--amber);margin-top:6px">December pilot: enter each of these in Peachtree under the same INV- number.</div>' : ''}
  </div>`;
}

// ---------------------------------------------------------------------------
// PDF
// ---------------------------------------------------------------------------
async function invBuildPdf(d, invNo, opts) {
  opts = opts || {};
  if (!window.jspdf || !window.jspdf.jsPDF) throw new Error('PDF library not loaded');
  const { jsPDF } = window.jspdf;
  const doc = new jsPDF({ unit: 'pt', format: 'letter' });
  const W = doc.internal.pageSize.getWidth(), H = doc.internal.pageSize.getHeight();
  const L = 44, R = W - 44;
  const client = clientStore.find(c => c.id === d.clientId) || {};
  const today = opts.date || invToday();
  const due = opts.due || invDueFor(d.terms, today);
  const total = invTotal(d);
  const logo = await invLoadLogo();

  // Header — company
  let y = 44;
  // Wordmark image (logo + "NU Laboratories" in the letterhead font); legal name on the first address line
  if (logo) { try { doc.addImage(logo, 'PNG', L - 2, y - 6, 200, 200 * 147 / 591); } catch (e) { console.warn('logo', e); } }
  else { doc.setFont('helvetica', 'bold'); doc.setFontSize(15); doc.setTextColor(...INV_INK); doc.text(INV_CO.name, L, y + 16); }
  doc.setFont('helvetica', 'bold'); doc.setFontSize(9); doc.setTextColor(...INV_INK);
  doc.text(INV_CO.name, L, y + 54);
  doc.setFont('helvetica', 'normal'); doc.setTextColor(85, 85, 95);
  [INV_CO.street, INV_CO.city, INV_CO.phones, INV_CO.web].forEach((s, i) => doc.text(s, L, y + 66 + i * 12));

  // Header — INVOICE + details
  doc.setFont('helvetica', 'bold'); doc.setFontSize(22); doc.setTextColor(...INV_RED);
  doc.text(opts.test ? 'TEST INVOICE' : 'INVOICE', R, y + 16, { align: 'right' });
  const det = [
    ['Invoice #', invNo],
    ['Date', invLongDate(today)],
    ['Due', invLongDate(due)],
    ['Job #', d.jobNo],
  ];
  if (d.po) det.push(['Customer PO #', d.po]);
  if (client.peachtreeCustomerId) det.push(['Customer ID', client.peachtreeCustomerId]);
  doc.setFontSize(9.5);
  det.forEach(([k, v], i) => {
    const yy = y + 36 + i * 14;
    doc.setFont('helvetica', 'normal'); doc.setTextColor(...INV_GREY); doc.text(k, R - 120, yy, { align: 'right' });
    doc.setFont('helvetica', 'bold'); doc.setTextColor(...INV_INK); doc.text(String(v || ''), R - 110, yy);
  });
  y = Math.max(y + 66 + 4 * 12, y + 36 + det.length * 14) + 10;
  doc.setDrawColor(227, 227, 232); doc.setLineWidth(0.8); doc.line(L, y, R, y);

  // Bill To + Amount Due
  y += 22;
  doc.setFont('helvetica', 'bold'); doc.setFontSize(8); doc.setTextColor(...INV_RED); doc.text('BILL TO', L, y);
  doc.setFontSize(12); doc.setTextColor(...INV_INK);
  const nameLines = doc.splitTextToSize(client.name || '', 260);
  doc.text(nameLines, L, y + 16);
  doc.setFont('helvetica', 'normal'); doc.setFontSize(9.5); doc.setTextColor(85, 85, 95);
  const addr = invBillTo(d).flatMap(s => doc.splitTextToSize(s, 260));
  addr.forEach((s, i) => doc.text(s, L, y + 16 + nameLines.length * 14 + i * 12));

  const bx = R - 200, bw = 200, bh = 64;
  doc.setFillColor(...INV_PINK); doc.roundedRect(bx, y - 12, bw, bh, 6, 6, 'F');
  doc.setFont('helvetica', 'bold'); doc.setFontSize(8); doc.setTextColor(...INV_RED); doc.text('AMOUNT DUE', bx + 14, y + 4);
  doc.setFontSize(19); doc.setTextColor(...INV_INK); doc.text(invMoney(total), bx + 14, y + 26);
  doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5); doc.setTextColor(...INV_GREY);
  doc.text(`${d.terms || ''} · by ${invLongDate(due)}`, bx + 14, y + 42);

  y += Math.max(70, 16 + nameLines.length * 14 + addr.length * 12 + 18);
  doc.setFontSize(9.5); doc.setTextColor(51, 51, 60);
  doc.text(`Professional services for NU Labs Job ${d.jobNo}${d.po ? ' (PO ' + d.po + ')' : ''}.`, L, y);

  // Lines
  doc.autoTable({
    startY: y + 12, margin: { left: L, right: W - R },
    head: [['Description', 'Amount']],
    body: d.lines.map(l => [l.description + (l.noCharge ? '\nNo charge' : ''), invMoney(l.amount)]),
    theme: 'plain',
    styles: { font: 'helvetica', fontSize: 9.5, textColor: INV_INK, cellPadding: { top: 7, bottom: 7, left: 8, right: 8 }, lineColor: [236, 236, 240], lineWidth: { bottom: 0.6 } },
    headStyles: { fillColor: INV_PINK, fontStyle: 'bold', fontSize: 9 },
    columnStyles: { 1: { halign: 'right', cellWidth: 110 } },
    didParseCell: data => { if (data.section === 'head' && data.column.index === 1) data.cell.styles.halign = 'right'; },
  });
  y = doc.lastAutoTable.finalY + 18;
  if (y > H - 140) { doc.addPage(); y = 60; }
  doc.setFont('helvetica', 'normal'); doc.setFontSize(9.5); doc.setTextColor(...INV_GREY);
  doc.text('Subtotal', R - 190, y); doc.text(invMoney(total), R, y, { align: 'right' });
  doc.setDrawColor(...INV_INK); doc.setLineWidth(1.4); doc.line(R - 190, y + 8, R, y + 8);
  doc.setFont('helvetica', 'bold'); doc.setFontSize(12); doc.setTextColor(...INV_INK);
  doc.text('Total', R - 190, y + 26); doc.text(invMoney(total), R, y + 26, { align: 'right' });

  // Footer on every page
  const foot = invFill(invSettings.footer, { due: invLongDate(due), inv: invNo, po: d.po, job: d.jobNo });
  const pages = doc.internal.getNumberOfPages();
  for (let p = 1; p <= pages; p++) {
    doc.setPage(p);
    doc.setDrawColor(227, 227, 232); doc.setLineWidth(0.8); doc.line(L, H - 64, R, H - 64);
    doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5); doc.setTextColor(85, 85, 95);
    doc.text(doc.splitTextToSize(foot, R - L - 70), L, H - 48);
    doc.text(`Page ${p} of ${pages}`, R, H - 48, { align: 'right' });
    if (opts.test || opts.preview) {
      doc.setFont('helvetica', 'bold'); doc.setFontSize(54); doc.setTextColor(240, 200, 200);
      doc.text(opts.test ? 'TEST — NOT AN INVOICE' : 'PREVIEW', W / 2, H / 2, { align: 'center', angle: 35 });
    }
  }
  return doc;
}

async function invPreviewPdf() {
  const d = invDrafts[invIdx];
  try {
    const doc = await invBuildPdf(d, 'INV-####', { preview: true });
    invShowPdf(doc, 'Preview — Job ' + d.jobNo, 'Preview ' + invPdfName('INV', d));
  } catch (e) { toast('⚠ ' + e.message); }
}

function invPdfBase64(doc) { return doc.output('datauristring').split(',')[1]; }
function invPdfName(invNo, d) {
  const client = clientStore.find(c => c.id === d.clientId) || {};
  return `${invNo} ${String(client.name || '').replace(/[^A-Za-z0-9 ._-]/g, '').trim()}.pdf`.replace(/\s+/g, ' ');
}

async function invEmail(d, doc, invNo, toList, subject, body) {
  const { data, error } = await sb.functions.invoke('send-client-email', {
    body: {
      to: toList,
      bcc: invSettings.bcc ? invEmails(invSettings.bcc) : undefined,
      subject, body,
      fromName: invSettings.from_name, fromEmail: invSettings.from_email, replyToEmail: invSettings.reply_to,
      attachments: [{ filename: invPdfName(invNo, d), content: invPdfBase64(doc) }],
    },
  });
  if (error) {
    let msg = error.message || 'send failed';
    try { const j = await error.context.json(); if (j && j.error) msg = j.error; } catch (_) {}
    throw new Error(msg);
  }
  if (data && data.error) throw new Error(data.error);
  return data;
}

// Test: PDF watermarked, emailed to the person signed in. No number, nothing saved.
async function invSendTest() {
  const d = invDrafts[invIdx];
  const me = (typeof currentEmployee !== 'undefined' && currentEmployee && currentEmployee.email) || (currentUser && currentUser.email) || '';
  if (!me) { toast('⚠ No email address for you'); return; }
  try {
    const doc = await invBuildPdf(d, 'TEST', { test: true });
    const subj = '[TEST] ' + invFill(d.subject, {}).replace('INV-####', 'TEST');
    await sb.functions.invoke('send-client-email', {
      body: { to: [me], subject: subj, body: '(Test — this went only to you. Would have gone to: ' + (d.to || '—') + ')\n\n' + d.body,
              fromName: invSettings.from_name, fromEmail: invSettings.from_email, replyToEmail: invSettings.reply_to,
              attachments: [{ filename: 'TEST ' + invPdfName('INV', d), content: invPdfBase64(doc) }] },
    }).then(r => { if (r.error) throw r.error; if (r.data && r.data.error) throw new Error(r.data.error); });
    toast('✓ Test sent to ' + me);
  } catch (e) { toast('⚠ Test failed: ' + (e.message || e)); }
}

// ---------------------------------------------------------------------------
// Send / Mark as Sent
// ---------------------------------------------------------------------------
async function invSend() {
  const d = invDrafts[invIdx];
  const btn = document.getElementById('invSendBtn');
  const client = clientStore.find(c => c.id === d.clientId) || {};
  const isMail = d.method === 'email';
  let toList = [];
  if (isMail) {
    toList = invEmails(d.to);
    if (!toList.length) { toast('⚠ Type the customer\'s AP email address'); document.getElementById('invTo')?.focus(); return; }
  }
  if (!invTotal(d) && !confirm('This invoice totals $0.00. Send it anyway?')) return;
  if (btn) { btn.disabled = true; btn.textContent = 'Sending…'; }

  // Blank AP email on the client → save what was typed
  if (isMail && !(client.accountingEmail || '').trim()) {
    const val = toList.join('; ');
    const { error } = await sb.from('clients').update({ accounting_email: val }).eq('id', client.id);
    if (!error) client.accountingEmail = val;
  }

  const method = isMail ? 'email' : (/wawf/i.test(d.portalNote || '') ? 'wawf' : 'portal');
  const payload = {
    project_id: d.projId, client_id: d.clientId, customer_po: d.po || null, terms: d.terms,
    due_date: invDueFor(d.terms), sent_method: method,
    sent_to: isMail ? toList.join('; ') : (d.portalNote || null),
    email_subject: isMail ? d.subject : null,
    lines: d.lines.map(l => ({ task_id: l.taskId, description: l.description, amount: l.amount, account_code: l.accountCode, line_type: l.lineType })),
  };

  // 1. Save + number + Billed (all or nothing)
  const { data: res, error } = await sb.rpc('issue_invoice', { p: payload });
  if (error || !res) {
    toast('⚠ Not sent: ' + ((error && error.message) || 'unknown error'));
    if (btn) { btn.disabled = false; btn.textContent = isMail ? 'Send Invoice' : 'Mark as Sent'; }
    return;
  }
  const invNo = res.invoice_number;
  if (typeof jhStale === 'function') jhStale();

  // Local task store: Billed, linked; Peachtree field carries the same number for the December pilot
  d.lines.forEach(l => {
    const t = taskStore.find(x => x._id === l.taskId);
    if (t) { t.status = 'billed'; t.invoiceId = res.id; t.billedDate = res.invoice_date; if (!t.completedDate) t.completedDate = res.invoice_date; t.peachtreeInv = invNo; }
    bqSelected.delete(l.taskId);
  });
  await sb.from('tasks').update({ peachtree_inv: invNo }).in('id', d.lines.map(l => l.taskId));
  if (typeof computeAndApplyJobStatus === 'function') { try { await computeAndApplyJobStatus(d.projId); } catch (e) { console.warn(e); } }

  // 2. PDF with the real number → storage
  const result = { id: res.id, inv: invNo, method, draft: d, to: toList.join('; '), pdfPath: null, emailError: null };
  let doc = null;
  try {
    doc = await invBuildPdf(d, invNo, { date: res.invoice_date, due: res.due_date });
    invDocCache[res.id] = doc;
    const path = `${String(res.invoice_date).slice(0, 4)}/${invNo}.pdf`;
    const up = await sb.storage.from('invoices').upload(path, doc.output('blob'), { contentType: 'application/pdf', upsert: false });
    if (up.error) console.warn('invoice pdf upload', up.error); else result.pdfPath = path;
  } catch (e) { console.error('invoice pdf', e); }

  // 3. Email
  const upd = { pdf_path: result.pdfPath };
  if (isMail) {
    const subject = invFill(d.subject.replace('INV-####', invNo), { inv: invNo, po: d.po, job: d.jobNo });
    try {
      if (!doc) throw new Error('PDF could not be built');
      await invEmail(d, doc, invNo, toList, subject, d.body);
      upd.emailed_at = new Date().toISOString(); upd.email_error = null; upd.email_subject = subject;
    } catch (e) { result.emailError = e.message || String(e); upd.email_error = result.emailError; }
  }
  await sb.from('invoices').update(upd).eq('id', res.id);

  invDone.push(result);
  toast(result.emailError ? `⚠ ${invNo} saved, but the email failed` : `✓ ${invNo} ${isMail ? 'sent' : 'marked as sent'}`);
  invIdx++;
  invRender();
  if (typeof renderDashboard === 'function') renderDashboard();
}

async function invResend(invoiceId) {
  const r = invDone.find(x => x.id === invoiceId);
  if (!r) return;
  let doc = invDocCache[invoiceId];
  try {
    if (!doc) doc = await invBuildPdf(r.draft, r.inv);
    const subject = invFill(r.draft.subject.replace('INV-####', r.inv), { inv: r.inv, po: r.draft.po, job: r.draft.jobNo });
    await invEmail(r.draft, doc, r.inv, invEmails(r.to), subject, r.draft.body);
    r.emailError = null;
    await sb.from('invoices').update({ emailed_at: new Date().toISOString(), email_error: null }).eq('id', invoiceId);
    toast('✓ ' + r.inv + ' emailed');
  } catch (e) { r.emailError = e.message || String(e); toast('⚠ Still failing: ' + r.emailError); }
  invRenderSummary();
}

async function invViewPdf(path, invoiceId) {
  const r = invDone.find(x => x.id === invoiceId);
  if (invoiceId && invDocCache[invoiceId]) { invShowPdf(invDocCache[invoiceId], r ? r.inv : 'Invoice', r ? invPdfName(r.inv, r.draft) : 'invoice.pdf'); return; }
  if (!path) { toast('⚠ No PDF saved for this invoice'); return; }
  if (typeof openPdfViewer === 'function') {
    openPdfViewer({ bucket: 'invoices', path, filename: path.split('/').pop(), title: path.split('/').pop().replace(/\.pdf$/, '') });
  }
}

// In-page PDF viewer for a jsPDF doc (no pop-up — browsers block window.open after an await).
function invShowPdf(doc, title, filename) {
  const url = URL.createObjectURL(doc.output('blob'));
  let v = document.getElementById('invPdfView');
  if (!v) {
    v = document.createElement('div');
    v.id = 'invPdfView';
    v.style.cssText = 'position:fixed;inset:0;z-index:1100;background:rgba(0,0,0,0.75);display:flex;flex-direction:column;padding:18px 4vw';
    document.body.appendChild(v);
  }
  v.innerHTML = `
    <div style="display:flex;align-items:center;gap:10px;margin-bottom:10px">
      <div style="flex:1;color:#fff;font-weight:600;font-size:15px">${invEsc(title)}</div>
      <a class="btn btn-ghost" style="font-size:12px;color:#fff;border-color:rgba(255,255,255,0.4);text-decoration:none" href="${url}" download="${invEsc(filename)}">&#x2B07; Download</a>
      <button class="btn" style="font-size:12px" onclick="invClosePdf()">&#x2715; Close</button>
    </div>
    <iframe src="${url}" title="${invEsc(title)}" style="flex:1;width:100%;border:none;border-radius:8px;background:#fff"></iframe>`;
  v.dataset.url = url;
  v.style.display = 'flex';
}
function invClosePdf() {
  const v = document.getElementById('invPdfView');
  if (!v) return;
  if (v.dataset.url) URL.revokeObjectURL(v.dataset.url);
  v.innerHTML = ''; v.style.display = 'none';
}


// ---------------------------------------------------------------------------
// Void (Dec 14): needs void_invoices. Unpaid, not yet in Xero. Tasks go back to
// Complete (back in the queue); the number stays used. December: also void the
// same INV- number in Peachtree.
// ---------------------------------------------------------------------------
function invCanVoid() { return typeof can === 'function' && can('void_invoices'); }

function invVoidPrompt(invoiceId, invNo, projId) {
  if (!invCanVoid()) { toast('⚠ You need the Undo / Void Invoices permission'); return; }
  let m = document.getElementById('invVoidModal');
  if (!m) {
    m = document.createElement('div');
    m.className = 'modal-backdrop'; m.id = 'invVoidModal'; m.style.zIndex = '1050';
    m.onclick = e => { if (e.target === m) m.classList.remove('open'); };
    document.body.appendChild(m);
  }
  m.innerHTML = `<div class="modal" style="width:480px">
    <div class="modal-header"><div class="modal-title" style="color:var(--red)">&#x26D4; Void ${invEsc(invNo)}?</div>
      <button class="modal-close" onclick="document.getElementById('invVoidModal').classList.remove('open')">&#x2715;</button></div>
    <div class="modal-body">
      <div style="font-size:13px;color:var(--text);line-height:1.5;margin-bottom:10px">The invoice is cancelled and its tasks go back to Complete in the Billing Queue. The number ${invEsc(invNo)} stays used — it is not reused.</div>
      <div style="font-size:12.5px;color:var(--amber);margin-bottom:12px">December: also void or delete ${invEsc(invNo)} in Peachtree. If the customer already has it, let them know.</div>
      <label style="font-size:11px;font-weight:600;letter-spacing:.6px;text-transform:uppercase;color:var(--muted)">Reason</label>
      <textarea id="invVoidReason" rows="3" style="width:100%;box-sizing:border-box;margin-top:4px;background:var(--surface2);border:1px solid var(--border);border-radius:6px;padding:8px;font-size:13px;color:var(--text);resize:vertical" placeholder="e.g. wrong PO — reissuing"></textarea>
    </div>
    <div class="modal-footer">
      <button class="btn btn-ghost" onclick="document.getElementById('invVoidModal').classList.remove('open')">Keep it</button>
      <button class="btn" id="invVoidBtn" style="background:var(--red);border-color:var(--red);color:#fff" onclick="invDoVoid('${invoiceId}','${projId || ''}')">Void Invoice</button>
    </div></div>`;
  m.classList.add('open');
  setTimeout(() => document.getElementById('invVoidReason')?.focus(), 50);
}

async function invDoVoid(invoiceId, projId) {
  const reason = (document.getElementById('invVoidReason')?.value || '').trim();
  if (!reason) { toast('⚠ Give a reason for the void'); return; }
  const btn = document.getElementById('invVoidBtn');
  if (btn) { btn.disabled = true; btn.textContent = 'Voiding…'; }
  // In Xero already? Void it there first (the function checks month + payments).
  const { data: row } = await sb.from('invoices').select('xero_invoice_id, xero_status').eq('id', invoiceId).maybeSingle();
  if (row && row.xero_invoice_id && row.xero_status !== 'VOIDED') {
    const xr = await sb.functions.invoke('xero', { body: { action: 'void_invoice_xero', invoiceId } });
    let xerr = xr.error ? (xr.error.message || 'Xero void failed') : (xr.data && xr.data.error);
    if (xr.error) { try { const j = await xr.error.context.json(); if (j && j.error) xerr = j.error; } catch (_) {} }
    if (xerr) {
      toast('⚠ ' + xerr);
      if (btn) { btn.disabled = false; btn.textContent = 'Void Invoice'; }
      return;
    }
  }
  const { data, error } = await sb.rpc('void_invoice', { p_id: invoiceId, p_reason: reason });
  if (error || !data) {
    toast('⚠ ' + ((error && error.message) || 'Void failed'));
    if (btn) { btn.disabled = false; btn.textContent = 'Void Invoice'; }
    return;
  }
  document.getElementById('invVoidModal')?.classList.remove('open');
  if (typeof jhStale === 'function') jhStale();
  taskStore.filter(t => t.invoiceId === invoiceId).forEach(t => {
    t.invoiceId = null; t.status = 'complete'; t.billedDate = '';
    if (t.peachtreeInv === data.invoice_number) t.peachtreeInv = '';
  });
  const pid = projId || data.project_id;
  if (typeof computeAndApplyJobStatus === 'function') { try { await computeAndApplyJobStatus(pid); } catch (e) { console.warn(e); } }
  const r = invDone.find(x => x.id === invoiceId);
  if (r) { r.voided = true; invRenderSummary(); }
  toast(`✓ ${data.invoice_number} voided — ${data.tasks} task${data.tasks !== 1 ? 's' : ''} back in the queue. Void it in Peachtree too.`);
  if (typeof renderInvoicingPanel === 'function' && document.getElementById('sub-invoicing')) { try { renderInvoicingPanel(pid); } catch (e) {} }
  if (typeof renderBillingQueue === 'function') renderBillingQueue();
}

// View PDF from the job's Invoicing tab (looks up the stored path)
async function invViewPdfById(invoiceId) {
  if (invDocCache[invoiceId]) { const r = invDone.find(x => x.id === invoiceId); invShowPdf(invDocCache[invoiceId], r ? r.inv : 'Invoice', r ? invPdfName(r.inv, r.draft) : 'invoice.pdf'); return; }
  const { data, error } = await sb.from('invoices').select('pdf_path, invoice_number').eq('id', invoiceId).maybeSingle();
  if (error || !data || !data.pdf_path) { toast('⚠ No PDF saved for this invoice'); return; }
  if (typeof openPdfViewer === 'function') openPdfViewer({ bucket: 'invoices', path: data.pdf_path, filename: data.invoice_number + '.pdf', title: data.invoice_number });
}


// ---------------------------------------------------------------------------
// Xero status (3b): Billing Queue banner for invoices that didn't reach Xero,
// and In Xero / Not in Xero tags on the job's Invoicing tab.
// ---------------------------------------------------------------------------
async function invLoadXeroBanner() {
  const el = document.getElementById('invXeroBanner');
  if (!el || !sb) return;
  const { data } = await sb.from('invoices').select('id, invoice_number, xero_push_error')
    .eq('status', 'sent').is('xero_invoice_id', null).not('xero_push_error', 'is', null).order('invoice_number');
  if (!data || !data.length) { el.innerHTML = ''; return; }
  el.innerHTML = `<div style="border:1px solid rgba(208,64,64,0.4);background:rgba(208,64,64,0.08);border-radius:8px;padding:10px 14px;margin-bottom:14px">
    <div style="display:flex;align-items:center;gap:10px">
      <b style="color:var(--red);flex:1">&#x26A0; ${data.length} invoice${data.length !== 1 ? 's' : ''} not in Xero</b>
      ${invCanCreate() ? `<button class="btn" id="invPushNowBtn" style="background:var(--red);color:#fff;font-size:11.5px;padding:5px 12px" onclick="invPushNow()">Push now</button>` : ''}
    </div>
    <ul style="margin:6px 0 0 18px;padding:0;font-size:12px;color:var(--text)">${data.map(r => `<li><b style="font-family:'JetBrains Mono',monospace">${invEsc(r.invoice_number)}</b> — ${invEsc(r.xero_push_error)}</li>`).join('')}</ul>
  </div>`;
}

async function invPushNow() {
  const btn = document.getElementById('invPushNowBtn');
  if (btn) { btn.disabled = true; btn.textContent = 'Pushing…'; }
  const r = await sb.functions.invoke('xero', { body: { action: 'push_invoices' } });
  let err = r.error ? (r.error.message || 'Push failed') : (r.data && r.data.error);
  if (r.error) { try { const j = await r.error.context.json(); if (j && j.error) err = j.error; } catch (_) {} }
  if (err) toast('⚠ ' + err);
  else {
    const s = (r.data && r.data.summary) || {};
    toast(`Xero: ${(s.pushed || 0) + (s.linked || 0)} in, ${s.failed || 0} still failing`);
  }
  invLoadXeroBanner();
}

// Job Invoicing tab: <span class="ws-xero-tag" data-inv="<invoice id>"> placeholders
async function invFillXeroTags() {
  const tags = [...document.querySelectorAll('.ws-xero-tag[data-inv]')];
  if (!tags.length || !sb) return;
  const ids = [...new Set(tags.map(t => t.dataset.inv))];
  const { data } = await sb.from('invoices').select('id, invoice_date, xero_invoice_id, xero_status, xero_push_error, paid_at, total, amount_due').in('id', ids);
  const pushFrom = (invSettings && invSettings.xero_push_from) || '2027-01-01';
  const pill = (txt, col, title) => `<span title="${invEsc(title || '')}" style="font-size:10px;font-weight:700;padding:2px 8px;border-radius:10px;border:1px solid ${col};color:${col}">${txt}</span>`;
  (data || []).forEach(r => {
    // Paid in Receivables (Dec 15)
    const paid = r.paid_at ? pill('PAID ' + r.paid_at.slice(5, 7) + '/' + r.paid_at.slice(8, 10) + '/' + r.paid_at.slice(2, 4), 'var(--green)') + ' '
      : (r.xero_status !== 'VOIDED' && r.amount_due != null && Number(r.amount_due) < Number(r.total)) ? pill('PARTLY PAID', 'var(--amber)', invMoney(r.amount_due) + ' still due') + ' ' : '';
    const html = paid + (r.xero_invoice_id
      ? pill(r.xero_status === 'VOIDED' ? 'VOID IN XERO' : 'IN XERO', 'var(--green)')
      : r.xero_push_error ? pill('NOT IN XERO', 'var(--red)', r.xero_push_error)
      : (r.invoice_date < pushFrom ? pill('PEACHTREE (DEC)', 'var(--muted)', 'December invoice — goes to Xero with the open-AR import if unpaid at Dec 31')
                                   : pill('XERO TONIGHT', 'var(--amber)', 'Goes to Xero in tonight\'s push')));
    tags.filter(t => t.dataset.inv === r.id).forEach(t => { t.innerHTML = html; });
  });
}
