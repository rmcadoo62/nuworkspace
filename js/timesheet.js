
// ===== TIMESHEET =====
// ===== TIMESHEET =====
// Data: tsData[weekKey][rowIndex] = {projId, taskName, hours:{Mon:..,Tue:..,..}}
const OVERHEAD_CATS = [
  'General Overhead','Sales Support','Sick',
  'Vacation Time','Personal Time','Holiday','Snow Day'
];



// ===== SEARCHABLE PROJECT PICKER (TIMESHEET) =====
// ===== SEARCHABLE PROJECT PICKER (TIMESHEET) =====
let tsProjFocusIdx = {}; // track keyboard focus per row

function openTsProjDropdown(key, ri) {
  const dd = document.getElementById('ts-proj-dd-'+key+'-'+ri);
  const inp = document.getElementById('ts-proj-input-'+key+'-'+ri);
  if (!dd || !inp) return;
  inp.value = '';
  renderTsProjDropdown(key, ri, '');
  dd.classList.add('open');
  tsProjFocusIdx[key+'-'+ri] = -1;

  // Close when clicking outside
  setTimeout(() => {
    const handler = function(e) {
      const wrap = document.getElementById('ts-picker-wrap-'+key+'-'+ri);
      if (wrap && !wrap.contains(e.target)) {
        closeTsProjDropdown(key, ri);
        document.removeEventListener('click', handler);
      }
    };
    document.addEventListener('click', handler);
  }, 10);
}

function closeTsProjDropdown(key, ri) {
  const dd = document.getElementById('ts-proj-dd-'+key+'-'+ri);
  if (dd) dd.classList.remove('open');
  // Restore display name if nothing selected
  const row = tsData[key] && tsData[key][ri];
  const inp = document.getElementById('ts-proj-input-'+key+'-'+ri);
  if (inp && row && !row.isOverhead) {
    const p = projects.find(x => x.id === row.projId);
    inp.value = p ? p.emoji+' '+p.name : '';
  }
}

function renderTsProjDropdown(key, ri, search) {
  const dd = document.getElementById('ts-proj-dd-'+key+'-'+ri);
  if (!dd) return;
  // Search on name only — strip any emoji/spaces the user may have typed
  const q = search.replace(/[^a-zA-Z0-9 \-]/g, '').toLowerCase().trim();
  const openProjects = projects.filter(p => {
    const info = projectInfo[p.id];
    return !info || info.status !== 'closed';
  });
  const filtered = q === '' ? openProjects : openProjects.filter(p =>
    p.name.toLowerCase().includes(q)
  );
  let html = '<div class="ts-proj-drop-list" id="ts-proj-drop-list-'+key+'-'+ri+'">';
  if (filtered.length === 0 && !q.includes('over')) {
    html += '<div class="ts-proj-drop-empty">No projects match</div>';
  }
  filtered.forEach((p, i) => {
    html += '<div class="ts-proj-drop-item" data-idx="'+i+'" data-id="'+p.id+'"'+
      ' onmousedown="selectTsProjItem(event,\''+key+'\','+ri+',\''+p.id+'\')">'+
      '<span>'+p.emoji+'</span><span>'+p.name+'</span></div>';
  });
  // Always show Overhead at bottom
  if (!q || 'overhead'.includes(q)) {
    html += '<div class="ts-proj-drop-divider">Overhead</div>';
    OVERHEAD_CATS.forEach(cat => {
      html += '<div class="ts-proj-drop-item overhead"'+
        ' onmousedown="selectTsOverheadItem(event,\''+key+'\','+ri+',\''+cat.replace(/'/g,"\'")+'\')">'+
        '<span>⬡</span><span>'+cat+'</span></div>';
    });
  }
  html += '</div>';
  dd.innerHTML = html;
}

function filterTsProjDropdown(key, ri, search) {
  const dd = document.getElementById('ts-proj-dd-'+key+'-'+ri);
  if (dd && !dd.classList.contains('open')) dd.classList.add('open');
  renderTsProjDropdown(key, ri, search);
}

function selectTsProjItem(e, key, ri, projId) {
  e.preventDefault();
  const row = tsData[key][ri];
  row.isOverhead = false;
  row.projId = projId;
  row.taskName = '';
  row.taskId = null;
  row.overheadCat = '';
  closeTsProjDropdown(key, ri);
  // Re-render so the row moves into the correct project group (grouped layout)
  renderTimesheet();
  // Auto-focus the new row's task dropdown for fast entry
  setTimeout(() => {
    const sel = document.getElementById('ts-task-'+key+'-'+ri);
    if (sel) sel.focus();
  }, 50);
}

function selectTsOverheadItem(e, key, ri, cat) {
  e.preventDefault();
  const row = tsData[key][ri];
  row.isOverhead = true;
  row.projId = '';
  row.taskName = '';
  row.overheadCat = cat;
  renderTimesheet();
}

function tsProjKeydown(e, key, ri) {
  const dd = document.getElementById('ts-proj-dd-'+key+'-'+ri);
  if (!dd || !dd.classList.contains('open')) return;
  const items = dd.querySelectorAll('.ts-proj-drop-item');
  let idx = tsProjFocusIdx[key+'-'+ri] || -1;
  if (e.key === 'ArrowDown') { e.preventDefault(); idx = Math.min(idx+1, items.length-1); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); idx = Math.max(idx-1, 0); }
  else if (e.key === 'Enter' && idx >= 0) { e.preventDefault(); items[idx].dispatchEvent(new MouseEvent('mousedown')); return; }
  else if (e.key === 'Escape') { closeTsProjDropdown(key, ri); return; }
  tsProjFocusIdx[key+'-'+ri] = idx;
  items.forEach((el, i) => el.classList.toggle('focused', i === idx));
  if (items[idx]) items[idx].scrollIntoView({block:'nearest'});
}


// ===== TIMESHEET STATUS =====
// ===== TIMESHEET STATUS =====
async function loadTsStatuses() {
  if (!sb) return;
  const { data } = await sb.from('timesheet_weeks').select('*');
  if (!data) return;
  data.forEach(r => {
    tsWeekStatuses[r.id] = {
      id: r.id,
      weekKey: r.week_key,
      status: r.status,
      employeeId: r.employee_id,
      submittedBy: r.submitted_by,
      rejectionNote: r.rejection_note || '',
      approvedBy: r.approved_by || ''
    };
  });

}
function getTsWeekStatus(key) {
  const emp = currentEmployee;
  if (!emp) return null;
  // Find status for this employee + week
  return Object.values(tsWeekStatuses).find(s => s.weekKey === key && s.employeeId === emp.id) || null;
}


function setTsProxy(empId) {
  proxyEmployee = empId ? employees.find(e => e.id === empId) : null;
  // When switching employee context, renderTimesheet will use getTsKey
  // which now includes the empId, so each person's data is isolated
  renderTimesheet();
}

// Override getWeekStatusObj to use proxyEmployee when set
const _origGetWeekStatusObj = getWeekStatusObj;
function getWeekStatusObj(key) {
  const emp = proxyEmployee || currentEmployee;
  if (!emp) return null;
  const weekDate = key.includes('|') ? key.split('|')[1] : key;
  const match = Object.values(tsWeekStatuses).find(s => s.weekKey === weekDate && s.employeeId === emp.id);
  return match || null;
}

// Override isWeekLocked — uses proxyEmployee when set, and strips empId prefix from key
function isWeekLocked(key) {
  const emp = proxyEmployee || currentEmployee;
  if (!emp) return false;
  // key may be 'empId|weekDate' — strip to just the date for status lookup
  const weekDate = key.includes('|') ? key.split('|')[1] : key;
  const status = Object.values(tsWeekStatuses).find(s => s.weekKey === weekDate && s.employeeId === emp.id);
  // Rejected timesheets are always editable so corrections can be made
  if (!status) return false;
  // Approver override — editAndApprove() deliberately opens a submitted or
  // approved week in proxy mode so the approver can correct it in place.
  // Without this bypass renderTimesheet() disables every input (it gates the
  // cells on isWeekLocked) and the injected "Save & Approve" button has
  // nothing to save. Scoped to the exact week status being edited, so it can
  // never unlock anyone else's week — including the approver's own.
  if (window._editApproveWsId && status.id === window._editApproveWsId) return false;
  return status.status === 'submitted' || status.status === 'approved';
}


