
// ===== SALES CATEGORY SCHEDULER / GANTT =====
// ===== SALES CATEGORY SCHEDULER / GANTT =====================
// ============================================================
(function() {

// ---- Sales categories (Y-axis assets) ----
// Named asset rows — rowId unique, cat drives color
const SCHED_ROWS = [
  { rowId: '11',            cat: '11', label: '11 – Acoustic Noise' },
  { rowId: '12',            cat: '12', label: '12 – Noise Emission' },
  { rowId: '51_emi_room',   cat: '51', label: '51 – EMI Room' },
  { rowId: '51_emi_elec',   cat: '51', label: '51 – EMI Electrical' },
  { rowId: '52_ling_vib',   cat: '52', label: '52 – Ling Vib' },
  { rowId: '52_ud_vib',     cat: '52', label: '52 – UD Vib' },
  { rowId: '53_10x10',      cat: '53', label: '53 – 10 x 10' },
  { rowId: '53_centrifuge', cat: '53', label: '53 – Centrifuge' },
  { rowId: '53_sexton',     cat: '53', label: '53 – Sexton 4 x 4' },
  { rowId: '53_tenney3',    cat: '53', label: '53 – Tenney 3 x 3' },
  { rowId: '53_tenney4',    cat: '53', label: '53 – Tenney 4 x 4' },
  { rowId: '53_tenneyjr',   cat: '53', label: '53 – Tenney Jr. 145' },
  { rowId: '55',            cat: '55', label: '55 – Salt Fog' },
  { rowId: '56',            cat: '56', label: '56 – Altitude 6 x 6' },
  { rowId: '58',            cat: '58', label: '58 – Wind & Rain' },
  { rowId: '59_monteray',   cat: '59', label: '59 – Monteray Shock' },
  { rowId: '59_pressure',   cat: '59', label: '59 – Pressure Vessel' },
  { rowId: '59_misc',       cat: '59', label: '59 – Misc.' },
  { rowId: '91',            cat: '91', label: '91 – MW Shock' },
  { rowId: '92',            cat: '92', label: '92 – LW Shock' },
  { rowId: '93',            cat: '93', label: '93 – Inclination' },
  { rowId: '94',            cat: '94', label: '94 – LAB 5000' },
  { rowId: '96',            cat: '96', label: '96 – Teardown' },
];
// Helper: get cat from rowId (for color lookup & backward compat)
function rowCat(rowId) {
  const r = SCHED_ROWS.find(r => r.rowId === rowId);
  if (r) return r.cat;
  // Legacy: if rowId is just a plain cat number, return it
  return rowId;
}
function rowLabel(rowId) {
  const r = SCHED_ROWS.find(r => r.rowId === rowId);
  return r ? r.label : ('Cat ' + rowId);
}

const CAT_COLORS = {
  '11':'#3a7fd4','12':'#2e9e62','13':'#c07a1a','33':'#7c5cbf',
  '41':'#d04040','42':'#2baacc','43':'#c45c9b','44':'#5a8c4a',
  '51':'#c4874a','52':'#4a7cba','53':'#a0522d','54':'#20b2aa',
  '55':'#8b6914','56':'#6a5acd','57':'#2e8b57','58':'#cd5c5c',
  '59':'#4682b4','67':'#9acd32','91':'#ff7f50','92':'#da70d6',
  '93':'#40e0d0','94':'#f4a460','95':'#708090','96':'#bc8f8f',
  '98':'#66cdaa','99':'#b8860b'
};
function getCatColor(cat) { return CAT_COLORS[cat] || '#888'; }

// ---- Scheduler settings (colors + access) ──────────────────
// (SCHED_SETTINGS_KEY / 'nuws_sched_settings_v1' removed along with its
// one-time drain migration in loadSchedSettings(). Settings live in the
// scheduler_settings table now.)
//
// The three keys below are NOT migrations and stay put — they are deliberately
// per-browser UI preferences that are not meant to sync between machines:
// which employees are hidden, which rooms are hidden, and custom row heights.
const SCHED_EMP_VIS_KEY  = 'nuws_sched_emp_vis_v1';
const SCHED_ROOM_VIS_KEY = 'nuws_sched_room_vis_v1';
const SCHED_ROW_H_KEY    = 'nuws_sched_row_h_v1';
let schedSettings = null;
let schedEmpVisibility  = null; // null = all visible, Set of empIds shown
let schedRoomVisibility = null; // null = all visible, Set of rowIds shown
let schedRowMinHeights  = {};   // rowId -> custom minimum px height

async function loadSchedSettings() {
  try {
    const { data, error } = await sb.from('scheduler_settings').select('settings').eq('id', 'main').single();
    if (error) throw error;
    schedSettings = data.settings || {};
    if (!schedSettings.colors) schedSettings.colors = {};
    if (!schedSettings.access) schedSettings.access = {};
  } catch(e) {
    console.error('loadSchedSettings failed:', e);
    schedSettings = { colors: {}, access: {} };
  }
}

function loadSchedEmpVisibility() {
  try {
    const raw = localStorage.getItem(SCHED_EMP_VIS_KEY);
    if (raw) { const arr = JSON.parse(raw); schedEmpVisibility = new Set(arr); }
    else { schedEmpVisibility = null; }
  } catch(e) { schedEmpVisibility = null; }
}
function saveSchedEmpVisibility() {
  if (schedEmpVisibility === null) localStorage.removeItem(SCHED_EMP_VIS_KEY);
  else localStorage.setItem(SCHED_EMP_VIS_KEY, JSON.stringify([...schedEmpVisibility]));
}
function isEmpVisible(empId) {
  if (!empId) return true; // room blocks always visible
  return schedEmpVisibility === null || schedEmpVisibility.has(empId);
}

function loadSchedRoomVisibility() {
  try {
    const raw = localStorage.getItem(SCHED_ROOM_VIS_KEY);
    schedRoomVisibility = raw ? new Set(JSON.parse(raw)) : null;
  } catch(e) { schedRoomVisibility = null; }
}
function saveSchedRoomVisibility() {
  if (schedRoomVisibility === null) localStorage.removeItem(SCHED_ROOM_VIS_KEY);
  else localStorage.setItem(SCHED_ROOM_VIS_KEY, JSON.stringify([...schedRoomVisibility]));
}
function isRoomVisible(rowId) {
  return schedRoomVisibility === null || schedRoomVisibility.has(rowId);
}

function loadSchedRowHeights() {
  try {
    const raw = localStorage.getItem(SCHED_ROW_H_KEY);
    schedRowMinHeights = raw ? JSON.parse(raw) : {};
  } catch(e) { schedRowMinHeights = {}; }
}
function saveSchedRowHeights() {
  localStorage.setItem(SCHED_ROW_H_KEY, JSON.stringify(schedRowMinHeights));
}

async function saveSchedSettings() {
  try {
    await sb.from('scheduler_settings').upsert({ id: 'main', settings: schedSettings }, { onConflict: 'id' });
  } catch(e) {
    console.error('saveSchedSettings failed:', e);
  }
}

// Default colors (can be overridden in settings)
const SCHED_COLOR_DEFAULTS = {
  reschedule : '#f6e040',
  tentative  : '#a0a0a0',
  setup      : '#f48fb1',
  teardown   : '#9c27b0',
  dcas_no_wit_no     : '#607d8b',
  dcas_no_wit_yes    : '#e53935',
  dcas_yes_wit_no    : '#ff9800',
  dcas_yes_wit_yes   : '#76d275',
};

function sc(key) {
  // Get effective color for a setting key
  if (!schedSettings) return SCHED_COLOR_DEFAULTS[key] || '#888';
  return schedSettings.colors[key] || SCHED_COLOR_DEFAULTS[key];
}

function empHasSchedAccess(empId) {
  if (!schedSettings) return true; // settings not loaded yet — default to allow
  const a = schedSettings.access;
  if (Object.keys(a).length === 0) return true; // no restrictions set → everyone in
  return a[empId] !== false;
}

// ---- Block color resolution ----
// Priority: override flags > task keyword > DCAS/Witness rules > category default
function resolveBlockColor(block) {
  // 1. Override flags

  // Employee event colors take priority
  if (block.empEventType === 'vacation') return '#43a047';
  if (block.empEventType === 'sick')     return '#e91e9e';
  if (block.empEventType === 'ooo')      return '#64748b';
  if (block.flag === 'reschedule') return sc('reschedule');
  if (block.flag === 'tentative')  return sc('tentative');
  if (block.flag === 'dcas_no_wit_no')  return sc('dcas_no_wit_no');
  if (block.flag === 'dcas_no_wit_yes') return sc('dcas_no_wit_yes');
  if (block.flag === 'dcas_yes_wit_no') return sc('dcas_yes_wit_no');
  if (block.flag === 'dcas_yes_wit_yes') return sc('dcas_yes_wit_yes');

  // 2. Task keyword rules
  if (block.taskId) {
    const task = (typeof taskStore !== 'undefined' ? taskStore : []).find(t => t._id === block.taskId);
    if (task) {
      const n = (task.name||'').toLowerCase();
      if (n.includes('setup'))    return sc('setup');
      if (n.includes('teardown')) return sc('teardown');
    }
  }

  // 3. DCAS / Witness rules
  if (block.projId) {
    const pi = getProjInfo(block.projId);
    if (pi) {
      const dcas    = (pi.info.dcas||'').trim().toUpperCase();
      const witness = (pi.info.customerWitness||'').trim().toUpperCase();
      const dcasYes    = dcas    === 'YES' || dcas    === 'CNF';
      const witnessYes = witness === 'YES' || witness === 'CNF';
      const dcasNo     = dcas    === 'NO'  || dcas    === '';
      const witnessNo  = witness === 'NO'  || witness === '';

      if (dcasNo  && witnessYes) return sc('dcas_no_wit_yes');
      if (dcasYes && witnessNo)  return sc('dcas_yes_wit_no');
      if (dcasYes && witnessYes) return sc('dcas_yes_wit_yes');
      if (dcasNo  && witnessNo)  return sc('dcas_no_wit_no');
    }
  }

  // 4. Default category color (use rowCat for multi-row categories)
  return getCatColor(rowCat(block.rowId || block.cat));
}

// Returns { label, color, source } describing what is driving the block color
function resolveBlockColorInfo(block) {

  if (block.empEventType === 'vacation') return { label: 'Vacation',    color: '#43a047', source: 'auto' };
  if (block.empEventType === 'sick')     return { label: 'Sick',        color: '#e91e9e', source: 'auto' };
  if (block.empEventType === 'ooo')      return { label: 'Out of Office', color: '#64748b', source: 'auto' };
  if (block.flag === 'reschedule')       return { label: 'Reschedule',  color: sc('reschedule'), source: 'flag' };
  if (block.flag === 'tentative')        return { label: 'Tentative',   color: sc('tentative'),  source: 'flag' };
  const DCAS_FLAG_LABELS = {
    dcas_no_wit_no:  'DCAS No / Witness No',
    dcas_no_wit_yes: 'DCAS No / Witness Yes',
    dcas_yes_wit_no: 'DCAS Yes / Witness No',
    dcas_yes_wit_yes:'DCAS Yes / Witness Yes',
  };
  if (block.flag && DCAS_FLAG_LABELS[block.flag])
    return { label: DCAS_FLAG_LABELS[block.flag], color: sc(block.flag), source: 'override' };

  if (block.taskId) {
    const task = (typeof taskStore !== 'undefined' ? taskStore : []).find(t => t._id === block.taskId);
    if (task) {
      const n = (task.name||'').toLowerCase();
      if (n.includes('setup'))    return { label: 'Setup task',    color: sc('setup'),    source: 'auto' };
      if (n.includes('teardown')) return { label: 'Teardown task', color: sc('teardown'), source: 'auto' };
    }
  }
  if (block.projId) {
    const pi = getProjInfo(block.projId);
    if (pi) {
      const dcas    = (pi.info.dcas||'').trim().toUpperCase();
      const witness = (pi.info.customerWitness||'').trim().toUpperCase();
      const dcasYes = dcas === 'YES' || dcas === 'CNF';
      const witnessYes = witness === 'YES' || witness === 'CNF';
      const dcasNo  = dcas === 'NO' || dcas === '';
      const witnessNo  = witness === 'NO' || witness === '';
      if (dcasNo  && witnessYes) return { label: 'DCAS No / Witness Yes',  color: sc('dcas_no_wit_yes'),  source: 'auto' };
      if (dcasYes && witnessNo)  return { label: 'DCAS Yes / Witness No',  color: sc('dcas_yes_wit_no'),  source: 'auto' };
      if (dcasYes && witnessYes) return { label: 'DCAS Yes / Witness Yes', color: sc('dcas_yes_wit_yes'), source: 'auto' };
      if (dcasNo  && witnessNo)  return { label: 'DCAS No / Witness No',   color: sc('dcas_no_wit_no'),   source: 'auto' };
    }
  }
  return { label: 'Room / category default', color: getCatColor(rowCat(block.rowId || block.cat)), source: 'auto' };
}

// Refresh the Color Status pill in the modal based on current modal state
function updateSchedColorStatus() {
  const swatch = document.getElementById('schedColorStatusSwatch');
  const label  = document.getElementById('schedColorStatusLabel');
  const source = document.getElementById('schedColorStatusSource');
  if (!swatch || !label || !source) return;

  // Build a lightweight proxy block from current modal values
  const dcasOv = document.getElementById('schedDcasOverride')?.value || null;
  const flag   = dcasOv || schedFlag || null;
  const proxy  = {
    flag,
    projId: schedSelectedProjId,
    taskId: schedSelectedTaskId,
    rowId:  schedSelectedCat,
    cat:    schedSelectedCat ? rowCat(schedSelectedCat) : null,
  };
  const info = resolveBlockColorInfo(proxy);
  swatch.style.background = info.color;
  label.textContent  = info.label;
  source.textContent = info.source === 'override' ? '(manual override)' : info.source === 'flag' ? '(flag)' : '(from job)';

  // Sync the DCAS override swatch
  const ovSwatch = document.getElementById('schedDcasOvSwatch');
  if (ovSwatch) {
    if (dcasOv) {
      ovSwatch.style.background = sc(dcasOv);
      ovSwatch.style.opacity = '1';
    } else {
      // Auto — show the resolved color dimmed to indicate it's not a manual pick
      ovSwatch.style.background = info.color;
      ovSwatch.style.opacity = '0.35';
    }
  }
}

// ---- State ----
// (SCHED_KEY / 'nuws_sched_v2' removed — see schedLoad(). Blocks lived in
// localStorage before the Supabase move; the one-time drain migration and this
// key are gone. Nothing in the app has written that key in a long time.)
let schedBlocks    = [];   // [{ id, cat, start, end, label?, projId? }]
let schedZoom      = 'week';
let schedOffset    = 0;
let schedReadOnly  = false; // true if user has view_schedule but not edit_schedule
let schedSelectedCat    = null;
let schedSelectedProjId = null;
let schedSelectedTaskId = null;
let schedSelectedSectionId = null;
let schedSelectedTaskIds = [];   // multi-select: hand-picked subset of tasks (e.g. Shock-only tasks within a bigger section)
let schedMultiSelectMode = false;
let schedFlag           = null;   // null | 'reschedule' | 'tentative'
let schedShowRooms      = true;   // toggle rooms section
let schedShowEmps       = true;   // toggle employees section

// DAY_W — all views fill available width dynamically
const DAY_W_FALLBACK = { '1week': 120, week: 52, month: 22, quarter: 14 };
function getEffectiveDayW(zoom, days) {
  const gridArea = document.getElementById('schedCanvasScroll');
  if (gridArea && gridArea.clientWidth > 0) {
    const available = gridArea.clientWidth - 4;
    const minW = zoom === '1week' ? 120 : zoom === 'week' ? 60 : zoom === 'month' ? 22 : 10;
    return Math.max(minW, Math.floor(available / days));
  }
  return DAY_W_FALLBACK[zoom] || 52;
}

// Row/bar sizing constants
const ROW_H_FIXED  = 32;   // 2-week, month, quarter rows
const BAR_H_FIXED  = 24;
// Hour grid constants live inside renderSched for 1-week view

// ---- Persistence (Supabase) ----
function schedRowToBlock(r) {
  return {
    id:           r.id,
    rowId:        r.row_id          || null,
    cat:          r.cat             || null,
    start:        r.start_date,
    end:          r.end_date,
    startTime:    r.start_time      || null,
    endTime:      r.end_time        || null,
    label:        r.label           || '',
    projId:       r.proj_id         || null,
    taskId:       r.task_id         || null,
    sectionId:    r.section_id      || null,
    taskIds:      r.task_ids        || null,
    empId:        r.emp_id          || null,
    empEventType: r.emp_event_type  || null,
    flag:         r.flag            || null,
  };
}
function blockToRow(b) {
  return {
    id:             b.id,
    row_id:         b.rowId         || null,
    cat:            b.cat           || null,
    start_date:     b.start,
    end_date:       b.end,
    start_time:     b.startTime     || null,
    end_time:       b.endTime       || null,
    label:          b.label         || null,
    proj_id:        b.projId        || null,
    task_id:        b.taskId        || null,
    section_id:     b.sectionId     || null,
    task_ids:       (b.taskIds && b.taskIds.length) ? b.taskIds : null,
    emp_id:         b.empId         || null,
    emp_event_type: b.empEventType  || null,
    flag:           b.flag          || null,
  };
}

async function schedLoad() {
  if (!sb) return;
  try {
    // Paginated. PostgREST caps a single response at 1000 rows and returns no
    // error when it truncates — an unpaginated select('*') here would silently
    // start dropping blocks off the grid the moment the table crossed 1000.
    // schedule_blocks is append-only by design (completed work stays for
    // historical reference) and grows ~290 rows/year, so we load the whole
    // table and always will; at that rate it's still only a few thousand rows
    // a decade out. No date windowing — history has to stay reachable.
    //
    // .order('id') is not cosmetic: without a stable sort, Postgres is free to
    // return rows in any order between pages, which duplicates some rows and
    // drops others. Every paginated read in this codebase orders for the same
    // reason.
    const PAGE = 1000;
    let rows = [], page = 0;
    while (true) {
      const { data, error } = await sb.from('schedule_blocks').select('*')
        .order('id', { ascending: true })
        .range(page * PAGE, page * PAGE + PAGE - 1);
      if (error) { console.error('schedLoad:', error); return; }
      if (!data || data.length === 0) break;
      rows = rows.concat(data);
      if (data.length < PAGE) break;
      page++;
    }
    schedBlocks = rows.map(schedRowToBlock);
  } catch(e) { console.error('schedLoad exception:', e); }
}

async function schedSaveBlock(block) {
  // Upsert single block — called after save/drag
  if (!sb) return;
  try {
    await sb.from('schedule_blocks').upsert(blockToRow(block), { onConflict: 'id' });
  } catch(e) { console.error('schedSaveBlock:', e); }
}

async function schedDeleteFromDB(blockId) {
  if (!sb) return;
  try {
    await sb.from('schedule_blocks').delete().eq('id', blockId);
  } catch(e) { console.error('schedDeleteFromDB:', e); }
}

// ---- Date helpers ----
function toDateStr(d) { return d.toISOString().split('T')[0]; }
function parseDate(s) { const [y,m,d] = s.split('-').map(Number); return new Date(y, m-1, d); }
function addDays(d, n) { const r = new Date(d); r.setDate(r.getDate() + n); return r; }
function diffDays(a, b) { return Math.round((parseDate(b) - parseDate(a)) / 86400000); }
function todayStr() { return toDateStr(new Date()); }

// ---- Project info helpers ----
function getProjInfo(projId) {
  if (!projId) return null;
  const proj = (typeof projects !== 'undefined' ? projects : []).find(p => p.id === projId);
  if (!proj) return null;
  const info = (typeof projectInfo !== 'undefined' ? projectInfo[projId] : null) || {};
  return { proj, info };
}

// Resolve the test/task label to show in the tooltip and expanded bars.
// A room block can be linked to this project three different ways from the
// modal's task picker: a single task (taskId), a hand-picked subset of tasks
// (taskIds, via the "select multiple tasks" toggle), or an entire section
// (sectionId, e.g. "10'' Valve"). Only taskId used to be checked here, so a
// block scheduled against a section or a multi-task pick showed no test name
// at all in the popup — with the test center listed on the far left and
// nothing to confirm the test itself, there was no way to tell if an entry
// was on the correct line.
function resolveBlockTaskLabel(block) {
  const tasks = (typeof taskStore !== 'undefined' ? taskStore : []);
  if (block.taskId) {
    const task = tasks.find(t => t._id === block.taskId);
    return task ? task.name : '';
  }
  if (block.taskIds && block.taskIds.length) {
    const names = block.taskIds
      .map(id => { const t = tasks.find(t => t._id === id); return t ? t.name : null; })
      .filter(Boolean);
    if (!names.length) return '';
    if (names.length <= 3) return names.join(', ');
    return names.slice(0, 2).join(', ') + ' +' + (names.length - 2) + ' more';
  }
  if (block.sectionId) {
    const sections = (typeof sectionStore !== 'undefined' ? sectionStore : []);
    const sec = sections.find(s => s._id === block.sectionId);
    return sec ? sec.name : '';
  }
  return '';
}

// Build the display lines shown inside a bar / chip
// opts.includeLabel — when true, append block.label to Line 1 of project-assigned
// room blocks ("Project · Client · <label>"). Compact bars leave this off so they
// don't get cluttered; the tooltip turns it on.
function buildBlockDisplayLines(block, opts) {
  const includeLabel = !!(opts && opts.includeLabel);
  const lines = [];
  const rid = block.rowId || block.cat || '';
  const fmt = t => { if (!t) return ''; const [h,m] = t.split(':'); const hr = +h; return (hr%12||12)+(m&&m!=='00'?':'+m:'')+(hr<12?'am':'pm'); };

  // Employee blocks
  if (block.empId || block.empEventType || rid.startsWith('emp_')) {
    const empId   = block.empId || (rid.startsWith('emp_') ? rid.slice(4) : null);
    const emp     = empId ? (typeof employees !== 'undefined' ? employees : []).find(e => e.id === empId) : null;
    const empName = emp ? emp.name : '';
    const evtFull = block.empEventType === 'vacation' ? 'Vacation' : block.empEventType === 'sick' ? 'Sick' : block.empEventType === 'ooo' ? 'Out of Office' : block.empEventType === 'work' ? 'Working - off site' : 'Out';
    const evtAbbr = block.empEventType === 'vacation' ? 'Vaca' : block.empEventType === 'sick' ? 'Sick' : block.empEventType === 'ooo' ? 'OOO' : block.empEventType === 'work' ? 'WFH' : 'Out';
    const timeStr = (block.startTime || block.endTime)
      ? [fmt(block.startTime), fmt(block.endTime)].filter(Boolean).join('\u2013') : '';

    if (includeLabel) {
      // Tooltip: full detail. Any custom label text lives here, never on
      // the bar itself — that's what caused it to truncate ("1/2" -> "1/")
      // on narrow half-day bars in the first place.
      lines.push([empName, evtFull].filter(Boolean).join(' \u2014 ') + (timeStr ? '  ' + timeStr : ''));
      if (block.label) lines.push(block.label);
    } else {
      // Bar text: short and fixed-length, so it always fits regardless of
      // how narrow the bar is. The row already shows the employee's name,
      // and the bar's own half-day position already shows AM vs PM visually,
      // so neither is repeated in the text.
      lines.push(evtAbbr);
    }
    return lines;
  }

  // Room blocks — Line 1: proj name · client, Line 2: time · task, Line 3: DCAS · Witness
  const timeStr = (block.startTime || block.endTime)
    ? [fmt(block.startTime), fmt(block.endTime)].filter(Boolean).join('\u2013') : '';

  if (block.projId) {
    const pi = getProjInfo(block.projId);
    if (pi) {
      // Line 1: project name (contains number) · client [· block label]
      // Label is appended here so it shows on every bar (compact + expanded + tooltip)
      lines.push([pi.proj.name, pi.info.client, block.label].filter(Boolean).join('  \u00B7  '));
      // Next line: time · test/task name (single task, multi-task pick, or section)
      const line2 = [timeStr, resolveBlockTaskLabel(block)].filter(Boolean).join('  \u00B7  ');
      if (line2) lines.push(line2);
      // Line 3: DCAS · Witness
      const dcasRaw = (pi.info.dcas||'').trim().toUpperCase();
      const witRaw  = (pi.info.customerWitness||'').trim().toUpperCase();
      const dcasLbl = dcasRaw==='YES'||dcasRaw==='CNF' ? 'DCAS \u2713' : dcasRaw==='NO' ? 'DCAS \u2717' : '';
      const witLbl  = witRaw==='YES' ||witRaw==='CNF'  ? 'Witness \u2713' : witRaw==='NO' ? 'Witness \u2717' : '';
      const line3 = [dcasLbl, witLbl].filter(Boolean).join('  \u00B7  ');
      if (line3) lines.push(line3);
      return lines;
    }
  }

  // Fallback: label or room name + time
  lines.push((block.label || rowLabel(rid)) + (timeStr ? '  ' + timeStr : ''));
  return lines;
}

// ---- Expanded bar HTML for tall room rows ----
function buildExpandedBarHtml(block, availH) {
  const pi = block.projId ? getProjInfo(block.projId) : null;
  if (!pi) return null;

  const fmt = t => {
    if (!t) return '';
    const [h, m] = t.split(':'); const hr = +h;
    return (hr % 12 || 12) + (m && m !== '00' ? ':' + m : '') + (hr < 12 ? 'am' : 'pm');
  };
  const timeStr = (block.startTime || block.endTime)
    ? [fmt(block.startTime), fmt(block.endTime)].filter(Boolean).join('\u2013')
    : '';

  const projName = pi.proj.name || '';
  const client   = pi.info.client || '';
  const blockLbl = block.label || '';
  const dcasRaw  = (pi.info.dcas || '').trim().toUpperCase();
  const witRaw   = (pi.info.customerWitness || '').trim().toUpperCase();
  const dcasLbl  = dcasRaw === 'YES' || dcasRaw === 'CNF' ? 'DCAS \u2713' : dcasRaw === 'NO' ? 'DCAS \u2717' : '';
  const witLbl   = witRaw  === 'YES' || witRaw  === 'CNF' ? 'Witness \u2713' : witRaw === 'NO' ? 'Witness \u2717' : '';

  const taskName = resolveBlockTaskLabel(block);

  const sh = `text-shadow:0 1px 2px rgba(0,0,0,0.3);`;
  const line = (txt, fs = '10px', fw = '500', op = '0.9') =>
    txt ? `<div style="font-size:${fs};font-weight:${fw};opacity:${op};white-space:nowrap;overflow:hidden;text-overflow:ellipsis;line-height:1.3;${sh}">${txt}</div>` : '';

  const wrap = inner =>
    `<div style="display:flex;flex-direction:column;gap:2px;overflow:hidden;height:100%;justify-content:center;">${inner}</div>`;

  if (availH < 36) {
    return null; // use default single-line

  } else if (availH < 60) {
    // Line 1: proj name · customer [· block label]
    // Line 2: time · task
    const line1 = [projName, client, blockLbl].filter(Boolean).join('  \u00B7  ');
    const line2 = [timeStr, taskName].filter(Boolean).join('  \u00B7  ');
    return wrap(
      line(line1, '11px', '700', '1') +
      line(line2, '9.5px', '500', '0.88')
    );

  } else if (availH < 85) {
    // Line 1: proj name · customer [· block label]
    // Line 2: time · task
    // Line 3: DCAS · Witness
    const line1 = [projName, client, blockLbl].filter(Boolean).join('  \u00B7  ');
    const line2 = [timeStr, taskName].filter(Boolean).join('  \u00B7  ');
    const line3 = [dcasLbl, witLbl].filter(Boolean).join('  \u00B7  ');
    return wrap(
      line(line1, '11px', '700', '1') +
      line(line2, '9.5px', '500', '0.88') +
      line(line3, '9px', '500', '0.82')
    );

  } else {
    // Line 1: proj name
    // Line 2: customer [· block label]
    // Line 3: time · task
    // Line 4: DCAS · Witness
    const line2 = [client, blockLbl].filter(Boolean).join('  \u00B7  ');
    const line3 = [timeStr, taskName].filter(Boolean).join('  \u00B7  ');
    const line4 = [dcasLbl, witLbl].filter(Boolean).join('  \u00B7  ');
    return wrap(
      line(projName, '11.5px', '700', '1') +
      line(line2, '10px', '500', '0.9') +
      line(line3, '9.5px', '500', '0.85') +
      line(line4, '9px', '500', '0.82')
    );
  }
}

// ---- Zoom range ----
function getSchedRange() {
  const today = new Date(); today.setHours(0,0,0,0);
  if (schedZoom === '1week') {
    const dow = today.getDay(); const diff = (dow + 6) % 7;
    const mon = addDays(today, -diff + schedOffset * 7);
    return { start: mon, days: 7 };
  }
  if (schedZoom === 'week') {
    const dow = today.getDay(); const diff = (dow + 6) % 7;
    const mon = addDays(today, -diff + schedOffset * 14);
    return { start: mon, days: 14 };
  }
  if (schedZoom === 'month') {
    const d = new Date(today.getFullYear(), today.getMonth() + schedOffset, 1);
    const days = new Date(d.getFullYear(), d.getMonth()+1, 0).getDate();
    return { start: d, days };
  }
  const qStart = Math.floor(today.getMonth() / 3) * 3;
  const d = new Date(today.getFullYear(), qStart + schedOffset * 3, 1);
  const endMonth = new Date(d.getFullYear(), d.getMonth()+3, 0);
  const days = Math.round((endMonth - d) / 86400000) + 1;
  return { start: d, days };
}

function fmtRangeLabel(range) {
  const end = addDays(range.start, range.days - 1);
  if (schedZoom === 'month') return range.start.toLocaleString('default',{month:'long',year:'numeric'});
  if (schedZoom === 'quarter') return range.start.toLocaleString('default',{month:'short',year:'numeric'}) + ' \u2013 ' + end.toLocaleString('default',{month:'short',year:'numeric'});
  const opts = { month: 'short', day: 'numeric' };
  return range.start.toLocaleString('default', opts) + ' \u2013 ' + end.toLocaleString('default', opts) + ', ' + end.getFullYear();
}

// ---- Open panel ----
window.openSchedulerPanel = async function(el) {
  document.querySelectorAll('.nav-item').forEach(n => n.classList.remove('active'));
  if (el) el.classList.add('active');
  activeProjectId = null;
  document.getElementById('topbarName').textContent = 'Scheduler';
  document.querySelectorAll('.view-panel').forEach(p => p.classList.remove('active'));
  document.getElementById('panel-scheduler').classList.add('active');
  await loadSchedSettings();
  loadSchedEmpVisibility();
  loadSchedRoomVisibility();
  loadSchedRowHeights();
  schedReadOnly = (typeof window.schedCanEdit !== 'undefined') ? !window.schedCanEdit : false;
  await schedLoad();
  renderSched();
};

// Jump into the Scheduler from elsewhere in the app (e.g. the project header's
// schedule-status pill) landing on a specific date. Opens the panel itself
// (loading its data if not already loaded), then scrolls the Gantt view to
// that date — never opens an edit modal, just lands on the page.
window.schedGoToDateFromPill = async function(dateStr) {
  await window.openSchedulerPanel(document.getElementById('navScheduler'));
  if (typeof schedJumpToDate === 'function') schedJumpToDate(dateStr);
};

// ---- Render (Gantt) ----
function renderSched() {
  const range   = getSchedRange();
  const is1Week = schedZoom === '1week';
  const is2Week = schedZoom === 'week';

  // Hours config (1-week: full hour grid; 2-week: just noon)
  const H_START = 8;   // 8 am
  const H_END   = 17;  // 5 pm
  const H_COUNT = H_END - H_START;  // 9 hours

  // In 1-week view each day column is subdivided into hours.
  // dayW = the full column width for one day = H_COUNT * hourW
  // For 2-week/month we just fill the container as before.
  let dayW, hourW;
  if (is1Week) {
    const gridArea = document.getElementById('schedCanvasScroll');
    const available = gridArea ? Math.max(gridArea.clientWidth - 4, 800) : 800;
    // Each day column must be at least 9*14=126 px wide so hour slots are >=14px
    const minDayW = H_COUNT * 14;
    dayW  = Math.max(minDayW, Math.floor(available / range.days));
    hourW = Math.floor(dayW / H_COUNT);
    dayW  = hourW * H_COUNT; // snap to exact multiple
  } else {
    dayW  = getEffectiveDayW(schedZoom, range.days);
    hourW = 0;
  }

  document.getElementById('schedRangeLabel').textContent = fmtRangeLabel(range);

  const days = [];
  for (let i = 0; i < range.days; i++) days.push(addDays(range.start, i));
  const todayS      = todayStr();
  const totalW      = days.length * dayW;
  const rowH        = ROW_H_FIXED;
  const barH        = BAR_H_FIXED;
  const barTop      = Math.floor((rowH - barH) / 2);
  const allRows     = getSchedRowsAll();
  const rows        = allRows; // includes rooms, divider, employees
  const rangeStartStr = toDateStr(range.start);
  const rangeEndStr   = toDateStr(addDays(range.start, range.days - 1));
  const totalH      = rows.length * rowH; // used for grid lines; dynamic heights applied after laneMap

  // ---- Day header ----
  const hdr = document.getElementById('schedDayHeader');
  const timeStrip = document.getElementById('schedTimeStrip');
  hdr.style.width  = totalW + 'px';
  hdr.style.height = (is1Week || is2Week) ? '36px' : '52px';

  if (is1Week || is2Week) {
    // Row 1: day name banners — clean, no time labels inside
    const dayShortNames = ['Su','Mo','Tu','We','Th','Fr','Sa'];
    hdr.innerHTML = days.map(d => {
      const isToday = toDateStr(d) === todayS;
      const isWknd  = d.getDay() === 0 || d.getDay() === 6;
      const bg      = isToday ? 'var(--amber-glow)' : isWknd ? 'var(--surface2)' : 'var(--surface)';
      const clr     = isToday ? 'var(--amber)' : isWknd ? 'var(--muted)' : 'var(--text)';
      const border  = `border-right:1px solid var(--border);`;
      return `<div style="width:${dayW}px;height:36px;flex-shrink:0;display:flex;align-items:center;justify-content:center;gap:6px;background:${bg};${border}position:relative;">
        <span style="font-size:9px;font-weight:700;letter-spacing:.6px;text-transform:uppercase;color:${clr};">${dayShortNames[d.getDay()]}</span>
        <span style="font-size:16px;font-family:'DM Serif Display',serif;color:${clr};line-height:1;">${d.getDate()}</span>
      </div>`;
    }).join('');

    // Row 2: continuous time strip — labels at absolute pixel positions across all days
    if (timeStrip) {
      timeStrip.style.display = 'block';
      timeStrip.style.width   = totalW + 'px';
      let stripHtml = '';
      if (is1Week) {
        // Label every hour; skip if it won't fit
        const showAllHours = hourW >= 36;
        const KEY_HOURS = new Set([H_START, 12, H_END]);
        days.forEach((d, di) => {
          const isWknd = d.getDay() === 0 || d.getDay() === 6;
          const bg = isWknd ? 'rgba(0,0,0,0.018)' : 'transparent';
          // Day background strip
          stripHtml += `<div style="position:absolute;left:${di*dayW}px;top:0;bottom:0;width:${dayW}px;background:${bg};"></div>`;
          // Day boundary line
          stripHtml += `<div style="position:absolute;left:${di*dayW}px;top:0;bottom:0;width:1px;background:var(--border);"></div>`;
          // Hour labels
          for (let h = 0; h <= H_COUNT; h++) {
            const hr = H_START + h;
            if (!showAllHours && !KEY_HOURS.has(hr)) continue;
            const x    = di * dayW + h * hourW;
            const h12  = hr === 12 ? 12 : hr > 12 ? hr - 12 : hr;
            const ampm = hr < 12 ? 'AM' : 'PM';
            const isKey = KEY_HOURS.has(hr);
            const clr  = hr === 12 ? 'var(--amber)' : 'var(--muted)';
            const fw   = isKey ? '700' : '500';
            stripHtml += `<div style="position:absolute;left:${x+2}px;top:0;bottom:0;display:flex;align-items:center;">
              <span style="font-size:8px;font-family:'JetBrains Mono',monospace;color:${clr};font-weight:${fw};white-space:nowrap;line-height:1;">
                ${h12}${isKey ? `<span style="font-size:7px;">${ampm}</span>` : ''}
              </span>
            </div>`;
          }
        });
      } else {
        // 2-week: just AM / noon / PM per day
        days.forEach((d, di) => {
          const isWknd = d.getDay() === 0 || d.getDay() === 6;
          const bg = isWknd ? 'rgba(0,0,0,0.018)' : 'transparent';
          stripHtml += `<div style="position:absolute;left:${di*dayW}px;top:0;bottom:0;width:${dayW}px;background:${bg};"></div>`;
          stripHtml += `<div style="position:absolute;left:${di*dayW}px;top:0;bottom:0;width:1px;background:var(--border);"></div>`;
          if (!isWknd) {
            const noonX = di * dayW + Math.floor(dayW / 2);
            stripHtml += `<div style="position:absolute;left:${noonX}px;top:0;bottom:0;width:1px;background:rgba(192,122,26,0.35);"></div>`;
            stripHtml += `<div style="position:absolute;left:${di*dayW+3}px;top:0;bottom:0;display:flex;align-items:center;"><span style="font-size:8px;font-family:'JetBrains Mono',monospace;color:var(--muted);font-weight:600;">AM</span></div>`;
            stripHtml += `<div style="position:absolute;left:${noonX+3}px;top:0;bottom:0;display:flex;align-items:center;"><span style="font-size:8px;font-family:'JetBrains Mono',monospace;color:var(--amber);font-weight:700;">PM</span></div>`;
          }
        });
      }
      timeStrip.innerHTML = stripHtml;
    }
  } else {
    // Month/quarter: hide time strip, use original single-row header
    if (timeStrip) timeStrip.style.display = 'none';
    const isQuarter = schedZoom === 'quarter';
    hdr.innerHTML = days.map(d => {
      const isToday      = toDateStr(d) === todayS;
      const isWknd       = d.getDay() === 0 || d.getDay() === 6;
      const isMonthStart = d.getDate() === 1;
      const cls = ['sched-day-cell', isToday?'today':'', isWknd?'weekend':'', isMonthStart?'month-start':''].filter(Boolean).join(' ');
      const dayNames     = ['Su','Mo','Tu','We','Th','Fr','Sa'];
      const showMonth    = d.getDate() === 1;
      const dayNumStyle  = isQuarter ? 'font-size:8px;font-family:"DM Sans",sans-serif;font-weight:600;line-height:1;' : '';
      const dayNameStyle = isQuarter ? 'font-size:6.5px;letter-spacing:0;line-height:1;' : '';
      return `<div class="${cls}" style="width:${dayW}px;position:relative;">
        ${showMonth
          ? `<div style="font-size:${isQuarter?'7px':'9px'};color:var(--amber);font-weight:700;letter-spacing:${isQuarter?'0':'.5px'};text-transform:uppercase">${d.toLocaleString('default',{month:'short'})}</div>`
          : `<div class="sched-day-name" style="${dayNameStyle}">${isQuarter ? dayNames[d.getDay()][0] : dayNames[d.getDay()]}</div>`}
        <div class="sched-day-num" style="${dayNumStyle}">${d.getDate()}</div>
      </div>`;
    }).join('');
  }

  // ---- Sidebar ----
  // Sidebar head must match total grid header height exactly:
  // 1-week/2-week: 36px (day banners) + 24px (time strip) = 60px
  // month/quarter: 52px (single row, no time strip)
  const sidebarHead = document.getElementById('schedSidebarHead');
  if (sidebarHead) sidebarHead.style.height = (is1Week || is2Week) ? '60px' : '52px';

  // ---- Lane assignment: detect overlapping blocks on the same row ----
  // Blocks on the same row whose date (and time in 1-week) ranges overlap get
  // stacked into sub-lanes so each bubble is individually visible.
  function blocksOverlap(a, b) {
    if (a.start > b.end || a.end < b.start) return false;
    // Same date range — if both have times, check time overlap too
    if (is1Week && a.startTime && a.endTime && b.startTime && b.endTime) {
      return a.startTime < b.endTime && a.endTime > b.startTime;
    }
    return true;
  }

  const laneMap = {}; // blockId → { lane, laneCount }
  {
    // Group visible blocks by rowId
    const byRow = {};
    schedBlocks.forEach(b => {
      if (b.start > rangeEndStr || b.end < rangeStartStr) return;
      const rid = b.rowId || b.cat;
      if (!byRow[rid]) byRow[rid] = [];
      byRow[rid].push(b);
    });

    Object.values(byRow).forEach(rowBlocks => {
      // Sort by start date for greedy lane assignment
      const sorted = [...rowBlocks].sort((a, b) => a.start.localeCompare(b.start));
      // lanes[i] = last block assigned to lane i
      const lanes = [];
      const assigned = {};
      sorted.forEach(b => {
        let placed = false;
        for (let i = 0; i < lanes.length; i++) {
          if (!blocksOverlap(lanes[i], b)) {
            lanes[i] = b;
            assigned[b.id] = i;
            placed = true;
            break;
          }
        }
        if (!placed) {
          assigned[b.id] = lanes.length;
          lanes.push(b);
        }
      });
      // Per-block LOCAL laneCount: max lane index among this block + its direct overlaps.
      // This means non-overlapping blocks in the same row stay full-height while
      // overlapping groups correctly share the row height.
      rowBlocks.forEach(b => {
        const myLane = assigned[b.id] ?? 0;
        let localMax = myLane;
        rowBlocks.forEach(other => {
          if (other.id !== b.id && blocksOverlap(b, other)) {
            localMax = Math.max(localMax, assigned[other.id] ?? 0);
          }
        });
        laneMap[b.id] = { lane: myLane, laneCount: localMax + 1 };
      });
    });
  }

  // ---- Dynamic row heights based on max lane count per row ----
  const maxLanesPerRow = {};
  Object.entries(laneMap).forEach(([blockId, { laneCount }]) => {
    const block = schedBlocks.find(b => b.id === blockId);
    if (!block) return;
    const rid = block.rowId || block.cat;
    maxLanesPerRow[rid] = Math.max(maxLanesPerRow[rid] || 1, laneCount);
  });
  const rowHeights = rows.map(row => {
    if (row.section === 'divider') return rowH;
    const lanes = maxLanesPerRow[row.rowId] || 1;
    const stackH = rowH * lanes;
    // Custom min height only for room rows, not employee rows
    const customMin = (row.section === 'room' && schedRowMinHeights[row.rowId])
      ? schedRowMinHeights[row.rowId] : rowH;
    return Math.max(stackH, customMin);
  });
  const rowTops = [];
  let _top = 0;
  rowHeights.forEach(h => { rowTops.push(_top); _top += h; });
  const totalHDynamic = _top;

  const labelsEl = document.getElementById('schedRowLabels');
  labelsEl.style.height = totalHDynamic + 'px';
  labelsEl.innerHTML = rows.map((row, ri) => {
    const rh = rowHeights[ri];
    if (row.section === 'divider') {
      return `<div class="sched-sidebar-divider" style="height:${rh}px"><span>${row.label}</span></div>`;
    }
    const isEmp = row.section === 'employee';
    const color = isEmp ? (row.color || '#888') : getCatColor(row.cat);
    const dot = isEmp
      ? `<div style="width:26px;height:26px;border-radius:50%;background:${color};display:flex;align-items:center;justify-content:center;font-size:9px;font-weight:700;color:#fff;flex-shrink:0;">${row.initials||''}</div>`
      : `<div class="sched-asset-dot" style="background:${color}"></div>`;
    const resizeHandle = (!isEmp && !schedReadOnly)
      ? `<div class="sched-row-resize-handle" data-row-id="${row.rowId}" title="Drag to resize · Double-click to reset"></div>`
      : '';
    return `<div class="sched-asset-row" style="height:${rh}px;position:relative;" ${schedReadOnly ? '' : `onclick="openSchedModal(null,'${row.rowId}')"`}>
      ${dot}
      <div class="sched-asset-name" title="${row.label}">${row.label}</div>
      ${resizeHandle}
    </div>`;
  }).join('');

  // ---- Row resize handles ----
  labelsEl.querySelectorAll('.sched-row-resize-handle').forEach(handle => {
    handle.addEventListener('mousedown', function(e) {
      e.stopPropagation();
      e.preventDefault();
      const rowId = this.dataset.rowId;
      const rowEl = this.parentElement;
      const startY = e.clientY;
      const startH = rowEl.offsetHeight;

      const onMove = ev => {
        const newH = Math.max(ROW_H_FIXED, startH + (ev.clientY - startY));
        rowEl.style.height = newH + 'px';
        // Live-update the canvas row background height
        const canvas = document.getElementById('schedCanvas');
        const bg = canvas ? canvas.querySelector(`.sched-grid-row[data-row-id="${rowId}"]`) : null;
        if (bg) bg.style.height = newH + 'px';
      };

      const onUp = ev => {
        document.removeEventListener('mousemove', onMove);
        document.removeEventListener('mouseup', onUp);
        const finalH = Math.max(ROW_H_FIXED, startH + (ev.clientY - startY));
        if (Math.abs(finalH - ROW_H_FIXED) < 2) {
          delete schedRowMinHeights[rowId]; // snapped back to default
        } else {
          schedRowMinHeights[rowId] = finalH;
        }
        saveSchedRowHeights();
        renderSched();
      };

      document.addEventListener('mousemove', onMove);
      document.addEventListener('mouseup', onUp);
    });

    // Double-click resets this row to default height
    handle.addEventListener('dblclick', function(e) {
      e.stopPropagation();
      const rowId = this.dataset.rowId;
      delete schedRowMinHeights[rowId];
      saveSchedRowHeights();
      renderSched();
    });
  });

  // ---- Canvas ----
  const canvas = document.getElementById('schedCanvas');
  canvas.style.width  = totalW + 'px';
  canvas.style.height = totalHDynamic + 'px';
  canvas.innerHTML = '';

  // Row backgrounds
  rows.forEach((row, ri) => {
    if (row.section === 'divider') {
      // Section header divider strip
      const div = document.createElement('div');
      div.className = 'sched-section-divider';
      div.style.cssText = `top:${rowTops[ri]}px;height:${rowHeights[ri]}px;`;
      div.innerHTML = `<span>${row.label}</span>`;
      canvas.appendChild(div);
      return;
    }
    const el = document.createElement('div');
    el.className = 'sched-grid-row' + (ri % 2 === 1 ? ' alt' : '');
    el.style.cssText = `top:${rowTops[ri]}px;height:${rowHeights[ri]}px`;
    el.dataset.rowId = row.rowId;
    canvas.appendChild(el);
  });

  // Vertical column/day lines
  days.forEach((d, di) => {
    const isWknd  = d.getDay() === 0 || d.getDay() === 6;
    const isToday = toDateStr(d) === todayS;
    if (isWknd) {
      const el = document.createElement('div');
      el.className = 'sched-col-line weekend';
      el.style.cssText = `left:${di*dayW}px;--day-w:${dayW}px`;
      canvas.appendChild(el);
    }
    if (isToday) {
      const el = document.createElement('div');
      el.className = 'sched-col-line today-line';
      el.style.cssText = `left:${di*dayW + Math.floor(dayW/2)}px`;
      canvas.appendChild(el);
    }
    // Day-start line — darker in 1W/2W so it stands out from hour lines
    const dayLine = document.createElement('div');
    dayLine.className = 'sched-col-line';
    const dayLineBg = (is1Week || is2Week)
      ? 'background:rgba(80,80,110,0.55);z-index:2;'
      : '';
    dayLine.style.cssText = `left:${di*dayW}px;${dayLineBg}`;
    canvas.appendChild(dayLine);

    if (is1Week) {
      // Vertical hour lines within each day column — subtle, clearly lighter than day boundary
      for (let h = 1; h < H_COUNT; h++) {
        const x = di * dayW + h * hourW;
        const isNoon = (H_START + h) === 12;
        const hline = document.createElement('div');
        hline.style.cssText = `position:absolute;left:${x}px;top:0;bottom:0;width:1px;` +
          (isNoon
            ? `background:rgba(192,122,26,0.45);z-index:2;`
            : `background:rgba(120,120,140,0.10);z-index:1;`) +
          `pointer-events:none;`;
        canvas.appendChild(hline);
      }
    } else if (is2Week && !isWknd) {
      // Noon tick — matches header noon line position exactly
      const x = di * dayW + Math.floor(dayW / 2);
      const nline = document.createElement('div');
      nline.style.cssText = `position:absolute;left:${x}px;top:0;bottom:0;width:1px;background:rgba(192,122,26,0.28);z-index:1;pointer-events:none;`;
      canvas.appendChild(nline);
    }
  });

  // Empty state
  if (schedBlocks.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'sched-empty';
    empty.innerHTML = '<div class="sched-empty-icon">\uD83D\uDCC5</div><div style="font-size:14px;font-weight:500">No schedule blocks yet</div><div style="font-size:12px;margin-top:6px">Click <strong>+ Schedule Block</strong> to schedule a sales category</div>';
    canvas.appendChild(empty);
  }

  // ---- Holiday stripes ----
  {
    const visYears = [...new Set(days.map(d => d.getFullYear()))];
    const allHolidays = visYears.flatMap(y => (typeof getHolidays === 'function' ? getHolidays(y) : []));
    allHolidays.forEach(h => {
      if (h.date < rangeStartStr || h.date > rangeEndStr) return;
      const di = diffDays(rangeStartStr, h.date);
      const x  = di * dayW;
      const stripe = document.createElement('div');
      stripe.className = 'sched-holiday-stripe';
      stripe.style.cssText = `left:${x}px;width:${dayW}px;`;
      canvas.appendChild(stripe);
      const lbl = document.createElement('div');
      lbl.className = 'sched-holiday-label';
      lbl.style.cssText = `left:${x + 3}px;max-width:${dayW - 6}px;`;
      lbl.textContent = h.name;
      canvas.appendChild(lbl);
    });
  }

  // ---- Helper: time string → x offset within a day column ----
  function timeToXOffset(timeStr, defaultFrac) {
    if (!timeStr || !is1Week) return Math.round(dayW * defaultFrac);
    const [h, m] = timeStr.split(':').map(Number);
    const hrs = Math.min(Math.max(h + m/60, H_START), H_END) - H_START;
    return Math.round(hrs * hourW);
  }



  // ---- Bars ----
  schedBlocks.forEach(block => {
    const rid = block.rowId || block.cat;
    const ri  = rows.findIndex(r => r.rowId === rid && r.section !== 'divider');
    if (ri < 0) return;
    const bStart = block.start > rangeStartStr ? block.start : rangeStartStr;
    const bEnd   = block.end   < rangeEndStr   ? block.end   : rangeEndStr;
    if (bStart > rangeEndStr || bEnd < rangeStartStr) return;

    const startOff = diffDays(rangeStartStr, bStart);
    const endOff   = diffDays(rangeStartStr, bEnd);
    const spanDays = diffDays(block.start, block.end);
    const color    = resolveBlockColor(block);
    const lines    = buildBlockDisplayLines(block);

    // Lane info for stacking overlapping bars
    const { lane, laneCount } = laneMap[block.id] || { lane: 0, laneCount: 1 };
    const isStacked = laneCount > 1;

    let x, w;
    if (is1Week) {
      // Apply startTime only if this is the actual start day (not clipped by range)
      // Apply endTime only if this is the actual end day (not clipped by range)
      const useStartTime = block.startTime && block.start >= rangeStartStr;
      const useEndTime   = block.endTime   && block.end   <= rangeEndStr;
      const xStart = startOff * dayW + timeToXOffset(useStartTime ? block.startTime : null, 0);
      const xEnd   = endOff   * dayW + timeToXOffset(useEndTime   ? block.endTime   : null, 1);
      x = xStart + 2;
      w = Math.max(xEnd - xStart - 4, hourW - 4); // at least 1 hour wide
    } else {
      // Account for half-day start/end offsets. Prefer the block's real
      // startTime/endTime (set via the modal or AM/PM quick-fill) when
      // present — that's the actual source of truth now. _startHalf/_endHalf
      // (set only by manual drag-resize) remain a fallback so older blocks
      // that never got real times still render correctly.
      const useStartTime = block.startTime && block.start >= rangeStartStr;
      const useEndTime   = block.endTime   && block.end   <= rangeEndStr;
      const startHour = useStartTime ? parseInt(block.startTime.split(':')[0], 10) : null;
      const endHour   = useEndTime   ? parseInt(block.endTime.split(':')[0], 10)   : null;
      const startHalfPx = (block._startHalf || (startHour !== null && startHour >= 12)) ? Math.round(dayW / 2) : 0;
      const endHalfAdj  = (block._endHalf   || (endHour   !== null && endHour   <= 12)) ? Math.round(dayW / 2) : dayW;
      x = startOff * dayW + startHalfPx + 2;
      w = Math.max((endOff - startOff) * dayW + endHalfAdj - startHalfPx - 4, Math.round(dayW / 2) - 4);
    }

    // Text layout
    let innerHtml;
    if (is1Week) {
      // Stacked lanes in 1-week: fewer lines if bar is thin
      const maxLines = isStacked ? Math.max(1, Math.floor(3 / laneCount)) : 5;
      const visLines = lines.slice(0, maxLines);
      innerHtml = `<div style="display:flex;flex-direction:column;gap:1px;overflow:hidden;height:100%;">` +
        visLines.map((ln, i) => {
          const fs = i === 0 ? (isStacked ? '9.5px' : '11px') : '9px';
          const fw = i === 0 ? '700'  : '500';
          const op = i === 0 ? '1'    : '0.9';
          return `<div style="font-size:${fs};font-weight:${fw};opacity:${op};white-space:nowrap;overflow:hidden;text-overflow:ellipsis;line-height:1.25;text-shadow:0 1px 2px rgba(0,0,0,0.3);flex-shrink:0;">${ln}</div>`;
        }).join('') +
        `</div>`;
    } else if (isStacked) {
      // Stacked thin bars: single condensed line
      innerHtml = `<div style="font-size:9.5px;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;text-shadow:0 1px 2px rgba(0,0,0,0.3);line-height:1.2;">${lines.join('  \u00B7  ')}</div>`;
    } else if (spanDays === 0) {
      innerHtml = `<div style="display:flex;flex-direction:column;gap:1px;overflow:hidden;">` +
        lines.map((ln, i) => `<div style="font-size:${i===0?'11px':'9.5px'};font-weight:${i===0?'700':'500'};opacity:${i===0?'1':'0.88'};white-space:normal;word-break:break-word;line-height:1.25;text-shadow:0 1px 2px rgba(0,0,0,0.3);">${ln}</div>`).join('') +
        `</div>`;
    } else {
      innerHtml = `<div style="font-size:11px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;text-shadow:0 1px 2px rgba(0,0,0,0.3);">${lines.join('  \u00B7  ')}</div>`;
    }

    // Bar height & top: split row into equal sub-lanes when stacked.
    // Always derive slotH from the full rowH so stacked bars fill the row.
    let thisBarH, thisBarTop;
    if (is1Week) {
      const fullH = rowH - 8;
      if (isStacked) {
        const slotH = Math.floor(fullH / laneCount);
        thisBarH   = Math.max(slotH - 3, 14);
        thisBarTop = 4 + lane * slotH;
      } else {
        thisBarH   = fullH;
        thisBarTop = 4;
      }
    } else {
      if (isStacked) {
        // Use nearly the full row height so lanes fill the row visually.
        // Do NOT add barTop (centering offset) — stacked bars start from the top.
        const fullH  = rowH - 4;
        const slotH  = Math.floor(fullH / laneCount);
        thisBarH     = Math.max(slotH - 3, 14);
        thisBarTop   = 2 + lane * slotH;
      } else {
        thisBarH   = barH;
        thisBarTop = barTop;
      }
    }

    const isThinBar = isStacked && thisBarH < 30;

    // Lane badge shown in top-right corner of stacked bars so each is identifiable
    const laneBadge = isStacked
      ? `<div style="position:absolute;top:2px;right:6px;font-size:7.5px;font-weight:700;color:rgba(255,255,255,0.75);line-height:1;pointer-events:none;letter-spacing:.3px;">${lane + 1}/${laneCount}</div>`
      : '';

    const bar = document.createElement('div');
    bar.className = 'sched-bar';
    bar.dataset.blockId = block.id;
    // Stacked bars get a white outline so adjacent same-color bars are distinguishable
    const stackedOutline = isStacked ? `outline:1.5px solid rgba(255,255,255,0.35);outline-offset:-1px;` : '';
    const dynRowH = rowHeights[ri] || rowH;
    const dynBarTop = Math.floor((dynRowH / (laneCount)) * lane) + Math.floor((dynRowH / laneCount - barH) / 2);

    // Expanded bars: room rows with extra height get taller bars + richer content
    const isRoomRow = rows[ri] && rows[ri].section === 'room';
    const expandedBarH = (!isStacked && isRoomRow && dynRowH > barH + 8)
      ? dynRowH - 8 : barH;
    const expandedTop = (!isStacked && laneCount === 1)
      ? rowTops[ri] + Math.floor((dynRowH - expandedBarH) / 2)
      : rowTops[ri] + (laneCount === 1 ? Math.floor((dynRowH - barH) / 2) : dynBarTop);

    const expandedHtml = (!isStacked && isRoomRow && expandedBarH > barH)
      ? buildExpandedBarHtml(block, expandedBarH)
      : null;
    const finalInnerHtml = expandedHtml || innerHtml;

    bar.style.cssText = `left:${x}px;top:${expandedTop}px;width:${w}px;height:${expandedBarH}px;background:${color};box-shadow:0 2px 6px ${color}55;border-radius:6px;position:absolute;${stackedOutline}`;
    bar.innerHTML = `
      <div class="sched-bar-handle sched-bar-handle-l" data-dir="left"></div>
      <div class="sched-bar-inner" style="flex:1;min-width:0;overflow:hidden;padding:${isThinBar ? '1px 6px' : '5px 9px'};display:flex;flex-direction:column;justify-content:center;color:#fff;position:relative;">${finalInnerHtml}${laneBadge}</div>
      <div class="sched-bar-handle sched-bar-handle-r" data-dir="right"></div>`;
    canvas.appendChild(bar);

    bar.addEventListener('mouseenter', e => showSchedTooltip(block, e));
    bar.addEventListener('mousemove',  e => moveSchedTooltip(e));
    bar.addEventListener('mouseleave', ()  => hideSchedTooltip());
    if (!schedReadOnly) attachBarDrag(bar, block, rows, range, dayW, rowTops, rowHeights);
  });

  // ---- Click-drag to create new block ----
  if (!schedReadOnly) attachCanvasCreateDrag(canvas, rows, range, dayW, hourW, rowH, is1Week, is2Week, rangeStartStr, rowTops, rowHeights);

  syncSchedScroll();
  renderSchedLegend();
  renderSchedStats();

  // Show/hide the + Schedule Block button based on read-only state
  const addBtn = document.querySelector('.sched-add-btn');
  if (addBtn) addBtn.style.display = schedReadOnly ? 'none' : '';
}

// ---- Equipment utilization stats bar ----
window.openSchedStats = function() {
  renderSchedStats();
  const popup = document.getElementById('schedStatsPopup');
  if (popup) popup.classList.add('open');
  // Close legend if open
  const lp = document.getElementById('schedLegendPopup');
  if (lp) lp.classList.remove('open');
};
window.closeSchedStats = function() {
  const popup = document.getElementById('schedStatsPopup');
  if (popup) popup.classList.remove('open');
};

function renderSchedStats() {
  const el = document.getElementById('schedStatsBar');
  if (!el) return;

  const today = new Date(); today.setHours(0,0,0,0);

  // Current week: Mon-Fri
  const diffToMon = (today.getDay() + 6) % 7;
  const weekMon = addDays(today, -diffToMon);
  const weekFri = addDays(weekMon, 4);

  // Current calendar month
  const monthStart = new Date(today.getFullYear(), today.getMonth(), 1);
  const monthEnd   = new Date(today.getFullYear(), today.getMonth() + 1, 0);

  // Count weekdays between two Date objects (inclusive)
  function countWeekdays(start, end) {
    let n = 0;
    for (let d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
      const dw = d.getDay();
      if (dw !== 0 && dw !== 6) n++;
    }
    return n;
  }

  // Weekdays a block overlaps with a date range
  function blockDaysInRange(block, rangeStart, rangeEnd) {
    const bS = parseDate(block.start);
    const bE = parseDate(block.end);
    const s  = bS > rangeStart ? bS : rangeStart;
    const e  = bE < rangeEnd   ? bE : rangeEnd;
    if (s > e) return 0;
    return countWeekdays(s, e);
  }

  // Equipment-only blocks (exclude employee rows). Reschedule-flagged blocks
  // are excluded here too — that flag means "this fell through, needs a new
  // one," so the room isn't really committed and shouldn't count as booked.
  const equipBlocks = schedBlocks.filter(b =>
    !b.empId && !(b.rowId || '').startsWith('emp_') && b.flag !== 'reschedule'
  );

  // Next calendar month
  const nextMonthStart = new Date(today.getFullYear(), today.getMonth() + 1, 1);
  const nextMonthEnd   = new Date(today.getFullYear(), today.getMonth() + 2, 0);

  let weekBooked = 0, monthBooked = 0, nextMonthBooked = 0;
  equipBlocks.forEach(b => {
    weekBooked      += blockDaysInRange(b, weekMon,       weekFri);
    monthBooked     += blockDaysInRange(b, monthStart,    monthEnd);
    nextMonthBooked += blockDaysInRange(b, nextMonthStart, nextMonthEnd);
  });

  const TECHS          = 6;
  const weekAvail      = TECHS * 5;
  const monthAvail     = TECHS * countWeekdays(monthStart,    monthEnd);
  const nextMonthAvail = TECHS * countWeekdays(nextMonthStart, nextMonthEnd);

  const weekPct      = weekAvail      > 0 ? Math.round(weekBooked      / weekAvail      * 100) : 0;
  const monthPct     = monthAvail     > 0 ? Math.round(monthBooked     / monthAvail     * 100) : 0;
  const nextMonthPct = nextMonthAvail > 0 ? Math.round(nextMonthBooked / nextMonthAvail * 100) : 0;

  const monthName     = today.toLocaleString('default', { month: 'long' });
  const nextMonthName = nextMonthStart.toLocaleString('default', { month: 'long' });

  function pctColor(pct) {
    if (pct >= 90) return '#e53935';
    if (pct >= 70) return 'var(--amber)';
    return 'var(--muted)';
  }

  const fmt$ = n => '$' + Math.round(n||0).toLocaleString('en-US');

  // "Not yet scheduled" $ — open, non-report-cat (41-44) tasks in new/inprogress
  // status that have no linked schedule_blocks coverage at all. This deliberately
  // stays OUTSIDE the week/month bubbles above: those are capacity-window
  // figures, this is a standing total, and some real work (e.g. teardown/ship,
  // cat 96) never gets an equipment block in the first place — without this
  // line that value would just be invisible everywhere in the scheduler.
  // Reschedule-flagged blocks never count as coverage — that flag means
  // "needs a new one," so a task/section on one is still genuinely unscheduled.
  const REPORT_CATS_UTIL = new Set(['41','42','43','44']);
  const openProjIdsUtil = new Set(
    (typeof projects !== 'undefined' ? projects : [])
      .filter(p => ((typeof projectInfo !== 'undefined' ? projectInfo[p.id] : null) || {}).status !== 'closed')
      .map(p => p.id)
  );
  const coveredBlocks = schedBlocks.filter(b => b.flag !== 'reschedule');
  const scheduledTaskIds = new Set(coveredBlocks.filter(b => b.taskId).map(b => b.taskId));
  coveredBlocks.filter(b => b.taskIds && b.taskIds.length).forEach(b => b.taskIds.forEach(tid => scheduledTaskIds.add(tid)));
  const scheduledSectionIds = new Set(coveredBlocks.filter(b => b.sectionId).map(b => b.sectionId));
  const unscheduledValue = (typeof taskStore !== 'undefined' ? taskStore : [])
    .filter(t => (t.status === 'new' || t.status === 'inprogress'))
    .filter(t => openProjIdsUtil.has(t.proj))
    .filter(t => !REPORT_CATS_UTIL.has((t.salesCat || '').toString().trim()))
    .filter(t => !scheduledTaskIds.has(t._id))
    .filter(t => !(t.sectionId && scheduledSectionIds.has(t.sectionId)))
    .reduce((s, t) => s + (t.fixedPrice || 0), 0);

  function bubble(label, booked, avail, pct) {
    const clr  = pctColor(pct);
    const fill = Math.min(pct, 100);
    return `<div class="sched-stat-bubble">
      <div class="sched-stat-label">${label}</div>
      <div class="sched-stat-nums">
        <span class="sched-stat-booked">${booked}</span>
        <span class="sched-stat-sep"> / </span>
        <span class="sched-stat-avail">${avail}</span>
        <span class="sched-stat-unit">equip-days</span>
        <span class="sched-stat-pct" style="color:${clr}">${pct}%</span>
      </div>
      <div class="sched-stat-track"><div class="sched-stat-fill" style="width:${fill}%;background:${clr}"></div></div>
    </div>`;
  }

  el.innerHTML =
    bubble('This Week',  weekBooked,      weekAvail,      weekPct) +
    bubble(monthName,    monthBooked,     monthAvail,     monthPct) +
    bubble(nextMonthName, nextMonthBooked, nextMonthAvail, nextMonthPct) +
    `<div style="flex:1 0 100%;display:flex;align-items:center;justify-content:space-between;padding:8px 12px;margin-top:4px;border-top:1px solid var(--border);font-size:12.5px;color:var(--muted)">
      <span>Not yet scheduled (in-progress &amp; new tasks, no lab block)</span>
      <span style="font-weight:600;color:var(--text)">${fmt$(unscheduledValue)}</span>
    </div>`;
}

// ---- Helper: resolve a canvas Y coordinate to a row index, honoring variable row heights ----
// Rows can be taller than rowH when blocks stack in multiple lanes, or when a room
// row has been custom-resized. Uniform-height math (Math.floor(y / rowH)) is wrong
// any time a row above the cursor is taller than rowH, and the error accumulates.
function yToRowIndex(y, rowTops, rowHeights) {
  if (!rowTops || !rowTops.length) return 0;
  if (y < 0) return 0;
  for (let i = 0; i < rowTops.length; i++) {
    if (y < rowTops[i] + rowHeights[i]) return i;
  }
  return rowTops.length - 1;
}

// ---- Canvas drag-to-create ----
function attachCanvasCreateDrag(canvas, rows, range, dayW, hourW, rowH, is1Week, is2Week, rangeStartStr, rowTops, rowHeights) {
  let drag = null;
  let ghost = null;

  canvas.addEventListener('mousedown', e => {
    // Only fire on canvas background — not on bars, handles, or other elements
    if (e.button !== 0) return;
    if (e.target !== canvas && (
      e.target.classList.contains('sched-bar') ||
      e.target.classList.contains('sched-bar-inner') ||
      e.target.classList.contains('sched-bar-handle') ||
      e.target.closest('.sched-bar')
    )) return;

    const scrollEl = document.getElementById('schedCanvasScroll');
    const scrollLeft = scrollEl ? scrollEl.scrollLeft : 0;
    const scrollTop  = scrollEl ? scrollEl.scrollTop  : 0;
    // Use the scroll container's rect — canvas rect shifts as it's larger than the viewport
    const containerRect = scrollEl ? scrollEl.getBoundingClientRect() : canvas.getBoundingClientRect();

    const localX = e.clientX - containerRect.left + scrollLeft;
    const localY = e.clientY - containerRect.top  + scrollTop;

    // Which row? Use variable-height lookup (accounts for stacked lanes and custom row heights)
    const ri = yToRowIndex(localY, rowTops, rowHeights);
    if (ri < 0 || ri >= rows.length) return;
    const row = rows[ri];
    if (!row || row.section === 'divider') return;

    // Which day/time?
    function xToDateHalf(px) {
      const di = Math.floor(px / dayW);
      const fracInDay = (px % dayW) / dayW;
      const d = addDays(range.start, Math.max(0, Math.min(di, range.days - 1)));
      const dateStr = toDateStr(d);
      if (is1Week && hourW > 0) {
        // Snap to nearest hour
        const hr = Math.floor(fracInDay * (17 - 8)) + 8;
        return { dateStr, isHalf: false, hr };
      }
      // 2-week/month: snap to half-day
      const isHalf = fracInDay >= 0.5;
      return { dateStr, isHalf };
    }

    const startSnap = xToDateHalf(localX);

    drag = {
      startX: localX,
      startY: localY,
      rowId: row.rowId,
      rowColor: getCatColor(row.cat || row.rowId),
      startSnap,
      hasMoved: false,
    };
  });

  canvas.addEventListener('mousemove', e => {
    if (!drag) return;
    const scrollEl = document.getElementById('schedCanvasScroll');
    const scrollLeft = scrollEl ? scrollEl.scrollLeft : 0;
    const scrollTop  = scrollEl ? scrollEl.scrollTop  : 0;
    const containerRect = scrollEl ? scrollEl.getBoundingClientRect() : canvas.getBoundingClientRect();
    const localX = e.clientX - containerRect.left + scrollLeft;

    if (!drag.hasMoved && Math.abs(localX - drag.startX) < 8) return;
    drag.hasMoved = true;
    e.preventDefault();

    // Calculate ghost bar position
    const x1 = Math.min(drag.startX, localX);
    const x2 = Math.max(drag.startX, localX);
    const ri = yToRowIndex(drag.startY, rowTops, rowHeights);
    const rTop = rowTops[ri] || 0;
    const rH   = rowHeights[ri] || rowH;

    if (!ghost) {
      ghost = document.createElement('div');
      ghost.style.cssText = `position:absolute;border-radius:5px;pointer-events:none;z-index:50;opacity:0.55;border:2px dashed rgba(255,255,255,0.6);`;
      ghost.style.background = drag.rowColor;
      canvas.appendChild(ghost);
    }
    ghost.style.left   = x1 + 'px';
    ghost.style.width  = Math.max(x2 - x1, 4) + 'px';
    ghost.style.top    = (rTop + 4) + 'px';
    ghost.style.height = (rH - 8) + 'px';
  });

  const finishDrag = e => {
    if (!drag) return;
    if (ghost) { ghost.remove(); ghost = null; }

    if (drag.hasMoved) {
      const scrollEl2 = document.getElementById('schedCanvasScroll');
      const scrollLeft = scrollEl2 ? scrollEl2.scrollLeft : 0;
      const containerRect2 = scrollEl2 ? scrollEl2.getBoundingClientRect() : canvas.getBoundingClientRect();
      const localX = e.clientX - containerRect2.left + scrollLeft;

      // Calculate start and end from drag
      const x1 = Math.min(drag.startX, localX);
      const x2 = Math.max(drag.startX, localX);

      function xToDate(px) {
        const di = Math.max(0, Math.min(Math.floor(px / dayW), range.days - 1));
        const frac = (px % dayW) / dayW;
        const d = addDays(range.start, di);
        const isHalf = frac >= 0.5;
        return { dateStr: toDateStr(d), isHalf };
      }

      const s = xToDate(x1);
      const en = xToDate(x2);

      // Open modal pre-filled
      openSchedModal(null, drag.rowId, s.dateStr, en.dateStr);
    }
    drag = null;
  };

  canvas.addEventListener('mouseup', finishDrag);
}

// ---- Drag ----
function attachBarDrag(bar, block, rows, range, dayW, rowTops, rowHeights) {
  let drag = null;

  bar.addEventListener('mousedown', e => {
    const dir = e.target.dataset.dir;
    if (e.button !== 0) return;

    // Store original dates and half flags — we always calculate delta from these originals
    // Capture the canvas Y position at drag start to track row changes
    const _cScroll = document.getElementById('schedCanvasScroll');
    const _scrollRect = _cScroll ? _cScroll.getBoundingClientRect() : null;
    const _startCanvasY = _scrollRect ? (e.clientY - _scrollRect.top + (_cScroll ? _cScroll.scrollTop : 0)) : e.clientY;

    drag = {
      dir,
      startX:    e.clientX,
      startClientY: e.clientY,
      startCanvasY: _startCanvasY,
      lastSnap:  null,
      lastRowIdx: -1,
      origStart: block.start,
      origEnd:   block.end,
      origStartTime: block.startTime || null,
      origEndTime:   block.endTime   || null,
      origStartHalf: block._startHalf || false,
      origEndHalf:   block._endHalf   || false,
      origRowId: block.rowId || block.cat,
      origCat:   block.cat,
      origRowIdx: rows.findIndex(r => r.rowId === (block.rowId || block.cat)),
      hasMoved:  false,
      currentRowId: block.rowId || block.cat,
      bar,
    };

    const onMove = e => {
      if (!drag) return;
      const px = Math.abs(e.clientX - drag.startX);
      if (!drag.hasMoved && px < 5) return;
      drag.hasMoved = true;
      e.preventDefault();

      // ---- Row tracking (all zoom levels, whole-bar moves only) ----
      if (!drag.dir && drag.origRowIdx >= 0) {
        const _csRowD = document.getElementById('schedCanvasScroll');
        const _crRowD = _csRowD ? _csRowD.getBoundingClientRect() : null;
        const currentCanvasY = _crRowD ? (e.clientY - _crRowD.top + (_csRowD ? _csRowD.scrollTop : 0)) : e.clientY;
        let targetRi = yToRowIndex(currentCanvasY, rowTops, rowHeights);
        targetRi = Math.max(0, Math.min(targetRi, rows.length - 1));
        while (targetRi < rows.length && rows[targetRi].section === 'divider') targetRi++;
        if (targetRi !== drag.lastRowIdx && targetRi < rows.length) {
          drag.lastRowIdx = targetRi;
          const hoverRow = rows[targetRi];
          if (hoverRow && hoverRow.section !== 'divider') {
            drag.currentRowId = hoverRow.rowId;
            block.rowId = hoverRow.rowId;
            block.cat   = hoverRow.cat || hoverRow.rowId;
            const rTop = rowTops[targetRi] || 0;
            const rH   = rowHeights[targetRi] || ROW_H_FIXED;
            const barTop = schedZoom === '1week' ? 4 : Math.floor((rH - BAR_H_FIXED) / 2);
            drag.bar.style.top = (rTop + barTop) + 'px';
            drag.bar.style.background = getCatColor(hoverRow.cat || hoverRow.rowId);
            drag.bar.style.boxShadow = '0 2px 8px ' + getCatColor(hoverRow.cat || hoverRow.rowId) + '66';
          }
        }
      }

      // ---- Snap granularity ----
      // 1-week view: snap to hour grid marks
      // 2-week view: snap to half-days
      // month/quarter: snap to full days
      const is1WeekDrag = schedZoom === '1week';
      const useHalfDay  = schedZoom === 'week';

      if (is1WeekDrag) {
        // Hour-level snap for 1-week view
        const H_START_D = 8, H_END_D = 17, H_COUNT_D = H_END_D - H_START_D;
        const hourW = Math.floor(dayW / H_COUNT_D);
        const rawDeltaH = (e.clientX - drag.startX) / hourW;
        const snappedH  = Math.round(rawDeltaH);

        if (snappedH === drag.lastSnap) return;
        drag.lastSnap = snappedH;

        // Shift a date+time by deltaHours, carrying across day boundaries
        function shiftTime(dateStr, timeStr, deltaHours) {
          const [h, m] = (timeStr || `${H_START_D}:00`).split(':').map(Number);
          const base = h + deltaHours;
          const newDayOffset = Math.floor((base - H_START_D) / H_COUNT_D);
          const newH = H_START_D + ((base - H_START_D) % H_COUNT_D + H_COUNT_D) % H_COUNT_D;
          return {
            dateStr: toDateStr(addDays(parseDate(dateStr), newDayOffset)),
            timeStr: `${String(newH).padStart(2,'0')}:${String(m).padStart(2,'0')}`,
          };
        }

        if (drag.dir === 'left') {
          const ns = shiftTime(drag.origStart, drag.origStartTime || `${H_START_D}:00`, snappedH);
          if (ns.dateStr > drag.origEnd) return;
          block.start     = ns.dateStr;
          block.startTime = ns.timeStr;
        } else if (drag.dir === 'right') {
          const ne = shiftTime(drag.origEnd, drag.origEndTime || `${H_END_D}:00`, snappedH);
          if (ne.dateStr < drag.origStart) return;
          block.end     = ne.dateStr;
          block.endTime = ne.timeStr;
        } else {
          const ns = shiftTime(drag.origStart, drag.origStartTime || `${H_START_D}:00`, snappedH);
          const ne = shiftTime(drag.origEnd,   drag.origEndTime   || `${H_END_D}:00`,   snappedH);
          block.start     = ns.dateStr;
          block.startTime = ns.timeStr;
          block.end       = ne.dateStr;
          block.endTime   = ne.timeStr;
        }
        requestAnimationFrame(renderSched);
        return;
      }

      const snapPx   = dayW / (useHalfDay ? 2 : 1);
      const rawDelta = (e.clientX - drag.startX) / snapPx;
      const snapped  = Math.round(rawDelta);

      if (snapped === drag.lastSnap) return;
      drag.lastSnap = snapped;

      if (!useHalfDay) {
        // Full-day snap — simple date arithmetic
        if (drag.dir === 'left') {
          const ns = toDateStr(addDays(parseDate(drag.origStart), snapped));
          if (ns >= drag.origEnd) return;
          block.start = ns;
        } else if (drag.dir === 'right') {
          const ne = toDateStr(addDays(parseDate(drag.origEnd), snapped));
          if (ne <= drag.origStart) return;
          block.end = ne;
        } else {
          block.start = toDateStr(addDays(parseDate(drag.origStart), snapped));
          block.end   = toDateStr(addDays(parseDate(drag.origEnd),   snapped));
          // Track row for non-half-day views too
          const _cv2 = document.getElementById('schedCanvas');
          const _cs2 = document.getElementById('schedCanvasScroll');
          if (_cv2) {
            const _cr2 = _cv2.getBoundingClientRect();
            const localY2 = e.clientY - _cr2.top + (_cs2 ? _cs2.scrollTop : 0);
            const ri2 = Math.max(0, Math.min(yToRowIndex(localY2, rowTops, rowHeights), rows.length - 1));
            const hoverRow2 = rows[ri2];
            if (hoverRow2 && hoverRow2.section !== 'divider') {
              block.rowId = hoverRow2.rowId;
              block.cat   = hoverRow2.cat || hoverRow2.rowId;
            }
          }
        }
        requestAnimationFrame(renderSched);
        return;
      }

      // Half-day snap for 2-week view.
      // Key insight: start and end have different base semantics —
      //   start (isHalf=false) = start-of-day  → base half-unit = days*2 + 0
      //   start (isHalf=true)  = noon          → base half-unit = days*2 + 1
      //   end   (isHalf=false) = end-of-day    → base half-unit = days*2 + 2
      //   end   (isHalf=true)  = noon          → base half-unit = days*2 + 1
      // This ensures +1 snap from end-of-Monday lands on noon-Tuesday (not noon-Monday).

      const EPOCH = new Date(2000, 0, 1);
      function daysFromEpoch(dateStr) {
        return Math.round((parseDate(dateStr) - EPOCH) / 86400000);
      }
      function fromHalfUnit(u) {
        const d = Math.floor(u / 2);
        const isHalf = (((u % 2) + 2) % 2) === 1;
        const date = new Date(EPOCH);
        date.setDate(date.getDate() + d);
        return { dateStr: toDateStr(date), isHalf };
      }

      const startBase = daysFromEpoch(drag.origStart) * 2 + (drag.origStartHalf ? 1 : 0);
      const endBase   = daysFromEpoch(drag.origEnd)   * 2 + (drag.origEndHalf   ? 1 : 2);

      if (drag.dir === 'left') {
        const nu = startBase + snapped;
        if (nu >= endBase) return; // can't pass end
        const ns = fromHalfUnit(nu);
        block.start      = ns.dateStr;
        block._startHalf = ns.isHalf;
      } else if (drag.dir === 'right') {
        const nu = endBase + snapped;
        if (nu <= startBase) return; // can't pass start
        // Convert back: end half-unit even = end-of-day (isHalf=false), odd = noon (isHalf=true)
        const wholeDays = Math.floor(nu / 2);
        const isEndHalf = (((nu % 2) + 2) % 2) === 1;
        const date = new Date(EPOCH);
        date.setDate(date.getDate() + wholeDays + (isEndHalf ? 0 : -1));
        block.end      = toDateStr(isEndHalf ? date : date);
        // If nu is even, it means end-of-day for the PREVIOUS day boundary
        if (!isEndHalf) {
          // nu is even: e.g. nu=4 means end of day 1 (Tue) = block.end=Tue, isHalf=false
          const d2 = new Date(EPOCH);
          d2.setDate(d2.getDate() + nu/2 - 1);
          block.end      = toDateStr(d2);
          block._endHalf = false;
        } else {
          block._endHalf = true;
        }
      } else {
        // Move whole bar — also track vertical row changes
        if (!drag.dir) {
          const _cv = document.getElementById('schedCanvas');
          const _cs = document.getElementById('schedCanvasScroll');
          if (_cv) {
            const _cr = _cv.getBoundingClientRect();
            const localY = e.clientY - _cr.top + (_cs ? _cs.scrollTop : 0);
            const ri = Math.max(0, Math.min(yToRowIndex(localY, rowTops, rowHeights), rows.length - 1));
            const hoverRow = rows[ri];
            if (hoverRow && hoverRow.section !== 'divider' && hoverRow.rowId !== drag.currentRowId) {
              drag.currentRowId = hoverRow.rowId;
              block.rowId = hoverRow.rowId;
              block.cat   = hoverRow.cat || hoverRow.rowId;
            }
          }
        }
        // Move whole bar
        const ns = fromHalfUnit(startBase + snapped);
        const endHalfUnit = endBase + snapped;
        const wholeDays = Math.floor(endHalfUnit / 2);
        const isEndHalf = (((endHalfUnit % 2) + 2) % 2) === 1;
        block.start      = ns.dateStr;
        block._startHalf = ns.isHalf;
        if (!isEndHalf) {
          const d2 = new Date(EPOCH);
          d2.setDate(d2.getDate() + endHalfUnit/2 - 1);
          block.end      = toDateStr(d2);
          block._endHalf = false;
        } else {
          const d2 = new Date(EPOCH);
          d2.setDate(d2.getDate() + wholeDays);
          block.end      = toDateStr(d2);
          block._endHalf = true;
        }
      }

      requestAnimationFrame(renderSched);
    };

    const onUp = e => {
      if (drag) {
        if (drag.hasMoved) {
          schedSaveBlock(block).then(() => renderSched());
          if (block.projId && typeof refreshScheduleStatus === 'function') refreshScheduleStatus(block.projId);
          if (block.projId && typeof computeAndApplyJobStatus === 'function') computeAndApplyJobStatus(block.projId);
        } else {
          if (!schedReadOnly) openSchedModal(block.id);
        }
        drag = null;
      }
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
    };

    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
  });
}

// ---- Scroll sync ----
function syncSchedScroll() {
  const hScroll = document.getElementById('schedHeaderScroll');
  const cScroll = document.getElementById('schedCanvasScroll');
  const labels  = document.getElementById('schedRowLabels');
  if (!hScroll || !cScroll) return;

  // Scroll sync between sidebar (labels) and main canvas.
  // Only the pane the user is actually scrolling (the "driver") moves the
  // other one. The follower never pushes back — when it did, it cancelled the
  // browser's smooth scrolling and the grid stalled short of the top/bottom.
  let _driver = cScroll;
  const drivenByCanvas = () => { _driver = cScroll; };
  const drivenByLabels = () => { _driver = labels; };

  cScroll.onwheel = cScroll.ontouchstart = cScroll.onpointerdown = cScroll.onkeydown = drivenByCanvas;
  cScroll.onscroll = () => {
    hScroll.scrollLeft = cScroll.scrollLeft;
    if (labels && _driver === cScroll) labels.scrollTop = cScroll.scrollTop;
  };

  if (labels) {
    // Match the grid's horizontal scrollbar so the last rows line up too
    labels.style.paddingBottom = (cScroll.offsetHeight - cScroll.clientHeight) + 'px';
    labels.onwheel = labels.ontouchstart = labels.onpointerdown = labels.onkeydown = drivenByLabels;
    labels.onscroll = () => {
      if (_driver === labels) cScroll.scrollTop = labels.scrollTop;
    };
  }
  const range = getSchedRange();
  const dayW  = getEffectiveDayW(schedZoom, getSchedRange().days);
  const todayOff = diffDays(toDateStr(range.start), todayStr());
  if (todayOff > 0 && todayOff < range.days) {
    setTimeout(() => { cScroll.scrollLeft = Math.max(0, todayOff * dayW - 150); }, 10);
  }
}

// ---- Tooltip ----
function showSchedTooltip(block, e) {
  const days = diffDays(block.start, block.end) + 1;
  const lines = buildBlockDisplayLines(block, { includeLabel: true });
  const tt = document.getElementById('schedTooltip');
  tt.innerHTML = lines.map((l,i) => i===0 ? `<strong>${l}</strong>` : `<span style="opacity:.85">${l}</span>`).join('<br>') +
    `<br><span style="opacity:.6;font-size:10.5px">${block.start} \u2192 ${block.end} \u00B7 ${days}d</span>`;
  tt.style.display = 'block';
  moveSchedTooltip(e);
}
function moveSchedTooltip(e) {
  const tt = document.getElementById('schedTooltip');
  // Hide tooltip if hovering near a resize handle so it doesn't block dragging
  const target = e.target;
  if (target && (target.dataset.dir === 'left' || target.dataset.dir === 'right' ||
      target.classList.contains('sched-bar-handle'))) {
    tt.style.display = 'none';
    return;
  }
  // Also hide if near left or right edge of bar — a fixed 18px each side
  // works fine on wide room/project bars, but eats almost the entire width
  // of a narrow half-day employee bar, leaving only a sliver in dead center
  // where the tooltip would ever show. Scale the dead zone to bar width
  // instead, so at least half the bar stays hoverable no matter how narrow.
  const bar = target && target.closest ? target.closest('.sched-bar') : null;
  if (bar) {
    const rect = bar.getBoundingClientRect();
    const edgeZone = Math.min(18, rect.width * 0.2);
    const fromLeft  = e.clientX - rect.left;
    const fromRight = rect.right - e.clientX;
    if (fromLeft < edgeZone || fromRight < edgeZone) { tt.style.display = 'none'; return; }
  }
  tt.style.left = (e.clientX + 14) + 'px';
  tt.style.top  = (e.clientY - 50) + 'px';
}
function hideSchedTooltip() {
  const tt = document.getElementById('schedTooltip');
  if (tt) tt.style.display = 'none';
}

// ---- Legend ----
function renderSchedLegend() {
  // No-op — legend is now a popup via openSchedLegend()
}

// ---- Legend popup ----
window.openSchedLegend = function() {
  const popup = document.getElementById('schedLegendPopup');
  const body  = document.getElementById('schedLegendBody');
  if (!popup || !body) return;

  function swatch(color, label) {
    return `<div class="sched-legend-item">
      <div class="sched-legend-swatch" style="background:${color}"></div>
      <span class="sched-legend-label">${label}</span>
    </div>`;
  }
  function section(title, items) {
    return `<div class="sched-legend-section">
      <div class="sched-legend-section-title">${title}</div>
      <div class="sched-legend-items">${items}</div>
    </div>`;
  }

  const overrideItems = [
    swatch(sc('reschedule'),       'Reschedule'),
    swatch(sc('tentative'),        'Tentative'),
    swatch(sc('setup'),            'Setup'),
    swatch(sc('teardown'),         'Teardown'),
    swatch(sc('dcas_no_wit_no'),   'DCAS No / Witness No'),
    swatch(sc('dcas_no_wit_yes'),  'DCAS No / Witness Yes'),
    swatch(sc('dcas_yes_wit_no'),  'DCAS Yes / Witness No'),
    swatch(sc('dcas_yes_wit_yes'), 'DCAS Yes / Witness Yes'),
  ].join('');

  const empItems = [
    swatch('#43a047', 'Vacation'),
    swatch('#e91e9e', 'Sick'),
    swatch('#3a7fd4', 'Working'),
    swatch('#64748b', 'Out of Office'),
  ].join('');

  body.innerHTML =
    section('Status Overrides', overrideItems) +
    section('Employee Events', empItems);

  popup.classList.add('open');
};

window.closeSchedLegend = function() {
  const popup = document.getElementById('schedLegendPopup');
  if (popup) popup.classList.remove('open');
};

// ---- Navigation ----
window.schedNav = function(dir) {
  schedOffset += dir;
  if (schedView === 'calendar') renderSchedCalendar(); else renderSched();
};
window.schedGoToday = function() {
  schedOffset = 0;
  if (schedView === 'calendar') renderSchedCalendar(); else renderSched();
};

// ---- Jump to an arbitrary date (click the range label) ----
// Converts the picked date into the correct schedOffset for the active zoom.
// Works in both views — calendar view always runs at month zoom.
window.schedJumpToDate = function(dateStr) {
  if (!dateStr) return;
  // Parse YYYY-MM-DD as a local date (avoid UTC shift from new Date(str))
  const [y, m, d] = dateStr.split('-').map(Number);
  if (!y || !m || !d) return;
  const picked = new Date(y, m - 1, d); picked.setHours(0,0,0,0);
  const today  = new Date();          today.setHours(0,0,0,0);

  if (schedZoom === 'month') {
    schedOffset = (picked.getFullYear()*12 + picked.getMonth())
                - (today.getFullYear()*12  + today.getMonth());
  } else if (schedZoom === 'quarter') {
    const pickedQ = Math.floor(picked.getMonth()/3);
    const todayQ  = Math.floor(today.getMonth()/3);
    schedOffset = (picked.getFullYear()*4 + pickedQ)
                - (today.getFullYear()*4  + todayQ);
  } else {
    // 1week (7-day) or week (14-day) — measure from this week's Monday
    // to the Monday of the picked date's week, in whole periods.
    const periodDays = (schedZoom === '1week') ? 7 : 14;
    const mondayOf = (dt) => {
      const dow = dt.getDay(); const diff = (dow + 6) % 7;
      return addDays(dt, -diff);
    };
    const todayMon  = mondayOf(today);
    const pickedMon = mondayOf(picked);
    const weeksApart = Math.round((pickedMon - todayMon) / 86400000 / 7);
    // For 2-week zoom, two calendar weeks share one offset step.
    schedOffset = (periodDays === 7)
      ? weeksApart
      : Math.floor(weeksApart / 2);
  }
  if (schedView === 'calendar') renderSchedCalendar(); else renderSched();
};

// ---- Jump popup (year arrows, month grid, typed date) ----
// Opened by clicking the range label, in Gantt or Calendar view. Year arrows
// only change the popup; the schedule moves when a month is picked or a typed
// date is confirmed (Enter or Go), so it doesn't jump around mid-typing.
let schedJumpYear = null;

function schedCloseJump() {
  const pop = document.getElementById('schedJumpPopup');
  if (pop) pop.remove();
  document.removeEventListener('mousedown', schedJumpOutside, true);
  document.removeEventListener('keydown', schedJumpEsc);
  window.removeEventListener('resize', schedCloseJump);
}
function schedJumpOutside(e) {
  const pop = document.getElementById('schedJumpPopup');
  if (pop && pop.contains(e.target)) return;
  // The label toggles the popup itself — closing here would just reopen it
  if (e.target.closest && e.target.closest('#schedRangeLabel')) return;
  schedCloseJump();
}
function schedJumpEsc(e) { if (e.key === 'Escape') schedCloseJump(); }

function schedRenderJumpMonths() {
  const grid = document.getElementById('schedJumpMonths');
  if (!grid) return;
  document.getElementById('schedJumpYear').textContent = schedJumpYear;
  const range = getSchedRange();
  const end   = addDays(range.start, range.days - 1);
  const first = range.start.getFullYear() * 12 + range.start.getMonth();
  const last  = end.getFullYear() * 12 + end.getMonth();
  const now   = new Date();
  const nowM  = now.getFullYear() * 12 + now.getMonth();
  grid.innerHTML = '';
  for (let m = 0; m < 12; m++) {
    const idx = schedJumpYear * 12 + m;
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'sched-jump-month' + (idx >= first && idx <= last ? ' viewing' : '') + (idx === nowM ? ' now' : '');
    b.textContent = new Date(2000, m, 1).toLocaleString('default', { month: 'short' });
    b.onclick = () => {
      const ds = `${schedJumpYear}-${String(m + 1).padStart(2, '0')}-01`;
      schedCloseJump();
      schedJumpToDate(ds);
    };
    grid.appendChild(b);
  }
}

function schedJumpTyped() {
  const inp = document.getElementById('schedJumpInput');
  if (!inp || !inp.value) { if (inp) inp.focus(); return; } // incomplete date
  let [y, m, d] = inp.value.split('-').map(Number);
  if (y < 100) y += 2000; // typed a 2-digit year
  if (y < 1900 || y > 2999) { inp.focus(); return; }
  const ds = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  schedCloseJump();
  schedJumpToDate(ds);
}

window.schedOpenDatePicker = function() {
  if (document.getElementById('schedJumpPopup')) { schedCloseJump(); return; }
  const label = document.getElementById('schedRangeLabel');
  if (!label) return;
  const s = getSchedRange().start;
  schedJumpYear = s.getFullYear();

  const pop = document.createElement('div');
  pop.id = 'schedJumpPopup';
  pop.className = 'sched-jump-popup';
  pop.innerHTML = `
    <div class="sched-jump-yearrow">
      <button type="button" class="sched-nav-btn" id="schedJumpPrevYear" title="Previous year" aria-label="Previous year">&#x2039;</button>
      <span class="sched-jump-year" id="schedJumpYear"></span>
      <button type="button" class="sched-nav-btn" id="schedJumpNextYear" title="Next year" aria-label="Next year">&#x203A;</button>
    </div>
    <div class="sched-jump-months" id="schedJumpMonths"></div>
    <div class="sched-jump-typed">
      <input type="date" id="schedJumpInput" max="2999-12-31" aria-label="Type a date">
      <button type="button" class="sched-today-btn" id="schedJumpGo">Go</button>
    </div>`;
  document.body.appendChild(pop);

  document.getElementById('schedJumpPrevYear').onclick = () => { schedJumpYear--; schedRenderJumpMonths(); };
  document.getElementById('schedJumpNextYear').onclick = () => { schedJumpYear++; schedRenderJumpMonths(); };
  document.getElementById('schedJumpGo').onclick = schedJumpTyped;
  const inp = document.getElementById('schedJumpInput');
  inp.value = `${s.getFullYear()}-${String(s.getMonth()+1).padStart(2,'0')}-${String(s.getDate()).padStart(2,'0')}`;
  inp.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); schedJumpTyped(); } };
  schedRenderJumpMonths();

  const r = label.getBoundingClientRect();
  const left = r.left + r.width / 2 - pop.offsetWidth / 2;
  pop.style.left = Math.max(8, Math.min(left, window.innerWidth - pop.offsetWidth - 8)) + 'px';
  pop.style.top  = (r.bottom + 8) + 'px';

  document.addEventListener('mousedown', schedJumpOutside, true);
  document.addEventListener('keydown', schedJumpEsc);
  window.addEventListener('resize', schedCloseJump);
  inp.focus();
};
window.setSchedZoom = function(z, btn) {
  schedZoom = z; schedOffset = 0;
  // Only clear active on the gantt zoom group, not the view-mode buttons
  const zoomGroup = document.getElementById('schedGanttZoomGroup');
  if (zoomGroup) zoomGroup.querySelectorAll('.sched-zoom-btn').forEach(b => b.classList.remove('active'));
  btn.classList.add('active');
  renderSched();
};

