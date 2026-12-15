
// ===== REPORTS PANEL =====
// ===== REPORTS PANEL =====

// ===== BILLING QUEUE REPORT =====
// ===== BILLING QUEUE REPORT =====
let bqSelected = new Set();

// Reports & Procedures subsection sort: 'age' (oldest owed first) or 'project' (A–Z).
let rpSort = 'age';
function rpToggleSort() {
  rpSort = (rpSort === 'age') ? 'project' : 'age';
  if (typeof renderInProgressReport === 'function') renderInProgressReport();
}

// Reports & Procedures status filter: 'all' or 'active' (New + In Progress only,
// hiding on-hold / acct-hold items that are parked waiting on something).
let rpFilter = 'all';
function rpToggleFilter() {
  rpFilter = (rpFilter === 'all') ? 'active' : 'all';
  if (typeof renderInProgressReport === 'function') renderInProgressReport();
}

// Billing Queue — grouped by job (Dec 13, 2026).
// Completed tasks are grouped under their job. The job checkbox selects all its
// tasks; individual tasks can be unchecked. Typing the Peachtree invoice # in the
// job header and pressing Enter (or Bill) IS the billing step: the checked tasks
// on that job get the Peachtree # and turn Billed. Nothing checked on the job =
// bill all its tasks (after a confirm). Undo stays on the job's Invoicing tab.
let bqInvDraft = {};   // projId -> Peachtree # typed but not yet applied
let bqGroupIds = {};   // projId -> task ids shown in the queue for that job (last render)

const BQ_NEED_PO_RE = /need(s)?\s+(an?\s+)?(updated|new)\s+po\b/i;

function bqEsc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}

async function renderBillingQueue() {
  const el = document.getElementById('tab-billing');
  if (!el) return;

  await jhLoad();   // unpaid invoices on held jobs (job-holds.js)

  // Refresh revenue_type from DB for complete tasks
  if (sb) {
    const { data: rtRows } = await sb.from('tasks').select('id, revenue_type').eq('status', 'complete');
    if (rtRows) rtRows.forEach(r => {
      const t = taskStore.find(x => x._id === r.id);
      if (t) t.revenueType = r.revenue_type || 'fixed';
    });
  }

  const fmt$ = n => '$' + (n||0).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});
  const fmtD = t => t.completedDate ? new Date(t.completedDate+'T00:00:00').toLocaleDateString('en-US',{month:'short',day:'numeric'}) : (t.due||'—');

  // Complete tasks from non-closed projects only
  const closedProjIds = new Set(projects.filter(p => (projectInfo[p.id]||{}).status === 'closed').map(p => p.id));
  const doneTasks = taskStore.filter(t => t.status === 'complete' && !closedProjIds.has(t.proj) && t.revenueType !== 'nocharge');

  // Group by job
  const groupMap = {};
  doneTasks.forEach(t => {
    if (!groupMap[t.proj]) {
      const proj = projects.find(p => p.id === t.proj) || {};
      const info = projectInfo[t.proj] || {};
      const client = (info.clientId && typeof clientStore !== 'undefined' && clientStore.find(c => c.id === info.clientId)) || null;
      // Job-level hold = the job's Need Updated PO flag only. A task can carry its own PO
      // (tasks.po_number, e.g. "NEED UPDATED PO" on an added task) — shown on that task's row.
      groupMap[t.proj] = { projId: t.proj, projName: proj.name || '—', clientName: (client && client.name) || info.client || '—',
        po: info.po || '', needPo: !!info.needUpdatedPo, tasks: [] };
    }
    groupMap[t.proj].tasks.push(t);
  });
  const allGroups = Object.values(groupMap).sort((a,b) => (a.projName||'').localeCompare(b.projName||'', undefined, {numeric:true}));
  // The job's buttons decide what can be billed (job-holds.js). g.tasks = billable now; g.b.held = shown greyed.
  allGroups.forEach(g => {
    g.b = jhBill(g.projId, g.tasks);
    g.cod = jhHold(g.projId);
    g.tasks = g.b.ready.sort((a,b) => (a.taskNum||0) - (b.taskNum||0));
  });
  const groups  = allGroups.filter(g => g.tasks.length);
  const waiting = allGroups.filter(g => !g.tasks.length);
  const tasks   = groups.flatMap(g => g.tasks);
  const waitVal = allGroups.reduce((s,g) => s + g.b.held.reduce((x,h) => x + (h.t.fixedPrice||0), 0), 0);

  // Drop selections for tasks no longer in the queue
  const shown = new Set(tasks.map(t => t._id));
  [...bqSelected].forEach(id => { if (!shown.has(id)) bqSelected.delete(id); });
  bqGroupIds = {};
  groups.forEach(g => { bqGroupIds[g.projId] = g.tasks.map(t => t._id); });

  const totalVal = tasks.reduce((s,t) => s + (t.fixedPrice||0), 0);
  const selTasks = tasks.filter(t => bqSelected.has(t._id));
  const selVal   = selTasks.reduce((s,t) => s + (t.fixedPrice||0), 0);
  const selJobs  = new Set(selTasks.map(t => t.proj)).size;

  const groupHtml = g => {
    const ids = g.tasks.map(t => t._id);
    const nSel = ids.filter(id => bqSelected.has(id)).length;
    const all = nSel === ids.length, partial = nSel > 0 && !all;
    const jobVal = g.tasks.reduce((s,t) => s + (t.fixedPrice||0), 0);
    const pickVal = g.tasks.filter(t => bqSelected.has(t._id)).reduce((s,t) => s + (t.fixedPrice||0), 0);
    const note = nSel ? `${nSel} of ${ids.length} selected` : `${ids.length} task${ids.length!==1?'s':''}`;
    return `
    <div style="border:1px solid var(--border);border-radius:10px;overflow:hidden;margin-bottom:12px">
      <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap;padding:10px 14px;background:${nSel?'rgba(192,132,252,0.08)':'var(--surface2)'}">
        <input type="checkbox" class="bq-cb" ${all?'checked':''} ${partial?'data-bq-partial="1"':''} onchange="bqToggleJob('${g.projId}')" title="Select all tasks on this job">
        <a href="#" class="bq-proj-badge" style="font-size:12px;padding:3px 9px;text-decoration:none;color:var(--blue);cursor:pointer" onclick="event.preventDefault();selectProjectById('${g.projId}')" title="Open job ${bqEsc(g.projName)}">${bqEsc(g.projName)} &#x2197;</a>
        <span style="font-weight:600;font-size:13.5px">${bqEsc(g.clientName)}</span>
        ${g.po ? `<span style="font-size:11.5px;color:var(--muted)">PO ${bqEsc(g.po)}</span>` : ''}
        ${g.cod ? '<span class="jh-tag amber" title="Procedures and reports are not sent until they are paid for">Hold Until Paid</span>' : ''}
        ${g.needPo ? `<span style="font-size:11px;font-weight:700;color:var(--red);background:rgba(208,64,64,0.10);border:1px solid rgba(208,64,64,0.35);border-radius:12px;padding:2px 9px" title="This job needs an updated PO">&#x26A0; Need Updated PO</span>` : ''}
        <span style="flex:1"></span>
        <span style="font-size:11.5px;color:var(--muted)">${note}</span>
        <span style="font-family:'JetBrains Mono',monospace;font-size:12.5px;font-weight:700;color:var(--green);min-width:92px;text-align:right">${fmt$(nSel ? pickVal : jobVal)}</span>
        <input type="text" id="bqInv_${g.projId}" value="${bqEsc(bqInvDraft[g.projId]||'')}" placeholder="Peachtree INV #"
          style="width:118px;background:rgba(251,191,36,0.08);border:1px solid #f59e0b;border-radius:5px;padding:5px 8px;font-size:11.5px;font-family:'JetBrains Mono',monospace;color:var(--text);outline:none"
          oninput="bqInvDraft['${g.projId}']=this.value;bqUpdateBillAll()"
          onkeydown="if(event.key==='Enter'||event.key==='Tab'&&!event.shiftKey){event.preventDefault();bqNextInv('${g.projId}')}"
          onfocus="this.style.borderColor='var(--blue)'" onblur="this.style.borderColor='#f59e0b'">
        <button class="btn" style="background:#c084fc;color:#fff;font-size:11.5px;padding:5px 12px" onclick="bqBillJob('${g.projId}')" title="Mark the checked tasks (or all, if none are checked) Billed under this Peachtree invoice #">Bill</button>
        ${typeof invCanCreate === 'function' && invCanCreate() ? `<button class="btn" style="background:var(--green);color:#fff;font-size:11.5px;padding:5px 12px" onclick="invCreateForJob('${g.projId}')" title="Create a Workspace invoice (INV-) for the checked tasks, or all if none are checked — one invoice per PO">&#x1F9FE; ${g.cod ? 'Create C.O.D. Invoice' : 'Create Invoice'}</button>` : ''}
      </div>
      <table class="bq-table" style="table-layout:fixed">
        <thead><tr>
          <th class="check-col"></th>
          <th>Task</th>
          <th style="width:110px">Completed</th>
          <th style="width:120px;text-align:right">Price</th>
        </tr></thead>
        <tbody>
          ${g.tasks.map(t => `
            <tr class="${bqSelected.has(t._id)?'bq-selected':''}" onclick="bqToggleRow('${t._id}')" style="cursor:pointer">
              <td onclick="event.stopPropagation()"><input type="checkbox" class="bq-cb" ${bqSelected.has(t._id)?'checked':''} onchange="bqToggleRow('${t._id}')"></td>
              <td>${t.taskNum?`<span style="font-size:10px;color:var(--muted);font-family:'JetBrains Mono',monospace;margin-right:5px">#${t.taskNum}</span>`:''}${bqEsc(t.name)}${
                t.poNumber && BQ_NEED_PO_RE.test(t.poNumber)
                  ? ` <span style="font-size:10.5px;font-weight:700;color:var(--red);background:rgba(208,64,64,0.10);border:1px solid rgba(208,64,64,0.35);border-radius:10px;padding:1px 7px;margin-left:6px" title="This task needs an updated PO">&#x26A0; Need Updated PO</span>`
                  : (t.poNumber && t.poNumber.trim() !== (g.po||'').trim() ? ` <span style="font-size:10.5px;color:var(--muted);margin-left:6px">PO ${bqEsc(t.poNumber)}</span>` : '')
              }</td>
              <td style="font-size:11px;color:var(--muted);font-family:'JetBrains Mono',monospace">${fmtD(t)}</td>
              <td style="text-align:right;font-family:'JetBrains Mono',monospace;font-size:12px;color:var(--green);font-weight:600">${t.fixedPrice ? fmt$(t.fixedPrice) : '—'}</td>
            </tr>`).join('')}
          ${g.b.held.map(h => `
            <tr class="jh-dim"><td></td>
              <td>${h.t.taskNum?`<span class="jh-num">#${h.t.taskNum}</span>`:''}${bqEsc(h.t.name)} <span class="jh-tag amber">${bqEsc(h.why)}</span></td>
              <td style="font-size:11px;font-family:'JetBrains Mono',monospace">${fmtD(h.t)}</td>
              <td style="text-align:right;font-family:'JetBrains Mono',monospace;font-size:12px">${h.t.fixedPrice ? fmt$(h.t.fixedPrice) : '—'}</td></tr>`).join('')}
        </tbody>
      </table>
    </div>`;
  };

  el.innerHTML = `
    <div style="max-width:1000px">
      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:18px;flex-wrap:wrap;gap:10px">
        <div>
          <div style="font-family:'DM Serif Display',serif;font-size:22px;color:var(--text)">&#x1F4B3; Billing Queue</div>
          <div style="font-size:12px;color:var(--muted);margin-top:2px">Completed tasks by job. Check the tasks, type each job's Peachtree invoice #, then Bill that job — or Bill All to do every job with a # at once.</div>
        </div>
        <button class="btn btn-ghost" style="font-size:12px" onclick="jhStale();renderBillingQueue()">&#x21BB; Refresh</button>
        <button class="btn btn-ghost" style="font-size:12px;color:var(--red)" onclick="bulkMarkNoCharge()">🚫 Remove No Charge</button>
      </div>

      <div id="invXeroBanner"></div>
      <div class="bq-summary">
        <div class="bq-sum-card">
          <div class="bq-sum-label">Ready to Bill</div>
          <div class="bq-sum-val" style="color:var(--green)">${fmt$(totalVal)}</div>
          <div style="font-size:11px;color:var(--muted);margin-top:2px">${tasks.length} task${tasks.length!==1?'s':''}</div>
        </div>
        <div class="bq-sum-card">
          <div class="bq-sum-label">Selected</div>
          <div class="bq-sum-val" style="color:#c084fc">${fmt$(selVal)}</div>
          <div style="font-size:11px;color:var(--muted);margin-top:2px">${selTasks.length} task${selTasks.length!==1?'s':''} · ${selJobs} job${selJobs!==1?'s':''}</div>
        </div>
        <div class="bq-sum-card">
          <div class="bq-sum-label">Waiting to Bill</div>
          <div class="bq-sum-val" style="color:var(--amber)">${fmt$(waitVal)}</div>
          <div style="font-size:11px;color:var(--muted);margin-top:2px">done, but on hold</div>
        </div>
      </div>

      ${tasks.length ? `
      <div class="bq-toolbar" style="background:var(--surface2);border-radius:8px;padding:9px 14px">
        <div class="bq-sel-info">Type the Peachtree # on each job you're billing (Enter jumps to the next job). Jobs with a # but nothing checked bill all their tasks.</div>
        <button id="bqBillAllBtn" class="btn" style="background:#c084fc;color:#fff;font-size:12px;padding:7px 18px" onclick="bqBillAll()">&#x2714; Bill All</button>
      </div>` : ''}
      ${tasks.length ? jhSection('Ready to invoice', groups.length, '') : ''}
      ${tasks.length === 0 ? `
        <div style="text-align:center;padding:48px;color:var(--muted)">
          <div style="font-size:40px;margin-bottom:12px">&#x2705;</div>
          <div style="font-size:15px;font-weight:600;color:var(--text);margin-bottom:6px">All caught up!</div>
          <div style="font-size:13px">Nothing is ready to be billed.</div>
        </div>
      ` : groups.map(groupHtml).join('')}
      ${jhWaitingHtml(waiting)}
      ${jhPayHtml()}
    </div>
  `;
  el.querySelectorAll('input[data-bq-partial="1"]').forEach(cb => { cb.indeterminate = true; });
  bqUpdateBillAll();
  if (typeof invLoadXeroBanner === 'function') invLoadXeroBanner();
}

// Jobs that have a Peachtree # typed: [{projId, inv, ids}] — checked tasks, or all of the job's tasks if none are checked.
function bqPendingJobs() {
  return Object.keys(bqGroupIds).map(projId => {
    const inp = document.getElementById('bqInv_' + projId);
    const inv = ((inp && inp.value) || bqInvDraft[projId] || '').trim();
    if (!inv) return null;
    const all = bqGroupIds[projId] || [];
    const picked = all.filter(id => bqSelected.has(id));
    return { projId, inv, ids: picked.length ? picked : all, whole: !picked.length };
  }).filter(Boolean);
}

function bqUpdateBillAll() {
  const btn = document.getElementById('bqBillAllBtn');
  if (!btn) return;
  const n = bqPendingJobs().length;
  btn.innerHTML = '&#x2714; Bill All' + (n ? ' (' + n + ' job' + (n!==1?'s':'') + ')' : '');
  btn.style.opacity = n ? 1 : 0.45;
  btn.style.pointerEvents = n ? 'auto' : 'none';
}

function bqNextInv(projId) {
  const order = Object.keys(bqGroupIds);
  const next = order[order.indexOf(projId) + 1];
  const inp = next && document.getElementById('bqInv_' + next);
  if (inp) inp.focus(); else { const b = document.getElementById('bqBillAllBtn'); if (b) b.focus(); }
}

function bqBillAll() {
  const jobs = bqPendingJobs();
  if (!jobs.length) { toast('⚠ Type a Peachtree invoice # on at least one job'); return; }
  const fmt$ = n => '$' + (n||0).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});
  const lines = jobs.map(j => {
    const p = projects.find(x => x.id === j.projId) || {};
    const amt = j.ids.reduce((s,id) => s + ((taskStore.find(t => t._id === id)||{}).fixedPrice||0), 0);
    return `${p.name || ''} → #${j.inv}: ${j.ids.length} task${j.ids.length!==1?'s':''}${j.whole?' (all)':''}, ${fmt$(amt)}`;
  });
  showConfirmModal(
    'Mark these Billed?\n\n' + lines.join('\n'),
    async () => { for (const j of jobs) await bqApplyBilled(j.projId, j.ids, j.inv, true); bqFinishBilling(jobs); },
    { title: 'Bill All', btnTxt: 'Yes, Bill ' + jobs.length + ' Job' + (jobs.length!==1?'s':''), color: '#c084fc', icon: '&#x1F4B3;' }
  );
  // The confirm message is plain text; let its line breaks show (harmless for other confirms, which have none).
  const _m = document.getElementById('confirmDeleteMsg'); if (_m) _m.style.whiteSpace = 'pre-line';
}

function bqFinishBilling(jobs) {
  const nTasks = jobs.reduce((s,j) => s + j.ids.length, 0);
  toast(`✓ ${nTasks} task${nTasks!==1?'s':''} on ${jobs.length} job${jobs.length!==1?'s':''} billed`);
  renderBillingQueue();
  if (typeof renderInProgressReport === 'function') renderInProgressReport();
  if (typeof renderDashboard === 'function') renderDashboard();
}

function bqToggleRow(taskId) {
  if (bqSelected.has(taskId)) bqSelected.delete(taskId);
  else bqSelected.add(taskId);
  renderBillingQueue();
}

function bqToggleJob(projId) {
  const ids = bqGroupIds[projId] || [];
  const all = ids.length > 0 && ids.every(id => bqSelected.has(id));
  ids.forEach(id => { if (all) bqSelected.delete(id); else bqSelected.add(id); });
  renderBillingQueue();
}

function bqBillJob(projId) {
  const inp = document.getElementById('bqInv_' + projId);
  const inv = ((inp && inp.value) || bqInvDraft[projId] || '').trim();
  if (!inv) { toast('⚠ Type the Peachtree invoice # first'); if (inp) inp.focus(); return; }
  const ids = bqGroupIds[projId] || [];
  const picked = ids.filter(id => bqSelected.has(id));
  const proj = projects.find(p => p.id === projId) || {};
  if (picked.length) { bqApplyBilled(projId, picked, inv); return; }
  showConfirmModal(
    `No tasks are checked on job ${proj.name || ''}. Mark all ${ids.length} task${ids.length!==1?'s':''} Billed under Peachtree #${inv}?`,
    () => bqApplyBilled(projId, ids, inv),
    { title: 'Bill whole job', btnTxt: 'Yes, Bill All', color: '#c084fc', icon: '&#x1F4B3;' }
  );
}

async function bqApplyBilled(projId, ids, inv, quiet) {
  if (!ids.length) return;
  // Local date (toISOString is UTC and rolls to tomorrow after 7 pm Eastern).
  const _d = new Date();
  const today = _d.getFullYear() + '-' + String(_d.getMonth()+1).padStart(2,'0') + '-' + String(_d.getDate()).padStart(2,'0');
  const rows = ids.map(id => taskStore.find(x => x._id === id)).filter(Boolean);
  rows.forEach(t => {
    t.status = 'billed';
    t.peachtreeInv = inv;
    if (!t.billedDate)    t.billedDate    = today;
    if (!t.completedDate) t.completedDate = today;
  });
  let failed = 0;
  if (sb) {
    const results = await Promise.all(rows.map(t => sb.from('tasks').update({
      status:         'billed',
      peachtree_inv:  inv,
      billed_date:    t.billedDate,
      completed_date: t.completedDate,
    }).eq('id', t._id)));
    results.forEach((r, i) => { if (r.error) { failed++; console.error('bqApplyBilled', rows[i]._id, r.error); } });
  }
  // The queue writes straight to Supabase (bypassing inlineSave), so recompute the job status here.
  if (typeof computeAndApplyJobStatus === 'function') await computeAndApplyJobStatus(projId);
  jhStale();
  ids.forEach(id => bqSelected.delete(id));
  delete bqInvDraft[projId];
  const proj = projects.find(p => p.id === projId) || {};
  if (quiet) { if (failed) toast(`⚠ ${failed} task${failed!==1?'s':''} on ${proj.name || 'a job'} did not save — press Refresh and check`); return; }
  toast(failed
    ? `⚠ ${failed} of ${rows.length} task${rows.length!==1?'s':''} on ${proj.name || 'the job'} did not save — press Refresh and check`
    : `✓ ${rows.length} task${rows.length!==1?'s':''} on ${proj.name || 'the job'} billed — Peachtree #${inv}`);
  renderBillingQueue();
  if (typeof renderInProgressReport === 'function') renderInProgressReport();
  if (typeof renderDashboard === 'function') renderDashboard();
}

async function bulkNoChargeByProject(...namePatterns) {
  const patterns = namePatterns.map(n => n.toLowerCase());
  const matched = taskStore.filter(t => {
    const proj = projects.find(p => p.id === t.proj);
    if (!proj) return false;
    return patterns.some(pat => proj.name.toLowerCase().includes(pat));
  });
  if (!matched.length) { alert('No tasks found for: ' + namePatterns.join(', ')); return; }
  const already = matched.filter(t => t.revenueType === 'nocharge').length;
  const toUpdate = matched.filter(t => t.revenueType !== 'nocharge');
  if (!confirm(`Found ${matched.length} tasks across matched projects (${already} already No Charge).\nMark ${toUpdate.length} tasks as No Charge?`)) return;
  let done = 0;
  for (const t of toUpdate) {
    if (sb) await sb.from('tasks').update({ revenue_type: 'nocharge' }).eq('id', t._id);
    const i = taskStore.findIndex(x => x._id === t._id);
    if (i > -1) taskStore[i].revenueType = 'nocharge';
    done++;
  }
  alert('✓ ' + done + ' tasks marked as No Charge.');
  renderAllViews();
  if (activeProjectId) { renderTasksPanel(activeProjectId); renderInfoTasks(activeProjectId, currentTaskFilter); }
}
window.bulkNoChargeByProject = bulkNoChargeByProject;

async function bulkMarkNoCharge() {
  const noCh = taskStore.filter(t =>
    t.status === 'complete' && t.revenueType !== 'nocharge' &&
    (t.name.toLowerCase().includes('no charge') || t.name.toLowerCase().includes('(no charge)') || t.name.toLowerCase().includes('no-charge'))
  );
  if (!noCh.length) { toast('No "No Charge" tasks found in billing queue'); return; }
  if (!confirm('Mark ' + noCh.length + ' tasks as No Charge and remove from billing queue?')) return;
  let done = 0;
  for (const t of noCh) {
    if (sb) await sb.from('tasks').update({ revenue_type: 'nocharge' }).eq('id', t._id);
    const i = taskStore.findIndex(x => x._id === t._id);
    if (i > -1) taskStore[i].revenueType = 'nocharge';
    done++;
  }
  toast('✓ ' + done + ' tasks marked as No Charge');
  renderBillingQueue();
}

