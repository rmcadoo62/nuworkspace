
// ===== PROJECT STORE =====
// ===== PROJECT STORE =====
let projects = []; // loaded from Supabase


// ===== PROJECTS TABLE =====
// ===== PROJECTS TABLE =====
function openProjectsTable(el) {
  document.querySelectorAll('.nav-item').forEach(n => n.classList.remove('active'));
  if (el) el.classList.add('active');
  activeProjectId = null;
  document.getElementById('topbarName').textContent = 'Projects';
  showProjectView('panel-projects');
  // Force flex-column layout so sticky header works
  const panel = document.getElementById('panel-projects');
  if (panel) { panel.style.flexDirection = 'column'; panel.style.overflow = 'hidden'; }
  renderSavedFiltersBar();
  renderProjectsTable();
  loadBulkScheduleStatus().then(() => {
    if (document.getElementById('panel-projects')?.classList.contains('active')) renderProjectsTable();
  });
}

async function openDashboardPanel(el) {
  document.querySelectorAll('.nav-item').forEach(n => n.classList.remove('active'));
  if (el) el.classList.add('active');
  activeProjectId = null;
  document.getElementById('topbarName').textContent = 'Dashboard';

  showProjectView('panel-dashboard');

  // Render immediately with whatever's in memory so the user sees content fast.
  renderDashboard();

  // Then refresh task date fields from Supabase in the background and re-render
  // if anything changed. This catches drift from out-of-band changes (other
  // tabs, direct SQL, realtime drops while idle). Cheap query — only the
  // small subset of columns that drive dashboard charts.
  if (sb && typeof taskStore !== 'undefined') {
    try {
      const fresh = await dbFetch('tasks',
        'id,status,cancelled_date,completed_date,billed_date,sales_category,fixed_price');
      if (Array.isArray(fresh) && fresh.length) {
        let changed = 0;
        const freshById = new Map(fresh.map(r => [r.id, r]));
        taskStore.forEach(t => {
          const r = freshById.get(t._id);
          if (!r) return;
          const newCancelled = r.cancelled_date || '';
          const newCompleted = r.completed_date || '';
          const newBilled    = r.billed_date    || '';
          const newStatus    = r.status         || t.status;
          const newSalesCat  = r.sales_category || '';
          const newFixedPrice = r.fixed_price ? parseFloat(r.fixed_price) : 0;
          if (t.cancelledDate !== newCancelled
              || t.completedDate !== newCompleted
              || t.billedDate    !== newBilled
              || t.status        !== newStatus
              || t.salesCat      !== newSalesCat
              || t.fixedPrice    !== newFixedPrice) {
            t.cancelledDate = newCancelled;
            t.completedDate = newCompleted;
            t.billedDate    = newBilled;
            t.status        = newStatus;
            t.salesCat      = newSalesCat;
            t.fixedPrice    = newFixedPrice;
            changed++;
          }
        });
        // Only re-render if anything actually changed and the dashboard is
        // still the active panel (user may have navigated away during fetch).
        if (changed > 0) {
          const stillActive = document.getElementById('panel-dashboard')?.classList.contains('active');
          if (stillActive) renderDashboard();
        }
      }
    } catch (e) {
      console.warn('Dashboard fresh-fetch failed (using cached data):', e);
    }
  }
}


// ===== COLUMN VISIBILITY =====
// ===== COLUMN VISIBILITY =====
// Columns are split into LOCKED (always visible, fixed position) and OPTIONAL (toggleable, reorderable).
// Locked: Project (name), Status, Company (client) — these render first, in that order, always.
// Optional columns render in user-saved order (projColOrder in localStorage), or DEFAULT_COL_ORDER if not set.
//
// Each optional column def has:
//   key       — stable identifier used in localStorage, sort, filter
//   label     — display name in the chip + header
//   ptc       — short tag used by the resizer CSS var (--ptc-<ptc>)
//   default   — whether visible by default for users who have never toggled
//   width     — initial column width (before resizing)
//   colorRule — optional fn(value, info) => {bg, color} | null — applied to cell when visible
// ===== BULK SCHEDULE STATUS (Projects table) =====
// ===== BULK SCHEDULE STATUS =====
// Same Scheduled/Tentative/Rescheduled/Not Scheduled logic as the project
// detail pill (computeScheduleStatusFromBlocks, in project-detail.js), but
// fetched in one bulk query for every project instead of one at a time —
// the table can show 100+ rows at once.
let bulkScheduleStatus = {}; // projId -> {state,start,end}
let bulkScheduleLoading = false;

async function loadBulkScheduleStatus() {
  if (!sb || bulkScheduleLoading) return;
  if (typeof computeScheduleStatusFromBlocks !== 'function') return; // project-detail.js not loaded yet
  bulkScheduleLoading = true;
  try {
    // Paginated. PostgREST caps a single response at 1000 rows and does not
    // error when it truncates. Losing rows here is worse than losing them on
    // the Scheduler grid: a project whose blocks don't arrive never lands in
    // byProj, so getBulkScheduleEntry() falls through to its 'not_scheduled'
    // default and the Schedule column shows "Not Scheduled" for a job that is
    // fully booked — a plausible-looking wrong answer rather than a visible
    // gap. .order('id') keeps the pages stable; without it the set of affected
    // projects would shift between loads.
    const PAGE = 1000;
    let rows = [], page = 0;
    while (true) {
      const { data, error } = await sb.from('schedule_blocks')
        .select('proj_id,task_id,start_date,end_date,flag')
        .not('proj_id', 'is', null)
        .order('id', { ascending: true })
        .range(page * PAGE, page * PAGE + PAGE - 1);
      if (error) throw error;
      if (!data || data.length === 0) break;
      rows = rows.concat(data);
      if (data.length < PAGE) break;
      page++;
    }
    const byProj = {};
    rows.forEach(r => {
      if (!byProj[r.proj_id]) byProj[r.proj_id] = [];
      byProj[r.proj_id].push({ start: r.start_date, end: r.end_date, taskId: r.task_id || null, flag: r.flag || null });
    });
    const result = {};
    Object.keys(byProj).forEach(projId => { result[projId] = computeScheduleStatusFromBlocks(byProj[projId], (projectInfo[projId]||{}).status); });
    bulkScheduleStatus = result;
  } catch(e) {
    console.error('loadBulkScheduleStatus:', e);
  } finally {
    bulkScheduleLoading = false;
  }
}

function getBulkScheduleEntry(projId) {
  return bulkScheduleStatus[projId] || { state: 'not_scheduled' };
}

// Sort key: dated states first (soonest date first), Not Scheduled last
function scheduleSortKey(projId) {
  const e = getBulkScheduleEntry(projId);
  if (e.state === 'not_scheduled' || !e.start) return '1_';
  return '0_' + e.start;
}

function fmtScheduleCell(projId) {
  const e = getBulkScheduleEntry(projId);
  const style = (typeof SCHED_STATE_STYLE !== 'undefined' && SCHED_STATE_STYLE[e.state]) || { label: 'Not Scheduled', color: '#7a7a85' };
  const dateText = (e.state !== 'not_scheduled' && typeof fmtSchedPillDate === 'function') ? fmtSchedPillDate(e.start, e.end) : '';
  return { label: style.label, color: style.color, dateText, text: style.label + (dateText ? ' \u2014 ' + dateText : '') };
}


const PROJ_COL_DEFS = [
  // Previously "core" columns — now optional, default ON (existing users see no change)
  { key: 'po',            label: 'PO',                   ptc: 'po',       default: true,  width: '90px'  },
  { key: 'quote',         label: 'Quote',                ptc: 'quote',    default: true,  width: '90px'  },
  { key: 'desc',          label: 'Description',          ptc: 'desc',     default: true,  width: '180px' },
  { key: 'article',       label: 'Test Article Desc.',   ptc: 'article',  default: true,  width: '180px' },
  { key: 'expected',      label: 'Expected Rev.',        ptc: 'exp',      default: true,  width: '100px' },
  { key: 'billed',        label: 'Billed Rev.',          ptc: 'billed',   default: true,  width: '100px' },
  { key: 'hours',         label: 'Act. Hours',           ptc: 'hours',    default: true,  width: '90px'  },
  { key: 'remaining',     label: 'Remaining Rev.',       ptc: 'remain',   default: true,  width: '110px' },
  // Previously optional columns — unchanged defaults
  { key: 'tentativeTest', label: 'Schedule',            ptc: 'tenttest', default: false, width: '150px' },
  { key: 'testcomplete',  label: 'Test Comp. Date',      ptc: 'testcomp', default: false, width: '120px' },
  { key: 'dcas',          label: 'DCAS',                 ptc: 'dcas',     default: true,  width: '80px',
    colorRule: dcasColor },
  { key: 'witness',       label: 'Cust. Witness',        ptc: 'witness',  default: false, width: '130px',
    colorRule: witnessColor },
  { key: 'dpas',          label: 'DPAS',                 ptc: 'dpas',     default: false, width: '70px'  },
  { key: 'cui',           label: 'CUI',                  ptc: 'cui',      default: false, width: '80px'  },
  { key: 'creditHold',    label: 'Credit Hold',          ptc: 'credit',   default: false, width: '90px'  },
  { key: 'needPo',        label: 'Need PO',              ptc: 'needpo',   default: false, width: '110px' },
  { key: 'contact',       label: 'Contact',              ptc: 'contact',  default: false, width: '130px' },
  // New column
  { key: 'inHouse',       label: 'Article In-House',     ptc: 'inhouse',  default: false, width: '110px',
    colorRule: inHouseColor },
];

// Color rule helpers — return {bg, color} or null
// Palette: green = good/confirmed, red = bad/warning, amber = partial. Matches existing status tinting style.
const _COLOR_GREEN = { bg: 'rgba(46,158,98,0.15)',  color: '#2e9e62' };
const _COLOR_RED   = { bg: 'rgba(208,64,64,0.12)',  color: '#d04040' };
const _COLOR_AMBER = { bg: 'rgba(232,162,52,0.15)', color: '#e8a234' };

// DCAS:        Yes=Red, No=none, CNF=Green
function dcasColor(v) {
  const s = (v || '').toString().trim().toLowerCase();
  if (s === 'yes' || s === 'y') return _COLOR_RED;
  if (s === 'cnf' || s === 'confirmed') return _COLOR_GREEN;
  return null;
}
// Customer Witness: Yes=Red, No=none, CNF=Green
function witnessColor(v) {
  const s = (v || '').toString().trim().toLowerCase();
  if (s === 'yes' || s === 'y') return _COLOR_RED;
  if (s === 'cnf' || s === 'confirmed') return _COLOR_GREEN;
  return null;
}
function inHouseColor(v) {
  if (v === true) return { bg: 'rgba(46,158,98,0.15)', color: '#2e9e62' };
  return null;
}

// ===== INLINE PROJECT-LIST EDITING =====
// Double-click a cell in the Project List to edit it in place, instead of opening the job.
// Scope: the five plain project_info fields below. Status is intentionally excluded — its
// transitions are gated by mark_complete/mark_closing/mark_closed in changeProjectStatus, so
// it stays editable only from the detail view. Company and Project/Job Number are excluded by
// design; derived columns (revenue, hours, remaining) are never editable. Every inline edit is
// gated by the same capability the detail Info sheet uses: edit_project_info.