// ---- Modal ----
window.openSchedModal = function(blockId, preselCat, clickedDate, prefilledEnd) {
  if (schedReadOnly) return; // view-only users cannot create or edit blocks
  // For new blocks: use preselCat if given, keep existing selection, or default to first room
  if (!blockId) {
    schedSelectedCat = preselCat || schedSelectedCat || SCHED_ROWS[0].rowId;
  }
  schedSelectedProjId = null;

  document.getElementById('schedEditId').value = blockId || '';
  document.getElementById('schedModalTitle').textContent = blockId ? 'Edit Schedule Block' : 'New Schedule Block';
  document.getElementById('schedDeleteBtn').style.display = blockId ? '' : 'none';
  document.getElementById('schedProjSearch').value = '';
  const clrBtn = document.getElementById('schedProjClearBtn');
  if (clrBtn) clrBtn.style.display = 'none';
  const dd = document.getElementById('schedProjDD');
  if (dd) { dd.style.display = 'none'; dd.innerHTML = ''; }
  document.getElementById('schedProjPreview').style.display = 'none';
  document.getElementById('schedTaskSection').style.display = 'none';
  document.getElementById('schedTaskList').innerHTML = '';
  const _mgmtLinkReset = document.getElementById('schedManageSectionsLink');
  if (_mgmtLinkReset) _mgmtLinkReset.style.display = 'none';
  const _dupWarnReset = document.getElementById('schedDupWarning');
  if (_dupWarnReset) { _dupWarnReset.style.display = 'none'; _dupWarnReset.innerHTML = ''; }
  schedPickerCollapsed = new Set();
  _schedProjDDOpen = false;
  schedSelectedTaskId = null;
  schedSelectedSectionId = null;
  schedSelectedTaskIds = [];
  schedMultiSelectMode = false;
  schedFlag = null;
  updateFlagUI();
  const empPicker = document.getElementById('schedEmpPicker');
  if (empPicker) {
    empPicker.innerHTML = '<option value="">— select employee —</option>' +
      (typeof employees !== 'undefined' ? employees : [])
        .filter(e => e.isActive !== false && e.name)
        .map(e => `<option value="${e.id}">${e.name}</option>`).join('');
  }

  if (blockId) {
    const blk = schedBlocks.find(b => b.id === blockId);
    if (blk) {
      schedSelectedCat    = blk.rowId || blk.cat;
      schedSelectedProjId = blk.projId || null;
      document.getElementById('schedStartDate').value = blk.start;
      document.getElementById('schedEndDate').value   = blk.end;
      document.getElementById('schedStartTime').value = blk.startTime || '';
      document.getElementById('schedEndTime').value   = blk.endTime   || '';
      document.getElementById('schedLabel').value     = blk.label || '';
      schedSelectedTaskId = blk.taskId || null;
      schedSelectedSectionId = blk.sectionId || null;
      schedSelectedTaskIds = (blk.taskIds && blk.taskIds.length) ? blk.taskIds.slice() : [];
      schedMultiSelectMode = schedSelectedTaskIds.length > 0;
      schedFlag = blk.flag || null;
      updateFlagUI();
      // Restore type/employee
      const isEmpBlock = !!(blk.empId || blk.empEventType);
      const typeEl = document.getElementById('schedBlockType');
      if (typeEl) typeEl.value = isEmpBlock ? 'employee' : 'room';
      const empPkr = document.getElementById('schedEmpPicker');
      if (empPkr && blk.empId) empPkr.value = blk.empId;
      const evtEl = document.getElementById('schedEmpEventType');
      if (evtEl) evtEl.value = blk.empEventType || '';
      schedBlockTypeChanged();
      if (blk.projId) {
        const pi = getProjInfo(blk.projId);
        if (pi) {
          document.getElementById('schedProjSearch').value = (pi.proj.emoji||'') + ' ' + pi.proj.name;
          updateSchedProjPreview(blk.projId);
          renderSchedTaskList(blk.projId);
        }
      }
    }
  } else {
    const s = clickedDate || todayStr();
    const e = prefilledEnd || clickedDate || toDateStr(addDays(new Date(), 6));
    document.getElementById('schedStartDate').value = s;
    document.getElementById('schedEndDate').value   = e;
    document.getElementById('schedStartTime').value = '';
    document.getElementById('schedEndTime').value   = '';
    document.getElementById('schedLabel').value     = '';
    const typeEl2 = document.getElementById('schedBlockType');
    if (typeEl2) typeEl2.value = 'room';
    const evtEl2 = document.getElementById('schedEmpEventType');
    if (evtEl2) evtEl2.value = '';
    schedBlockTypeChanged();
  }

  // If preselCat is an employee row, auto-switch to employee mode
  if (schedSelectedCat && schedSelectedCat.startsWith('emp_')) {
    const empId = schedSelectedCat.replace('emp_', '');
    const typeEl = document.getElementById('schedBlockType');
    if (typeEl) typeEl.value = 'employee';
    const empPkr = document.getElementById('schedEmpPicker');
    if (empPkr) empPkr.value = empId;
    schedBlockTypeChanged();
  }
  renderSchedCatList();
  _schedDateSnap = null; // fresh baseline for this modal — never compare against the previous block
  schedDateChanged();
  // Initialize DCAS override dropdown
  const dcasOvEl = document.getElementById('schedDcasOverride');
  const DCAS_FLAGS = ['dcas_no_wit_no','dcas_no_wit_yes','dcas_yes_wit_no','dcas_yes_wit_yes'];
  if (dcasOvEl) dcasOvEl.value = (blockId && schedFlag && DCAS_FLAGS.includes(schedFlag)) ? schedFlag : '';
  updateSchedColorStatus();
  document.getElementById('schedModal').classList.add('open');
};