async function savePeachtreeInv(taskId, val) {
  const t = taskStore.find(x => x._id === taskId);
  if (!t) return;
  t.peachtreeInv = val.trim();
  if (sb) sb.from('tasks').update({ peachtree_inv: t.peachtreeInv || null }).eq('id', taskId)
    .then(({error}) => { if (error) console.error('savePeachtreeInv', error); });
}

// Each report is also its own page in the sidebar (Billing Queue under Billing,
// In Progress under Production, and so on). openReportPage() shows the shared
// Reports panel on one tab with the tab strip hidden, so it reads as a
// standalone page. Keys match the tab ids without "tab-" and the router's
// #reports/<key> hashes, so deep links and back/forward land on the same page.
const REPORT_PAGES = {
  overview:   { title: 'In Progress',        nav: 'navRptInProgress' },
  stale:      { title: 'Stale Projects',     nav: 'navRptStale' },
  revenue:    { title: 'Revenue Projection', nav: 'navRptRevenue' },
  billing:    { title: 'Billing Queue',      nav: 'navRptBilling' },
  employees:  { title: 'Employee Hours',     nav: 'navRptEmpHours' },
  timesheets: { title: 'Timesheets',         nav: 'navRptTimesheets' },
  closedjobs: { title: 'Closed Jobs',        nav: 'navRptClosedJobs' },
};

function openReportPage(key, navEl) {
  const page = REPORT_PAGES[key];
  const tabEl = document.querySelector('.reports-tab[data-tab="tab-' + key + '"]');
  if (!page || !tabEl) { openReportsPanel(navEl); return; }
  document.querySelectorAll('.view-panel').forEach(p => p.classList.remove('active'));
  document.querySelectorAll('.nav-item').forEach(n => n.classList.remove('active'));
  const panel = document.getElementById('panel-reports');
  panel.classList.add('active', 'report-single');
  const nav = navEl || document.getElementById(page.nav);
  if (nav) nav.classList.add('active');
  const title = document.getElementById('reportsTitle');
  if (title) title.textContent = page.title;
  const tb = document.getElementById('topbarName');
  if (tb) tb.textContent = page.title;
  if (typeof activeProjectId !== 'undefined') activeProjectId = null;
  switchReportsTab(tabEl);   // renders the report; router.js pushes #reports/<key>
}

function openReportsPanel(navEl) {
  document.querySelectorAll('.view-panel').forEach(p => p.classList.remove('active'));
  document.querySelectorAll('.nav-item').forEach(n => n.classList.remove('active'));
  document.getElementById('panel-reports').classList.add('active');
  // Full tabbed view (only reached by an old #reports link now).
  document.getElementById('panel-reports').classList.remove('report-single');
  const _rt = document.getElementById('reportsTitle'); if (_rt) _rt.textContent = 'Reports';
  if (navEl) navEl.classList.add('active');
  document.querySelectorAll('.reports-tab').forEach(t => t.classList.remove('active'));
  document.querySelectorAll('.reports-tab-panel').forEach(t => t.classList.remove('active'));
  // Default: billing queue for Owner/Manager, stale projects for everyone else
  if (typeof can === 'function' && can('view_billing')) {
    const billingTab = document.querySelector('[data-tab="tab-billing"]');
    const billingPanel = document.getElementById('tab-billing');
    if (billingTab) billingTab.classList.add('active');
    if (billingPanel) billingPanel.classList.add('active');
    renderBillingQueue();
  } else {
    const staleTab = document.querySelector('[data-tab="tab-stale"]');
    const stalePanel = document.getElementById('tab-stale');
    if (staleTab) staleTab.classList.add('active');
    if (stalePanel) stalePanel.classList.add('active');
    renderStaleProjects();
  }
}

function switchReportsTab(el) {
  document.querySelectorAll('.reports-tab').forEach(t => t.classList.remove('active'));
  document.querySelectorAll('.reports-tab-panel').forEach(p => p.classList.remove('active'));
  el.classList.add('active');
  document.getElementById(el.dataset.tab).classList.add('active');
  if (el.dataset.tab === 'tab-billing') renderBillingQueue();
  if (el.dataset.tab === 'tab-overview') renderInProgressReport();
  if (el.dataset.tab === 'tab-timesheets') renderTimesheetsReport();
  if (el.dataset.tab === 'tab-employees') renderReportsEmployees();
  if (el.dataset.tab === 'tab-stale') renderStaleProjects();
  if (el.dataset.tab === 'tab-closedjobs') renderClosedJobsReport();
  if (el.dataset.tab === 'tab-revenue') renderRevenueProjectionReport();
}

async function renderTimesheetsReport(filterDept, filterStatus) {
  const el = document.getElementById('tab-timesheets');
  if (!el) return;

  const selDept   = filterDept   || el.dataset.filterDept   || 'nulabs';
  const selStatus = filterStatus || el.dataset.filterStatus || '';
  el.dataset.filterDept   = selDept;
  el.dataset.filterStatus = selStatus;

  const isBallantine = selDept === 'ballantine';

  // Build eligible employees based on selected department
  const EXCLUDED_NAMES = ['Russ McAdoo', 'Jordan McAdoo'];
  const eligibleEmps = isBallantine
    ? employees.filter(e => (e.dept || '').toLowerCase() === 'ballantine' && e.isActive !== false)
    : employees.filter(e =>
        !EXCLUDED_NAMES.includes(e.name) &&
        (e.dept || '').toLowerCase() !== 'ballantine' &&
        e.isActive !== false
      );
  const eligibleEmpIds = new Set(eligibleEmps.map(e => e.id));

  // ── Live refresh from Supabase ────────────────────────────────────────
  // Refresh timesheet_weeks (statuses) AND rebuild tsData for the current
  // and previous week from timesheet_entries. This is needed because:
  //   (1) tsData is bulk-loaded once at app startup, so any hours entered
  //       by other employees AFTER this browser session began are in the
  //       DB but not in memory. Without refresh, those employees show 0h
  //       even though their entries exist in timesheet_entries.
  //   (2) A timesheet_weeks row is only created on Submit/Approve — never
  //       on autosave/draft. So an employee with a draft never appears in
  //       tsWeekStatuses, but they still have timesheet_entries rows.
  //   (3) Other users' submissions that landed after this page loaded are
  //       missing from tsWeekStatuses until we re-fetch timesheet_weeks.
  try {
    if (sb && typeof loadTsStatuses === 'function') await loadTsStatuses();
    if (sb) {
      const weeksToRefresh = [getWeekKey(0), getWeekKey(-1)];
      for (const wk of weeksToRefresh) {
        const { data: rows } = await sb.from('timesheet_entries')
          .select('*')
          .eq('week_start', wk);
        if (!rows) continue;
        // Clear tsData slots for every employee that has any row this
        // week BEFORE repopulating — prevents duplicate rows from piling
        // up across repeated renders (we push into tsData[storeKey]).
        const touched = new Set(rows.map(r => r.employee_id));
        touched.forEach(empId => {
          const storeKey = empId + '|' + wk;
          tsData[storeKey] = [];
          tsData['oh_' + storeKey] = {};
        });
        rows.forEach(r => {
          const storeKey = r.employee_id + '|' + wk;
          const ohKey = 'oh_' + storeKey;
          if (r.is_overhead && r.overhead_cat) {
            if (!tsData[ohKey]) tsData[ohKey] = {};
            tsData[ohKey][r.overhead_cat] = JSON.parse(r.hours_json || '{}');
          } else {
            if (!tsData[storeKey]) tsData[storeKey] = [];
            tsData[storeKey].push({
              _id: r.id, projId: r.project_id || '', taskName: r.task_name || '',
              taskId: r.task_id || null,
              isOverhead: r.is_overhead || false, overheadCat: r.overhead_cat || '',
              hours: JSON.parse(r.hours_json || '{}'),
            });
          }
        });
      }
    }
  } catch (e) { console.warn('renderTimesheetsReport: live refresh failed:', e); }

  // Sum hours for an employee+week from tsData (projects + overhead).
  // Used for BOTH submitted rows and the "not submitted" placeholders so
  // draft hours show up in the report before submission.
  const sumTsHours = (empId, weekKey) => {
    const storeKey = empId + '|' + weekKey;
    let total = 0;
    (tsData[storeKey] || []).forEach(r => Object.values(r.hours || {}).forEach(h => total += (parseFloat(h) || 0)));
    const ohStore = tsData['oh_' + storeKey] || {};
    OVERHEAD_CATS.forEach(cat => Object.values(ohStore[cat] || {}).forEach(h => total += (parseFloat(h) || 0)));
    return total;
  };

  // Build list of all week statuses for eligible employees
  let entries = Object.values(tsWeekStatuses).map(ws => {
    const emp = employees.find(e => e.id === ws.employeeId) || {};
    return { ...ws, empName: emp.name || '—', empColor: emp.color || '#555', empInitials: emp.initials || '?', totalHrs: sumTsHours(ws.employeeId, ws.weekKey) };
  }).filter(ws => eligibleEmpIds.has(ws.employeeId));

  // Add "not_submitted" placeholder for any eligible employee missing from a week.
  // Always seed the current week AND last week so placeholders appear even before
  // ANY employee has submitted — otherwise recent weeks are invisible.
  // (Matches the live-refresh window above, which rebuilds tsData for both weeks.)
  const allWeekKeys = [...new Set([...entries.map(e => e.weekKey), getWeekKey(0), getWeekKey(-1)])];
  // weekKey is the Sunday that starts the week; the week ends 6 days later.
  // No placeholder for a week that ended before the employee's hire date —
  // otherwise a new hire shows "Not Submitted" for every past week (11/16/2026,
  // Keith Monteleone). Employees with no hire date keep the old behaviour.
  const weekEndIso = wk => { const d = new Date(wk + 'T00:00:00'); d.setDate(d.getDate() + 6);
    return d.getFullYear() + '-' + String(d.getMonth()+1).padStart(2,'0') + '-' + String(d.getDate()).padStart(2,'0'); };
  allWeekKeys.forEach(wk => {
    const submittedIds = new Set(entries.filter(e => e.weekKey === wk).map(e => e.employeeId));
    const wkEnd = weekEndIso(wk);
    eligibleEmps.forEach(emp => {
      if (emp.hireDate && wkEnd < emp.hireDate) return;
      if (!submittedIds.has(emp.id)) {
        entries.push({
          employeeId:    emp.id,
          weekKey:       wk,
          status:        'not_submitted',
          empName:       emp.name    || '—',
          empColor:      emp.color   || '#555',
          empInitials:   emp.initials|| '?',
          totalHrs:      sumTsHours(emp.id, wk),
          submittedAt:   null,
          approvedBy:    null,
          rejectionNote: null,
        });
      }
    });
  });

  entries.sort((a,b) => b.weekKey.localeCompare(a.weekKey) || a.empName.localeCompare(b.empName));

  const filtered = entries.filter(e => !selStatus || e.status === selStatus);

  const statusBadge = s => ({
    not_submitted: '<span style="background:rgba(224,92,92,0.12);color:#e05c5c;padding:2px 8px;border-radius:10px;font-size:10px;font-weight:600">⚠ Not Submitted</span>',
    submitted:     '<span style="background:rgba(232,162,52,0.15);color:#e8a234;padding:2px 8px;border-radius:10px;font-size:10px;font-weight:600">⏳ Pending</span>',
    approved:      '<span style="background:rgba(76,175,125,0.15);color:#4caf7d;padding:2px 8px;border-radius:10px;font-size:10px;font-weight:600">✓ Approved</span>',
    rejected:      '<span style="background:rgba(224,92,92,0.15);color:#e05c5c;padding:2px 8px;border-radius:10px;font-size:10px;font-weight:600">✗ Rejected</span>',
  }[s] || '<span style="color:var(--muted);font-size:10px">Draft</span>');

  const deptBtn = (label, val) =>
    `<button onclick="renderTimesheetsReport('${val}','${selStatus}')"
      style="padding:6px 16px;font-size:12px;font-weight:600;border-radius:8px;cursor:pointer;border:1px solid var(--border);
      background:${selDept===val?'var(--amber)':'var(--surface2)'};color:${selDept===val?'#000':'var(--muted)'};transition:background .15s">${label}</button>`;

  el.innerHTML = `
    <div style="max-width:1100px">
      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:18px;flex-wrap:wrap;gap:10px">
        <div>
          <div style="font-family:'DM Serif Display',serif;font-size:22px;color:var(--text)">&#x1F4C5; Timesheet History</div>
          <div style="font-size:12px;color:var(--muted);margin-top:2px">${entries.filter(e=>e.status!=='not_submitted').length} submission${entries.filter(e=>e.status!=='not_submitted').length!==1?'s':''} · ${entries.filter(e=>e.status==='not_submitted').length} not submitted · ${eligibleEmps.length} employee${eligibleEmps.length!==1?'s':''}</div>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
          <div style="display:flex;gap:4px">
            ${deptBtn('NU Labs', 'nulabs')}
            ${deptBtn('Ballantine', 'ballantine')}
          </div>
          <select onchange="renderTimesheetsReport('${selDept}', this.value)"
            style="background:var(--surface2);border:1px solid var(--border);border-radius:8px;padding:6px 12px;font-size:12px;color:var(--text);font-family:'DM Sans',sans-serif">
            <option value="">All Statuses</option>
            <option value="submitted"     ${selStatus==='submitted'    ?'selected':''}>Pending</option>
            <option value="approved"      ${selStatus==='approved'     ?'selected':''}>Approved</option>
            <option value="rejected"      ${selStatus==='rejected'     ?'selected':''}>Rejected</option>
            <option value="not_submitted" ${selStatus==='not_submitted'?'selected':''}>Not Submitted</option>
          </select>
        </div>
      </div>

      ${filtered.length === 0 ? `<div style="text-align:center;padding:48px;color:var(--muted)"><div style="font-size:32px;margin-bottom:12px">📭</div><div>No timesheets match the selected filters.</div></div>` : (() => {
        const weekMap = {};
        filtered.forEach(ws => {
          if (!weekMap[ws.weekKey]) weekMap[ws.weekKey] = [];
          const existing = weekMap[ws.weekKey].find(e => e.employeeId === ws.employeeId);
          if (!existing) {
            weekMap[ws.weekKey].push(ws);
          } else {
            const priority = {approved:3, submitted:2, rejected:1};
            if ((priority[ws.status]||0) > (priority[existing.status]||0)) {
              weekMap[ws.weekKey][weekMap[ws.weekKey].indexOf(existing)] = ws;
            }
          }
        });
        const sortedWeeks = Object.keys(weekMap).sort((a,b) => b.localeCompare(a));
        let html = '<table style="width:100%;border-collapse:collapse"><thead><tr style="border-bottom:2px solid var(--border)">' +
          '<th style="text-align:left;padding:8px 12px;font-size:10px;font-weight:600;letter-spacing:.8px;text-transform:uppercase;color:var(--muted)">Employee</th>' +
          '<th style="text-align:left;padding:8px 12px;font-size:10px;font-weight:600;letter-spacing:.8px;text-transform:uppercase;color:var(--muted)">Week Ending</th>' +
          '<th style="text-align:center;padding:8px 12px;font-size:10px;font-weight:600;letter-spacing:.8px;text-transform:uppercase;color:var(--muted)">Status</th>' +
          '<th style="text-align:right;padding:8px 12px;font-size:10px;font-weight:600;letter-spacing:.8px;text-transform:uppercase;color:var(--muted)">Hours</th>' +
          '<th style="text-align:left;padding:8px 12px;font-size:10px;font-weight:600;letter-spacing:.8px;text-transform:uppercase;color:var(--muted)">Notes</th>' +
          '<th style="padding:8px 12px"></th></tr></thead><tbody>';
        sortedWeeks.forEach(wk => {
          const rows = weekMap[wk].sort((a,b) => a.empName.localeCompare(b.empName));
          const weekTotal = rows.reduce((s,r) => s + r.totalHrs, 0);
          const sat = new Date(wk+'T00:00:00'); sat.setDate(sat.getDate()+6);
          const weekLabel = sat.toLocaleDateString('en-US',{month:'short',day:'numeric',year:'numeric'});
          const printFn = isBallantine ? `printBallantinePayrollWeek('${wk}')` : `printPayrollWeek('${wk}')`;
          html += '<tr style="background:var(--surface2);border-top:2px solid var(--border)">' +
            '<td colspan="3" style="padding:7px 12px;font-size:11px;font-weight:700;color:var(--text);letter-spacing:.3px">Week ending ' + weekLabel + '</td>' +
            '<td style="padding:7px 12px;text-align:right;font-family:JetBrains Mono,monospace;font-size:12px;font-weight:700;color:var(--amber)">' + weekTotal.toFixed(1) + 'h</td>' +
            '<td colspan="2" style="padding:7px 12px;text-align:right"><button onclick="' + printFn + '" style="background:var(--blue);color:#fff;border:none;border-radius:6px;padding:4px 14px;font-size:11px;font-weight:600;cursor:pointer">&#x1F5A8; Print Payroll</button></td></tr>';
          rows.forEach(ws => {
            const hrsColor = ws.totalHrs > 0 ? 'var(--text)' : 'var(--muted)';
            const noteText = ws.rejectionNote ? '&#x2717; '+ws.rejectionNote : ws.approvedBy ? '&#x2713; Approved' : '&mdash;';
            html += '<tr style="border-bottom:1px solid var(--border);transition:background .12s" onmouseover="this.style.background=\'var(--surface2)\'" onmouseout="this.style.background=\'\'">'+
              '<td style="padding:9px 12px 9px 24px"><div style="display:flex;align-items:center;gap:8px">'+
              '<div style="width:26px;height:26px;border-radius:50%;background:' + ws.empColor + ';display:flex;align-items:center;justify-content:center;font-size:9px;font-weight:700;color:#fff;flex-shrink:0">' + ws.empInitials + '</div>'+
              '<span style="font-size:13px;font-weight:500">' + ws.empName + '</span></div></td>'+
              '<td style="padding:9px 12px;font-family:JetBrains Mono,monospace;font-size:11px;color:var(--muted)">' + weekLabel + '</td>'+
              '<td style="padding:9px 12px;text-align:center">' + statusBadge(ws.status) + '</td>'+
              '<td style="padding:9px 12px;text-align:right;font-family:JetBrains Mono,monospace;font-size:13px;font-weight:600;color:' + hrsColor + '">' + ws.totalHrs.toFixed(1) + 'h</td>'+
              '<td style="padding:9px 12px;font-size:11px;color:var(--muted);max-width:200px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + noteText + '</td>'+
              '<td style="padding:9px 12px;text-align:right"><button onclick="viewEmployeeTimesheet(\''+ws.employeeId+'\',\''+ws.weekKey+'\');" style="background:var(--surface2);border:1px solid var(--border);border-radius:6px;padding:4px 12px;font-size:11px;color:var(--text);cursor:pointer">View</button></td></tr>';
          });
        });
        html += '</tbody></table>';
        return html;
      })()}
    </div>
  `;
}

// ── Payroll Print Summary ────────────────────────────────────────────────
function printPayrollWeek(weekKey) {
  const EXCLUDED_NAMES = ['Russ McAdoo', 'Jordan McAdoo'];
  const EXCLUDED_DEPT  = 'Ballantine';
  const eligible = employees.filter(e =>
    !EXCLUDED_NAMES.includes(e.name) &&
    (e.dept || '').toLowerCase() !== EXCLUDED_DEPT.toLowerCase() &&
    e.isActive !== false
  );

  const sat = new Date(weekKey + 'T00:00:00'); sat.setDate(sat.getDate() + 6);
  const weekLabel = sat.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });

  function getEmpHours(emp) {
    const storeKey = emp.id + '|' + weekKey;
    const rows     = tsData[storeKey] || [];
    const ohStore  = tsData['oh_' + storeKey] || {};
    let projHrs = 0;
    rows.forEach(r => Object.values(r.hours || {}).forEach(h => projHrs += parseFloat(h) || 0));
    const ohCat = cat => Object.values(ohStore[cat] || {}).reduce((s, h) => s + (parseFloat(h) || 0), 0);
    const genOh   = ohCat('General Overhead') + ohCat('Sales Support');
    const sick    = ohCat('Sick');
    const vac     = ohCat('Vacation Time');
    const pt      = ohCat('Personal Time');
    const holiday = ohCat('Holiday');
    const snow    = ohCat('Snow Day');
    const total   = projHrs + genOh + sick + vac + pt + holiday + snow;
    return { projHrs, genOh, sick, vac, pt, holiday, snow, total };
  }

  const submittedIds = new Set(
    Object.values(tsWeekStatuses)
      .filter(ws => ws.weekKey === weekKey)
      .map(ws => ws.employeeId)
  );
  const empsToShow = eligible
    .filter(e => { const h = getEmpHours(e); return h.total > 0 || submittedIds.has(e.id); })
    .sort((a, b) => a.name.localeCompare(b.name));

  const fmtH = h => h > 0 ? h.toFixed(1) : '—';
  const empData = empsToShow.map(e => ({ emp: e, hrs: getEmpHours(e) }));

  const catRows = [
    { label: 'Project Total',  key: 'projHrs' },
    { label: 'Overhead Total', key: 'genOh'   },
    { label: 'Sick Total',     key: 'sick'    },
    { label: 'Vacation Total', key: 'vac'     },
    { label: 'PT Total',       key: 'pt'      },
    { label: 'Holiday Total',  key: 'holiday' },
    { label: 'Snow Day Total', key: 'snow'    },
  ];

  const tableHTML = '<table>' +
    '<thead><tr><th class="lc">Category</th>' +
    empsToShow.map(e => {
      const parts = e.name.split(' ');
      const first = parts[0];
      const last  = parts.slice(1).join(' ');
      return '<th>' + first + (last ? '<br><span style="font-weight:400;font-size:9px">' + last + '</span>' : '') + '</th>';
    }).join('') +
    '</tr></thead><tbody>' +
    catRows.map(r =>
      '<tr><td class="lc">' + r.label + '</td>' +
      empData.map(d => '<td>' + fmtH(d.hrs[r.key]) + '</td>').join('') +
      '</tr>'
    ).join('') +
    '<tr class="div-row"><td colspan="' + (empsToShow.length + 1) + '"></td></tr>' +
    '<tr class="tot"><td class="lc">Weekly Sum</td>' +
    empData.map(d => '<td>' + fmtH(d.hrs.total) + '</td>').join('') +
    '</tr></tbody></table>';

  const win = window.open('', '_blank', 'width=1000,height=650');
  win.document.write('<!DOCTYPE html><html><head><title>Payroll Summary — Week Ending ' + weekLabel + '</title>' +
    '<style>' +
    '* { box-sizing:border-box; margin:0; padding:0; }' +
    'body { font-family:Arial,sans-serif; font-size:11px; color:#111; padding:24px; }' +
    'h2 { font-size:15px; margin-bottom:4px; }' +
    '.sub { font-size:11px; color:#555; margin-bottom:18px; }' +
    'table { border-collapse:collapse; width:100%; }' +
    'th,td { border:1px solid #ccc; padding:5px 8px; text-align:center; }' +
    'th { background:#f0f0f0; font-weight:700; font-size:10px; }' +
    'th.lc,td.lc { text-align:left; font-weight:600; background:#fafafa; min-width:110px; }' +
    'tr:nth-child(even) td { background:#f9f9f9; }' +
    'tr:nth-child(even) td.lc { background:#f4f4f4; }' +
    '.tot td { font-weight:700; background:#dbeafe !important; border-top:2px solid #333; }' +
    '.div-row td { border:none; padding:3px; background:transparent !important; }' +
    '@media print { body { padding:12px; } }' +
    '</style></head><body>' +
    '<h2>Payroll Summary</h2>' +
    '<div class="sub">Week Ending: <strong>' + weekLabel + '</strong> &nbsp;|&nbsp; ' + empsToShow.length + ' employee' + (empsToShow.length !== 1 ? 's' : '') + ' &nbsp;|&nbsp; Printed: ' + new Date().toLocaleDateString('en-US',{month:'short',day:'numeric',year:'numeric'}) + '</div>' +
    tableHTML +
    '<scr' + 'ipt>window.onload=()=>{window.print();}</scr' + 'ipt>' +
    '</body></html>');
  win.document.close();
}
window.printPayrollWeek = printPayrollWeek;