// col key (PROJ_COL_DEFS) -> editor type
const PROJ_INLINE_TYPE   = { dcas:'enum', witness:'enum', cui:'enum' };
// col key -> projectInfo field name
const PROJ_INLINE_FIELD  = { dcas:'dcas', witness:'customerWitness', cui:'cui' };
// projectInfo field name -> project_info DB column
const PROJ_INLINE_COLMAP = { dcas:'dcas', customerWitness:'customer_witness', cui:'cui', tentativeTestDate:'tentative_test_date' };
// enum option sets — mirror the detail Info sheet (pickField) exactly: same values, same colors
const PROJ_INLINE_OPTS = {
  dcas:            [{value:'No',label:'No',color:'var(--muted)'},{value:'Yes',label:'Yes',color:'var(--green)'},{value:'CNF',label:'CNF',color:'var(--blue)'}],
  customerWitness: [{value:'Yes',label:'Yes',color:'var(--green)'},{value:'No',label:'No',color:'var(--muted)'},{value:'CNF',label:'CNF',color:'var(--blue)'}],
  cui:             [{value:'No',label:'No',color:'var(--muted)'},{value:'Yes',label:'Yes',color:'var(--red)'}],
};

// Same gate as the detail Info sheet (renderInfoSheet / requireInfoEdit).
function projCanEditInline() {
  return typeof can === 'function' && can('edit_project_info');
}

// Opens an in-place editor in a Project List cell. `td` carries data-col + data-proj-id.
// Enums commit on change (Esc/blur-away cancels); dates commit on blur/Enter (Esc cancels).
// On commit we update the in-memory projectInfo, persist to project_info, then re-render the
// table so sort/filter and any cell color tint stay consistent.
async function startProjInlineEdit(td) {
  if (!projCanEditInline()) {
    if (typeof toast === 'function') toast('View-only access \u2014 you can\u2019t edit project info');
    return;
  }
  if (!td || td.querySelector('select,input')) return; // already editing
  const colKey   = td.dataset.col;
  const projId   = td.dataset.projId;
  const fieldKey = PROJ_INLINE_FIELD[colKey];
  const type     = PROJ_INLINE_TYPE[colKey];
  if (!fieldKey || !projId) return;
  if (!projectInfo[projId]) projectInfo[projId] = {};
  const info    = projectInfo[projId];
  const current = info[fieldKey] || '';
  const dbCol   = PROJ_INLINE_COLMAP[fieldKey];

  let committed = false;
  const persist = async (val) => {
    if (committed) return;
    committed = true;
    info[fieldKey] = val;
    if (sb) {
      try { await sb.from('project_info').update({ [dbCol]: val || null }).eq('project_id', projId); }
      catch (e) { console.error('inline project edit save failed', e); if (typeof toast === 'function') toast('Save failed'); }
    }
    if (typeof toast === 'function') toast('Saved');
    renderProjectsTable();
  };
  const cancel = () => { if (committed) return; committed = true; renderProjectsTable(); };

  td.innerHTML = '';

  if (type === 'date') {
    const input = document.createElement('input');
    input.type = 'date';
    input.className = 'projtbl-inline-input';
    input.value = current;
    td.appendChild(input);
    input.focus();
    input.addEventListener('blur', () => persist(input.value));
    input.addEventListener('keydown', e => {
      if (e.key === 'Enter') input.blur();
      else if (e.key === 'Escape') cancel();
    });
  } else {
    const opts = PROJ_INLINE_OPTS[fieldKey] || [];
    const sel = document.createElement('select');
    sel.className = 'projtbl-inline-input';
    sel.innerHTML = '<option value="">\u2014</option>' +
      opts.map(o => '<option value="' + o.value + '"' + (current === o.value ? ' selected' : '') + '>' + o.label + '</option>').join('');
    td.appendChild(sel);
    sel.focus();
    sel.addEventListener('change', () => persist(sel.value));
    sel.addEventListener('blur', cancel);
    sel.addEventListener('keydown', e => { if (e.key === 'Escape') cancel(); });
  }
}

// Default order = order as declared in PROJ_COL_DEFS above
const DEFAULT_COL_ORDER = PROJ_COL_DEFS.map(c => c.key);

function getProjCols() { try { return JSON.parse(localStorage.getItem('projColVis') || '{}'); } catch { return {}; } }
function setProjCols(vis) { try { localStorage.setItem('projColVis', JSON.stringify(vis)); } catch {} }
function getProjColOrder() {
  try {
    const saved = JSON.parse(localStorage.getItem('projColOrder') || 'null');
    if (!Array.isArray(saved)) return [...DEFAULT_COL_ORDER];
    // Preserve saved order; append any new keys that didn't exist when user saved
    const merged = saved.filter(k => DEFAULT_COL_ORDER.includes(k));
    DEFAULT_COL_ORDER.forEach(k => { if (!merged.includes(k)) merged.push(k); });
    return merged;
  } catch { return [...DEFAULT_COL_ORDER]; }
}
function setProjColOrder(order) {
  try { localStorage.setItem('projColOrder', JSON.stringify(order)); } catch {}
}
// Returns PROJ_COL_DEFS sorted by the user's saved order
function getOrderedProjColDefs() {
  const order = getProjColOrder();
  const byKey = Object.fromEntries(PROJ_COL_DEFS.map(c => [c.key, c]));
  return order.map(k => byKey[k]).filter(Boolean);
}
function isProjColVisible(key) {
  const vis = getProjCols();
  const def = PROJ_COL_DEFS.find(c => c.key === key);
  return vis[key] !== undefined ? vis[key] : (def?.default || false);
}
function toggleProjCol(key) {
  const vis = getProjCols(); vis[key] = !isProjColVisible(key); setProjCols(vis);
  buildColToggleChips(); renderProjectsTable();
}
// Columns are a vertical list inside the Columns popover, not three rows of
// wrapped chips. Same drag handlers, same data-col-key, same .proj-col-chip
// class the drag cleanup relies on.
function buildColToggleChips() {
  const wrap = document.getElementById('colToggleChips');
  if (!wrap) return;
  const defs = getOrderedProjColDefs();
  wrap.innerHTML = defs.map(c => {
    const on = isProjColVisible(c.key);
    return `<button type="button" class="pf-colrow proj-col-chip ${on ? 'on' : ''}" draggable="true" data-col-key="${c.key}"
      ondragstart="projColDragStart(event)" ondragover="projColDragOver(event)"
      ondrop="projColDrop(event)" ondragend="projColDragEnd(event)" ondragleave="projColDragLeave(event)"
      onclick="projColChipClick(event,'${c.key}')">
      <span class="pf-grip" title="Drag to reorder">&#x22EE;&#x22EE;</span>
      <span>${c.label}</span>
      <span class="pf-box">${on ? '&#x2713;' : ''}</span>
    </button>`;
  }).join('');
  const cnt = document.getElementById('projColCount');
  if (cnt) cnt.textContent = defs.filter(c => isProjColVisible(c.key)).length;
}

// ===== COLUMN CHIP DRAG/DROP =====
let _projColDragKey = null;
let _projColDragMoved = false;
function projColDragStart(ev) {
  const chip = ev.currentTarget;
  _projColDragKey = chip.dataset.colKey;
  _projColDragMoved = false;
  chip.style.opacity = '0.4';
  try { ev.dataTransfer.effectAllowed = 'move'; ev.dataTransfer.setData('text/plain', _projColDragKey); } catch {}
}
function projColDragOver(ev) {
  ev.preventDefault();
  if (!_projColDragKey) return;
  try { ev.dataTransfer.dropEffect = 'move'; } catch {}
  const chip = ev.currentTarget;
  if (chip.dataset.colKey === _projColDragKey) return;
  chip.style.boxShadow = 'inset 2px 0 0 var(--amber)';
  _projColDragMoved = true;
}
function projColDragLeave(ev) {
  ev.currentTarget.style.boxShadow = '';
}
function projColDrop(ev) {
  ev.preventDefault();
  const targetKey = ev.currentTarget.dataset.colKey;
  ev.currentTarget.style.boxShadow = '';
  if (!_projColDragKey || _projColDragKey === targetKey) return;
  const order = getProjColOrder();
  const fromIdx = order.indexOf(_projColDragKey);
  const toIdx   = order.indexOf(targetKey);
  if (fromIdx < 0 || toIdx < 0) return;
  order.splice(fromIdx, 1);
  order.splice(toIdx, 0, _projColDragKey);
  setProjColOrder(order);
  _projColDragMoved = true;
  buildColToggleChips();
  renderProjectsTable();
}
function projColDragEnd(ev) {
  document.querySelectorAll('.proj-col-chip').forEach(c => { c.style.opacity=''; c.style.boxShadow=''; });
  // Delay clearing so chip click handler sees _projColDragMoved=true and suppresses toggle
  setTimeout(() => { _projColDragKey = null; _projColDragMoved = false; }, 50);
}
// Click-to-toggle handler that suppresses toggle right after a drag
function projColChipClick(ev, key) {
  if (_projColDragMoved) { ev.preventDefault(); ev.stopPropagation(); return; }
  toggleProjCol(key);
}