window.closeSchedModal = function() {
  document.getElementById('schedModal').classList.remove('open');
  document.getElementById('schedProjDD').innerHTML = '';
};

function renderSchedCatList() {
  const sel = document.getElementById('schedRoomSelect');
  if (!sel) return;
  sel.innerHTML = '<option value="">— select room —</option>' +
    SCHED_ROWS.map(row =>
      `<option value="${row.rowId}"${row.rowId === schedSelectedCat ? ' selected' : ''}>${row.label}</option>`
    ).join('');
}

window.selectSchedCat = function(cat) {
  schedSelectedCat = cat || null;
};

// ---- Project picker in modal ----
// ---- Project dropdown (jitter-free: mousedown prevents blur, blur hides with delay) ----
let _schedProjDDOpen = false;

window.schedProjMousedown = function(e) {
  // Toggle on click of the input when already focused
  if (document.activeElement === e.target && _schedProjDDOpen) {
    // clicking the already-focused input — leave open
    return;
  }
  filterSchedProjDD(e.target.value);
};

window.schedProjBlur = function() {
  // Small delay so a mousedown on a list item can fire before we hide
  setTimeout(() => {
    const dd = document.getElementById('schedProjDD');
    if (dd) { dd.style.display = 'none'; _schedProjDDOpen = false; }
  }, 150);
};