async function autoApproveProxyTimesheet() {
  const key = getTsKey(tsWeekOffset);
  const emp = proxyEmployee;
  if (!emp || !sb) return;
  const rows = tsData[key] || [];
  const ohData2 = tsData['oh_' + key] || {};
  const projHours = rows.reduce((s,r) => s + Object.values(r.hours).reduce((a,b)=>a+b,0), 0);
  const ohHours2 = OVERHEAD_CATS.reduce((s,cat) => s + Object.values(ohData2[cat]||{}).reduce((a,b)=>a+b,0), 0);
  const totalHours = projHours + ohHours2;
  // Part-timers can legitimately work 0 hours in a week, and they don't
  // track sick/vacation/PTO, so there's nothing to enter. Let the approver
  // record a 0-hour week so it lands as Approved 0.0h in Reports and shows
  // as a column of dashes on Print Payroll — i.e. "handled, not missed."
  // Full-timers keep the block: a 0 there almost always means missing PTO.
  const isZeroWeek = totalHours === 0;
  if (isZeroWeek && emp.empType !== 'parttime') { toast('No hours to save'); return; }

  const weekDateAA = key.includes('|') ? key.split('|')[1] : key;

  // DELETE existing entries then INSERT fresh — avoids duplicate rows
  const { error: aaDelErr } = await sb.from('timesheet_entries')
    .delete()
    .eq('employee_id', emp.id)
    .eq('week_start', weekDateAA);
  if (aaDelErr) {
    console.error('[autoApprove] DELETE failed:', aaDelErr);
    toast('⚠ Delete failed — aborting approval: ' + (aaDelErr.message||''));
    return;
  }

  const aaFailed = [];

  // UPSERT project rows (project_id + task_id both non-null → unique constraint applies)
  for (const row of rows) {
    if (row.isOverhead) continue; // overhead handled below
    const hasHours = Object.values(row.hours).some(h=>h>0);
    if (!hasHours) continue;
    const aaPayload = {
      week_start: weekDateAA, project_id: row.projId||null,
      task_name: row.taskName||null,
      task_id: row.taskId||null,
      hours_json: JSON.stringify(row.hours),
      employee_id: emp.id,
      is_overhead: false, overhead_cat: null,
    };
    const { error: aaErr } = await sb.from('timesheet_entries')
      .upsert(aaPayload, { onConflict: 'week_start,employee_id,task_id,project_id' });
    if (aaErr) {
      console.error('[autoApprove] UPSERT project-row failed:', { payload: aaPayload, error: aaErr });
      aaFailed.push({ kind:'project', payload: aaPayload, error: aaErr });
    }
  }
  // INSERT overhead rows (unique constraint doesn't apply — DELETE above clears priors)
  const ohData = tsData['oh_' + key] || {};
  for (const cat of OVERHEAD_CATS) {
    const hours = ohData[cat] || {0:0,1:0,2:0,3:0,4:0,5:0,6:0};
    if (!Object.values(hours).some(h=>h>0)) continue;
    const aaOhPayload = {
      week_start: weekDateAA, project_id: null,
      task_name: '⬡ ' + cat,
      hours_json: JSON.stringify(hours),
      employee_id: emp.id,
      is_overhead: true, overhead_cat: cat,
    };
    const { error: aaOhErr } = await sb.from('timesheet_entries').insert(aaOhPayload);
    if (aaOhErr) {
      console.error('[autoApprove] INSERT overhead-row failed:', { payload: aaOhPayload, error: aaOhErr });
      aaFailed.push({ kind:'overhead', payload: aaOhPayload, error: aaOhErr });
    }
  }

  // Don't mark the week as approved if rows failed — that'd lock a broken timesheet.
  if (aaFailed.length > 0) {
    const first = aaFailed[0];
    const code = first.error?.code || '';
    const msg  = first.error?.message || 'unknown error';
    toast('⚠ ' + aaFailed.length + ' row(s) did NOT save — approval aborted · ' + code + ' ' + msg);
    return;
  }

  // Upsert as approved directly
  const weekDate2 = key.includes('|') ? key.split('|')[1] : key;
  const weekRow = {
    week_key: weekDate2, week_start: weekDate2,
    employee_id: emp.id, employee_name: emp.name,
    submitted_by: currentEmployee ? currentEmployee.id : null,
    approver_id: currentEmployee ? currentEmployee.id : null,
    approved_by: currentEmployee ? currentEmployee.id : null,
    status: 'approved',
  };
  const existing = Object.values(tsWeekStatuses).find(s => s.weekKey === weekDate2 && s.employeeId === emp.id);
  if (existing) {
    await sb.from('timesheet_weeks').update(weekRow).eq('id', existing.id);
    tsWeekStatuses[existing.id] = { ...tsWeekStatuses[existing.id], ...weekRow, weekKey: weekDate2 };
  } else {
    const { data } = await sb.from('timesheet_weeks').insert(weekRow).select().single();
    if (data) tsWeekStatuses[data.id] = { ...weekRow, id: data.id, weekKey: weekDate2, employeeId: emp.id };
  }
  // Sync actual_hours for all projects touched
  const affectedIds = [...new Set((tsData[key]||[]).map(r => r.projId).filter(Boolean))];
  for (const pid of affectedIds) {
    if (typeof syncProjActualHours === 'function') await syncProjActualHours(pid);
  }
  toast(isZeroWeek
    ? '✓ 0-hour week recorded & approved for ' + emp.name
    : '✓ Timesheet saved & approved for ' + emp.name);
  await loadTsStatuses();

  // Re-fetch this employee's entries from DB into tsData so any
  // subsequent re-renders (including realtime-triggered ones) show
  // the correctly saved values — not stale in-memory data.
  try {
    const { data: freshRows } = await sb.from('timesheet_entries')
      .select('*')
      .eq('employee_id', emp.id)
      .eq('week_start', weekDate2);
    if (freshRows) {
      tsData[key] = [];
      const ohKey = 'oh_' + key;
      tsData[ohKey] = {};
      const ohCmtKey = 'oh_comments_' + key;
      tsData[ohCmtKey] = {};
      freshRows.forEach(r => {
        if (r.is_overhead && r.overhead_cat) {
          tsData[ohKey][r.overhead_cat] = JSON.parse(r.hours_json || '{}');
          tsData[ohCmtKey][r.overhead_cat] = JSON.parse(r.notes_json || '{}');
        } else {
          tsData[key].push({
            _id: r.id, projId: r.project_id||'', taskName: r.task_name||'',
            taskId: r.task_id||null,
            isOverhead: r.is_overhead||false, overheadCat: r.overhead_cat||'',
            hours: JSON.parse(r.hours_json||'{}'),
            comments: JSON.parse(r.notes_json||'{}'),
          });
        }
      });
    }
  } catch(e) { console.warn('Could not refresh timesheet entries after save:', e); }

  renderTimesheet();
}

async function submitTimesheet() {
  // For paper employees entered by manager — auto-approve, skip submit flow
  // Only if proxy is actively selected (not own timesheet)
  // Auto-approve only when proxy dropdown is actively set to a paper TS employee
  const proxySelect = document.querySelector('.ts-proxy-select');
  const isInProxyMode = proxySelect && proxySelect.value !== '' && proxyEmployee && proxyEmployee.isPaperTs;
  if (isInProxyMode) {
    await autoApproveProxyTimesheet();
    return;
  }
  // Viewing someone else's (digital) timesheet — Edit & Approve, View, or the
  // week arrows from either. Everything below submits currentEmployee's OWN
  // week, so a click here used to submit the approver's timesheet and leave
  // the employee's untouched. The button is hidden in this mode now; this is
  // the backstop.
  if (proxyEmployee && currentEmployee && proxyEmployee.id !== currentEmployee.id) {
    toast('\u26A0 This is ' + proxyEmployee.name + "'s timesheet \u2014 use \u2713 Save & Approve");
    return;
  }
  // Build key using currentEmployee only — never proxy — this is the employee's own submit
  // Use the pinned week the grid actually rendered, NOT a freshly recomputed offset —
  // recomputing getWeekKey(tsWeekOffset) at submit time submits the wrong week if the
  // clock has crossed the Sat->Sun boundary while the tab was open (the "Lucas bug").
  const weekDate = tsRenderedWeekStart || getWeekKey(tsWeekOffset);
  const key = currentEmployee.id + '|' + weekDate;
  const emp = currentEmployee;
  if (!emp) { toast('You must be signed in as an employee to submit'); return; }

  // Save all rows first
  await saveTsWeekToSupabase(key);

  // Find approver for this employee
  const approver = employees.find(e => e.id === emp.approverId);

  const row = {
    week_key: weekDate,
    employee_id: emp.id,
    employee_name: emp.name,
    submitted_by: emp.id,
    status: 'submitted',
    rejection_note: null,
    approver_id: approver ? approver.id : null,
    week_start: weekDate
  };

  // Upsert — strip empId prefix from key before comparing weekKey
  const existing = Object.values(tsWeekStatuses).find(s => s.weekKey === weekDate && s.employeeId === emp.id);
  let saved;
  if (existing) {
    const { data } = await sb.from('timesheet_weeks').update(row).eq('id', existing.id).select().single();
    saved = data;
  } else {
    const { data } = await sb.from('timesheet_weeks').insert(row).select().single();
    saved = data;
  }
  if (saved) {
    tsWeekStatuses[saved.id] = { ...row, id: saved.id, weekKey: weekDate, employeeId: emp.id, status: 'submitted' };
  }
  // Send email to approver
  if (approver?.email !== undefined || approver) {
    try {
      await sb.functions.invoke('send-notification', {
        body: {
          type: 'timesheet_submitted',
          data: {
            employeeName: emp.name,
            employeeId: emp.id,
            weekDate,
            approverId: approver ? approver.id : null,
          }
        }
      });
    } catch(e) { console.warn('Timesheet email notification failed:', e); }
  }
  toast('✅ Timesheet submitted for approval');
  await loadTsStatuses();
  updateTsStatusBadge(getTsKey(tsWeekOffset));
  updateApprovalsBadge();
}

