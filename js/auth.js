
// ===== AUTH STATE =====
// ===== AUTH STATE =====
let currentUser = null;       // Supabase auth user
let currentEmployee = null;   // matching employees[] record (swaps during View-As)
let proxyEmployee = null;
// View-As (admin impersonation) state. realEmployee is the actual logged-in
// person; viewAsEmployee is non-null only while impersonating. currentEmployee
// is swapped to viewAsEmployee during a session and restored on exit.
let realEmployee = null;
let viewAsEmployee = null;

function isManager() { return !!(currentEmployee && ['manager','Manager','owner','Owner','admin','Admin'].includes(currentEmployee.permissionLevel)); }

// Capability checker — uses role if assigned, falls back to permissionLevel
function can(capability) {
  if (!currentEmployee) return false;
  // If employee has a role assigned, check its capabilities
  if (currentEmployee.roleId && permissionRoles.length) {
    const role = permissionRoles.find(r => r.id === currentEmployee.roleId);
    if (role) {
      // An assigned role is authoritative: a missing key means the capability is
      // OFF, exactly as its unchecked box in Setup > Permissions shows it.
      //
      // There used to be an auto-inherit here that made a missing
      // view_closing_report fall back to view_reports. It made the Permissions
      // panel lie — the box rendered unchecked (it reads role.capabilities[key],
      // which was undefined) while can() answered true — so a role could hold a
      // capability nobody could see it had. Removed 9/14/2026. Both roles that
      // were missing the key (Engineer, Viewer) now read false: Viewer already
      // evaluated false via view_reports:false, and Engineer is written to an
      // explicit false in the same change.
      return !!(role.capabilities[capability]);
    }
  }
  // Fallback: map old permissionLevel to capabilities
  const mgr = currentEmployee.permissionLevel === 'manager';
  const fallbacks = {
    add_projects: mgr, delete_projects: false, add_tasks: true, edit_tasks: true,
    delete_tasks: mgr, mark_complete: mgr, mark_closing: mgr, mark_closed: false,
    unlock_billed: false,
    view_dashboard: true, view_reports: mgr, view_audit_log: mgr, view_setup: mgr,
    manage_employees: mgr, manage_permissions: false, view_billing: mgr,
    edit_project_info: mgr, view_chatter: true, post_chatter: true,
    add_clients: mgr, delete_clients: mgr, add_contacts: mgr, delete_contacts: mgr,
    view_schedule: true, edit_schedule: true, view_cmmc: true,
    view_hours: true, view_expenses: mgr, view_invoicing: mgr,
    view_proj_shipping: true, view_clients: mgr, view_quotes: mgr,
    view_surveys: mgr, view_closing_report: mgr,
    // Report pages (replaced the single view_reports); billing-gated ones
    // follow view_billing as their tabs did.
    view_rpt_inprogress: mgr, view_rpt_stale: mgr, view_rpt_revenue: mgr,
    view_rpt_closedjobs: mgr, view_rpt_emphours: mgr, view_rpt_timesheets: mgr,
    supervise_team: false,
    // Payroll/owner override for the Approvals queue: see and act on EVERY
    // employee's timesheet and time-off request, not just your own reports.
    // Roleless users keep the old permission_level behaviour.
    approve_all_timesheets: mgr,
    // HR first step on vacation requests; role-only, no legacy default.
    hr_review_time_off: false,
    view_cash_flow: false,
    view_rpt_bookings: false,
    view_rpt_salescat: false,
    view_loa: true, edit_loa: true, delete_loa: true,
    view_vendors: true, edit_vendors: true, delete_vendors: true,
    create_packing_lists: true, void_packing_lists: true,
    log_articles_shipping: mgr,
  };
  return !!(fallbacks[capability]);
}
function canEdit()   { return isManager(); }   // employee being entered on behalf of (manager proxy)
let isApprover = false;

// Timesheet week statuses: { weekKey: { status, submittedBy, rejectionNote, id } }
let tsWeekStatuses = {};
let tsData = {};
let tsWeekOffset = 0; // 0 = current week
let tsRenderedWeekStart = null; // absolute week_start shown in the grid; submit acts on THIS, not a recomputed offset

function getWeekKey(offset) {
  const d = getWeekMonday(offset);
  return d.toISOString().slice(0,10);
}

function getTsKey(offset) {
  // Returns empId|weekDate key for tsData store
  const emp = proxyEmployee || currentEmployee;
  const empId = emp ? emp.id : '__me__';
  return empId + '|' + getWeekKey(offset);
}

function getWeekMonday(offset) {
  // Returns the Sunday that starts the week (Sun–Sat)
  const now = new Date();
  const day = now.getDay(); // 0=Sun
  const diff = -day; // back to Sunday
  const sun = new Date(now);
  sun.setDate(now.getDate() + diff + offset * 7);
  sun.setHours(0,0,0,0);
  return sun;
}

function getWeekDays(offset) {
  const sun = getWeekMonday(offset); // sun = week start (Sunday)
  const days = [];
  for (let i = 0; i < 7; i++) {
    const d = new Date(sun);
    d.setDate(sun.getDate() + i);
    days.push(d);
  }
  return days;
}

function fmtDay(d) {
  return d.toLocaleDateString('en-US', {weekday:'short'});
}

function fmtDate(d) {
  return d.toLocaleDateString('en-US', {month:'short', day:'numeric'});
}

function isToday(d) {
  const t = new Date();
  return d.getDate()===t.getDate() && d.getMonth()===t.getMonth() && d.getFullYear()===t.getFullYear();
}

function ensureWeek(key) {
  if (!tsData[key]) tsData[key] = [];
  if (tsData[key].length === 0) addTsRow(key, false);
  // Ensure overhead sub-key exists
  const ohKey = 'oh_' + key;
  if (!tsData[ohKey]) tsData[ohKey] = {};
}

function addTsRow(key, rerender=true) {
  if (!tsData[key]) tsData[key] = [];
  tsData[key].push({projId: '', taskName:'', isOverhead:false, overheadCat:'', hours:{0:0,1:0,2:0,3:0,4:0,5:0,6:0}, comments:{0:'',1:'',2:'',3:'',4:'',5:'',6:''}});
  if (rerender) renderTimesheet();
}

function deleteTsRow(key, idx) {
  tsData[key].splice(idx, 1);
  if (tsData[key].length === 0) tsData[key].push({projId: '', taskName:'', isOverhead:false, overheadCat:'', hours:{0:0,1:0,2:0,3:0,4:0,5:0,6:0}});
  renderTimesheet();
}

// Add another task row to an existing project group — project pre-filled, task empty
function addTsTaskToProject(key, projId) {
  if (!tsData[key]) tsData[key] = [];
  tsData[key].push({
    projId: projId,
    taskName: '',
    taskId: null,
    isOverhead: false,
    overheadCat: '',
    hours: {0:0,1:0,2:0,3:0,4:0,5:0,6:0},
    comments: {0:'',1:'',2:'',3:'',4:'',5:'',6:''}
  });
  renderTimesheet();
  // Focus the new row's task dropdown so user can immediately pick
  setTimeout(() => {
    const newIdx = tsData[key].length - 1;
    const sel = document.getElementById('ts-task-'+key+'-'+newIdx);
    if (sel) sel.focus();
  }, 50);
}

// Remove an entire project group (all task rows sharing this projId) from the week
function deleteTsProjectGroup(key, projId) {
  const groupRows = (tsData[key]||[]).filter(r => !r.isOverhead && r.projId === projId);
  const hasHours = groupRows.some(r => Object.values(r.hours||{}).some(h => h > 0));
  const msg = hasHours
    ? 'Remove this project and all its task rows for this week? Hours will be lost.'
    : 'Remove this project group?';
  if (!confirm(msg)) return;
  tsData[key] = (tsData[key]||[]).filter(r => r.isOverhead || r.projId !== projId);
  if (tsData[key].length === 0) tsData[key].push({projId: '', taskName:'', isOverhead:false, overheadCat:'', hours:{0:0,1:0,2:0,3:0,4:0,5:0,6:0}});
  renderTimesheet();
  if (typeof _tsDebounceAutosave === 'function') _tsDebounceAutosave(key);
}

function setTsComment(key, rowIdx, dayIdx, val) {
  if (!tsData[key] || !tsData[key][rowIdx]) return;
  if (!tsData[key][rowIdx].comments) tsData[key][rowIdx].comments = {};
  tsData[key][rowIdx].comments[dayIdx] = val;
  if (typeof _tsDebounceAutosave === 'function') _tsDebounceAutosave(key);
}

function setOhComment(key, cat, di, val) {
  const cKey = 'oh_comments_' + key;
  if (!tsData[cKey]) tsData[cKey] = {};
  if (!tsData[cKey][cat]) tsData[cKey][cat] = {0:'',1:'',2:'',3:'',4:'',5:'',6:''};
  tsData[cKey][cat][di] = val;
  if (typeof _tsDebounceAutosave === 'function') _tsDebounceAutosave(key);
}

function toggleTsComment(id) {
  const el = document.getElementById(id);
  if (!el) return;
  const isOpen = el.style.display !== 'none';
  el.style.display = isOpen ? 'none' : 'block';
  if (!isOpen) el.querySelector('textarea')?.focus();
}

// Debounce timers for autosave — keyed by timesheet week key
const _tsAutoSaveTimers = {};

function _tsDebounceAutosave(key) {
  // Don't autosave locked weeks
  if (typeof isWeekLocked === 'function' && isWeekLocked(key)) return;
  if (_tsAutoSaveTimers[key]) clearTimeout(_tsAutoSaveTimers[key]);
  _tsAutoSaveTimers[key] = setTimeout(async () => {
    if (typeof saveTsWeekToSupabase === 'function') {
      await saveTsWeekToSupabase(key);
    }
  }, 1500); // 1.5 second debounce after last keystroke
}

function setOhHours(key, cat, di, val) {
  const overheadKey = 'oh_' + key;
  if (!tsData[overheadKey]) tsData[overheadKey] = {};
  if (!tsData[overheadKey][cat]) tsData[overheadKey][cat] = {0:0,1:0,2:0,3:0,4:0,5:0,6:0};
  tsData[overheadKey][cat][di] = parseFloat(val) || 0;
  updateTsTotals(key);
  _tsDebounceAutosave(key);
}

window.setTsHours = function setTsHours(key, rowIdx, dayIdx, val) {
  const n = parseFloat(val) || 0;
  tsData[key][rowIdx].hours[dayIdx] = n >= 0 ? n : 0;
  updateTsTotals(key);
}

function setTsProject(key, rowIdx, val) {
  const row = tsData[key][rowIdx];
  if (val === '__overhead__') {
    // Switch to overhead mode — re-render row
    row.isOverhead = true;
    row.projId = '';
    row.taskName = '';
    row.overheadCat = OVERHEAD_CATS[0];
    renderTimesheet();
    return;
  }
  row.isOverhead = false;
  row.projId = val;
  row.taskName = '';
  row.taskId = null;
  row.overheadCat = '';
  // Re-render so the row moves into the correct project group visually
  renderTimesheet();
}