window.filterSchedProjDD = function(q) {
  const dd = document.getElementById('schedProjDD');
  if (!dd) return;
  const inp = document.getElementById('schedProjSearch');
  // Only show if input is focused or being interacted with
  if (document.activeElement !== inp && !inp) return;

  const allP = typeof projects !== 'undefined' ? projects : [];
  const filtered = q
    ? allP.filter(p => (p.name||'').toLowerCase().includes(q.toLowerCase()))
    : allP;

  if (filtered.length === 0) {
    dd.innerHTML = '<div style="padding:8px 12px;font-size:12px;color:var(--muted)">No matching projects</div>';
  } else {
    dd.innerHTML = filtered.map(p => {
      const sel = p.id === schedSelectedProjId;
      return `<div class="sched-proj-opt${sel?' selected':''}"
        onmousedown="event.preventDefault();selectSchedLinkedProj('${p.id}')">
        <div class="sched-proj-opt-name">${p.emoji||''} ${p.name}</div>
        <div class="sched-proj-opt-check">&#x2713;</div>
      </div>`;
    }).join('');
  }
  dd.style.display = 'block';
  _schedProjDDOpen = true;
};

window.selectSchedLinkedProj = function(projId) {
  schedSelectedProjId = projId;
  schedSelectedTaskId = null;  // reset task when project changes
  schedSelectedSectionId = null;
  schedSelectedTaskIds = [];
  schedMultiSelectMode = false;
  const pi = getProjInfo(projId);
  if (pi) document.getElementById('schedProjSearch').value = (pi.proj.emoji||'') + ' ' + pi.proj.name;
  const dd = document.getElementById('schedProjDD');
  if (dd) { dd.style.display = 'none'; _schedProjDDOpen = false; }
  updateSchedProjPreview(projId);
  renderSchedTaskList(projId);
  updateSchedColorStatus();
  document.getElementById('schedProjSearch')?.focus();
  // Show clear button
  const clrBtn = document.getElementById('schedProjClearBtn');
  if (clrBtn) clrBtn.style.display = '';
};