function renderProjectsTable() {
  const container = document.getElementById('projtblContainer');
  const subEl = document.getElementById('projtblSub');
  if (!container) return;

  // ── Status strip (doubles as the status filter) ──
  const bubblesEl = document.getElementById('projStatBubbles');
  if (bubblesEl) {
    const openProjs = projects.filter(p => (projectInfo[p.id]||{}).status !== 'closed');
    const statusGroups = {
      jobprep:     { label: 'Procedure',     color: '#a78bfa' },
      pending:     { label: 'Pending',       color: '#e8a234' },
      pendretest:  { label: 'Pend. Retest',  color: '#fb923c' },
      active:      { label: 'Active',        color: '#4caf7d' },
      inprogress:  { label: 'In Progress',   color: '#2dd4bf' },
      onhold:      { label: 'On Hold',       color: '#7a7a85' },
      complete:    { label: 'Complete',      color: '#5b9cf6' },
      testcomplete:{ label: 'Test Complete', color: '#4caf7d' },
      closing:     { label: 'Closing',       color: '#e8a234' },
    };
    const hex2rgba = (h, a) => {
      const n = parseInt(h.slice(1), 16);
      return `rgba(${(n>>16)&255},${(n>>8)&255},${n&255},${a})`;
    };
    const stat = (key, label, count, color, on) =>
      `<button type="button" class="pf-stat" aria-pressed="${on}"
         style="--pf-sc:${color};--pf-sc-bg:${hex2rgba(color,0.10)}"
         onclick="pfToggleStatus('${key}')"
         title="${key === '__all' ? 'Show every open job' : 'Filter to ' + label}">
        <span class="pf-stat-n">${count}</span><span class="pf-stat-l">${label}</span>
      </button>`;

    let html = stat('__all', 'All Open', openProjs.length, '#5b9cf6', navFilter.status.size === 0);
    Object.entries(statusGroups).forEach(([status, meta]) => {
      const count = openProjs.filter(p => (projectInfo[p.id]||{}).status === status).length;
      // show a status if it has jobs, or if it is currently selected (so it can always be turned off)
      if (count > 0 || navFilter.status.has(status))
        html += stat(status, meta.label, count, meta.color, navFilter.status.has(status));
    });
    bubblesEl.innerHTML = html;
  }

  renderSavedFiltersBar();

  // ── Sort ──
  const sortFn = (a, b) => {
    const ia = projectInfo[a.id] || {}, ib = projectInfo[b.id] || {};
    let va, vb;
    const numCols = ['expected','billed','remaining','hours'];
    if (projSortCol === 'name')      { va = a.name||''; vb = b.name||''; }
    else if (projSortCol === 'status')   { va = ia.status||''; vb = ib.status||''; }
    else if (projSortCol === 'client')   { va = ia.client||''; vb = ib.client||''; }
    else if (projSortCol === 'dcas')     { va = ia.dcas||''; vb = ib.dcas||''; }
    else if (projSortCol === 'po')       { va = ia.po||''; vb = ib.po||''; }
    else if (projSortCol === 'tentativeTest') { va = scheduleSortKey(a.id); vb = scheduleSortKey(b.id); }
    else if (projSortCol === 'testcomplete')  { va = ia.testcompleteDate||''; vb = ib.testcompleteDate||''; }
    else if (projSortCol === 'witness')       { va = ia.customerWitness||''; vb = ib.customerWitness||''; }
    else if (projSortCol === 'dpas')          { va = ia.dpas||''; vb = ib.dpas||''; }
    else if (projSortCol === 'cui')           { va = ia.cui||'';    vb = ib.cui||''; }
    else if (projSortCol === 'creditHold')    { va = String(ia.creditHold||false); vb = String(ib.creditHold||false); }
    else if (projSortCol === 'needPo')        { va = String(ia.needUpdatedPo||false); vb = String(ib.needUpdatedPo||false); }
    else if (projSortCol === 'contact')       { va = ia.clientContact||''; vb = ib.clientContact||''; }
    else if (projSortCol === 'quote')    { va = ia.quoteNumber||''; vb = ib.quoteNumber||''; }
    else if (projSortCol === 'expected') {
      const iaExp = (projectInfo[a.id]||{}).expectedRevenue||0, ibExp = (projectInfo[b.id]||{}).expectedRevenue||0;
      return (projSortDir==='asc'?1:-1) * (iaExp - ibExp);
    }
    else if (projSortCol === 'billed') {
      const iaBil = (projectInfo[a.id]||{}).billedRevenue||0, ibBil = (projectInfo[b.id]||{}).billedRevenue||0;
      return (projSortDir==='asc'?1:-1) * (iaBil - ibBil);
    }
    else if (projSortCol === 'remaining') {
      const getRem = (p) => { const i=projectInfo[p.id]||{}; return (i.expectedRevenue||0)-(i.billedRevenue||0); };
      return (projSortDir==='asc'?1:-1) * (getRem(a) - getRem(b));
    }
    else if (projSortCol === 'hours') {
      const getHrs = (p) => (projectInfo[p.id]||{}).actualHours || 0;
      return (projSortDir==='asc'?1:-1) * (getHrs(a) - getHrs(b));
    }
    else if (projSortCol === 'inHouse') {
      const hasInHouse = (p) => (typeof articleStore !== 'undefined' && Array.isArray(articleStore))
        ? articleStore.some(x => x.projId === p.id && x.receivedDate && (typeof artIsHere === 'function' ? artIsHere(x) : !x.shippedDate))
        : false;
      // true sorts above false in asc; below in desc
      return (projSortDir==='asc'?1:-1) * ((hasInHouse(b) ? 1 : 0) - (hasInHouse(a) ? 1 : 0));
    }
    else { va = a.name||''; vb = b.name||''; }
    const cmp = va.localeCompare(vb, undefined, {numeric: true});
    return projSortDir === 'asc' ? cmp : -cmp;
  };
  let filtered = [...projects].sort(sortFn);
  // Always filter out closed unless showClosed is on
  if (!showClosed) {
    filtered = filtered.filter(p => (projectInfo[p.id] || {}).status !== 'closed');
  }
  // Name pattern filter — supports:
  //   ^N        → exclude names starting with N
  //   ^N,P      → exclude names starting with N or P
  //   smith     → include only names containing "smith"
  const namePattern = (document.getElementById('filterNamePattern')?.value.trim()) || navFilter.namePattern || '';
  if (namePattern) {
    if (namePattern.startsWith('^')) {
      const parts = namePattern.slice(1).split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
      filtered = filtered.filter(p => !parts.some(excl => p.name.toLowerCase().startsWith(excl)));
    } else {
      const incl = namePattern.toLowerCase();
      filtered = filtered.filter(p => p.name.toLowerCase().includes(incl));
    }
  }

  // Per-column filters
  if (Object.keys(projColFilters).length > 0) {
    filtered = filtered.filter(p => {
      const info = projectInfo[p.id] || {};
      return Object.entries(projColFilters).every(([field, val]) => {
        if (!val) return true;
        const v = val.toLowerCase();
        let cell = '';
        if (field === 'name')    cell = (p.name||'').toLowerCase();
        else if (field === 'status')  cell = (info.status||'').toLowerCase();
        else if (field === 'client')  cell = (info.client||'').toLowerCase();
        else if (field === 'po')      cell = (info.po||'').toLowerCase();
        else if (field === 'quote')   cell = (info.quoteNumber||'').toLowerCase();
        else if (field === 'desc')    cell = (p.desc||info.desc||'').toLowerCase();
        else if (field === 'article') cell = (info.testArticleDesc||'').toLowerCase();
        else if (field === 'tentativeTest') cell = fmtScheduleCell(p.id).text.toLowerCase();
        else if (field === 'testcomplete')  cell = (info.testcompleteDate||'').toLowerCase();
        else if (field === 'witness')       cell = (info.customerWitness||'').toLowerCase();
        else if (field === 'contact')       cell = (info.clientContact||'').toLowerCase();
        else if (field === 'dcas')          cell = (info.dcas||'').toLowerCase();
        return cell.includes(v);
      });
    });
  }

  if (navFilter.status.size > 0) {
    filtered = filtered.filter(p => {
      const info = projectInfo[p.id] || {};
      // Never filter out closed projects via status filter when showClosed is on
      if (showClosed && (info.status || 'active') === 'closed') return true;
      return navFilter.status.has(info.status || 'active');
    });
  }

  // Task Condition filter — "Has / Has NO task where [field] [op] [value]".
  // Runs in-memory against taskStore; combines with everything above via AND,
  // same as the other filter axes.
  if (hasActiveTaskCond()) {
    filtered = filtered.filter(p => projectMatchesTaskCond(p, navFilter.taskCond));
  }

  const closedCount = projects.filter(p => (projectInfo[p.id] || {}).status === 'closed').length;
  if (subEl) subEl.textContent = filtered.length + ' of ' + projects.length + ' projects' +
    (!showClosed && closedCount > 0 ? ` (${closedCount} closed hidden)` : '') +
    (navFilter.status.size > 0 || namePattern || hasActiveTaskCond() ? ' (filtered)' : '');

  const STATUS_META = {
    jobprep:     { bg:'#a78bfa22', color:'#a78bfa', dot:'#a78bfa', label:'Procedure' },
    pending:     { bg:'#e8a23422', color:'#e8a234', dot:'#e8a234', label:'Pending' },
    pendretest:  { bg:'#fb923c22', color:'#fb923c', dot:'#fb923c', label:'Pending - ReTest' },
    active:      { bg:'#4caf7d22', color:'#4caf7d', dot:'#4caf7d', label:'Active' },
    inprogress:  { bg:'#2dd4bf22', color:'#2dd4bf', dot:'#2dd4bf', label:'In Progress' },
    onhold:      { bg:'#7a7a8522', color:'#7a7a85', dot:'#7a7a85', label:'On Hold' },
    complete:    { bg:'#5b9cf622', color:'#5b9cf6', dot:'#5b9cf6', label:'Complete' },
    testcomplete:{ bg:'#4caf7d22', color:'#4caf7d', dot:'#4caf7d', label:'Testing Complete' },
    closing:     { bg:'#e8a23422', color:'#e8a234', dot:'#e8a234', label:'Closing (Pending)' },
    closed:      { bg:'#55556622', color:'#555566', dot:'#555566', label:'Closed' },
  };

  if (filtered.length === 0) {
    container.innerHTML = `<div class="projtbl-empty">No projects match the current filter.<br><span style="font-size:12px">Adjust or clear your filter to see more projects.</span></div>`;
    return;
  }

  // Helpers available to both row building and header building
  const fmtMoney = n => n > 0 ? '$'+n.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2}) : '—';
  const truncate = (s, n=40) => s && s.length > n ? s.slice(0,n)+'…' : (s||'—');
  const fmtDate  = d => d ? new Date(d+'T00:00:00').toLocaleDateString('en-US',{month:'short',day:'numeric',year:'2-digit'}) : '—';

  // The visible optional columns, in user-saved order
  const visibleOptCols = getOrderedProjColDefs().filter(c => isProjColVisible(c.key));

  // Build a single optional cell for a given project + column
  // Returns HTML string for a <td> (with any color-rule styling applied)
  function buildOptCell(c, p, info) {
    let val = '—';
    let rawValue = null;      // value passed to colorRule
    let baseStyle = '';       // inline style before color rule (font, alignment, truncation)

    if (c.key === 'po') {
      val = info.po || '—';
      baseStyle = `font-family:'JetBrains Mono',monospace;font-size:11px`;
      rawValue = info.po;
    } else if (c.key === 'quote') {
      val = info.quoteNumber || '—';
      baseStyle = `font-family:'JetBrains Mono',monospace;font-size:11px`;
      rawValue = info.quoteNumber;
    } else if (c.key === 'desc') {
      const raw = p.desc || info.desc || '';
      val = truncate(raw);
      baseStyle = `font-size:12px;color:var(--muted);max-width:180px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis`;
      return `<td style="${baseStyle}" title="${raw.replace(/"/g,'&quot;')}">${val}</td>`;
    } else if (c.key === 'article') {
      const raw = info.testArticleDesc || '';
      val = truncate(raw);
      baseStyle = `font-size:12px;color:var(--muted);max-width:180px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis`;
      return `<td style="${baseStyle}" title="${raw.replace(/"/g,'&quot;')}">${val}</td>`;
    } else if (c.key === 'expected') {
      const expected  = info.expectedRevenue || 0;
      return `<td class="projtbl-amount" style="color:var(--green)">${fmtMoney(expected)}</td>`;
    } else if (c.key === 'billed') {
      const billed = info.billedRevenue || 0;
      return `<td class="projtbl-amount" style="color:var(--blue)">${fmtMoney(billed)}</td>`;
    } else if (c.key === 'hours') {
      const actualHours = info.actualHours || 0;
      return `<td style="font-family:'JetBrains Mono',monospace;font-size:11px;color:var(--blue)">${actualHours>0?actualHours.toFixed(1)+'h':'—'}</td>`;
    } else if (c.key === 'remaining') {
      const expected  = info.expectedRevenue || 0;
      const billed    = info.billedRevenue   || 0;
      const remaining = expected - billed;
      return `<td class="projtbl-amount" style="color:${remaining<0?'var(--red)':'var(--amber)'}">${expected>0?fmtMoney(remaining):'—'}</td>`;
    } else if (c.key === 'tentativeTest') {
      const sc = fmtScheduleCell(p.id);
      val = `<span style="font-size:11px;font-weight:600;color:${sc.color}">${sc.text}</span>`;
      rawValue = sc.text;
    } else if (c.key === 'testcomplete') {
      val = `<span style="font-size:11px;font-family:'JetBrains Mono',monospace">${fmtDate(info.testcompleteDate)}</span>`;
    } else if (c.key === 'dcas') {
      val = `<span style="font-size:11px">${info.dcas||'—'}</span>`;
      rawValue = info.dcas;
    } else if (c.key === 'witness') {
      val = `<span style="font-size:11px">${truncate(info.customerWitness,30)}</span>`;
      rawValue = info.customerWitness;
    } else if (c.key === 'dpas') {
      val = `<span style="font-size:11px;color:var(--muted)">${info.dpas||'—'}</span>`;
    } else if (c.key === 'cui') {
      val = `<span style="font-size:11px;color:var(--muted)">${info.cui||'—'}</span>`;
    } else if (c.key === 'creditHold') {
      val = info.creditHold
        ? `<span style="font-size:10px;font-weight:700;padding:2px 7px;border-radius:10px;background:rgba(208,64,64,0.15);color:var(--red)">YES</span>`
        : `<span style="color:var(--muted);font-size:11px">—</span>`;
    } else if (c.key === 'needPo') {
      val = info.needUpdatedPo
        ? `<span style="font-size:10px;font-weight:700;padding:2px 7px;border-radius:10px;background:rgba(232,162,52,0.15);color:var(--amber)">YES</span>`
        : `<span style="color:var(--muted);font-size:11px">—</span>`;
    } else if (c.key === 'contact') {
      val = `<span style="font-size:11px;color:var(--muted)">${truncate(info.clientContact,25)}</span>`;
    } else if (c.key === 'inHouse') {
      // Derived: any article for this project that was received and not yet shipped
      const hasInHouse = (typeof articleStore !== 'undefined' && Array.isArray(articleStore))
        ? articleStore.some(a => a.projId === p.id && a.receivedDate && (typeof artIsHere === 'function' ? artIsHere(a) : !a.shippedDate))
        : false;
      rawValue = hasInHouse;
      val = hasInHouse
        ? `<span style="font-size:10px;font-weight:700;padding:2px 7px;border-radius:10px">YES</span>`
        : `<span style="color:var(--muted);font-size:11px">—</span>`;
    }

    // Apply color rule if defined (cell-level background tint)
    let cellStyle = baseStyle;
    if (typeof c.colorRule === 'function') {
      const rule = c.colorRule(rawValue, info);
      if (rule && rule.bg) {
        cellStyle = (cellStyle ? cellStyle + ';' : '') + `background:${rule.bg}`;
        if (rule.color) cellStyle += `;color:${rule.color}`;
      }
    }
    // Inline double-click editing for editable project_info fields (gated by edit_project_info).
    // Editable cells swallow single clicks so the row's navigation doesn't fire, and open an
    // in-place editor on double-click. Users without the capability get the normal navigating cell.
    let editAttrs = '';
    if (PROJ_INLINE_TYPE[c.key] && projCanEditInline()) {
      editAttrs = ` class="projtbl-editable" data-col="${c.key}" data-proj-id="${p.id}"`
        + ` onclick="event.stopPropagation()" ondblclick="event.stopPropagation();startProjInlineEdit(this)"`
        + ` title="Double-click to edit"`;
    }
    return `<td${editAttrs}${cellStyle?` style="${cellStyle}"`:''}>${val}</td>`;
  }

  const rows = filtered.map(p => {
    const info  = projectInfo[p.id] || {};
    const st    = STATUS_META[info.status] || STATUS_META['active'];

    const optCells = visibleOptCols.map(c => buildOptCell(c, p, info)).join('');

    return `<tr data-proj-id="${p.id}" onclick="navToProject('${p.id}')">
      <td>
        <span class="projtbl-proj-name">
          <span class="projtbl-proj-emoji">${p.emoji}</span>${p.name}
        </span>
      </td>
      <td>
        <span class="projtbl-status" style="background:${st.bg};color:${st.color}">
          <span style="width:5px;height:5px;border-radius:50%;background:${st.dot};display:inline-block"></span>
          ${st.label}
        </span>
      </td>
      <td style="font-size:12px">${info.client||'—'}</td>
      ${optCells}
    </tr>`;
  }).join('');

  // Build sort key for a column header (for showing the sort arrow)
  const colSortKey = (c) => {
    // Most col keys are also the sort col key; 'desc' and 'article' aren't sortable today
    if (c.key === 'desc' || c.key === 'article') return null;
    return c.key;
  };

  container.innerHTML = `
    <table class="projtbl-table" id="projtblTable" style="min-width:1200px;table-layout:fixed">
      <colgroup>
        <col style="width:var(--ptc-name,220px)">
        <col style="width:var(--ptc-status,130px)">
        <col style="width:var(--ptc-client,160px)">
        ${visibleOptCols.map(c => `<col style="width:var(--ptc-${c.ptc},${c.width})">`).join('')}
      </colgroup>
      <thead>
        <tr>
          <th class="sortable" style="position:relative" onclick="setProjSort('name')">Project <span class="sort-icon ${projSortCol==='name'?'active':''}">${projSortCol==='name'?(projSortDir==='asc'?'▲':'▼'):'⇅'}</span><span class="itt-resizer" data-ptc="name"></span></th>
          <th class="sortable" style="position:relative" onclick="setProjSort('status')">Status <span class="sort-icon ${projSortCol==='status'?'active':''}">${projSortCol==='status'?(projSortDir==='asc'?'▲':'▼'):'⇅'}</span><span class="itt-resizer" data-ptc="status"></span></th>
          <th class="sortable" style="position:relative" onclick="setProjSort('client')">Company <span class="sort-icon ${projSortCol==='client'?'active':''}">${projSortCol==='client'?(projSortDir==='asc'?'▲':'▼'):'⇅'}</span><span class="itt-resizer" data-ptc="client"></span></th>
          ${visibleOptCols.map(c => {
            const sk = colSortKey(c);
            if (!sk) {
              return `<th style="position:relative">${c.label}<span class="itt-resizer" data-ptc="${c.ptc}"></span></th>`;
            }
            return `<th class="sortable" style="position:relative" onclick="setProjSort('${sk}')">${c.label} <span class="sort-icon ${projSortCol===sk?'active':''}">${projSortCol===sk?(projSortDir==='asc'?'▲':'▼'):'⇅'}</span><span class="itt-resizer" data-ptc="${c.ptc}"></span></th>`;
          }).join('')}
        </tr>
        <tr id="projColFilterRow" class="proj-col-filter-row">
          <th style="padding:4px 6px"><input class="proj-col-filter-input" data-field="name" placeholder="🔍" oninput="setProjColFilter(this)" style="width:100%"></th>
          <th style="padding:4px 6px"><input class="proj-col-filter-input" data-field="status" placeholder="🔍" oninput="setProjColFilter(this)" style="width:100%"></th>
          <th style="padding:4px 6px"><input class="proj-col-filter-input" data-field="client" placeholder="🔍" oninput="setProjColFilter(this)" style="width:100%"></th>
          ${visibleOptCols.map(c => {
            // Columns that don't make sense to filter get an empty cell
            const unfilterable = new Set(['expected','billed','hours','remaining','inHouse','creditHold','needPo','dpas','cui','testcomplete','tentativeTest']);
            if (unfilterable.has(c.key)) return '<th></th>';
            return '<th style="padding:4px 6px"><input class="proj-col-filter-input" data-field="'+c.key+'" placeholder="🔍" oninput="setProjColFilter(this)" style="width:100%"></th>';
          }).join('')}
        </tr>
      </thead>
      <tbody>${rows}</tbody>
    </table>`;
  setTimeout(() => {
    ptblInitResizers();
    // Restore col filter values and styles after re-render
    Object.entries(projColFilters).forEach(([field, val]) => {
      const inp = document.querySelector('.proj-col-filter-input[data-field="' + field + '"]' );
      if (inp) {
        inp.value = val;
        inp.style.borderColor = 'var(--amber-dim)';
        inp.style.background = 'rgba(192,122,26,0.08)';
      }
    });
  }, 0);
}
function navToProject(projId) {
  const p = projects.find(x => x.id === projId);
  if (!p) return;
  activeProjectId = projId;
  document.querySelectorAll('.nav-item').forEach(n => n.classList.remove('active'));
  document.getElementById('navProjects')?.classList.add('active');
  document.getElementById('topbarName').textContent = p.emoji + ' ' + p.name;

  // Reset to info tab
  document.querySelectorAll('.view-tab').forEach(t => t.classList.remove('active'));
  document.querySelector('.view-tab')?.classList.add('active');
  showProjectView('panel-info');

  const info = projectInfo[projId];
  const isClosed = !info || info.status === 'closed';
  if (isClosed && !_loadedClosedProjects.has(projId)) {
    const infoWrap = document.getElementById('infoWrap');
    if (infoWrap) infoWrap.innerHTML = '<div style="padding:40px;text-align:center;color:var(--muted);font-size:13px;">&#x23F3; Loading project data…</div>';
    loadClosedProject(projId).then(() => {
      renderInfoSheet(projId);
      renderProjStickyHeader(projId);
      switchProjTab('sub-info');
    });
  } else {
    renderInfoSheet(projId);
    renderProjStickyHeader(projId);
    switchProjTab('sub-info');
  }
}