function setTsTask(key, rowIdx, taskId) {
  const task = taskStore.find(t => t._id === taskId);
  tsData[key][rowIdx].taskId = taskId || null;
  if (task) tsData[key][rowIdx].taskName = task.name;
}

function setTsOverhead(key, rowIdx, cat) {
  tsData[key][rowIdx].overheadCat = cat;
}

function switchTsToProject(key, rowIdx) {
  const row = tsData[key][rowIdx];
  row.isOverhead = false;
  row.overheadCat = '';
  row.projId = '';
  row.taskName = '';
  renderTimesheet();
  // Focus the search input after render
  setTimeout(() => {
    const inp = document.getElementById('ts-proj-input-'+key+'-'+rowIdx);
    if (inp) { inp.value = ''; inp.focus(); }
  }, 50);
}

function getOhHoursForDay(key, di) {
  const ohData = tsData['oh_' + key] || {};
  return OVERHEAD_CATS.reduce((s, cat) => s + ((ohData[cat] || {})[di] || 0), 0);
}

function getOhGrand(key) {
  const ohData = tsData['oh_' + key] || {};
  return OVERHEAD_CATS.reduce((s, cat) => s + Object.values(ohData[cat] || {}).reduce((a,b)=>a+b,0), 0);
}

function updateTsTotals(key) {
  const rows = tsData[key] || [];
  const days = getWeekDays(tsWeekOffset);

  // Row totals (project rows)
  rows.forEach((row, ri) => {
    const rowTotal = Object.values(row.hours).reduce((a,b) => a + b, 0);
    const el = document.getElementById(`ts-rowtotal-${key}-${ri}`);
    if (el) el.textContent = rowTotal > 0 ? rowTotal.toFixed(1) + 'h' : '—';
  });

  // Project-group subtotals (grouped layout — Option B)
  const projGroups = {};
  rows.forEach(r => {
    if (r.isOverhead || !r.projId) return;
    if (!projGroups[r.projId]) projGroups[r.projId] = [];
    projGroups[r.projId].push(r);
  });
  Object.keys(projGroups).forEach(pid => {
    const safe = pid.replace(/[^a-z0-9]/gi,'');
    // Per-day subtotals for the group
    days.forEach((d, di) => {
      const sub = projGroups[pid].reduce((s, r) => s + (r.hours[di]||0), 0);
      const el = document.getElementById('ts-projgroup-sub-'+key+'-'+safe+'-'+di);
      if (el) el.textContent = sub > 0 ? sub.toFixed(1) + 'h' : '';
    });
    // Grand total for the group
    const grp = projGroups[pid].reduce((s, r) => s + Object.values(r.hours).reduce((a,b)=>a+b,0), 0);
    const grpEl = document.getElementById('ts-projgroup-total-'+key+'-'+safe);
    if (grpEl) grpEl.textContent = grp > 0 ? grp.toFixed(1) + 'h' : '';
  });

  // Overhead row totals
  const ohData = tsData['oh_' + key] || {};
  OVERHEAD_CATS.forEach(cat => {
    const ohRow = ohData[cat] || {};
    const ohRowTotal = Object.values(ohRow).reduce((a,b)=>a+b,0);
    const ohEl = document.getElementById('oh-rowtotal-' + key + '-' + cat.replace(/[^a-z]/gi,''));
    if (ohEl) ohEl.textContent = ohRowTotal > 0 ? ohRowTotal.toFixed(1) + 'h' : '—';
  });

  // Day totals (project + overhead) + grand total
  let grand = 0;
  days.forEach((d, di) => {
    const projDay = rows.reduce((sum, row) => sum + (row.hours[di] || 0), 0);
    const ohDay   = getOhHoursForDay(key, di);
    const dayTotal = projDay + ohDay;
    grand += dayTotal;
    // Update project-only subtotal
    const projEl = document.getElementById('proj-daytotal-' + key + '-' + di);
    if (projEl) projEl.textContent = projDay > 0 ? projDay.toFixed(1) + 'h' : '—';
    // Update combined daily total
    const el = document.getElementById('ts-daytotal-' + key + '-' + di);
    if (el) el.textContent = dayTotal > 0 ? dayTotal.toFixed(1) + 'h' : '—';
  });

  // Overhead day totals row
  days.forEach((d, di) => {
    const ohDay = getOhHoursForDay(key, di);
    const ohDayEl = document.getElementById('oh-daytotal-' + key + '-' + di);
    if (ohDayEl) ohDayEl.textContent = ohDay > 0 ? ohDay.toFixed(1) + 'h' : '—';
  });

  // Overhead grand total
  const ohGrand = getOhGrand(key);
  const ohGtEl = document.getElementById('oh-grandtotal-' + key);
  if (ohGtEl) ohGtEl.textContent = ohGrand > 0 ? ohGrand.toFixed(1) + 'h' : '—';

  const grandWithOh = grand;
  // Update project-only grand
  const projGtEl = document.getElementById('proj-grandtotal-' + key);
  if (projGtEl) {
    const projOnly = rows.reduce((s,r)=>s+Object.values(r.hours).reduce((a,b)=>a+b,0),0);
    projGtEl.textContent = projOnly.toFixed(1) + 'h';
  }
  // Update combined grand
  const gtEl = document.getElementById('ts-grandtotal-' + key);
  if (gtEl) gtEl.textContent = grandWithOh.toFixed(1) + 'h';

  // Update header badge
  const badge = document.getElementById('tsTotalBadge');
  if (badge) badge.textContent = grandWithOh.toFixed(1) + 'h this week';

  // Update summary cards
  updateTsSummary(key);
}

function updateTsSummary(key) {
  const rows = tsData[key] || [];
  const days = getWeekDays(tsWeekOffset);
  const projGrand = rows.reduce((s, r) => s + Object.values(r.hours).reduce((a,b)=>a+b,0), 0);
  const ohGrand   = getOhGrand(key);
  const grand     = projGrand + ohGrand;

  const today = new Date().getDay();
  const todayIdx = today === 0 ? 6 : today - 1;
  const projToday = rows.reduce((s, r) => s + (r.hours[todayIdx]||0), 0);
  const ohToday   = getOhHoursForDay(key, todayIdx);
  const todayHrs  = projToday + ohToday;

  const projsLogged = [...new Set(rows.filter(r => Object.values(r.hours).some(h=>h>0)).map(r=>r.projId))].length;

  const s = (id, val) => { const e = document.getElementById(id); if(e) e.textContent = val; };
  s('ts-sum-week',  grand.toFixed(1) + 'h');
  s('ts-sum-today', todayHrs.toFixed(1) + 'h');
  s('ts-sum-projs', projsLogged);
  s('ts-sum-avg',   days.length > 0 ? (grand / 5).toFixed(1) + 'h' : '0h');
}

async function openTimesheetPanel(el) {
  if (currentEmployee && currentEmployee.isOwner) { toast('Timesheets are not tracked for owners'); return; }
  document.querySelectorAll('.nav-item').forEach(n => n.classList.remove('active'));
  if (el) el.classList.add('active');
  activeProjectId = null;
  proxyEmployee = null; // always reset to own timesheet when opening
  document.getElementById('topbarName').textContent = 'Timesheet';
  document.querySelectorAll('.view-panel').forEach(p => p.classList.remove('active'));
  document.getElementById('panel-timesheet').classList.add('active');

  // Reset to current week when opening own timesheet
  tsWeekOffset = 0;

  // Always reload fresh entries from DB so edits after a reject/reopen
  // start from the true saved state, not stale in-memory data
  if (sb && currentEmployee) {
    try {
      const emp = currentEmployee; // explicitly own employee, never proxy
      const weekDate = getWeekKey(tsWeekOffset);
      const storeKey = emp.id + '|' + weekDate;
      const ohKey = 'oh_' + storeKey;
      const { data: freshRows } = await sb.from('timesheet_entries')
        .select('*')
        .eq('employee_id', emp.id)
        .eq('week_start', weekDate);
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
    } catch(e) { console.warn('openTimesheetPanel: could not reload fresh data:', e); }
  }

  renderTimesheet();
}

async function navTsWeek(dir) {
  tsWeekOffset += dir;
  // Pass the active employee explicitly — proxy or own
  await reloadTsWeek(proxyEmployee || currentEmployee);
  renderTimesheet();
}

async function goTsToday() {
  tsWeekOffset = 0;
  await reloadTsWeek(proxyEmployee || currentEmployee);
  renderTimesheet();
}

// Reload current week's entries fresh from DB for a specific employee
// Always pass the employee explicitly — never rely on global proxy state
async function reloadTsWeek(emp) {
  if (!sb) return;
  emp = emp || currentEmployee;
  if (!emp) return;
  try {
    const weekDate = getWeekKey(tsWeekOffset);
    const storeKey = emp.id + '|' + weekDate;
    const ohKey = 'oh_' + storeKey;
    const { data: freshRows } = await sb.from('timesheet_entries')
      .select('*')
      .eq('employee_id', emp.id)
      .eq('week_start', weekDate);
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
  } catch(e) { console.warn('reloadTsWeek error:', e); }
}