window.clearSchedLinkedProj = function() {
  schedSelectedProjId = null;
  schedSelectedTaskId = null;
  schedSelectedSectionId = null;
  schedSelectedTaskIds = [];
  schedMultiSelectMode = false;
  document.getElementById('schedProjSearch').value = '';
  document.getElementById('schedProjPreview').style.display = 'none';
  document.getElementById('schedTaskSection').style.display = 'none';
  document.getElementById('schedTaskList').innerHTML = '';
  const _mgmtLinkClr = document.getElementById('schedManageSectionsLink');
  if (_mgmtLinkClr) _mgmtLinkClr.style.display = 'none';
  const _dupWarnClr = document.getElementById('schedDupWarning');
  if (_dupWarnClr) { _dupWarnClr.style.display = 'none'; _dupWarnClr.innerHTML = ''; }
  const clrBtn = document.getElementById('schedProjClearBtn');
  if (clrBtn) clrBtn.style.display = 'none';
  document.getElementById('schedProjSearch').focus();
};

function updateSchedProjPreview(projId) {
  const preview = document.getElementById('schedProjPreview');
  const clrBtn  = document.getElementById('schedProjClearBtn');
  if (!projId) {
    if (preview) preview.style.display = 'none';
    if (clrBtn)  clrBtn.style.display  = 'none';
    return;
  }
  const pi = getProjInfo(projId);
  if (!pi) {
    if (preview) preview.style.display = 'none';
    if (clrBtn)  clrBtn.style.display  = 'none';
    return;
  }
  const { proj, info } = pi;
  const rows = [];
  rows.push(`<strong>${proj.emoji||''} ${proj.name}</strong>`);
  if (info.client)           rows.push(`\uD83C\uDFE2 Customer: ${info.client}`);
  if (info.dcas)             rows.push(`DCAS: ${info.dcas}`);
  if (info.customerWitness)  rows.push(`\uD83D\uDC64 Witness: ${info.customerWitness}`);
  if (preview) { preview.innerHTML = rows.join('<br>'); preview.style.display = 'block'; }
  if (clrBtn)  clrBtn.style.display = '';
}