async function saveTsWeekToSupabase(key) {
  if (!sb) return;
  const weekDate = key.includes('|') ? key.split('|')[1] : key;
  const empIdFromKey = key.includes('|') ? key.split('|')[0] : null;
  const empId = (empIdFromKey && empIdFromKey !== '__me__') ? empIdFromKey : currentEmployee?.id;
  if (!empId) return;

  // --- Dedupe tsData rows by (isOverhead, overheadCat, projId, taskId) ---
  // The DB has a unique constraint `timesheet_entries_week_employee_task_project_unique`
  // on (week_start, employee_id, task_id, project_id). If the in-memory tsData has two
  // rows with the same key (e.g. user added the same task twice under a project group),
  // the second INSERT would 409 and that row's hours would silently vanish on refresh.
  // Merge hours + keep the first non-empty comment per day so no data is lost.
  const rawRows = tsData[key] || [];
  const dedupMap = new Map();
  let dedupMerged = 0;
  for (const row of rawRows) {
    const k = row.isOverhead
      ? 'OH|' + (row.overheadCat||'')
      : 'PR|' + (row.projId||'') + '|' + (row.taskId||'');
    if (!dedupMap.has(k)) {
      dedupMap.set(k, {
        ...row,
        hours: { ...(row.hours||{}) },
        comments: { ...(row.comments||{}) }
      });
    } else {
      const ex = dedupMap.get(k);
      for (let d = 0; d < 7; d++) {
        ex.hours[d] = (ex.hours[d]||0) + ((row.hours||{})[d]||0);
      }
      if (row.comments) {
        for (let d = 0; d < 7; d++) {
          if (!ex.comments[d] && row.comments[d]) ex.comments[d] = row.comments[d];
        }
      }
      dedupMerged++;
    }
  }
  const rows = Array.from(dedupMap.values());
  if (dedupMerged > 0) {
    console.warn('[timesheet save] merged ' + dedupMerged + ' duplicate row(s) in tsData before save');
  }

  // DELETE all existing entries for this employee+week first, then UPSERT fresh.
  // UPSERT (not INSERT) so that if the DELETE silently misses any row (e.g. RLS,
  // timing), we UPDATE instead of colliding on the unique constraint.
  const { error: delErr } = await sb.from('timesheet_entries')
    .delete()
    .eq('employee_id', empId)
    .eq('week_start', weekDate);
  if (delErr) {
    console.error('[timesheet save] DELETE failed for', empId, weekDate, delErr);
    // Don't abort — upsert below is our safety net. Log and continue.
  }

  // Track per-row failures so the UI can surface them instead of the old
  // silent-failure behaviour that showed "✓ saved" while rows never landed.
  const failed = [];

  // UPSERT project rows (project_id + task_id both non-null → unique constraint applies)
  for (const row of rows) {
    if (row.isOverhead) continue; // overhead handled below
    const hasHours = Object.values(row.hours).some(h=>h>0);
    if (!hasHours) continue;
    const payload = {
      week_start: weekDate,
      project_id: row.projId || null,
      task_name: row.taskName || '',
      task_id: row.taskId || null,
      hours_json: JSON.stringify(row.hours),
      notes_json: row.comments ? JSON.stringify(row.comments) : null,
      employee_id: empId,
      is_overhead: false,
      overhead_cat: null
    };
    const { data, error } = await sb.from('timesheet_entries')
      .upsert(payload, { onConflict: 'week_start,employee_id,task_id,project_id' })
      .select().single();
    if (error) {
      console.error('[timesheet save] UPSERT project-row failed:', { payload, error });
      failed.push({ kind:'project', payload, error });
      continue;
    }
    if (data) row._id = data.id;
  }

  // INSERT overhead rows — overhead has project_id=null AND task_id=null, so the
  // unique constraint on those columns doesn't apply. DELETE above clears prior rows.
  const ohData = tsData['oh_' + key] || {};
  for (const cat of OVERHEAD_CATS) {
    const hours = ohData[cat] || {0:0,1:0,2:0,3:0,4:0,5:0,6:0};
    if (!Object.values(hours).some(h=>h>0)) continue;
    const ohComments = (tsData['oh_comments_' + key] && tsData['oh_comments_' + key][cat]) || null;
    const ohPayload = {
      week_start: weekDate,
      project_id: null,
      task_name: '⬡ ' + cat,
      hours_json: JSON.stringify(hours),
      notes_json: ohComments ? JSON.stringify(ohComments) : null,
      employee_id: empId,
      is_overhead: true,
      overhead_cat: cat
    };
    const { error: ohErr } = await sb.from('timesheet_entries').insert(ohPayload);
    if (ohErr) {
      console.error('[timesheet save] INSERT overhead-row failed:', { payload: ohPayload, error: ohErr });
      failed.push({ kind:'overhead', payload: ohPayload, error: ohErr });
    }
  }

  // Sync actual_hours on project_info
  const affectedProjIds = [...new Set((tsData[key]||[]).map(r => r.projId).filter(Boolean))];
  for (const projId of affectedProjIds) {
    if (typeof syncProjActualHours === 'function') await syncProjActualHours(projId);
  }

  // Surface silent failures — the original code swallowed every insert error,
  // which is how rows could "disappear" on hard refresh (saved UX, no DB write).
  if (failed.length > 0) {
    const first = failed[0];
    const code = first.error?.code || '';
    const msg  = first.error?.message || 'unknown error';
    const hint = first.error?.hint ? (' · hint: ' + first.error.hint) : '';
    toast('⚠ ' + failed.length + ' row(s) did NOT save — ' + code + ' ' + msg + hint);
    throw new Error('[timesheet] ' + failed.length + ' insert failure(s); first: ' + msg);
  }
}

async function saveTsNow(key) {
  if (typeof isWeekLocked === 'function' && isWeekLocked(key)) return;
  // Cancel any pending debounced save for this key
  if (typeof _tsAutoSaveTimers !== 'undefined' && _tsAutoSaveTimers[key]) {
    clearTimeout(_tsAutoSaveTimers[key]);
    delete _tsAutoSaveTimers[key];
  }
  try {
    await saveTsWeekToSupabase(key);
    toast('✅ Timesheet saved');
  } catch (e) {
    // Error already logged + toasted inside saveTsWeekToSupabase.
    // Suppress the misleading success toast so the user sees the real failure.
    console.warn('[saveTsNow] save completed with errors — see earlier console output:', e?.message||e);
  }
}


// getWeekStatusObj defined earlier

// Cached count of pending vacation requests for this approver. Refreshed
// inside updateApprovalsBadge() so the Approvals tab badge can render
// synchronously without a second DB roundtrip.
let _cachedPendingVacationCount = 0;

// True when the current user may act on EVERY employee's timesheet and
// time-off request, not just their own reports. This is the payroll/owner
// override: it exists so a sheet a supervisor already approved can still be
// sent back when payroll spots an error.
//
// Gated on the approve_all_timesheets capability (Setup > Permissions > Team),
// NOT on isManager(). isManager() reads employees.permission_level, a column
// the Edit Employee modal cannot set — saveEmployee() never writes it — so it
// was silently overriding the Supervisor/Approver field that is supposed to
// decide this, and handing whole-company queues to anyone whose stale
// permission_level still said 'manager'. Changed 9/14/2026.
function _canApproveAllTimesheets() {
  return (typeof can === 'function') && can('approve_all_timesheets');
}

// Employee IDs whose timesheets the current user may act on.
//
// Everyone else sees only the people who list them as approverId — the
// Supervisor/Approver field on the Edit Employee modal, whose own helper text
// reads "Approves this person's timesheets, time off, and performance
// reviews."
//
// Deliberately different from _approveeEmployeeIds() in one way: this KEEPS
// the current user in the set. A self-approver's own week has always rendered
// here with a "(You)" tag, and dropping it would be a silent regression.
function _timesheetApproveeIds() {
  if (!currentEmployee) return [];
  const all = _canApproveAllTimesheets();
  return employees
    .filter(e => all || e.approverId === currentEmployee.id)
    .map(e => e.id);
}

function _pendingTimesheetCountForApprover() {
  if (!currentEmployee) return 0;
  const ids = _timesheetApproveeIds();
  return Object.values(tsWeekStatuses)
    .filter(s => s.status === 'submitted' && ids.includes(s.employeeId))
    .length;
}

// Employee IDs whose vacation requests the current user approves at the final
// (supervisor) step. Used only by the vacation queue and badge.
//
// The final vacation approval belongs to the employee's Reports To person.
// approve_all_timesheets no longer covers time off (narrowed 12/2/2026 so the
// HR first-step reviewer can't also give the final approval). Owners pick up
// anyone with no Reports To set, so those requests still have somewhere to go.
// Excludes the current user (people don't approve their own requests).
function _approveeEmployeeIds() {
  if (!currentEmployee) return [];
  const owner = !!currentEmployee.isOwner;
  return employees
    .filter(e => e.isActive !== false && e.id !== currentEmployee.id &&
      (e.approverId === currentEmployee.id || (owner && !e.approverId)))
    .map(e => e.id);
}