// ── Ballantine Payroll Print Summary ────────────────────────────────────────
function printBallantinePayrollWeek(weekKey) {
  const balEmps = employees.filter(e =>
    (e.dept || '').toLowerCase() === 'ballantine' &&
    e.isActive !== false
  );

  const sat = new Date(weekKey + 'T00:00:00'); sat.setDate(sat.getDate() + 6);
  const weekLabel = sat.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });

  function getEmpHours(emp) {
    const storeKey = emp.id + '|' + weekKey;
    const ohStore  = tsData['oh_' + storeKey] || {};
    const ohCat = cat => Object.values(ohStore[cat] || {}).reduce((s, h) => s + (parseFloat(h) || 0), 0);
    const genOh   = ohCat('General Overhead') + ohCat('Sales Support');
    const sick    = ohCat('Sick') + ohCat('Sick Time');
    const vac     = ohCat('Vacation Time');
    const pt      = ohCat('Personal Time');
    const holiday = ohCat('Holiday');
    const snow    = ohCat('Snow Day');
    const total   = genOh + sick + vac + pt + holiday + snow;
    return { genOh, sick, vac, pt, holiday, snow, total };
  }

  const submittedIds = new Set(
    Object.values(tsWeekStatuses)
      .filter(ws => ws.weekKey === weekKey)
      .map(ws => ws.employeeId)
  );
  const empsToShow = balEmps
    .filter(e => { const h = getEmpHours(e); return h.total > 0 || submittedIds.has(e.id); })
    .sort((a, b) => a.name.localeCompare(b.name));

  const fmtH = h => h > 0 ? h.toFixed(1) : '—';
  const empData = empsToShow.map(e => ({ emp: e, hrs: getEmpHours(e) }));

  const catRows = [
    { label: 'Overhead Total', key: 'genOh'   },
    { label: 'Sick Total',     key: 'sick'    },
    { label: 'Vacation Total', key: 'vac'     },
    { label: 'PT Total',       key: 'pt'      },
    { label: 'Holiday Total',  key: 'holiday' },
    { label: 'Snow Day Total', key: 'snow'    },
  ];

  const tableHTML = '<table>' +
    '<thead><tr><th class="lc">Category</th>' +
    empsToShow.map(e => {
      const parts = e.name.split(' ');
      const first = parts[0];
      const last  = parts.slice(1).join(' ');
      return '<th>' + first + (last ? '<br><span style="font-weight:400;font-size:9px">' + last + '</span>' : '') + '</th>';
    }).join('') +
    '</tr></thead><tbody>' +
    catRows.map(r =>
      '<tr><td class="lc">' + r.label + '</td>' +
      empData.map(d => '<td>' + fmtH(d.hrs[r.key]) + '</td>').join('') +
      '</tr>'
    ).join('') +
    '<tr class="div-row"><td colspan="' + (empsToShow.length + 1) + '"></td></tr>' +
    '<tr class="tot"><td class="lc">Weekly Sum</td>' +
    empData.map(d => '<td>' + fmtH(d.hrs.total) + '</td>').join('') +
    '</tr></tbody></table>';

  const win = window.open('', '_blank', 'width=1000,height=650');
  win.document.write('<!DOCTYPE html><html><head><title>Ballantine Payroll Summary — Week Ending ' + weekLabel + '</title>' +
    '<style>' +
    '* { box-sizing:border-box; margin:0; padding:0; }' +
    'body { font-family:Arial,sans-serif; font-size:11px; color:#111; padding:24px; }' +
    'h2 { font-size:15px; margin-bottom:4px; }' +
    '.sub { font-size:11px; color:#555; margin-bottom:18px; }' +
    'table { border-collapse:collapse; width:100%; }' +
    'th,td { border:1px solid #ccc; padding:5px 8px; text-align:center; }' +
    'th { background:#f0f0f0; font-weight:700; font-size:10px; }' +
    'th.lc,td.lc { text-align:left; font-weight:600; background:#fafafa; min-width:110px; }' +
    'tr:nth-child(even) td { background:#f9f9f9; }' +
    'tr:nth-child(even) td.lc { background:#f4f4f4; }' +
    '.tot td { font-weight:700; background:#dbeafe !important; border-top:2px solid #333; }' +
    '.div-row td { border:none; padding:3px; background:transparent !important; }' +
    '@media print { body { padding:12px; } }' +
    '</style></head><body>' +
    '<h2>Ballantine Payroll Summary</h2>' +
    '<div class="sub">Week Ending: <strong>' + weekLabel + '</strong> &nbsp;|&nbsp; ' + empsToShow.length + ' employee' + (empsToShow.length !== 1 ? 's' : '') + ' &nbsp;|&nbsp; Printed: ' + new Date().toLocaleDateString('en-US',{month:'short',day:'numeric',year:'numeric'}) + '</div>' +
    tableHTML +
    '<scr' + 'ipt>window.onload=()=>{window.print();}</scr' + 'ipt>' +
    '</body></html>');
  win.document.close();
}
window.printBallantinePayrollWeek = printBallantinePayrollWeek;