// One-time style injection for the sectioned task/section picker in the
// Edit Schedule Block modal — mirrors the Tasks tab's section stripe/chevron
// look (see tasks.js SECTION_PALETTE) so a section reads as the same kind of
// grouping in both places.
const schedSecPickerStyle = document.createElement('style');
schedSecPickerStyle.textContent = `
  .sched-sec-header{display:flex;align-items:center;gap:6px;padding:7px 10px;border-radius:6px;cursor:pointer;transition:background var(--transition);margin-top:4px;}
  .sched-sec-header:hover{background:var(--surface3);}
  .sched-sec-header.selected{background:var(--amber-glow);outline:1.5px solid var(--amber-dim);}
  .sched-sec-chevron{font-size:10px;color:var(--muted);flex-shrink:0;width:12px;text-align:center;transition:transform .12s;cursor:pointer;}
  .sched-sec-chevron.open{transform:rotate(90deg);}
  .sched-sec-name{font-size:12.5px;font-weight:700;flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
  .sched-sec-count{font-size:10.5px;color:var(--muted);flex-shrink:0;}
  .sched-sec-tasks{padding-left:14px;}
  .sched-sec-divider{padding:10px 12px 4px;font-size:9.5px;font-weight:700;letter-spacing:1px;text-transform:uppercase;color:var(--muted);}
`;
document.head.appendChild(schedSecPickerStyle);

const SCHED_SECTION_PALETTE = ['#1D9E75', '#D4537E', '#534AB7', '#D85A30', '#378ADD'];
let schedPickerCollapsed = new Set(); // sectionIds collapsed in the current modal session