// Counts requests waiting on the current user: 'pending' (supervisor step) for
// their approvees, plus every 'hr_review' request (HR step) if they hold HR
// Review Time Off, excluding their own.
async function _fetchPendingVacationCount() {
  if (!sb || !currentEmployee) return 0;
  const ids = _approveeEmployeeIds();
  const hr = (typeof canHrReviewTimeOff === 'function') && canHrReviewTimeOff();
  let total = 0;
  try {
    if (ids.length > 0) {
      const { count, error } = await sb.from('vacation_requests')
        .select('id', { count: 'exact', head: true })
        .eq('status', 'pending')
        .in('employee_id', ids);
      if (error) console.warn('[approvals] vacation count error:', error.message);
      else total += count || 0;
    }
    if (hr) {
      const { count, error } = await sb.from('vacation_requests')
        .select('id', { count: 'exact', head: true })
        .eq('status', 'hr_review')
        .neq('employee_id', currentEmployee.id);
      if (error) console.warn('[approvals] HR vacation count error:', error.message);
      else total += count || 0;
    }
    return total;
  } catch(e) {
    console.warn('[approvals] vacation count exception:', e);
    return total;
  }
}

async function updateApprovalsBadge() {
  const _mgr = (typeof isManager === 'function') && isManager();
  const _prAppr = (typeof can === 'function') && can('approve_purchases');
  const _hrVac = (typeof canHrReviewTimeOff === 'function') && canHrReviewTimeOff();
  if ((!isApprover && !_mgr && !_prAppr && !_hrVac) || !currentEmployee) return;
  const tsPending = _pendingTimesheetCountForApprover();
  // Refresh the cached vacation count, then sum for the badge total.
  _cachedPendingVacationCount = await _fetchPendingVacationCount();
  // Managers/HR also see pending performance reviews awaiting approval.
  let revPending = 0;
  if (_mgr && typeof _fetchPendingReviewCount === 'function') revPending = await _fetchPendingReviewCount();
  let discPending = 0;
  if (_mgr && typeof _fetchPendingDisciplineCount === 'function') discPending = await _fetchPendingDisciplineCount();
  // Purchase requests waiting for this person (Batch 4, js/purchasing.js).
  let prPending = 0;
  if (_prAppr && typeof purPendingApprovalCount === 'function') prPending = await purPendingApprovalCount();
  window._cachedPendingPrCount = prPending;
  const total = tsPending + _cachedPendingVacationCount + revPending + discPending + prPending;
  const badge = document.getElementById('approvalsBadge');
  if (badge) {
    badge.textContent = total;
    badge.style.display = total > 0 ? 'inline-flex' : 'none';
    if (total > 0) badge.style.background = 'rgba(91,156,246,.2)';
  }
}

// Repaints the sidebar Approvals badge and the Vacation Requests tab-strip
// badge directly from whatever's currently cached — no DB roundtrip, no
// full panel re-render. Needed because renderApprovalsPanel() draws the
// tab bar synchronously from the *old* cached vacation count, then kicks
// off _renderApprovalsVacationTab()'s async fetch in the background. When
// that fetch corrects _cachedPendingVacationCount to the true value, nothing
// was repainting the already-drawn badges — so a resolved/stale request
// could show "1" on the sidebar and tab strip indefinitely, even though the
// tab body correctly said "no pending requests." This closes that gap.
function _repaintApprovalsBadges() {
  const tsPending = _pendingTimesheetCountForApprover();
  const vacCount  = _cachedPendingVacationCount || 0;
  const revCount  = (typeof _cachedPendingReviewCount !== 'undefined') ? (_cachedPendingReviewCount || 0) : 0;
  const discCount = (typeof _cachedPendingDisciplineCount !== 'undefined') ? (_cachedPendingDisciplineCount || 0) : 0;
  const prCount   = window._cachedPendingPrCount || 0;
  const total = tsPending + vacCount + revCount + discCount + prCount;

  const sidebarBadge = document.getElementById('approvalsBadge');
  if (sidebarBadge) {
    sidebarBadge.textContent = total;
    sidebarBadge.style.display = total > 0 ? 'inline-flex' : 'none';
    if (total > 0) sidebarBadge.style.background = 'rgba(91,156,246,.2)';
  }

  const prTabBtn = document.getElementById('approvalsTab-purchases');
  if (prTabBtn) {
    const ex = prTabBtn.querySelector('.approvals-tab-badge');
    if (prCount > 0) { if (ex) ex.textContent = prCount; else prTabBtn.insertAdjacentHTML('beforeend', `<span class="approvals-tab-badge">${prCount}</span>`); }
    else if (ex) ex.remove();
  }

  const vacTabBtn = document.getElementById('approvalsTab-vacation');
  if (vacTabBtn) {
    const existing = vacTabBtn.querySelector('.approvals-tab-badge');
    if (vacCount > 0) {
      if (existing) existing.textContent = vacCount;
      else vacTabBtn.insertAdjacentHTML('beforeend', `<span class="approvals-tab-badge">${vacCount}</span>`);
    } else if (existing) {
      existing.remove();
    }
  }
}


// ===== LIVE APPROVALS (Dec 7, 2026 — Scott: "requests show up without a page reset") =====
// tsWeekStatuses was loaded once at login, so a week a tech submitted never
// reached an approver's open page until they reloaded (they got the email, but
// the list and badge stayed stale). timesheet_weeks is now in the realtime
// publication; setupRealtime() passes each change here. We patch the one row
// instead of re-reading the whole table, then repaint.
function applyTsWeekRealtime(payload) {
  if (!payload) return;
  if (payload.eventType === 'DELETE') {
    const oldId = payload.old && payload.old.id;
    if (oldId) delete tsWeekStatuses[oldId];
  } else {
    const r = payload.new;
    if (!r || !r.id) return;
    tsWeekStatuses[r.id] = {
      id: r.id,
      weekKey: r.week_key,
      status: r.status,
      employeeId: r.employee_id,
      submittedBy: r.submitted_by,
      rejectionNote: r.rejection_note || '',
      approvedBy: r.approved_by || ''
    };
  }
  refreshApprovalsLive();
}

// Repaints the Approvals badge, and the Approvals page if it's open. Called for
// timesheet changes (above) and for bell notices (chatter.js loadNotifs), which
// is how vacation and purchase requests arrive. Debounced: "approve all" fires
// one event per week. Skips the page redraw while someone is typing a reject
// reason so it isn't wiped; the badge still updates and the next change redraws.
let _apprLiveTimer = null;
function refreshApprovalsLive() {
  clearTimeout(_apprLiveTimer);
  _apprLiveTimer = setTimeout(() => {
    if (typeof updateApprovalsBadge === 'function') {
      try { updateApprovalsBadge(); } catch (e) { /* badge is best-effort */ }
    }
    const panel = document.getElementById('panel-approvals');
    if (!panel || !panel.classList.contains('active')) return;
    const ae = document.activeElement;
    if (ae && panel.contains(ae) && /^(INPUT|TEXTAREA|SELECT)$/.test(ae.tagName)) return;
    if ([...panel.querySelectorAll('.reject-note-input')].some(i => i.value.trim())) return;
    const top = panel.scrollTop;
    try { renderApprovalsPanel(); } catch (e) { console.warn('[approvals] live redraw failed:', e); return; }
    panel.scrollTop = top;
  }, 300);
}

// ===== APPROVAL QUEUE =====
// ===== APPROVAL QUEUE =====
function openApprovalsPanel(el) {
  activeProjectId = null;
  document.querySelectorAll('.nav-item').forEach(n => n.classList.remove('active'));
  if (el) el.classList.add('active');
  document.getElementById('topbarName').textContent = 'Approvals';
  
  document.querySelectorAll('.view-panel').forEach(p => p.classList.remove('active'));
  document.getElementById('panel-approvals').classList.add('active');
  renderApprovalsPanel();
}

async function resetTimesheetToDraft(weekStatusId) {
  if (!confirm('Reopen this timesheet so the employee can make corrections?')) return;
  const ws = Object.values(tsWeekStatuses).find(s => s.id === weekStatusId);
  if (!ws) return;
  if (sb) {
    // rejection_note cleared too — a reopen is a clean slate, and leaving the
    // old note behind made a reopened week show a stale rejection reason on
    // the employee's timesheet.
    const { error } = await sb.from('timesheet_weeks')
      .update({ status: 'open', approved_by: null, submitted_by: null, rejection_note: null })
      .eq('id', weekStatusId);
    if (error) { toast('⚠ Could not reopen timesheet'); console.error(error); return; }
  }
  ws.status = 'open';
  ws.approvedBy = null;
  ws.submittedBy = null;
  ws.rejectionNote = '';
  toast('✓ Timesheet reopened — employee can now edit and resubmit');
  renderApprovalsPanel();
  updateApprovalsBadge();
}