// ===== PROJECT NAV FILTER =====
// ===== PROJECT NAV FILTER =====
const NAV_FILTER_STATUS = ['jobprep','pending','pendretest','active','inprogress','onhold','complete','testcomplete','closed'];
const NAV_FILTER_STATUS_LABELS = {jobprep:'Procedure',pending:'Pending',pendretest:'Pending - ReTest',active:'Active',inprogress:'In Progress',onhold:'On Hold',complete:'Complete',testcomplete:'Testing Complete',closed:'Closed'};
// NAV_FILTER_PHASE (the "Condition" filter — Waiting on TP Approval / Within 3
// Months / etc.) was removed: that field is no longer tracked, so filtering by
// it was dead weight. Kept nothing behind — see navFilter below (no .phase).

// ===== TASK CONDITION FILTER =====
// "Task contains / doesn't contain a task where [field] [is one of / op] [value]"
// — a third filter axis alongside Name Pattern / Status. Runs
// entirely against the in-memory taskStore (already realtime-synced from
// Supabase), so it needs no server round-trip. This is what answers questions
// like "active jobs with no procedure task" without the AI report's guesswork.
//
// Sales Category, Task Status, and Assignee are enumerable — the drawer shows
// them as a chip multi-select (like Status/Condition above) instead of a
// free-text box, so nobody has to remember or type category codes. Sales
// Category's chip list is built live from whatever codes actually appear in
// taskStore (the code list isn't fixed/known ahead of time); Task Status uses
// the app's known status enum; Assignee is built from the employees roster.
// Quote #, PO #, and Task Name stay free-text (contains/is exactly) since
// those values aren't a fixed set. Revenue Type was dropped — every task here
// is fixed-price, so it was never a useful filter.
const TASK_STATUS_OPTIONS = [
  { value: 'new',        label: 'New' },
  { value: 'inprogress', label: 'In Progress' },
  { value: 'prohold',    label: 'On Hold' },
  { value: 'complete',   label: 'Complete' },
  { value: 'billed',     label: 'Billed' },
  { value: 'cancelled',  label: 'Cancelled' },
];

