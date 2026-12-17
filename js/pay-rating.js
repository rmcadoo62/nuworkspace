// ============================================================================
// pay-rating.js — how a customer pays (Dec 17, 2026)
//
//   Job → Info        Green / Yellow / Red under Payment Terms; hover for the numbers
//   Job → Invoicing   PAID date or OPEN, and how many days, on every invoice
//   Receivables → All Invoices uses prFor() for the line on top of a customer search
//
// The scale lives in SQL: client_pay_ratings() in 2026-12-17b_pay_rating.sql.
// It is a guide only. Nothing is blocked by it.
// ============================================================================

let prMap = null;            // client id -> { color, n, days, late, on_time, since }
let prTime = 0, prPending = null;

const PR_COLORS = { green: ['Green', 'var(--green)'], yellow: ['Yellow', '#e0a800'], red: ['Red', 'var(--red)'] };

function prEsc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function prStale() { prTime = 0; }                 // a payment was logged or terms changed
function prFor(clientId) { return (prMap && prMap[clientId]) || null; }

// Loads the ratings if they are over five minutes old. Keeps the old ones on a failure.
async function prLoad() {
  if (!sb || Date.now() - prTime < 300000) return;
  if (!prPending) {
    prTime = Date.now();
    prPending = (async () => {
      const m = {};
      for (let from = 0; ; from += 1000) {
        const { data, error } = await sb.rpc('client_pay_ratings').order('client_id').range(from, from + 999);
        if (error) { console.warn('[pay rating]', error.message); return; }
        (data || []).forEach(r => { m[r.client_id] = r; });
        if (!data || data.length < 1000) break;
      }
      prMap = m;
    })().catch(e => console.warn('[pay rating]', e)).finally(() => { prPending = null; });
  }
  await prPending;
}

function prLate(d) { return d > 0 ? `${d} day${d !== 1 ? 's' : ''} past terms` : d < 0 ? `${-d} day${d !== -1 ? 's' : ''} early` : 'right on terms'; }
function prText(r) { return `usually pays in ${r.days} days, ${prLate(r.late)} · ${r.on_time} of ${r.n} on time`; }
function prBadge(clientId) {
  const r = prFor(clientId);
  if (!r) return prMap ? '<span style="color:var(--muted)" title="Fewer than 3 paid invoices">No rating yet</span>' : '<span style="color:var(--muted)">—</span>';
  const [word, col] = PR_COLORS[r.color];
  return `<span style="display:inline-flex;align-items:center;gap:7px;font-weight:600;cursor:help" title="${prEsc(prText(r) + ' (invoices since ' + prDate(r.since) + ')')}"><span style="width:12px;height:12px;border-radius:50%;background:${col};flex:none"></span>${word}</span>`;
}
// Info page: shows what is known now and fills in when the ratings arrive
function prInfoField(clientId) {
  prLoad().then(() => document.querySelectorAll('[data-pay-rating]').forEach(e => { e.innerHTML = prBadge(e.dataset.payRating); }));
  return `<div class="info-field" data-key="pays">
              <div class="info-field-label">Pays</div>
              <div class="info-field-value" data-pay-rating="${prEsc(clientId)}">${prBadge(clientId)}</div>
            </div>`;
}

// ---------------------------------------------------------------------------
// Days on one invoice
// ---------------------------------------------------------------------------
function prDate(iso) { const p = String(iso || '').slice(0, 10).split('-'); return p.length === 3 ? p[1] + '/' + p[2] + '/' + p[0].slice(2) : ''; }
function prToday() {
  const d = new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}
function prGap(a, b) { return Math.round((new Date(b + 'T12:00:00') - new Date(a + 'T12:00:00')) / 86400000); }
// r: { doc_date, due_date, paid_date, status }. Paid = days it took; open = days so far.
function prDays(r) {
  if (!r.doc_date || (r.status === 'paid' && !r.paid_date)) return null;
  const end = r.status === 'paid' ? r.paid_date : prToday(), n = Math.max(prGap(r.doc_date, end), 0);
  const over = r.due_date ? Math.max(prGap(r.due_date, end), 0) : 0;
  return { n, over, text: n + ' day' + (n !== 1 ? 's' : '') };
}
function prPill(r) {
  const d = prDays(r), paid = r.status === 'paid';
  const col = paid ? (d && d.over ? 'var(--amber)' : 'var(--green)') : (d && d.over ? 'var(--red)' : 'var(--muted)');
  const txt = (paid ? 'PAID' + (r.paid_date ? ' ' + prDate(r.paid_date) : '') : r.status === 'partial' ? 'PARTLY PAID' : 'OPEN') + (d ? ' · ' + d.text : '');
  const tip = r.due_date ? 'Due ' + prDate(r.due_date) + (d && d.over ? `, ${d.over} day${d.over !== 1 ? 's' : ''} ${paid ? 'late' : 'past due'}` : '') : '';
  return `<span title="${prEsc(tip)}" style="font-size:12px;font-weight:700;padding:3px 10px;border-radius:11px;border:1px solid ${col};color:${col};white-space:nowrap">${txt}</span>`;
}
// Job Invoicing tab: <span class="pr-inv-tag" data-doc="23400"> placeholders
async function prFillJobTags(projId) {
  if (!sb || !document.querySelector('.pr-inv-tag[data-doc]')) return;
  const { data, error } = await sb.rpc('job_invoice_pay', { p_project: projId });
  if (error) { console.warn('[pay rating]', error.message); return; }
  const by = {};
  (data || []).forEach(r => { by[r.doc_number] = r; });
  document.querySelectorAll('.pr-inv-tag[data-doc]').forEach(e => { const r = by[e.dataset.doc]; if (r) e.innerHTML = prPill(r); });
}