function renderApprovalsPanel() {
  const body = document.getElementById('approvalQueueBody');
  if (!body) return;

  _injectApprovalsTabStylesOnce();

  // Default to whichever tab was last active; first open lands on Timesheets.
  if (!window._approvalsActiveTab) window._approvalsActiveTab = 'timesheets';
  const activeTab = window._approvalsActiveTab;

  const tsCount  = _pendingTimesheetCountForApprover();
  // Use the cached vacation count for the tab badge — updateApprovalsBadge()
  // refreshes the cache as it runs, and the per-tab renderer below pulls
  // fresh data when its tab is selected.
  const vacCount = _cachedPendingVacationCount || 0;
  // Reviews tab is for managers/HR only (supervisors submit, they don't approve).
  const showReviews = (typeof isManager === 'function') && isManager();
  const revCount = (typeof _cachedPendingReviewCount !== 'undefined') ? (_cachedPendingReviewCount || 0) : 0;
  const discCount = (typeof _cachedPendingDisciplineCount !== 'undefined') ? (_cachedPendingDisciplineCount || 0) : 0;
  // A non-manager can't land on the manager-only tabs.
  if ((activeTab === 'reviews' || activeTab === 'discipline') && !showReviews) { window._approvalsActiveTab = 'timesheets'; }
  // Purchase Requests tab (Batch 4) — people with Approve PRs.
  const showPr = (typeof can === 'function') && can('approve_purchases') && typeof renderApprovalsPurchasesTab === 'function';
  const prCount = window._cachedPendingPrCount || 0;
  if (activeTab === 'purchases' && !showPr) { window._approvalsActiveTab = 'timesheets'; }
  // Someone who only approves purchases (not timesheets) lands on that tab.
  if (showPr && !isApprover && !((typeof isManager === 'function') && isManager())) { window._approvalsActiveTab = 'purchases'; }

  const tabBtn = (id, label, count, isActive) => {
    const badgeHtml = count > 0
      ? `<span class="approvals-tab-badge">${count}</span>`
      : '';
    return `<button id="approvalsTab-${id}" onclick="switchApprovalsTab('${id}')" class="approvals-tab${isActive ? ' active-tab' : ''}">${label}${badgeHtml}</button>`;
  };

  const activeNow = window._approvalsActiveTab;
  body.innerHTML = `
    <div class="approvals-shell">
      <div class="approvals-header">
        <div class="approval-queue-title" style="margin-bottom:0">Approvals</div>
      </div>
      <div class="approvals-tab-bar">
        ${tabBtn('timesheets', '⏰ Timesheets',        tsCount,  activeNow === 'timesheets')}
        ${tabBtn('vacation',   '✈️ Vacation Requests', vacCount, activeNow === 'vacation')}
        ${showReviews ? tabBtn('reviews', '📝 Reviews', revCount, activeNow === 'reviews') : ''}
        ${showReviews ? tabBtn('discipline', '⚠️ Discipline', discCount, activeNow === 'discipline') : ''}
        ${showPr ? tabBtn('purchases', '🛒 Purchase Requests', prCount, activeNow === 'purchases') : ''}
      </div>
      <div id="approvalsTabContent" class="approvals-tab-content"></div>
    </div>`;

  if (activeNow === 'timesheets') {
    _renderApprovalsTimesheetTab();
  } else if (activeNow === 'vacation') {
    _renderApprovalsVacationTab();
  } else if (activeNow === 'reviews' && typeof _renderApprovalsReviewsTab === 'function') {
    _renderApprovalsReviewsTab();
  } else if (activeNow === 'discipline' && typeof _renderApprovalsDisciplineTab === 'function') {
    _renderApprovalsDisciplineTab();
  } else if (activeNow === 'purchases' && showPr) {
    renderApprovalsPurchasesTab();
  }
}

function switchApprovalsTab(tab) {
  window._approvalsActiveTab = tab;
  renderApprovalsPanel();
}

function _injectApprovalsTabStylesOnce() {
  if (document.getElementById('approvalsTabStyles')) return;
  const style = document.createElement('style');
  style.id = 'approvalsTabStyles';
  style.textContent = `
    .approvals-shell { padding: 0; }
    .approvals-header { padding: 32px 40px 12px; }
    .approvals-tab-bar { display: flex; gap: 2px; padding: 0 40px; border-bottom: 1px solid var(--border); background: var(--bg); position: sticky; top: 0; z-index: 5; }
    .approvals-tab {
      background: none; border: none; border-bottom: 2px solid transparent;
      padding: 10px 18px; font-size: 13px; font-weight: 500; cursor: pointer;
      color: var(--muted); font-family: 'DM Sans', sans-serif;
      margin-bottom: -1px; border-radius: 6px 6px 0 0; transition: all .15s;
      display: inline-flex; align-items: center; gap: 8px;
    }
    .approvals-tab:hover { color: var(--text); background: var(--surface2); }
    .approvals-tab.active-tab { color: var(--amber); border-bottom-color: var(--amber); background: var(--bg); }
    .approvals-tab-badge {
      background: rgba(91,156,246,.2); color: var(--blue, #5b9cf6);
      font-size: 11px; font-weight: 700; border-radius: 10px;
      padding: 1px 8px; min-width: 18px; text-align: center;
      font-family: 'JetBrains Mono', monospace;
    }
    .approvals-tab.active-tab .approvals-tab-badge { background: rgba(232,162,52,.18); color: var(--amber); }
    .approvals-tab-content { padding: 24px 40px; }
  `;
  document.head.appendChild(style);
}