const TASK_COND_FIELDS = {
  salesCat: { label: 'Sales Category', get: t => (t.salesCat || '').toString(), enumerable: true,
    optionsFn: () => {
      const set = new Set((typeof taskStore !== 'undefined' ? taskStore : []).map(t => (t.salesCat || '').toString().trim()).filter(Boolean));
      return [...set].sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).map(v => ({ value: v, label: v }));
    } },
  status: { label: 'Task Status', get: t => (t.status || '').toString(), enumerable: true,
    optionsFn: () => TASK_STATUS_OPTIONS },
  assign: { label: 'Assignee', get: t => (t.assign || '').toString(), enumerable: true,
    optionsFn: () => (typeof employees !== 'undefined' ? employees : [])
      .filter(e => e.isActive !== false)
      .map(e => ({ value: e.initials, label: e.name }))
      .sort((a, b) => a.label.localeCompare(b.label)) },
  quoteNum: { label: 'Quote #',   get: t => (t.quoteNum || '').toString(), enumerable: false },
  poNumber: { label: 'PO #',      get: t => (t.poNumber || '').toString(), enumerable: false },
  name:     { label: 'Task Name', get: t => (t.name     || '').toString(), enumerable: false },
};
const TASK_COND_OPS = {
  in:       { label: 'is one of (comma list)', test: (v, val) => val.split(',').map(s => s.trim().toLowerCase()).filter(Boolean).includes(v.toLowerCase()) },
  equals:   { label: 'is exactly',             test: (v, val) => v.toLowerCase() === val.trim().toLowerCase() },
  contains: { label: 'contains',               test: (v, val) => v.toLowerCase().includes(val.trim().toLowerCase()) },
};

function taskCondMatchesTask(t, cond) {
  const fieldDef = TASK_COND_FIELDS[cond.field];
  const opDef    = TASK_COND_OPS[cond.op];
  if (!fieldDef || !opDef) return false;
  return opDef.test(fieldDef.get(t), cond.value);
}

// True if project p satisfies the active task condition. cond.mode 'has' requires
// at least one matching task; 'missing' requires zero matching tasks.
function projectMatchesTaskCond(p, cond) {
  if (!cond || !cond.value || !cond.value.trim()) return true;
  const projTasks = taskStore.filter(t => t.proj === p.id);
  const anyMatch = projTasks.some(t => taskCondMatchesTask(t, cond));
  return cond.mode === 'has' ? anyMatch : !anyMatch;
}

function hasActiveTaskCond() {
  return !!(navFilter.taskCond && navFilter.taskCond.value && navFilter.taskCond.value.trim());
}

function currentTaskCondModeField() {
  return {
    mode:  document.getElementById('taskCondMode')?.value  || 'missing',
    field: document.getElementById('taskCondField')?.value || 'salesCat',
  };
}

// Builds the dynamic middle part of the Task Condition row: a chip multi-select
// for enumerable fields (Sales Category / Task Status / Assignee), or an
// op + text box for free-text fields (Quote #, PO #, Task Name).
function renderTaskCondControl() {
  const wrap = document.getElementById('taskCondControl');
  if (!wrap) return;
  const field = document.getElementById('taskCondField')?.value || 'salesCat';
  const fieldDef = TASK_COND_FIELDS[field];
  if (!fieldDef) return;

  if (fieldDef.enumerable) {
    const opts = fieldDef.optionsFn();
    const selected = new Set((navFilter.taskCond && navFilter.taskCond.field === field ? navFilter.taskCond.value : '')
      .split(',').map(s => s.trim()).filter(Boolean));
    wrap.innerHTML = opts.length
      ? `<div class="nav-filter-chips" id="taskCondChips" style="max-width:520px">` +
          opts.map(o => `<button type="button" class="nav-filter-chip ${selected.has(o.value) ? 'sel' : ''}" onclick="toggleTaskCondChipValue('${o.value.replace(/'/g, "\\'")}')">${o.label}</button>`).join('') +
        `</div>`
      : `<span style="font-size:11.5px;color:var(--muted)">No ${fieldDef.label.toLowerCase()} values found yet.</span>`;
  } else {
    const cond = (navFilter.taskCond && navFilter.taskCond.field === field) ? navFilter.taskCond : null;
    wrap.innerHTML = `
      <select id="taskCondOp" class="proj-filter-select" onchange="updateTaskCondFromUI()">
        <option value="contains">contains</option>
        <option value="equals">is exactly</option>
      </select>
      <input type="text" id="taskCondValue" placeholder="value…" oninput="updateTaskCondFromUI()" style="width:180px" />`;
    const opSel  = document.getElementById('taskCondOp');
    const valInp = document.getElementById('taskCondValue');
    if (opSel)  opSel.value  = cond?.op || 'contains';
    if (valInp) valInp.value = cond?.value || '';
  }
}

// Field select changed — the prior selection/value doesn't carry over to a
// different field, so reset it and rebuild the control for the new field.
function onTaskCondFieldChange() {
  navFilter.taskCond = null;
  renderTaskCondControl();
  updateTaskCondFromUI();
}

function onTaskCondModeChange() {
  updateTaskCondFromUI();
}

// Toggles one chip's value for an enumerable field (Sales Category / Task
// Status / Assignee), joining the selected set into the same comma-list
// format the free-text "is one of" path already used — no change needed to
// the matching engine above.
function toggleTaskCondChipValue(value) {
  const { mode, field } = currentTaskCondModeField();
  const selected = new Set((navFilter.taskCond && navFilter.taskCond.field === field ? navFilter.taskCond.value : '')
    .split(',').map(s => s.trim()).filter(Boolean));
  if (selected.has(value)) selected.delete(value); else selected.add(value);
  const joined = [...selected].join(', ');
  navFilter.taskCond = joined ? { mode, field, op: 'in', value: joined } : null;
  activeFilterName = null; // modified — no longer matches a saved filter
  renderTaskCondControl();
  updateNavFilterDot();
  renderSavedFiltersBar();
  updateProjViewsLabel();
  persistFilterState();
  if (document.getElementById('panel-projects')?.classList.contains('active')) renderProjectsTable();
}

// Reflects navFilter.taskCond into the drawer's mode/field selects, then
// rebuilds whichever control (chips or op+text) belongs to the current field.
function syncTaskCondUI() {
  const cond = navFilter.taskCond || { mode: 'missing', field: 'salesCat' };
  const m = document.getElementById('taskCondMode');
  const f = document.getElementById('taskCondField');
  if (m) m.value = cond.mode  || 'missing';
  if (f) f.value = cond.field || 'salesCat';
  renderTaskCondControl();
}

// Reads the free-text op+value path back into navFilter.taskCond (the chip
// path writes directly via toggleTaskCondChipValue). Also called on mode
// change to re-sync/re-render without touching the current selection.
function updateTaskCondFromUI() {
  const { mode, field } = currentTaskCondModeField();
  const fieldDef = TASK_COND_FIELDS[field];
  if (fieldDef && fieldDef.enumerable) {
    // Chip-driven fields keep their value as-is; just refresh mode.
    if (navFilter.taskCond) navFilter.taskCond.mode = mode;
  } else {
    const op    = document.getElementById('taskCondOp')?.value    || 'contains';
    const value = document.getElementById('taskCondValue')?.value || '';
    navFilter.taskCond = value.trim() ? { mode, field, op, value } : null;
  }
  activeFilterName = null; // modified — no longer matches a saved filter
  updateNavFilterDot();
  renderSavedFiltersBar();
  updateProjViewsLabel();
  persistFilterState();
  if (document.getElementById('panel-projects')?.classList.contains('active')) renderProjectsTable();
}

let showClosed = false;
let navFilter = { status: new Set(), namePattern: '', taskCond: null };
let projSortCol = 'name';
let projColFilters = {}; // { fieldKey: 'filterText' }
let projSortDir = 'asc';
let activeFilterName = null; // name of currently active saved filter

// Load saved filters from localStorage
function getSavedFilters() {
  try { return JSON.parse(localStorage.getItem('nuworkspace_saved_filters') || '[]'); } catch(e) { return []; }
}
function setSavedFilters(filters) {
  localStorage.setItem('nuworkspace_saved_filters', JSON.stringify(filters));
}

// Load last active filter on startup
(function loadSavedFilter() {
  try {
    const saved = JSON.parse(localStorage.getItem('nuworkspace_nav_filter') || '{}');
    if (saved.status) navFilter.status = new Set(saved.status);
    if (saved.namePattern) navFilter.namePattern = saved.namePattern;
    if (saved.taskCond) navFilter.taskCond = saved.taskCond;
    if (saved.activeFilterName) activeFilterName = saved.activeFilterName;
    if (saved.sortCol) projSortCol = saved.sortCol;
    if (saved.sortDir) projSortDir = saved.sortDir;
  } catch(e) {}
  // Sync UI once DOM is ready
  document.addEventListener('DOMContentLoaded', () => {
    const inp = document.getElementById('filterNamePattern');
    if (inp && navFilter.namePattern) inp.value = navFilter.namePattern;
    syncTaskCondUI();
    updateNavFilterDot();
    renderSavedFiltersBar();
    updateProjViewsLabel();
  });
})();

function persistFilterState() {
  localStorage.setItem('nuworkspace_nav_filter', JSON.stringify({
    status: [...navFilter.status],
    namePattern: navFilter.namePattern, taskCond: navFilter.taskCond, activeFilterName,
    sortCol: projSortCol, sortDir: projSortDir,
  }));
}

function setProjColFilter(input) {
  const field = input.dataset.field;
  const val = input.value; // don't trim while typing
  if (val.trim()) projColFilters[field] = val.trim();
  else delete projColFilters[field];
  // Highlight active filter inputs
  input.style.borderColor = val.trim() ? 'var(--amber-dim)' : '';
  input.style.background  = val.trim() ? 'rgba(192,122,26,0.08)' : '';
  // Apply filter to existing rows without full re-render
  _applyProjColFiltersToDOM();
  renderSavedFiltersBar();
}