function renderTimesheet() {
  const key = getTsKey(tsWeekOffset);
  tsRenderedWeekStart = getWeekKey(tsWeekOffset);  // PIN: absolute week the grid is showing; submit reads this
  ensureWeek(key);
  const rows = tsData[key];
  const days = getWeekDays(tsWeekOffset);

  const sun = days[0];
  const sat = days[6];
  const weekLabel = `${fmtDate(sun)} – ${fmtDate(sat)}, ${sat.getFullYear()}`;

  // ==================================================================
  // GROUPED RENDERING (Option B) — rows bucketed by projId
  // Each project becomes a visual group: header row + task sub-rows +
  // an inline "+ add task to this project" button. Rows that haven't
  // picked a project yet render as standalone "unassigned" rows with
  // the full project picker. Overhead rows keep their existing row.
  // The underlying tsData[key] array is unchanged — this is pure layout.
  // ==================================================================

  // Build one day-cell block (same markup regardless of layout)
  function _tsBuildDayCells(row, ri) {
    return days.map((d, di) => {
      const val = row.hours[di] || 0;
      const comment = (row.comments && row.comments[di]) || '';
      const hasComment = comment.trim().length > 0;
      const cellId = 'ts-comment-wrap-'+key+'-'+ri+'-'+di;
      const locked = isWeekLocked(key);
      return '<td class="ts-cell">'+
        '<div class="ts-cell-inner'+(hasComment?' has-comment':'')+'" onclick="toggleTsComment(\''+cellId+'\')">'+
          '<input class="ts-input '+(val>0?'has-val':'')+'" type="number" min="0" max="24" step="0.5"'+
          ' value="'+(val>0?val:'')+'" placeholder="—"'+
          ' id="ts-inp-'+key+'-'+ri+'-'+di+'"'+
          ' oninput="this.classList.toggle(\'has-val\',!!this.value);setTsHours(\''+key+'\','+ri+','+di+',this.value);event.stopPropagation()"'+
          (locked ? ' disabled' : '')+
          ' onfocus="this.select()" onclick="event.stopPropagation()" />'+
          '<div class="ts-cell-tab"></div>'+
        '</div>'+
        '<div class="ts-comment-wrap" id="'+cellId+'" style="display:'+(hasComment?'block':'none')+'">'+
          '<textarea class="ts-comment-input" placeholder="Add a note…"'+
          (locked ? ' readonly' : '')+
          ' oninput="setTsComment(\''+key+'\','+ri+','+di+',this.value);document.getElementById(\''+cellId+'\').previousSibling.classList.toggle(\'has-comment\',!!this.value)">'+(comment||'')+'</textarea>'+
        '</div>'+
      '</td>';
    }).join('');
  }

  // Section/unit color palette — same list tasks.js uses for its section
  // stripes on the Tasks tab, so a unit's color means the same thing here.
  const TS_SECTION_PALETTE = ['#1D9E75', '#D4537E', '#534AB7', '#D85A30', '#378ADD'];

  // Color lookup for a project's sections, indexed the same way tasks.js's
  // sectionColorMap is built — position within that project's sections, in
  // taskNum order — so "10'' Valve" renders the same color on the Timesheet
  // as it does on the Tasks tab.
  function _tsSectionColorMap(projId) {
    const secs = sectionStore.filter(s => s.projId === projId)
      .sort((a,b) => (a.taskNum||0) - (b.taskNum||0));
    const map = {};
    secs.forEach((s, i) => { map[s._id] = TS_SECTION_PALETTE[i % TS_SECTION_PALETTE.length]; });
    return map;
  }

  // Build the task dropdown options for a given project id (symbol + sort + color)
  function _tsBuildTaskOptions(projId, row) {
    // Leading symbol per status — carries meaning independent of color
    //   ○ new       ● inprogress  ⏸ prohold  ⚑ accthold
    //   ✓ complete  $ billed      ✗ cancelled
    const STATUS_SYM = {
      new:'○', inprogress:'●', prohold:'⏸', accthold:'⚑',
      complete:'✓', billed:'$', cancelled:'✗'
    };
    const DONE = ['complete','billed','cancelled'];

    // Collect task_ids already picked on OTHER rows in this project for this week.
    // Hiding them from this row's dropdown prevents the user from accidentally
    // selecting the same task twice (which used to silently fail to save).
    // The current row's own task stays visible so the selected value renders.
    const usedTaskIds = new Set();
    (tsData[key]||[]).forEach(otherRow => {
      if (otherRow === row) return;
      if (otherRow.isOverhead) return;
      if (otherRow.projId !== projId) return;
      if (otherRow.taskId) usedTaskIds.add(otherRow.taskId);
    });

    const allTasks = taskStore.filter(t => t.proj === projId && !usedTaskIds.has(t._id));

    function buildOpt(t) {
      const status = t.status || 'new';
      const color = (typeof statusColor === 'function') ? statusColor(status) : '#7a7a85';
      const lbl   = (typeof statusLabel === 'function') ? statusLabel(status) : status;
      const sym   = STATUS_SYM[status] || '·';
      const shortName = t.name.length > 32 ? t.name.slice(0,32) + '…' : t.name;
      const text = sym+' #'+(t.taskNum||'?')+'  '+shortName+'  '+lbl;
      const isSelected = row.taskId ? t._id === row.taskId : t.name === row.taskName;
      // Strikethrough for "don't work on this" states — visual cue at a glance
      const strike = (status === 'cancelled' || status === 'complete') ? 'text-decoration:line-through;' : '';
      return '<option value="'+t._id+'" data-name="'+t.name.replace(/"/g,'&quot;')+'" '+
             'style="color:'+color+';font-weight:600;'+strike+'" '+
             (isSelected?'selected':'')+'>'+text+'</option>';
    }

    // Units/sections on this job (e.g. "10'' Valve", "Model 1250A"). Same
    // strict-membership rule the Tasks tab and Scheduler already use: a task
    // only belongs under a section if its sectionId points to a real section
    // for THIS project — a stale/cross-project sectionId falls into
    // "Unsectioned" instead of silently disappearing or landing under the
    // wrong unit. Reported by Robert Hoff (Job #13507, "10'' Valve" vs
    // "Model 1250A") — without this, telling which unit an hour belonged to
    // meant flipping back to the Tasks tab to check every task name.
    const sections = sectionStore.filter(s => s.projId === projId)
      .sort((a,b) => (a.taskNum||0) - (b.taskNum||0));

    let html = '<option value="">— select task —</option>';

    if (sections.length === 0) {
      // Single-unit job — flat list, unchanged from before.
      const active = allTasks.filter(t => !DONE.includes(t.status||'new'))
        .sort((a,b) => (a.taskNum||0) - (b.taskNum||0));
      const done = allTasks.filter(t => DONE.includes(t.status))
        .sort((a,b) => (a.taskNum||0) - (b.taskNum||0));
      active.forEach(t => { html += buildOpt(t); });
      if (done.length > 0) {
        html += '<optgroup label="── completed / billed / cancelled ──">';
        done.forEach(t => { html += buildOpt(t); });
        html += '</optgroup>';
      }
      return html;
    }

    // Multi-unit job — one optgroup per section (same names/order as the
    // Tasks tab), active tasks first then done ones (strikethrough already
    // marks those). Anything without a valid sectionId lands in a trailing
    // "Unsectioned" group instead of being hidden.
    const validSecIds = new Set(sections.map(s => s._id));
    const bySec = new Map();
    const unsectioned = [];
    allTasks.forEach(t => {
      if (t.sectionId && validSecIds.has(t.sectionId)) {
        if (!bySec.has(t.sectionId)) bySec.set(t.sectionId, []);
        bySec.get(t.sectionId).push(t);
      } else {
        unsectioned.push(t);
      }
    });

    function renderGroup(label, tasks) {
      if (tasks.length === 0) return '';
      const activeT = tasks.filter(t => !DONE.includes(t.status||'new'))
        .sort((a,b) => (a.taskNum||0) - (b.taskNum||0));
      const doneT = tasks.filter(t => DONE.includes(t.status))
        .sort((a,b) => (a.taskNum||0) - (b.taskNum||0));
      let g = '<optgroup label="' + label.replace(/"/g,'&quot;') + '">';
      activeT.forEach(t => { g += buildOpt(t); });
      doneT.forEach(t => { g += buildOpt(t); });
      g += '</optgroup>';
      return g;
    }

    sections.forEach(s => { html += renderGroup(s.name, bySec.get(s._id) || []); });
    html += renderGroup('Unsectioned', unsectioned);

    return html;
  }

  // Build the inline status pill shown NEXT to the task dropdown after a task is selected
  function _tsBuildStatusPill(row) {
    if (!row.taskId) return '';
    const t = taskStore.find(x => x._id === row.taskId);
    if (!t) return '';
    const status = t.status || 'new';
    const color = (typeof statusColor === 'function') ? statusColor(status) : '#7a7a85';
    const lbl   = (typeof statusLabel === 'function') ? statusLabel(status) : status;
    const STATUS_SYM = {new:'○', inprogress:'●', prohold:'⏸', accthold:'⚑', complete:'✓', billed:'$', cancelled:'✗'};
    const sym = STATUS_SYM[status] || '·';
    return '<span class="ts-task-status-pill" style="background:'+color+'22;color:'+color+';border:1px solid '+color+'55">'+sym+' '+lbl+'</span>';
  }

  // Small badge showing which unit/section a selected task belongs to, so
  // the unit is visible on the row itself without opening the dropdown or
  // switching to the Tasks tab. Dot color matches _tsSectionColorMap, so a
  // unit reads as the same color here as it does on the Tasks tab.
  function _tsBuildSectionBadge(row) {
    if (!row.taskId) return '';
    const t = taskStore.find(x => x._id === row.taskId);
    if (!t || !t.sectionId) return '';
    const sec = sectionStore.find(s => s._id === t.sectionId && s.projId === row.projId);
    if (!sec) return '';
    const colorMap = _tsSectionColorMap(row.projId);
    const dotColor = colorMap[sec._id] || '#7a7a85';
    const safeName = sec.name.replace(/</g,'&lt;').replace(/>/g,'&gt;');
    return '<span class="ts-section-badge" style="--sec-color:'+dotColor+'" title="Unit / section">'+safeName+'</span>';
  }

  // Build a task sub-row (indented, no project picker — project is implied by group)
  function _tsBuildTaskSubRow(row, ri) {
    const rowTotal = Object.values(row.hours).reduce((a,b)=>a+b,0);
    const cells = _tsBuildDayCells(row, ri);
    const taskOpts = _tsBuildTaskOptions(row.projId, row);
    const secBadge = _tsBuildSectionBadge(row);
    const pill = _tsBuildStatusPill(row);
    const labelCell = '<td class="ts-row-label ts-task-subrow-label">'+
        '<div class="ts-task-subrow-inner">'+
          '<select class="ts-task-select ts-task-select-grouped" id="ts-task-'+key+'-'+ri+'"'+
            ' onchange="setTsTask(\''+key+'\','+ri+',this.value)">'+taskOpts+'</select>'+
          secBadge+
          pill+
        '</div>'+
      '</td>';
    return '<tr class="ts-task-subrow">'+labelCell+cells+
      '<td class="ts-row-total" id="ts-rowtotal-'+key+'-'+ri+'">'+(rowTotal>0?rowTotal.toFixed(1)+'h':'—')+'</td>'+
      '<td style="padding:0 8px;background:var(--surface)">'+
        '<button class="ts-del-row" onclick="deleteTsRow(\''+key+'\','+ri+')" title="Remove this task">&#x2715;</button>'+
      '</td></tr>';
  }

  // Build a project group (header + task sub-rows + "+ add task" button)
  function _tsBuildProjectGroup(projId, groupEntries) {
    const p = projects.find(x => x.id === projId);
    const projLabel = p ? (p.emoji+' '+p.name) : '(unknown project)';
    const projDot   = p ? '<span class="ts-proj-dot" style="background:'+(p.color||'#888')+'"></span>' : '';
    const safe = projId.replace(/[^a-z0-9]/gi,'');
    const locked = isWeekLocked(key);

    // Per-day subtotals across this group
    const daySubs = days.map((d, di) => {
      const sub = groupEntries.reduce((s, g) => s + (g.row.hours[di]||0), 0);
      return '<td class="ts-projgroup-sub" id="ts-projgroup-sub-'+key+'-'+safe+'-'+di+'">'+(sub>0?sub.toFixed(1)+'h':'')+'</td>';
    }).join('');
    const grpTotal = groupEntries.reduce((s, g) => s + Object.values(g.row.hours).reduce((a,b)=>a+b,0), 0);

    let html = '<tr class="ts-proj-group-header">'+
      '<td class="ts-proj-group-namecell">'+
        '<span class="ts-proj-group-name">'+projDot+projLabel+'</span>'+
        '<span class="ts-proj-group-count">'+groupEntries.length+' task'+(groupEntries.length===1?'':'s')+'</span>'+
      '</td>'+
      daySubs+
      '<td class="ts-projgroup-total" id="ts-projgroup-total-'+key+'-'+safe+'">'+(grpTotal>0?grpTotal.toFixed(1)+'h':'')+'</td>'+
      '<td class="ts-projgroup-actions">'+
        (locked ? '' : '<button class="ts-del-group" onclick="deleteTsProjectGroup(\''+key+'\',\''+projId+'\')" title="Remove entire project group">&#x2715;</button>')+
      '</td>'+
    '</tr>';

    // Task sub-rows
    groupEntries.forEach(g => {
      html += _tsBuildTaskSubRow(g.row, g.ri);
    });

    // Add-task button row (not shown when locked)
    if (!locked) {
      html += '<tr class="ts-add-task-row"><td colspan="'+(2+days.length)+'">'+
        '<button class="ts-add-task-btn" onclick="addTsTaskToProject(\''+key+'\',\''+projId+'\')">+ add task to this project</button>'+
        '</td><td></td></tr>';
    }
    return html;
  }

  // Build an unassigned (no projId yet) row — shows the full project picker
  function _tsBuildUnassignedRow(row, ri) {
    const rowTotal = Object.values(row.hours).reduce((a,b)=>a+b,0);
    const cells = _tsBuildDayCells(row, ri);
    const labelCell = '<td class="ts-row-label">'+
      '<div class="ts-proj-picker" id="ts-picker-wrap-'+key+'-'+ri+'">'+
        '<input class="ts-proj-input" id="ts-proj-input-'+key+'-'+ri+'"'+
          ' value=""'+
          ' placeholder="Search project…"'+
          ' autocomplete="off"'+
          ' onfocus="openTsProjDropdown(\''+key+'\','+ri+')"'+
          ' oninput="filterTsProjDropdown(\''+key+'\','+ri+',this.value)"'+
          ' onkeydown="tsProjKeydown(event,\''+key+'\','+ri+')" />'+
        '<div class="ts-proj-dropdown" id="ts-proj-dd-'+key+'-'+ri+'"></div>'+
      '</div>'+
      '<div style="font-size:10.5px;color:var(--muted);margin-top:4px;padding-left:6px">pick a project to add tasks</div>'+
      '</td>';
    return '<tr class="ts-unassigned-row">'+labelCell+cells+
      '<td class="ts-row-total" id="ts-rowtotal-'+key+'-'+ri+'">'+(rowTotal>0?rowTotal.toFixed(1)+'h':'—')+'</td>'+
      '<td style="padding:0 8px;background:var(--surface)">'+
        '<button class="ts-del-row" onclick="deleteTsRow(\''+key+'\','+ri+')" title="Remove row">&#x2715;</button>'+
      '</td></tr>';
  }

  // Build an overhead-in-project-slot row (when user switched a row to overhead)
  function _tsBuildOverheadProjRow(row, ri) {
    const rowTotal = Object.values(row.hours).reduce((a,b)=>a+b,0);
    const cells = _tsBuildDayCells(row, ri);
    const labelCell = '<td class="ts-row-label">'+
      '<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">'+
      '<span style="font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;'+
        'color:var(--purple);background:rgba(124,92,191,0.12);padding:2px 8px;border-radius:10px;white-space:nowrap">Overhead</span>'+
      '<select class="ts-task-select" style="flex:1;min-width:140px" id="ts-overhead-'+key+'-'+ri+'"'+
        ' onchange="setTsOverhead(\''+key+'\','+ri+',this.value)">'+
        OVERHEAD_CATS.map(c=>'<option value="'+c+'" '+(c===row.overheadCat?'selected':'')+'>'+c+'</option>').join('')+
      '</select>'+
      '<button style="background:transparent;border:none;color:var(--muted);font-size:10px;cursor:pointer;white-space:nowrap;padding:2px 4px;"'+
        ' onclick="switchTsToProject(\''+key+'\','+ri+')" title="Switch to project">&#x21C4; Project</button>'+
      '</div></td>';
    return '<tr>'+labelCell+cells+
      '<td class="ts-row-total" id="ts-rowtotal-'+key+'-'+ri+'">'+(rowTotal>0?rowTotal.toFixed(1)+'h':'—')+'</td>'+
      '<td style="padding:0 8px;background:var(--surface)">'+
        '<button class="ts-del-row" onclick="deleteTsRow(\''+key+'\','+ri+')" title="Remove row">&#x2715;</button>'+
      '</td></tr>';
  }

  // Bucket rows into groups (preserving first-occurrence order)
  const _groupOrder = [];
  const _groups = {};
  const _unassigned = [];
  const _overheadProj = [];
  rows.forEach((row, ri) => {
    if (row.isOverhead) { _overheadProj.push({row, ri}); return; }
    if (!row.projId) { _unassigned.push({row, ri}); return; }
    if (!_groups[row.projId]) {
      _groups[row.projId] = [];
      _groupOrder.push(row.projId);
    }
    _groups[row.projId].push({row, ri});
  });

  let tableRows = '';
  _groupOrder.forEach(pid => { tableRows += _tsBuildProjectGroup(pid, _groups[pid]); });
  _unassigned.forEach(u => { tableRows += _tsBuildUnassignedRow(u.row, u.ri); });
  _overheadProj.forEach(o => { tableRows += _tsBuildOverheadProjRow(o.row, o.ri); });

  // Day total row (project rows only)
  const dayTotals = days.map((d, di) => {
    const total = rows.reduce((s, r) => s + (r.hours[di]||0), 0);
    return `<td class="ts-day-total" id="proj-daytotal-${key}-${di}">${total>0?total.toFixed(1)+'h':'—'}</td>`;
  }).join('');

  const grand = rows.reduce((s,r)=>s+Object.values(r.hours).reduce((a,b)=>a+b,0),0);

  // Day header cells
  const dayHeaders = days.map((d,di) => `
    <th class="day-col ${isToday(d)?'today':''}">
      ${fmtDay(d)}<span class="day-num">${d.getDate()}</span>
    </th>`).join('');

  // Build proxy employee bar (for approvers entering paper timesheets on behalf
  // of a direct report). Strictly scoped to the current user's own reports —
  // no cross-department bypass. (This used to also grant a role-name-matched
  // "engineer" bypass that showed every paper-TS employee company-wide,
  // regardless of who their real approver was — that's how Ballantine's
  // paper-TS staff, who report to Linda, ended up visible to Scott. Removed;
  // see openMyTeamAuditModal() in timesheet.js for the read-only visibility
  // approvers actually need into their own reports.)
  const paperEmps = isApprover ? employees.filter(e => {
    if (!currentEmployee) return false;
    if (e.id === currentEmployee.id) return false;
    if (e.approverId !== currentEmployee.id) return false;
    return e.isPaperTs === true || e.isPaperTs === 1 || e.is_paper_ts === true;
  }) : [];
  const showProxy = paperEmps.length > 0;
  const proxyBar = showProxy ?
    '<div class="ts-proxy-bar">'+
      '<span class="ts-proxy-label">&#x1F4CB; Entering timesheet for:</span>'+
      '<select class="ts-proxy-select" onchange="setTsProxy(this.value)">'+
        '<option value="">— My own timesheet —</option>'+
        paperEmps.map(e => '<option value="'+e.id+'" '+(proxyEmployee && proxyEmployee.id===e.id?'selected':'')+'>'+e.name+'</option>').join('')+
      '</select>'+
      (proxyEmployee ? '<span class="ts-proxy-badge">&#x270F; Entering for '+proxyEmployee.name+'</span>' : '')+
    '</div>' : '';

  document.getElementById('tsWrap').innerHTML = proxyBar + `
    <div class="ts-header">
      <div class="ts-title">${proxyEmployee ? proxyEmployee.name + "'s Timesheet" : 'Timesheet'}</div>
      <div class="ts-week-nav">
        <button class="ts-week-btn" onclick="navTsWeek(-1)">&#x2039;</button>
        <div class="ts-week-label">${weekLabel}</div>
        <button class="ts-week-btn" onclick="navTsWeek(1)">&#x203A;</button>
      </div>
      <button class="ts-today-btn" onclick="goTsToday()">Today</button>
      <div class="ts-total-badge" id="tsTotalBadge">${grand.toFixed(1)}h this week</div>
    </div>
    ${(function(){
      var locked = isWeekLocked(key);
      if (!locked) return '<div style="margin-bottom:10px"><button class="ts-add-row-btn" onclick="addTsRow(\'' + key + '\')">+ Add Project</button></div>';
      return '';
    })()}
        <div class="ts-summary">
      <div class="ts-sum-card">
        <div class="ts-sum-label">This Week</div>
        <div class="ts-sum-val" id="ts-sum-week">${grand.toFixed(1)}h</div>
        <div class="ts-sum-sub">of 40h target</div>
      </div>
      <div class="ts-sum-card">
        <div class="ts-sum-label">Today</div>
        <div class="ts-sum-val" id="ts-sum-today">0h</div>
        <div class="ts-sum-sub">logged today</div>
      </div>
      <div class="ts-sum-card">
        <div class="ts-sum-label">Projects</div>
        <div class="ts-sum-val" id="ts-sum-projs">0</div>
        <div class="ts-sum-sub">with logged time</div>
      </div>
      <div class="ts-sum-card">
        <div class="ts-sum-label">Daily Avg</div>
        <div class="ts-sum-val" id="ts-sum-avg">0h</div>
        <div class="ts-sum-sub">Mon – Fri</div>
      </div>
    </div>

  `; // end summary/header template

  // Build unified single table (projects + overhead perfectly aligned)
  const tsWrap = document.getElementById('tsWrap');
  if (tsWrap) {
    const overheadKey = 'oh_' + key;
    if (!tsData[overheadKey]) tsData[overheadKey] = {};
    OVERHEAD_CATS.forEach(cat => {
      if (!tsData[overheadKey][cat]) tsData[overheadKey][cat] = {0:0,1:0,2:0,3:0,4:0,5:0,6:0};
    });
    const locked = isWeekLocked(key);

    let html = '<div style="overflow-x:auto;border-radius:10px;border:1px solid var(--border)">';
    html += '<table class="ts-grid" style="min-width:820px">';

    // Single shared header row
    html += '<thead><tr>';
    html += '<th style="text-align:left">Project / Task</th>';
    days.forEach((d,di) => {
      html += '<th class="day-col' + (isToday(d)?' today':'') + '">' + fmtDay(d) + '<span class="day-num">' + d.getDate() + '</span></th>';
    });
    html += '<th style="text-align:center;border-left:1px solid var(--border)">Total</th>';
    html += '<th style="width:32px"></th></tr></thead><tbody>';

    // Project rows
    html += tableRows;

    // Project subtotal row
    html += '<tr class="ts-footer-row"><td class="ts-footer-label" style="color:var(--muted);font-size:10.5px">Project Total</td>';
    days.forEach((d,di) => {
      const total = (tsData[key]||[]).reduce((s,r)=>s+(r.hours[di]||0),0);
      html += '<td class="ts-day-total" id="proj-daytotal-' + key + '-' + di + '">' + (total>0?total.toFixed(1)+'h':'—') + '</td>';
    });
    const projGrand = (tsData[key]||[]).reduce((s,r)=>s+Object.values(r.hours).reduce((a,b)=>a+b,0),0);
    html += '<td class="ts-grand-total" id="proj-grandtotal-' + key + '" style="font-size:13px">' + (projGrand>0?projGrand.toFixed(1)+'h':'—') + '</td>';
    html += '<td style="background:var(--surface);border-top:2px solid var(--border)"></td></tr>';

    // Overhead section divider
    html += '<tr><td colspan="9" style="padding:6px 14px;background:rgba(124,92,191,0.08);border-top:2px solid rgba(124,92,191,0.25);font-size:10px;font-weight:700;letter-spacing:1.2px;text-transform:uppercase;color:var(--purple)">⬡ Overhead</td></tr>';

    // Overhead rows
    OVERHEAD_CATS.forEach(cat => {
      const ohHours = tsData[overheadKey][cat];
      const ohTotal = Object.values(ohHours).reduce((a,b)=>a+b,0);
      const escapedCat = cat.replace(/\\/g,'\\\\').replace(/'/g,"\\'");
      html += '<tr><td class="ts-row-label"><span style="font-size:13px">' + cat + '</span></td>';
      days.forEach((d,di) => {
        const val = ohHours[di] || 0;
        const ohCmtKey = 'oh_comments_' + key;
        const ohComment = (tsData[ohCmtKey] && tsData[ohCmtKey][cat] && tsData[ohCmtKey][cat][di]) || '';
        const ohHasComment = ohComment.trim().length > 0;
        const ohCellId = 'ts-oh-comment-wrap-' + key + '-' + cat.replace(/[^a-z0-9]/gi,'-') + '-' + di;
        html += '<td class="ts-cell">'+
          '<div class="ts-cell-inner' + (ohHasComment?' has-comment':'') + '" onclick="toggleTsComment(\'' + ohCellId + '\')">'+
            '<input class="ts-input ' + (val>0?'has-val':'') + '" type="number" min="0" max="24" step="0.5"' +
            ' value="' + (val>0?val:'') + '" placeholder="—"' +
            ' oninput="this.classList.toggle(\'has-val\',!!this.value);setOhHours(\'' + key + '\',\'' + escapedCat + '\',' + di + ',this.value);event.stopPropagation()"' +
            (locked ? ' disabled' : '') + ' onfocus="this.select()" onclick="event.stopPropagation()" />' +
            '<div class="ts-cell-tab"></div>'+
          '</div>'+
          '<div class="ts-comment-wrap" id="' + ohCellId + '" style="display:' + (ohHasComment?'block':'none') + '">' +
            '<textarea class="ts-comment-input" placeholder="Add a note…"' +
            (locked ? ' readonly' : '') +
            ' oninput="setOhComment(\'' + key + '\',\'' + escapedCat + '\',' + di + ',this.value);document.getElementById(\'' + ohCellId + '\').previousSibling.classList.toggle(\'has-comment\',!!this.value)">' + (ohComment||'') + '</textarea>' +
          '</div>' +
        '</td>';
      });
      const ohRowId = 'oh-rowtotal-' + key + '-' + cat.replace(/[^a-z]/gi,'');
      html += '<td class="ts-row-total" id="' + ohRowId + '">' + (ohTotal>0?ohTotal.toFixed(1)+'h':'—') + '</td>';
      html += '<td style="background:var(--surface)"></td></tr>';
    });

    // OH subtotal row
    html += '<tr class="ts-footer-row"><td class="ts-footer-label" style="color:var(--muted);font-size:10.5px">OH Total</td>';
    days.forEach((d,di) => {
      const total = OVERHEAD_CATS.reduce((s,cat)=>s+(tsData[overheadKey][cat][di]||0),0);
      html += '<td class="ts-day-total" id="oh-daytotal-' + key + '-' + di + '">' + (total>0?total.toFixed(1)+'h':'—') + '</td>';
    });
    const ohGrand = OVERHEAD_CATS.reduce((s,cat)=>s+Object.values(tsData[overheadKey][cat]).reduce((a,b)=>a+b,0),0);
    html += '<td class="ts-grand-total" id="oh-grandtotal-' + key + '" style="font-size:13px">' + (ohGrand>0?ohGrand.toFixed(1)+'h':'—') + '</td>';
    html += '<td style="background:var(--surface);border-top:2px solid var(--border)"></td></tr>';

    // Daily Total row (amber — project + overhead)
    const fullGrand = projGrand + ohGrand;
    html += '<tr class="ts-footer-row" style="background:var(--amber-glow)">';
    html += '<td class="ts-footer-label" style="color:var(--amber);border-top:2px solid var(--amber-dim)">Daily Total</td>';
    days.forEach((d,di) => {
      const projDay = (tsData[key]||[]).reduce((s,r)=>s+(r.hours[di]||0),0);
      const ohDay   = OVERHEAD_CATS.reduce((s,cat)=>s+((tsData[overheadKey][cat]||{})[di]||0),0);
      const total   = projDay + ohDay;
      html += '<td class="ts-day-total" id="ts-daytotal-' + key + '-' + di + '" style="color:var(--amber);font-weight:700;border-top:2px solid var(--amber-dim)">' + (total>0?total.toFixed(1)+'h':'—') + '</td>';
    });
    html += '<td class="ts-grand-total" id="ts-grandtotal-' + key + '" style="color:var(--amber);border-top:2px solid var(--amber-dim)">' + fullGrand.toFixed(1) + 'h</td>';
    html += '<td style="background:var(--amber-glow);border-top:2px solid var(--amber-dim)"></td></tr>';

    html += '</tbody></table></div>';

    // Status indicator — fresh lookup here so it reflects latest data
    const ws = getWeekStatusObj(key);
    let statusHTML = '';
    if (!ws || !ws.status || ws.status === 'open') {
      statusHTML = '<span style="padding:6px 12px;border-radius:6px;border:1px solid var(--border);background:var(--surface2);font-size:12px;color:var(--muted)">📝 Open</span>';
    } else if (ws.status === 'submitted') {
      statusHTML = '<span style="padding:6px 12px;border-radius:6px;border:1px solid rgba(91,156,246,.3);background:rgba(91,156,246,.08);font-size:12px;color:var(--blue)">⏳ Submitted — awaiting approval</span>';
    } else if (ws.status === 'approved') {
      statusHTML = '<span style="padding:6px 12px;border-radius:6px;border:1px solid rgba(76,175,125,.3);background:rgba(76,175,125,.08);font-size:12px;color:#4caf7d">✓ Approved & Locked</span>';
    } else if (ws.status === 'rejected') {
      statusHTML = '<span style="padding:6px 12px;border-radius:6px;border:1px solid rgba(224,92,92,.3);background:rgba(224,92,92,.08);font-size:12px;color:#e05c5c">✗ Rejected' + (ws.rejectionNote ? ': ' + ws.rejectionNote : '') + '</span>';
    }

    const saveBtn = (currentUser && !locked)
      ? '<button class="ts-add-row-btn" style="background:var(--green);margin-right:8px" onclick="saveTsNow(\'' + key + '\')">&#x1F4BE; Save</button>'
      : '';

    // Whose week is this? Submit for Approval only ever submits the signed-in
    // user's own week (or auto-approves a paper-TS report picked in the proxy
    // dropdown). On anyone else's week it used to submit the APPROVER's
    // timesheet instead, so it's replaced there by Save & Approve.
    const _proxyOther = !!(proxyEmployee && currentEmployee && proxyEmployee.id !== currentEmployee.id);
    const _paperProxy = _proxyOther && paperEmps.some(e => e.id === proxyEmployee.id);
    const _canApproveProxy = _proxyOther && !_paperProxy &&
      typeof _timesheetApproveeIds === 'function' && _timesheetApproveeIds().includes(proxyEmployee.id);

    const submitBtn = (currentUser && !locked && (!_proxyOther || _paperProxy))
      ? '<button class="ts-add-row-btn" style="background:var(--blue)" onclick="submitTimesheet()">Submit for Approval</button>'
      : '';

    const approveProxyBtn = (currentUser && !locked && _canApproveProxy)
      ? '<button class="ts-add-row-btn" style="background:var(--green)" onclick="saveAndApproveForEmployee()">&#x2713; Save &amp; Approve</button>'
      : '';

    // Managers/approvers can force-unlock any approved timesheet to correct errors
    const emp = proxyEmployee || currentEmployee;
    const canForceUnlock = isApprover && ws && ws.status === 'approved';
    const forceUnlockBtn = canForceUnlock
      ? '<button class="ts-add-row-btn" style="background:rgba(232,162,52,0.2);color:var(--amber);border:1px solid var(--amber-dim);margin-left:8px" onclick="forceUnlockTimesheet(\''+ws.id+'\')">↩ Unlock to Edit</button>'
      : '';

    const badgeId = 'ts-status-badge-' + key.replace(/[^a-z0-9]/gi,'-');
    html += '<div style="display:flex;justify-content:space-between;align-items:center;margin-top:16px;padding-bottom:40px">';
    html += '<div id="' + badgeId + '">' + statusHTML + '</div>';
    html += '<div>' + saveBtn + submitBtn + approveProxyBtn + forceUnlockBtn + '</div>';
    html += '</div>';

    tsWrap.insertAdjacentHTML('beforeend', html);
  }

  updateTsSummary(key);
}

function updateTsStatusBadge(key) {
  const ws = getWeekStatusObj(key);
  const badgeEl = document.getElementById('ts-status-badge-' + key.replace(/[^a-z0-9]/gi,'-'));
  if (!badgeEl) { renderTimesheet(); return; }
  if (!ws || !ws.status || ws.status === 'open') {
    badgeEl.innerHTML = '<span style="padding:6px 12px;border-radius:6px;border:1px solid var(--border);background:var(--surface2);font-size:12px;color:var(--muted)">📝 Open</span>';
  } else if (ws.status === 'submitted') {
    badgeEl.innerHTML = '<span style="padding:6px 12px;border-radius:6px;border:1px solid rgba(91,156,246,.3);background:rgba(91,156,246,.08);font-size:12px;color:var(--blue)">⏳ Submitted — awaiting approval</span>';
  } else if (ws.status === 'approved') {
    badgeEl.innerHTML = '<span style="padding:6px 12px;border-radius:6px;border:1px solid rgba(76,175,125,.3);background:rgba(76,175,125,.08);font-size:12px;color:#4caf7d">✓ Approved &amp; Locked</span>';
  } else if (ws.status === 'rejected') {
    badgeEl.innerHTML = '<span style="padding:6px 12px;border-radius:6px;border:1px solid rgba(224,92,92,.3);background:rgba(224,92,92,.08);font-size:12px;color:#e05c5c">✗ Rejected' + (ws.rejectionNote ? ': ' + ws.rejectionNote : '') + '</span>';
  }
}



// ===== AUTH FUNCTIONS =====
// ===== AUTH FUNCTIONS =====

// ============================================================================
// CLOUDFLARE ACCESS IDENTITY CHECK
// ============================================================================
// Cloudflare Access authenticates the *browser* at the network edge (Gmail +
// an emailed one-time code) before it can reach NUWorkspace at all. That is a
// completely separate layer from the app's own Supabase login session, which
// is just a cookie sitting in the browser (see nulabs-session-storage.js —
// scoped to all of .nulabs.com, 30-day lifetime, by design, so SSO carries
// over to NUForce). Access has no way to know that; it only checks "is this
// browser allowed in," never "does the app-level session belong to this
// person." On a shared machine, a previous person's still-valid session
// cookie silently rides along with whoever clears Access next.
//
// This surfaced 2026-08-27: Robert Hoff cleared Cloudflare Access on the lab
// PC and was dropped straight into Kevin K's still-open NUWorkspace session
// from earlier that day — nothing had ever challenged that stale cookie.
//
// Fix: when startup() finds an existing Supabase session, cross-check it
// against the identity Cloudflare Access asserts for *this* browser via the
// standard /cdn-cgi/access/get-identity endpoint (available for free on any
// origin sitting behind Access — no team-domain config needed on our side).
// If they don't match, the stored session belongs to someone else — sign it
// out and fall through to the normal login screen instead of silently
// continuing as the wrong person.
//
// Fails OPEN by design: if the endpoint 404s/errors (local dev, an origin not
// actually behind Access, a transient network hiccup) this returns null and
// startup() proceeds exactly as it did before this check existed. We only
// ever act on a POSITIVE mismatch — never on "couldn't tell" — so this can't
// lock out a normal login just because the Access check itself misbehaves.
async function getCloudflareAccessEmail() {
  try {
    const res = await fetch('/cdn-cgi/access/get-identity', { credentials: 'include' });
    if (!res.ok) return null;
    const data = await res.json();
    return (data && data.email) ? String(data.email).toLowerCase() : null;
  } catch (e) {
    console.warn('[CF Access] Identity check unavailable (failing open):', e);
    return null;
  }
}

// Returns true if `session` is safe to continue with. Returns false if it
// found a mismatch and force-signed the session out — caller should then
// treat this exactly like the "no session" path (show the login screen).
async function verifySessionMatchesCfAccess(session) {
  if (!session?.user?.email) return true; // nothing to compare against
  const cfEmail = await getCloudflareAccessEmail();
  if (!cfEmail) return true; // couldn't verify — fail open, don't block login
  const sessionEmail = session.user.email.toLowerCase();
  if (cfEmail === sessionEmail) return true;

  console.warn('[CF Access] Stored NUWorkspace session (' + sessionEmail + ') does not ' +
    'match the Cloudflare Access identity for this browser (' + cfEmail + '). Forcing sign-out.');
  // Audit trail — same table doLogin() already writes to (CMMC AU.L2-3.3.1).
  try {
    await sb.from('activity_log').insert({
      employee_id: null, employee_name: cfEmail,
      record_type: 'auth', record_id: null,
      record_label: cfEmail, field_changed: 'session_identity_mismatch',
      old_value: sessionEmail, new_value: cfEmail,
    });
  } catch (_) {}
  await sb.auth.signOut().catch(() => {});
  if (typeof toast === 'function') {
    toast('🔒 Signed out — this browser had a different user\'s session');
  }
  return false;
}

async function doLogin() {
  const btn = document.getElementById('loginBtn');
  if (btn.disabled) return; // prevent double-submission from rapid Enter presses
  btn.disabled = true; btn.textContent = 'Signing in…';
  const email = document.getElementById('loginEmail').value.trim();
  const pass  = document.getElementById('loginPassword').value;
  const err   = document.getElementById('loginError');
  if (!email || !pass) { err.textContent = 'Please enter email and password.'; btn.disabled = false; btn.textContent = 'Sign In'; return; }
  err.textContent = '';

  const { data, error } = await sb.auth.signInWithPassword({ email, password: pass });
  if (error) {
    err.textContent = error.message || 'Invalid email or password.';
    btn.disabled = false; btn.textContent = 'Sign In';
    return;
  }

  // Audit: record each successful login (CMMC AU.L2-3.3.1 — audit user access).
  try {
    await sb.from('activity_log').insert({
      employee_id: null, employee_name: email,
      record_type: 'auth', record_id: null,
      record_label: email, field_changed: 'login',
      old_value: null, new_value: null,
    });
  } catch (_) {}

  // Load app data BEFORE afterLogin runs, so currentEmployee matching has a
  // populated employees[] to look up against. Without this, email/password
  // logins land in a broken "User" state with currentEmployee=null, which
  // silently breaks every can()-gated permission check across the app
  // (add_projects, edit_tasks, view_setup, etc. all return false).
  // Mirrors the same pattern startup() uses on the SSO path.
  try {
    await loadAllData();
  } catch (loadErr) {
    console.error('[doLogin] loadAllData failed:', loadErr);
    err.textContent = 'Signed in, but data load failed. Please refresh the page.';
    btn.disabled = false; btn.textContent = 'Sign In';
    return;
  }

  await afterLogin(data.user);
  if (typeof initRouter === 'function') initRouter();
}

function applyPermissions() {
  if (!currentEmployee) return;
  const manager = isManager() || can('view_setup');

  // Dashboard nav
  const navDash = document.getElementById('navDashboard');
  if (navDash) navDash.style.display = can('view_dashboard') ? 'flex' : 'none';

  // Report pages — each has its own capability (see CAPABILITY_DEFS in admin.js)
  const rptCaps = {
    navRptInProgress: 'view_rpt_inprogress', navRptStale: 'view_rpt_stale',
    navRptRevenue: 'view_rpt_revenue', navRptBilling: 'view_billing',
    navRptEmpHours: 'view_rpt_emphours', navRptTimesheets: 'view_rpt_timesheets',
    navRptClosedJobs: 'view_rpt_closedjobs', navCashFlow: 'view_cash_flow',
    navBookings: 'view_rpt_bookings', navSalesCat: 'view_rpt_salescat',
  };
  Object.entries(rptCaps).forEach(([id, cap]) => {
    const el = document.getElementById(id);
    if (el) el.style.display = can(cap) ? 'flex' : 'none';
  });
  // Setup gear menu — same gates as the tiles on the Setup page (admin.js)
  const gearCaps = {
    navGearPermissions:   can('manage_permissions'),
    navGearSchedSettings: can('manage_permissions'),
    navGearCompanyHolidays: !!(currentEmployee && (currentEmployee.isOwner || can('edit_holidays') || can('approve_holidays'))),
    navGearTemplates:     can('manage_templates'),
    navGearAuditLog:      can('view_audit_log'),
    navGearMergeClients:  can('manage_employees') || isManager(),
    navGearCompanyDocs:   isManager(),
    navGearXero:          can('manage_xero'),
  };
  Object.entries(gearCaps).forEach(([id, ok]) => {
    const el = document.getElementById(id);
    if (el) el.style.display = ok ? 'flex' : 'none';
  });
  // Employees (HR) — same gate as the Setup tile it replaced
  const navEmps = document.getElementById('navEmployees');
  if (navEmps) navEmps.style.display = can('manage_employees') ? 'flex' : 'none';
  const navClosing = document.getElementById('navClosingReport');
  if (navClosing) navClosing.style.display = can('view_closing_report') ? 'flex' : 'none';
  const navSurveys = document.getElementById('navCustomerSurveys');
  if (navSurveys) navSurveys.style.display = can('view_surveys') ? 'flex' : 'none';
  const navCmmc = document.getElementById('navCompliance');
  if (navCmmc) navCmmc.style.display = can('view_cmmc') ? 'flex' : 'none';

  // Setup nav — show if user has any admin capability
  const hasAnySetup = can('view_setup') || can('view_audit_log') || can('manage_employees') || can('manage_permissions') || can('edit_holidays') || can('approve_holidays');
  const navSetup = document.getElementById('navSetup');
  if (navSetup) navSetup.style.display = hasAnySetup ? 'flex' : 'none';
  // Audit log nav (no longer in sidebar, but keep for compat)
  const navAudit = document.getElementById('navAuditLog');
  if (navAudit) navAudit.style.display = 'none'; // always hidden, accessed via Setup

  // Activity tab on project page (managers only)
  const actTab = document.getElementById('projActivityTab');
  if (actTab) actTab.style.display = can('view_audit_log') ? '' : 'none';

  // Add Project buttons
  const ap1 = document.getElementById('addProjBtn1');
  const ap2 = document.getElementById('addProjBtn2');
  if (ap1) ap1.style.display = can('add_projects') ? '' : 'none';
  if (ap2) ap2.style.display = can('add_projects') ? '' : 'none';

  // Add Task button (standalone)
  const at1 = document.getElementById('addTaskBtn1');
  if (at1) at1.style.display = can('add_tasks') ? '' : 'none';

  // Project table row actions (delete/edit) - hide for non-managers
  document.querySelectorAll('.proj-row-actions').forEach(el => {
    el.style.display = can('add_projects') ? '' : 'none';
  });

  // Task row action buttons
  document.querySelectorAll('.itt-actions').forEach(el => {
    el.style.display = can('add_tasks') ? '' : 'none';
  });

  // Scheduler nav — hide entirely if view_schedule is off
  const navSched = document.getElementById('navScheduler');
  if (navSched) navSched.style.display = can('view_schedule') ? '' : 'none';

  // Expose edit flag so scheduler.js can read it
  window.schedCanEdit = can('edit_schedule');

  // Project sub-tabs — hide restricted tabs from the tab bar
  const projTabCaps = {
    'sub-hours':    'view_hours',
    'sub-expenses': 'view_expenses',
    'sub-invoicing':'view_invoicing',
    'sub-shipping': 'view_proj_shipping',
  };
  Object.entries(projTabCaps).forEach(([sub, cap]) => {
    const tab = document.querySelector(`.proj-tab[data-sub="${sub}"]`);
    if (tab) tab.style.display = can(cap) ? '' : 'none';
  });

  // Reports tabs — Billing Queue, Timesheets, Employees restricted to Owner/Manager
  const restrictedReportTabs = ['tab-billing', 'tab-timesheets', 'tab-employees'];
  restrictedReportTabs.forEach(tabId => {
    const tab = document.querySelector(`.reports-tab[data-tab="${tabId}"]`);
    if (tab) tab.style.display = can('view_billing') ? '' : 'none';
  });

  // Clients nav
  const navClients = document.getElementById('navClients');
  if (navClients) navClients.style.display = can('view_clients') ? 'flex' : 'none';

  // Quotes (Vibrato) nav
  const navQuotes = document.getElementById('navQuotes');
  if (navQuotes) navQuotes.style.display = can('view_quotes') ? 'flex' : 'none';

  // NUForce launcher — gated by the access_nuforce capability
  const navNuforce = document.getElementById('navNuforce');
  if (navNuforce) navNuforce.style.display = can('access_nuforce') ? 'flex' : 'none';

  // EMI Layout Audit (Jordan's EMI layout, view-only in Workspace) — view_emi_audit
  const navEmiAudit = document.getElementById('navEmiAudit');
  if (navEmiAudit) navEmiAudit.style.display = can('view_emi_audit') ? 'flex' : 'none';

  // Quote Workup (Customer Request Review) — gated by the access_crr capability
  const navCrr = document.getElementById('navCrr');
  if (navCrr) navCrr.style.display = can('access_crr') ? 'flex' : 'none';

  // LOA (List of Apparatus) — gated by the view_loa capability
  const navLoa = document.getElementById('navLoa');
  if (navLoa) navLoa.style.display = can('view_loa') ? 'flex' : 'none';

  // Receivables — view_receivables looks, record_payments receives money
  const navRecv = document.getElementById('navReceivables');
  if (navRecv) navRecv.style.display = (can('view_receivables') || can('record_payments')) ? 'flex' : 'none';

  // Vendors — gated by the view_vendors capability
  const navVendors = document.getElementById('navVendors');
  if (navVendors) navVendors.style.display = can('view_vendors') ? 'flex' : 'none';

  // Purchasing (Batch 4): My Purchase Requests follows the employee card's
  // "Can make purchase requests"; Accounting → Purchases needs View All
  // Purchases or Bill & Close POs.
  const navMyPur = document.getElementById('navMyPurchases');
  if (navMyPur) navMyPur.style.display = (currentEmployee && currentEmployee.canPurchase !== false) ? 'flex' : 'none';
  const navPur = document.getElementById('navPurchases');
  if (navPur) navPur.style.display = (can('view_purchases') || can('bill_purchases') || can('inspect_purchases')) ? 'flex' : 'none';
  if (typeof refreshMyPurchasesBadge === 'function') { try { refreshMyPurchasesBadge(); } catch (e) {} }

  applySchedAccessToNav();

  // Initialize the Customer Surveys eligible-count badge. Function in
  // surveys.js bails fast if the user lacks view_surveys, so this is safe
  // to call unconditionally.
  if (typeof refreshSurveysBadge === 'function') refreshSurveysBadge();

  // EMI Quote WU open-count badge (drafts awaiting work). Safe to call
  // unconditionally; crr.js no-ops if Supabase isn't ready yet.
  if (typeof refreshCrrBadge === 'function') refreshCrrBadge();

  // After every individual nav-item has had its visibility set, collapse
  // any sections (and the Vibrato brand) whose contents are entirely hidden.
  _autoCollapseNavSections();
}

function applySchedAccessToNav() {
  // Legacy per-employee access check (schedSettings.access map)
  // Now also gated by the role-based view_schedule capability above
  if (!window.loadSchedSettings) return;
  window.loadSchedSettings();
  const navItem = document.getElementById('navScheduler');
  if (!navItem) return;
  const emp = typeof currentEmployee !== 'undefined' ? currentEmployee : null;
  // Hide if either the capability is off OR the legacy per-emp access is off
  if (!can('view_schedule') || (emp && !window.empHasSchedAccess(emp.id))) {
    navItem.style.display = 'none';
  } else {
    navItem.style.display = '';
  }
}

// ============================================================================
// VIEW-AS (admin impersonation, view-only)
// ============================================================================
// Lets a permitted admin step into another employee's perspective WITHOUT
// disclosing or rotating that employee's password / MFA factor. The session
// remains authenticated as the real admin (currentUser unchanged); only
// currentEmployee is swapped so all UI permission gates and data scopes
// reflect the target employee. All Supabase writes are blocked while in
// View-As mode by an interceptor on sb.from(), so impersonation is read-only
// even if a write codepath is missed by the UI.
//
// Allow-list — start narrow. Expand later by editing this email list.
const VIEW_AS_ALLOWED_EMAILS = ['rmcadoo@nulabs.com'];

function isImpersonating() { return viewAsEmployee !== null; }

function canViewAs() {
  const email = (realEmployee?.email || currentUser?.email || '').toLowerCase();
  return !!email && VIEW_AS_ALLOWED_EMAILS.includes(email);
}

function _recomputeIsApprover() {
  isApprover = currentEmployee
    ? (currentEmployee.role === 'approver' || currentEmployee.role === 'manager' ||
       currentEmployee.isApprover === true || currentEmployee.isApprover === 1)
    : false;
}

// Apply identity-dependent nav visibility. Run after every identity change
// (login, View-As enter, View-As exit) so sidebar items match currentEmployee.
function _applyIdentityNav() {
  const navApp = document.getElementById('navApprovals');
  if (navApp) navApp.style.display = (isApprover || (typeof isManager === 'function' && isManager()) || (typeof can === 'function' && (can('approve_purchases') || can('hr_review_time_off')))) ? 'flex' : 'none';
  const navTs = document.getElementById('navTimesheetItem');
  if (navTs) navTs.style.display = (currentEmployee && currentEmployee.isOwner) ? 'none' : 'flex';

  // Issue Tracker — gate on currentEmployee.email (not currentUser.email) so
  // that View-As mode correctly hides it: when Russ views as Kevin, currentUser
  // remains Russ but currentEmployee switches to Kevin, and Kevin should not
  // see admin-only items. feedback.js's updateIssueBadge() still runs on its
  // own load path; this is the authoritative gate for identity changes.
  const navIssueTracker = document.getElementById('navIssueTracker');
  if (navIssueTracker) {
    const eEmail = (currentEmployee && currentEmployee.email || '').toLowerCase();
    navIssueTracker.style.display = (eEmail === 'rmcadoo@nulabs.com') ? 'flex' : 'none';
  }

  // My Tasks — personal queue; visible whenever the current identity has at
  // least one open task assigned. Gated here (rather than in applyPermissions)
  // so it follows currentEmployee through View-As enter/exit like the other
  // identity-dependent items, instead of relying on mytasks.js's own timer.
  const navMyTasks = document.getElementById('navMyTasks');
  if (navMyTasks) {
    const n = (typeof myTasksCount === 'function') ? myTasksCount() : 0;
    navMyTasks.style.display = n > 0 ? '' : 'none';
  }

  // My Team — supervisor surface; visible when the current identity holds the
  // supervise_team capability AND is the Supervisor/Approver of at least one active
  // employee. Gated here (like My Tasks) so it follows currentEmployee through View-As.
  const navMyTeam = document.getElementById('navMyTeam');
  if (navMyTeam) {
    const canSup = (typeof can === 'function') && can('supervise_team');
    const hasReports = Array.isArray(employees) && currentEmployee &&
      employees.some(e => e.isActive !== false && e.approverId && e.approverId === currentEmployee.id);
    navMyTeam.style.display = (canSup && hasReports) ? '' : 'none';
  }

  // After identity-dependent items are set, collapse any sections that no
  // longer have visible children (and hide the Vibrato brand if Quotes is off).
  if (typeof _autoCollapseNavSections === 'function') _autoCollapseNavSections();
}

// Hide orphan section labels (REPORTS, COMPLIANCE, SETUP) and the Vibrato
// brand image when the items they group are all hidden. Runs at the tail end
// of applyPermissions() and _applyIdentityNav() so it sees the final state
// of every nav-item's display. Idempotent — safe to call multiple times.
function _autoCollapseNavSections() {
  // 1) NUForce brand header — show if Quotes, the NUForce launcher, OR the
  //    Quote Workup tool is visible (a user may have one without the others).
  const navQuotes     = document.getElementById('navQuotes');
  const navNuforce    = document.getElementById('navNuforce');
  const navCrr        = document.getElementById('navCrr');
  const vibratoBrand  = document.getElementById('vibratoBrand');
  if (vibratoBrand) {
    const quotesVisible  = navQuotes  && navQuotes.style.display  !== 'none';
    const nuforceVisible = navNuforce && navNuforce.style.display !== 'none';
    const crrVisible     = navCrr     && navCrr.style.display     !== 'none';
    vibratoBrand.style.display = (quotesVisible || nuforceVisible || crrVisible) ? '' : 'none';
  }

  // 2) Each sidebar .nav-section — hide the whole section AND its preceding
  //    .brand-block header (REPORTS, COMPLIANCE, SETUP, etc) when every
  //    .nav-item inside is display:none. Brand-block lives OUTSIDE the
  //    section as a previous sibling after the wordmark refactor.
  document.querySelectorAll('.sidebar .nav-section').forEach(section => {
    const items = section.querySelectorAll('.nav-item');
    if (items.length === 0) return; // no nav-items to gate on; leave alone
    const anyVisible = Array.from(items).some(item => item.style.display !== 'none');
    section.style.display = anyVisible ? '' : 'none';
    const prevBrand = section.previousElementSibling;
    if (prevBrand && prevBrand.classList.contains('brand-block')) {
      prevBrand.style.display = anyVisible ? '' : 'none';
    }
  });
}

function startViewAs(empId) {
  if (!canViewAs()) { toast('⚠ View-As is not enabled for your account'); return; }
  if (isImpersonating()) { toast('⚠ Already in View-As — exit first'); return; }
  const target = employees.find(e => e.id === empId);
  if (!target) { toast('⚠ Employee not found'); return; }
  if (realEmployee && target.id === realEmployee.id) { toast('⚠ That is already you'); return; }

  viewAsEmployee = target;
  currentEmployee = target;
  _recomputeIsApprover();

  console.log('[ViewAs] START', { actor: realEmployee?.name, target: target.name, ts: new Date().toISOString() });

  _showViewAsBanner();
  if (typeof applyPermissions === 'function') applyPermissions();
  _applyIdentityNav();

  // Refresh user-scoped surfaces so the UI reflects the target's view
  if (typeof updateApprovalsBadge === 'function') updateApprovalsBadge();
  if (typeof loadNotifs === 'function') loadNotifs();
  if (typeof dmReinitForCurrentUser === 'function') dmReinitForCurrentUser();

  // Update the sidebar user badge to reflect the impersonated identity
  const av = document.getElementById('userBadgeAv');
  const nm = document.getElementById('userBadgeName');
  const rl = document.getElementById('userBadgeRole');
  if (av) { av.textContent = target.initials; av.style.background = target.color; }
  if (nm) nm.textContent = target.name.split(' ')[0];
  if (rl) rl.textContent = isApprover ? 'Approver (View)' : 'Employee (View)';

  // Land on Home so we always start from a panel the target is allowed to see
  if (typeof openHomePanel === 'function') openHomePanel(document.getElementById('navHome'));

  toast('👁 Now viewing as ' + target.name);
}

function exitViewAs() {
  if (!isImpersonating()) return;
  const wasName = viewAsEmployee.name;

  console.log('[ViewAs] END', { actor: realEmployee?.name, target: wasName, ts: new Date().toISOString() });

  viewAsEmployee = null;
  currentEmployee = realEmployee;
  _recomputeIsApprover();

  _hideViewAsBanner();
  if (typeof applyPermissions === 'function') applyPermissions();
  _applyIdentityNav();
  if (typeof updateApprovalsBadge === 'function') updateApprovalsBadge();
  if (typeof loadNotifs === 'function') loadNotifs();
  if (typeof dmReinitForCurrentUser === 'function') dmReinitForCurrentUser();

  // Restore real-user sidebar badge
  const av = document.getElementById('userBadgeAv');
  const nm = document.getElementById('userBadgeName');
  const rl = document.getElementById('userBadgeRole');
  if (realEmployee) {
    if (av) { av.textContent = realEmployee.initials; av.style.background = realEmployee.color; }
    if (nm) nm.textContent = realEmployee.name.split(' ')[0];
    if (rl) rl.textContent = isApprover ? 'Approver' : 'Employee';
  }

  if (typeof openHomePanel === 'function') openHomePanel(document.getElementById('navHome'));
  toast('✓ Exited View-As (' + wasName + ')');
}

function _showViewAsBanner() {
  let banner = document.getElementById('viewAsBanner');
  if (!banner) {
    banner = document.createElement('div');
    banner.id = 'viewAsBanner';
    banner.style.cssText = [
      'position:fixed','top:0','left:0','right:0','z-index:10000',
      'background:linear-gradient(90deg,#e8a234,#d4881f)','color:#1a1207',
      'padding:6px 16px','font-size:13px','font-weight:700',
      'display:flex','align-items:center','justify-content:center','gap:14px',
      'box-shadow:0 2px 8px rgba(0,0,0,.4)','height:34px','box-sizing:border-box',
      'font-family:system-ui,-apple-system,sans-serif'
    ].join(';');
    document.body.appendChild(banner);
  }
  banner.innerHTML =
    '<span>👁 VIEW-ONLY — Viewing as <span style="text-decoration:underline">' +
    (viewAsEmployee?.name || '?') + '</span> · acting as ' +
    (realEmployee?.name || 'admin') + '</span>' +
    '<button onclick="exitViewAs()" style="background:#1a1207;color:#e8a234;border:none;border-radius:5px;padding:4px 12px;font-size:11px;font-weight:700;cursor:pointer">✕ Exit View</button>';
  banner.style.display = 'flex';
  const shell = document.getElementById('appShell');
  if (shell) { shell.style.marginTop = '34px'; shell.style.height = 'calc(100% - 34px)'; }
}

function _hideViewAsBanner() {
  const banner = document.getElementById('viewAsBanner');
  if (banner) banner.style.display = 'none';
  const shell = document.getElementById('appShell');
  if (shell) { shell.style.marginTop = ''; shell.style.height = ''; }
}

// Backstop: wrap sb.from() so insert/update/delete/upsert are no-ops while
// impersonating. Returns a chainable thenable that always resolves to a
// view_as_readonly error so callers that await the result do not crash.
function _installViewAsWriteGuard() {
  if (!sb || sb._viewAsGuardInstalled) return;
  sb._viewAsGuardInstalled = true;
  const origFrom = sb.from.bind(sb);
  sb.from = function(table) {
    const builder = origFrom(table);
    ['insert', 'update', 'delete', 'upsert'].forEach(method => {
      const orig = builder[method];
      if (typeof orig !== 'function') return;
      builder[method] = function(...args) {
        if (isImpersonating()) {
          console.warn('[ViewAs] Blocked ' + method + ' on ' + table);
          if (typeof toast === 'function') toast('🔒 Read-only — exit View-As to make changes');
          return _makeBlockedChain();
        }
        return orig.apply(builder, args);
      };
    });
    return builder;
  };
}

function _makeBlockedChain() {
  const blocked = { data: null, error: { message: 'Read-only while in View-As mode', code: 'view_as_readonly' } };
  const handler = {
    get(_t, prop) {
      if (prop === 'then')    return (resolve) => resolve(blocked);
      if (prop === 'catch')   return () => _makeBlockedChain();
      if (prop === 'finally') return (cb) => { try { cb && cb(); } catch(e){} return _makeBlockedChain(); };
      // Any other chained method (.select, .eq, .single, .order, etc.) returns the chain
      return () => _makeBlockedChain();
    }
  };
  return new Proxy({}, handler);
}

async function afterLogin(user) {
  proxyEmployee = null; // always clear proxy on any login
  tsWeekOffset = 0;     // reset to current week
  currentUser = user;
  // Match to employee record by email
  currentEmployee = employees.find(e => e.email && e.email.toLowerCase() === user.email.toLowerCase()) || null;
  // Track the real authenticated employee separately from currentEmployee so
  // View-As can swap currentEmployee without losing the actor identity.
  realEmployee = currentEmployee;
  viewAsEmployee = null;
  // Install Supabase write guard once — it is a no-op until isImpersonating()
  // becomes true, so it is always safe to install at login.
  if (typeof _installViewAsWriteGuard === 'function') _installViewAsWriteGuard();
  isApprover = currentEmployee ? (currentEmployee.role === 'approver' || currentEmployee.role === 'manager' || currentEmployee.isApprover === true || currentEmployee.isApprover === 1) : false;

  // Update sidebar badge
  const badge = document.getElementById('sidebarUserBadge');
  const av    = document.getElementById('userBadgeAv');
  const name  = document.getElementById('userBadgeName');
  const role  = document.getElementById('userBadgeRole');
  if (badge) badge.style.display = 'block';
  if (currentEmployee) {
    if (av)   { av.textContent = currentEmployee.initials; av.style.background = currentEmployee.color; }
    if (name) name.textContent = currentEmployee.name.split(" ")[0];
    if (role) role.textContent = isApprover ? 'Approver' : 'Employee';
  } else {
    if (av)   { av.textContent = user.email[0].toUpperCase(); }
    if (name) name.textContent = user.email.split("@")[0];
    if (role) role.textContent = 'User';
  }

  // Apply identity-dependent nav visibility (Approvals shown for approvers,
  // Timesheet hidden for owners). Centralized so View-As reuses the same logic.
  _applyIdentityNav();

  // Apply permission-based UI
  applyPermissions();

  // Phase 7: SSO return-to. If another nulabs.com app (e.g. NUForce) bounced
  // an unauthenticated user here with ?return_to=, send them back now that
  // they're logged in. Open-redirect guard: only https://*.nulabs.com hosts
  // are honored — a parsed hostname check, not a string prefix (so tricks like
  // nuforce.nulabs.com.evil.com are correctly rejected).
  try {
    const returnTo = new URLSearchParams(window.location.search).get('return_to');
    if (returnTo) {
      const u = new URL(returnTo);
      if (u.protocol === 'https:' &&
          (u.hostname === 'nulabs.com' || u.hostname.endsWith('.nulabs.com'))) {
        window.location.replace(returnTo);
        return; // navigating away — skip the rest of app boot
      }
    }
  } catch (_) { /* malformed return_to — ignore and continue normal login */ }

  // Hide login, show app
  document.getElementById('loginScreen').style.display = 'none';
  document.getElementById('appShell').style.display = 'flex';

  // Load timesheet statuses
  await loadTsStatuses();
  bootApp();
  updateApprovalsBadge();
  setupRealtime();
  // Re-arm the once-per-session 45-day prune of read notifications. Lives in
  // chatter.js but the flag has to reset per login session.
  if (typeof _notifsPruned !== 'undefined') _notifsPruned = false;
  // Fetch unread chatter_notifs so the bell badge reflects state on login,
  // not just after the user clicks the bell. The realtime subscription only
  // catches NEW inserts; existing unread notifs need this initial fetch.
  if (typeof loadNotifs === 'function') loadNotifs();
  // Boot DM module — bubble appears once conversations load
  if (typeof dmInit === 'function') dmInit();
}

async function doLogout() {
  // Flush any pending debounced autosaves before signing out
  if (typeof _tsAutoSaveTimers !== 'undefined') {
    const pendingKeys = Object.keys(_tsAutoSaveTimers);
    if (pendingKeys.length > 0) {
      for (const key of pendingKeys) {
        clearTimeout(_tsAutoSaveTimers[key]);
        delete _tsAutoSaveTimers[key];
        if (typeof saveTsWeekToSupabase === 'function' && !isWeekLocked(key)) {
          await saveTsWeekToSupabase(key);
        }
      }
    }
  }
  await sb.auth.signOut();
  window._realtimeActive = false; // allow re-subscription on next login
  currentUser = null; currentEmployee = null; isApprover = false; proxyEmployee = null; tsWeekOffset = 0;
  realEmployee = null; viewAsEmployee = null;
  if (typeof _hideViewAsBanner === 'function') _hideViewAsBanner();
  document.getElementById('appShell').style.display = 'none';
  document.getElementById('sidebarUserBadge').style.display = 'none';
  document.getElementById('loginScreen').style.display = 'flex';
  document.getElementById('loginEmail').value = '';
  document.getElementById('loginPassword').value = '';
  document.getElementById('loginError').textContent = '';
  document.getElementById('loginBtn').disabled = false;
  document.getElementById('loginBtn').textContent = 'Sign In';
}

// ===== SUPABASE PATCHES =====
// Patch timesheet hour changes to persist
const _origSetTsHours = typeof setTsHours !== "undefined" ? setTsHours : ()=>{};
window.setTsHours = async function(key, rowIdx, dayIdx, val) {
  _origSetTsHours(key, rowIdx, dayIdx, val);
  const row = tsData[key]?.[rowIdx];
  if (!row) return;
  // The key is empId|weekDate — extract both from it directly
  // This is the ONLY safe way: never trust global proxy state for saves
  const keyParts = key.includes('|') ? key.split('|') : [null, key];
  const weekStart = keyParts[1];
  const empIdFromKey = keyParts[0];
  const emp = (empIdFromKey && empIdFromKey !== '__me__')
    ? (employees.find(e => e.id === empIdFromKey) || currentEmployee)
    : currentEmployee;
  // If row already exists in DB, update it directly (fast path)
  if (row._id) {
    await sb.from('timesheet_entries')
      .update({
        hours_json: JSON.stringify(row.hours),
        notes_json: JSON.stringify(row.comments || {}),
      })
      .eq('id', row._id);
  } else {
    // New row not yet in DB — debounce a full save so it persists on refresh
    _tsDebounceAutosave(key);
  }
};