function renderSchedTaskList(projId) {
  const section  = document.getElementById('schedTaskSection');
  const listEl   = document.getElementById('schedTaskList');
  if (!section || !listEl) return;

  const EXCLUDED      = ['complete','billed','cancelled'];
  const NAME_EXCLUDE  = ['procedure','report'];  // hide tasks whose name contains these words
  const STATUS_LABELS = { new:'New', inprogress:'In Progress', prohold:'Pro Hold' };
  const STATUS_COLORS = { new:'#7a7a85', inprogress:'var(--green)', prohold:'var(--amber)' };

  const tasks = (typeof taskStore !== 'undefined' ? taskStore : [])
    .filter(t => {
      if (t.proj !== projId) return false;
      if (EXCLUDED.includes(t.status||'')) return false;
      const nameLower = (t.name||'').toLowerCase();
      if (NAME_EXCLUDE.some(kw => nameLower.includes(kw))) return false;
      return true;
    });

  const mgmtLink = document.getElementById('schedManageSectionsLink');
  if (mgmtLink) mgmtLink.style.display = '';

  // Multi-select toggle — lives at the top of the picker, right under the
  // "Task" label. Off by default (today's single-task/section behavior,
  // used by most jobs); on, task clicks become checkboxes that accumulate
  // into schedSelectedTaskIds instead of picking one thing.
  const multiToggleHtml = `<div style="display:flex;align-items:center;justify-content:flex-end;gap:6px;margin-bottom:6px;">
    <span style="font-size:11px;color:var(--muted);cursor:pointer;user-select:none;" onclick="toggleSchedMultiSelect('${projId}')">
      <span style="display:inline-block;width:28px;height:15px;border-radius:8px;background:${schedMultiSelectMode?'var(--amber)':'var(--border)'};position:relative;vertical-align:middle;margin-right:5px;transition:background .12s;">
        <span style="display:block;width:11px;height:11px;border-radius:50%;background:#fff;position:absolute;top:2px;left:${schedMultiSelectMode?'15px':'2px'};transition:left .12s;"></span>
      </span>Select multiple tasks
    </span>
  </div>`;

  if (tasks.length === 0) {
    section.style.display = 'block';
    listEl.innerHTML = multiToggleHtml + '<div style="padding:10px 12px;font-size:12px;color:var(--muted)">No active tasks for this project</div>';
    return;
  }
  section.style.display = 'block';

  // Tasks already covered by a DIFFERENT active block (single-task, multi-task,
  // or via a section) shouldn't be offered again — that's what caused Scott to
  // keep seeing task 1 in the picker after it was already scheduled. Reschedule-
  // flagged blocks don't count as coverage here either, same rule as everywhere
  // else: that flag means "needs a new one," so the task should still be pickable.
  const editId = document.getElementById('schedEditId').value;
  const coverageByTask = {};
  schedBlocks
    .filter(b => b.id !== editId && b.flag !== 'reschedule')
    .forEach(b => {
      if (b.taskId && !coverageByTask[b.taskId]) coverageByTask[b.taskId] = { date: b.start, blockId: b.id };
      if (b.taskIds) b.taskIds.forEach(tid => { if (!coverageByTask[tid]) coverageByTask[tid] = { date: b.start, blockId: b.id }; });
      if (b.sectionId) {
        tasks.filter(t => t.sectionId === b.sectionId).forEach(t => {
          if (!coverageByTask[t._id]) coverageByTask[t._id] = { date: b.start, blockId: b.id };
        });
      }
    });
  const schedShortDate = dateStr => {
    if (!dateStr) return '';
    const [y,m,d] = dateStr.split('-').map(Number);
    return new Date(y, m-1, d).toLocaleString('default', { month: 'short', day: 'numeric' });
  };

  const taskRowHtml = t => {
    const covered = coverageByTask[t._id];
    const stLbl  = STATUS_LABELS[t.status] || t.status || 'New';
    const stClr  = STATUS_COLORS[t.status] || '#888';
    const lineNo = t.taskNum ? `#${t.taskNum}` : '—';

    if (covered) {
      return `<div class="sched-proj-opt" style="opacity:0.55;cursor:not-allowed" title="Already scheduled — ${schedShortDate(covered.date)}">
        <div style="display:flex;flex-direction:column;gap:1px;flex:1;min-width:0;">
          <div style="display:flex;align-items:center;gap:6px;">
            <span style="font-family:'JetBrains Mono',monospace;font-size:10px;color:var(--muted);flex-shrink:0">${lineNo}</span>
            <span style="font-size:12.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${t.name}</span>
          </div>
          <div style="display:flex;align-items:center;gap:4px;padding-left:2px;">
            <span style="font-size:10px;font-weight:600;color:${stClr};background:${stClr}18;padding:1px 6px;border-radius:4px;">${stLbl}</span>
          </div>
        </div>
        <span style="font-size:10px;font-weight:600;color:var(--blue);background:rgba(55,138,221,0.14);padding:2px 8px;border-radius:4px;white-space:nowrap;flex-shrink:0;">${schedShortDate(covered.date)}</span>
      </div>`;
    }

    const sel    = schedMultiSelectMode ? schedSelectedTaskIds.includes(t._id) : (t._id === schedSelectedTaskId);
    const checkGlyph = schedMultiSelectMode
      ? `<div class="sched-proj-opt-check" style="display:${sel?'block':'none'}">${sel?'&#x2611;':'&#x2610;'}</div>`
      : `<div class="sched-proj-opt-check">&#x2713;</div>`;
    return `<div class="sched-proj-opt${sel?' selected':''}" onclick="selectSchedTask('${t._id}')">
      <div style="display:flex;flex-direction:column;gap:1px;flex:1;min-width:0;">
        <div style="display:flex;align-items:center;gap:6px;">
          <span style="font-family:'JetBrains Mono',monospace;font-size:10px;color:var(--muted);flex-shrink:0">${lineNo}</span>
          <span style="font-size:12.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${t.name}</span>
        </div>
        <div style="display:flex;align-items:center;gap:4px;padding-left:2px;">
          <span style="font-size:10px;font-weight:600;color:${stClr};background:${stClr}18;padding:1px 6px;border-radius:4px;">${stLbl}</span>
        </div>
      </div>
      ${checkGlyph}
    </div>`;
  };


  // Group by section, same strict-membership rule as the Tasks tab: a task
  // only belongs under a section if sectionId points to a real section for
  // this project; everything else falls into Unsectioned at the bottom.
  const sections = (typeof sectionStore !== 'undefined' ? sectionStore : [])
    .filter(s => s.projId === projId)
    .sort((a,b) => (a.taskNum||0) - (b.taskNum||0));

  if (sections.length === 0) {
    listEl.innerHTML = multiToggleHtml + tasks.slice().sort((a,b) => (a.taskNum||0) - (b.taskNum||0)).map(taskRowHtml).join('');
    renderSchedDupWarning(projId);
    return;
  }

  const secColor = {};
  sections.forEach((s,i) => { secColor[s._id] = SCHED_SECTION_PALETTE[i % SCHED_SECTION_PALETTE.length]; });
  const validSecIds = new Set(sections.map(s => s._id));
  const bySec = new Map();
  const unsectioned = [];
  tasks.forEach(t => {
    if (t.sectionId && validSecIds.has(t.sectionId)) {
      if (!bySec.has(t.sectionId)) bySec.set(t.sectionId, []);
      bySec.get(t.sectionId).push(t);
    } else {
      unsectioned.push(t);
    }
  });
  // Match the Tasks tab's ordering — within each group, sort by task number.
  // taskStore isn't guaranteed to come back in taskNum order, so without this
  // a section's tasks render in whatever order they happened to load in.
  bySec.forEach(arr => arr.sort((a,b) => (a.taskNum||0) - (b.taskNum||0)));
  unsectioned.sort((a,b) => (a.taskNum||0) - (b.taskNum||0));

  let html = multiToggleHtml;
  sections.forEach(s => {
    const members = bySec.get(s._id) || [];
    if (!members.length) return; // no open tasks in this section — nothing to schedule
    const sel = !schedMultiSelectMode && s._id === schedSelectedSectionId;
    const collapsed = schedPickerCollapsed.has(s._id);
    const stripe = secColor[s._id] || 'transparent';
    // In multi-select mode, a section header only collapses/expands — "pick
    // the whole section in one click" doesn't apply once you're hand-picking
    // individual tasks, so its click handler and checkmark are dropped.
    const headerClick = schedMultiSelectMode ? '' : ` onclick="selectSchedSection('${s._id}','${projId}')"`;
    html += `<div class="sched-sec-header${sel?' selected':''}" style="box-shadow: inset 3px 0 0 0 ${stripe};${schedMultiSelectMode?'cursor:default;':''}"${headerClick}>
      <span class="sched-sec-chevron${collapsed?'':' open'}" onclick="toggleSchedSecCollapse(event,'${s._id}','${projId}')">&#x25B6;</span>
      <span class="sched-sec-name">${s.name}</span>
      <span class="sched-sec-count">${members.length} task${members.length!==1?'s':''}</span>
      ${schedMultiSelectMode ? '' : `<div class="sched-proj-opt-check" style="display:${sel?'block':'none'}">&#x2713;</div>`}
    </div>`;
    if (!collapsed) {
      html += `<div class="sched-sec-tasks">${members.map(taskRowHtml).join('')}</div>`;
    }
  });
  if (unsectioned.length) {
    html += `<div class="sched-sec-divider">Unsectioned</div>`;
    html += unsectioned.map(taskRowHtml).join('');
  }
  listEl.innerHTML = html;
  renderSchedDupWarning(projId);
}

window.toggleSchedMultiSelect = function(projId) {
  schedMultiSelectMode = !schedMultiSelectMode;
  if (schedMultiSelectMode) {
    // Entering multi mode: carry a single already-picked task over as the
    // starting point of the set, rather than losing the selection.
    schedSelectedTaskIds = schedSelectedTaskId ? [schedSelectedTaskId] : [];
    schedSelectedTaskId = null;
    schedSelectedSectionId = null;
  } else {
    // Leaving multi mode: collapse back to a single selection (the first
    // pick) rather than silently discarding the rest — Scott can re-enter
    // multi mode if he actually meant to keep several.
    schedSelectedTaskId = schedSelectedTaskIds[0] || null;
    schedSelectedTaskIds = [];
  }
  renderSchedTaskList(projId);
};

window.toggleSchedSecCollapse = function(ev, sectionId, projId) {
  ev.stopPropagation();
  if (schedPickerCollapsed.has(sectionId)) schedPickerCollapsed.delete(sectionId);
  else schedPickerCollapsed.add(sectionId);
  renderSchedTaskList(projId);
};

window.selectSchedTask = function(taskId) {
  if (schedMultiSelectMode) {
    const idx = schedSelectedTaskIds.indexOf(taskId);
    if (idx >= 0) schedSelectedTaskIds.splice(idx, 1);
    else schedSelectedTaskIds.push(taskId);
  } else {
    schedSelectedTaskId = schedSelectedTaskId === taskId ? null : taskId; // toggle
    schedSelectedSectionId = null; // task and section picks are mutually exclusive
  }
  if (schedSelectedProjId) renderSchedTaskList(schedSelectedProjId);
};

window.selectSchedSection = function(sectionId, projId) {
  schedSelectedSectionId = schedSelectedSectionId === sectionId ? null : sectionId; // toggle
  schedSelectedTaskId = null; // task and section picks are mutually exclusive
  renderSchedTaskList(projId);
};

window.schedGoManageSections = function() {
  if (!schedSelectedProjId) return;
  closeSchedModal();
  if (typeof selectProject === 'function') {
    selectProject(schedSelectedProjId, null);
    setTimeout(() => { if (typeof switchProjTab === 'function') switchProjTab('sub-tasks'); }, 160);
  }
};

// ---- Duplicate-coverage cross-check ----
// A reschedule-flagged block never counts as "this task/section is already
// covered" — that flag means the opposite (this occurrence fell through and
// needs a new one), so a fresh block for the same task/section is expected,
// not a duplicate. This only warns about a DIFFERENT, still-active block
// already covering the same task or section elsewhere on the calendar.
function renderSchedDupWarning(projId) {
  const warnEl = document.getElementById('schedDupWarning');
  if (!warnEl) return;
  const editId = document.getElementById('schedEditId').value;
  let dupe = null;
  if (schedMultiSelectMode && schedSelectedTaskIds.length) {
    dupe = schedBlocks.find(b =>
      b.id !== editId && b.flag !== 'reschedule' && (
        (b.taskId && schedSelectedTaskIds.includes(b.taskId)) ||
        (b.taskIds && b.taskIds.some(tid => schedSelectedTaskIds.includes(tid)))
      )
    );
  } else if (schedSelectedTaskId) {
    dupe = schedBlocks.find(b =>
      b.id !== editId && b.flag !== 'reschedule' && (
        b.taskId === schedSelectedTaskId ||
        (b.taskIds && b.taskIds.includes(schedSelectedTaskId))
      )
    );
  } else if (schedSelectedSectionId) {
    dupe = schedBlocks.find(b => b.id !== editId && b.flag !== 'reschedule' && b.sectionId === schedSelectedSectionId);
  }
  if (!dupe) { warnEl.style.display = 'none'; warnEl.innerHTML = ''; return; }
  const pi = getProjInfo(dupe.projId);
  const projLabel = pi ? pi.proj.name : (dupe.projId || 'another project');
  const dateLabel = dupe.end && dupe.end !== dupe.start ? `${dupe.start} \u2192 ${dupe.end}` : dupe.start;
  warnEl.style.display = 'block';
  warnEl.innerHTML = `&#x26A0; Already on the schedule for ${projLabel}, ${dateLabel}.
    <span style="text-decoration:underline;cursor:pointer" onclick="openSchedModal('${dupe.id}')">Edit that block instead</span>`;
}


window.schedDcasOverrideChanged = function(val) {
  // Selecting a DCAS override clears Reschedule/Tentative
  if (val) { schedFlag = null; updateFlagUI(); }
  updateSchedColorStatus();
};

window.toggleSchedFlag = function(flag) {
  schedFlag = schedFlag === flag ? null : flag;  // toggle off if already set
  // Selecting Reschedule/Tentative clears any DCAS override
  if (schedFlag) {
    const dcasOvEl = document.getElementById('schedDcasOverride');
    if (dcasOvEl) dcasOvEl.value = '';
  }
  updateFlagUI();
  updateSchedColorStatus();
};

function updateFlagUI() {
  ['reschedule','tentative'].forEach(f => {
    const box   = document.getElementById('flagBox' + f.charAt(0).toUpperCase() + f.slice(1));
    const label = document.getElementById('flagLabel' + f.charAt(0).toUpperCase() + f.slice(1));
    const check = box?.querySelector('span');
    const active = schedFlag === f;
    if (box)   { box.style.borderColor   = active ? (f==='reschedule'?'#c9a800':'#555') : (f==='reschedule'?'#c9a800':'#888'); }
    if (check) { check.style.display     = active ? 'block' : 'none'; }
    if (label) { label.style.borderColor = active ? (f==='reschedule'?'#c9a800':'#888') : 'var(--border)';
                 label.style.background  = active ? (f==='reschedule'?'#fff8cc':'#f0f0f0') : 'transparent'; }
  });
}

window.applySchedDur = function(days) {
  const s = document.getElementById('schedStartDate').value || todayStr();
  document.getElementById('schedEndDate').value = toDateStr(addDays(parseDate(s), days - 1));
  document.querySelectorAll('.sched-dur-chip').forEach(c => c.classList.remove('active'));
  event.target.classList.add('active');
  schedDateChanged();
};

// Last-seen modal dates. Lets schedDateChanged() tell a Start edit apart from
// an End edit (both inputs call it via oninput in index.html).
let _schedDateSnap = null;

window.schedDateChanged = function() {
  const s = document.getElementById('schedStartDate').value;
  let e = document.getElementById('schedEndDate').value;

  // Moving Start keeps the current duration: if only Start changed, shift End
  // by the same number of calendar days (matches the Duration preview and
  // bar-drag behavior). Editing End directly still changes the duration.
  // (Scott's feature request, 7/22.)
  if (_schedDateSnap && s && e && _schedDateSnap.s &&
      s !== _schedDateSnap.s && e === _schedDateSnap.e) {
    const delta = diffDays(_schedDateSnap.s, s);
    e = toDateStr(addDays(parseDate(e), delta));
    document.getElementById('schedEndDate').value = e;
  }
  // Only remember valid values, so clearing a field mid-edit and retyping it
  // still measures the shift from the last real date.
  _schedDateSnap = {
    s: s || (_schedDateSnap && _schedDateSnap.s) || '',
    e: e || (_schedDateSnap && _schedDateSnap.e) || '',
  };

  const preview = document.getElementById('schedDurationPreview');
  if (s && e && e >= s) {
    const d = diffDays(s, e) + 1;
    preview.textContent = `Duration: ${d} day${d!==1?'s':''}`;
  } else {
    preview.textContent = '';
  }
};

async function _doSaveSchedBlock() {
  const _isEmpBlock = document.getElementById('schedBlockType')?.value === 'employee';
  const _empId      = _isEmpBlock ? (document.getElementById('schedEmpPicker')?.value || null) : null;
  const _empEvtType = _isEmpBlock ? (document.getElementById('schedEmpEventType')?.value || null) : null;

  // Read room selection from dropdown
  if (!_isEmpBlock) {
    schedSelectedCat = document.getElementById('schedRoomSelect')?.value || null;
  }
  // DCAS override takes precedence over schedFlag if set
  const _dcasOv = document.getElementById('schedDcasOverride')?.value || null;
  const _effectiveFlag = _dcasOv || schedFlag || null;

  if (!_isEmpBlock && !schedSelectedCat) { alert('Please select a lab room / asset.'); return; }
  if (_isEmpBlock && !_empId)            { alert('Please select an employee.'); return; }
  if (_isEmpBlock && !_empEvtType)       { alert('Please select Vacation, Sick, Working, or Out of Office.'); return; }

  const s = document.getElementById('schedStartDate').value;
  const e = document.getElementById('schedEndDate').value;
  if (!s || !e || e < s) { alert('Please set valid start and end dates.'); return; }
  const lbl = (document.getElementById('schedLabel').value || '').trim();
  const editId = document.getElementById('schedEditId').value;
  const _prevProjId = editId ? ((schedBlocks.find(b => b.id === editId) || {}).projId || null) : null;
  if (editId) {
    const idx = schedBlocks.findIndex(b => b.id === editId);
    if (idx >= 0) {
      const _isEmpSave = _isEmpBlock;
      const _empEvt    = _isEmpSave ? (document.getElementById('schedEmpEventType')?.value || null) : null;
      // For employee blocks, rowId = emp_<id>; for room blocks use selected cat
      const _rowId     = _isEmpSave && _empId ? ('emp_' + _empId) : schedSelectedCat;
      schedBlocks[idx].rowId        = _rowId;
      schedBlocks[idx].cat          = _isEmpSave ? '__emp__' : rowCat(schedSelectedCat);
      schedBlocks[idx].empId        = _empId;
      schedBlocks[idx].empEventType = _empEvt;
      schedBlocks[idx].start     = s;
      schedBlocks[idx].end       = e;
      schedBlocks[idx].startTime = document.getElementById('schedStartTime').value || null;
      schedBlocks[idx].endTime   = document.getElementById('schedEndTime').value   || null;
      schedBlocks[idx].label     = lbl;
      schedBlocks[idx].projId    = schedSelectedProjId || null;
      schedBlocks[idx].taskId    = schedSelectedTaskId  || null;
      schedBlocks[idx].sectionId = schedSelectedSectionId || null;
      schedBlocks[idx].taskIds   = schedSelectedTaskIds.length ? schedSelectedTaskIds.slice() : null;
      schedBlocks[idx].flag      = _effectiveFlag        || null;
    }
  } else {
    schedBlocks.push({
      id: 'sb_' + Date.now() + '_' + Math.random().toString(36).slice(2,6),
      rowId: (()=>{ const _ie=document.getElementById('schedBlockType')?.value==='employee'; const _eid=_ie?(document.getElementById('schedEmpPicker')?.value||null):null; return _ie&&_eid?'emp_'+_eid:schedSelectedCat; })(),
      cat:   (()=>{ return document.getElementById('schedBlockType')?.value==='employee'?'__emp__':rowCat(schedSelectedCat); })(),
      empId: (()=>{ return document.getElementById('schedBlockType')?.value==='employee'?(document.getElementById('schedEmpPicker')?.value||null):null; })(),
      empEventType: (()=>{ return document.getElementById('schedBlockType')?.value==='employee'?(document.getElementById('schedEmpEventType')?.value||null):null; })(),
      start: s, end: e,
      startTime: document.getElementById('schedStartTime').value || null,
      endTime:   document.getElementById('schedEndTime').value   || null,
      label: lbl, projId: schedSelectedProjId || null,
      taskId: schedSelectedTaskId || null,
      sectionId: schedSelectedSectionId || null,
      taskIds: schedSelectedTaskIds.length ? schedSelectedTaskIds.slice() : null,
      flag:   _effectiveFlag      || null
    });
  }
  // Persist to Supabase
  const _savedBlock = editId
    ? schedBlocks.find(b => b.id === editId)
    : schedBlocks[schedBlocks.length - 1];
  if (_savedBlock) schedSaveBlock(_savedBlock);
  // The project header's "Scheduled/Not Scheduled" pill caches its status
  // per project (project-detail.js). Invalidate it here for both the
  // block's project and, if it changed, its previous project — otherwise
  // an already-loaded project page keeps showing the stale pill.
  if (typeof refreshScheduleStatus === 'function') {
    const _newProjId = _savedBlock ? (_savedBlock.projId || null) : null;
    if (_newProjId) refreshScheduleStatus(_newProjId);
    if (_prevProjId && _prevProjId !== _newProjId) refreshScheduleStatus(_prevProjId);
    if (_newProjId && typeof computeAndApplyJobStatus === 'function') await computeAndApplyJobStatus(_newProjId);
    if (_prevProjId && _prevProjId !== _newProjId && typeof computeAndApplyJobStatus === 'function') await computeAndApplyJobStatus(_prevProjId);
  }
  closeSchedModal();
  if (schedView === 'calendar') renderSchedCalendar(); else renderSched();
}

window.saveSchedBlock   = _doSaveSchedBlock;

window.deleteSchedBlock = async function() {
  const editId = document.getElementById('schedEditId').value;
  const _delBlock = schedBlocks.find(b => b.id === editId);
  const _delProjId = _delBlock ? (_delBlock.projId || null) : null;
  schedBlocks = schedBlocks.filter(b => b.id !== editId);
  schedDeleteFromDB(editId);
  if (_delProjId && typeof refreshScheduleStatus === 'function') refreshScheduleStatus(_delProjId);
  if (_delProjId && typeof computeAndApplyJobStatus === 'function') await computeAndApplyJobStatus(_delProjId);
  closeSchedModal();
  if (schedView === 'calendar') renderSchedCalendar(); else renderSched();
};

// ---- View mode (gantt | calendar) ----
let schedView = 'gantt';

window.setSchedView = function(v, btn) {
  schedView = v;
  const ganttBody   = document.querySelector('.sched-body');
  const ganttLegend = document.getElementById('schedLegend');
  const ganttZoom   = document.getElementById('schedGanttZoomGroup');
  const calView     = document.getElementById('schedCalView');
  document.querySelectorAll('#schedViewGantt,#schedViewCal').forEach(b => b.classList.remove('active'));
  btn.classList.add('active');
  if (v === 'calendar') {
    if (ganttBody)   ganttBody.style.display   = 'none';
    if (ganttLegend) ganttLegend.style.display  = 'none';
    if (ganttZoom)   ganttZoom.style.display    = 'none';
    if (calView)     calView.style.display      = 'block';
    if (schedZoom !== 'month') { schedZoom = 'month'; schedOffset = 0; }
    closeSchedLegend();
    closeSchedStats();
    renderSchedCalendar();
  } else {
    if (ganttBody)   ganttBody.style.display   = '';
    if (ganttLegend) ganttLegend.style.display  = '';
    if (ganttZoom)   ganttZoom.style.display    = '';
    if (calView)     calView.style.display      = 'none';
    renderSched();
  }
};

// Jump the calendar view to a specific year and month. Used by the
// Company Holidays card in Setup so the "View on calendar" button can
// open the Scheduler calendar pre-positioned to the relevant year.
// month is 0-indexed (0 = January) to match JS Date convention.
window.setSchedCalendarYearMonth = function(year, month) {
  const today = new Date();
  schedZoom = 'month';
  schedOffset = (year - today.getFullYear()) * 12 + ((month || 0) - today.getMonth());
  if (typeof renderSchedCalendar === 'function') renderSchedCalendar();
};

// ---- Calendar render ----
function renderSchedCalendar() {
  const today = new Date(); today.setHours(0,0,0,0);
  const d0 = new Date(today.getFullYear(), today.getMonth() + schedOffset, 1);
  const displayYear  = d0.getFullYear();
  const displayMonth = d0.getMonth();

  document.getElementById('schedRangeLabel').textContent =
    d0.toLocaleString('default', { month: 'long', year: 'numeric' });

  const firstDay = new Date(displayYear, displayMonth, 1);
  const lastDay  = new Date(displayYear, displayMonth + 1, 0);
  const startDow = (firstDay.getDay() + 6) % 7;
  const gridStart = new Date(firstDay); gridStart.setDate(gridStart.getDate() - startDow);
  const endDow = (lastDay.getDay() + 6) % 7;
  const gridEnd = new Date(lastDay); gridEnd.setDate(gridEnd.getDate() + (6 - endDow));

  const cells = [];
  for (let cur = new Date(gridStart); cur <= gridEnd; cur.setDate(cur.getDate() + 1)) cells.push(new Date(cur));

  const todayStr2 = toDateStr(today);
  // Build holiday lookup for visible months
  const calHolidays = (typeof getHolidays === 'function')
    ? [...new Set([displayYear, displayYear-1])].flatMap(y => getHolidays(y))
    : [];

  function blocksForDate(ds) {
    return schedBlocks
      .filter(b => b.start <= ds && b.end >= ds && isEmpVisible(b.empId || null))
      .sort((a,b) => a.start.localeCompare(b.start));
  }

  const DOW = ['Mon','Tue','Wed','Thu','Fri','Sat','Sun'];
  let html = '<div class="sched-cal-grid">';
  DOW.forEach(d => { html += `<div class="sched-cal-dow">${d}</div>`; });

  cells.forEach(cell => {
    const ds        = toDateStr(cell);
    const isToday   = ds === todayStr2;
    const isOther   = cell.getMonth() !== displayMonth;
    const isWeekend = cell.getDay() === 0 || cell.getDay() === 6;
    const holiday   = calHolidays.find(h => h.date === ds);
    const cls = ['sched-cal-day', isToday?'today-cell':'', isOther?'other-month':'', isWeekend?'weekend-cell':'', holiday?'holiday-day':''].filter(Boolean).join(' ');

    const dayBlocks = blocksForDate(ds);
    const MAX_SHOW  = 8;
    const shown     = dayBlocks.slice(0, MAX_SHOW);
    const extra     = dayBlocks.length - MAX_SHOW;
    const holidayTag = holiday ? `<div class="sched-cal-holiday-tag">&#x1F4C5; ${holiday.name}</div>` : '';

    const entries = shown.map(blk => {
      const color = resolveBlockColor(blk);
      const fmt = t => { if (!t) return ''; const [h,m] = t.split(':'); const hr=+h; return (hr%12||12)+(m&&m!=='00'?':'+m:'')+(hr<12?'am':'pm'); };
      const timeLbl = blk.startTime ? fmt(blk.startTime) : '';
      const pi    = blk.projId ? getProjInfo(blk.projId) : null;
      const proj  = pi ? (pi.proj.name||'') : '';
      const cust  = pi ? (pi.info.client||'') : '';
      const room  = rowLabel(blk.rowId || blk.cat);
      const emp   = blk.empId ? (typeof employees!=='undefined'?employees:[]).find(e=>e.id===blk.empId) : null;
      let parts = [];
      if (blk.empId) {
        const evtLbl = blk.empEventType==='vacation'?'Vacation':blk.empEventType==='sick'?'Sick':blk.empEventType==='ooo'?'Out of Office':'Work';
        parts = [(emp ? emp.name.split(' ').pop() : '') + ':' + evtLbl];
        if (blk.label) parts.push(blk.label);
      } else {
        if (proj) parts.push(proj);
        if (cust) parts.push(cust);
        if (room && room !== blk.cat) parts.push(room);
      }
      const bodyText = parts.join('  ');
      const titleTxt = (timeLbl ? timeLbl + '  ' : '') + bodyText;
      return `<div class="sched-cal-entry" title="${titleTxt}">
        <span class="sched-cal-entry-dot" style="background:${color};"></span>
        ${timeLbl ? `<span class="sched-cal-entry-time" style="color:${color};">${timeLbl}</span>` : ''}
        <span class="sched-cal-entry-body">${bodyText}</span>
      </div>`;
    }).join('');

    const moreHtml = extra > 0 ? `<div class="sched-cal-more">+${extra} more</div>` : '';

    html += `<div class="${cls}">
      <div class="sched-cal-daynum">${cell.getDate()}</div>
      ${holidayTag}${entries}${moreHtml}
    </div>`;
  });

  html += '</div>';
  document.getElementById('schedCalGrid').innerHTML = html;
}