function _applyProjColFiltersToDOM() {
  const tbody = document.querySelector('#projtblContainer table tbody');
  if (!tbody) { renderProjectsTable(); return; }
  const rows = tbody.querySelectorAll('tr[data-proj-id]');
  let visibleCount = 0;
  rows.forEach(row => {
    const projId = row.dataset.projId;
    const p = projects.find(x => x.id === projId);
    const info = projectInfo[projId] || {};
    const match = Object.entries(projColFilters).every(([field, val]) => {
      const v = val.toLowerCase();
      let cell = '';
      if (field === 'name')    cell = (p?.name||'').toLowerCase();
      else if (field === 'status')  cell = (info.status||'').toLowerCase();
      else if (field === 'client')  cell = (info.client||'').toLowerCase();
      else if (field === 'po')      cell = (info.po||'').toLowerCase();
      else if (field === 'quote')   cell = (info.quoteNumber||'').toLowerCase();
      else if (field === 'desc')    cell = ((p?.desc||'')||(info.desc||'')).toLowerCase();
      else if (field === 'article') cell = (info.testArticleDesc||'').toLowerCase();
      else if (field === 'tentativeTest') cell = fmtScheduleCell(projId).text.toLowerCase();
      else if (field === 'testcomplete')  cell = (info.testcompleteDate||'').toLowerCase();
      else if (field === 'witness')       cell = (info.customerWitness||'').toLowerCase();
      else if (field === 'contact')       cell = (info.clientContact||'').toLowerCase();
      else if (field === 'dcas')          cell = (info.dcas||'').toLowerCase();
      return cell.includes(v);
    });
    row.style.display = match ? '' : 'none';
    if (match) visibleCount++;
  });
  // Update subtitle count
  const subEl = document.getElementById('projtblSub');
  if (subEl && Object.keys(projColFilters).length > 0) {
    const total = rows.length;
    subEl.textContent = visibleCount + ' of ' + total + ' projects (column filtered)';
  }
}

function clearProjColFilters() {
  projColFilters = {};
  document.querySelectorAll('.proj-col-filter-input').forEach(i => {
    i.value = '';
    i.style.borderColor = '';
    i.style.background = '';
  });
  renderProjectsTable();
}

function setProjSort(col) {
  if (projSortCol === col) projSortDir = projSortDir === 'asc' ? 'desc' : 'asc';
  else { projSortCol = col; projSortDir = 'asc'; }
  persistFilterState();
  renderProjectsTable();
}

// The filter drawer was replaced by the always-visible filter bar. Kept as a
// no-op close so any remaining caller stays harmless.
function toggleNavFilter() {
  pfClosePops();
}

function buildNavFilterChips() {
  const sc = document.getElementById('filterStatusChips');
  if (sc) sc.innerHTML = NAV_FILTER_STATUS.map(s => `
    <button class="nav-filter-chip ${navFilter.status.has(s)?'sel':''}"
      onclick="toggleNavFilterChip('status','${s}',this)">${NAV_FILTER_STATUS_LABELS[s]||s}</button>`).join('');
}

function toggleNavFilterChip(group, value, el) {
  if (navFilter[group].has(value)) { navFilter[group].delete(value); el.classList.remove('sel'); }
  else { navFilter[group].add(value); el.classList.add('sel'); }
  activeFilterName = null; // modified — no longer matches a saved filter
  renderProjectNav();
  updateNavFilterDot();
  if (document.getElementById('panel-projects')?.classList.contains('active')) renderProjectsTable();
  updateProjViewsLabel();
}

function clearNavFilter() {
  navFilter.status.clear();
  navFilter.namePattern = '';
  navFilter.taskCond = null;
  projColFilters = {};          // "Clear all" clears the per-column boxes too
  activeFilterName = null;
  const inp = document.getElementById('filterNamePattern');
  if (inp) inp.value = '';
  buildNavFilterChips();
  syncTaskCondUI();
  renderSavedFiltersBar();
  updateNavFilterDot();
  persistFilterState();
  renderProjectsTable();
  updateProjViewsLabel();
  toast('Filter cleared');
}

function saveNamedFilter() {
  const nameInp = document.getElementById('filterSaveName');
  const name = nameInp ? nameInp.value.trim() : '';
  if (!name) { toast('Enter a name for this view'); nameInp && nameInp.focus(); return; }
  const namePattern = document.getElementById('filterNamePattern')?.value.trim() || '';
  navFilter.namePattern = namePattern;
  // navFilter.taskCond is already current — updateTaskCondFromUI() keeps it in sync.
  const filters = getSavedFilters().filter(f => f.name !== name); // overwrite if exists
  filters.push({ name, status: [...navFilter.status], namePattern, taskCond: navFilter.taskCond,
                 colVis: getProjCols(), colOrder: getProjColOrder() });
  setSavedFilters(filters);
  activeFilterName = name;
  if (nameInp) nameInp.value = '';
  persistFilterState();
  pfClosePops();
  renderProjViewsDropdown();
  renderProjectsTable();
  updateProjViewsLabel();
  toast('\u2713 View "' + name + '" saved');
}

function applyNamedFilter(name) {
  const filters = getSavedFilters();
  const f = filters.find(x => x.name === name);
  if (!f) return;
  navFilter.status = new Set(f.status || []);
  navFilter.namePattern = f.namePattern || '';
  navFilter.taskCond = f.taskCond || null;
  if (f.colVis) setProjCols(f.colVis);
  if (f.colOrder) setProjColOrder(f.colOrder);
  activeFilterName = name;
  buildNavFilterChips();
  buildColToggleChips();
  const inp = document.getElementById('filterNamePattern');
  if (inp) inp.value = navFilter.namePattern;
  syncTaskCondUI();
  persistFilterState();
  updateNavFilterDot();
  renderSavedFiltersBar();
  updateProjViewsLabel();
  renderProjectsTable();
  pfClosePops();
}

function deleteNamedFilter(name) {
  const filters = getSavedFilters().filter(f => f.name !== name);
  setSavedFilters(filters);
  if (activeFilterName === name) { activeFilterName = null; persistFilterState(); }
  renderSavedFiltersBar();
  updateProjViewsLabel();
  renderProjViewsDropdown();
}

// ===== RESET TO DEFAULT =====
// Clears column visibility overrides, column order, per-column filters, nav filter,
// sort, and active-filter marker. Restores factory defaults from PROJ_COL_DEFS.
function resetProjectsToDefault() {
  if (!confirm('Reset columns, order, filters, and sort back to defaults? Your saved filters will not be deleted.')) return;
  try {
    localStorage.removeItem('projColVis');
    localStorage.removeItem('projColOrder');
  } catch {}
  projColFilters = {};
  navFilter.status.clear();
  navFilter.namePattern = '';
  navFilter.taskCond = null;
  projSortCol = 'name';
  projSortDir = 'asc';
  activeFilterName = null;
  persistFilterState();
  // Clear UI inputs
  const nameInp = document.getElementById('filterNamePattern');
  if (nameInp) nameInp.value = '';
  document.querySelectorAll('.proj-col-filter-input').forEach(i => {
    i.value = ''; i.style.borderColor = ''; i.style.background = '';
  });
  buildNavFilterChips();
  syncTaskCondUI();
  buildColToggleChips();
  updateNavFilterDot();
  renderSavedFiltersBar();
  updateProjViewsLabel();
  renderProjectsTable();
  toast('↺ Reset to default');
}

// ===== VIEWS DROPDOWN =====
// Views open/close through the shared popover system, so opening one popover
// closes the others.
function toggleProjViewsDropdown(ev) {
  if (ev) ev.stopPropagation();
  renderProjViewsDropdown();
  pfTogglePop('projViewsDropdown', document.getElementById('projViewsBtn'));
}