// The rejection note is free text typed by an approver and was being
// interpolated raw into the card markup. Harmless in practice, but an
// apostrophe or angle bracket in a reason would mangle the card, so escape it.
function _tsEsc(s) {
  return String(s == null ? '' : s).replace(/[&<>"]/g, c =>
    ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;' }[c]));
}

// Builds one approval card. Used for BOTH the needs-action list and the
// approved list — previously the approved list had its own stripped-down copy
// of this markup with no reject-note field, which is why an approved week
// could only ever be reopened, never returned with a reason.
function _buildApprovalCard(ws) {
  const emp = employees.find(e => e.id === ws.employeeId);
  if (!emp) return '';

  const storeKey = emp.id + '|' + ws.weekKey;
  let totalHrs = 0;
  (tsData[storeKey] || []).forEach(r => Object.values(r.hours).forEach(h => totalHrs += h));
  const ohStore = tsData['oh_' + storeKey] || {};
  OVERHEAD_CATS.forEach(cat => Object.values(ohStore[cat] || {}).forEach(h => totalHrs += h));

  const statusBadge = {
    submitted: '<span class="ts-status-badge ts-status-submitted">&#x23F3; Pending Review</span>',
    approved:  '<span class="ts-status-badge ts-status-approved">&#x2713; Approved</span>',
    rejected:  '<span class="ts-status-badge ts-status-rejected">&#x2717; Rejected</span>',
    open:      '<span class="ts-status-badge ts-status-draft">&#x270F; Awaiting Resubmit</span>',
    draft:     '<span class="ts-status-badge ts-status-draft">&#x270F; Awaiting Resubmit</span>',
  }[ws.status] || '';

  const isActionable = ws.status === 'submitted' || ws.status === 'open' || ws.status === 'draft';
  const isApproved   = ws.status === 'approved';
  const fmtWeek = (() => { const d = new Date(ws.weekKey+'T00:00:00'); return d.toLocaleDateString('en-US',{month:'short',day:'numeric',year:'numeric'}); })();
  const isSelf = emp.id === currentEmployee?.id;
  const wsId = ws.id;
  const empId = ws.employeeId;
  const weekKey = ws.weekKey;

  // Who approved it — payroll needs to see whose approval they're overriding
  // before they send a sheet back.
  const approver = ws.approvedBy ? employees.find(e => e.id === ws.approvedBy) : null;

  let actions = '';
  if (isActionable) {
    actions += '<button class="btn-approve" onclick="approveTimesheet(\''+wsId+'\')">&#x2713; Approve</button>';
    actions += '<button class="btn-reject" onclick="showRejectInput(\''+wsId+'\')">&#x2717; Reject</button>';
    actions += '<button class="btn-view-ts" style="border-color:rgba(124,92,191,.4);color:var(--purple)" onclick="editAndApprove(\''+wsId+'\',\''+empId+'\',\''+weekKey+'\')">&#x270F; Edit &amp; Approve</button>';
  }
  if (isApproved) {
    // The path that was missing entirely: send an ALREADY-APPROVED week back
    // to the employee with a reason. Reuses the same note field as a normal
    // reject, so the employee sees why in the red bar on their own timesheet.
    actions += '<button class="btn-reject" onclick="showRejectInput(\''+wsId+'\')">&#x2717; Reject</button>';
    actions += '<button class="btn-view-ts" style="border-color:rgba(124,92,191,.4);color:var(--purple)" onclick="editAndApprove(\''+wsId+'\',\''+empId+'\',\''+weekKey+'\')">&#x270F; Edit &amp; Approve</button>';
  }
  if (isApproved || ws.status === 'rejected') {
    actions += '<button class="btn-reject" style="background:rgba(232,162,52,0.15);color:var(--amber);border-color:rgba(232,162,52,0.4)" onclick="resetTimesheetToDraft(\''+wsId+'\')">&#x21A9; Reopen</button>';
  }
  actions += '<button class="btn-view-ts" onclick="viewEmployeeTimesheet(\''+empId+'\',\''+weekKey+'\')">View</button>';

  return '<div class="approval-card" id="acard-'+wsId+'"'+(isApproved ? ' style="opacity:.85"' : '')+'>'+
    '<div class="approval-emp-av" style="background:'+emp.color+'">'+emp.initials+'</div>'+
    '<div class="approval-info">'+
      '<div class="approval-emp-name">'+emp.name+(isSelf ? ' <span style="font-size:10px;color:var(--muted);font-weight:400">(You)</span>' : '')+'</div>'+
      '<div class="approval-week">Week of '+fmtWeek+' &middot; '+statusBadge+
        (isApproved && approver ? ' <span style="color:var(--muted);font-size:11px">&middot; by '+approver.name+'</span>' : '')+
        (ws.rejectionNote ? ' <span style="color:var(--muted);font-size:11px">&middot; "'+_tsEsc(ws.rejectionNote)+'"</span>' : '')+
      '</div>'+
    '</div>'+
    '<span class="approval-hours">'+totalHrs.toFixed(1)+'h</span>'+
    '<div class="approval-actions">'+actions+'</div>'+
    '<div class="reject-note-wrap" id="reject-wrap-'+wsId+'">'+
      '<input class="reject-note-input" id="reject-note-'+wsId+'" placeholder="Reason sent back to the employee (optional)…" />'+
      '<button class="btn-reject" onclick="confirmReject(\''+wsId+'\')">Send</button>'+
      '<button class="btn-view-ts" onclick="hideRejectInput(\''+wsId+'\')">Cancel</button>'+
    '</div>'+
  '</div>';
}

// -- Timesheet tab --------------------------------------------------------
// Two sections, BOTH always rendered:
//   needs action      - submitted / rejected / reopened weeks
//   recently approved - approved weeks, still rejectable and reopenable
//
// The approved block used to live inside an `if (all.length === 0)` early
// return. The moment an approver had a single pending or awaiting-resubmit
// sheet, the whole approved list -- and with it the only Reopen button in the
// app -- vanished. That is how an approved-with-errors week became unfixable.
function _renderApprovalsTimesheetTab() {
  const content = document.getElementById('approvalsTabContent');
  if (!content) return;

  const myEmployeeIds = _timesheetApproveeIds();
  const mine = Object.values(tsWeekStatuses).filter(s => myEmployeeIds.includes(s.employeeId));

  const byWeekThenName = (a, b) => {
    const w = (b.weekKey || '').localeCompare(a.weekKey || '');
    if (w !== 0) return w;
    const an = employees.find(e => e.id === a.employeeId)?.name || '';
    const bn = employees.find(e => e.id === b.employeeId)?.name || '';
    return an.localeCompare(bn);
  };

  const pending  = mine.filter(s => s.status === 'submitted');
  const rejected = mine.filter(s => s.status === 'rejected');
  const draft    = mine.filter(s => s.status === 'open' || s.status === 'draft');
  const needsAction = [...pending, ...rejected, ...draft].sort(byWeekThenName);

  // Approved: the two most recent payroll weeks, not a flat "last 10".
  // A flat cap silently truncates once a manager sees the whole company --
  // ten cards can be less than one week of headcount, and the week payroll is
  // actually working on would drop off the bottom.
  const approvedAll = mine.filter(s => s.status === 'approved');
  const recentWeeks = [...new Set(approvedAll.map(s => s.weekKey))]
    .sort((a, b) => (b || '').localeCompare(a || ''))
    .slice(0, 2);
  const approved = approvedAll
    .filter(s => recentWeeks.includes(s.weekKey))
    .sort(byWeekThenName);

  content.innerHTML =
    '<div style="font-size:14px;color:var(--muted);margin-bottom:14px">'+pending.length+' pending</div>'+
    (needsAction.length
      ? needsAction.map(_buildApprovalCard).join('')
      : '<div style="color:var(--muted);font-size:13px;padding:20px 0">&#x2713; All timesheets reviewed &mdash; nothing pending.</div>')+
    (approved.length
      ? '<div style="margin-top:28px">'+
          '<div style="font-size:12px;font-weight:600;color:var(--muted);text-transform:uppercase;letter-spacing:.8px;margin-bottom:12px">Recently Approved</div>'+
          approved.map(_buildApprovalCard).join('')+
        '</div>'
      : '');
}

// Toggle handler for the vacation-history "Show all / Show less" button.
// Reads the pre-built short/full HTML that _renderApprovalsVacationTab()
// stashed on window — see the comment there for why this replaced the old
// inline-onclick-with-JSON.stringify approach.
function _toggleVacHistoryApprovals() {
  const list = document.getElementById('vacHistoryListApprovals');
  const btn  = document.getElementById('vacHistoryToggleApprovals');
  if (!list || !btn) return;
  const showing = list.dataset.expanded === '1';
  list.innerHTML = showing ? window._vacHistoryApprovalsShort : window._vacHistoryApprovalsFull;
  list.dataset.expanded = showing ? '0' : '1';
  btn.textContent = showing
    ? 'Show all ' + window._vacHistoryApprovalsCount + ' requests ▼'
    : 'Show less ▲';
}

// ── Vacation Requests tab — pending + history with approve/reject/delete ──
async function _renderApprovalsVacationTab() {
  const content = document.getElementById('approvalsTabContent');
  if (!content) return;

  content.innerHTML = '<div style="color:var(--muted);font-size:13px;padding:20px 0">Loading vacation requests…</div>';

  // Resolve approvee set the same way the badge count does so the tab and
  // the badge always agree on "what counts as mine to approve."
  const myEmpIds = _approveeEmployeeIds();
  const meId = currentEmployee?.id;
  const isHr = (typeof canHrReviewTimeOff === 'function') && canHrReviewTimeOff();
  if (myEmpIds.length === 0 && !isHr) {
    content.innerHTML = '<div style="color:var(--muted);font-size:13px;padding:20px 0">No employees are assigned to you for vacation approval.</div>';
    return;
  }

  // Actionable by me: supervisor step for my approvees, HR step for anyone
  // else if I hold HR Review Time Off. History also shows what I HR-reviewed.
  const _canActOn = r =>
    (r.status === 'pending' && myEmpIds.includes(r.employee_id)) ||
    (r.status === 'hr_review' && isHr && r.employee_id !== meId);

  let pendingRows = [], historyRows = [];
  try {
    const queries = [];
    if (myEmpIds.length > 0) {
      queries.push(sb.from('vacation_requests').select('*').in('employee_id', myEmpIds));
    }
    if (isHr) {
      queries.push(sb.from('vacation_requests').select('*').eq('status', 'hr_review').neq('employee_id', meId));
      queries.push(sb.from('vacation_requests').select('*').eq('hr_reviewed_by', meId));
    }
    const results = await Promise.all(queries);
    const failed = results.find(r => r.error);
    if (failed) {
      content.innerHTML = '<div style="color:var(--red);font-size:13px;padding:20px 0">⚠ Could not load vacation requests: ' + failed.error.message + '</div>';
      return;
    }
    const byId = new Map();
    results.forEach(r => (r.data || []).forEach(row => byId.set(row.id, row)));
    const all = [...byId.values()].sort((a, b) => (b.created_at || '').localeCompare(a.created_at || ''));
    pendingRows = all.filter(_canActOn);
    historyRows = all.filter(r => !_canActOn(r));
  } catch(e) {
    content.innerHTML = '<div style="color:var(--red);font-size:13px;padding:20px 0">⚠ Could not load vacation requests.</div>';
    console.error('[approvals] vacation load exception:', e);
    return;
  }

  // Keep the cached count in sync with what we just loaded — protects against
  // drift between the tab badge and the body when this tab is opened directly.
  _cachedPendingVacationCount = pendingRows.length;
  _repaintApprovalsBadges();

  const fmtD = d => new Date(d + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

  // ── "Also out those days" for each request waiting on me ──
  // Other people (same company) who are already off, or have asked to be off,
  // on any of the requested days: vacation requests (approved / pending /
  // waiting on HR) plus Scheduler blocks someone added by hand (vacation,
  // sick, out of office). Blocks created by an approved request (id 'vac_…')
  // are skipped so nobody is listed twice.
  const overlapsByReq = {};
  if (pendingRows.length) {
    const minStart = pendingRows.reduce((m, r) => r.start_date < m ? r.start_date : m, pendingRows[0].start_date);
    const maxEnd   = pendingRows.reduce((m, r) => r.end_date   > m ? r.end_date   : m, pendingRows[0].end_date);
    const lookback = new Date(minStart + 'T00:00:00'); lookback.setDate(lookback.getDate() - 60);
    const lookbackStr = lookback.toISOString().slice(0, 10);
    let others = [];
    try {
      const [reqRes, blkRes] = await Promise.all([
        sb.from('vacation_requests').select('id,employee_id,start_date,end_date,status')
          .in('status', ['approved', 'pending', 'hr_review'])
          .lte('start_date', maxEnd).gte('end_date', minStart),
        sb.from('schedule_blocks').select('id,emp_id,emp_event_type,start_date,end_date')
          .not('emp_id', 'is', null).in('emp_event_type', ['vacation', 'sick', 'ooo'])
          .lte('start_date', maxEnd).gte('start_date', lookbackStr),
      ]);
      const STATUS_LBL = { approved: 'vacation', pending: 'requested', hr_review: 'requested' };
      (reqRes.data || []).forEach(x => others.push({ src: x.id, emp: x.employee_id, s: x.start_date, e: x.end_date, what: STATUS_LBL[x.status], pending: x.status !== 'approved' }));
      const BLK_LBL = { vacation: 'vacation', sick: 'sick', ooo: 'out of office' };
      (blkRes.data || []).forEach(b => {
        if (String(b.id).startsWith('vac_')) return;
        others.push({ src: b.id, emp: b.emp_id, s: b.start_date, e: b.end_date || b.start_date, what: BLK_LBL[b.emp_event_type] || 'out', pending: false });
      });
    } catch (e) { console.warn('[approvals] overlap lookup failed', e); others = null; }
    pendingRows.forEach(r => {
      if (others === null) { overlapsByReq[r.id] = null; return; }
      const me = employees.find(e => e.id === r.employee_id);
      const seen = new Set();
      overlapsByReq[r.id] = others.filter(o => {
        if (o.src === r.id || o.emp === r.employee_id) return false;
        if (o.s > r.end_date || o.e < r.start_date) return false;
        const oe = employees.find(e => e.id === o.emp);
        if (!oe || oe.isActive === false) return false;
        if (me && me.company && oe.company && oe.company !== me.company) return false;
        const key = o.emp + '|' + o.what + '|' + o.s;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      }).map(o => ({ ...o, name: employees.find(e => e.id === o.emp).name }));
    });
  }
  const _fmtShort = d => new Date(d + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  const conflictHtml = r => {
    const list = overlapsByReq[r.id];
    if (list === undefined) return '';
    if (list === null) return '<div style="font-size:11px;color:var(--muted);margin-top:4px">Couldn\'t check who else is out.</div>';
    if (!list.length) return '<div style="font-size:11px;color:#4caf7d;margin-top:4px">✓ No one else is out those days.</div>';
    return '<div style="font-size:11px;color:var(--amber);margin-top:4px">⚠ Also out: ' + list.map(o =>
      `<b>${o.name}</b> (${o.what} ${o.s === o.e ? _fmtShort(o.s) : _fmtShort(o.s) + '–' + _fmtShort(o.e)})`
    ).join(', ') + '</div>';
  };

  const buildRow = (r, showActions) => {
    const { color: sc, label: sl } = vacStatusMeta(r);
    const days = vacationWorkdays(r.start_date, r.end_date);
    const reqEmp = employees.find(e => e.id === r.employee_id);
    return `
    <div data-req-id="${r.id}" style="display:flex;align-items:flex-start;gap:12px;padding:10px 12px;border:1px solid var(--border);border-radius:8px;margin-bottom:8px;background:var(--bg)">
      <div style="width:34px;height:34px;border-radius:50%;background:${reqEmp?.color||'#888'};display:flex;align-items:center;justify-content:center;font-size:11px;font-weight:700;color:#fff;flex-shrink:0">${reqEmp?.initials||'?'}</div>
      <div style="flex:1;min-width:0">
        <div style="font-size:13px;font-weight:600;color:var(--text)">${r.employee_name}</div>
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:2px">
          <div style="font-size:12px;color:var(--muted)">${fmtD(r.start_date)} → ${fmtD(r.end_date)}</div>
          <span style="font-size:10px;color:var(--muted)">${days} day${days!==1?'s':''}</span>
          <span style="font-size:10px;font-weight:700;padding:2px 8px;border-radius:10px;background:${sc}22;color:${sc};border:1px solid ${sc}44">${sl}</span>
        </div>
        ${r.notes ? `<div style="font-size:11px;color:var(--muted);margin-top:3px">${r.notes}</div>` : ''}
        ${r.approver_note ? `<div style="font-size:11px;color:var(--muted);margin-top:2px;font-style:italic">💬 ${r.approver_note}</div>` : ''}
        ${showActions ? conflictHtml(r) : ''}
      </div>
      ${showActions ? `
      <div style="display:flex;gap:6px;flex-shrink:0">
        <button onclick="approveVacationRequest('${r.id}','${r.employee_id}')"
          style="background:rgba(76,175,125,0.15);border:1px solid rgba(76,175,125,0.4);border-radius:6px;padding:3px 10px;font-size:11px;font-weight:600;color:#4caf7d;cursor:pointer">✓ ${r.status === 'hr_review' ? 'HR Approve' : 'Approve'}</button>
        <button onclick="openRejectVacForm('${r.id}','${r.employee_id}')"
          style="background:rgba(208,64,64,0.1);border:1px solid rgba(208,64,64,0.3);border-radius:6px;padding:3px 10px;font-size:11px;font-weight:600;color:var(--red);cursor:pointer">✗ Reject</button>
        <button onclick="deleteVacationRequest('${r.id}','${r.employee_id}')"
          style="background:var(--surface2);border:1px solid var(--border);border-radius:6px;padding:3px 8px;font-size:11px;color:var(--muted);cursor:pointer">🗑</button>
      </div>` : `
      <button onclick="deleteVacationRequest('${r.id}','${r.employee_id}')"
        style="background:var(--surface2);border:1px solid var(--border);border-radius:6px;padding:3px 8px;font-size:11px;color:var(--muted);cursor:pointer;flex-shrink:0">🗑</button>`}
    </div>`;
  };

  // Inline reject form target — openRejectVacForm() inserts the form into
  // a #vacReqList-<empId> container; we provide one per pending row so the
  // existing employees.js helpers continue to work unchanged.
  const pendingHtml = pendingRows.length
    ? pendingRows.map(r => `<div id="vacReqList-${r.employee_id}">${buildRow(r, true)}</div>`).join('')
    : '<div style="color:var(--muted);font-size:12px;padding:4px 0">No pending requests.</div>';

  const historyHtml = historyRows.length
    ? `<div id="vacHistoryListApprovals">
        ${historyRows.slice(0, 5).map(r => buildRow(r, false)).join('')}
      </div>
      ${historyRows.length > 5 ? `
        <button id="vacHistoryToggleApprovals" onclick="_toggleVacHistoryApprovals()"
          style="background:none;border:none;color:var(--amber);font-size:12px;cursor:pointer;padding:4px 0;margin-top:4px">
          Show all ${historyRows.length} requests ▼
        </button>` : ''}`
    : '<div style="color:var(--muted);font-size:12px;padding:4px 0">No history yet.</div>';

  // Stash both variants for the toggle button to swap between. Previously
  // these were JSON.stringify'd and inlined directly into the button's
  // onclick="..." attribute — but JSON.stringify wraps strings in double
  // quotes, which collided with the attribute's own double-quote delimiter
  // and broke out of it early, dumping raw HTML/escaped-\n text onto the
  // page (only visible once historyRows.length > 5, since that's the only
  // time this button rendered at all). Storing on window + calling a real
  // function sidesteps the quoting problem entirely.
  window._vacHistoryApprovalsShort = historyRows.slice(0, 5).map(r => buildRow(r, false)).join('');
  window._vacHistoryApprovalsFull  = historyRows.map(r => buildRow(r, false)).join('');
  window._vacHistoryApprovalsCount = historyRows.length;

  content.innerHTML = `
    <div style="font-size:14px;color:var(--muted);margin-bottom:14px">${pendingRows.length} pending</div>
    <div style="background:var(--surface);border:1px solid var(--border);border-radius:12px;padding:20px;margin-bottom:20px">
      <div style="font-size:13px;font-weight:700;color:var(--text);margin-bottom:12px">⏳ Pending Approvals</div>
      ${pendingHtml}
    </div>
    <div style="background:var(--surface);border:1px solid var(--border);border-radius:12px;padding:20px">
      <div style="font-size:13px;font-weight:700;color:var(--text);margin-bottom:12px">📋 Approval History</div>
      ${historyHtml}
    </div>`;
}


function showRejectInput(wsId) {
  const wrap = document.getElementById('reject-wrap-'+wsId);
  if (wrap) { wrap.classList.add('open'); document.getElementById('reject-note-'+wsId)?.focus(); }
}
function hideRejectInput(wsId) {
  const wrap = document.getElementById('reject-wrap-'+wsId);
  if (wrap) wrap.classList.remove('open');
}

async function approveTimesheet(wsId) {
  const ws = Object.values(tsWeekStatuses).find(s => s.id === wsId);
  if (!ws) return;
  ws.status = 'approved';
  ws.approvedBy = currentEmployee?.id || '';
  await sb.from('timesheet_weeks').update({ status:'approved', approved_by: currentEmployee?.id, rejection_note: null }).eq('id', wsId);
  toast('✅ Timesheet approved');
  renderApprovalsPanel();
  updateApprovalsBadge();
}

async function confirmReject(wsId) {
  const ws = Object.values(tsWeekStatuses).find(s => s.id === wsId);
  if (!ws) return;
  const note = document.getElementById('reject-note-'+wsId)?.value.trim() || '';
  const emp  = employees.find(e => e.id === ws.employeeId);
  const wasApproved = ws.status === 'approved';

  // Overriding someone else's approval is a bigger deal than rejecting a
  // sheet still waiting for review, so confirm that one explicitly.
  if (wasApproved) {
    const approver = ws.approvedBy ? employees.find(e => e.id === ws.approvedBy) : null;
    const who = approver ? approver.name + "'s approval" : 'the existing approval';
    if (!confirm('Send this approved timesheet back to ' + (emp?.name || 'the employee') +
                 ' for correction?\n\nThis clears ' + who + ' and unlocks the week for edits.')) return;
  }

  // approved_by must be cleared, otherwise a returned sheet keeps the old
  // approval stamp and looks approved-and-rejected at the same time in
  // Reports > Timesheets.
  const { error } = await sb.from('timesheet_weeks')
    .update({ status: 'rejected', rejection_note: note || null, approved_by: null })
    .eq('id', wsId);
  if (error) { toast('⚠ Could not return timesheet'); console.error('[confirmReject]', error); return; }

  ws.status = 'rejected';
  ws.rejectionNote = note;
  ws.approvedBy = null;

  // Tell the employee. submitTimesheet() emails the approver, but nothing
  // ever emailed the employee on the way back down — a returned sheet sat
  // unnoticed until someone chased it by hand.
  try {
    await sb.functions.invoke('send-notification', {
      body: {
        type: 'timesheet_rejected',
        data: {
          employeeId:     ws.employeeId,
          employeeName:   emp?.name || '',
          weekDate:       ws.weekKey,
          note:           note,
          rejectedByName: currentEmployee?.name || '',
          wasApproved:    wasApproved,
        }
      }
    });
  } catch(e) { console.warn('Timesheet reject notification failed:', e); }

  toast(wasApproved ? '↩ Approved timesheet returned to employee' : 'Timesheet returned to employee');
  renderApprovalsPanel();
  updateApprovalsBadge();
}

async function viewEmployeeTimesheet(empId, weekKey) {
  const offset = (() => {
    const target = new Date(weekKey+'T00:00:00');
    const thisWeek = getWeekMonday(0);
    return Math.round((target - thisWeek) / (7*24*60*60*1000));
  })();
  tsWeekOffset = offset;
  // Leaving an Edit & Approve session — drop the unlock token so the week
  // opens read-only here, as a plain View should.
  window._editApproveWsId = null;
  // Set proxy to the employee being viewed
  proxyEmployee = employees.find(e => e.id === empId) || null;
  // Don't use openTimesheetPanel as it resets proxyEmployee
  document.querySelectorAll('.nav-item').forEach(n => n.classList.remove('active'));
  const navItem = document.getElementById('navTimesheetItem');
  if (navItem) navItem.classList.add('active');
  document.getElementById('topbarName').textContent = 'Timesheet';
  document.querySelectorAll('.view-panel').forEach(p => p.classList.remove('active'));
  document.getElementById('panel-timesheet').classList.add('active');

  // Always reload fresh entries from DB so the grid shows the true saved
  // state — prevents stale in-memory data from masking corrections after
  // a reject/reopen cycle (the "reverts to old hours" bug).
  if (sb && empId) {
    try {
      const storeKey = empId + '|' + weekKey;
      const ohKey = 'oh_' + storeKey;
      const { data: freshRows } = await sb.from('timesheet_entries')
        .select('*')
        .eq('employee_id', empId)
        .eq('week_start', weekKey);
      if (freshRows) {
        tsData[storeKey] = [];
        tsData[ohKey] = {};
        const ohCmtKey = 'oh_comments_' + storeKey;
        tsData[ohCmtKey] = {};
        freshRows.forEach(r => {
          if (r.is_overhead && r.overhead_cat) {
            tsData[ohKey][r.overhead_cat] = JSON.parse(r.hours_json || '{}');
            tsData[ohCmtKey][r.overhead_cat] = JSON.parse(r.notes_json || '{}');
          } else {
            tsData[storeKey].push({
              _id: r.id, projId: r.project_id||'', taskName: r.task_name||'',
              taskId: r.task_id||null,
              isOverhead: r.is_overhead||false, overheadCat: r.overhead_cat||'',
              hours: JSON.parse(r.hours_json||'{}'),
              comments: JSON.parse(r.notes_json||'{}'),
            });
          }
        });
      }
    } catch(e) { console.warn('Could not refresh timesheet entries for view:', e); }
  }

  renderTimesheet();
}




// ===== EDIT & APPROVE =====
// Opens the employee's timesheet in editable proxy mode with a Save & Approve button
async function editAndApprove(wsId, empId, weekKey) {
  const emp = employees.find(e => e.id === empId);
  if (!emp) return;

  // Set proxy and navigate to that week
  proxyEmployee = emp;
  const offset = (() => {
    const target = new Date(weekKey+'T00:00:00');
    const thisWeek = getWeekMonday(0);
    return Math.round((target - thisWeek) / (7*24*60*60*1000));
  })();
  tsWeekOffset = offset;

  // Switch to timesheet panel
  document.querySelectorAll('.nav-item').forEach(n => n.classList.remove('active'));
  const navItem = document.getElementById('navTimesheetItem');
  if (navItem) navItem.classList.add('active');
  document.getElementById('topbarName').textContent = 'Timesheet';
  document.querySelectorAll('.view-panel').forEach(p => p.classList.remove('active'));
  document.getElementById('panel-timesheet').classList.add('active');

  // Load fresh data for this employee+week
  try {
    const storeKey = empId + '|' + weekKey;
    const ohKey = 'oh_' + storeKey;
    const { data: freshRows } = await sb.from('timesheet_entries')
      .select('*').eq('employee_id', empId).eq('week_start', weekKey);
    if (freshRows) {
      tsData[storeKey] = [];
      tsData[ohKey] = {};
      const ohCmtKey = 'oh_comments_' + storeKey;
      tsData[ohCmtKey] = {};
      freshRows.forEach(r => {
        if (r.is_overhead && r.overhead_cat) {
          tsData[ohKey][r.overhead_cat] = JSON.parse(r.hours_json || '{}');
          tsData[ohCmtKey][r.overhead_cat] = JSON.parse(r.notes_json || '{}');
        } else {
          tsData[storeKey].push({
            _id: r.id, projId: r.project_id||'', taskName: r.task_name||'',
            taskId: r.task_id||null,
            isOverhead: r.is_overhead||false, overheadCat: r.overhead_cat||'',
            hours: JSON.parse(r.hours_json||'{}'),
            comments: JSON.parse(r.notes_json||'{}'),
          });
        }
      });
    }
  } catch(e) { console.warn('editAndApprove reload error:', e); }

  // Unlock token for isWeekLocked() — lets the approver edit this exact week
  // even if it is submitted or approved. The Save & Approve button itself is
  // rendered by renderTimesheet() whenever an approver is on a report's week.
  window._editApproveWsId = wsId;

  renderTimesheet();
}

async function saveAndApproveForEmployee() {
  // Acts on the employee and week actually on screen — not the week Edit &
  // Approve was opened on, so the week arrows can't make it approve the wrong
  // week. Works whether or not the employee ever submitted (no
  // timesheet_weeks row yet → one is created as approved).
  const emp = proxyEmployee;
  const weekKey = tsRenderedWeekStart;
  if (!emp || !weekKey || !sb || !currentEmployee) return;
  if (emp.id === currentEmployee.id) return;
  if (typeof _timesheetApproveeIds === 'function' && !_timesheetApproveeIds().includes(emp.id)) {
    toast('⚠ You are not the approver for ' + emp.name);
    return;
  }

  const key = emp.id + '|' + weekKey;
  if (typeof _tsAutoSaveTimers !== 'undefined' && _tsAutoSaveTimers[key]) {
    clearTimeout(_tsAutoSaveTimers[key]);
    delete _tsAutoSaveTimers[key];
  }
  toast('Saving…');

  // Same save path as the grid's own Save (keeps comments, dedupes rows,
  // syncs project hours). It toasts and throws on any failed row — don't
  // approve a broken timesheet.
  try {
    await saveTsWeekToSupabase(key);
  } catch (e) {
    console.warn('[saveAndApprove] save failed, approval aborted:', e?.message || e);
    return;
  }

  const existing = Object.values(tsWeekStatuses).find(s => s.weekKey === weekKey && s.employeeId === emp.id);
  let wkErr;
  if (existing) {
    ({ error: wkErr } = await sb.from('timesheet_weeks').update({
      status: 'approved',
      approved_by: currentEmployee.id,
      rejection_note: null,
    }).eq('id', existing.id));
  } else {
    ({ error: wkErr } = await sb.from('timesheet_weeks').insert({
      week_key: weekKey, week_start: weekKey,
      employee_id: emp.id, employee_name: emp.name,
      submitted_by: currentEmployee.id,
      approver_id: emp.approverId || currentEmployee.id,
      approved_by: currentEmployee.id,
      status: 'approved', rejection_note: null,
    }));
  }
  if (wkErr) {
    console.error('[saveAndApprove] timesheet_weeks write failed:', wkErr);
    toast('⚠ Hours saved, but approval failed: ' + (wkErr.message || 'unknown error'));
    return;
  }

  // Clear edit state and return to approvals
  window._editApproveWsId = null;
  proxyEmployee = null;
  tsWeekOffset = 0;

  toast('✓ ' + emp.name + "'s timesheet saved and approved");
  await loadTsStatuses();
  openApprovalsPanel(document.getElementById('navApprovals'));
  updateApprovalsBadge();
}


async function forceUnlockTimesheet(wsId) {
  if (!confirm('Unlock this timesheet for editing? You can re-approve after corrections.')) return;
  const ws = Object.values(tsWeekStatuses).find(s => s.id === wsId);
  if (!ws || !sb) return;
  const { error } = await sb.from('timesheet_weeks')
    .update({ status: 'open', approved_by: null })
    .eq('id', wsId);
  if (error) { toast('Could not unlock timesheet'); return; }
  ws.status = 'open';
  ws.approvedBy = null;
  toast('\u2713 Timesheet unlocked — you can now edit and re-approve');
  renderTimesheet();
}