// ---- Toggle rooms/employees sections ----
window.toggleSchedSection = function(section, btn) {
  if (section === 'rooms') {
    schedShowRooms = !schedShowRooms;
  } else {
    schedShowEmps = !schedShowEmps;
  }
  btn.classList.toggle('on', section === 'rooms' ? schedShowRooms : schedShowEmps);
  renderSched();
};

// ---- Modal: type switching ----
window.schedBlockTypeChanged = function() {
  const type  = document.getElementById('schedBlockType').value;
  const isEmp = type === 'employee';
  const show  = el => { if (el) el.style.display = ''; };
  const hide  = el => { if (el) el.style.display = 'none'; };

  const flagSection = document.querySelector('.sched-flag-section');

  if (isEmp) {
    hide(document.getElementById('schedRoomSection'));
    hide(document.getElementById('schedProjWrap'));
    hide(document.getElementById('schedTaskSection'));
    hide(document.getElementById('schedProjPreview'));
    show(document.getElementById('schedEmpSection'));
    show(document.getElementById('schedEmpTypeField'));
    show(document.getElementById('schedEmpTimeQuickFill'));
    if (flagSection) hide(flagSection);
  } else {
    show(document.getElementById('schedRoomSection'));
    show(document.getElementById('schedProjWrap'));
    hide(document.getElementById('schedEmpSection'));
    hide(document.getElementById('schedEmpTypeField'));
    hide(document.getElementById('schedEmpTimeQuickFill'));
    if (flagSection) show(flagSection);
    // taskSection and projPreview shown only when a project is selected
  }
};

// Quick-fill Start/End Time for the common employee partial-day cases.
// 'am' = 8:00–12:00, 'pm' = 12:00–17:00, 'clear' = full day (no times).
window.schedFillAmPm = function(period) {
  const startEl = document.getElementById('schedStartTime');
  const endEl   = document.getElementById('schedEndTime');
  if (!startEl || !endEl) return;
  if (period === 'am')      { startEl.value = '08:00'; endEl.value = '12:00'; }
  else if (period === 'pm') { startEl.value = '12:00'; endEl.value = '17:00'; }
  else                       { startEl.value = '';      endEl.value = '';      }
};

window.schedEmpPickerChanged = function() {
  // no-op — employee is stored on select change
};

// ---- Employee color logic ----
function getEmpEventColor(eventType) {
  if (eventType === 'vacation') return '#43a047';   // green
  if (eventType === 'sick')     return '#e91e9e';   // magenta
  if (eventType === 'ooo')      return '#64748b';   // slate gray — out of office
  return '#3a7fd4';                                  // working — blue
}

// ---- Compute combined rows (rooms + divider + employees) based on toggles ----
function getSchedRowsAll() {
  const roomRows = schedShowRooms
    ? SCHED_ROWS.filter(r => isRoomVisible(r.rowId)).map(r => ({ ...r, section: 'room' }))
    : [];
  const empRows = schedShowEmps
    ? (typeof employees !== 'undefined' ? employees : [])
        .filter(e => e.isActive !== false && e.name && isEmpVisible(e.id))
        .map(e => ({
          rowId:   'emp_' + e.id,
          cat:     '__emp__',
          label:   e.name,
          empId:   e.id,
          initials: e.initials,
          color:   e.color,
          section: 'employee',
        }))
    : [];

  const rows = [];
  if (roomRows.length) rows.push(...roomRows);
  if (roomRows.length && empRows.length) rows.push({ rowId: '__divider__', section: 'divider', label: 'Employees' });
  if (empRows.length)  rows.push(...empRows);
  return rows;
}

// Re-render on resize so all views fill available width
window.addEventListener('resize', () => {
  const panel = document.getElementById('panel-scheduler');
  if (panel?.classList.contains('active') && schedView === 'gantt') {
    renderSched();
  }
});

// Expose renderSched and schedView so supabase-client.js _schedRerender() can reach them
window.renderSched = renderSched;
Object.defineProperty(window, 'schedView', {
  get: function() { return schedView; },
  set: function(v) { schedView = v; },
});

// ---- Employee visibility picker ----
let _empPickerBusy = false;

window.openSchedEmpPicker = function() {
  const popup = document.getElementById('schedEmpPickerPopup');
  const list  = document.getElementById('schedEmpPickerList');
  if (!popup || !list) return;

  // Close other popups
  const lp = document.getElementById('schedLegendPopup');
  const sp = document.getElementById('schedStatsPopup');
  if (lp) lp.classList.remove('open');
  if (sp) sp.classList.remove('open');

  const emps = (typeof employees !== 'undefined' ? employees : [])
    .filter(e => e.isActive !== false && e.name)
    .sort((a, b) => a.name.localeCompare(b.name));

  // Build pill buttons — NO checkboxes, NO onchange, NO inline handlers
  list.innerHTML = emps.map(e => {
    const vis = isEmpVisible(e.id);
    return `<button
      class="sched-emp-pill${vis ? ' active' : ''}"
      data-emp-id="${e.id}"
      style="--emp-color:${e.color || '#888'}">
      <span class="sched-emp-pill-dot" style="background:${vis ? (e.color||'#888') : 'var(--muted)'}"></span>
      ${e.name}
    </button>`;
  }).join('');

  // Attach click handlers via addEventListener — safe, no Chrome onchange quirks
  list.querySelectorAll('.sched-emp-pill').forEach(btn => {
    btn.addEventListener('click', function() {
      window.schedEmpToggle(this.dataset.empId, this);
    });
  });

  popup.classList.toggle('open');
};

window.closeSchedEmpPicker = function() {
  const popup = document.getElementById('schedEmpPickerPopup');
  if (popup) popup.classList.remove('open');
};

window.schedEmpToggle = function(empId, btn) {
  if (_empPickerBusy) return;
  _empPickerBusy = true;

  // Update state
  if (schedEmpVisibility === null) {
    // First hide — build full set from all active employees
    schedEmpVisibility = new Set(
      (typeof employees !== 'undefined' ? employees : [])
        .filter(e => e.isActive !== false && e.name)
        .map(e => e.id)
    );
  }
  const nowVisible = schedEmpVisibility.has(empId)
    ? (schedEmpVisibility.delete(empId), false)
    : (schedEmpVisibility.add(empId),    true);

  // Reset to null (all visible) if everyone is checked again
  const total = (typeof employees !== 'undefined' ? employees : [])
    .filter(e => e.isActive !== false && e.name).length;
  if (schedEmpVisibility.size === total) schedEmpVisibility = null;

  saveSchedEmpVisibility();

  // Update ONLY this button's visual — no innerHTML rebuild
  if (btn) {
    const dot = btn.querySelector('.sched-emp-pill-dot');
    const emp = (typeof employees !== 'undefined' ? employees : []).find(e => e.id === empId);
    const color = emp ? (emp.color || '#888') : '#888';
    if (nowVisible) {
      btn.classList.add('active');
      if (dot) dot.style.background = color;
    } else {
      btn.classList.remove('active');
      if (dot) dot.style.background = 'var(--muted)';
    }
  }

  // Re-render Gantt deferred — breaks any possible sync recursion
  requestAnimationFrame(() => {
    if (schedView === 'calendar') renderSchedCalendar(); else renderSched();
    _empPickerBusy = false;
  });
};

window.schedEmpPickerSelectAll = function(allOn) {
  if (_empPickerBusy) return;
  _empPickerBusy = true;
  schedEmpVisibility = allOn ? null : new Set();
  saveSchedEmpVisibility();
  // Rebuild picker to reflect all-on/all-off state
  const list = document.getElementById('schedEmpPickerList');
  if (list) {
    list.querySelectorAll('.sched-emp-pill').forEach(btn => {
      const empId = btn.dataset.empId;
      const emp = (typeof employees !== 'undefined' ? employees : []).find(e => e.id === empId);
      const color = emp ? (emp.color || '#888') : '#888';
      const dot = btn.querySelector('.sched-emp-pill-dot');
      if (allOn) {
        btn.classList.add('active');
        if (dot) dot.style.background = color;
      } else {
        btn.classList.remove('active');
        if (dot) dot.style.background = 'var(--muted)';
      }
    });
  }
  requestAnimationFrame(() => {
    if (schedView === 'calendar') renderSchedCalendar(); else renderSched();
    _empPickerBusy = false;
  });
};


// without needing direct access to the IIFE-scoped variable
window.schedRealtimeInsert = function(row) {
  const blk = schedRowToBlock(row);
  if (!schedBlocks.find(b => b.id === blk.id)) schedBlocks.push(blk);
};
window.schedRealtimeUpdate = function(row) {
  const blk = schedRowToBlock(row);
  const idx = schedBlocks.findIndex(b => b.id === blk.id);
  if (idx >= 0) schedBlocks[idx] = blk; else schedBlocks.push(blk);
};
window.schedRealtimeDelete = function(oldRow) {
  schedBlocks = schedBlocks.filter(b => b.id !== oldRow.id);
};

// ---- Room visibility picker ----
let _roomPickerBusy = false;

window.openSchedRoomPicker = function() {
  const popup = document.getElementById('schedRoomPickerPopup');
  const list  = document.getElementById('schedRoomPickerList');
  if (!popup || !list) return;

  // Close other popups
  ['schedLegendPopup','schedStatsPopup','schedEmpPickerPopup'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.classList.remove('open');
  });

  list.innerHTML = SCHED_ROWS.map(r => {
    const vis   = isRoomVisible(r.rowId);
    const color = getCatColor(r.cat);
    return `<button
      class="sched-emp-pill${vis ? ' active' : ''}"
      data-row-id="${r.rowId}"
      style="--emp-color:${color}">
      <span class="sched-emp-pill-dot" style="background:${vis ? color : 'var(--muted)'}"></span>
      ${r.label}
    </button>`;
  }).join('');

  list.querySelectorAll('.sched-emp-pill').forEach(btn => {
    btn.addEventListener('click', function() {
      window.schedRoomToggle(this.dataset.rowId, this);
    });
  });

  popup.classList.toggle('open');
};

window.closeSchedRoomPicker = function() {
  const popup = document.getElementById('schedRoomPickerPopup');
  if (popup) popup.classList.remove('open');
};

window.schedRoomToggle = function(rowId, btn) {
  if (_roomPickerBusy) return;
  _roomPickerBusy = true;

  if (schedRoomVisibility === null) {
    // First hide — build full set of all rowIds
    schedRoomVisibility = new Set(SCHED_ROWS.map(r => r.rowId));
  }
  const nowVisible = schedRoomVisibility.has(rowId)
    ? (schedRoomVisibility.delete(rowId), false)
    : (schedRoomVisibility.add(rowId),    true);

  // Reset to null if all rooms are visible again
  if (schedRoomVisibility.size === SCHED_ROWS.length) schedRoomVisibility = null;

  saveSchedRoomVisibility();

  // Update only this button's visual — no list rebuild
  if (btn) {
    const dot   = btn.querySelector('.sched-emp-pill-dot');
    const row   = SCHED_ROWS.find(r => r.rowId === rowId);
    const color = row ? getCatColor(row.cat) : '#888';
    if (nowVisible) {
      btn.classList.add('active');
      if (dot) dot.style.background = color;
    } else {
      btn.classList.remove('active');
      if (dot) dot.style.background = 'var(--muted)';
    }
  }

  requestAnimationFrame(() => {
    if (schedView === 'calendar') renderSchedCalendar(); else renderSched();
    _roomPickerBusy = false;
  });
};

window.schedRoomPickerSelectAll = function(allOn) {
  if (_roomPickerBusy) return;
  _roomPickerBusy = true;
  schedRoomVisibility = allOn ? null : new Set();
  saveSchedRoomVisibility();
  const list = document.getElementById('schedRoomPickerList');
  if (list) {
    list.querySelectorAll('.sched-emp-pill').forEach(btn => {
      const row   = SCHED_ROWS.find(r => r.rowId === btn.dataset.rowId);
      const color = row ? getCatColor(row.cat) : '#888';
      const dot   = btn.querySelector('.sched-emp-pill-dot');
      if (allOn) {
        btn.classList.add('active');
        if (dot) dot.style.background = color;
      } else {
        btn.classList.remove('active');
        if (dot) dot.style.background = 'var(--muted)';
      }
    });
  }
  requestAnimationFrame(() => {
    if (schedView === 'calendar') renderSchedCalendar(); else renderSched();
    _roomPickerBusy = false;
  });
};

// Expose scheduler-settings helpers to global scope
window.sc                  = sc;
window.loadSchedSettings   = loadSchedSettings;
window.saveSchedSettings   = saveSchedSettings;
window.empHasSchedAccess   = empHasSchedAccess;
window.resolveBlockColor   = resolveBlockColor;
window.getSchedSettings    = function() { return schedSettings; };
window.schedSaveBlock      = schedSaveBlock;
window.schedAddBlock       = function(block) {
  schedBlocks.push(block);
  const panel = document.getElementById('panel-scheduler');
  if (panel && panel.classList.contains('active')) renderSched();
};

})(); // end scheduler IIFE