// The views menu now also holds the "save current as" box.
function renderProjViewsDropdown() {
  const dd = document.getElementById('projViewsDropdown');
  if (!dd) return;
  const filters = getSavedFilters();
  const active  = activeFilterName;

  const row = (name, isActive, deletable) => {
    const safe = (name || '').replace(/'/g, "\\'");
    return `<button type="button" class="pf-vrow ${isActive ? 'active' : ''}" onclick="selectProjView('${deletable ? safe : ''}')">
      <span class="pf-tick">${isActive ? '&#x2713;' : ''}</span>
      <span style="flex:1">${name}</span>
      ${deletable ? `<span class="pf-vdel" onclick="event.stopPropagation();deleteProjView('${safe}')" title="Delete this view">&#x2715;</span>` : ''}
    </button>`;
  };

  const body = row('Default', !active, false)
    + (filters.length ? '<div class="pf-vsep"></div>' : '')
    + filters.map(f => row(f.name, active === f.name, true)).join('');

  dd.innerHTML = `<div style="padding:4px 0">${body}</div>
    <div class="pf-vsave">
      <span class="pf-vhint">Saves the current filters, columns and column order.</span>
      <div class="pf-vsave-row">
        <input type="text" id="filterSaveName" placeholder="Name this view&hellip;" autocomplete="off"
               onkeydown="if(event.key==='Enter')saveNamedFilter()" />
        <button type="button" onclick="saveNamedFilter()">Save</button>
      </div>
    </div>`;
  const lbl = document.getElementById('projViewsLabel');
  if (lbl) lbl.textContent = active || 'Default';
}

function selectProjView(name) {
  pfClosePops();
  if (!name) {
    // "Default" chosen — same as reset, but skip the confirm prompt
    try {
      localStorage.removeItem('projColVis');
      localStorage.removeItem('projColOrder');
    } catch {}
    projColFilters = {};
    navFilter.status.clear();
    navFilter.namePattern = '';
    navFilter.taskCond = null;
    projSortCol = 'name';
    projSortDir = 'asc';
    activeFilterName = null;
    persistFilterState();
    const nameInp = document.getElementById('filterNamePattern');
    if (nameInp) nameInp.value = '';
    document.querySelectorAll('.proj-col-filter-input').forEach(i => {
      i.value = ''; i.style.borderColor = ''; i.style.background = '';
    });
    buildNavFilterChips();
    syncTaskCondUI();
    buildColToggleChips();
    updateNavFilterDot();
    renderSavedFiltersBar();
    updateProjViewsLabel();
    renderProjectsTable();
    toast('✓ Default view');
    return;
  }
  applyNamedFilter(name);
  updateProjViewsLabel();
}

function deleteProjView(name) {
  if (!confirm('Delete saved view "' + name + '"? Your current columns and filters will stay as they are.')) return;
  deleteNamedFilter(name); // already handles activeFilterName reset + refresh
  renderProjViewsDropdown();
  updateProjViewsLabel();
  toast('View "' + name + '" deleted');
}

function updateProjViewsLabel() {
  const lbl = document.getElementById('projViewsLabel');
  if (!lbl) return;
  lbl.textContent = activeFilterName || 'Default';
}

// The saved-filters bar was removed with the drawer; this is now the hook that
// refreshes the filter bar. Every existing call site keeps working unchanged.
function renderSavedFiltersBar() {
  pfSyncBar();
}

function saveNavFilter() { saveNamedFilter(); } // backward compat

// Central sync point for the filter bar. Called from toggleNavFilterChip,
// updateTaskCondFromUI, toggleTaskCondChipValue, clearNavFilter, applyNamedFilter
// and resetProjectsToDefault, so the bar always matches state.
function updateNavFilterDot() {
  pfSyncBar();
}

async function toggleShowClosed() {
  // project_info for all projects (open + closed) is already loaded at startup
  // tasks for closed projects load individually on demand when clicking into a project
  showClosed = !showClosed;
  // Clear col filters when toggling closed — DOM filter rows change so stale filters cause blank screen
  projColFilters = {};
  const btn = document.getElementById('showClosedBtn');
  if (btn) {
    btn.classList.toggle('on', showClosed);
    btn.innerHTML = showClosed ? '&#x1F513; Hide Closed' : '&#x1F512; Show Closed';
  }
  renderProjectsTable();
}

// NOTE: this file used to carry a second, weaker set of definitions for
// toggleNavFilter / buildNavFilterChips / toggleNavFilterChip / clearNavFilter /
// saveNavFilter / updateNavFilterDot right here. Because later function
// declarations win, those dupes silently shadowed the fuller versions above —
// e.g. Clear stopped resetting Name Pattern, and the filter dot didn't light
// up for a Name-Pattern-only filter. Removed as part of adding the Task
// Condition filter so the new axis doesn't get shadowed the same way.

function renderProjectNav(){
  // Sidebar project list removed — projects now shown in table view
  updateNavFilterDot();
  if (document.getElementById('panel-projects')?.classList.contains('active')) renderProjectsTable();
}




// ===== PROJECT MODAL =====
// ===== PROJECT MODAL =====
let pColor=COLORS[0],pEmoji='📁',pTeam=new Set(),pPrivate=false;

function openProjectModal(){
  pColor=COLORS[0]; pEmoji='📁'; pTeam=new Set(); pPrivate=false;
  document.getElementById('projName').value='';
  document.getElementById('projDesc').value='';
  document.getElementById('projStart').value='';
  document.getElementById('projEnd').value='';
  document.getElementById('projEmojiBtn').textContent=pEmoji;
  document.getElementById('emojiPickerWrap').style.display='none';

  // Private projects are owner-only. The control isn't rendered at all for
  // anyone else — nothing to mis-click, and nothing to ask about.
  const isOwner = !!(typeof currentEmployee !== 'undefined' && currentEmployee && currentEmployee.isOwner);
  const privField = document.getElementById('projPrivateField');
  const privCheck = document.getElementById('projPrivate');
  if (privCheck) privCheck.checked = false;
  if (privField) privField.style.display = isOwner ? '' : 'none';
  // The member picker only means anything for a private project — for any other
  // project nothing reads it, so it stays hidden until Private is ticked.
  const teamField = document.getElementById('projTeamField');
  if (teamField) teamField.style.display = 'none';

  const internalCheck = document.getElementById('projInternal');
  if (internalCheck) internalCheck.checked = false;

  // saveProject() leaves the button disabled after a successful save.
  const createBtn = document.querySelector('#projectModal .btn-primary');
  if (createBtn) { createBtn.disabled = false; createBtn.textContent = 'Create Project'; }

  buildSwatches(); buildEmojiGrid(); buildProjTeam();
  document.getElementById('projectModal').classList.add('open');
  setTimeout(()=>document.getElementById('projName').focus(),80);
}

// Toggling Private reveals the member picker.
function togProjPrivate(on){
  pPrivate = !!on;
  const teamField = document.getElementById('projTeamField');
  if (teamField) teamField.style.display = pPrivate ? '' : 'none';
  if (pPrivate) buildProjTeam();
}

function closeProjectModal(){document.getElementById('projectModal').classList.remove('open');}

function buildSwatches(){
  document.getElementById('colorSwatches').innerHTML=COLORS.map(c=>`
    <div class="swatch ${c===pColor?'sel':''}" style="background:${c}" onclick="pickColor('${c}',this)"></div>
  `).join('');
}

function pickColor(c,el){
  pColor=c;
  document.querySelectorAll('.swatch').forEach(s=>s.classList.remove('sel'));
  el.classList.add('sel');
}

function buildEmojiGrid(){
  document.getElementById('emojiGrid').innerHTML=EMOJIS.map(e=>`
    <div class="emoji-opt ${e===pEmoji?'sel':''}" onclick="pickEmoji(this,'${e}')">${e}</div>
  `).join('');
}

function pickEmoji(el,e){
  pEmoji=e;
  document.querySelectorAll('.emoji-opt').forEach(x=>x.classList.remove('sel'));
  el.classList.add('sel');
  document.getElementById('projEmojiBtn').textContent=e;
  document.getElementById('emojiPickerWrap').style.display='none';
}

function toggleEmojiPicker(){
  const w=document.getElementById('emojiPickerWrap');
  w.style.display=w.style.display==='none'?'block':'none';
}

function buildProjTeam(){
  const grid = document.getElementById('projTeamGrid');
  if (employees.length === 0) {
    grid.innerHTML = '<div style="font-size:12.5px;color:var(--muted);padding:8px 4px">No employees yet — add some in the Employees panel first.</div>';
    return;
  }
  grid.innerHTML = employees.filter(e => e.isActive !== false).map(e=>`
    <div class="chip ${pTeam.has(e.id)?'sel':''}" onclick="togProjMember('${e.id}',this)">
      <div class="chip-av" style="background:${e.color}">${e.initials}</div>
      <span class="chip-name">${e.name}</span>
      <div class="chip-chk">${pTeam.has(e.id)?'&#x2713;':''}</div>
    </div>`).join('');
}

function togProjMember(id,el){
  if(pTeam.has(id)){pTeam.delete(id);el.classList.remove('sel');el.querySelector('.chip-chk').innerHTML='';}
  else{pTeam.add(id);el.classList.add('sel');el.querySelector('.chip-chk').innerHTML='&#x2713;';}
}




// ===== ACTIVE PROJECT STATE =====
// ===== ACTIVE PROJECT STATE =====
let activeProjectId = null; // null = All Projects


// ===== PROJECT SELECTION =====
// ===== PROJECT SELECTION =====
function showProjectView(panelId) {
  const subMap = {'panel-info':'sub-info','panel-tasks':'sub-tasks','panel-expenses':'sub-expenses','panel-invoicing':'sub-invoicing'};
  const subId = subMap[panelId];
  if (subId) {
    document.querySelectorAll('.view-panel').forEach(p => p.classList.remove('active'));
    document.getElementById('panel-project').classList.add('active');
    switchProjTab(subId);
    return;
  }
  document.querySelectorAll('.view-panel').forEach(p => p.classList.remove('active'));
  const el = document.getElementById(panelId);
  if (el) el.classList.add('active');
}

function selectProject(id, el) {
  activeProjectId = id;
  const p = id ? projects.find(x => x.id === id) : null;

  // Update topbar name
  document.getElementById('topbarName').textContent = p ? p.emoji + ' ' + p.name : 'All Projects';

  // Update sidebar active state
  document.querySelectorAll('.nav-item').forEach(n => n.classList.remove('active'));
  if (el) el.classList.add('active');

  // Always return to info panel when selecting a project
  showProjectView('panel-info');

  // Re-render data
  renderAllViews();
  renderProjStickyHeader(activeProjectId);

  // For closed projects, wait for data to load before rendering
  const info = projectInfo[id];
  const isClosed = !info || info.status === 'closed';
  if (id && isClosed && typeof loadClosedProject === 'function' && !_loadedClosedProjects.has(id)) {
    const infoWrap = document.getElementById('infoWrap');
    if (infoWrap) infoWrap.innerHTML = '<div style="padding:40px;text-align:center;color:var(--muted);font-size:13px;">&#x23F3; Loading project data\u2026</div>';
    loadClosedProject(id).then(() => {
      renderInfoSheet(id);
      switchProjTab('sub-info');
    });
  } else {
    renderInfoSheet(activeProjectId);
    switchProjTab('sub-info');
  }
}

function selectAllProjects(el) { openDashboardPanel(el); }

// ===== SAVE PROJECT =====
async function saveProject() {
  const name = document.getElementById('projName').value.trim();
  if (!name) {
    const inp = document.getElementById('projName');
    inp.style.borderColor = 'var(--red)'; inp.style.boxShadow = '0 0 0 3px rgba(224,92,92,0.18)';
    inp.focus(); setTimeout(() => { inp.style.borderColor = ''; inp.style.boxShadow = ''; }, 1800);
    return;
  }

  // Prevent double-submit
  const btn = document.querySelector('#projectModal .btn-primary');
  if (btn && btn.disabled) return;
  if (btn) { btn.disabled = true; btn.textContent = 'Saving…'; }

  const desc = document.getElementById('projDesc').value.trim();
  const start = document.getElementById('projStart').value;
  const end   = document.getElementById('projEnd').value;

 if (!sb) {
    try {
      sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY, {
        auth: {
          storage: window.nulabsSessionStorage,
          autoRefreshToken: true,
          persistSession: true,
          detectSessionInUrl: true
        }
      });
    } catch(e) {
      toast('⚠ Not connected to Supabase');
      if (btn) { btn.disabled = false; btn.textContent = 'Create Project'; }
      return;
    }
  }

  const isInternal = !!document.getElementById('projInternal')?.checked;

  // The id is made here and the row is NOT read back. Reading it back makes
  // Postgres apply the "can you see it" rule before the creator is on a private
  // project's roster, which rejects the whole insert (42501).
  const saved = { id: crypto.randomUUID() };
  const row = { id: saved.id, name, description: desc, color: pColor, emoji: pEmoji, is_private: pPrivate, is_internal: isInternal };
  let saveErr = null;
  try {
    const { error } = await sb.from('projects').insert(row);
    saveErr = error;
  } catch (e) { saveErr = e; }
  if (saveErr) {
    console.error('insert projects', saveErr);
    toast('⚠ Could not save project: ' + (saveErr.message || saveErr.code || 'unknown error'));
    if (btn) { btn.disabled = false; btn.textContent = 'Create Project'; }
    return;
  }

  // Private project → write the roster. A database trigger already enrols the
  // creator, so you cannot lock yourself out; this adds everyone else picked.
  // (That trigger is why creating from here is safer than flipping is_private
  // in the SQL editor, which has no user identity to enrol.)
  if (pPrivate) {
    try {
      const me = (typeof currentEmployee !== 'undefined' && currentEmployee) ? currentEmployee.id : null;
      const ids = new Set(pTeam);
      if (me) ids.add(me);
      const rows = [...ids].map(id => ({ project_id: saved.id, employee_id: id, added_by: me }));
      if (rows.length) {
        const { error } = await sb.from('project_members').upsert(rows, { onConflict: 'project_id,employee_id' });
        if (error) throw error;
      }
    } catch (e) {
      console.error('project_members', e);
      // The project exists and the creator is enrolled by the trigger, so this
      // is recoverable — say so rather than implying the whole save failed.
      toast('⚠ Project created, but some members were not added: ' + (e.message || 'unknown'));
    }
  }

  const today = new Date().toISOString().split('T')[0];
  await dbInsert('project_info', {
    project_id: saved.id, phase: 'Waiting on TP Approval', status: 'jobprep',
    start_date: today, end_date: null,
  });

  // The realtime feed may have added it already while we were saving.
  projects = projects.filter(p => p.id !== saved.id);
  projects.push({ id: saved.id, name, color: pColor, emoji: pEmoji, desc, is_internal: isInternal, createdAt: new Date().toISOString().split('T')[0] });
  projectInfo[saved.id] = { po:'', contract:'', phase:'Waiting on TP Approval', status:'jobprep',
    startDate: today, endDate: '', tentativeTestDate: '', client:'', clientContact:'', clientEmail:'',
    clientPhone:'', billingType:'Fixed Fee', invoiced:'', remaining:'', notes:'', desc,
    dcas:'', customerWitness:'', tpApproval:'', dpas:'', cui:'', testDesc:'', testArticleDesc:'', quoteNumber:'' };
  renderProjectNav(); rebuildProjDropdown();
  closeProjectModal();
  toast(pEmoji + ' "' + name + '" created');
  renderProjectsTable();
  logActivity('projects', saved.id, name, 'Project Created');
  // Auto-open the new project in edit mode
  setTimeout(() => {
    selectProjectById(saved.id);
  }, 100);
}


const _origToggleInfoTask = typeof toggleInfoTask !== "undefined" ? toggleInfoTask : ()=>{};
window.toggleInfoTask = async function(idx, projId) {
  if (idx < 0 || idx >= taskStore.length) return;
  const t = taskStore[idx];
  t.done = !t.done;
  t.status = t.done ? 'complete' : 'inprogress';
  if (t._id) await dbUpdate('tasks', t._id, { done: t.done, status: t.status });
  renderInfoTasks(projId, currentTaskFilter);
  updateStatsBar();
  const ring = document.querySelector('.ring-fill');
  const pctEl = document.querySelector('.info-progress-pct');
  if (ring || pctEl) {
    const pt = taskStore.filter(x => x.proj === projId);
    const pct = pt.length ? Math.round(pt.filter(x=>x.done).length/pt.length*100) : 0;
    const circ = 2*Math.PI*20;
    if (ring) ring.setAttribute('stroke-dashoffset', circ-(pct/100)*circ);
    if (pctEl) pctEl.textContent = pct+'%';
  }
};


// ===== PROJECTS FILTER BAR =====
// One always-visible filter bar replaces the old drawer. Everything below is
// presentation: the filter state itself still lives in navFilter / projColFilters.
let _pfOpenPop = null;

// 'closing' is a real project status but isn't in NAV_FILTER_STATUS_LABELS.
const PF_EXTRA_STATUS_LABELS = { closing: 'Closing (Pending)' };

function pfTogglePop(id, btn) {
  const el = document.getElementById(id);
  if (!el) return;
  const wasOpen = el.classList.contains('open');
  pfClosePops();
  if (wasOpen) return;
  if (id === 'projColPop') buildColToggleChips();
  if (id === 'projTaskPop') syncTaskCondUI();
  el.classList.add('open');
  if (btn) btn.classList.add('on');
  _pfOpenPop = { el, btn };
  pfSyncBar();
}

function pfClosePops() {
  document.querySelectorAll('.pf-pop.open').forEach(p => p.classList.remove('open'));
  _pfOpenPop = null;
  pfSyncBar();
}

// One document-level dismisser for every popover in the header.
document.addEventListener('click', (e) => {
  if (!_pfOpenPop) return;
  // A click that re-rendered the popover's own contents (toggling a column,
  // a category chip, deleting a view) leaves e.target detached from the
  // document — that is our own re-render, not an outside click.
  if (!document.body.contains(e.target)) return;
  if (_pfOpenPop.el.contains(e.target)) return;
  if (_pfOpenPop.btn && _pfOpenPop.btn.contains(e.target)) return;
  pfClosePops();
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && _pfOpenPop) pfClosePops(); });

/* ---- name pattern ---- */
function pfOnNameInput() {
  navFilter.namePattern = document.getElementById('filterNamePattern')?.value || '';
  activeFilterName = null;
  persistFilterState();
  renderProjectsTable();   // renderProjectsTable() calls renderSavedFiltersBar() -> pfSyncBar()
  updateProjViewsLabel();
}
function pfClearName() {
  const inp = document.getElementById('filterNamePattern');
  if (inp) inp.value = '';
  pfOnNameInput();
}

/* ---- status strip ---- */
function pfToggleStatus(key) {
  if (key === '__all') navFilter.status.clear();
  else if (navFilter.status.has(key)) navFilter.status.delete(key);
  else navFilter.status.add(key);
  activeFilterName = null;
  persistFilterState();
  renderProjectNav();
  updateProjViewsLabel();
  renderProjectsTable();
}

/* ---- task condition ---- */
function pfSetTaskMode(mode) {
  const m = document.getElementById('taskCondMode');
  if (m) m.value = mode;
  onTaskCondModeChange();   // existing function; re-reads mode and re-renders
  pfSyncBar();
}
function pfClearTaskCond() {
  navFilter.taskCond = null;
  activeFilterName = null;
  syncTaskCondUI();
  persistFilterState();
  updateProjViewsLabel();
  renderProjectsTable();
}

// Human-readable label for one task-condition value (codes -> names).
function pfTaskValueLabel(field, value) {
  if (field === 'status') {
    const m = TASK_STATUS_OPTIONS.find(o => o.value === value);
    return m ? m.label : value;
  }
  if (field === 'assign') {
    const e = (typeof employees !== 'undefined' ? employees : []).find(x => x.initials === value);
    return e ? e.name : value;
  }
  return value;
}

// "Jobs with no task in sales category 42 or 44."
function pfTaskSentence() {
  const c = navFilter.taskCond;
  if (!c || !c.value || !c.value.trim()) return '';
  const vals = c.value.split(',').map(s => s.trim()).filter(Boolean).map(v => pfTaskValueLabel(c.field, v));
  const verb = c.mode === 'has' ? 'with a task' : 'with no task';
  const prep = c.field === 'salesCat' ? 'in sales category'
             : c.field === 'status'   ? 'whose status is'
             : c.field === 'assign'   ? 'assigned to'
             : 'whose ' + (TASK_COND_FIELDS[c.field]?.label || c.field).toLowerCase() + ' contains';
  return `Jobs <em>${verb}</em> ${prep} <em>${vals.join(' or ')}</em>.`;
}

/* ---- open the views popover with the name box focused ---- */
function pfOpenSaveView(ev) {
  if (ev) ev.stopPropagation();
  const dd = document.getElementById('projViewsDropdown');
  if (dd && !dd.classList.contains('open')) toggleProjViewsDropdown(ev);
  setTimeout(() => document.getElementById('filterSaveName')?.focus(), 30);
}

/* ---- reset only the columns (the Columns popover's Reset) ---- */
function pfResetColumns() {
  try {
    localStorage.removeItem('projColVis');
    localStorage.removeItem('projColOrder');
  } catch (e) {}
  buildColToggleChips();
  renderProjectsTable();
  toast('↺ Columns reset to default');
}

/* ---- the one function that keeps the bar honest ---- */
function pfSyncBar() {
  // active filter pills
  const box = document.getElementById('pfPills');
  if (box) {
    const pills = [];
    const esc = s => String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/"/g,'&quot;');
    const pill = (label, value, onRemove) =>
      `<span class="pf-pill"><span class="pf-pill-k">${label}:</span>${esc(value)}
        <button type="button" onclick="${onRemove}" title="Remove this filter">&#x2715;</button></span>`;

    if (navFilter.namePattern) pills.push(pill('Name', navFilter.namePattern, 'pfClearName()'));

    navFilter.status.forEach(s => {
      const lbl = NAV_FILTER_STATUS_LABELS[s] || PF_EXTRA_STATUS_LABELS[s] || s;
      pills.push(pill('Status', lbl, `pfToggleStatus('${s}')`));
    });

    if (typeof hasActiveTaskCond === 'function' && hasActiveTaskCond()) {
      const c = navFilter.taskCond;
      const vals = c.value.split(',').map(s => s.trim()).filter(Boolean)
                    .map(v => pfTaskValueLabel(c.field, v)).join(', ');
      const label = (c.mode === 'has' ? 'Has ' : 'No ') + (TASK_COND_FIELDS[c.field]?.label || c.field).toLowerCase();
      pills.push(pill(label, vals, 'pfClearTaskCond()'));
    }

    if (Object.keys(projColFilters).length) {
      pills.push(pill('Column search', Object.keys(projColFilters).length + ' active', 'clearProjColFilters()'));
    }

    box.innerHTML = pills.length ? pills.join('')
      : '<span class="pf-pills-empty">No filters &mdash; showing all open jobs</span>';

    const clearBtn = document.getElementById('pfClearAll');
    if (clearBtn) clearBtn.disabled = pills.length === 0;
  }

  // search box clear affordance
  const sw = document.getElementById('pfSearchWrap');
  const si = document.getElementById('filterNamePattern');
  if (sw && si) sw.classList.toggle('filled', !!si.value);

  // task button lit when a condition is set (or its popover is open)
  const tb = document.getElementById('projTaskBtn');
  if (tb) {
    const on = (typeof hasActiveTaskCond === 'function' && hasActiveTaskCond())
      || document.getElementById('projTaskPop')?.classList.contains('open');
    tb.classList.toggle('on', !!on);
  }

  // closed toggle + views/columns button states
  const cb = document.getElementById('showClosedBtn');
  if (cb) cb.classList.toggle('on', !!showClosed);
  const vb = document.getElementById('projViewsBtn');
  if (vb) vb.classList.toggle('on', !!document.getElementById('projViewsDropdown')?.classList.contains('open'));
  const colb = document.getElementById('projColBtn');
  if (colb) colb.classList.toggle('on', !!document.getElementById('projColPop')?.classList.contains('open'));

  // mode segment + plain-English preview inside the task popover
  const mode = document.getElementById('taskCondMode')?.value || 'missing';
  document.getElementById('pfModeHas')?.setAttribute('aria-pressed', String(mode === 'has'));
  document.getElementById('pfModeMissing')?.setAttribute('aria-pressed', String(mode === 'missing'));
  const prev = document.getElementById('pfTaskPreview');
  if (prev) {
    const s = pfTaskSentence();
    prev.innerHTML = s || 'Pick one or more values &mdash; the rule reads back here in plain English.';
  }

  // column count badge
  const cnt = document.getElementById('projColCount');
  if (cnt) cnt.textContent = PROJ_COL_DEFS.filter(c => isProjColVisible(c.key)).length;
}

/* Show Closed button text — toggleShowClosed() already flips showClosed and
   re-renders; this keeps its label/appearance in the new button style. */
document.addEventListener('DOMContentLoaded', () => {
  syncTaskCondUI();
  pfSyncBar();
});