// ── In Progress Tasks Report ─────────────────────────────────────────────
// Hard-coded report listing every in-progress task across all open projects.
// Replaces the old Overview tab. Includes a separate subsection for sales
// categories 41–44 (reports & procedures) — these are duplicated from the
// main list, surfaced separately for quick scanning.
function renderInProgressReport() {
  const el = document.getElementById('tab-overview');
  if (!el) return;

  const fmt$ = n => '$' + (n||0).toLocaleString('en-US',{minimumFractionDigits:0,maximumFractionDigits:0});
  const REPORT_CATS = new Set(['41','42','43','44']);

  // Open (non-closed) projects only
  const openProjIds = new Set(
    projects.filter(p => (projectInfo[p.id]||{}).status !== 'closed' && !p.is_internal).map(p => p.id)
  );

  // All in-progress tasks across open projects, decorated with project/client info
  const ipTasks = taskStore
    .filter(t => t.status === 'inprogress' && openProjIds.has(t.proj))
    .map(t => {
      const proj = projects.find(p => p.id === t.proj) || {};
      const info = projectInfo[t.proj] || {};
      const emp  = employees.find(e => e.initials === t.assign) || {};
      return {
        ...t,
        projName:   proj.name || '—',
        projId:     t.proj,
        clientName: info.clientName || info.client || '—',
        empName:    emp.name || t.assign || '—',
        catKey:     (t.salesCat || '').toString().trim(),
      };
    });

  // Summary stats
  const totalCount = ipTasks.length;
  const totalValue = ipTasks.reduce((s,t) => s + (t.fixedPrice||0), 0);
  const projectCount = new Set(ipTasks.map(t => t.projId)).size;

  // ── Reports & Procedures (Cat 41–44) — status-aware "what's owed" list ────
  // 41 Lab Report · 42 Lab Procedure · 43 EMI Report · 44 EMI Procedure.
  // Built straight from taskStore (NOT limited to in-progress) so we catch
  // items that are owed but not yet started:
  //   • Procedures (42/44) are owed the moment a job is open.
  //   • Reports (41/43) surface only once all OTHER work in scope is done
  //     (complete/billed/cancelled). Scope = the report's section if it has
  //     one, otherwise the whole job. Procedures count toward that gate (a
  //     procedure has to happen before its report); other report tasks do
  //     NOT (so two reports in one scope can't deadlock each other).
  const REPORT_DELIV_CATS = new Set(['41','43']);   // report deliverables
  const PROCEDURE_CATS    = new Set(['42','44']);   // procedures
  const DONE_STATUSES     = new Set(['complete','billed','cancelled']);
  const _secIds = new Set((typeof sectionStore !== 'undefined' ? sectionStore : []).map(s => s._id));
  const _isDone = t => DONE_STATUSES.has(t.status);
  const _catOf  = t => (t.salesCat || '').toString().trim();

  // The exact set of sibling work a report waits on. Normally scoped to the
  // report's own section, but reports are often bucketed into a dedicated
  // "Test Reports" section that holds no actual work. In that case the section
  // scope is empty and the report's real dependency is the whole job — so fall
  // back to job scope. Either way, sibling report deliverables are excluded so
  // two reports in one scope can't deadlock or anchor off each other.
  function reportScope(r) {
    const base = t =>
      t.proj === r.proj &&
      t._id !== r._id &&
      !REPORT_DELIV_CATS.has(_catOf(t));            // ignore sibling reports
    const sectioned = r.sectionId && _secIds.has(r.sectionId);
    let scope = sectioned
      ? taskStore.filter(t => base(t) && t.sectionId === r.sectionId)
      : taskStore.filter(base);
    // Reports-only section (no work to wait on) → real scope is the whole job.
    if (sectioned && scope.length === 0) scope = taskStore.filter(base);
    return scope;
  }

  // A report is owed only when everything else it depends on is finished.
  function reportOwed(r) {
    const scope = reportScope(r);
    if (scope.length === 0) return true;            // nothing else to wait on
    return scope.every(_isDone);
  }

  // The date a report became eligible = the latest completion among the very
  // same scope siblings the gate checks. That last-to-finish task is the event
  // that flipped the report onto this list, so its date is the report's "age 0".
  // (YYYY-MM-DD strings sort chronologically, so a plain max works.)
  function reportEligibleDate(r) {
    const dates = reportScope(r)
      .map(t => t.completedDate || t.billedDate)    // done siblings carry a date
      .filter(Boolean);
    if (!dates.length) return '';                   // per spec: no testing → no report, so shouldn't happen
    return dates.reduce((a, b) => (a > b ? a : b));
  }

  // Whole days from a YYYY-MM-DD anchor to today (local midnight to midnight).
  function ageDaysFrom(isoDate) {
    if (!isoDate) return null;
    const start = new Date(isoDate + 'T00:00:00');
    if (isNaN(start)) return null;
    const now = new Date(); now.setHours(0, 0, 0, 0);
    return Math.max(0, Math.round((now - start) / 86400000));
  }

  // Candidates: cat 41-44, open project, not done. Then apply the per-type rule.
  const STATUS_RANK = { new:0, prohold:1, accthold:1, inprogress:2 };
  const repTasks = taskStore
    .filter(t => openProjIds.has(t.proj) && REPORT_CATS.has(_catOf(t)) && !_isDone(t))
    // Procedures always show when open. Reports: if already started (in
    // progress / on hold) always show; only NEW reports are gated on the rest
    // of the work being done — that's the "owed when it's time" rule.
    .filter(t => {
      if (PROCEDURE_CATS.has(_catOf(t))) return true;
      if (t.status !== 'new') return true;
      return reportOwed(t);
    })
    .map(t => {
      const proj = projects.find(p => p.id === t.proj) || {};
      const info = projectInfo[t.proj] || {};
      const emp  = employees.find(e => e.initials === t.assign) || {};
      const cat  = _catOf(t);
      // Age anchor differs by type: a procedure is owed from the day the job
      // opened (created), a report from the day it became eligible (last scope
      // sibling completed). Both reduce to a single YYYY-MM-DD anchor + days.
      const ageAnchor = PROCEDURE_CATS.has(cat) ? t.createdAt : reportEligibleDate(t);
      const ageDays   = ageDaysFrom(ageAnchor);
      return {
        ...t,
        projName:   proj.name || '—',
        projId:     t.proj,
        clientName: info.clientName || info.client || '—',
        empName:    emp.name || t.assign || '—',
        catKey:     cat,
        ageAnchor,
        ageDays,
        statusRank: (STATUS_RANK[t.status] != null ? STATUS_RANK[t.status] : 3),
      };
    })
    .sort((a,b) => {
      if (rpSort === 'age') {
        const av = (a.ageDays == null ? -1 : a.ageDays);
        const bv = (b.ageDays == null ? -1 : b.ageDays);
        return bv - av ||                                   // oldest (largest age) first
          (a.projName||'').localeCompare(b.projName||'') ||
          (a.name||'').localeCompare(b.name||'');
      }
      return (a.projName||'').localeCompare(b.projName||'') ||
        a.statusRank - b.statusRank ||
        (a.name||'').localeCompare(b.name||'');
    });

  // Separate, bold summaries for Reports (41/43) and Procedures (42/44).
  function rpBreakdown(list) {
    const owed = list.filter(t => t.status === 'new').length;
    const inp  = list.filter(t => t.status === 'inprogress').length;
    const hold = list.filter(t => t.status === 'prohold' || t.status === 'accthold').length;
    const val  = list.reduce((s,t) => s + (t.fixedPrice||0), 0);
    const parts = [];
    if (owed) parts.push(`${owed} new`);
    if (inp)  parts.push(`${inp} in progress`);
    if (hold) parts.push(`${hold} on hold`);
    return { text: parts.length ? parts.join(' · ') : 'none', val };
  }
  const _repAll  = repTasks.filter(t => REPORT_DELIV_CATS.has(t.catKey));
  const _procAll = repTasks.filter(t => PROCEDURE_CATS.has(t.catKey));
  const _repB  = rpBreakdown(_repAll);    // cards always show the full picture
  const _procB = rpBreakdown(_procAll);
  // Table rows respect the status filter (active = New + In Progress only).
  const _passFilter = t => rpFilter === 'all' || t.status === 'new' || t.status === 'inprogress';
  const _repRows  = _repAll.filter(_passFilter);
  const _procRows = _procAll.filter(_passFilter);
  const rpStatCard = (label, b) =>
    `<div class="report-stat">` +
      `<div class="report-stat-label" style="white-space:nowrap">${label}</div>` +
      `<div class="report-stat-val" style="color:var(--amber)">${fmt$(b.val)}</div>` +
      `<div style="font-size:11px;color:var(--muted);margin-top:4px">${b.text}</div>` +
    `</div>`;

  // Everything else (excludes cat 41-44 — those live in their own subsection)
  const mainTasks = ipTasks.filter(t => !REPORT_CATS.has(t.catKey));
  const mainCount = mainTasks.length;
  const mainValue = mainTasks.reduce((s,t) => s + (t.fixedPrice||0), 0);
  const mainProjectCount = new Set(mainTasks.map(t => t.projId)).size;

  // ---- Helper: pill badge for an owed/in-progress/on-hold status ----------
  function statusBadge(st) {
    const map = {
      new:        { label:'New',         bg:'rgba(232,162,52,0.16)',  fg:'#e8a234' },
      inprogress: { label:'In Progress', bg:'rgba(76,175,125,0.16)',  fg:'#4caf7d' },
      prohold:    { label:'On Hold',     bg:'rgba(122,122,133,0.16)', fg:'#9a9aa5' },
      accthold:   { label:'Acct Hold',   bg:'rgba(122,122,133,0.16)', fg:'#9a9aa5' },
    };
    const m = map[st] || { label: st || '—', bg:'rgba(122,122,133,0.16)', fg:'#9a9aa5' };
    return `<span style="display:inline-block;padding:2px 9px;border-radius:999px;font-size:10.5px;font-weight:700;letter-spacing:.3px;background:${m.bg};color:${m.fg}">${m.label}</span>`;
  }

  // ---- Helper: age badge for a report/procedure row -----------------------
  // Days the item has been owed. Procedure age counts from job open (created);
  // report age counts from the day it became eligible. Gentle color escalation
  // flags items that have been sitting a while. Tooltip spells out the anchor
  // so the number is never ambiguous.
  function ageBadge(t) {
    const d = t.ageDays;
    if (d == null) return '<span style="color:var(--muted)">—</span>';
    const label = d === 0 ? 'today' : d + 'd';
    let color = 'var(--text)';
    if (d >= 45) color = 'var(--red)';
    else if (d >= 14) color = '#e8a234';
    const isProc = PROCEDURE_CATS.has(t.catKey);
    const tip = isProc
      ? 'Days since job opened — procedure created ' + (t.ageAnchor || '?')
      : (t.ageAnchor ? 'Days eligible — last scope item completed ' + t.ageAnchor : 'Eligible date unknown');
    return '<span title="' + tip.replace(/"/g, '&quot;') + '" style="font-family:\'JetBrains Mono\',monospace;font-size:11.5px;color:' + color + '">' + label + '</span>';
  }

  // ---- Helper: render a grouped-by-project table for a given task list ----
  // opts.showStatus → adds Type + Status columns (used by Reports & Procedures).
  function renderGroupedTable(tasks, emptyMsg, opts) {
    opts = opts || {};
    const showStatus = !!opts.showStatus;
    if (tasks.length === 0) {
      return `<div style="text-align:center;padding:32px;color:var(--muted);background:var(--surface2);border:1px solid var(--border);border-radius:10px;font-size:13px">${emptyMsg}</div>`;
    }

    // Group by project, preserving order by project name
    const groups = {};
    tasks.forEach(t => {
      if (!groups[t.projId]) {
        groups[t.projId] = {
          projId:     t.projId,
          projName:   t.projName,
          clientName: t.clientName,
          tasks:      [],
          subtotal:   0,
        };
      }
      groups[t.projId].tasks.push(t);
      groups[t.projId].subtotal += (t.fixedPrice || 0);
      const a = (t.ageDays == null ? -1 : t.ageDays);
      if (groups[t.projId].maxAge == null || a > groups[t.projId].maxAge) groups[t.projId].maxAge = a;
    });
    const ordered = Object.values(groups).sort((a,b) =>
      (opts.sortByAge ? (b.maxAge||-1) - (a.maxAge||-1) : 0) ||   // stalest job first
      (a.projName||'').localeCompare(b.projName||'')
    );

    let rows = '';
    ordered.forEach(g => {
      // Project header row
      rows += `
        <tr style="background:var(--surface2);border-top:1px solid var(--border);cursor:pointer" onclick="ipOpenProject('${g.projId}')" title="Open project">
          <td colspan="${showStatus ? 5 : 3}" style="padding:10px 14px">
            <div style="display:flex;align-items:center;gap:14px;flex-wrap:wrap">
              <div style="font-weight:600;font-size:13.5px;color:var(--text)">📁 ${escapeHtml(g.projName)}</div>
              <div style="font-size:11.5px;color:var(--muted)">${escapeHtml(g.clientName)}</div>
              <div style="font-size:11px;color:var(--muted)">${g.tasks.length} task${g.tasks.length!==1?'s':''}</div>
            </div>
          </td>
          <td style="padding:10px 14px;text-align:right;font-family:'JetBrains Mono',monospace;font-size:12.5px;color:var(--green);font-weight:600">${fmt$(g.subtotal)}</td>
        </tr>
      `;

      // Task rows under this project
      g.tasks.forEach(t => {
        const _hrsToDate = (typeof getHoursForTask === 'function') ? getHoursForTask(t.name, t.proj, t._id) : 0;
        const _budgetHrs = t.budgetHours || 0;
        const _overBudget = _budgetHrs > 0 && _hrsToDate > _budgetHrs;
        const _hrsDisplay = (_hrsToDate > 0 || _budgetHrs > 0)
          ? `<span style="color:${_overBudget ? 'var(--red)' : 'var(--text)'}">${_hrsToDate.toFixed(1)}h</span><span style="color:var(--muted)"> / ${_budgetHrs > 0 ? _budgetHrs.toFixed(0)+'h' : '—'}</span>`
          : '<span style="color:var(--muted)">—</span>';
        rows += `
          <tr style="border-top:1px solid var(--border)">
            <td style="padding:9px 14px 9px 32px;font-size:12.5px;color:var(--text)">↳ ${escapeHtml(t.name||'Untitled')}</td>
            ${showStatus
              ? `<td style="padding:9px 14px;font-size:11.5px;color:var(--muted);font-family:'JetBrains Mono',monospace">${escapeHtml(t.catKey || '—')}</td>
                 <td style="padding:9px 14px">${statusBadge(t.status)}</td>
                 <td style="padding:9px 14px;text-align:right">${ageBadge(t)}</td>`
              : `<td style="padding:9px 14px;font-size:11.5px;color:var(--muted);font-family:'JetBrains Mono',monospace">${escapeHtml(t.catKey || '—')}</td>`}
            <td style="padding:9px 14px;text-align:right;font-family:'JetBrains Mono',monospace;font-size:12px">${_hrsDisplay}</td>
            <td style="padding:9px 14px;text-align:right;font-family:'JetBrains Mono',monospace;font-size:12px;color:${t.fixedPrice>0?'var(--text)':'var(--muted)'}">${t.fixedPrice ? fmt$(t.fixedPrice) : '—'}</td>
          </tr>
        `;
      });
    });

    return `
      <div style="background:var(--surface);border:1px solid var(--border);border-radius:10px;overflow:hidden">
        <table style="width:100%;border-collapse:collapse">
          <thead>
            <tr style="background:var(--surface2)">
              <th style="text-align:left;padding:10px 14px;font-size:10.5px;font-weight:700;letter-spacing:.8px;text-transform:uppercase;color:var(--muted)">Task / Project</th>
              ${showStatus
                ? `<th style="text-align:left;padding:10px 14px;font-size:10.5px;font-weight:700;letter-spacing:.8px;text-transform:uppercase;color:var(--muted)">Cat</th>
                   <th style="text-align:left;padding:10px 14px;font-size:10.5px;font-weight:700;letter-spacing:.8px;text-transform:uppercase;color:var(--muted)">Status</th>
                   <th style="text-align:right;padding:10px 14px;font-size:10.5px;font-weight:700;letter-spacing:.8px;text-transform:uppercase;color:var(--muted)" title="Procedures: days since job opened. Reports: days since eligible.">Age</th>`
                : `<th style="text-align:left;padding:10px 14px;font-size:10.5px;font-weight:700;letter-spacing:.8px;text-transform:uppercase;color:var(--muted)">Cat</th>`}
              <th style="text-align:right;padding:10px 14px;font-size:10.5px;font-weight:700;letter-spacing:.8px;text-transform:uppercase;color:var(--muted)">Hours</th>
              <th style="text-align:right;padding:10px 14px;font-size:10.5px;font-weight:700;letter-spacing:.8px;text-transform:uppercase;color:var(--muted)">Price</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
    `;
  }

  el.innerHTML = `
    <div style="max-width:1180px">
      <!-- Header -->
      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:18px;flex-wrap:wrap;gap:10px">
        <div>
          <div style="font-family:'DM Serif Display',serif;font-size:22px;color:var(--text)">⏳ In-Progress Tasks</div>
          <div style="font-size:12px;color:var(--muted);margin-top:2px">All tasks currently in progress across open projects</div>
        </div>
        <button class="btn btn-ghost" style="font-size:12px" onclick="renderInProgressReport()">↻ Refresh</button>
      </div>

      <!-- Summary stats -->
      <div class="report-stat-grid">
        <div class="report-stat">
          <div class="report-stat-label">In-Progress Tasks</div>
          <div class="report-stat-val" style="color:#4caf7d">${totalCount}</div>
        </div>
        <div class="report-stat">
          <div class="report-stat-label">Active Projects</div>
          <div class="report-stat-val" style="color:var(--blue)">${projectCount}</div>
        </div>
        <div class="report-stat">
          <div class="report-stat-label">Total Value</div>
          <div class="report-stat-val" style="color:var(--amber);font-size:18px">${fmt$(totalValue)}</div>
        </div>
      </div>

      <!-- Main: Other In-Progress Tasks (excludes Cat 41-44) -->
      <div style="margin-top:8px">
        <div style="display:flex;align-items:baseline;gap:12px;margin-bottom:10px">
          <div style="font-family:'DM Serif Display',serif;font-size:17px;color:var(--text)">In-Progress Tasks</div>
          <div style="font-size:11.5px;color:var(--muted)">${mainCount} task${mainCount!==1?'s':''} across ${mainProjectCount} project${mainProjectCount!==1?'s':''} • ${fmt$(mainValue)}</div>
        </div>
        <div style="font-size:11.5px;color:var(--muted);margin-bottom:10px;font-style:italic">Excludes reports &amp; procedures (cat 41–44) — those are listed separately below.</div>
        ${renderGroupedTable(mainTasks, 'No in-progress tasks outside of reports &amp; procedures.')}
      </div>

      <!-- Subsection: Reports & Procedures (Cat 41-44) -->
      <div style="margin-top:28px">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:12px;flex-wrap:wrap">
          <div style="font-family:'DM Serif Display',serif;font-size:17px;color:var(--text)">📄 Reports & Procedures <span style="font-size:13px;color:var(--muted);font-family:'DM Sans',sans-serif">(Cat 41–44)</span></div>
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
            <button class="btn btn-ghost" style="font-size:11.5px;padding:5px 12px" onclick="rpToggleFilter()" title="Toggle which statuses show">
              Show: ${rpFilter === 'all' ? 'All' : 'New &amp; In progress'}&nbsp;&#x2699;
            </button>
            <button class="btn btn-ghost" style="font-size:11.5px;padding:5px 12px" onclick="rpToggleSort()" title="Toggle sort order">
              Sort: ${rpSort === 'age' ? 'Oldest first' : 'Project A–Z'}&nbsp;&#x21C5;
            </button>
          </div>
        </div>
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:12px;max-width:540px;margin-bottom:20px">
          ${rpStatCard('Reports (41 / 43)', _repB)}
          ${rpStatCard('Procedures (42 / 44)', _procB)}
        </div>
        <div style="font-size:11.5px;color:var(--muted);margin-bottom:20px;font-style:italic">Procedures appear once a job is open; reports appear once all other work in their scope (section, or whole job) is complete. Done items drop off.</div>

        <!-- Reports (41/43) -->
        <div style="margin-bottom:28px">
          <div style="font-family:'DM Serif Display',serif;font-size:15px;color:var(--text);margin-bottom:12px">📑 Reports <span style="font-size:12px;color:var(--muted);font-family:'DM Sans',sans-serif">(Cat 41 / 43)</span></div>
          ${renderGroupedTable(_repRows, rpFilter === 'active' ? 'No active reports — some may be on hold (switch Show to All).' : 'No reports owed or in progress.', { showStatus: true, sortByAge: rpSort === 'age' })}
        </div>

        <!-- Procedures (42/44) -->
        <div>
          <div style="font-family:'DM Serif Display',serif;font-size:15px;color:var(--text);margin-bottom:12px">📋 Procedures <span style="font-size:12px;color:var(--muted);font-family:'DM Sans',sans-serif">(Cat 42 / 44)</span></div>
          ${renderGroupedTable(_procRows, rpFilter === 'active' ? 'No active procedures — some may be on hold (switch Show to All).' : 'No procedures owed or in progress.', { showStatus: true, sortByAge: rpSort === 'age' })}
        </div>
      </div>
    </div>
  `;
}

// ---- Revenue Projection (Scheduled by month + Not Yet Scheduled) ----
// Uses the task-level schedule (schedule_blocks.task_id) to answer "when
// does this task's revenue land." A task's projected month = the LATEST
// schedule_blocks.end_date linked to it — revenue lands when the work
// finishes and becomes billable, not when it starts. A test that runs
// 8/28 → 9/8 is September revenue. Using the latest end (rather than the
// earliest) matters only for tasks covered by more than one block, e.g. a
// test split across two chamber sessions or a re-run: the money isn't
// billable until the last of those finishes. Tasks with no linked block at
// all (e.g. cat 96 teardown/ship, which structurally never gets a lab-room
// or equipment block) fall into "Not Yet Scheduled" rather than being
// silently dropped.
async function renderRevenueProjectionReport() {
  const el = document.getElementById('tab-revenue');
  if (!el) return;
  el.innerHTML = `<div style="padding:40px;text-align:center;color:var(--muted)">Loading…</div>`;

  const fmt$ = n => '$' + Math.round(n||0).toLocaleString('en-US');
  const REPORT_CATS = new Set(['41','42','43','44']);

  const openProjIds = new Set(
    projects.filter(p => (projectInfo[p.id]||{}).status !== 'closed').map(p => p.id)
  );

  const openTasks = taskStore.filter(t =>
    (t.status === 'new' || t.status === 'inprogress') &&
    openProjIds.has(t.proj) &&
    !REPORT_CATS.has((t.salesCat||'').toString().trim())
  );

  // Pull every schedule block linked to a task OR a section, plus its flag —
  // reschedule-flagged blocks never count as real coverage (that flag means
  // "this fell through, needs a new one"), so they're excluded from the
  // earliest-date maps below and instead tracked separately to tag tasks
  // that specifically need rescheduling, vs. plain never-scheduled.
  let blockRows = [];
  if (sb) {
    const { data, error } = await sb.from('schedule_blocks')
      .select('task_id, section_id, task_ids, start_date, end_date, flag')
      .or('task_id.not.is.null,section_id.not.is.null,task_ids.not.is.null');
    if (error) console.error('renderRevenueProjectionReport:', error);
    blockRows = data || [];
  }

  const coverageRows  = blockRows.filter(r => r.flag !== 'reschedule');
  const rescheduleRows = blockRows.filter(r => r.flag === 'reschedule');

  // Latest end_date per task_id / section_id, from valid coverage only.
  // A multi-task block (task_ids) contributes its date to every task in the
  // array, same as a single task_id block contributes to just the one.
  // end_date falls back to start_date for any legacy single-day block that
  // was written without one.
  const blockEnd = r => r.end_date || r.start_date || null;
  const latestEndByTask = {};
  const latestEndBySection = {};
  coverageRows.forEach(r => {
    const d = blockEnd(r);
    if (!d) return;
    if (r.task_id && (!latestEndByTask[r.task_id] || d > latestEndByTask[r.task_id])) {
      latestEndByTask[r.task_id] = d;
    }
    if (r.section_id && (!latestEndBySection[r.section_id] || d > latestEndBySection[r.section_id])) {
      latestEndBySection[r.section_id] = d;
    }
    if (r.task_ids && r.task_ids.length) {
      r.task_ids.forEach(tid => {
        if (!latestEndByTask[tid] || d > latestEndByTask[tid]) latestEndByTask[tid] = d;
      });
    }
  });

  // Tasks/sections whose ONLY relevant block(s) are reschedule-flagged —
  // used purely to tag the "Not Yet Scheduled" row, not to place a month.
  const needsRescheduleTaskIds = new Set(rescheduleRows.filter(r => r.task_id).map(r => r.task_id));
  const needsRescheduleSectionIds = new Set(rescheduleRows.filter(r => r.section_id).map(r => r.section_id));
  rescheduleRows.filter(r => r.task_ids && r.task_ids.length).forEach(r => r.task_ids.forEach(tid => needsRescheduleTaskIds.add(tid)));

  const decorated = openTasks.map(t => {
    const proj = projects.find(p => p.id === t.proj) || {};
    const info = projectInfo[t.proj] || {};
    // Task's own block wins; otherwise fall back to the end of its section's
    // schedule (this is what places cat 96 teardown/ship, which never gets a
    // block of its own — it can't happen before the section's last block ends).
    const sched = latestEndByTask[t._id]
      || (t.sectionId ? latestEndBySection[t.sectionId] : null)
      || null;
    const needsReschedule = !sched && (
      needsRescheduleTaskIds.has(t._id) ||
      (t.sectionId && needsRescheduleSectionIds.has(t.sectionId))
    );
    return {
      ...t,
      projName: proj.name || '—',
      scheduledEnd: sched,                             // YYYY-MM-DD, last day of work
      scheduledMonth: sched ? sched.slice(0,7) : null, // YYYY-MM, month revenue lands
      needsReschedule,
    };
  });

  const scheduled   = decorated.filter(t => t.scheduledMonth);
  const unscheduled = decorated.filter(t => !t.scheduledMonth);

  const scheduledValue   = scheduled.reduce((s,t) => s + (t.fixedPrice||0), 0);
  const unscheduledValue = unscheduled.reduce((s,t) => s + (t.fixedPrice||0), 0);
  const totalValue       = scheduledValue + unscheduledValue;

  // Group scheduled tasks by month, chronological
  const byMonth = {};
  scheduled.forEach(t => {
    if (!byMonth[t.scheduledMonth]) byMonth[t.scheduledMonth] = [];
    byMonth[t.scheduledMonth].push(t);
  });
  const months = Object.keys(byMonth).sort();

  const monthLabel = ym => {
    const [y,m] = ym.split('-').map(Number);
    return new Date(y, m-1, 1).toLocaleString('default', { month: 'long', year: 'numeric' });
  };

  const taskRow = t => `
    <tr>
      <td style="padding:6px 14px 6px 30px;font-size:12.5px;color:var(--text)">
        <div>${t.name||''}${t.needsReschedule ? ' <span style="font-size:10.5px;font-weight:600;color:var(--amber);background:rgba(201,168,0,0.12);padding:1px 6px;border-radius:4px;margin-left:4px">&#x21BB; Needs rescheduled</span>' : ''}</div>
      </td>
      <td style="padding:8px 14px;font-size:12px;color:var(--muted);text-align:right">${t.salesCat||'—'}</td>
      <td style="padding:8px 14px;font-size:12px;color:var(--muted);text-align:right">${t.scheduledEnd||'—'}</td>
      <td style="text-align:right;padding:8px 14px;font-family:'JetBrains Mono',monospace;font-size:12px;color:var(--muted);font-weight:500">${fmt$(t.fixedPrice)}</td>
    </tr>`;

  // Group a task list by job number (project name), jobs ascending, tasks
  // within a job by finish date then category. Each job gets a header row
  // with its subtotal; task rows sit indented beneath it.
  const jobGroupedRows = list => {
    const byJob = {};
    list.forEach(t => { (byJob[t.proj] = byJob[t.proj] || []).push(t); });
    return Object.values(byJob)
      .sort((a,b) => String(a[0].projName).localeCompare(String(b[0].projName), undefined, { numeric: true }))
      .map(tasks => {
        tasks.sort((a,b) =>
          String(a.scheduledEnd||'').localeCompare(String(b.scheduledEnd||'')) ||
          String(a.salesCat||'').localeCompare(String(b.salesCat||''), undefined, { numeric: true }));
        const jobVal = tasks.reduce((s,t) => s + (t.fixedPrice||0), 0);
        return `
    <tr style="background:rgba(46,158,98,0.12);border-top:1px solid var(--border)">
      <td colspan="3" style="padding:9px 14px;font-family:'JetBrains Mono',monospace;font-size:12.5px;font-weight:700;color:var(--green)">
        <span style="cursor:pointer" onclick="ipOpenProject('${tasks[0].proj}')">${escapeHtml(tasks[0].projName)}</span>
        <span style="font-family:'DM Sans',sans-serif;font-weight:400;font-size:11px;color:var(--green);margin-left:6px">· ${tasks.length} task${tasks.length!==1?'s':''}</span>
      </td>
      <td style="text-align:right;padding:9px 14px;font-family:'JetBrains Mono',monospace;font-size:14.5px;color:var(--green);font-weight:700">${fmt$(jobVal)}</td>
    </tr>` + tasks.map(taskRow).join('');
      }).join('');
  };

  const tableHead = `
    <thead>
      <tr>
        <th style="text-align:left;padding:10px 14px;font-size:10.5px;font-weight:700;letter-spacing:.8px;text-transform:uppercase;color:var(--muted)">Job / Task</th>
        <th style="text-align:right;padding:10px 14px;font-size:10.5px;font-weight:700;letter-spacing:.8px;text-transform:uppercase;color:var(--muted)">Cat</th>
        <th style="text-align:right;padding:10px 14px;font-size:10.5px;font-weight:700;letter-spacing:.8px;text-transform:uppercase;color:var(--muted)">Finishes</th>
        <th style="text-align:right;padding:10px 14px;font-size:10.5px;font-weight:700;letter-spacing:.8px;text-transform:uppercase;color:var(--muted)">Price</th>
      </tr>
    </thead>`;

  const monthSections = months.map(ym => {
    const list = byMonth[ym];
    const val = list.reduce((s,t) => s + (t.fixedPrice||0), 0);
    return `
      <div style="margin-bottom:24px">
        <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:10px">
          <div style="font-family:'DM Serif Display',serif;font-size:15px;color:var(--text)">${monthLabel(ym)}</div>
          <div style="font-size:12.5px;color:var(--muted)">${list.length} task${list.length!==1?'s':''} · <span style="color:var(--green);font-weight:600">${fmt$(val)}</span></div>
        </div>
        <div style="background:var(--surface2);border:1px solid var(--border);border-radius:10px;overflow:hidden">
          <table style="width:100%;border-collapse:collapse">
            ${tableHead}
            <tbody>${jobGroupedRows(list)}</tbody>
          </table>
        </div>
      </div>`;
  }).join('') || `<div style="padding:24px;text-align:center;color:var(--muted);font-size:13px">No scheduled tasks with projected revenue.</div>`;

  const unscheduledSection = `
    <div style="margin-top:8px">
      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:10px">
        <div style="font-family:'DM Serif Display',serif;font-size:15px;color:var(--text)">Not Yet Scheduled</div>
        <div style="font-size:12.5px;color:var(--muted)">${unscheduled.length} task${unscheduled.length!==1?'s':''} · <span style="color:var(--amber);font-weight:600">${fmt$(unscheduledValue)}</span></div>
      </div>
      <div style="font-size:11.5px;color:var(--muted);margin-bottom:10px;font-style:italic">In-progress or new tasks with no linked schedule block yet — includes work that never gets a lab/room block (e.g. teardown &amp; ship), so this total won't reach zero even when scheduling is fully caught up.</div>
      <div style="background:var(--surface2);border:1px solid var(--border);border-radius:10px;overflow:hidden">
        <table style="width:100%;border-collapse:collapse">
          ${tableHead}
          <tbody>${unscheduled.length ? jobGroupedRows(unscheduled) : `<tr><td colspan="4" style="padding:20px;text-align:center;color:var(--muted);font-size:12.5px">Everything's scheduled.</td></tr>`}</tbody>
        </table>
      </div>
    </div>`;

  el.innerHTML = `
    <div style="max-width:1180px">
      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:18px;flex-wrap:wrap;gap:10px">
        <div>
          <div style="font-family:'DM Serif Display',serif;font-size:22px;color:var(--text)">📈 Revenue Projection</div>
          <div style="font-size:12px;color:var(--muted);margin-top:2px">Open-project task value, grouped by the month the work finishes</div>
        </div>
        <button class="btn btn-ghost" style="font-size:12px" onclick="renderRevenueProjectionReport()">↻ Refresh</button>
      </div>

      <div class="report-stat-grid">
        <div class="report-stat">
          <div class="report-stat-label">Scheduled</div>
          <div class="report-stat-val" style="color:var(--green);font-size:18px">${fmt$(scheduledValue)}</div>
        </div>
        <div class="report-stat">
          <div class="report-stat-label">Not Yet Scheduled</div>
          <div class="report-stat-val" style="color:var(--amber);font-size:18px">${fmt$(unscheduledValue)}</div>
        </div>
        <div class="report-stat">
          <div class="report-stat-label">Total Open Value</div>
          <div class="report-stat-val" style="color:var(--blue);font-size:18px">${fmt$(totalValue)}</div>
        </div>
      </div>

      <div style="margin-top:8px">
        ${monthSections}
      </div>

      ${unscheduledSection}
    </div>
  `;
}

// Helper to navigate from a project header row into the project detail view
function ipOpenProject(id) {
  var n = document.getElementById('navProjects');
  if (n) n.click();
  setTimeout(function(){ if (typeof selectProject === 'function') selectProject(id); }, 50);
}

// HTML-escape helper (defined locally so this report can stand alone if moved)
function escapeHtml(s) {
  return String(s == null ? '' : s)
    .replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')
    .replace(/"/g,'&quot;').replace(/'/g,'&#39;');
}

// ── Tasks Report ─────────────────────────────────────────────────────────
function renderReportsTasks() {
  const el = document.getElementById('tab-tasks');
  if (!el) return;

  const byEmployee = {};
  employees.forEach(e => { byEmployee[e.initials] = { name:e.name, color:e.color, total:0, done:0, overdue:0 }; });
  taskStore.forEach(t => {
    const k = t.assign;
    if (!byEmployee[k]) byEmployee[k] = { name:k||'Unassigned', color:'#555', total:0, done:0, overdue:0 };
    byEmployee[k].total++;
    if (t.done || t.status==='complete' || t.status==='billed') byEmployee[k].done++;
    if (t.overdue && !t.done) byEmployee[k].overdue++;
  });

  const empKeys = Object.keys(byEmployee).filter(k => byEmployee[k].total > 0);
  el.innerHTML = `
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:20px">
      <div class="report-card">
        <div class="report-card-title">&#x1F4CB; Tasks by Employee</div>
        <canvas id="chartTasksByEmp" height="260"></canvas>
      </div>
      <div class="report-card">
        <div class="report-card-title">&#x1F6A8; Overdue Tasks by Employee</div>
        <canvas id="chartOverdueByEmp" height="260"></canvas>
      </div>
    </div>
    <div class="report-card" style="margin-top:0">
      <div class="report-card-title">&#x1F4CB; Task Detail by Employee</div>
      <table class="ai-report-table">
        <thead><tr><th>Employee</th><th>Total</th><th>Done</th><th>Active</th><th>Overdue</th><th>Completion</th></tr></thead>
        <tbody>${empKeys.map(k => {
          const e = byEmployee[k];
          const pct = e.total > 0 ? Math.round(e.done/e.total*100) : 0;
          return `<tr>
            <td><div style="display:flex;align-items:center;gap:8px"><div class="itt-av" style="background:${e.color};width:22px;height:22px;font-size:9px">${k||'?'}</div>${e.name}</div></td>
            <td style="font-family:'JetBrains Mono',monospace">${e.total}</td>
            <td style="color:var(--green);font-family:'JetBrains Mono',monospace">${e.done}</td>
            <td style="font-family:'JetBrains Mono',monospace">${e.total-e.done}</td>
            <td style="color:${e.overdue>0?'var(--red)':'var(--muted)'};font-family:'JetBrains Mono',monospace">${e.overdue}</td>
            <td><div style="display:flex;align-items:center;gap:8px"><div style="flex:1;height:6px;background:var(--border);border-radius:3px"><div style="width:${pct}%;height:100%;background:var(--green);border-radius:3px"></div></div><span style="font-size:11px;font-family:'JetBrains Mono',monospace;color:var(--muted)">${pct}%</span></div></td>
          </tr>`;
        }).join('')}</tbody>
      </table>
    </div>
  `;

  setTimeout(() => {
    new Chart(document.getElementById('chartTasksByEmp'), {
      type: 'bar',
      data: {
        labels: empKeys.map(k => byEmployee[k].name.split(' ')[0]),
        datasets: [
          { label:'Done', data: empKeys.map(k=>byEmployee[k].done), backgroundColor:'#4caf7dcc', borderRadius:4 },
          { label:'Active', data: empKeys.map(k=>byEmployee[k].total-byEmployee[k].done), backgroundColor:'#5b9cf6cc', borderRadius:4 }
        ]
      },
      options: { responsive:true, plugins:{ legend:{labels:{color:'#9a9aaa',font:{size:11}}} }, scales:{ x:{stacked:true,ticks:{color:'#9a9aaa',font:{size:10}},grid:{display:false}}, y:{stacked:true,ticks:{color:'#9a9aaa',font:{size:10}},grid:{color:'rgba(255,255,255,0.05)'}} } }
    });
    new Chart(document.getElementById('chartOverdueByEmp'), {
      type: 'bar',
      data: {
        labels: empKeys.map(k => byEmployee[k].name.split(' ')[0]),
        datasets: [{ label:'Overdue', data: empKeys.map(k=>byEmployee[k].overdue), backgroundColor: empKeys.map(k=>byEmployee[k].overdue>0?'#e05c5ccc':'#7a7a8555'), borderRadius:4 }]
      },
      options: { responsive:true, plugins:{ legend:{display:false} }, scales:{ x:{ticks:{color:'#9a9aaa',font:{size:10}},grid:{display:false}}, y:{ticks:{color:'#9a9aaa',font:{size:10},stepSize:1},grid:{color:'rgba(255,255,255,0.05)'}} } }
    });
  }, 50);
}

// ── Employees Report ─────────────────────────────────────────────────────
function empReportSetYear(y){var el=document.getElementById('tab-employees');if(el){el.dataset.filterYear=y;renderReportsEmployees();}}

function renderReportsEmployees() {
  const el = document.getElementById('tab-employees');
  if (!el) return;

  const activeEmps = employees.filter(e => e.isActive !== false && !e.isOwner);

  const monthSet = new Set();
  Object.keys(tsData).forEach(k => {
    if (k.startsWith('oh_')) return;
    const parts = k.split('|');
    if (parts.length !== 2 || !parts[1] || parts[1].length < 7) return;
    monthSet.add(parts[1].slice(0, 7));
  });
  const months = [...monthSet].sort();

  if (months.length === 0) {
    el.innerHTML = '<div style="color:var(--muted);padding:40px;text-align:center">No timesheet data available.</div>';
    return;
  }

  function getMonthHours(empId, yearMonth) {
    let total = 0;
    Object.keys(tsData).forEach(k => {
      if (!k.startsWith(empId + '|')) return;
      const weekDate = k.split('|')[1];
      if (!weekDate || weekDate.slice(0, 7) !== yearMonth) return;
      const rows = tsData[k];
      if (!Array.isArray(rows)) return;
      rows.forEach(r => {
        if (r.hours) total += Object.values(r.hours).reduce((s, h) => s + (parseFloat(h) || 0), 0);
      });
    });
    Object.keys(tsData).forEach(k => {
      if (!k.startsWith('oh_' + empId + '|')) return;
      const weekDate = k.split('|')[1];
      if (!weekDate || weekDate.slice(0, 7) !== yearMonth) return;
      const ohData = tsData[k];
      if (!ohData || typeof ohData !== 'object') return;
      Object.values(ohData).forEach(dayMap => {
        if (dayMap && typeof dayMap === 'object') {
          Object.values(dayMap).forEach(h => { total += parseFloat(h) || 0; });
        }
      });
    });
    return total;
  }

  const fmtMonth = ym => {
    const [y, m] = ym.split('-');
    return new Date(+y, +m - 1, 1).toLocaleDateString('en-US', { month: 'short', year: 'numeric' });
  };

  const currentYear = new Date().getFullYear();
  const allYears = [...new Set(months.map(m => m.slice(0, 4)))].sort().reverse();
  const selYear = el.dataset.filterYear || String(currentYear);
  el.dataset.filterYear = selYear;
  const filteredMonths = months.filter(m => m.startsWith(selYear));

  const sortedEmps = [...activeEmps].sort((a, b) => a.name.localeCompare(b.name));
  const colTotals = {};
  filteredMonths.forEach(m => { colTotals[m] = 0; });
  let grandTotal = 0;

  const empHours = sortedEmps.map(emp => {
    const monthHours = {};
    let empYTD = 0;
    filteredMonths.forEach(m => {
      const h = getMonthHours(emp.id, m);
      monthHours[m] = h;
      colTotals[m] += h;
      empYTD += h;
      grandTotal += h;
    });
    return { emp, monthHours, empYTD };
  });

  let yearOpts = allYears.map(y => '<option value="' + y + '"' + (y === selYear ? ' selected' : '') + '>' + y + '</option>').join('');
  let headCols = filteredMonths.map(m => '<th style="padding:10px 12px;text-align:center;font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;color:var(--muted);border-bottom:1px solid var(--border);white-space:nowrap">' + fmtMonth(m) + '</th>').join('');

  let bodyHtml = '';
  empHours.forEach(function(item, idx) {
    const emp = item.emp, monthHours = item.monthHours, empYTD = item.empYTD;
    const bg = idx % 2 === 1 ? 'var(--surface)' : '';
    const bgOut = idx % 2 === 1 ? 'var(--surface)' : '';
    let cells = filteredMonths.map(function(m) {
      const h = monthHours[m];
      return '<td style="padding:10px 12px;text-align:center;border-bottom:1px solid var(--border);font-family:JetBrains Mono,monospace;font-size:12px;color:' + (h === 0 ? 'var(--muted)' : 'var(--text)') + '">' + (h > 0 ? h.toFixed(1) : '&mdash;') + '</td>';
    }).join('');
    bodyHtml += '<tr style="' + (bg ? 'background:' + bg : '') + '">' +
      '<td style="padding:10px 16px;border-bottom:1px solid var(--border)">' +
        '<div style="display:flex;align-items:center;gap:8px">' +
          '<div style="width:28px;height:28px;border-radius:50%;background:' + emp.color + ';display:flex;align-items:center;justify-content:center;font-size:10px;font-weight:700;color:#fff;flex-shrink:0">' + emp.initials + '</div>' +
          '<div><div style="font-size:13px;font-weight:500;color:var(--text)">' + emp.name + '</div>' +
          (emp.dept ? '<div style="font-size:10px;color:var(--muted)">' + emp.dept + '</div>' : '') + '</div>' +
        '</div></td>' +
      cells +
      '<td style="padding:10px 12px;text-align:center;border-bottom:1px solid var(--border);border-left:1px solid var(--border);font-family:JetBrains Mono,monospace;font-size:13px;font-weight:700;color:var(--amber)">' + (empYTD > 0 ? empYTD.toFixed(1) : '&mdash;') + '</td></tr>';
  });

  let footCols = filteredMonths.map(function(m) {
    return '<td style="padding:10px 12px;text-align:center;font-family:JetBrains Mono,monospace;font-size:13px;font-weight:700;color:var(--amber);border-top:2px solid var(--border)">' + (colTotals[m] > 0 ? colTotals[m].toFixed(1) : '&mdash;') + '</td>';
  }).join('');

  el.innerHTML = '<div style="max-width:1200px">' +
    '<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:20px;flex-wrap:wrap;gap:10px">' +
      '<div><div style="font-family:DM Serif Display,serif;font-size:22px;color:var(--text)">&#x1F465; Employee Hours</div>' +
      '<div style="font-size:12px;color:var(--muted);margin-top:2px">Monthly hours per employee</div></div>' +
      '<select onchange="empReportSetYear(this.value)" ' +
        'style="background:var(--surface2);border:1px solid var(--border);border-radius:8px;padding:6px 12px;font-size:12px;color:var(--text)">' +
        yearOpts + '</select></div>' +
    '<div style="overflow-x:auto;border-radius:10px;border:1px solid var(--border)">' +
      '<table style="width:100%;border-collapse:collapse;min-width:600px">' +
        '<thead><tr style="background:var(--surface)">' +
          '<th style="padding:10px 16px;text-align:left;font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;color:var(--muted);border-bottom:1px solid var(--border);min-width:160px">Employee</th>' +
          headCols +
          '<th style="padding:10px 12px;text-align:center;font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;color:var(--amber);border-bottom:1px solid var(--border);border-left:1px solid var(--border)">YTD Total</th>' +
        '</tr></thead>' +
        '<tbody>' + bodyHtml + '</tbody>' +
        '<tfoot><tr style="background:var(--surface)">' +
          '<td style="padding:10px 16px;font-size:11px;font-weight:700;letter-spacing:.8px;text-transform:uppercase;color:var(--muted)">Total</td>' +
          footCols +
          '<td style="padding:10px 12px;text-align:center;font-family:JetBrains Mono,monospace;font-size:14px;font-weight:700;color:var(--amber);border-top:2px solid var(--border);border-left:1px solid var(--border)">' + grandTotal.toFixed(1) + '</td>' +
        '</tr></tfoot>' +
      '</table></div></div>';
}

// ===== STALE PROJECTS REPORT =====
// ===== STALE PROJECTS REPORT =====
async function renderStaleProjects() {
  const el = document.getElementById('tab-stale');
  if (!el) return;

  const days = parseInt(el.dataset.days || '45');
  el.dataset.days = days;

  el.innerHTML = '<div style="color:var(--muted);padding:40px;text-align:center">&#x23F3; Loading activity data...</div>';

  // Read N-job filter toggle state
  const hideNJobs = el.dataset.hideNJobs !== 'false'; // default: true (hidden)
  el.dataset.hideNJobs = String(hideNJobs);

  // Open (non-closed) projects only, optionally excluding N-jobs
  const openProjects = projects.filter(p => {
    const st = (projectInfo[p.id] || {}).status;
    if (st === 'closed') return false;
    if (p.is_internal) return false;
    if (hideNJobs && /^N\d/i.test(p.name)) return false;
    return true;
  });

  const cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - days);
  const cutoffStr = cutoff.toISOString().split('T')[0];

  // Fetch last activity_log entry per project
  let lastActivity = {}; // projId -> { date, description }

  try {
    if (sb && openProjects.length > 0) {
      const projIds = openProjects.map(p => p.id);

      // Get most recent activity_log entry per project
      const { data: logRows } = await sb.from('activity_log')
        .select('record_id, created_at, field_changed, new_value, employee_name, record_type, record_label')
        .in('record_id', projIds)
        .order('created_at', { ascending: false })
        .limit(2000);

      (logRows || []).forEach(r => {
        if (!lastActivity[r.record_id] || r.created_at > lastActivity[r.record_id].date) {
          const isSnooze = (r.field_changed || '').toLowerCase() === 'reviewed - snoozed';
          lastActivity[r.record_id] = {
            date: r.created_at,
            desc: isSnooze
              ? (r.employee_name || 'Unknown') + ' snoozed this project'
              : (r.employee_name || 'Unknown') + ' updated ' + (r.field_changed || 'field') + (r.new_value ? ' to "' + String(r.new_value).slice(0, 40) + '"' : ''),
            type: isSnooze ? 'snooze' : 'log'
          };
        }
      });

      // Also check task activity_log entries — batch in chunks of 100 to avoid URL-too-long
      const projIdSet = new Set(projIds);
      const taskIds = taskStore.filter(t => projIdSet.has(t.proj)).map(t => t._id);
      if (taskIds.length > 0) {
        const CHUNK = 100;
        for (let i = 0; i < taskIds.length; i += CHUNK) {
          const chunk = taskIds.slice(i, i + CHUNK);
          const { data: taskLogRows } = await sb.from('activity_log')
            .select('record_id, created_at, field_changed, new_value, employee_name')
            .in('record_id', chunk)
            .order('created_at', { ascending: false })
            .limit(500);

          (taskLogRows || []).forEach(r => {
            const task = taskStore.find(t => t._id === r.record_id);
            if (!task) return;
            const projId = task.proj;
            if (!lastActivity[projId] || r.created_at > lastActivity[projId].date) {
              lastActivity[projId] = {
                date: r.created_at,
                desc: (r.employee_name || 'Unknown') + ' updated task "' + task.name.slice(0, 40) + '"',
                type: 'task'
              };
            }
          });
        }
      }

      // Also check chatter
      const { data: chatRows } = await sb.from('chatter')
        .select('proj_id, created_at, author_name, text')
        .in('proj_id', projIds)
        .order('created_at', { ascending: false })
        .limit(1000);

      (chatRows || []).forEach(r => {
        if (!lastActivity[r.proj_id] || r.created_at > lastActivity[r.proj_id].date) {
          lastActivity[r.proj_id] = {
            date: r.created_at,
            desc: (r.author_name || 'Unknown') + ' posted: "' + String(r.text || '').slice(0, 60) + '"',
            type: 'chatter'
          };
        }
      });
    }
  } catch(e) {
    console.warn('Stale projects query error:', e);
  }

  const now = new Date();
  const daysSince = date => Math.floor((now - new Date(date)) / 86400000);
  const fmtDate = d => new Date(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  const typeIcon = t => t === 'chatter' ? '&#x1F4AC;' : t === 'task' ? '&#x2705;' : t === 'snooze' ? '&#x1F515;' : '&#x1F4CB;';

  // Build stale list
  const staleRows = openProjects.map(p => {
    const act = lastActivity[p.id];
    const lastDate = act ? act.date : (p.createdAt || null);
    const age = lastDate ? daysSince(lastDate) : 9999;
    const info = projectInfo[p.id] || {};
    return { p, act, lastDate, age, info };
  }).filter(r => r.age >= days)
    .sort((a, b) => b.age - a.age);

  const statusColors = {
    jobprep: '#e8a234', active: '#4caf7d', inprogress: '#4caf7d',
    prohold: '#e05c5c', accthold: '#e05c5c', complete: '#888899',
    cancelled: '#5b7fa6', billed: '#c084fc'
  };
  const statusLabels = {
    jobprep: 'Procedure', active: 'Active', inprogress: 'In Progress',
    prohold: 'Production Hold', accthold: 'Accounting Hold',
    complete: 'Complete', cancelled: 'Cancelled', billed: 'Billed'
  };

  let dayOptions = [14, 30, 45, 60, 90, 120].map(d =>
    '<option value="' + d + '"' + (d === days ? ' selected' : '') + '>' + d + ' days</option>'
  ).join('');

  let rows = '';
  if (staleRows.length === 0) {
    rows = '<tr><td colspan="6" style="padding:48px;text-align:center;color:var(--muted)">' +
      '<div style="font-size:32px;margin-bottom:12px">&#x2705;</div>' +
      '<div style="font-size:14px;font-weight:600;color:var(--text)">All projects have recent activity!</div>' +
      '<div style="font-size:12px;margin-top:4px">No projects found without activity in the last ' + days + ' days.</div>' +
      '</td></tr>';
  } else {
    staleRows.forEach(function(r) {
      const st = r.info.status || 'active';
      const stColor = statusColors[st] || '#888';
      const stLabel = statusLabels[st] || st;
      const ageBg = r.age >= 120 ? 'var(--red)' : r.age >= 90 ? '#e8a234' : r.age >= 60 ? '#5b9cf6' : 'var(--muted)';
      rows += '<tr style="border-bottom:1px solid var(--border);cursor:pointer" onclick="staleOpenProject(\'' + r.p.id + '\')">' +
        '<td style="padding:11px 14px">' +
          '<div style="font-size:13px;font-weight:600;color:var(--text)">' + (r.p.emoji ? r.p.emoji + ' ' : '') + r.p.name + '</div>' +
          '<div style="font-size:11px;color:var(--muted);margin-top:2px">' + (r.info.clientName || r.info.client || '') + '</div>' +
        '</td>' +
        '<td style="padding:11px 14px">' +
          '<span style="font-size:11px;font-weight:600;padding:2px 8px;border-radius:4px;background:' + stColor + '22;color:' + stColor + '">' + stLabel + '</span>' +
        '</td>' +
        '<td style="padding:11px 14px;text-align:center">' +
          '<span style="font-family:JetBrains Mono,monospace;font-size:13px;font-weight:700;color:' + ageBg + '">' + r.age + 'd</span>' +
        '</td>' +
        '<td style="padding:11px 14px;font-size:12px;color:var(--muted)">' +
          (r.lastDate ? fmtDate(r.lastDate) : '&mdash;') +
        '</td>' +
        '<td style="padding:11px 14px;font-size:11px;color:var(--muted);max-width:260px">' +
          (r.act ? typeIcon(r.act.type) + ' ' + r.act.desc : '<span style="color:var(--border)">No activity recorded</span>') +
        '</td>' +
        '<td style="padding:11px 14px;text-align:center;cursor:default" onclick="event.stopPropagation()">' +
          '<button onclick="staleSnooze(\'' + r.p.id + '\', \'' + (r.p.name||'').replace(/'/g, "\\\'") + '\', event)" title="Mark as reviewed - hides from list until next stale check" style="background:var(--surface2);border:1.5px solid var(--border);border-radius:6px;color:var(--muted);font-family:DM Sans,sans-serif;font-size:11px;padding:4px 10px;cursor:pointer;font-weight:600;white-space:nowrap" onmouseover="this.style.borderColor=\'var(--blue)\';this.style.color=\'var(--blue)\'" onmouseout="this.style.borderColor=\'var(--border)\';this.style.color=\'var(--muted)\'">&#x1F515; Snooze</button>' +
        '</td>' +
      '</tr>';
    });
  }

  el.innerHTML =
    '<div style="max-width:1100px">' +
      '<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:20px;flex-wrap:wrap;gap:12px">' +
        '<div>' +
          '<div style="font-family:DM Serif Display,serif;font-size:22px;color:var(--text)">&#x1F4A4; Stale Projects</div>' +
          '<div style="font-size:12px;color:var(--muted);margin-top:2px">Open projects with no recorded activity in the selected period</div>' +
        '</div>' +
        '<div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">' +
          '<span style="font-size:12px;color:var(--muted)">No activity for:</span>' +
          '<select onchange="staleSetDays(this.value)" style="background:var(--surface2);border:1.5px solid var(--border);border-radius:6px;color:var(--text);font-family:DM Sans,sans-serif;font-size:13px;padding:5px 10px;outline:none;cursor:pointer">' +
            dayOptions +
          '</select>' +
          '<button onclick="staleToggleNJobs()" style="background:' + (hideNJobs ? 'rgba(91,156,246,0.15)' : 'var(--surface2)') + ';border:1.5px solid ' + (hideNJobs ? 'var(--blue)' : 'var(--border)') + ';border-radius:6px;color:' + (hideNJobs ? 'var(--blue)' : 'var(--muted)') + ';font-family:DM Sans,sans-serif;font-size:12px;padding:5px 12px;cursor:pointer;font-weight:600">' +
            (hideNJobs ? '&#x1F6AB; N-Jobs Hidden' : '&#x1F441; Show N-Jobs') +
          '</button>' +
          '<span style="font-size:12px;color:var(--muted);font-family:JetBrains Mono,monospace">' + staleRows.length + ' project' + (staleRows.length !== 1 ? 's' : '') + '</span>' +
        '</div>' +
      '</div>' +
      '<div style="background:var(--surface);border:1px solid var(--border);border-radius:10px;overflow:hidden">' +
        '<table style="width:100%;border-collapse:collapse">' +
          '<thead><tr style="background:var(--surface2);border-bottom:2px solid var(--border)">' +
            '<th style="text-align:left;padding:10px 14px;font-size:10px;font-weight:700;letter-spacing:.8px;text-transform:uppercase;color:var(--muted)">Project</th>' +
            '<th style="text-align:left;padding:10px 14px;font-size:10px;font-weight:700;letter-spacing:.8px;text-transform:uppercase;color:var(--muted)">Status</th>' +
            '<th style="text-align:center;padding:10px 14px;font-size:10px;font-weight:700;letter-spacing:.8px;text-transform:uppercase;color:var(--muted)">Days Silent</th>' +
            '<th style="text-align:left;padding:10px 14px;font-size:10px;font-weight:700;letter-spacing:.8px;text-transform:uppercase;color:var(--muted)">Last Activity</th>' +
            '<th style="text-align:left;padding:10px 14px;font-size:10px;font-weight:700;letter-spacing:.8px;text-transform:uppercase;color:var(--muted)">What Happened</th>' +
            '<th style="text-align:center;padding:10px 14px;font-size:10px;font-weight:700;letter-spacing:.8px;text-transform:uppercase;color:var(--muted)">Action</th>' +
          '</tr></thead>' +
          '<tbody>' + rows + '</tbody>' +
        '</table>' +
      '</div>' +
    '</div>';
}

function staleOpenProject(id){var n=document.getElementById('navProjects');if(n)n.click();setTimeout(function(){selectProject(id);},50);}

function staleSetDays(val) {
  const el = document.getElementById('tab-stale');
  if (el) { el.dataset.days = val; renderStaleProjects(); }
}

function staleToggleNJobs() {
  const el = document.getElementById('tab-stale');
  if (!el) return;
  const current = el.dataset.hideNJobs !== 'false';
  el.dataset.hideNJobs = String(!current);
  renderStaleProjects();
}

async function staleSnooze(projId, projName, ev) {
  if (ev) ev.stopPropagation();
  if (!sb || !currentEmployee) {
    alert('Not signed in.');
    return;
  }
  // Use the existing logActivity helper from admin.js — same activity_log
  // schema as everything else, ensures the entry will be picked up by the
  // stale-projects activity scan and reset the clock for this project.
  try {
    await logActivity('project', projId, projName || '(unnamed)', 'reviewed - snoozed');
    renderStaleProjects();
  } catch(e) {
    console.warn('Snooze error:', e);
    alert('Could not snooze project: ' + (e.message || e));
  }
}


// ===== AI BUSINESS INTELLIGENCE =====
// ===== AI BUSINESS INTELLIGENCE =====
let aiConversationHistory = [];

function setAiPrompt(text) {
  const inp = document.getElementById('aiReportPrompt');
  if (inp) { inp.value = text; inp.focus(); }
}

function clearAiHistory() {
  aiConversationHistory = [];
  const conv = document.getElementById('aiConversation');
  if (conv) conv.innerHTML = '';
}

function buildAiContext() {
  const fmt$ = n => '$' + (n||0).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});
  const openProjects = projects.filter(p => (projectInfo[p.id]||{}).status !== 'closed' && !p.is_internal);
  const openProjIds  = new Set(openProjects.map(p => p.id));

  // ----- Project summary (open projects) -----
  const projSummary = openProjects.map(p => {
    const info = projectInfo[p.id] || {};
    const tasks = taskStore.filter(t => t.proj === p.id);
    const done   = tasks.filter(t => ['complete','billed','cancelled'].includes(t.status)).length;
    const billed = tasks.filter(t => t.status==='billed').reduce((s,t)=>s+(t.fixedPrice||0),0);
    const ready  = tasks.filter(t => t.status==='complete' && t.revenueType!=='nocharge').reduce((s,t)=>s+(t.fixedPrice||0),0);
    return {
      n:p.name, st:info.status||'unknown', ph:(info.phase||'').slice(0,40),
      cl:(info.clientName||info.client||'').slice(0,40),
      tt:tasks.length, td:done, to:tasks.filter(t=>t.overdue&&!t.done).length,
      br:Math.round(billed), rb:Math.round(ready), ch:info.creditHold||false,
    };
  });

  // ----- Task-level detail for open projects -----
  // Build a quick project-id -> {name,status} lookup so each task carries its project context.
  const projMap = {};
  openProjects.forEach(p => {
    const info = projectInfo[p.id] || {};
    projMap[p.id] = { n: p.name, st: info.status || 'unknown' };
  });

  const allOpenTasks = taskStore.filter(t => openProjIds.has(t.proj));
  const MAX_TASKS = 1200; // guardrail against context bloat
  const taskSubset = allOpenTasks.slice(0, MAX_TASKS);
  const tasksTruncated = allOpenTasks.length > MAX_TASKS;

  const openTasks = taskSubset.map(t => {
    const pm = projMap[t.proj] || { n:'', st:'' };
    return {
      p:  (pm.n||'').slice(0,40),          // project name
      pst: pm.st,                           // project status (jobprep/active/pending/etc.)
      n:  (t.name||'').slice(0,60),        // task name
      st: t.status || 'new',               // task status (new/inprogress/complete/billed/cancelled)
      cat:(t.salesCat||'') + '',           // sales category (e.g., '42')
      rt: t.revenueType || 'fixed',        // revenue type (fixed/nocharge)
      pr: Math.round(t.fixedPrice||0),     // fixed price $
      as: t.assign || '',                  // assignee initials
      od: (t.overdue && !t.done) ? 1 : 0,  // overdue flag
    };
  });

  // ----- Aggregates by sales category (from current taskStore) -----
  const aggCat = (filterFn) => {
    const out = {};
    taskStore.filter(filterFn).forEach(t => {
      const c = (t.salesCat || '').toString().trim() || 'Uncategorized';
      if (!out[c]) out[c] = { count:0, amount:0 };
      out[c].count++;
      out[c].amount += (t.fixedPrice || 0);
    });
    // round amounts
    Object.values(out).forEach(v => v.amount = Math.round(v.amount));
    return out;
  };
  const billedByCat = aggCat(t => t.status === 'billed');
  const readyByCat  = aggCat(t => t.status === 'complete' && t.revenueType !== 'nocharge');

  // Billed-by-category within jobprep projects specifically (common question)
  const jobprepProjIds = new Set(openProjects.filter(p => (projectInfo[p.id]||{}).status === 'jobprep').map(p => p.id));
  const billedByCatJobprep = aggCat(t => t.status === 'billed' && jobprepProjIds.has(t.proj));

  // ----- Historical billed by category (monthly billing table) -----
  const histBilledByCat = {};
  if (window.billedCatData) {
    Object.values(window.billedCatData).forEach(monthObj => {
      Object.entries(monthObj || {}).forEach(([cat, amt]) => {
        histBilledByCat[cat] = Math.round((histBilledByCat[cat] || 0) + (parseFloat(amt) || 0));
      });
    });
  }

  // ----- Employee workload -----
  const empWorkload = employees.map(e => {
    const mt = taskStore.filter(t => t.assign===e.initials);
    return { n:e.name, d:e.dept||'',
      a:mt.filter(t=>!['complete','billed','cancelled'].includes(t.status)).length,
      o:mt.filter(t=>t.overdue&&!t.done).length,
      c:mt.filter(t=>['complete','billed'].includes(t.status)).length };
  });

  // ----- Project-status distribution (helps AI answer "how many jobprep projects" etc.) -----
  const projStatusCounts = {};
  openProjects.forEach(p => {
    const s = (projectInfo[p.id]||{}).status || 'unknown';
    projStatusCounts[s] = (projStatusCounts[s] || 0) + 1;
  });

  const totalBilled = taskStore.filter(t=>t.status==='billed').reduce((s,t)=>s+(t.fixedPrice||0),0);
  const totalReady  = taskStore.filter(t=>t.status==='complete'&&t.revenueType!=='nocharge').reduce((s,t)=>s+(t.fixedPrice||0),0);
  const today = new Date().toLocaleDateString('en-US',{month:'long',day:'numeric',year:'numeric'});

  return [
    "You are a business intelligence assistant for NU Labs, a testing laboratory.",
    "Today: " + today,
    "",
    "=== ENUMS (do not invent other values) ===",
    "Project status: jobprep, pending, pendretest, active, inprogress, onhold, complete, testcomplete, closed",
    "  NOTE: 'jobprep' is the stored value but the UI now labels it 'Procedure' — treat 'jobprep' and 'Procedure' as the same thing when answering. 'inprogress' is labeled 'In Progress' and is distinct from 'active'.",
    "Task status:    new, inprogress, complete, billed, cancelled, approved",
    "  NOTE: 'approved' only applies to procedure tasks (sales category 42/44) — it means the customer approved the test procedure.",
    "Revenue type:   fixed (billable), nocharge (not billable)",
    "Definitions:",
    "  'Billed'        = task.st === 'billed'",
    "  'Ready-to-bill' = task.st === 'complete' AND task.rt !== 'nocharge'",
    "  'Overdue'       = task.od === 1",
    "  'Sales category'/'category N' = task.cat field (free-text code, e.g. '42')",
    "  Closed projects are excluded from every dataset below.",
    "",
    "=== REVENUE TOTALS (current taskStore, open projects only) ===",
    "Billed:        " + fmt$(totalBilled),
    "Ready-to-bill: " + fmt$(totalReady),
    "",
    "=== PROJECT STATUS COUNTS (open projects) ===",
    JSON.stringify(projStatusCounts),
    "",
    "=== BILLED REVENUE BY SALES CATEGORY (task.st='billed') ===",
    "fields: { category: { count: #, amount: $ } }",
    JSON.stringify(billedByCat),
    "",
    "=== BILLED REVENUE BY SALES CATEGORY — JOBPREP PROJECTS ONLY ===",
    JSON.stringify(billedByCatJobprep),
    "",
    "=== READY-TO-BILL BY SALES CATEGORY (st='complete', rt!='nocharge') ===",
    JSON.stringify(readyByCat),
    "",
    "=== HISTORICAL BILLED REVENUE BY CATEGORY (monthly billing table, cumulative all-time) ===",
    JSON.stringify(histBilledByCat),
    "",
    "=== OPEN PROJECTS (" + openProjects.length + ") ===",
    "fields: n=name, st=projectStatus, ph=phase, cl=client, tt=totalTasks, td=done, to=overdue, br=billedRevenue$, rb=readyToBill$, ch=creditHold",
    JSON.stringify(projSummary),
    "",
    "=== OPEN-PROJECT TASKS (" + openTasks.length + " of " + allOpenTasks.length + (tasksTruncated ? ", TRUNCATED" : "") + ") ===",
    "fields: p=projectName, pst=projectStatus, n=taskName, st=taskStatus, cat=salesCategory, rt=revenueType, pr=fixedPrice$, as=assignee, od=overdue(0/1)",
    JSON.stringify(openTasks),
    (tasksTruncated ? "\nNOTE: Task list was truncated at " + MAX_TASKS + " of " + allOpenTasks.length + " tasks to fit context. The category aggregates above include ALL tasks, not just the truncated list — prefer those for totals." : ""),
    "",
    "=== EMPLOYEES (" + employees.length + ") ===",
    "fields: n=name, d=dept, a=active, o=overdue, c=completed",
    JSON.stringify(empWorkload),
    "",
    "=== ANSWERING RULES ===",
    "1. Use the data above. Do NOT say you lack visibility when the relevant data is present — if you have to look, look in the tasks array and compute.",
    "2. For 'projects with billed revenue in category X', filter OPEN-PROJECT TASKS where cat===X AND st==='billed', then group by project name and sum pr.",
    "3. For 'jobprep' or 'Procedure' status projects, filter by pst==='jobprep' (use the task's pst field, not the project status string) — these are the same thing under different names.",
    "4. 'In Progress' projects have pst==='inprogress' — do not confuse this with task-level st==='inprogress', which is a different field on a different object.",
    "5. When a category does not appear in the data, say so explicitly with zero — do not hedge.",
    "6. Use markdown tables for multi-row answers. Keep numbers to whole dollars unless the user asks for cents.",
    "7. If a question genuinely cannot be answered from the data above (e.g., needs data from timesheets, shipping, or closed projects), say exactly what is missing and stop — do not speculate."
  ].join("\n");
}

async function runAiReport() {
  const inp  = document.getElementById('aiReportPrompt');
  const btn  = document.getElementById('aiRunBtn');
  const conv = document.getElementById('aiConversation');
  if (!inp || !conv) return;

  const question = inp.value.trim();
  if (!question) { inp.focus(); return; }

  const ts = new Date().toLocaleTimeString('en-US', { hour:'numeric', minute:'2-digit' });
  aiConversationHistory.push({ role:'user', content:question, ts });
  renderAiConversation();
  inp.value = '';
  if (btn) { btn.disabled = true; btn.textContent = '⏳ Thinking…'; }

  const loadingId = 'ai-loading-' + Date.now();
  conv.insertAdjacentHTML('beforeend',
    `<div id="${loadingId}" class="ai-bubble ai-bubble-assistant">
      <div class="ai-bubble-avatar">✨</div>
      <div class="ai-bubble-body"><div class="ai-loading-dots"><span></span><span></span><span></span></div></div>
    </div>`);
  conv.scrollTop = conv.scrollHeight;

  try {
    const messages = aiConversationHistory.map(m => ({ role:m.role, content:m.content }));
    const aiTimeout = new Promise((_,rej) => setTimeout(()=>rej(new Error('Request timed out after 30 seconds')), 30000));
    const aiCall = sb.functions.invoke('ai-analysis', { body: { system: buildAiContext(), messages } });
    const { data: aiData, error: aiError } = await Promise.race([aiCall, aiTimeout]);
    if (aiError) throw new Error(aiError.message || 'Edge function error');
    const answer = aiData?.content?.[0]?.text || 'Sorry, I could not generate a response.';
    document.getElementById(loadingId)?.remove();
    aiConversationHistory.push({ role:'assistant', content:answer, ts: new Date().toLocaleTimeString('en-US',{hour:'numeric',minute:'2-digit'}) });
    renderAiConversation();
  } catch(err) {
    document.getElementById(loadingId)?.remove();
    aiConversationHistory.push({ role:'assistant', content:'⚠ Error reaching AI: ' + err.message, ts });
    renderAiConversation();
  }

  if (btn) { btn.disabled = false; btn.innerHTML = '&#x2728; Ask'; }
  conv.scrollTop = conv.scrollHeight;
}

function renderAiConversation() {
  const conv = document.getElementById('aiConversation');
  if (!conv) return;
  if (!aiConversationHistory.length) { conv.innerHTML = ''; return; }
  conv.innerHTML = aiConversationHistory.map(m => {
    const isUser = m.role === 'user';
    const bodyHtml = isUser
      ? `<div style="white-space:pre-wrap;font-size:13.5px">${m.content.replace(/</g,'&lt;')}</div>`
      : aiMarkdownToHtml(m.content);
    return `<div class="ai-bubble ${isUser ? 'ai-bubble-user' : 'ai-bubble-assistant'}">
      ${isUser ? '' : '<div class="ai-bubble-avatar">✨</div>'}
      <div class="ai-bubble-body">${bodyHtml}<div class="ai-bubble-ts">${m.ts||''}</div></div>
      ${isUser ? '<div class="ai-bubble-avatar ai-bubble-avatar-user">You</div>' : ''}
    </div>`;
  }).join('');
  conv.scrollTop = conv.scrollHeight;
}

function aiMarkdownToHtml(text) {
  // Tables
  text = text.replace(/\|(.+)\|\n\|[-| :]+\|\n((?:\|.+\|\n?)*)/g, (_, header, rows) => {
    const ths = header.split('|').map(c=>c.trim()).filter(Boolean).map(c=>`<th>${c}</th>`).join('');
    const trs = rows.trim().split('\n').map(row => {
      const tds = row.split('|').map(c=>c.trim()).filter(Boolean).map(c=>`<td>${c}</td>`).join('');
      return `<tr>${tds}</tr>`;
    }).join('');
    return `<table class="ai-table"><thead><tr>${ths}</tr></thead><tbody>${trs}</tbody></table>`;
  });
  text = text.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
  text = text.replace(/`([^`]+)`/g, '<code style="font-family:JetBrains Mono,monospace;font-size:11px;background:var(--surface2);padding:1px 5px;border-radius:3px">$1</code>');
  text = text.replace(/^### (.+)$/gm, '<div style="font-size:13px;font-weight:700;color:var(--amber);margin:10px 0 4px">$1</div>');
  text = text.replace(/^## (.+)$/gm, '<div style="font-size:14px;font-weight:700;color:var(--text);margin:12px 0 4px">$1</div>');
  text = text.replace(/^[-*] (.+)$/gm, '<li>$1</li>');
  text = text.replace(/((<li>.*<\/li>\n?)+)/g, '<ul style="margin:6px 0 6px 16px;padding:0">$1</ul>');
  text = text.replace(/\n{2,}/g, '</p><p style="margin:6px 0">');
  text = text.replace(/\n/g, '<br>');
  return `<div class="ai-response" style="font-size:13.5px;line-height:1.65"><p style="margin:0">${text}</p></div>`;
}

(function injectAiStyles() {
  if (document.getElementById('ai-report-styles')) return;
  const s = document.createElement('style');
  s.id = 'ai-report-styles';
  s.textContent = `
    .ai-bubble{display:flex;gap:10px;margin-bottom:14px;align-items:flex-start;}
    .ai-bubble-user{flex-direction:row-reverse;}
    .ai-bubble-avatar{width:30px;height:30px;border-radius:50%;background:var(--amber);color:#0e0e0f;display:flex;align-items:center;justify-content:center;font-size:11px;font-weight:700;flex-shrink:0;}
    .ai-bubble-avatar-user{background:var(--surface3);color:var(--text);}
    .ai-bubble-body{max-width:82%;background:var(--surface);border:1px solid var(--border);border-radius:12px;padding:11px 14px;}
    .ai-bubble-user .ai-bubble-body{background:var(--amber-glow);border-color:var(--amber-dim);}
    .ai-bubble-ts{font-size:10px;color:var(--muted);margin-top:6px;text-align:right;}
    .ai-table{width:100%;border-collapse:collapse;font-size:12px;margin:8px 0;}
    .ai-table th{background:var(--surface2);padding:6px 10px;text-align:left;font-weight:600;border:1px solid var(--border);font-size:11px;text-transform:uppercase;letter-spacing:.5px;color:var(--muted);}
    .ai-table td{padding:6px 10px;border:1px solid var(--border);color:var(--text);}
    .ai-table tr:nth-child(even) td{background:var(--surface2);}
    .ai-prompt-chip{background:var(--surface2);border:1.5px solid var(--border);border-radius:20px;padding:5px 12px;font-size:11.5px;color:var(--muted);cursor:pointer;font-family:'DM Sans',sans-serif;transition:all .15s;white-space:nowrap;}
    .ai-prompt-chip:hover{border-color:var(--amber-dim);color:var(--amber);background:var(--amber-glow);}
    .ai-loading-dots{display:flex;gap:5px;align-items:center;padding:4px 0;}
    .ai-loading-dots span{width:7px;height:7px;border-radius:50%;background:var(--amber);opacity:.4;animation:aiDot 1.2s infinite;}
    .ai-loading-dots span:nth-child(2){animation-delay:.2s;}
    .ai-loading-dots span:nth-child(3){animation-delay:.4s;}
    @keyframes aiDot{0%,80%,100%{opacity:.2;transform:scale(.8)}40%{opacity:1;transform:scale(1)}}
  `;
  document.head.appendChild(s);
})();


// ===== LOAD CLOSED PROJECTS ON DEMAND =====
// ===== LOAD CLOSED PROJECTS ON DEMAND =====
let closedProjectsLoaded = false;

async function loadClosedProjects(el) {
  if (closedProjectsLoaded) {
    toast('Closed jobs already loaded');
    return;
  }
  if (el) { el.textContent = '⏳ Loading...'; el.style.pointerEvents = 'none'; }
  toast('Loading closed jobs...');

  try {
    // Load closed project_info with cursor pagination
    let closedInfo = [], lastId = null;
    while (true) {
      let q = sb.from('project_info').select('*')
        .eq('status', 'closed')
        .order('project_id', { ascending: true })
        .limit(1000);
      if (lastId) q = q.gt('project_id', lastId);
      const { data } = await q;
      if (!data || data.length === 0) break;
      closedInfo = closedInfo.concat(data);
      lastId = data[data.length - 1].project_id;
      if (data.length < 1000) break;
    }

    const closedProjIds = new Set(closedInfo.map(r => r.project_id));

    // Add to projectInfo store
    closedInfo.forEach(r => {
      if (!projectInfo[r.project_id]) {
        projectInfo[r.project_id] = {
          po: r.po_number||'', contract: r.contract_amount||'',
          phase: r.phase||'Waiting on TP Approval', status: r.status||'closed',
          startDate: r.start_date||'', endDate: r.end_date||'', tentativeTestDate: r.tentative_test_date||'',
          client: r.client||'', clientContact: r.client_contact||'',
          clientEmail: r.client_email||'', clientPhone: r.client_phone||'',
          clientId: r.client_id||null, contactId: r.contact_id||null,
          billingType: r.billing_type||'Fixed Fee', invoiced: r.invoiced||'',
          remaining: r.remaining||'', notes: r.notes||'', desc: r.description||'',
          dcas: r.dcas||'', customerWitness: r.customer_witness||'', tpApproval: r.tp_approval||'',
          dpas: r.dpas||'', cui: r.cui||'', quoteNumber: r.quote_number||'',
          creditHold: r.credit_hold||false, needUpdatedPo: r.need_updated_po||false, holdReports: r.hold_reports, billWhenComplete: r.bill_when_complete||false,
          testcompleteDate: r.testcomplete_date||'',
          testDesc: r.test_description||'', testArticleDesc: r.test_article_description||'',
          billedRevenue: r.billed_revenue ? parseFloat(r.billed_revenue) : 0,
          expectedRevenue: r.expected_revenue ? parseFloat(r.expected_revenue) : 0,
          po_number: r.po_number||'',
        };
      }
    });

    // Load tasks for closed projects — chunked to avoid URL length limits
    if (closedProjIds.size > 0) {
      const CHUNK = 100;
      const ids = [...closedProjIds];
      for (let i = 0; i < ids.length; i += CHUNK) {
        const chunk = ids.slice(i, i + CHUNK);
        let taskPage = 0;
        while (true) {
          const { data } = await sb.from('tasks').select('*')
            .in('project_id', chunk)
            .order('id', { ascending: true })
            .range(taskPage * 1000, taskPage * 1000 + 999);
          if (!data || data.length === 0) break;
          data.forEach(r => {
            if (taskStore.find(t => t._id === r.id)) return;
            taskStore.push({
              _id: r.id, taskNum: r.task_num||0, proj: r.project_id,
              name: r.name||'', status: r.status||'new',
              assign: r.assignee||'',
              due: r.due_date ? new Date(r.due_date+'T00:00:00').toLocaleDateString('en-US',{month:'short',day:'numeric'}) : '',
              due_raw: r.due_date||'', overdue: false, done: r.done||false,
              priority: r.priority||'medium',
              section: r.section||'sprint', sectionId: r.section_id||null,
              taskStartDate: r.task_start_date||'',
              completedDate: r.completed_date||'', billedDate: r.billed_date||'',
              fixedPrice: r.fixed_price ? parseFloat(r.fixed_price) : 0,
              budgetHours: r.budget_hours ? parseFloat(r.budget_hours) : 0,
              salesCat: r.sales_category||'', quoteNum: r.quote_number||'',
              poNumber: r.po_number||'', peachtreeInv: r.peachtree_inv||'',
              createdAt: r.created_at ? r.created_at.split('T')[0] : '',
              revenueType: r.revenue_type||'fixed',
            });
          });
          if (data.length < 1000) break;
          taskPage++;
        }
      }
    }

    closedProjectsLoaded = true;
    if (el) { el.innerHTML = '✓ Closed Jobs Loaded'; el.style.color = 'var(--green)'; }
    renderProjectNav();
    renderAllViews();
    toast('✓ Closed jobs loaded (' + closedInfo.length + ' projects)');

  } catch(e) {
    console.error('loadClosedProjects:', e);
    toast('⚠ Error loading closed jobs: ' + e.message);
    if (el) { el.innerHTML = '🔒 Load Closed Jobs'; el.style.pointerEvents = ''; }
  }
}


// ===== CLOSING REPORT =====

// ── Find Jordan from in-memory employees ──────────────────────────────
// Returns the Jordan McAdoo employee record, or null if not found.
function _findJordan() {
  if (typeof employees === 'undefined' || !Array.isArray(employees)) return null;
  return employees.find(e => e.name === 'Jordan McAdoo') || null;
}

// ── Insert a chatter_notifs row for Jordan ────────────────────────────
// Called when a project status flips to 'closing'. Skips if the actor IS
// Jordan (no self-notify) or if Jordan can't be found in the employee list.
// Returns true on success, false otherwise. Errors are logged, not thrown.
async function notifyJordanOfClosing(projId) {
  if (!sb) return false;
  const jordan = _findJordan();
  if (!jordan) { console.warn('notifyJordanOfClosing: Jordan not found in employees'); return false; }
  // Skip self-notify
  if (currentEmployee && currentEmployee.id === jordan.id) return false;

  const proj = (typeof projects !== 'undefined') ? projects.find(p => p.id === projId) : null;
  const projName = proj ? proj.name : 'A project';
  const fromName     = currentEmployee?.name     || 'System';
  const fromInitials = currentEmployee?.initials || '?';
  const fromColor    = currentEmployee?.color    || '#5b9cf6';

  try {
    const { error } = await sb.from('chatter_notifs').insert([{
      employee_id:   jordan.id,
      msg_id:        null,
      proj_id:       null,
      from_name:     fromName,
      from_initials: fromInitials,
      from_color:    fromColor,
      preview:       `\u{1F4CB} ${projName} is ready for closing approval||closingReport`,
      is_read:       false,
    }]);
    if (error) { console.error('notifyJordanOfClosing insert:', error); return false; }
    return true;
  } catch(e) {
    console.error('notifyJordanOfClosing:', e);
    return false;
  }
}

// ── Closing Report sidebar badge ──────────────────────────────────────
// Shows a count of projects pending Jordan's approval (status === 'closing')
// on the navClosingReport sidebar item. Visible only to Jordan; hidden for
// everyone else and at zero. Called on initial load, after status changes,
// and from the rt-project-info realtime handler so it updates live.
function updateClosingBadge() {
  const navItem = document.getElementById('navClosingReport');
  const badge   = document.getElementById('closingBadge');
  if (!navItem || !badge) return;

  const isJordan = currentEmployee && currentEmployee.name === 'Jordan McAdoo';
  if (!isJordan) { badge.style.display = 'none'; return; }

  const count = (typeof projects !== 'undefined' ? projects : [])
    .filter(p => (typeof projectInfo !== 'undefined') && projectInfo[p.id] && projectInfo[p.id].status === 'closing')
    .length;

  badge.textContent = count;
  badge.style.display = count > 0 ? 'inline-block' : 'none';
}
// Expose globally so other files (supabase-client.js, project-detail.js)
// can call it without import gymnastics.
window.updateClosingBadge   = updateClosingBadge;
window.notifyJordanOfClosing = notifyJordanOfClosing;


function openClosingReport(el) {
  document.querySelectorAll('.view-panel').forEach(p => p.classList.remove('active'));
  document.querySelectorAll('.nav-item').forEach(n => n.classList.remove('active'));
  document.getElementById('panel-closing-report').classList.add('active');
  if (el) el.classList.add('active');
  activeProjectId = null;
  document.getElementById('topbarName').textContent = 'Closing Report';
  renderClosingReport();
}

async function renderClosingReport() {
  const el = document.getElementById('closingReportBody');
  if (!el) return;

  const now = new Date();
  const today = now.toISOString().slice(0, 10);
  const daysSince = d => d ? Math.floor((now - new Date(d + 'T00:00:00')) / 86400000) : null;
  const fmtDate  = d => d ? new Date(d + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '—';
  const fmt$     = n => n > 0 ? '$' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '—';
  const isJordan = currentEmployee && currentEmployee.name === 'Jordan McAdoo';

  // ── Test Complete rows (both 60+ and under 60) ──────────────────────────
  const tcRows = projects
    .filter(p => (projectInfo[p.id] || {}).status === 'testcomplete')
    .map(p => {
      const info = projectInfo[p.id] || {};
      const days = daysSince(info.testcompleteDate);
      const tasks = taskStore.filter(t => t.proj === p.id);
      const openTasks = tasks.filter(t => !['complete', 'billed', 'cancelled'].includes(t.status));
      const readyToBill = tasks.filter(t => t.status === 'complete').reduce((s, t) => s + (t.fixedPrice || 0), 0);

      // Most recent task close date — complete/billed only, cancelled excluded.
      // Falls back to testcompleteDate if no dated closures exist.
      const closeDates = tasks
        .filter(t => t.status === 'complete' || t.status === 'billed')
        .map(t => t.billedDate || t.completedDate)
        .filter(Boolean);
      const lastTaskClose = closeDates.length ? closeDates.sort().slice(-1)[0] : info.testcompleteDate;
      const daysSinceLastClose = daysSince(lastTaskClose);

      return { p, info, days, openTasks, readyToBill, lastTaskClose, daysSinceLastClose };
    })
    .sort((a, b) => (b.days || 0) - (a.days || 0));

  // Compound rule: 60d in testcomplete AND zero open tasks AND >=30d since last task closure.
  const needsAttention = tcRows.filter(r =>
    r.days !== null && r.days >= 60 &&
    r.openTasks.length === 0 &&
    r.daysSinceLastClose !== null && r.daysSinceLastClose >= 30
  );
  const tracking = tcRows.filter(r => !needsAttention.includes(r));

  // ── Ready to Close (status === 'complete') ───────────────────────────────
  const readyRows = projects
    .filter(p => (projectInfo[p.id] || {}).status === 'complete')
    .map(p => {
      const info = projectInfo[p.id] || {};
      const tasks = taskStore.filter(t => t.proj === p.id);
      const openTasks = tasks.filter(t => !['complete', 'billed', 'cancelled'].includes(t.status));
      const readyToBill = tasks.filter(t => t.status === 'complete').reduce((s, t) => s + (t.fixedPrice || 0), 0);
      return { p, info, openTasks, readyToBill };
    })
    .sort((a, b) => (a.p.name || '').localeCompare(b.p.name || ''));

  // ── Pending Jordan (status === 'closing') ────────────────────────────────
  const pendingRows = projects
    .filter(p => (projectInfo[p.id] || {}).status === 'closing')
    .map(p => {
      const info = projectInfo[p.id] || {};
      const tasks = taskStore.filter(t => t.proj === p.id);
      const readyToBill = tasks.filter(t => t.status === 'complete').reduce((s, t) => s + (t.fixedPrice || 0), 0);
      return { p, info, readyToBill };
    })
    .sort((a, b) => (a.p.name || '').localeCompare(b.p.name || ''));

  // ── Survey state lookup ─────────────────────────────────────────────────
  // For each project in the report, determine its survey state (eligible /
  // sent / completed / skipped / not-eligible / recent-warning) for display
  // as an inline icon. One query for invitations, one for project_info so we
  // can look up contact_id for the 90-day recent-survey warning.
  const allReportProjectIds = [
    ...tcRows.map(r => r.p.id),
    ...readyRows.map(r => r.p.id),
    ...pendingRows.map(r => r.p.id),
  ];
  let _invByProject = {};
  let _recentByContact = {};
  let _piByProject = {};
  if (sb && allReportProjectIds.length) {
    try {
      const ninetyDaysAgo = new Date(now.getTime() - 90 * 24 * 60 * 60 * 1000).toISOString();
      const [{ data: allInvs }, { data: pis }] = await Promise.all([
        sb.from('survey_invitations')
          .select('id, project_id, contact_id, contact_email, status, sent_at')
          .order('sent_at', { ascending: false, nullsFirst: false }),
        sb.from('project_info')
          .select('project_id, contact_id, client_email')
          .in('project_id', allReportProjectIds),
      ]);
      (allInvs || []).forEach(inv => {
        // First entry per project wins (sorted by sent_at desc above).
        if (!_invByProject[inv.project_id]) _invByProject[inv.project_id] = inv;
        // Build contact-level recency map for the 90-day warning.
        if (inv.sent_at && inv.sent_at >= ninetyDaysAgo) {
          const key = inv.contact_id || inv.contact_email;
          if (key) {
            if (!_recentByContact[key]) _recentByContact[key] = [];
            _recentByContact[key].push(inv);
          }
        }
      });
      (pis || []).forEach(pi => { _piByProject[pi.project_id] = pi; });
    } catch (e) {
      console.warn('[closingReport] survey state load failed', e);
    }
  }

  // Computes the survey-state icon for a single closing-report row.
  // Returns { icon, color, tip, action } where action is one of:
  //   - 'panel'   → click opens the Surveys panel
  //   - 'response'→ click opens the response detail modal directly
  //   - null      → not clickable
  //
  // Expiry behavior: a sent invitation older than 30 days with no response
  // is treated as if no invitation exists (project is re-eligible). The
  // tooltip notes the prior attempt for context.
  function surveyStateFor(p, info) {
    const inv = _invByProject[p.id];
    const sentExpiryMs = 30 * 24 * 60 * 60 * 1000;
    const expiryCutoffIso = new Date(now.getTime() - sentExpiryMs).toISOString();

    let priorContext = '';
    if (inv) {
      if (inv.status === 'completed') return { icon: '\u2713',  color: '#4caf7d',     tip: 'Survey completed — click to view response', action: 'response', invId: inv.id };
      if (inv.status === 'sent' && inv.sent_at && inv.sent_at >= expiryCutoffIso) {
        return { icon: '\u2709', color: 'var(--blue)', tip: 'Survey sent — awaiting response', action: 'panel' };
      }
      if (inv.status === 'queued') return { icon: '\u23F3', color: 'var(--muted)', tip: 'Survey queued', action: 'panel' };
      // Expired sent (>30 days, no reply) falls through to the eligibility
      // check below. We note the prior attempt in the tooltip.
      if (inv.status === 'sent' && inv.sent_at) {
        const days = Math.floor((now.getTime() - new Date(inv.sent_at).getTime()) / 86400000);
        priorContext = ` (previously sent ${days} days ago, no reply)`;
      }
    }
    if (p.skip_survey) {
      return { icon: '\u2298', color: 'var(--muted)', tip: 'Survey skipped', action: 'panel' };
    }
    const projTasks = taskStore.filter(t => t.proj === p.id);
    const hasOpen = projTasks.some(t => !['complete', 'billed', 'cancelled'].includes(t.status));
    if (hasOpen || projTasks.length === 0) {
      return { icon: '\u00B7', color: 'var(--border)', tip: 'Not eligible (open tasks remain)', action: null };
    }
    if (info.status !== 'testcomplete' && info.status !== 'complete') {
      return { icon: '\u00B7', color: 'var(--border)', tip: 'Not eligible', action: null };
    }
    const pi = _piByProject[p.id];
    const contactKey = pi?.contact_id || pi?.client_email;
    if (contactKey && _recentByContact[contactKey]) {
      const otherRecent = _recentByContact[contactKey].find(r => r.project_id !== p.id);
      if (otherRecent) {
        return { icon: '\u270B', color: '#e8a234', tip: 'Same contact was surveyed within the last 90 days — review before sending' + priorContext, action: 'panel' };
      }
    }
    return { icon: '\u23F3', color: 'var(--blue)', tip: 'Eligible to send' + priorContext + ' — click to open Surveys panel', action: 'panel' };
  }

  // Renders the survey icon cell HTML for a project row.
  function surveyIconCell(p, info) {
    const s = surveyStateFor(p, info);
    const cursor = s.action ? 'pointer' : 'default';
    let onClick = '';
    if (s.action === 'response' && s.invId) {
      onClick = `event.stopPropagation();surveysOpenResponse('${s.invId}')`;
    } else if (s.action === 'panel') {
      onClick = `event.stopPropagation();openSurveyQueuePanel()`;
    }
    return '<td style="padding:11px 14px;text-align:center" onclick="' + onClick + '" title="' + s.tip + '">' +
      '<span style="font-size:14px;color:' + s.color + ';cursor:' + cursor + ';display:inline-block;width:24px;text-align:center">' + s.icon + '</span>' +
      '</td>';
  }

  // ── Table builder for testcomplete rows ─────────────────────────────────
  function buildTcTable(list) {
    if (list.length === 0) return '<div style="padding:24px;text-align:center;color:var(--muted);font-size:13px">None</div>';
    return '<table style="width:100%;border-collapse:collapse">' +
      '<thead><tr style="background:var(--surface2);border-bottom:2px solid var(--border)">' +
        '<th style="text-align:left;padding:10px 14px;font-size:10px;font-weight:700;letter-spacing:.8px;text-transform:uppercase;color:var(--muted)">Project</th>' +
        '<th style="text-align:left;padding:10px 14px;font-size:10px;font-weight:700;letter-spacing:.8px;text-transform:uppercase;color:var(--muted)">Client</th>' +
        '<th style="text-align:left;padding:10px 14px;font-size:10px;font-weight:700;letter-spacing:.8px;text-transform:uppercase;color:var(--muted)">Test Complete Date</th>' +
        '<th style="text-align:center;padding:10px 14px;font-size:10px;font-weight:700;letter-spacing:.8px;text-transform:uppercase;color:var(--muted)">Days</th>' +
        '<th style="text-align:center;padding:10px 14px;font-size:10px;font-weight:700;letter-spacing:.8px;text-transform:uppercase;color:var(--muted)">Open Tasks</th>' +
        '<th style="text-align:right;padding:10px 14px;font-size:10px;font-weight:700;letter-spacing:.8px;text-transform:uppercase;color:var(--muted)">Ready to Bill</th>' +
        '<th style="text-align:center;padding:10px 14px;font-size:10px;font-weight:700;letter-spacing:.8px;text-transform:uppercase;color:var(--muted)">Survey</th>' +
      '</tr></thead><tbody>' +
      list.map(function(r) {
        const ageBg = (r.days || 0) >= 120 ? 'var(--red)' : (r.days || 0) >= 90 ? '#e8a234' : (r.days || 0) >= 60 ? '#5b9cf6' : 'var(--muted)';
        return '<tr style="border-bottom:1px solid var(--border);cursor:pointer" onclick="selectProjectById(\'' + r.p.id + '\')">' +
          '<td style="padding:11px 14px"><span style="font-size:13px;font-weight:600;color:var(--text)">' + (r.p.emoji ? r.p.emoji + ' ' : '') + r.p.name + '</span></td>' +
          '<td style="padding:11px 14px;font-size:12px;color:var(--muted)">' + (r.info.client || '—') + '</td>' +
          '<td style="padding:11px 14px;font-size:12px;color:var(--muted);font-family:JetBrains Mono,monospace">' + fmtDate(r.info.testcompleteDate) + '</td>' +
          '<td style="padding:11px 14px;text-align:center"><span style="font-family:JetBrains Mono,monospace;font-size:13px;font-weight:700;color:' + ageBg + '">' + (r.days !== null ? r.days + 'd' : '—') + '</span></td>' +
          '<td style="padding:11px 14px;text-align:center;font-size:13px;font-weight:600;color:' + (r.openTasks.length > 0 ? 'var(--red)' : 'var(--muted)') + '">' + (r.openTasks.length || '—') + '</td>' +
          '<td style="padding:11px 14px;text-align:right;font-size:13px;font-weight:600;color:' + (r.readyToBill > 0 ? '#c084fc' : 'var(--muted)') + '">' + fmt$(r.readyToBill) + '</td>' +
          surveyIconCell(r.p, r.info) +
        '</tr>';
      }).join('') +
      '</tbody></table>';
  }

  // ── Table builder for Ready to Close rows ───────────────────────────────
  function buildReadyTable(list) {
    if (list.length === 0) return '<div style="padding:24px;text-align:center;color:var(--muted);font-size:13px">None</div>';
    return '<table style="width:100%;border-collapse:collapse">' +
      '<thead><tr style="background:var(--surface2);border-bottom:2px solid var(--border)">' +
        '<th style="text-align:left;padding:10px 14px;font-size:10px;font-weight:700;letter-spacing:.8px;text-transform:uppercase;color:var(--muted)">Project</th>' +
        '<th style="text-align:left;padding:10px 14px;font-size:10px;font-weight:700;letter-spacing:.8px;text-transform:uppercase;color:var(--muted)">Client</th>' +
        '<th style="text-align:center;padding:10px 14px;font-size:10px;font-weight:700;letter-spacing:.8px;text-transform:uppercase;color:var(--muted)">Open Tasks</th>' +
        '<th style="text-align:right;padding:10px 14px;font-size:10px;font-weight:700;letter-spacing:.8px;text-transform:uppercase;color:var(--muted)">Ready to Bill</th>' +
        '<th style="text-align:center;padding:10px 14px;font-size:10px;font-weight:700;letter-spacing:.8px;text-transform:uppercase;color:var(--muted)">Survey</th>' +
        '<th style="text-align:right;padding:10px 14px;font-size:10px;font-weight:700;letter-spacing:.8px;text-transform:uppercase;color:var(--muted)">Action</th>' +
      '</tr></thead><tbody>' +
      list.map(function(r) {
        // mark_closing alone decides. The old `isManager() ||` let a stale
        // permission_level override an EXPLICIT mark_closing:false — and since
        // generateClosingPdf() carries no permission check of its own, drawing
        // this button was the only gate on the transition. The status dropdown
        // in project-detail.js already gated the same transition on
        // can('mark_closing'); the two paths now agree. Changed 9/14/2026.
        const canGenerate = r.openTasks.length === 0 && can('mark_closing');
        const actionBtn = canGenerate
          ? '<button onclick="event.stopPropagation();generateClosingPdf(\'' + r.p.id + '\')" style="background:rgba(76,175,125,0.15);border:1px solid rgba(76,175,125,0.4);border-radius:8px;padding:6px 12px;font-size:11px;color:#4caf7d;cursor:pointer;font-weight:600;white-space:nowrap">&#x1F4C4; Generate PDF &amp; Mark Closing</button>'
          : (r.openTasks.length > 0
              ? '<span style="font-size:11px;color:var(--red)">' + r.openTasks.length + ' open task' + (r.openTasks.length > 1 ? 's' : '') + '</span>'
              : '<span style="font-size:11px;color:var(--muted)">No permission</span>');
        return '<tr style="border-bottom:1px solid var(--border);cursor:pointer" onclick="selectProjectById(\'' + r.p.id + '\')">' +
          '<td style="padding:11px 14px"><span style="font-size:13px;font-weight:600;color:var(--text)">' + (r.p.emoji ? r.p.emoji + ' ' : '') + r.p.name + '</span></td>' +
          '<td style="padding:11px 14px;font-size:12px;color:var(--muted)">' + (r.info.client || '—') + '</td>' +
          '<td style="padding:11px 14px;text-align:center;font-size:13px;font-weight:600;color:' + (r.openTasks.length > 0 ? 'var(--red)' : 'var(--muted)') + '">' + (r.openTasks.length || '—') + '</td>' +
          '<td style="padding:11px 14px;text-align:right;font-size:13px;font-weight:600;color:' + (r.readyToBill > 0 ? '#c084fc' : 'var(--muted)') + '">' + fmt$(r.readyToBill) + '</td>' +
          surveyIconCell(r.p, r.info) +
          '<td style="padding:11px 14px;text-align:right">' + actionBtn + '</td>' +
        '</tr>';
      }).join('') +
      '</tbody></table>';
  }

  // ── Table builder for Pending Jordan rows ───────────────────────────────
  function buildPendingTable(list) {
    if (list.length === 0) return '<div style="padding:24px;text-align:center;color:var(--muted);font-size:13px">None</div>';
    return '<table style="width:100%;border-collapse:collapse">' +
      '<thead><tr style="background:var(--surface2);border-bottom:2px solid var(--border)">' +
        '<th style="text-align:left;padding:10px 14px;font-size:10px;font-weight:700;letter-spacing:.8px;text-transform:uppercase;color:var(--muted)">Project</th>' +
        '<th style="text-align:left;padding:10px 14px;font-size:10px;font-weight:700;letter-spacing:.8px;text-transform:uppercase;color:var(--muted)">Client</th>' +
        '<th style="text-align:right;padding:10px 14px;font-size:10px;font-weight:700;letter-spacing:.8px;text-transform:uppercase;color:var(--muted)">Ready to Bill</th>' +
        '<th style="text-align:center;padding:10px 14px;font-size:10px;font-weight:700;letter-spacing:.8px;text-transform:uppercase;color:var(--muted)">Survey</th>' +
        '<th style="text-align:right;padding:10px 14px;font-size:10px;font-weight:700;letter-spacing:.8px;text-transform:uppercase;color:var(--muted)">Action</th>' +
      '</tr></thead><tbody>' +
      list.map(function(r) {
        const approveReject = isJordan
          ? '<button onclick="event.stopPropagation();approveClosing(\'' + r.p.id + '\')" style="background:rgba(76,175,125,0.15);border:1px solid rgba(76,175,125,0.4);border-radius:8px;padding:6px 12px;font-size:11px;color:#4caf7d;cursor:pointer;font-weight:600;margin-right:6px">&#x2713; Approve</button>' +
            '<button onclick="event.stopPropagation();rejectClosing(\'' + r.p.id + '\')" style="background:rgba(224,92,92,0.1);border:1px solid rgba(224,92,92,0.3);border-radius:8px;padding:6px 12px;font-size:11px;color:var(--red);cursor:pointer;font-weight:600">&#x2717; Reject</button>'
          : '<span style="font-size:11px;color:var(--amber);padding:5px 10px;background:rgba(232,162,52,0.1);border:1px solid rgba(232,162,52,0.3);border-radius:8px">&#x23F3; Awaiting Jordan</span>';
        return '<tr style="border-bottom:1px solid var(--border);cursor:pointer" onclick="selectProjectById(\'' + r.p.id + '\')">' +
          '<td style="padding:11px 14px"><span style="font-size:13px;font-weight:600;color:var(--text)">' + (r.p.emoji ? r.p.emoji + ' ' : '') + r.p.name + '</span></td>' +
          '<td style="padding:11px 14px;font-size:12px;color:var(--muted)">' + (r.info.client || '—') + '</td>' +
          '<td style="padding:11px 14px;text-align:right;font-size:13px;font-weight:600;color:' + (r.readyToBill > 0 ? '#c084fc' : 'var(--muted)') + '">' + fmt$(r.readyToBill) + '</td>' +
          surveyIconCell(r.p, r.info) +
          '<td style="padding:11px 14px;text-align:right">' + approveReject + '</td>' +
        '</tr>';
      }).join('') +
      '</tbody></table>';
  }

  el.innerHTML =
    // Summary chips
    '<div style="display:flex;gap:12px;flex-wrap:wrap;margin-bottom:24px">' +
      '<div style="background:rgba(224,92,92,0.1);border:1px solid rgba(224,92,92,0.3);border-radius:10px;padding:12px 20px;min-width:120px">' +
        '<div style="font-size:10px;font-weight:700;letter-spacing:.5px;text-transform:uppercase;color:var(--red);margin-bottom:4px">Needs Attention</div>' +
        '<div style="font-size:28px;font-family:DM Serif Display,serif;color:var(--text)">' + needsAttention.length + '</div>' +
      '</div>' +
      '<div style="background:var(--surface2);border:1px solid var(--border);border-radius:10px;padding:12px 20px;min-width:120px">' +
        '<div style="font-size:10px;font-weight:700;letter-spacing:.5px;text-transform:uppercase;color:var(--muted);margin-bottom:4px">Test Complete</div>' +
        '<div style="font-size:28px;font-family:DM Serif Display,serif;color:var(--text)">' + tcRows.length + '</div>' +
      '</div>' +
      '<div style="background:rgba(76,175,125,0.08);border:1px solid rgba(76,175,125,0.3);border-radius:10px;padding:12px 20px;min-width:120px">' +
        '<div style="font-size:10px;font-weight:700;letter-spacing:.5px;text-transform:uppercase;color:#4caf7d;margin-bottom:4px">Ready to Close</div>' +
        '<div style="font-size:28px;font-family:DM Serif Display,serif;color:var(--text)">' + readyRows.length + '</div>' +
      '</div>' +
      '<div style="background:rgba(91,156,246,0.08);border:1px solid rgba(91,156,246,0.3);border-radius:10px;padding:12px 20px;min-width:120px">' +
        '<div style="font-size:10px;font-weight:700;letter-spacing:.5px;text-transform:uppercase;color:var(--blue);margin-bottom:4px">Pending Approval</div>' +
        '<div style="font-size:28px;font-family:DM Serif Display,serif;color:var(--text)">' + pendingRows.length + '</div>' +
      '</div>' +
    '</div>' +

    // ── Needs Attention (60d in testcomplete + all tasks closed + 30d cooled) ──
    '<div style="font-size:12px;font-weight:700;letter-spacing:.8px;text-transform:uppercase;color:var(--red);margin-bottom:4px">&#x26A0; Needs Attention — Eligible to Close</div>' +
    '<div style="font-size:11px;color:var(--muted);margin-bottom:10px">60+ days in Test Complete · all tasks closed · last closure 30+ days ago</div>' +
    '<div style="background:var(--surface);border:1px solid var(--border);border-radius:10px;overflow:hidden;margin-bottom:28px">' +
      buildTcTable(needsAttention) +
    '</div>' +

    // ── In Test Complete — Tracking (everything else in testcomplete) ──
    '<div style="font-size:12px;font-weight:700;letter-spacing:.8px;text-transform:uppercase;color:var(--muted);margin-bottom:10px">In Test Complete — Tracking</div>' +
    '<div style="background:var(--surface);border:1px solid var(--border);border-radius:10px;overflow:hidden;margin-bottom:28px">' +
      buildTcTable(tracking) +
    '</div>' +

    // ── Ready to Close (complete status) ──
    '<div style="font-size:12px;font-weight:700;letter-spacing:.8px;text-transform:uppercase;color:#4caf7d;margin-bottom:10px">&#x2705; Ready to Close</div>' +
    '<div style="background:var(--surface);border:1px solid var(--border);border-radius:10px;overflow:hidden;margin-bottom:28px">' +
      buildReadyTable(readyRows) +
    '</div>' +

    // ── Pending Jordan's Approval (closing status) ──
    '<div style="font-size:12px;font-weight:700;letter-spacing:.8px;text-transform:uppercase;color:var(--blue);margin-bottom:10px">&#x23F3; Pending Jordan\'s Approval</div>' +
    '<div style="background:var(--surface);border:1px solid var(--border);border-radius:10px;overflow:hidden">' +
      buildPendingTable(pendingRows) +
    '</div>';
}

// ── Closing action functions ─────────────────────────────────────────────

function markProjectComplete(projId) {
  const info = projectInfo[projId];
  if (!info) return;
  const projTasks = taskStore.filter(t => t.proj === projId);
  const blocking = projTasks.filter(t => !['complete', 'billed', 'cancelled'].includes(t.status));
  if (blocking.length > 0) {
    toast('⚠ Cannot mark Complete — ' + blocking.length + ' open task' + (blocking.length > 1 ? 's' : '') + ' remaining.', 'error');
    return;
  }
  info.status = 'complete';
  if (sb) dbUpdate('project_info', projId, { status: 'complete' });
  toast('Project marked Complete — ready to generate closing PDF.');
  renderClosingReport();
}

function generateClosingPdf(projId) {
  const info = projectInfo[projId];
  if (!info) return;
  const proj = projects.find(p => p.id === projId);
  if (!proj) return;
  const projTasks = taskStore.filter(t => t.proj === projId);
  const blocking = projTasks.filter(t => !['complete', 'billed', 'cancelled'].includes(t.status));
  if (blocking.length > 0) {
    toast('⚠ Cannot close — ' + blocking.length + ' open task(s) remaining.', 'error');
    return;
  }

  // ── Build PDF ──
  const { jsPDF } = window.jspdf;
  const doc = new jsPDF({ orientation: 'portrait', unit: 'pt', format: 'letter' });
  const pageW = doc.internal.pageSize.getWidth();
  const margin = 48;
  const contentW = pageW - margin * 2;
  let y = margin;

  const fmtD = ds => ds ? new Date(ds + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '—';
  const fmt$ = n => n > 0 ? '$' + Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '—';

  // Header
  doc.setFillColor(30, 30, 40);
  doc.rect(0, 0, pageW, 72, 'F');
  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(18);
  doc.text('CLOSING REPORT', margin, 30);
  doc.setFontSize(11);
  doc.setFont('helvetica', 'normal');
  doc.text(proj.name, margin, 48);
  doc.text('Generated: ' + fmtD(new Date().toISOString().slice(0, 10)), margin, 63);
  y = 90;

  // Project info block
  doc.setTextColor(40, 40, 50);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  const infoLines = [
    ['Client', info.client || '—'],
    ['Start Date', fmtD(info.startDate)],
    ['End Date', fmtD(info.endDate)],
    ['Test Complete Date', fmtD(info.testcompleteDate)],
  ];
  infoLines.forEach(([label, val]) => {
    doc.setFont('helvetica', 'bold'); doc.text(label + ':', margin, y);
    doc.setFont('helvetica', 'normal'); doc.text(val, margin + 130, y);
    y += 16;
  });
  y += 12;

  // Tasks table
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.text('Tasks', margin, y); y += 6;
  doc.setDrawColor(200, 200, 210);
  doc.line(margin, y, margin + contentW, y); y += 12;

  const billedTasks = projTasks.filter(t => ['complete', 'billed', 'cancelled'].includes(t.status));
  if (billedTasks.length > 0) {
    doc.autoTable({
      startY: y,
      margin: { left: margin, right: margin },
      head: [['Task', 'Status', 'Fixed Price', 'Completed']],
      body: billedTasks.map(t => [
        t.name || '—',
        t.status || '—',
        t.fixedPrice > 0 ? fmt$(t.fixedPrice) : '—',
        fmtD(t.completedDate || t.billedDate),
      ]),
      styles: { fontSize: 9, cellPadding: 4 },
      headStyles: { fillColor: [50, 50, 65], textColor: 255, fontStyle: 'bold' },
      alternateRowStyles: { fillColor: [248, 248, 252] },
    });
    y = doc.lastAutoTable.finalY + 16;
  }

  // Totals
  const totalBilled = projTasks.filter(t => t.status === 'billed').reduce((s, t) => s + (t.fixedPrice || 0), 0);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.text('Total Billed:', margin, y);
  doc.setFont('helvetica', 'normal');
  doc.text(fmt$(totalBilled), margin + 130, y);

  doc.save(proj.name.replace(/[^a-z0-9]/gi, '_') + '_closing_report.pdf');

  // ── Mark as Closing in DB and memory ──
  info.status = 'closing';
  if (sb) dbUpdate('project_info', projId, { status: 'closing' });
  // Real notification (replaces the old fake "has been notified" toast)
  notifyJordanOfClosing(projId).then(ok => {
    if (ok) toast('PDF downloaded — project marked Closing. Jordan has been notified for approval.');
    else    toast('PDF downloaded — project marked Closing.');
  });
  if (typeof updateClosingBadge === 'function') updateClosingBadge();
  renderClosingReport();
}

function approveClosing(projId) {
  const info = projectInfo[projId];
  if (!info) return;
  const today = new Date().toISOString().slice(0, 10);
  info.status = 'closed';
  if (!info.endDate) info.endDate = today;
  const payload = { status: 'closed' };
  if (!info.endDate || info.endDate === today) payload.end_date = today;
  if (sb) dbUpdate('project_info', projId, payload);
  toast('✓ Project approved and closed. Closed date set to today.');
  if (typeof updateClosingBadge === 'function') updateClosingBadge();
  renderClosingReport();
}

function rejectClosing(projId) {
  const reason = prompt('Reason for rejection (will be noted):');
  if (reason === null) return; // cancelled
  const info = projectInfo[projId];
  if (!info) return;
  info.status = 'complete';
  if (sb) dbUpdate('project_info', projId, { status: 'complete' });
  toast('Closing rejected — project returned to Ready to Close.' + (reason ? ' Reason: ' + reason : ''));
  if (typeof updateClosingBadge === 'function') updateClosingBadge();
  renderClosingReport();
}


// ===== CLOSED JOBS REPORT =====
// Pooled job-rate reporting for closed jobs, by month within a year, plus a
// year total. Pooled rate = SUM(billed - expenses) / SUM(hours) across jobs --
// NOT the mean of per-job rates (which over-weights tiny high-rate jobs).
// Sources mirror the per-project Job Rate card exactly:
//   billed   = sum of fixedPrice on the job's 'billed' tasks
//   hours    = projectInfo[id].actualHours (stored total across timesheet weeks)
//   expenses = sum of 'actual' on the job's expenseStore rows
// A job is "closed in <year>" when projectInfo.status === 'closed' and its
// endDate falls in that calendar year. Zero-hour jobs are excluded from the
// pooled rate (can't attribute a rate) but still counted in Jobs/Billed.

const CJ_MONTHS = ['January','February','March','April','May','June','July','August','September','October','November','December'];
let cjExpanded = new Set();

function cjFmt$(n) { return '$' + (n||0).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2}); }
function cjFmtH(n) { return (n||0).toLocaleString('en-US',{minimumFractionDigits:0,maximumFractionDigits:1}) + 'h'; }
function cjRateColor(r) { return r === null ? 'var(--muted)' : r >= 150 ? 'var(--green)' : r >= 75 ? 'var(--amber)' : 'var(--red)'; }
function cjRateStr(r) { return r === null ? '\u2014' : '$' + Math.round(r) + '/hr'; }

function cjGetYear() {
  const el = document.getElementById('tab-closedjobs');
  const y = el && el.dataset.year ? parseInt(el.dataset.year, 10) : NaN;
  return isNaN(y) ? new Date().getFullYear() : y;
}

function cjSetYear(delta) {
  const el = document.getElementById('tab-closedjobs');
  if (!el) return;
  el.dataset.year = String(cjGetYear() + delta);
  cjExpanded.clear();
  renderClosedJobsReport();
}

function cjToggleMonth(m) {
  m = parseInt(m, 10);
  if (cjExpanded.has(m)) cjExpanded.delete(m); else cjExpanded.add(m);
  renderClosedJobsReport();
}

// Collect closed-job records for a given calendar year.
function cjCollectJobs(year) {
  return projects.map(function(p) {
    const info = projectInfo[p.id] || {};
    if (info.status !== 'closed') return null;
    // Exclude overhead/internal jobs whose number starts with a letter (e.g.
    // N2025 Lab Maintenance) — these track hours but have no customer billing.
    if (/^[A-Za-z]/.test((p.name || '').trim())) return null;
    const cd = info.endDate;
    if (!cd) return null;
    const d = new Date(cd + 'T00:00:00');
    if (isNaN(d.getTime()) || d.getFullYear() !== year) return null;
    // Closed projects' tasks are NOT loaded into taskStore (only open projects
    // are), so billed comes from the stored project_info.billed_revenue total --
    // the same column the dashboard revenue chart uses.
    const billed = info.billedRevenue || 0;
    const hours = info.actualHours || 0;
    const expenses = expenseStore.filter(function(e){ return e.projId === p.id; })
                                 .reduce(function(s,e){ return s + (e.actual||0); }, 0);
    return { p: p, info: info, closeDate: cd, month: d.getMonth(),
             billed: billed, hours: hours, expenses: expenses, margin: billed - expenses };
  }).filter(Boolean);
}

// Aggregate a list of job records into totals + a pooled rate.
function cjAgg(list) {
  const billed   = list.reduce(function(s,j){ return s + j.billed; }, 0);
  const expenses = list.reduce(function(s,j){ return s + j.expenses; }, 0);
  const hours    = list.reduce(function(s,j){ return s + j.hours; }, 0);
  const rated    = list.filter(function(j){ return j.hours > 0; });
  const rHours   = rated.reduce(function(s,j){ return s + j.hours; }, 0);
  const rMargin  = rated.reduce(function(s,j){ return s + j.margin; }, 0);
  return {
    count: list.length,
    billed: billed,
    expenses: expenses,
    margin: billed - expenses,
    hours: hours,
    rate: rHours > 0 ? rMargin / rHours : null,
    excluded: list.length - rated.length
  };
}

function renderClosedJobsReport() {
  const el = document.getElementById('tab-closedjobs');
  if (!el) return;

  const year = cjGetYear();
  const jobs = cjCollectJobs(year);
  const yr = cjAgg(jobs);

  const byMonth = {};
  jobs.forEach(function(j){ (byMonth[j.month] = byMonth[j.month] || []).push(j); });
  const monthsWithJobs = Object.keys(byMonth).map(Number).sort(function(a,b){ return a - b; });

  const thStyle = 'text-align:left;padding:10px 14px;font-size:10px;font-weight:700;letter-spacing:.8px;text-transform:uppercase;color:var(--muted)';
  const thR = thStyle + ';text-align:right';
  const thC = thStyle + ';text-align:center';

  const chips =
    '<div style="display:flex;gap:12px;flex-wrap:wrap;margin-bottom:22px">' +
      '<div style="background:var(--surface2);border:1px solid var(--border);border-radius:10px;padding:12px 20px;min-width:130px">' +
        '<div style="font-size:10px;font-weight:700;letter-spacing:.5px;text-transform:uppercase;color:var(--muted);margin-bottom:4px">Jobs Closed</div>' +
        '<div style="font-size:28px;font-family:DM Serif Display,serif;color:var(--text)">' + yr.count + '</div>' +
      '</div>' +
      '<div style="background:rgba(91,156,246,0.08);border:1px solid rgba(91,156,246,0.3);border-radius:10px;padding:12px 20px;min-width:130px">' +
        '<div style="font-size:10px;font-weight:700;letter-spacing:.5px;text-transform:uppercase;color:var(--blue);margin-bottom:4px">Billed</div>' +
        '<div style="font-size:24px;font-family:DM Serif Display,serif;color:var(--text)">' + cjFmt$(yr.billed) + '</div>' +
      '</div>' +
      '<div style="background:rgba(232,162,52,0.08);border:1px solid rgba(232,162,52,0.3);border-radius:10px;padding:12px 20px;min-width:130px">' +
        '<div style="font-size:10px;font-weight:700;letter-spacing:.5px;text-transform:uppercase;color:var(--amber);margin-bottom:4px">Expenses</div>' +
        '<div style="font-size:24px;font-family:DM Serif Display,serif;color:var(--text)">' + cjFmt$(yr.expenses) + '</div>' +
      '</div>' +
      '<div style="background:rgba(76,175,125,0.08);border:1px solid rgba(76,175,125,0.3);border-radius:10px;padding:12px 20px;min-width:130px">' +
        '<div style="font-size:10px;font-weight:700;letter-spacing:.5px;text-transform:uppercase;color:#4caf7d;margin-bottom:4px">Pooled Rate</div>' +
        '<div style="font-size:28px;font-family:DM Serif Display,serif;color:' + cjRateColor(yr.rate) + '">' + cjRateStr(yr.rate) + '</div>' +
      '</div>' +
    '</div>';

  const header =
    '<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:18px;flex-wrap:wrap;gap:10px">' +
      '<div>' +
        '<div style="font-family:DM Serif Display,serif;font-size:22px;color:var(--text)">\uD83D\uDCCA Closed Jobs \u2014 Pooled Rate</div>' +
        '<div style="font-size:12px;color:var(--muted);margin-top:2px">(Billed \u2212 Expenses) \u00F7 Hours, pooled across jobs closed each period</div>' +
      '</div>' +
      '<div style="display:flex;align-items:center;gap:8px">' +
        '<div style="display:flex;align-items:center;gap:4px;background:var(--surface2);border:1px solid var(--border);border-radius:8px;padding:4px">' +
          '<button class="btn btn-ghost" style="font-size:14px;padding:4px 10px" onclick="cjSetYear(-1)" title="Previous year">\u25C0</button>' +
          '<span style="font-family:JetBrains Mono,monospace;font-size:15px;font-weight:700;color:var(--text);min-width:48px;text-align:center">' + year + '</span>' +
          '<button class="btn btn-ghost" style="font-size:14px;padding:4px 10px" onclick="cjSetYear(1)" title="Next year">\u25B6</button>' +
        '</div>' +
        '<button class="btn btn-ghost" style="font-size:12px" onclick="cjExportPdf()">\uD83D\uDCC4 PDF</button>' +
      '</div>' +
    '</div>';

  if (jobs.length === 0) {
    el.innerHTML = header + chips +
      '<div style="text-align:center;padding:48px;color:var(--muted)">' +
        '<div style="font-size:40px;margin-bottom:12px">\uD83D\uDCED</div>' +
        '<div style="font-size:15px;font-weight:600;color:var(--text);margin-bottom:6px">No jobs closed in ' + year + '</div>' +
        '<div style="font-size:13px">Use the year arrows to look at another year.</div>' +
      '</div>';
    return;
  }

  const rows = monthsWithJobs.map(function(m) {
    const a = cjAgg(byMonth[m]);
    const open = cjExpanded.has(m);
    const main =
      '<tr style="border-bottom:1px solid var(--border);cursor:pointer;background:' + (open ? 'var(--surface2)' : 'transparent') + '" onclick="cjToggleMonth(' + m + ')">' +
        '<td style="padding:11px 14px;font-size:13px;font-weight:600;color:var(--text)"><span style="display:inline-block;width:14px;color:var(--muted)">' + (open ? '\u25BE' : '\u25B8') + '</span> ' + CJ_MONTHS[m] + '</td>' +
        '<td style="padding:11px 14px;text-align:center;font-size:13px;color:var(--text)">' + a.count + '</td>' +
        '<td style="padding:11px 14px;text-align:right;font-family:JetBrains Mono,monospace;font-size:12px;color:var(--blue)">' + cjFmt$(a.billed) + '</td>' +
        '<td style="padding:11px 14px;text-align:right;font-family:JetBrains Mono,monospace;font-size:12px;color:var(--amber)">' + cjFmt$(a.expenses) + '</td>' +
        '<td style="padding:11px 14px;text-align:right;font-family:JetBrains Mono,monospace;font-size:12px;color:var(--text)">' + cjFmt$(a.margin) + '</td>' +
        '<td style="padding:11px 14px;text-align:right;font-family:JetBrains Mono,monospace;font-size:12px;color:var(--text)">' + cjFmtH(a.hours) + '</td>' +
        '<td style="padding:11px 14px;text-align:right;font-family:JetBrains Mono,monospace;font-size:13px;font-weight:700;color:' + cjRateColor(a.rate) + '">' + cjRateStr(a.rate) + (a.excluded ? '<span style="font-size:9px;color:var(--red);font-family:DM Sans,sans-serif;font-weight:600"> *' + a.excluded + '</span>' : '') + '</td>' +
      '</tr>';

    if (!open) return main;

    const jobRows = byMonth[m].slice().sort(function(x,y){ return x.closeDate.localeCompare(y.closeDate); }).map(function(j) {
      const r = j.hours > 0 ? j.margin / j.hours : null;
      return '<tr style="border-bottom:1px solid var(--border);background:var(--surface)">' +
        '<td style="padding:8px 14px 8px 34px;font-size:12px;color:var(--text)">' + (j.p.emoji ? j.p.emoji + ' ' : '') + j.p.name +
          '<span style="font-size:11px;color:var(--muted);margin-left:6px">' + (j.info.client || '') + '</span></td>' +
        '<td style="padding:8px 14px;text-align:center;font-size:11px;color:var(--muted);font-family:JetBrains Mono,monospace">' + new Date(j.closeDate+'T00:00:00').toLocaleDateString('en-US',{month:'short',day:'numeric'}) + '</td>' +
        '<td style="padding:8px 14px;text-align:right;font-family:JetBrains Mono,monospace;font-size:11px;color:var(--blue)">' + cjFmt$(j.billed) + '</td>' +
        '<td style="padding:8px 14px;text-align:right;font-family:JetBrains Mono,monospace;font-size:11px;color:var(--amber)">' + cjFmt$(j.expenses) + '</td>' +
        '<td style="padding:8px 14px;text-align:right;font-family:JetBrains Mono,monospace;font-size:11px;color:var(--muted)">' + cjFmt$(j.margin) + '</td>' +
        '<td style="padding:8px 14px;text-align:right;font-family:JetBrains Mono,monospace;font-size:11px;color:' + (j.hours>0?'var(--text)':'var(--red)') + '">' + (j.hours>0?cjFmtH(j.hours):'0h *') + '</td>' +
        '<td style="padding:8px 14px;text-align:right;font-family:JetBrains Mono,monospace;font-size:12px;color:' + cjRateColor(r) + '">' + cjRateStr(r) + '</td>' +
      '</tr>';
    }).join('');
    return main + jobRows;
  }).join('');

  const totalRow =
    '<tr style="border-top:2px solid var(--border);background:var(--surface2)">' +
      '<td style="padding:12px 14px;font-size:12px;font-weight:700;letter-spacing:.5px;text-transform:uppercase;color:var(--text)">' + year + ' Total</td>' +
      '<td style="padding:12px 14px;text-align:center;font-size:13px;font-weight:700;color:var(--text)">' + yr.count + '</td>' +
      '<td style="padding:12px 14px;text-align:right;font-family:JetBrains Mono,monospace;font-size:13px;font-weight:700;color:var(--blue)">' + cjFmt$(yr.billed) + '</td>' +
      '<td style="padding:12px 14px;text-align:right;font-family:JetBrains Mono,monospace;font-size:13px;font-weight:700;color:var(--amber)">' + cjFmt$(yr.expenses) + '</td>' +
      '<td style="padding:12px 14px;text-align:right;font-family:JetBrains Mono,monospace;font-size:13px;font-weight:700;color:var(--text)">' + cjFmt$(yr.margin) + '</td>' +
      '<td style="padding:12px 14px;text-align:right;font-family:JetBrains Mono,monospace;font-size:13px;font-weight:700;color:var(--text)">' + cjFmtH(yr.hours) + '</td>' +
      '<td style="padding:12px 14px;text-align:right;font-family:JetBrains Mono,monospace;font-size:14px;font-weight:800;color:' + cjRateColor(yr.rate) + '">' + cjRateStr(yr.rate) + '</td>' +
    '</tr>';

  const table =
    '<div style="background:var(--surface);border:1px solid var(--border);border-radius:10px;overflow:hidden">' +
      '<table style="width:100%;border-collapse:collapse">' +
        '<thead><tr style="background:var(--surface2);border-bottom:2px solid var(--border)">' +
          '<th style="' + thStyle + '">Month</th>' +
          '<th style="' + thC + '">Jobs</th>' +
          '<th style="' + thR + '">Billed</th>' +
          '<th style="' + thR + '">Expenses</th>' +
          '<th style="' + thR + '">Margin</th>' +
          '<th style="' + thR + '">Hours</th>' +
          '<th style="' + thR + '">Pooled Rate</th>' +
        '</tr></thead>' +
        '<tbody>' + rows + '</tbody>' +
        '<tfoot>' + totalRow + '</tfoot>' +
      '</table>' +
    '</div>';

  const note = yr.excluded
    ? '<div style="font-size:11px;color:var(--red);margin-top:10px">* ' + yr.excluded + ' closed job' + (yr.excluded>1?'s':'') + ' had no logged hours and ' + (yr.excluded>1?'are':'is') + ' excluded from the pooled rate (still counted in Jobs and Billed). Click a month to see which.</div>'
    : '<div style="font-size:11px;color:var(--muted);margin-top:10px">Pooled rate = total (Billed \u2212 Expenses) \u00F7 total Hours across jobs closed in the period. Click any month to expand its jobs.</div>';

  el.innerHTML = header + chips + table + note;
}

function cjExportPdf() {
  const year = cjGetYear();
  const jobs = cjCollectJobs(year);
  const yr = cjAgg(jobs);
  const byMonth = {};
  jobs.forEach(function(j){ (byMonth[j.month] = byMonth[j.month] || []).push(j); });
  const monthsWithJobs = Object.keys(byMonth).map(Number).sort(function(a,b){ return a - b; });

  if (jobs.length === 0) { toast('No jobs closed in ' + year + ' to export.', 'error'); return; }

  const { jsPDF } = window.jspdf;
  const doc = new jsPDF({ orientation: 'portrait', unit: 'pt', format: 'letter' });
  const pageW = doc.internal.pageSize.getWidth();
  const margin = 48;
  const fmt$ = function(n){ return '$' + (n||0).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2}); };
  const fmtH = function(n){ return (n||0).toLocaleString('en-US',{minimumFractionDigits:0,maximumFractionDigits:1}) + 'h'; };
  const rateStr = function(r){ return r === null ? '\u2014' : '$' + Math.round(r) + '/hr'; };

  doc.setFillColor(30, 30, 40);
  doc.rect(0, 0, pageW, 72, 'F');
  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold'); doc.setFontSize(18);
  doc.text('CLOSED JOBS - POOLED RATE', margin, 30);
  doc.setFontSize(11); doc.setFont('helvetica', 'normal');
  doc.text('Year ' + year, margin, 48);
  doc.text('Generated: ' + new Date().toLocaleDateString('en-US',{month:'short',day:'numeric',year:'numeric'}), margin, 63);

  const body = monthsWithJobs.map(function(m){
    const a = cjAgg(byMonth[m]);
    return [CJ_MONTHS[m], String(a.count), fmt$(a.billed), fmt$(a.expenses), fmt$(a.margin), fmtH(a.hours), rateStr(a.rate)];
  });
  body.push([year + ' TOTAL', String(yr.count), fmt$(yr.billed), fmt$(yr.expenses), fmt$(yr.margin), fmtH(yr.hours), rateStr(yr.rate)]);

  doc.autoTable({
    startY: 92,
    margin: { left: margin, right: margin },
    head: [['Month','Jobs','Billed','Expenses','Margin','Hours','Pooled Rate']],
    body: body,
    styles: { fontSize: 9, cellPadding: 5 },
    headStyles: { fillColor: [50, 50, 65], textColor: 255, fontStyle: 'bold' },
    alternateRowStyles: { fillColor: [248, 248, 252] },
    columnStyles: { 1:{halign:'center'}, 2:{halign:'right'}, 3:{halign:'right'}, 4:{halign:'right'}, 5:{halign:'right'}, 6:{halign:'right'} },
    didParseCell: function(d){ if (d.section === 'body' && d.row.index === body.length - 1) { d.cell.styles.fontStyle = 'bold'; d.cell.styles.fillColor = [235,235,242]; } }
  });

  let y = doc.lastAutoTable.finalY + 16;
  if (yr.excluded) {
    doc.setTextColor(200, 60, 60); doc.setFont('helvetica','italic'); doc.setFontSize(9);
    doc.text(yr.excluded + ' closed job' + (yr.excluded>1?'s':'') + ' had no logged hours and ' + (yr.excluded>1?'were':'was') + ' excluded from the pooled rate.', margin, y);
  }

  doc.save('closed_jobs_pooled_rate_' + year + '.pdf');
}
