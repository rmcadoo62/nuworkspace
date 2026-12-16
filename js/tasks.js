
// ===== TASK LIST DATA =====
// ===== TASK LIST DATA =====

function renderTaskList(tasks,cid){
  document.getElementById(cid).innerHTML=tasks.map((t,i)=>{
    const p=projects.find(x=>x.id===t.proj);
    const m=(t.assignId&&employees.find(x=>x.id===t.assignId))||employees.find(x=>x.initials===t.assign)||{color:'#555'};
    const pt=p?`<span class="task-proj-tag" style="background:${p.color}22;color:${p.color}">${p.emoji} ${p.name}</span>`:'';
    return`<div class="task-row" style="animation-delay:${i*.04}s">
      <div class="task-check ${t.done?'done':''}" onclick="toggleTask(this)">${t.done?'&#x2713;':''}</div>
      <div class="task-name ${t.done?'done':''}">${t.name}</div>
      ${pt}
      <div class="task-assign-av" style="background:${m.color||'#555'};color:#fff">${m.initials||t.assign||''}</div>
      <div class="task-due ${t.overdue?'overdue':''}">${t.overdue?'&#x26A0; ':''}${t.due}</div>
    </div>`;
  }).join('');
}

function toggleTask(el){
  const done=el.classList.toggle('done');
  el.innerHTML=done?'&#x2713;':'';
  el.nextElementSibling.classList.toggle('done');
  event.stopPropagation();
}


// ===== INDENTED =====
// ===== INDENTED =====
// ===== TASK MODAL =====
// ===== TASK MODAL =====
let tPri='low',tAssign=new Set(),tTags=[];
let lockedProjectId = null;

// ── No-price task notification ─────────────────────────────────────────────
const LINDA_UUID = 'cc75ba64-df6e-4d3d-9e12-e6c1c13b2c5f';

async function notifyLindaNoPriceTask(taskId, taskName, projId) {
  if (!sb || !currentUser) return;

  const linda = employees.find(e => e.id === LINDA_UUID);
  if (!linda) return; // safety — if Linda's record isn't loaded, bail quietly

  const proj  = projects.find(p => p.id === projId);
  const projLabel = proj ? (proj.emoji + ' ' + proj.name) : 'a project';

  // Author = whoever is logged in right now
  const authorEmp      = currentEmployee || employees.find(e => e.userId === currentUser.id) || {};
  const authorName     = authorEmp.name     || currentUser.email?.split('@')[0] || 'System';
  const authorInitials = authorEmp.initials || authorName[0]?.toUpperCase() || '?';
  const authorColor    = authorEmp.color    || '#888';

  const msgText = `⚠️ Task "${taskName}" was saved with no price on ${projLabel}. Needs review.`;

  try {
    // 1. Post chatter message to the project, notifying Linda
    const { data: chatRow, error: chatErr } = await sb.from('chatter').insert([{
      proj_id:         projId,
      author_id:       currentUser.id,
      author_name:     authorName,
      author_initials: authorInitials,
      author_color:    authorColor,
      text:            msgText,
      attachments:     [],
      notify_ids:      [LINDA_UUID],
      reply_to:        null,
      created_at:      new Date().toISOString(),
    }]).select().single();

    if (chatErr) { console.warn('No-price chatter post failed:', chatErr); return; }

    // 2. Insert bell notification row for Linda
    await sb.from('chatter_notifs').insert([{
      employee_id:   LINDA_UUID,
      proj_id:       projId,
      msg_id:        chatRow.id,
      from_name:     authorName,
      from_initials: authorInitials,
      from_color:    authorColor,
      preview:       msgText.slice(0, 80),
      is_read:       false,
      created_at:    new Date().toISOString(),
    }]);

    // 3. Fire email via existing edge function
    await sb.functions.invoke('send-notification', {
      body: {
        type: 'chatter_mention',
        data: {
          mentionedIds: [LINDA_UUID],
          authorName,
          projectName:  projLabel,
          messageText:  msgText,
        }
      }
    });

  } catch(e) {
    console.warn('notifyLindaNoPriceTask failed:', e);
  }
}

// ── Task assignment notification ───────────────────────────────────────────
// Bell-only push to the assignee (NO chatter post, so the home feed stays
// clean) plus an email via the existing edge function. Mirrors the safe
// msg_id:null shape used by notifyJordanOfClosing. Skips self-assignment and
// no-ops if the assignee can't be resolved. Best-effort: errors are logged.
async function notifyAssignee(assigneeId, taskName, projId) {
  if (!sb || !assigneeId) return;

  const assignee = employees.find(e => e.id === assigneeId);
  if (!assignee) return;                                  // can't resolve recipient
  if (currentEmployee && currentEmployee.id === assigneeId) return;  // no self-notify

  const proj      = projects.find(p => p.id === projId);
  const projLabel = proj ? (proj.emoji + ' ' + proj.name) : 'a project';
  const fromName     = currentEmployee?.name     || currentUser?.email?.split('@')[0] || 'System';
  const fromInitials = currentEmployee?.initials || '?';
  const fromColor    = currentEmployee?.color    || '#5b9cf6';
  const msgText = `\u{1F4CC} ${fromName} assigned you to: ${taskName} (${projLabel})`;

  try {
    // Bell notification only — no chatter row, so nothing hits Recent Chatter.
    await sb.from('chatter_notifs').insert([{
      employee_id:   assigneeId,
      msg_id:        null,
      proj_id:       projId || null,
      from_name:     fromName,
      from_initials: fromInitials,
      from_color:    fromColor,
      preview:       msgText.slice(0, 120),
      is_read:       false,
      created_at:    new Date().toISOString(),
    }]);

    // Email via the existing edge function (reuses the mention path).
    await sb.functions.invoke('send-notification', {
      body: {
        type: 'chatter_mention',
        data: {
          mentionedIds: [assigneeId],
          authorName:   fromName,
          projectName:  projLabel,
          messageText:  msgText,
        }
      }
    });
  } catch(e) {
    console.warn('notifyAssignee failed:', e);
  }
}

function rebuildProjDropdown(){
  const sel=document.getElementById('taskProject');
  const cur=sel.value;
  sel.innerHTML=projects.map(p=>`<option value="${p.id}">${p.emoji} ${p.name}</option>`).join('');
  if(projects.find(x=>x.id===cur))sel.value=cur;
  syncProjChip(sel);
}

function syncProjChip(sel){
  const p=projects.find(x=>x.id===sel.value);
  if(!p)return;
  document.getElementById('tProjDot').style.background=p.color;
  document.getElementById('tProjLabel').textContent=p.emoji+' '+p.name;
}

function openTaskModal(){
  lockedProjectId = null;
  const projField = document.getElementById('taskProject')?.closest('.field');
  if (projField) projField.style.display = '';
  tPri='low'; tAssign=new Set(); tTags=[];
  document.getElementById('taskTitle').value='';
  document.getElementById('taskDesc').value='';
  document.getElementById('taskSalesCat').value='';
  document.getElementById('taskFixedPrice').value='';
  if (document.getElementById('taskRevenueType')) { document.getElementById('taskRevenueType').value='fixed'; toggleTaskFixedPriceField('fixed'); }
  document.getElementById('tTitleCnt').textContent='0';
  document.getElementById('tDescCnt').textContent='0';
  document.querySelectorAll('.pp').forEach(b=>b.className='pp');
  document.querySelector('[data-p="high"]').classList.add('sel-high');
  renderTags(); rebuildProjDropdown(); buildTaskChips();
  document.getElementById('taskModal').classList.add('open');
  setTimeout(()=>document.getElementById('taskTitle').focus(),80);
}

function closeTaskModal(){document.getElementById('taskModal').classList.remove('open');}

// Status and Completed Date are no longer set from this modal — every task
// created here (or via the +Add Task button) starts at 'new' automatically.
// Status changes (including Completed Date, which is status-driven) happen
// exclusively through the inline table editor from here on.

function buildTaskChips(){
  const grid = document.getElementById('taskChipGrid');
  if (employees.length === 0) {
    grid.innerHTML = '<div style="font-size:12.5px;color:var(--muted);padding:8px 4px">No employees yet — add some in the Employees panel first.</div>';
    return;
  }
  grid.innerHTML = employees.filter(e => e.isActive !== false && e.dept !== 'Ballantine').map(e=>`
    <div class="chip ${tAssign.has(e.id)?'sel':''}" onclick="togAssign('${e.id}',this)">
      <div class="chip-av" style="background:${e.color}">${e.initials}</div>
      <span class="chip-name">${e.name}</span>
      <div class="chip-chk">${tAssign.has(e.id)?'&#x2713;':''}</div>
    </div>`).join('');
}

function togAssign(id,el){
  if(tAssign.has(id)){tAssign.delete(id);el.classList.remove('sel');el.querySelector('.chip-chk').innerHTML='';}
  else{tAssign.add(id);el.classList.add('sel');el.querySelector('.chip-chk').innerHTML='&#x2713;';}
}

function selPri(btn){
  document.querySelectorAll('.pp').forEach(b=>b.className='pp');
  tPri=btn.dataset.p; btn.classList.add('sel-'+tPri);
}

function cc(el,id,max){document.getElementById(id).textContent=el.value.length;}

function tagKey(e){
  const inp=e.target;
  if((e.key==='Enter'||e.key===',')&&inp.value.trim()){
    e.preventDefault();
    const t=inp.value.trim().replace(/,/g,'');
    if(t&&!tTags.includes(t)&&tTags.length<8){tTags.push(t);renderTags();}
    inp.value='';
  }else if(e.key==='Backspace'&&!inp.value&&tTags.length){tTags.pop();renderTags();}
}

function removeTag(i){tTags.splice(i,1);renderTags();}

function renderTags(){
  const w=document.getElementById('tagWrap'),inp=document.getElementById('tagIn');
  w.querySelectorAll('.tag-pill').forEach(p=>p.remove());
  tTags.forEach((t,i)=>{
    const pill=document.createElement('div');
    pill.className='tag-pill';
    pill.innerHTML=`${t} <span class="tag-rm" onclick="removeTag(${i})">&#x2715;</span>`;
    w.insertBefore(pill,inp);
  });
}

// saveTask moved to unified store section below


// ===== UNIFIED TASK STORE =====
// ===== UNIFIED TASK STORE =====
// Merge sprint + upcoming into one flat store with section metadata
let taskStore = [];


// ===== FILTERED TASK HELPERS =====
// ===== FILTERED TASK HELPERS =====
function getFilteredTasks() {
  if (!activeProjectId) return taskStore;
  return taskStore.filter(t => t.proj === activeProjectId);
}


// ===== TASK LIST VIEW =====
// ===== TASK LIST VIEW =====
function renderTaskListView() {
  const tasks = getFilteredTasks();
  const sprint = tasks.filter(t => t.section === 'sprint');
  const upcoming = tasks.filter(t => t.section === 'upcoming');

  renderTaskList(sprint, 'tasks-sprint');
  renderTaskList(upcoming, 'tasks-upcoming');

  // Update section counts
  const sc = document.getElementById('sprintCount');
  if (sc) sc.textContent = sprint.length + ' task' + (sprint.length !== 1 ? 's' : '');

  // Show/hide empty states
  showEmptyIfNeeded('tasks-sprint', sprint.length, 'No sprint tasks for this project');
  showEmptyIfNeeded('tasks-upcoming', upcoming.length, 'No upcoming tasks for this project');
}

function showEmptyIfNeeded(containerId, count, msg) {
  const c = document.getElementById(containerId);
  if (!c) return;
  const existing = c.querySelector('.empty-state');
  if (existing) existing.remove();
  if (count === 0) {
    c.innerHTML = `<div class="empty-state">
      <div class="empty-icon">&#x1F4CB;</div>
      <div class="empty-msg">${msg}</div>
      <button class="btn btn-ghost" id="addTaskBtn1" style="margin-top:10px;font-size:12px;display:none" onclick="openTaskModal()">+ Add Task</button>
    </div>`;
  }
}


// ===== STATS BAR =====
// ===== STATS BAR =====
function updateStatsBar() { /* stats bar removed */ }


// Note: saveTask() is defined once, further down (near "SUPABASE SAVE TASK
// PATCH") — the DB-backed version that actually inserts into Supabase. An
// earlier local-only duplicate used to live here, immediately shadowed at
// load and never reachable; removed for clarity since it also referenced
// the now-removed taskStatus/taskDue fields.


// ===== EMPTY STATE CSS =====
// ===== EMPTY STATE CSS =====
const emptyStyle = document.createElement('style');
emptyStyle.textContent = `
  .empty-state{display:flex;flex-direction:column;align-items:center;justify-content:center;padding:40px 20px;text-align:center;}
  .empty-icon{font-size:32px;margin-bottom:10px;opacity:0.5;}
  .empty-msg{font-size:14px;color:var(--muted);font-weight:500;}
`;
document.head.appendChild(emptyStyle);

// ===== SECTION SUBTOTAL PILLS — eager injection so they style on first paint =====
const sectionTotalsStyle = document.createElement('style');
sectionTotalsStyle.id = 'sectionTotalsStyle';
sectionTotalsStyle.textContent = `
  .itt-section-totals{
    display:inline-flex;align-items:center;gap:6px;margin-left:6px;
    font-family:'JetBrains Mono',monospace;font-size:10.5px;
  }
  .itt-section-totals .ist-pill{
    display:inline-flex;align-items:center;
    padding:2px 7px;border-radius:4px;
    font-weight:700;letter-spacing:0.2px;line-height:1.4;
  }
  .ist-pill.ist-price{background:rgba(192,122,26,0.14);color:var(--amber,#c07a1a);}
  .ist-pill.ist-budget{background:rgba(46,158,98,0.14);color:#2e9e62;}
  .ist-pill.ist-logged{background:rgba(91,156,246,0.14);color:#5b9cf6;}

  .itt-section-divider{
    padding:14px 16px 6px;
    font-size:10px;font-weight:700;letter-spacing:1.4px;
    text-transform:uppercase;color:var(--muted);
    border-top:1px dashed var(--border);
    margin-top:10px;
  }
`;
document.head.appendChild(sectionTotalsStyle);



// ===== TASKS PANEL =====
// ===== TASKS PANEL =====
function renderTasksPanel(projId) {
  const wrap = document.getElementById('tasksPanelWrap');
  if (!wrap || !projId) return;

  if (typeof ensureTaskLogIds === 'function') ensureTaskLogIds(); // loads once; repaints when ready

  let tasks = taskStore.filter(t => t.proj === projId).sort((a,b) => (a.taskNum||0) - (b.taskNum||0));
  const total   = tasks.length;
  const isDone  = t => t.status === 'complete' || t.status === 'billed' || t.status === 'cancelled' || !!t.done;
  const done    = tasks.filter(isDone).length;
  const active  = total - done;
  const overdue = tasks.filter(t => t.overdue && !t.done).length;

  // Get current filter from button state
  const activeFilter = wrap.getAttribute('data-filter') || 'all';
  if (activeFilter === 'active')  tasks = tasks.filter(t => !isDone(t));
  if (activeFilter === 'done')    tasks = tasks.filter(isDone);
  if (activeFilter === 'overdue') tasks = tasks.filter(t => t.overdue && !t.done);

  const statusStyles = {
    new: {dot:'#7a7a85', label:'New'},
    inprogress: {dot:'#4caf7d', label:'In Progress'},
    prohold: {dot:'#e8a234', label:'Production Hold'},
    complete: {dot:'#888899', label:'Complete'},
    cancelled: {dot:'#5b7fa6', label:'Cancelled'},
    billed:    {dot:'#c084fc', label:'Billed'},
  };

  // Selection mode state (module-scoped, declared near the section-header code below).
  // If a different project renders while select mode is on (project switch), drop
  // any stale selection from the previous project rather than silently carrying it.
  if (_taskSelectMode && _taskSelectProjId !== projId) { _selectedTaskIds.clear(); }
  _taskSelectProjId = _taskSelectMode ? projId : _taskSelectProjId;
  const selectMode = _taskSelectMode;

  // Build combined ordered list: sections + tasks interleaved by taskNum
  const sections = sectionStore
    .filter(s => s.projId === projId)
    .sort((a,b) => (a.taskNum||0) - (b.taskNum||0));

  // ── Section color stripes ────────────────────────────────────────────
  // Each section gets a stripe color by position. Cycles after 5 sections.
  // Colors chosen to be distinct from status colors (green, amber, red, gray,
  // blue-gray, purple) so the stripe never gets confused with row status.
  const SECTION_PALETTE = ['#1D9E75', '#D4537E', '#534AB7', '#D85A30', '#378ADD'];
  const sectionColorMap = {};
  sections.forEach((s, i) => {
    sectionColorMap[s._id] = SECTION_PALETTE[i % SECTION_PALETTE.length];
  });

  // Note: the old "duplicate task name" hours-splitting logic was removed when
  // getHoursForTask switched to strict-UUID matching. Tasks always have an _id,
  // so the (t._id ? 1 : dup) divisor was always 1; the count is no longer needed.

  // Build a flat ordered list of {type, item, num} using STRICT section membership.
  // - When sections exist: each section header is followed by ONLY its members
  //   (sorted by taskNum within the section). Tasks whose sectionId is null OR
  //   points to a deleted section render in an "Unsectioned" group at the bottom.
  // - When no sections exist: flat by taskNum (original behavior preserved).
  // This prevents stray tasks from rendering inside a section they don't belong to.
  let allItems;
  if (sections.length === 0) {
    allItems = tasks.slice()
      .sort((a,b) => (a.taskNum||0) - (b.taskNum||0))
      .map(t => ({type:'task', item:t, num: t.taskNum||0}));
  } else {
    const _validSecIds = new Set(sections.map(s => s._id));
    const _tasksBySec = new Map();
    const _unsectionedTasks = [];
    tasks.forEach(t => {
      if (t.sectionId && _validSecIds.has(t.sectionId)) {
        if (!_tasksBySec.has(t.sectionId)) _tasksBySec.set(t.sectionId, []);
        _tasksBySec.get(t.sectionId).push(t);
      } else {
        _unsectionedTasks.push(t);
      }
    });
    _tasksBySec.forEach(arr => arr.sort((a,b) => (a.taskNum||0) - (b.taskNum||0)));
    _unsectionedTasks.sort((a,b) => (a.taskNum||0) - (b.taskNum||0));

    allItems = [];
    sections.forEach(s => {
      allItems.push({type:'section', item:s, num: s.taskNum||0});
      (_tasksBySec.get(s._id) || []).forEach(t => {
        allItems.push({type:'task', item:t, num: t.taskNum||0});
      });
    });
    if (_unsectionedTasks.length > 0) {
      allItems.push({type:'divider', label:`Unsectioned (${_unsectionedTasks.length})`});
      _unsectionedTasks.forEach(t => {
        allItems.push({type:'task', item:t, num: t.taskNum||0});
      });
    }
  }

  const taskRows = allItems.map(entry => {
    if (entry.type === 'divider') {
      return `<div class="itt-section-divider">— ${entry.label} —</div>`;
    }
    if (entry.type === 'section') {
      const s = entry.item;
      const sectionTasks = tasks.filter(t => t.sectionId === s._id);
      const taskCount = sectionTasks.length;

      // ── Section subtotals ────────────────────────────────────────────
      // Price total excludes cancelled (matches expected-revenue logic)
      const sumPrice = sectionTasks
        .filter(t => t.status !== 'cancelled')
        .reduce((acc, t) => acc + (parseFloat(t.fixedPrice) || 0), 0);
      const sumBudget = sectionTasks
        .reduce((acc, t) => acc + (parseFloat(t.budgetHours) || 0), 0);
      const sumLogged = sectionTasks.reduce((acc, t) => {
        const h = (typeof getHoursForTask === 'function')
          ? getHoursForTask(t.name, t.proj, t._id)
          : 0;
        return acc + h;
      }, 0);

      const _fmtMoney = n => '$' + n.toLocaleString('en-US', {minimumFractionDigits:0, maximumFractionDigits:0});
      const totalsHtml = taskCount > 0 ? `
        <span class="itt-section-totals">
          ${sumPrice  > 0 ? `<span class="ist-pill ist-price"  title="Total price (excludes cancelled)">${_fmtMoney(sumPrice)}</span>` : ''}
          ${sumBudget > 0 ? `<span class="ist-pill ist-budget" title="Total budget hours">${sumBudget.toFixed(0)}h budget</span>` : ''}
          ${sumLogged > 0 ? `<span class="ist-pill ist-logged" title="Total hours logged">${sumLogged.toFixed(1)}h logged</span>` : ''}
        </span>
      ` : '';

      const _secStripe = sectionColorMap[s._id] || 'transparent';
      return `<div class="itt-section-header" data-section-id="${s._id}" draggable="true"
          style="box-shadow: inset 3px 0 0 0 ${_secStripe};"
          ondragstart="sectionDragStart(event,'${s._id}')"
          ondragover="taskDragOver(event)"
          ondragleave="taskDragLeave(event)"
          ondrop="taskDrop(event,'${projId}')">
          <div class="itt-drag-handle" onclick="event.stopPropagation()">⠿</div>
          <span class="itt-section-chevron ${s.collapsed?'':'open'}" onclick="toggleSection('${s._id}','${projId}');event.stopPropagation()">▶</span>
          <span class="itt-section-name" ondblclick="startEditSectionName('${s._id}','${projId}');event.stopPropagation()">${s.name}</span>
          <span class="itt-section-count">${taskCount} task${taskCount!==1?'s':''}</span>
          ${totalsHtml}
          <div class="itt-section-actions">
            <button class="itt-section-action-btn itt-section-add-btn" onclick="openTaskModalForSection('${s._id}','${projId}');event.stopPropagation()">+ Task</button>
            <button class="itt-section-action-btn itt-section-bulk-btn" onclick="openBulkAddModal('${projId}','${s._id}');event.stopPropagation()">+ Bulk</button>
            <button class="itt-section-action-btn itt-section-movein-btn" onclick="openManageSectionTasksModal('${s._id}','${projId}');event.stopPropagation()" title="Move existing tasks into this section">Move In</button>
            <button class="itt-section-action-btn" onclick="deleteSectionHeader('${s._id}','${projId}');event.stopPropagation()">✕</button>
          </div>
        </div>`;
    }

    const t = entry.item;
    // Hide if parent section is collapsed
    const parentSec = t.sectionId ? sections.find(s => s._id === t.sectionId) : null;
    if (parentSec && parentSec.collapsed) return '';

    const canEditTask = typeof can === 'function' ? can('edit_tasks') : true;
    const empM = (t.assignId && employees.find(e => e.id === t.assignId)) || employees.find(e => e.initials === t.assign) || {color:'#555'};
    const statusOpts = ['new','inprogress','prohold','complete','cancelled']
      .concat(t.status === 'billed' ? ['billed'] : [])
      .map(s => {
        const labels = {'new':'New','inprogress':'In Progress','prohold':'Production Hold','complete':'Complete','cancelled':'Cancelled','billed':'Billed'};
        return `<option value="${s}" ${t.status===s?'selected':''}>${labels[s]}</option>`;
      }).join('');
    // Billed tasks freeze status, price, billed date, AND completed date.
    // Only unlock_billed may edit them; every other field stays gated on
    // edit_tasks as before. Approval (below) is deliberately NOT gated by
    // this lock — a billed task can still be marked approved by anyone with
    // edit_tasks, since approval doesn't touch price/billing data at all.
    const billedLock = (t.status === 'billed') && !((typeof can === 'function') && can('unlock_billed'));
    const canEditBilled = canEditTask && !billedLock;
    // Approval checkbox — procedure tasks only (sales cat 42/44). Independent
    // flag, not a status value, so it never affects "is this billed" checks
    // used everywhere else (revenue reports, Invoicing, syncProjBilledRevenue).
    const _isProcCat = t.salesCat === '42' || t.salesCat === '44';
    const approvedCheckbox = _isProcCat
      ? `<label onclick="event.stopPropagation()" title="TP Approved" style="display:inline-flex;align-items:center;gap:3px;margin-left:6px;font-size:9px;font-weight:700;color:${t.approved?'#5b9cf6':'var(--muted)'};cursor:${canEditTask?'pointer':'default'};white-space:nowrap;flex-shrink:0">
          <input type="checkbox" ${t.approved?'checked':''} ${canEditTask?'':'disabled'} onchange="inlineSave('${t._id}','${projId}','approved',this.checked)" style="cursor:${canEditTask?'pointer':'default'}">APPR</label>`
      : '';
    const salesOpts = ['','11','12','13','33','41','42','43','44','51','52','53','54','55','56','57','58','59','67','91','92','93','94','95','96','98','99'].map(v =>
      `<option value="${v}" ${(t.salesCat||'')===v?'selected':''}>${v||'—'}</option>`).join('');
    const loggedH = getHoursForTask(t.name, t.proj, t._id);
    const budgetH = t.budgetHours || 0;
    const hColor  = budgetH > 0 && loggedH > budgetH ? 'var(--red)' : '#000';

    // Section stripe — appended to inline style, doesn't shift layout
    const _stripeColor = (t.sectionId && sectionColorMap[t.sectionId]) ? sectionColorMap[t.sectionId] : null;
    const _stripeCss   = _stripeColor ? `box-shadow:inset 3px 0 0 0 ${_stripeColor};` : '';

    // ── Selection checkbox (replaces the drag handle while select mode is on) ──
    const _isSelected = _selectedTaskIds.has(t._id);
    const _dragOrCheckHtml = selectMode
      ? `<div class="itt-select-cb-wrap" onclick="event.stopPropagation()"><input type="checkbox" class="itt-select-cb" ${_isSelected?'checked':''} onchange="toggleTaskRowSelect('${t._id}',this.checked,'${projId}')"></div>`
      : `<div class="itt-drag-handle" onclick="event.stopPropagation()">⠿</div>`;

    return `
      <div class="itt-row${_isSelected?' itt-row-selected':''}" data-task-id="${t._id}" draggable="${selectMode?'false':'true'}" style="${t.status==='billed'?'background:rgba(192,132,252,0.50);border-color:rgba(192,132,252,0.70);':t.status==='cancelled'?'background:rgba(232,162,52,0.50);border-color:rgba(232,162,52,0.70);border-left:3px solid #e8a234;':t.status==='complete'||t.done?'background:rgba(120,120,130,0.50);border-color:rgba(120,120,130,0.70);':t.status==='inprogress'?'background:rgba(46,158,98,0.50);border-color:rgba(46,158,98,0.70);':''}${_stripeCss}"
        ondragstart="taskDragStart(event,'${t._id}')"
        ondragover="taskDragOver(event)"
        ondragleave="taskDragLeave(event)"
        ondrop="taskDrop(event,'${projId}')">
        ${_dragOrCheckHtml}
        <div style="font-family:'JetBrains Mono',monospace;font-size:12px;color:var(--muted);padding-left:2px">${t.taskNum||''}</div>
        <div onclick="event.stopPropagation()">
          <select class="inline-edit-select" onchange="inlineSave('${t._id}','${projId}','salesCat',this.value)" style="color:var(--amber);font-family:'JetBrains Mono',monospace;font-size:10px;padding:2px 2px;width:100%" ${canEditTask ? '' : 'disabled'}>${salesOpts}</select>
        </div>
        <div class="${canEditTask ? 'itt-name '+( t.done?'done':'')+' itt-cell-edit' : 'itt-name '+(t.done?'done':'')}" ${canEditTask ? `onclick="inlineEditName('${t._id}','${projId}');event.stopPropagation()"` : ''}>${t.name}${t.revenueType==='nocharge'?'<span style="margin-left:6px;font-size:9px;font-weight:700;padding:1px 5px;border-radius:3px;background:rgba(208,64,64,0.12);color:var(--red)">NC</span>':''}${typeof jhTaskTag==='function'?jhTaskTag(t):''}${clBadgeHtml(t._id)}</div>
        <div onclick="event.stopPropagation()" style="display:flex;align-items:center;min-width:0;overflow:hidden;padding-right:16px;box-sizing:border-box">
          <select class="status-pill-select" style="min-width:0;flex:1;color:#000;background:${(t.status||'new')==='new'?'#fff':statusColor(t.status||'new')+('80')};border-color:${(t.status||'new')==='new'?'#bbb':statusColor(t.status||'new')+('99')}"
            onchange="inlineSave('${t._id}','${projId}','status',this.value);this.style.color='#000';this.style.background=this.value==='new'?'#fff':statusColor(this.value)+'80';this.style.borderColor=this.value==='new'?'#bbb':statusColor(this.value)+'99'" ${canEditBilled ? '' : 'disabled'}${billedLock ? ' title="Billed — locked. Unlock from the Billing Queue."' : ''}>${statusOpts}</select>
          ${approvedCheckbox}
        </div>
        <div class="itt-quote ${canEditTask?'itt-cell-edit':''}" ${canEditTask?`onclick="inlineEditQuoteNum('${t._id}','${projId}');event.stopPropagation()"`:''}  style="font-family:'JetBrains Mono',monospace;font-size:12px;color:#000;${canEditTask?'cursor:text':''}">${t.quoteNum||'—'}</div>
        <div class="itt-po ${canEditTask?'itt-cell-edit':''}" ${canEditTask?`onclick="inlineEditPoNum('${t._id}','${projId}');event.stopPropagation()"`:''}  style="font-family:'JetBrains Mono',monospace;font-size:12px;color:var(--text);${canEditTask?'cursor:text':''}"> ${t.poNumber||'—'}</div>
        <div class="itt-price ${canEditBilled?'itt-cell-edit':''}" ${canEditBilled?`onclick="inlineEditPrice('${t._id}','${projId}');event.stopPropagation()"`:''}  style="font-family:'JetBrains Mono',monospace;font-size:12px;color:${(t.status==='cancelled' || t.fixedPrice<0) ? 'var(--red)' : 'var(--green)'};font-weight:700;${canEditBilled?'cursor:text':''}"${billedLock ? ' title="Billed — locked. Unlock from the Billing Queue."' : ''}>
          ${t.fixedPrice ? (t.status==='cancelled' ? '($'+Math.abs(t.fixedPrice).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2})+')' : t.fixedPrice<0 ? '($'+Math.abs(t.fixedPrice).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2})+') <span style="font-size:9px;font-weight:700;margin-left:2px">CR</span>' : '$'+t.fixedPrice.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2})) : '—'}
        </div>
        <div style="font-size:12px;color:#000">${fmtShortDate(t.createdAt)}</div>
        <div style="font-family:'JetBrains Mono',monospace;font-size:12px;color:${hColor}">
          <div style="display:flex;flex-direction:column;line-height:1.2">${loggedH > 0 ? loggedH.toFixed(1)+'h' : '—'}${budgetH > 0 ? '<span style="color:var(--muted);font-size:9px">/'+budgetH+'h</span>' : ''}</div>
        </div>
        <div class="${canEditTask?'itt-cell-edit':''}" ${canEditTask?`onclick="inlineEditBudgetHours('${t._id}','${projId}');event.stopPropagation()"`:''}  style="font-family:'JetBrains Mono',monospace;font-size:12px;color:var(--muted);font-weight:700;${canEditTask?'cursor:text':''}">
          ${budgetH > 0 ? budgetH+'h' : '—'}
        </div>
        <div onclick="event.stopPropagation()" style="display:flex;align-items:center;gap:4px;overflow:hidden;min-width:0">
          <div class="itt-av" style="background:${empM.color}" id="av_${t._id}">${empM.initials||t.assign||'?'}</div>
          <select class="inline-edit-select" style="font-size:10px;padding:2px 0;border:none;background:transparent;color:var(--muted);width:0;flex:1;min-width:0" onchange="inlineSave('${t._id}','${projId}','assign',this.value);document.getElementById('av_${t._id}').style.background=(employees.find(e=>e.id===this.value)||{color:'#555'}).color;document.getElementById('av_${t._id}').textContent=this.value?((employees.find(e=>e.id===this.value)||{}).initials||'?'):'?'" ${canEditTask ? '' : 'disabled'}>
            <option value="">—</option>
            ${employees.filter(e=>e.isActive!==false && e.dept!=='Ballantine').map(e => `<option value="${e.id}" ${(t.assignId===e.id || (!t.assignId && t.assign===e.initials))?'selected':''}>${e.name.split(' ')[0]}</option>`).join('')}
          </select>
        </div>
        <div class="${canEditTask?'itt-cell-edit':''}" ${canEditTask?`onclick="inlineEditTaskDate('${t._id}','${projId}','taskStartDate');event.stopPropagation()"`:''}  style="font-size:12px;color:var(--muted);font-weight:700;${canEditTask?'cursor:text':''}">${fmtShortDate(t.taskStartDate)}</div>
        <div class="${canEditBilled?'itt-cell-edit':''}" ${canEditBilled?`onclick="inlineEditTaskDate('${t._id}','${projId}','completedDate');event.stopPropagation()"`:''}  style="font-size:12px;color:${t.completedDate?'var(--green)':'var(--muted)'};font-weight:700;${canEditBilled?'cursor:text':''}"${billedLock ? ' title="Billed — locked. Unlock from the Billing Queue."' : ''}>${fmtShortDate(t.completedDate)}</div>
        <div class="${canEditBilled?'itt-cell-edit':''}" ${canEditBilled?`onclick="inlineEditTaskDate('${t._id}','${projId}','billedDate');event.stopPropagation()"`:''}  style="font-size:12px;color:${t.billedDate?'var(--green)':'var(--muted)'};font-weight:700;${canEditBilled?'cursor:text':''}"${billedLock ? ' title="Billed — locked. Unlock from the Billing Queue."' : ''}>${fmtShortDate(t.billedDate)}</div>
        <div class="itt-row-actions">
          ${can('edit_tasks') ? '<button class="itt-row-action-btn" onclick="openEditTaskModal(\''+t._id+'\');event.stopPropagation()">&#x270E;</button>' : ''}
          <button class="itt-row-action-btn tlog-log-btn${(typeof taskLogHas==='function' && taskLogHas(t._id)) ? ' has-log' : ''}" onclick="openTaskLogPanel('${t._id}');event.stopPropagation()" title="Test log">&#x1F4CB;</button>
        </div>
      </div>${clPanelHtml(t._id)}`;
  }).join('');

  wrap.setAttribute('data-filter', activeFilter);
  wrap.innerHTML = `
    <div class="itt-toolbar">
    <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;flex-wrap:wrap;gap:10px">
      <div style="display:flex;align-items:center;gap:8px">
        <div class="info-task-filters" style="margin:0">
          <button class="itf ${activeFilter==='all'?'active':''}"    onclick="setTasksPanelFilter('all','${projId}')">All <span style="font-family:'JetBrains Mono',monospace;font-size:10px;opacity:.7">${total}</span></button>
          <button class="itf ${activeFilter==='active'?'active':''}" onclick="setTasksPanelFilter('active','${projId}')">Open <span style="font-family:'JetBrains Mono',monospace;font-size:10px;opacity:.7">${active}</span></button>
          <button class="itf ${activeFilter==='done'?'active':''}"   onclick="setTasksPanelFilter('done','${projId}')">Done <span style="font-family:'JetBrains Mono',monospace;font-size:10px;opacity:.7">${done}</span></button>
        </div>
      </div>
      <div style="display:flex;gap:8px;align-items:center">
        ${isManager() ? `<button class="btn btn-ghost itt-select-toggle-btn ${selectMode?'active':''}" style="font-size:12.5px;border:1px solid var(--border)" onclick="toggleTaskSelectMode('${projId}')" title="Select multiple tasks to move into a section">${selectMode ? '✕ Cancel Select' : '☑ Select'}</button>` : ''}
        ${isManager() ? `<button class="btn btn-ghost" style="font-size:12.5px;border:1px solid var(--border)" onclick="openAllLogsPanel('${projId}')" title="View all test logs for this job (read-only)">📋 Show all Logs</button>` : ''}
        ${isManager() ? `<button class="btn btn-primary" style="font-size:12.5px" onclick="openTaskModalForProject('${projId}')">+ Add Task</button><button class="btn btn-ghost" style="font-size:12.5px;border:1px solid var(--border)" onclick="addSectionHeader('${projId}')">+ Section</button>` : ''}
      </div>
    </div>
    </div>
    <div class="itt-hscroll">
    <div class="itt-table">
    <div class="itt-head" id="ittHead">
      <div class="itt-head-cell"></div><div class="itt-head-cell" style="color:var(--muted);font-size:10px">#<span class="itt-resizer" data-col="num"></span></div>
      <div class="itt-head-cell">Cat.<span class="itt-resizer" data-col="pri"></span></div>
      <div class="itt-head-cell">Task<span class="itt-resizer" data-col="cat"></span></div>
      <div class="itt-head-cell">Status<span class="itt-resizer" data-col="task"></span></div>
      <div class="itt-head-cell">Quote #<span class="itt-resizer" data-col="status"></span></div>
      <div class="itt-head-cell">PO #<span class="itt-resizer" data-col="quote"></span></div>
      <div class="itt-head-cell">Price<span class="itt-resizer" data-col="po"></span></div>
      <div class="itt-head-cell">Created<span class="itt-resizer" data-col="price"></span></div>
      <div class="itt-head-cell">Hrs Logged<span class="itt-resizer" data-col="created"></span></div>
      <div class="itt-head-cell">Budget Hrs<span class="itt-resizer" data-col="hrs"></span></div>
      <div class="itt-head-cell">Assignee<span class="itt-resizer" data-col="bhrs"></span></div>
      <div class="itt-head-cell">Start Date<span class="itt-resizer" data-col="assign"></span></div>
      <div class="itt-head-cell">Completed<span class="itt-resizer" data-col="start"></span></div>
      <div class="itt-head-cell">Billed<span class="itt-resizer" data-col="billed"></span></div>
      <div class="itt-head-cell"><span class="itt-resizer" data-col="comp"></span></div>
      <div class="itt-head-cell"></div>
    </div>
    ${tasks.length === 0
      ? `<div class="info-tasks-empty"><div class="eico">${activeFilter==='done'?'✅':activeFilter==='overdue'?'🎉':'📋'}</div>${activeFilter==='done'?'No completed tasks yet':activeFilter==='overdue'?'No overdue tasks — great work!':'No tasks yet — add one above'}</div>`
      : taskRows}
    </div>
    </div>
    ${selectMode ? `
    <div class="itt-select-bar">
      <span class="itt-select-count"><b>${_selectedTaskIds.size}</b> selected</span>
      <div class="itt-select-actions">
        <button class="btn btn-ghost" style="font-size:12px;border:1px solid var(--border)" onclick="clearTaskSelection('${projId}')" ${_selectedTaskIds.size===0?'disabled':''}>Clear</button>
        <button class="btn btn-primary" style="font-size:12px" ${_selectedTaskIds.size===0?'disabled':''} onclick="openQuickSectionPicker('${projId}')">+ Add to Section</button>
      </div>
    </div>
    ` : ''}
  `;
  setTimeout(ittInitResizers, 0);
}


function renderHoursPanel(projId) {
  const body = document.getElementById('hoursPanelBody');
  if (!body) return;

  const tasks = taskStore.filter(t => t.proj === projId);
  if (tasks.length === 0) {
    body.innerHTML = '<div style="text-align:center;padding:40px;color:var(--muted);font-size:13px">No tasks found for this project.</div>';
    return;
  }

  // Build: { taskKey: { name, entries[] } }
  // taskKey is taskId when available, otherwise taskName (for historical rows)
  const data = {};

  Object.entries(tsData).forEach(([key, rows]) => {
    if (!key.includes('|')) return;
    if (!Array.isArray(rows)) return;
    const [empId, weekKey] = key.split('|');
    if (!weekKey) return;
    const emp = employees.find(e => e.id === empId);
    // Don't skip former/unmatched employees — use a fallback display
    const empDisplay = emp || { name: 'Former Employee', initials: '?', color: '#7a7a85' };
    const weekStart = new Date(weekKey + 'T00:00:00');

    rows.forEach(row => {
      if (row.projId !== projId || !row.taskName) return;
      const taskKey = row.taskId || ('name:' + row.taskName);
      Object.entries(row.hours||{}).forEach(([di, hrs]) => {
        const h = parseFloat(hrs)||0;
        if (h <= 0) return;
        const d = new Date(weekStart);
        d.setDate(weekStart.getDate() + parseInt(di));
        const dateStr = d.toISOString().slice(0,10);
        if (!data[taskKey]) data[taskKey] = { name: row.taskName, entries: [] };
        data[taskKey].entries.push({ date: dateStr, empId, hrs: h });
      });
    });
  });

  const taskKeys = Object.keys(data);
  if (taskKeys.length === 0) {
    body.innerHTML = '<div style="text-align:center;padding:40px;color:var(--muted);font-size:13px">No hours logged for this project yet.</div>';
    return;
  }

  const fmtDate = ds => new Date(ds+'T00:00:00').toLocaleDateString('en-US',{month:'short',day:'numeric',year:'numeric'});

  let grandTotal = 0;
  let html = '';

  // Sort in taskStore order, deduplicated by taskKey.
  // Tasks list strictly by their own _id bucket; orphan name-buckets are appended
  // at the end (no longer mistakenly attributed to a task that happens to share
  // the same name).
  const seenKeys = new Set();
  const orderedKeys = [];
  tasks.forEach(task => {
    if (data[task._id] && !seenKeys.has(task._id)) {
      seenKeys.add(task._id);
      orderedKeys.push(task._id);
    }
  });
  taskKeys.forEach(k => { if (!seenKeys.has(k)) orderedKeys.push(k); });

  orderedKeys.forEach(taskKey => {
    const { name: taskName, entries } = data[taskKey];
    const sorted = entries.sort((a,b) => a.date.localeCompare(b.date));
    const taskTotal = sorted.reduce((s,e)=>s+e.hrs,0);
    grandTotal += taskTotal;

    // Orphan buckets are keys starting with "name:" — these are timesheet rows
    // with task_id IS NULL, attributed only by name. Render them with a clear
    // warning label so they're not mistaken for a real task.
    const isOrphan = typeof taskKey === 'string' && taskKey.startsWith('name:');
    const headerLeft = isOrphan
      ? `<div style="font-size:13px;font-weight:700;color:var(--amber)">⚠ ${taskName} <span style="font-size:11px;font-weight:500;color:var(--muted)">— unattributed (no task ID)</span></div>`
      : `<div style="font-size:13px;font-weight:700;color:var(--text)">📋 ${taskName}</div>`;
    const borderColor = isOrphan ? 'var(--amber)' : 'var(--border)';

    html += `<div style="margin-bottom:24px;border:1px solid ${borderColor};border-radius:10px;overflow:hidden">`;
    html += `<div style="display:flex;justify-content:space-between;align-items:center;padding:10px 16px;background:var(--surface2);border-bottom:1px solid ${borderColor}">`;
    html += headerLeft;
    html += `<div style="font-size:12px;font-weight:700;font-family:'JetBrains Mono',monospace;color:${isOrphan?'var(--amber)':'var(--blue)'}">${taskTotal.toFixed(1)}h total</div>`;
    html += `</div>`;

    // Entries table
    html += `<table style="width:100%;border-collapse:collapse">`;
    html += `<thead><tr style="border-bottom:1px solid var(--border)">
      <th style="text-align:left;padding:7px 16px;font-size:10px;font-weight:600;letter-spacing:.7px;text-transform:uppercase;color:var(--muted)">Date</th>
      <th style="text-align:left;padding:7px 16px;font-size:10px;font-weight:600;letter-spacing:.7px;text-transform:uppercase;color:var(--muted)">Employee</th>
      <th style="text-align:right;padding:7px 16px;font-size:10px;font-weight:600;letter-spacing:.7px;text-transform:uppercase;color:var(--muted)">Hours</th>
    </tr></thead><tbody>`;

    sorted.forEach((entry, i) => {
      const emp = employees.find(e => e.id === entry.empId);
      const empDisplay = emp || { name: 'Former Employee', initials: '?', color: '#7a7a85' };
      const bg = i % 2 === 0 ? '' : 'background:var(--surface2)';
      html += `<tr style="border-bottom:1px solid var(--border);${bg}">`;
      html += `<td style="padding:7px 16px;font-size:12px;color:var(--muted);font-family:'JetBrains Mono',monospace">${fmtDate(entry.date)}</td>`;
      html += `<td style="padding:7px 16px">
        <div style="display:flex;align-items:center;gap:8px">
          <div style="width:22px;height:22px;border-radius:50%;background:${empDisplay.color};display:flex;align-items:center;justify-content:center;font-size:9px;font-weight:700;color:#fff;flex-shrink:0">${empDisplay.initials}</div>
          <span style="font-size:12.5px;color:var(--text)">${empDisplay.name}</span>
        </div>
      </td>`;
      html += `<td style="text-align:right;padding:7px 16px;font-size:12.5px;font-weight:600;font-family:'JetBrains Mono',monospace;color:var(--text)">${entry.hrs.toFixed(1)}h</td>`;
      html += '</tr>';
    });

    html += '</tbody></table></div>';
  });

  // Grand total
  html += `<div style="display:flex;justify-content:flex-end;padding:12px 16px;border:1px solid var(--border);border-radius:10px;background:var(--surface2)">
    <span style="font-size:13px;font-weight:700;color:var(--text);margin-right:16px">Project Total</span>
    <span style="font-size:14px;font-weight:700;font-family:'JetBrains Mono',monospace;color:var(--blue)">${grandTotal.toFixed(1)}h</span>
  </div>`;

  body.innerHTML = html;
}


function inlineEditBudgetHours(taskId, projId) {
  if (typeof can === 'function' && !can('edit_tasks')) return;
  const t = taskStore.find(x => x._id === taskId);
  if (!t) return;
  const row = document.querySelector(`.itt-row[data-task-id="${taskId}"]`);
  if (!row) return;
  // Find the budget hours cell. Row children are: drag/check(0),num(1),
  // salesCat(2),name(3),status(4),quote(5),po(6),price(7),created(8),
  // loggedHrs(9),budgetHrs(10),assignee(11),start(12),completed(13),billed(14),actions(15).
  // (Matches the fieldIdx map in inlineEditTaskDate below: start=12/completed=13/billed=14 —
  // the old index-11 here was off by one because it double-counted the drag-handle and the
  // select-checkbox as two separate leading cells when the row only ever renders one of them.)
  const cells = [...row.children];
  const cell = cells[10]; // budget hours cell
  if (!cell) return;
  const orig = t.budgetHours || 0;
  cell.innerHTML = `<input class="inline-edit-input" type="text" inputmode="decimal" value="${orig||''}" placeholder="0" style="font-family:'JetBrains Mono',monospace;width:50px" />`;
  const inp = cell.querySelector('input');
  inp.focus(); inp.select();
  const commit = () => { inlineSave(taskId, projId, 'budgetHours', inp.value); };
  inp.addEventListener('blur', commit);
  inp.addEventListener('keydown', e => { if(e.key==='Enter'){e.preventDefault();inp.blur();} if(e.key==='Escape'){renderTasksPanel(projId);} });
}

function inlineEditTaskDate(taskId, projId, field) {
  if (typeof can === 'function' && !can('edit_tasks')) return;
  const t = taskStore.find(x => x._id === taskId);
  if (!t) return;
  const row = document.querySelector(`.itt-row[data-task-id="${taskId}"]`);
  if (!row) return;
  const fieldIdx = { taskStartDate: 12, completedDate: 13, billedDate: 14 };
  const cell = [...row.children][fieldIdx[field]];
  if (!cell) return;
  const orig = t[field] || '';

  // Remove any existing floating date picker
  document.getElementById('_floatingDatePicker')?.remove();

  // Build a fixed-position overlay input anchored to the cell
  const rect = cell.getBoundingClientRect();
  const wrap = document.createElement('div');
  wrap.id = '_floatingDatePicker';
  wrap.style.cssText = `
    position:fixed;
    top:${rect.bottom + 4}px;
    left:${rect.left}px;
    z-index:99999;
    background:var(--surface);
    border:1.5px solid var(--amber-dim);
    border-radius:8px;
    padding:6px 10px;
    box-shadow:0 6px 24px rgba(0,0,0,0.3);
  `;

  const inp = document.createElement('input');
  inp.type = 'date';
  inp.value = orig;
  if (field === 'completedDate') inp.max = new Date().toISOString().slice(0,10);
  inp.style.cssText = 'color-scheme:dark;font-family:"DM Sans",sans-serif;font-size:13px;border:none;background:transparent;color:var(--text);outline:none;width:140px;';
  wrap.appendChild(inp);
  document.body.appendChild(wrap);
  inp.focus();
  inp.showPicker?.();

  const commit = () => {
    inlineSave(taskId, projId, field, inp.value);
    wrap.remove();
  };
  const dismiss = () => wrap.remove();

  inp.addEventListener('blur', () => setTimeout(commit, 100));
  inp.addEventListener('keydown', e => {
    if (e.key === 'Enter')  { e.preventDefault(); inp.blur(); }
    if (e.key === 'Escape') { e.preventDefault(); dismiss(); renderTasksPanel(projId); }
  });

  // Close if user clicks outside
  const outsideClick = e => {
    if (!wrap.contains(e.target)) { wrap.remove(); document.removeEventListener('mousedown', outsideClick); }
  };
  setTimeout(() => document.addEventListener('mousedown', outsideClick), 50);
}

function setTasksPanelFilter(filter, projId) {
  const wrap = document.getElementById('tasksPanelWrap');
  if (wrap) wrap.setAttribute('data-filter', filter);
  renderTasksPanel(projId);
}

function tpToggleDone(taskId, projId) {
  const t = taskStore.find(x => x._id === taskId);
  if (!t) return;
  const targetStatus = t.done ? 'inprogress' : 'complete';
  if (!guardStatusChange(t, targetStatus)) { renderTasksPanel(projId); return; }
  t.done = !t.done;
  t.status = t.done ? 'complete' : 'inprogress';
  if (sb) dbUpdate('tasks', taskId, { done: t.done, status: t.status });
  renderTasksPanel(projId);
  renderProjSummary(projId);
  updateStatsBar();
  setTimeout(ittInitResizers,0);
  setTimeout(applyPermissions,0);
}



// ===== INLINE TASK EDITING =====
// ===== INLINE TASK EDITING =====

// ── Billed-lock + complete-confirm guard ──────────────────────────────────
// Central rule for EVERY status-change path (inline status dropdowns and done
// checkboxes, in both the Tasks tab and the Info tab). Returns true if the
// change may proceed, false if it should be blocked/cancelled.
//   • Billed tasks are frozen. Only the `unlock_billed` capability may change
//     them, and even then a confirm fires. (Billed is set solely from the
//     Reports → Billing Queue, which captures the PeachTree invoice #.)
//   • A completed (non-billed) task prompts a confirm before its status
//     changes, to catch accidental un-completes.
function guardStatusChange(t, newStatus) {
  if (!t) return true;
  const cur = t.status;
  if (cur === newStatus) return true;
  if (t.invoiceId) {   // on a Workspace invoice (INV-): locked for everyone
    if (typeof toast === 'function') toast('🔒 This task is on invoice ' + (t.peachtreeInv || '(Workspace)') + '. Void the invoice first.', 'error');
    return false;
  }
  if (cur === 'billed') {
    const privileged = (typeof can === 'function') && can('unlock_billed');
    if (!privileged) {
      if (typeof toast === 'function') toast('🔒 Billed task is locked. Ask Linda to unlock.', 'error');
      return false;
    }
    return confirm('This task is billed (invoice on file). Change its status anyway?');
  }
  if (cur === 'complete' || cur === 'done') {
    return confirm('This task is marked complete. Change its status?');
  }
  return true;
}

// ── Billed price guard (Dec 15, 2026) ─────────────────────────────────────
// Every path that can change a task's price or No Charge setting asks this
// first (inline price cell and the Edit Task window). Returns true if the
// change may proceed.
//   • On a Workspace invoice (INV-): locked for everyone. Void the invoice.
//   • Billed in Peachtree: only `unlock_billed` may change it, after a warning
//     that names the invoice and the amount.
function guardBilledPrice(t, newPrice, newRevenueType) {
  if (!t || (t.status !== 'billed' && !t.invoiceId)) return true;
  const money  = n => '$' + Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const oldP   = Number(t.fixedPrice) || 0;
  const newP   = Number(newPrice) || 0;
  const oldNC  = t.revenueType === 'nocharge';
  const newNC  = newRevenueType === 'nocharge';
  if (oldP === newP && oldNC === newNC) return true;
  const inv = String(t.peachtreeInv || '').trim();
  if (t.invoiceId) {
    if (typeof toast === 'function') toast('🔒 This task is on invoice ' + (inv || '(Workspace)') + '. To change the price, void the invoice first.', 'error');
    return false;
  }
  if (!((typeof can === 'function') && can('unlock_billed'))) {
    if (typeof toast === 'function') toast('🔒 Billed task is locked. Ask Linda to unlock.', 'error');
    return false;
  }
  let msg = '"' + (t.name || 'This task') + '" is already billed' + (inv ? ' on ' + inv : '') + (oldNC ? ' as No Charge' : ' for ' + money(oldP)) + '.\n\n';
  msg += (newNC && !oldNC) ? 'Change it to No Charge?' : 'Change it to ' + money(newP) + (newNC ? ' (No Charge)' : '') + '?';
  if (oldP !== newP) {
    const d = t.billedDate ? new Date(String(t.billedDate).slice(0, 10) + 'T00:00:00') : null;
    const mon = d && !isNaN(d) ? ' for ' + d.toLocaleDateString('en-US', { month: 'long', year: 'numeric' }) : '';
    msg += '\n\nThe billed total' + mon + ' will go ' + (newP < oldP ? 'down' : 'up') + ' by ' + money(Math.abs(newP - oldP)) + '. The invoice itself will not change.';
  }
  return confirm(msg);
}

// Billed tasks can't be deleted, by anyone. Reads the task fresh, because the
// copy on screen may be from before it was billed. Returns true if OK to delete.
async function guardBilledDelete(taskId) {
  const t = taskStore.find(x => x._id === taskId) || {};
  let st = t.status, invId = t.invoiceId, inv = t.peachtreeInv;
  if (sb && !String(taskId).startsWith('local-')) {
    const { data, error } = await sb.from('tasks').select('status, invoice_id, peachtree_inv').eq('id', taskId).maybeSingle();
    if (error) { toast('⚠ Could not check whether this task is billed. Not deleted.', 'error'); return false; }
    if (data) { st = data.status; invId = data.invoice_id; inv = data.peachtree_inv; }
  }
  if (st !== 'billed' && !invId) return true;
  toast('🔒 This task is billed' + (inv ? ' on ' + inv : '') + " and can't be deleted. " + (invId ? 'Void the invoice first.' : 'Undo the billing on the Invoicing tab first.'), 'error');
  return false;
}

async function inlineSave(taskId, projId, field, value) {
  if (typeof can === 'function' && !can('edit_tasks')) return;
  const t = taskStore.find(x => x._id === taskId);
  if (!t) return;

  // Billed tasks freeze price, billed date, and completed date too (status
  // is handled by guardStatusChange below). Only unlock_billed may edit them.
  // Approval (field === 'approved') is deliberately NOT included here — it
  // doesn't touch price/billing data, so it stays editable by anyone with
  // edit_tasks even on a billed, locked task.
  if ((t.status === 'billed') && (field === 'fixedPrice' || field === 'billedDate' || field === 'completedDate')) {
    const privileged = (typeof can === 'function') && can('unlock_billed');
    if (!privileged) {
      if (typeof toast === 'function') toast('🔒 Billed task is locked. Ask Linda to unlock.', 'error');
      renderInfoTasks(projId, currentTaskFilter);
      renderTasksPanel(projId);
      return;
    }
  }

  // The billed date decides which month the revenue lands in.
  if (field === 'billedDate' && t.invoiceId) {
    if (typeof toast === 'function') toast('🔒 This task is on invoice ' + (t.peachtreeInv || '(Workspace)') + '. Void the invoice first.', 'error');
    renderInfoTasks(projId, currentTaskFilter);
    renderTasksPanel(projId);
    return;
  }

  if (field === 'fixedPrice' && !guardBilledPrice(t, parseFloat(value) || 0, t.revenueType)) {
    renderInfoTasks(projId, currentTaskFilter);
    renderTasksPanel(projId);
    return;
  }

  let _assignNotifyAfterSave = null;
  const today = new Date().toISOString().split('T')[0];

  // Update local store first
  if (field === 'status') {
    // Billed-lock / complete-confirm gate. On block, snap the on-screen
    // select back to the stored value and bail.
    if (!guardStatusChange(t, value)) {
      renderInfoTasks(projId, currentTaskFilter);
      renderTasksPanel(projId);
      return;
    }
    t.status = value;
    t.done = (value === 'complete' || value === 'done' || value === 'billed');

    // Auto-set dates on status transitions
    const extraUpdates = {};

    // ── Clear stamps that no longer apply ─────────────────────────────────
    // Stamps are sticky by intent — but if status moves AWAY from the state
    // that set them, the stamp becomes a "ghost" that misleads reports.
    // Mirror the set-rules below so each stamp is cleared in exactly the
    // statuses it would never be set in.
    if (value !== 'cancelled' && t.cancelledDate) {
      t.cancelledDate = '';
      extraUpdates.cancelled_date = null;
    }
    if (value !== 'billed' && t.billedDate) {
      t.billedDate = '';
      extraUpdates.billed_date = null;
    }
    // completed_date is set for complete/done/billed — clear only when
    // moving to a status that wouldn't have set it (new/inprogress/cancelled)
    if (!['complete','done','billed'].includes(value) && t.completedDate) {
      t.completedDate = '';
      extraUpdates.completed_date = null;
    }

    if (value === 'inprogress' && !t.taskStartDate) {
      t.taskStartDate = today;
      extraUpdates.task_start_date = today;
    }
    if ((value === 'complete' || value === 'done') && !t.completedDate) {
      t.completedDate = today;
      extraUpdates.completed_date = today;
    }
    if (value === 'billed') {
      if (!t.billedDate) {
        t.billedDate = today;
        extraUpdates.billed_date = today;
      }
      if (!t.completedDate) {
        t.completedDate = today;
        extraUpdates.completed_date = today;
      }
    }
    // Completed without ever getting a start date (e.g. New -> Complete in
    // one step, or via a hold status) — backfill Start to match Completed.
    // Uses the completed date rather than today so a backdated completion
    // entered in the Completed cell doesn't end up with Start after it.
    // Never overwrites an existing start date. (Per Scott's bug report.)
    if (['complete','done','billed'].includes(value) && !t.taskStartDate) {
      const startStamp = t.completedDate || today;
      t.taskStartDate = startStamp;
      extraUpdates.task_start_date = startStamp;
    }
    if (value === 'cancelled' && !t.cancelledDate) {
      t.cancelledDate = today;
      extraUpdates.cancelled_date = today;
    }
    // Save status first (always works), then dates separately (in case columns are new)
    if (sb) {
      const { error } = await sb.from('tasks').update({ status: value }).eq('id', taskId);
      if (error) console.error('status save', error);
      if (Object.keys(extraUpdates).length > 0) {
        const { error: e2 } = await sb.from('tasks').update(extraUpdates).eq('id', taskId);
        if (e2) console.error('date save error (run SQL migration):', e2.message);
      }
    }
  }
  else if (field === 'approved') {
    // Independent of status entirely — no billed-lock gate (see comment on
    // the freeze check above), no date stamps, no confirm dialog. Just a
    // flag flip that feeds the job-status formula's Active trigger.
    t.approved = !!value;
    if (sb) {
      const { error } = await sb.from('tasks').update({ approved: t.approved }).eq('id', taskId);
      if (error) console.error('approved save', error);
    }
  }
  else if (field === 'salesCat')    { t.salesCat = value; }
  else if (field === 'priority')    { t.priority = value; }
  else if (field === 'fixedPrice')  {
    const newPrice = parseFloat(value) || 0;
    t.fixedPrice = newPrice;
    // Notify Linda if price was cleared/zeroed on an existing task
    if (!newPrice) notifyLindaNoPriceTask(taskId, t.name, projId);
  }
  else if (field === 'name')        { t.name = value; }
  else if (field === 'due_raw') {
    t.due_raw = value;
    t.due = value ? new Date(value + 'T00:00:00').toLocaleDateString('en-US',{month:'short',day:'numeric'}) : '';
    t.overdue = value ? new Date(value + 'T00:00:00') < new Date() && !t.done : false;
  }
  else if (field === 'budgetHours')   { t.budgetHours = parseFloat(value)||0; }
  else if (field === 'taskStartDate') { t.taskStartDate = value; }
  else if (field === 'completedDate') {
    // ── Completion-date-driven status (per Scott, mirrors Workfront) ──────
    // Only the New/In-Progress <-> Complete transition is automated. Every
    // other status (Production Hold, Cancelled, Billed) is
    // untouched by date edits — those require changing the status dropdown
    // itself first, which carries its own access requirements.
    const todayStr = new Date().toISOString().slice(0,10);

    // Reject future dates outright — completion can't be scheduled ahead.
    if (value && value > todayStr) {
      if (typeof toast === 'function') toast('⚠ Completion date cannot be in the future.', 'error');
      renderInfoTasks(projId, currentTaskFilter);
      renderTasksPanel(projId);
      return;
    }

    // Clearing the date on a Complete task reverts status. Hand off to the
    // status branch above so it goes through guardStatusChange — same
    // billed-lock and "are you sure" confirm a manual status change gets —
    // which also clears completed_date itself as part of that transition.
    if (!value && t.status === 'complete') {
      const targetStatus = t.taskStartDate ? 'inprogress' : 'new';
      return inlineSave(taskId, projId, 'status', targetStatus);
    }

    t.completedDate = value;

    // Entering a date while New/In Progress auto-completes the task.
    if (value && (t.status === 'new' || t.status === 'inprogress')) {
      // Persist the exact chosen date first — the recursive status call only
      // fills completed_date with "today" when it's empty, and would
      // otherwise clobber a user-chosen past date with today's date.
      if (sb) {
        const { error } = await sb.from('tasks').update({ completed_date: value }).eq('id', taskId);
        if (error) console.error('inline save completedDate', error);
      }
      return inlineSave(taskId, projId, 'status', 'complete');
    }
  }
  else if (field === 'billedDate')    { t.billedDate = value; }
  else if (field === 'quoteNum')      { t.quoteNum = value; }
  else if (field === 'poNumber')      { t.poNumber = value; }
  else if (field === 'assign')        {
    const _prevAssignId = t.assignId || '';
    // The dropdown now sends an employee id (tolerate a legacy initials value too).
    const _emp = employees.find(e => e.id === value) || employees.find(e => e.initials === value) || null;
    t.assignId = _emp ? _emp.id : '';
    t.assign   = _emp ? _emp.initials : '';
    // Fire after the DB write below, only if the assignee actually changed.
    if (t.assignId && t.assignId !== _prevAssignId) _assignNotifyAfterSave = { assigneeId: t.assignId, taskName: t.name, projId };
  }

  // Persist non-status fields to Supabase
  if (field !== 'status' && sb) {
    if (field === 'assign') {
      // Assignment writes BOTH columns: assignee_id (the durable key) and the
      // assignee initials text (display/legacy). My Tasks matches on the id.
      const { error } = await sb.from('tasks')
        .update({ assignee: t.assign||null, assignee_id: t.assignId||null })
        .eq('id', taskId);
      if (error) console.error('inline save assign', error);
    } else {
      const dbFieldMap = {
        salesCat: 'sales_category', priority: 'priority',
        fixedPrice: 'fixed_price', name: 'name',
        due_raw: 'due_date',
        taskStartDate: 'task_start_date', completedDate: 'completed_date',
        billedDate: 'billed_date', budgetHours: 'budget_hours', poNumber: 'po_number',
        quoteNum: 'quote_number',
      };
      const col = dbFieldMap[field];
      if (col) {
        const { error } = await sb.from('tasks').update({ [col]: value||null }).eq('id', taskId);
        if (error) console.error('inline save', error);
      }
    }
  }

  // Notify the assignee once the change is persisted (bell + email, no chatter).
  if (_assignNotifyAfterSave) notifyAssignee(_assignNotifyAfterSave.assigneeId, _assignNotifyAfterSave.taskName, _assignNotifyAfterSave.projId);
  if (typeof myTasksRefresh === 'function') myTasksRefresh();

  renderInfoTasks(projId, currentTaskFilter);
  renderTasksPanel(projId);
  renderProjSummary(projId);
  updateStatsBar();
  // Sync billed revenue to project_info when status or price changes
  if (field === 'status' || field === 'fixedPrice') syncProjBilledRevenue(projId);
  // Job status automation only cares about status and sales-category changes
  // (procedure-task membership + open/closed state) — everything else on a
  // task (price, assignee, dates alone) doesn't move the formula.
  if ((field === 'status' || field === 'salesCat' || field === 'approved') && typeof computeAndApplyJobStatus === 'function') {
    await computeAndApplyJobStatus(projId);
  }
  setTimeout(ittInitResizers,0);
  setTimeout(applyPermissions,0);
}

function inlineEditName(taskId, projId) {
  if (typeof can === 'function' && !can('edit_tasks')) return;
  const t = taskStore.find(x => x._id === taskId);
  if (!t) return;
  const row = document.querySelector(`.itt-row[data-task-id="${taskId}"]`);
  if (!row) return;
  const nameEl = row.querySelector('.itt-name');
  const orig = t.name;
  nameEl.innerHTML = `<input class="inline-edit-input" value="${orig.replace(/"/g,'&quot;')}" maxlength="120" />`;
  const inp = nameEl.querySelector('input');
  inp.focus(); inp.select();
  const commit = () => {
    const val = inp.value.trim();
    if (val && val !== orig) inlineSave(taskId, projId, 'name', val);
    else renderInfoTasks(projId, currentTaskFilter);
  };
  inp.addEventListener('blur', commit);
  inp.addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); inp.blur(); }
    if (e.key === 'Escape') { renderInfoTasks(projId, currentTaskFilter); }
  });
}


async function inlineEditQuoteNum(taskId, projId) {
  if (typeof can === 'function' && !can('edit_tasks')) return;
  const row = document.querySelector(`.itt-row[data-task-id="${taskId}"]`);
  if (!row) return;
  const t = taskStore.find(x => x._id === taskId);
  if (!t) return;
  const cell = row.querySelector('.itt-quote');
  if (!cell) return;
  if (cell.querySelector('input')) return;
  const prev = cell.innerHTML;
  cell.innerHTML = '';
  const inp = document.createElement('input');
  inp.className = 'inline-edit-input';
  inp.value = t.quoteNum || '';
  inp.placeholder = 'Quote #';
  inp.style.cssText = 'width:100%;font-family:"JetBrains Mono",monospace;font-size:11px';
  cell.appendChild(inp);
  inp.focus(); inp.select();
  const save = async () => {
    const val = inp.value.trim();
    t.quoteNum = val;
    if (sb) await sb.from('tasks').update({ quote_number: val||null }).eq('id', taskId);
    // Update cell text in-place; avoid a panel re-render so a click that
    // moved focus to another inline-edit cell isn't clobbered when this
    // async save resolves ~100ms later.
    if (cell.isConnected) cell.innerHTML = t.quoteNum || '—';
  };
  inp.addEventListener('blur', save);
  inp.addEventListener('keydown', e => { if (e.key==='Enter') inp.blur(); if (e.key==='Escape') { cell.innerHTML=prev; } });
}

function inlineEditPoNum(taskId, projId) {
  if (typeof can === 'function' && !can('edit_tasks')) return;
  const t = taskStore.find(x => x._id === taskId);
  if (!t) return;
  const row = document.querySelector(`.itt-row[data-task-id="${taskId}"]`);
  if (!row) return;
  const cell = row.querySelector('.itt-po');
  if (!cell) return;
  if (cell.querySelector('input')) return;
  const prev = cell.innerHTML;
  const orig = t.poNumber || '';
  cell.innerHTML = `<input class="inline-edit-input" type="text" value="${orig.replace(/"/g,'&quot;')}" placeholder="PO #" style="width:100%;font-family:'JetBrains Mono',monospace;font-size:11px" />`;
  const inp = cell.querySelector('input');
  inp.focus(); inp.select();
  const commit = async () => {
    const val = inp.value.trim();
    t.poNumber = val;
    if (sb) await sb.from('tasks').update({ po_number: val||null }).eq('id', taskId);
    // In-place display update — see note in inlineEditQuoteNum re: not re-rendering.
    if (cell.isConnected) cell.innerHTML = t.poNumber || '—';
  };
  inp.addEventListener('blur', commit);
  inp.addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); inp.blur(); }
    if (e.key === 'Escape') { cell.innerHTML = prev; }
  });
}

function inlineEditPrice(taskId, projId) {
  if (typeof can === 'function' && !can('edit_tasks')) return;
  const t = taskStore.find(x => x._id === taskId);
  if (!t) return;
  const row = document.querySelector(`.itt-row[data-task-id="${taskId}"]`);
  if (!row) return;
  const priceCell = row.querySelector('.itt-price');
  if (!priceCell) return;
  if (priceCell.querySelector('input')) return;
  const orig = t.fixedPrice || 0;
  priceCell.innerHTML = `<input class="inline-edit-input" type="number" value="${orig||''}" step="0.01" placeholder="0.00" style="font-family:'JetBrains Mono',monospace;width:100%" />`;
  const inp = priceCell.querySelector('input');
  inp.focus(); inp.select();
  const commit = () => {
    const val = parseFloat(inp.value) || 0;
    inlineSave(taskId, projId, 'fixedPrice', val);
  };
  inp.addEventListener('blur', commit);
  inp.addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); inp.blur(); }
    if (e.key === 'Escape') { renderInfoTasks(projId, currentTaskFilter); }
  });
}

function inlineEditDue(taskId, projId) {
  const t = taskStore.find(x => x._id === taskId);
  if (!t) return;
  const row = document.querySelector(`.itt-row[data-task-id="${taskId}"]`);
  if (!row) return;
  const dueCell = row.querySelector('.itt-due');
  if (!dueCell) return;
  dueCell.innerHTML = `<input class="inline-edit-input" type="date" value="${t.due_raw||''}" style="color-scheme:dark;width:120px" />`;
  const inp = dueCell.querySelector('input');
  inp.focus();
  const commit = () => inlineSave(taskId, projId, 'due_raw', inp.value);
  inp.addEventListener('blur', commit);
  inp.addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); inp.blur(); }
    if (e.key === 'Escape') { renderInfoTasks(projId, currentTaskFilter); }
  });
}

async function inlineDeleteTask(taskId, projId) {
  if (!(await guardBilledDelete(taskId))) return;
  if (!confirm('Delete this task?')) return;
  if (sb) {
    const { error } = await sb.from('tasks').delete().eq('id', taskId);
    if (error) { toast('⚠ Could not delete task'); return; }
  }
  taskStore = taskStore.filter(t => t._id !== taskId);
  clForgetTask(taskId);
  toast('Task deleted');
  if (document.getElementById('panel-tasks')?.classList.contains('active')) renderTasksPanel(projId);
  else renderInfoTasks(projId, currentTaskFilter);
  renderProjSummary(projId);
  updateStatsBar();
  // Deleting an open procedure task could clear the last thing holding a job
  // at Procedure/Pending — recompute.
  if (typeof computeAndApplyJobStatus === 'function') await computeAndApplyJobStatus(projId);
  setTimeout(ittInitResizers,0);
  setTimeout(applyPermissions,0);
}


// ===== EDIT TASK MODAL =====
// ===== EDIT TASK MODAL =====
let editingTaskId = null;
let etPri = 'medium';
let etAssign = new Set();

async function openEditTaskModal(taskId) {
  let t = taskStore.find(x => x._id === taskId);
  if (!t) return;
  // Refresh revenue_type and the billed fields from DB in case they were updated
  if (sb && !taskId.startsWith('local-')) {
    const { data: fresh } = await sb.from('tasks').select('revenue_type, fixed_price, status, billed_date, peachtree_inv, invoice_id').eq('id', taskId).single();
    if (fresh) {
      t.revenueType  = fresh.revenue_type || 'fixed';
      t.fixedPrice   = fresh.fixed_price ? parseFloat(fresh.fixed_price) : 0;
      if (fresh.status && fresh.status !== t.status) { t.status = fresh.status; t.done = ['complete','done','billed'].includes(fresh.status); }
      t.billedDate   = fresh.billed_date || '';
      t.peachtreeInv = fresh.peachtree_inv || '';
      t.invoiceId    = fresh.invoice_id || null;
      const idx = taskStore.findIndex(x => x._id === taskId);
      if (idx > -1 && taskStore[idx] !== t) Object.assign(taskStore[idx], { revenueType: t.revenueType, fixedPrice: t.fixedPrice, status: t.status, done: t.done, billedDate: t.billedDate, peachtreeInv: t.peachtreeInv, invoiceId: t.invoiceId });
    }
  }
  editingTaskId = taskId;
  etPri = t.priority || 'low';
  etAssign = new Set(t.assignId ? [t.assignId] : (t.assign ? [t.assign] : []));

  const p = projects.find(x => x.id === t.proj);
  document.getElementById('etProjDot').style.background = p ? p.color : '#5b9cf6';
  document.getElementById('etProjLabel').textContent = p ? p.emoji + ' ' + p.name : '';

  document.getElementById('etTitle').value = t.name || '';
  document.getElementById('etDesc').value = t.desc || '';
  document.getElementById('etSalesCat').value = t.salesCat || '';
  document.getElementById('etFixedPrice').value = t.fixedPrice || '';
  if (document.getElementById('etRevenueType')) {
    document.getElementById('etRevenueType').value = t.revenueType || 'fixed';
    toggleFixedPriceField(t.revenueType || 'fixed');
  }
  document.getElementById('etTitleCnt').textContent = (t.name||'').length;
  document.getElementById('etDescCnt').textContent = (t.desc||'').length;

  // Priority buttons
  document.querySelectorAll('#editTaskModal .pp').forEach(b => b.className = 'pp');
  const pb = document.querySelector('#editTaskModal [data-p="' + etPri + '"]');
  if (pb) pb.classList.add('sel-' + etPri);

  // Assignee chips
  buildEditTaskChips();

  // Section dropdown
  const _etSectionField = document.getElementById('etSectionField');
  const _etSectionSel = document.getElementById('etSectionSelect');
  if (_etSectionField && _etSectionSel) {
    const _projSections = sectionStore.filter(s => s.projId === t.proj);
    if (_projSections.length > 0) {
      _etSectionField.style.display = '';
      _etSectionSel.innerHTML = '<option value="">— No section —</option>' +
        _projSections.sort((a,b) => (a.taskNum||0)-(b.taskNum||0))
          .map(s => `<option value="${s._id}"${t.sectionId === s._id ? ' selected' : ''}>${s.name}</option>`).join('');
    } else {
      _etSectionField.style.display = 'none';
    }
  }

  // Checklist working copy — edits are held until Save Changes
  clOpenModalChecklist(taskId);

  document.getElementById('editTaskModal').classList.add('open');
  setTimeout(() => document.getElementById('etTitle').focus(), 80);
}

function closeEditTaskModal() {
  document.getElementById('editTaskModal').classList.remove('open');
  editingTaskId = null;
  _etChecklist = [];          // discard unsaved checklist edits
  _etChecklistDeleted = [];
}

function etSelPri(btn) {
  document.querySelectorAll('#editTaskModal .pp').forEach(b => b.className = 'pp');
  etPri = btn.dataset.p;
  btn.classList.add('sel-' + etPri);
}

function toggleTaskFixedPriceField(val) {
  const field = document.getElementById('taskFixedPriceField');
  if (field) field.style.display = val === 'nocharge' ? 'none' : '';
  if (val === 'nocharge') {
    const inp = document.getElementById('taskFixedPrice');
    if (inp) inp.value = '0';
  }
}

function toggleFixedPriceField(val) {
  const field = document.getElementById('etFixedPriceField');
  if (field) field.style.display = val === 'nocharge' ? 'none' : 'flex';
  if (val === 'nocharge') {
    const inp = document.getElementById('etFixedPrice');
    if (inp) inp.value = '0';
  }
}

function buildEditTaskChips() {
  const grid = document.getElementById('etChipGrid');
  if (employees.length === 0) {
    grid.innerHTML = '<div style="font-size:12.5px;color:var(--muted);padding:8px 4px">No employees yet.</div>';
    return;
  }
  grid.innerHTML = employees.filter(e => e.isActive !== false).map(e => `
    <div class="chip ${etAssign.has(e.id) || etAssign.has(e.initials) ? 'sel' : ''}" onclick="etTogAssign('${e.id}','${e.initials}',this)">
      <div class="chip-av" style="background:${e.color}">${e.initials}</div>
      <span class="chip-name">${e.name}</span>
      <div class="chip-chk">${etAssign.has(e.id) || etAssign.has(e.initials) ? '&#x2713;' : ''}</div>
    </div>`).join('');
}

function etTogAssign(id, initials, el) {
  // Clear others (single assignee for now)
  etAssign.clear();
  document.querySelectorAll('#etChipGrid .chip').forEach(c => { c.classList.remove('sel'); c.querySelector('.chip-chk').innerHTML = ''; });
  etAssign.add(id);
  el.classList.add('sel');
  el.querySelector('.chip-chk').innerHTML = '&#x2713;';
}

// Status and Completed Date are no longer editable from this modal — both
// are exclusively set via the inline table editor now (Completed Date is
// status-driven there). saveEditTask() below leaves whatever status/
// completed_date the task already has untouched.

async function saveEditTask() {
  const title = document.getElementById('etTitle').value.trim();
  if (!title) {
    document.getElementById('etTitle').style.borderColor = 'var(--red)';
    setTimeout(() => document.getElementById('etTitle').style.borderColor = '', 1800);
    return;
  }

  const salesCat   = document.getElementById('etSalesCat').value;
  const fixedPrice = parseFloat(document.getElementById('etFixedPrice').value) || 0;
  const revenueType = document.getElementById('etRevenueType') ? document.getElementById('etRevenueType').value : 'fixed';
  const assignId   = [...etAssign][0] || '';
  const assignEmp  = employees.find(e => e.id === assignId) || employees.find(e => e.initials === assignId);
  const assign     = assignEmp ? assignEmp.initials : assignId;
  const _prevTask     = taskStore.find(t => t._id === editingTaskId) || {};
  const _prevAssignId = _prevTask.assignId || (employees.find(e => e.initials === _prevTask.assign)||{}).id || '';
  const _editProjId   = _prevTask.proj || activeProjectId;

  // Already billed: warn (Peachtree) or refuse (Workspace invoice). On a no, put
  // the price and type back and leave the window open so other edits aren't lost.
  if (!guardBilledPrice(_prevTask, fixedPrice, revenueType)) {
    const _rt = document.getElementById('etRevenueType');
    if (_rt) { _rt.value = _prevTask.revenueType || 'fixed'; toggleFixedPriceField(_rt.value); }
    document.getElementById('etFixedPrice').value = _prevTask.fixedPrice || '';
    return;
  }
  const desc       = document.getElementById('etDesc').value.trim();

  const _newSectionId = document.getElementById('etSectionSelect')?.value || null;

  // Status and completed_date are intentionally omitted — this modal no
  // longer edits them. Whatever the task's current status/completion date
  // already is stays untouched by a save here.
  const updates = {
    name: title, description: desc, assignee: assign, assignee_id: assignEmp ? assignEmp.id : null,
    priority: etPri,
    sales_category: salesCat||null,
    fixed_price: fixedPrice||null,
    revenue_type: revenueType,
    section_id: _newSectionId || null,
  };

  if (sb && editingTaskId) {
    const { error } = await sb.from('tasks').update(updates).eq('id', editingTaskId);
    if (error) { toast('⚠ Could not save changes'); console.error(error); return; }
  }

  // Update taskStore
  // Update sectionId in taskStore
  const _editedTask = taskStore.find(t => t._id === editingTaskId);
  if (_editedTask) _editedTask.sectionId = _newSectionId || null;

  const idx = taskStore.findIndex(t => t._id === editingTaskId);
  if (idx > -1) {
    taskStore[idx] = {
      ...taskStore[idx],
      name: title, desc, assign, assignId,
      priority: etPri, salesCat, fixedPrice, revenueType,
    };
  }

  // Checklist: apply the working copy while editingTaskId is still set
  await clSaveModalChanges(editingTaskId);

  closeEditTaskModal();
  toast('Task updated');
  // Notify the assignee if the assignment changed to a new person.
  if (assignId && assignId !== _prevAssignId) notifyAssignee(assignId, title, _editProjId);
  if (typeof myTasksRefresh === 'function') myTasksRefresh();
  syncProjBilledRevenue(editingTaskId ? taskStore.find(t=>t._id===editingTaskId)?.proj || activeProjectId : activeProjectId);
  renderAllViews();
  if (activeProjectId) {
    renderInfoTasks(activeProjectId, currentTaskFilter);
    renderTasksPanel(activeProjectId);
    renderProjSummary(activeProjectId);
    renderExpectedRevenue(activeProjectId);
  }
  // Sales Category can change which procedure tasks the job's status
  // formula is even looking at — recompute after every edit here.
  if (typeof computeAndApplyJobStatus === 'function') await computeAndApplyJobStatus(_editProjId);
}

async function deleteTask() {
  if (!editingTaskId) return;
  if (!(await guardBilledDelete(editingTaskId))) return;
  const _delProjId = (taskStore.find(t => t._id === editingTaskId) || {}).proj || activeProjectId;
  if (sb) {
    const { error } = await sb.from('tasks').delete().eq('id', editingTaskId);
    if (error) { toast('⚠ Could not delete task'); return; }
  }
  taskStore = taskStore.filter(t => t._id !== editingTaskId);
  clForgetTask(editingTaskId);
  closeEditTaskModal();
  toast('Task deleted');
  if (typeof myTasksRefresh === 'function') myTasksRefresh();
  renderAllViews();
  if (activeProjectId) {
    renderTasksPanel(activeProjectId);
    renderInfoTasks(activeProjectId, currentTaskFilter);
    renderExpectedRevenue(activeProjectId);
  }
  if (typeof computeAndApplyJobStatus === 'function') await computeAndApplyJobStatus(_delProjId);
}


// ===== TASK DRAG & DROP REORDER =====
// ===== TASK DRAG & DROP REORDER =====
let _dragTaskId = null;
let _dragSectionId = null;

function taskDragStart(event, taskId) {
  _dragTaskId = taskId;
  _dragSectionId = null;
  event.dataTransfer.effectAllowed = 'move';
  event.dataTransfer.setData('text/plain', taskId);
  setTimeout(() => event.target.closest('.itt-row')?.classList.add('dragging'), 0);
}

function sectionDragStart(event, sectionId) {
  _dragSectionId = sectionId;
  _dragTaskId = null;
  event.dataTransfer.effectAllowed = 'move';
  event.dataTransfer.setData('text/plain', sectionId);
  setTimeout(() => event.target.closest('.itt-section-header')?.classList.add('dragging'), 0);
}

function taskDragOver(event) {
  event.preventDefault();
  event.dataTransfer.dropEffect = 'move';
  const row = event.target.closest('.itt-row, .itt-section-header');
  if (row) {
    const dragId = _dragTaskId || _dragSectionId;
    const rowId = row.dataset.taskId || row.dataset.sectionId;
    if (rowId !== dragId) {
      document.querySelectorAll('.itt-row.drag-over, .itt-section-header.drag-over').forEach(r => r.classList.remove('drag-over'));
      row.classList.add('drag-over');
    }
  }
}

function taskDragLeave(event) {
  event.target.closest('.itt-row, .itt-section-header')?.classList.remove('drag-over');
}

async function taskDrop(event, projId) {
  event.preventDefault();
  document.querySelectorAll('.itt-row.dragging, .itt-row.drag-over, .itt-section-header.dragging, .itt-section-header.drag-over').forEach(r => {
    r.classList.remove('dragging', 'drag-over');
  });

  const dropRow = event.target.closest('.itt-row, .itt-section-header');
  if (!dropRow) return;
  const dropTaskId = dropRow.dataset.taskId;
  const dropSectionId = dropRow.dataset.sectionId;

  // Build allItems in STRICT render order (matches what the user sees in the table).
  // Without this, dropping a task between two visually-adjacent rows could land at
  // the "wrong" position because the underlying taskNum order disagrees with the
  // rendered order (especially for stray tasks in the unsectioned region).
  const projTasks = taskStore.filter(t => t.proj === projId);
  const projSections = sectionStore.filter(s => s.projId === projId)
    .sort((a,b) => (a.taskNum||0) - (b.taskNum||0));

  const _validSecIds = new Set(projSections.map(s => s._id));
  const _tasksBySec = new Map();
  const _unsectionedTasks = [];
  projTasks.forEach(t => {
    if (t.sectionId && _validSecIds.has(t.sectionId)) {
      if (!_tasksBySec.has(t.sectionId)) _tasksBySec.set(t.sectionId, []);
      _tasksBySec.get(t.sectionId).push(t);
    } else {
      _unsectionedTasks.push(t);
    }
  });
  _tasksBySec.forEach(arr => arr.sort((a,b) => (a.taskNum||0) - (b.taskNum||0)));
  _unsectionedTasks.sort((a,b) => (a.taskNum||0) - (b.taskNum||0));

  let allItems = [];
  if (projSections.length === 0) {
    allItems = projTasks.slice()
      .sort((a,b) => (a.taskNum||0) - (b.taskNum||0))
      .map(t => ({type:'task', item:t}));
  } else {
    projSections.forEach(s => {
      allItems.push({type:'section', item:s});
      (_tasksBySec.get(s._id) || []).forEach(t => {
        allItems.push({type:'task', item:t});
      });
    });
    // Unsectioned tasks at the bottom (no divider in this list — handled by renderer)
    _unsectionedTasks.forEach(t => {
      allItems.push({type:'task', item:t, _unsectioned: true});
    });
  }

  // Find drag and drop indices in the strict-order list
  const dragId = _dragTaskId || _dragSectionId;
  const dropId = dropTaskId || dropSectionId;
  if (!dragId || dragId === dropId) return;

  const dragIdx = allItems.findIndex(x => x.item._id === dragId);
  const dropIdx = allItems.findIndex(x => x.item._id === dropId);
  if (dragIdx === -1 || dropIdx === -1) return;

  // If dragging a section, also move its members with it
  if (_dragSectionId) {
    const sec = projSections.find(s => s._id === _dragSectionId);
    if (!sec) return;
    const sectionItemIndices = [
      dragIdx,
      ...allItems.map((x,i) => (x.type==='task' && x.item.sectionId===_dragSectionId) ? i : -1).filter(i => i >= 0),
    ];
    const sectionItems = sectionItemIndices.map(i => allItems[i]);
    const remaining = allItems.filter((_,i) => !sectionItemIndices.includes(i));
    const newDropIdx = remaining.findIndex(x => x.item._id === dropId);
    if (newDropIdx === -1) return;
    remaining.splice(newDropIdx, 0, ...sectionItems);
    allItems = remaining;
  } else {
    // Simple task move
    const [moved] = allItems.splice(dragIdx, 1);
    const newDropIdx = allItems.findIndex(x => x.item._id === dropId);
    allItems.splice(newDropIdx, 0, moved);

    // Determine new sectionId from drop target directly, not from "last section seen"
    // (the latter gives wrong answers for drops in the unsectioned region).
    let newSectionId = null;
    if (dropTaskId) {
      const dropTaskObj = projTasks.find(t => t._id === dropTaskId);
      if (dropTaskObj) {
        // If the drop target is itself unsectioned (or has a stale sectionId), inherit that
        newSectionId = dropTaskObj.sectionId && _validSecIds.has(dropTaskObj.sectionId)
          ? dropTaskObj.sectionId
          : null;
      }
    } else if (dropSectionId) {
      // Dropped on a section header → join that section
      newSectionId = dropSectionId;
    }
    moved.item.sectionId = newSectionId;
    if (sb) await sb.from('tasks').update({ section_id: newSectionId || null }).eq('id', moved.item._id);
  }

  // Reassign taskNum 1..n for all items in their new strict order
  allItems.forEach((x, i) => { x.item.taskNum = i + 1; });

  // Save to Supabase
  if (sb) {
    await Promise.all(allItems.map(x => {
      if (x.type === 'task') return sb.from('tasks').update({ task_num: x.item.taskNum }).eq('id', x.item._id);
      else return sb.from('task_sections').update({ task_num: x.item.taskNum }).eq('id', x.item._id);
    }));
  }

  _dragTaskId = null; _dragSectionId = null;
  renderTasksPanel(projId);
  if (document.getElementById('infoTaskList')) renderInfoTasks(projId, currentTaskFilter);
}


// ===== TASK SECTION HEADERS =====
// ===== TASK SECTION HEADERS =====
async function addSectionHeader(projId) {
  const name = prompt('Section name:', 'New Section');
  if (!name?.trim()) return;
  // Place at end — get max taskNum
  const maxNum = Math.max(0,
    ...taskStore.filter(t=>t.proj===projId).map(t=>t.taskNum||0),
    ...sectionStore.filter(s=>s.projId===projId).map(s=>s.taskNum||0)
  ) + 1;
  let newId = 'local-' + Date.now();
  if (sb) {
    const { data, error } = await sb.from('task_sections')
      .insert({ project_id: projId, name: name.trim(), task_num: maxNum, collapsed: false })
      .select().single();
    if (!error && data) newId = data.id;
  }
  sectionStore.push({ _id: newId, projId, name: name.trim(), taskNum: maxNum, collapsed: false });
  renderTasksPanel(projId);
}

async function toggleSection(sectionId, projId) {
  const s = sectionStore.find(x => x._id === sectionId);
  if (!s) return;
  s.collapsed = !s.collapsed;
  if (sb && !sectionId.startsWith('local-')) {
    await sb.from('task_sections').update({ collapsed: s.collapsed }).eq('id', sectionId);
  }
  renderTasksPanel(projId);
}

function startEditSectionName(sectionId, projId) {
  if (typeof can === 'function' && !can('edit_tasks')) return;
  const s = sectionStore.find(x => x._id === sectionId);
  if (!s) return;
  const nameEl = document.querySelector(`.itt-section-header[data-section-id="${sectionId}"] .itt-section-name`);
  if (!nameEl) return;
  const input = document.createElement('input');
  input.className = 'itt-section-name-input';
  input.value = s.name;
  nameEl.replaceWith(input);
  input.focus(); input.select();
  const save = async () => {
    const newName = input.value.trim() || s.name;
    s.name = newName;
    if (sb && !sectionId.startsWith('local-')) {
      await sb.from('task_sections').update({ name: newName }).eq('id', sectionId);
    }
    renderTasksPanel(projId);
  };
  input.onblur = save;
  input.onkeydown = e => { if (e.key === 'Enter') save(); if (e.key === 'Escape') renderTasksPanel(projId); };
}

async function deleteSectionHeader(sectionId, projId) {
  if (!confirm('Delete this section header? Tasks inside it will remain but lose their grouping.')) return;
  // Unlink tasks from this section
  const affectedTasks = taskStore.filter(t => t.sectionId === sectionId);
  affectedTasks.forEach(t => { t.sectionId = null; });
  if (sb) {
    await sb.from('tasks').update({ section_id: null }).eq('section_id', sectionId);
    if (!sectionId.startsWith('local-')) await sb.from('task_sections').delete().eq('id', sectionId);
  }
  sectionStore = sectionStore.filter(s => s._id !== sectionId);
  renderTasksPanel(projId);
}

function openTaskModalForSection(sectionId, projId) {
  openTaskModalForProject(projId);
  // Store the sectionId so saveTask can attach it
  window._pendingSectionId = sectionId;
  // Pre-select the section in the dropdown
  setTimeout(() => {
    const sel = document.getElementById('taskSectionSelect');
    if (sel) sel.value = sectionId;
  }, 50);
}

function populateTaskSectionDropdown(projId) {
  const field = document.getElementById('taskSectionField');
  const sel = document.getElementById('taskSectionSelect');
  if (!field || !sel) return;
  const sections = sectionStore.filter(s => s.projId === projId);
  if (sections.length === 0) { field.style.display = 'none'; return; }
  field.style.display = '';
  sel.innerHTML = '<option value="">— No section —</option>' +
    sections.sort((a,b) => (a.taskNum||0)-(b.taskNum||0))
      .map(s => `<option value="${s._id}">${s.name}</option>`).join('');
}

// ===== SUPABASE SAVE TASK PATCH =====
// Patch saveTask
const _origSaveTask = typeof saveTask !== "undefined" ? saveTask : ()=>{};
window.saveTask = async function(another=false) {
  const title = document.getElementById('taskTitle').value.trim();
  if (!title) { document.getElementById('taskTitle').style.borderColor='var(--red)'; setTimeout(()=>document.getElementById('taskTitle').style.borderColor='',1800); return; }

  const assignId = [...tAssign][0] || '';
  const assignEmp = employees.find(e => e.id === assignId);
  const assign = assignEmp ? assignEmp.initials : assignId;
  const status = 'new'; // every task created here starts New — status changes happen inline
  const projId= lockedProjectId || document.getElementById('taskProject').value;
  const salesCat = document.getElementById('taskSalesCat').value;
  const fixedPrice = parseFloat(document.getElementById('taskFixedPrice').value) || 0;

  const today = new Date().toISOString().split('T')[0];
  // Resolve section BEFORE insert so it goes in the initial row
  const _sectionId = window._pendingSectionId || document.getElementById('taskSectionSelect')?.value || null;

  // ── Calculate insertion position ────────────────────────────────────────
  // Build a flat sorted list of all items (tasks + sections) for this project
  const _allItems = [
    ...taskStore.filter(t => t.proj === projId).map(t => ({ type:'task', id: t._id, num: t.taskNum||0, obj: t })),
    ...sectionStore.filter(s => s.projId === projId).map(s => ({ type:'section', id: s._id, num: s.taskNum||0, obj: s })),
  ].sort((a,b) => a.num - b.num);

  let _insertAfterNum; // new task goes right after this num
  if (_sectionId) {
    // Find the last item that belongs to this section (either the section header itself
    // or tasks whose sectionId matches), but stop before the next section header
    const secItem = _allItems.find(x => x.type === 'section' && x.id === _sectionId);
    const secNum = secItem ? secItem.num : 0;
    // Find next section header after this one
    const nextSec = _allItems.find(x => x.type === 'section' && x.num > secNum);
    const boundary = nextSec ? nextSec.num : Infinity;
    // Last item before the boundary
    const itemsInSection = _allItems.filter(x => x.num > secNum && x.num < boundary);
    _insertAfterNum = itemsInSection.length > 0
      ? itemsInSection[itemsInSection.length - 1].num
      : secNum;
  } else {
    // No section — append at the end
    _insertAfterNum = _allItems.length > 0 ? _allItems[_allItems.length - 1].num : 0;
  }

  // Shift all items after the insertion point up by 1
  const _itemsToShift = _allItems.filter(x => x.num > _insertAfterNum);
  if (_itemsToShift.length > 0) {
    _itemsToShift.forEach(x => { x.obj.taskNum = x.num + 1; });
    // Persist to Supabase in bulk
    if (sb) {
      await Promise.all(_itemsToShift.map(x =>
        x.type === 'task'
          ? sb.from('tasks').update({ task_num: x.obj.taskNum }).eq('id', x.id)
          : sb.from('task_sections').update({ task_num: x.obj.taskNum }).eq('id', x.id)
      ));
    }
  }
  const _nextNum = _insertAfterNum + 1;
  // Invalidate cached max so next task recalculates
  if (window._projTaskNums) delete window._projTaskNums[projId];

  const row = {
    name: title,
    description: document.getElementById('taskDesc').value.trim(),
    project_id: projId, assignee: assign, assignee_id: assignEmp ? assignEmp.id : null,
    completed_date: null, // always New at creation — no completion date yet
    due_date: null, status, priority: tPri,
    section: 'sprint', done: false,
    sales_category: salesCat||null,
    fixed_price: fixedPrice||null,
    revenue_type: document.getElementById('taskRevenueType') ? document.getElementById('taskRevenueType').value : 'fixed',
    task_num: _nextNum,
    section_id: _sectionId || null,
    created_at: new Date().toISOString(),
  };
  const saved = await dbInsert('tasks', row);
  if (!saved) { window._projTaskNums[projId]--; toast('⚠ Could not save task'); return; }
  // Mark as locally inserted so realtime subscription skips it
  if (!window._localInsertIds) window._localInsertIds = new Set();
  window._localInsertIds.add(saved.id);
  setTimeout(() => window._localInsertIds?.delete(saved.id), 8000);

  const _revType = document.getElementById('taskRevenueType') ? document.getElementById('taskRevenueType').value : 'fixed';
  taskStore.push({
    _id: saved.id, taskNum: _nextNum, name: title, assign, assignId, due: '', due_raw: '',
    completedDate: '',
    salesCat, fixedPrice, approved: false,
    sectionId: _sectionId || null,
    overdue: false,
    done: false, proj: projId, status, priority: tPri, section:'sprint',
    createdAt: today, revenueType: _revType,
  });

  closeTaskModal();
  window._pendingSectionId = null;
  toast('"' + (title.length>40?title.slice(0,40)+'…':title) + '" created');
  const _proj = projects.find(p => p.id === projId);
  logActivity('tasks', saved.id, title, 'Task Created' + (_proj ? ' on ' + _proj.name : ''));
  // Notify Linda if task was created with no price
  if (!fixedPrice) notifyLindaNoPriceTask(saved.id, title, projId);
  // Notify the assignee if this task was created already assigned to someone.
  if (assignId) notifyAssignee(assignId, title, projId);
  if (typeof myTasksRefresh === 'function') myTasksRefresh();
  syncProjBilledRevenue(projId); // sync expected revenue to projects list

  // Targeted render — avoid renderAllViews() which can cause double-render with realtime
  if (activeProjectId) {
    renderTasksPanel(activeProjectId);
    const subInfo = document.getElementById('sub-info');
    if (subInfo && subInfo.classList.contains('active')) renderInfoTasks(activeProjectId, currentTaskFilter);
    // If project container is open but not on tasks tab, switch to tasks
    const subTasks = document.getElementById('sub-tasks');
    const projContainer = document.getElementById('panel-project');
    if (projContainer && projContainer.classList.contains('active') && subTasks && !subTasks.classList.contains('active')) {
      switchProjTab('sub-tasks');
    }
  }
  // A new task can introduce (or fail to introduce) an open procedure task —
  // recompute in case this flips Active -> Procedure.
  if (typeof computeAndApplyJobStatus === 'function') await computeAndApplyJobStatus(projId);
  if (another) setTimeout(()=>openTaskModal(), 340);
};

// Patch toggleInfoTask to persist

// ===== BULK ADD TASKS =====
// ===== BULK ADD TASKS =====
// Lets the user add many tasks at once to a section (or to a project).
// Supports tab-separated columns: Name [TAB] Budget Hrs [TAB] Price.
// Also strips list markers (- * • 1.) and parses simple markdown tables.

let _bulkAddContext = { projId: null, sectionId: null };

function ensureBulkAddModal() {
  if (document.getElementById('bulkAddOverlay')) return;

  // Inject modal styles once
  if (!document.getElementById('bulkAddStyles')) {
    const st = document.createElement('style');
    st.id = 'bulkAddStyles';
    st.textContent = `
      /* Bulk add modal */
      .bulk-add-overlay{
        position:fixed;inset:0;z-index:10000;
        background:rgba(0,0,0,0.55);
        display:flex;align-items:center;justify-content:center;
        opacity:0;pointer-events:none;
        transition:opacity 0.18s ease;
      }
      .bulk-add-overlay.open{opacity:1;pointer-events:auto;}
      .bulk-add-modal{
        width:680px;max-width:94vw;max-height:90vh;
        background:var(--surface);
        border:1.5px solid var(--border);border-radius:12px;
        display:flex;flex-direction:column;
        box-shadow:0 18px 56px rgba(0,0,0,0.45);
        font-family:'DM Sans',sans-serif;
      }
      .bulk-add-header{
        display:flex;align-items:center;justify-content:space-between;
        padding:14px 20px;border-bottom:1px solid var(--border);
      }
      .bulk-add-title{font-size:15px;font-weight:700;color:var(--text);}
      .bulk-add-close{
        background:none;border:none;color:var(--muted);
        font-size:18px;cursor:pointer;padding:2px 8px;border-radius:4px;
      }
      .bulk-add-close:hover{background:var(--surface2);color:var(--text);}
      .bulk-add-body{padding:16px 20px;flex:1;overflow-y:auto;}
      .bulk-add-help{
        font-size:11.5px;color:var(--muted);
        margin-bottom:8px;line-height:1.55;
      }
      .bulk-add-help code{
        background:var(--surface2);
        padding:1px 5px;border-radius:3px;
        font-size:10.5px;font-family:'JetBrains Mono',monospace;color:var(--text);
      }
      .bulk-add-textarea{
        width:100%;min-height:200px;box-sizing:border-box;
        font-family:'JetBrains Mono',monospace;font-size:12.5px;line-height:1.5;
        padding:10px 12px;
        border:1.5px solid var(--border);border-radius:8px;
        background:var(--bg);color:var(--text);
        resize:vertical;outline:none;
      }
      .bulk-add-textarea:focus{border-color:var(--amber,#c07a1a);}
      .bulk-add-defaults{
        display:flex;gap:14px;align-items:flex-end;flex-wrap:wrap;
        margin-top:14px;padding-top:14px;
        border-top:1px dashed var(--border);
      }
      .bulk-add-defaults label{
        display:flex;flex-direction:column;gap:4px;
        font-size:10px;color:var(--muted);font-weight:600;
        text-transform:uppercase;letter-spacing:0.6px;
      }
      .bulk-add-defaults select{
        font-size:12.5px;padding:5px 8px;min-width:120px;
        border:1px solid var(--border);border-radius:6px;
        background:var(--bg);color:var(--text);
        font-family:'DM Sans',sans-serif;
      }
      .bulk-add-preview{
        margin-top:14px;padding:10px 14px;
        background:var(--surface2);border-radius:8px;
        font-size:12px;color:var(--muted);
        display:flex;justify-content:space-between;align-items:center;gap:10px;
      }
      .bulk-add-preview .bap-count{font-weight:700;color:var(--text);}
      .bulk-add-preview .bap-totals{
        font-family:'JetBrains Mono',monospace;color:var(--text);font-weight:700;
      }
      .bulk-add-footer{
        display:flex;justify-content:flex-end;gap:10px;
        padding:12px 20px;border-top:1px solid var(--border);
      }
    `;
    document.head.appendChild(st);
  }

  const overlay = document.createElement('div');
  overlay.id = 'bulkAddOverlay';
  overlay.className = 'bulk-add-overlay';

  const _salesOpts = ['','11','12','13','33','41','42','43','44','51','52','53','54','55','56','57','58','59','67','91','92','93','94','95','96','98','99']
    .map(v => `<option value="${v}">${v||'—'}</option>`).join('');

  overlay.innerHTML = `
    <div class="bulk-add-modal" onclick="event.stopPropagation()">
      <div class="bulk-add-header">
        <div class="bulk-add-title" id="bulkAddTitle">Bulk Add Tasks</div>
        <button class="bulk-add-close" onclick="closeBulkAddModal()" title="Close">✕</button>
      </div>
      <div class="bulk-add-body">
        <div class="bulk-add-help">
          One task per line. Optional <code>TAB</code>-separated columns: <code>Name</code> · <code>Budget Hrs</code> · <code>Price</code>.<br>
          Pastes from Excel / Word tables / markdown work. Lines starting with <code>#</code> or empty lines are skipped.
        </div>
        <textarea id="bulkAddTextarea" class="bulk-add-textarea" placeholder="Calibrate sensor&#10;Run pressure test&#10;Documentation&#9;8&#9;1500" oninput="updateBulkAddPreview()"></textarea>
        <div class="bulk-add-defaults">
          <label>Sales Cat
            <select id="bulkSalesCat">${_salesOpts}</select>
          </label>
          <label>Assignee
            <select id="bulkAssignee"><option value="">—</option></select>
          </label>
          <label>Status
            <select id="bulkStatus">
              <option value="new">New</option>
              <option value="inprogress">In Progress</option>
              <option value="prohold">Production Hold</option>
            </select>
          </label>
          <label>Revenue Type
            <select id="bulkRevenueType">
              <option value="fixed">Fixed</option>
              <option value="th">T&amp;M</option>
              <option value="nocharge">No Charge</option>
            </select>
          </label>
        </div>
        <div class="bulk-add-preview">
          <span class="bap-count" id="bapCount">0 tasks ready</span>
          <span class="bap-totals" id="bapTotals">—</span>
        </div>
      </div>
      <div class="bulk-add-footer">
        <button class="btn btn-ghost" style="border:1px solid var(--border)" onclick="closeBulkAddModal()">Cancel</button>
        <button class="btn btn-primary" id="bulkAddSaveBtn" onclick="saveBulkTasks()">Add Tasks</button>
      </div>
    </div>
  `;
  overlay.addEventListener('click', e => { if (e.target === overlay) closeBulkAddModal(); });
  document.body.appendChild(overlay);
}

function openBulkAddModal(projId, sectionId) {
  if (typeof can === 'function' && !can('edit_tasks')) { toast('Permission denied'); return; }
  ensureBulkAddModal();
  _bulkAddContext = { projId, sectionId: sectionId || null };

  // Title — include section name if applicable
  const sec = sectionId ? sectionStore.find(s => s._id === sectionId) : null;
  document.getElementById('bulkAddTitle').textContent = sec
    ? `Bulk Add Tasks → ${sec.name}`
    : 'Bulk Add Tasks';

  // Populate assignee dropdown
  const assignSel = document.getElementById('bulkAssignee');
  assignSel.innerHTML = '<option value="">—</option>' +
    employees
      .filter(e => e.isActive !== false && e.dept !== 'Ballantine')
      .sort((a,b) => (a.name||'').localeCompare(b.name||''))
      .map(e => `<option value="${e.initials}">${e.name}</option>`).join('');

  // Reset form
  document.getElementById('bulkAddTextarea').value = '';
  document.getElementById('bulkSalesCat').value = '';
  document.getElementById('bulkAssignee').value = '';
  document.getElementById('bulkStatus').value = 'new';
  document.getElementById('bulkRevenueType').value = 'fixed';
  updateBulkAddPreview();

  document.getElementById('bulkAddOverlay').classList.add('open');
  setTimeout(() => document.getElementById('bulkAddTextarea').focus(), 100);
}

function closeBulkAddModal() {
  document.getElementById('bulkAddOverlay')?.classList.remove('open');
}

function parseBulkTaskLines(text) {
  if (!text) return [];
  return text.split(/\r?\n/)
    .filter(line => {
      const trimmed = line.trim();
      if (!trimmed) return false;
      if (trimmed.startsWith('#')) return false;
      // Skip markdown table separator rows like |---|---|
      if (/^[\s|:\-]+$/.test(trimmed)) return false;
      return true;
    })
    .map(line => {
      // Strip leading list markers: "- ", "* ", "• ", "1. ", "1) "
      let cleaned = line.replace(/^\s*([-*•]|\d+[.)])\s+/, '');
      let parts;
      const trimmedCleaned = cleaned.trim();
      if (trimmedCleaned.startsWith('|') && trimmedCleaned.endsWith('|') && trimmedCleaned.length > 2) {
        // Markdown table row
        parts = trimmedCleaned.slice(1, -1).split('|').map(p => p.trim());
      } else if (cleaned.includes('\t')) {
        parts = cleaned.split('\t').map(p => p.trim());
      } else {
        parts = [cleaned.trim()];
      }
      const name    = parts[0] || '';
      const hrsStr  = parts[1] || '';
      const priceStr = parts[2] || '';

      // Skip header rows like "Task | Hrs | Price" or "# | Task | Budget Hrs"
      if (/^(#|task|name|description)$/i.test(name) && (hrsStr || priceStr)) return null;

      return {
        name,
        budgetHours: parseFloat(hrsStr) || 0,
        fixedPrice: parseFloat((priceStr).replace(/[$,\s]/g,'')) || 0,
      };
    })
    .filter(t => t && t.name);
}

function updateBulkAddPreview() {
  const ta = document.getElementById('bulkAddTextarea');
  if (!ta) return;
  const tasks = parseBulkTaskLines(ta.value);
  const totalH = tasks.reduce((s,t) => s + t.budgetHours, 0);
  const totalP = tasks.reduce((s,t) => s + t.fixedPrice, 0);

  const cnt = document.getElementById('bapCount');
  const tot = document.getElementById('bapTotals');
  if (cnt) cnt.textContent = `${tasks.length} task${tasks.length!==1?'s':''} ready`;

  const parts = [];
  if (totalH > 0) parts.push(`${totalH.toFixed(0)}h`);
  if (totalP > 0) parts.push('$' + totalP.toLocaleString('en-US',{minimumFractionDigits:0,maximumFractionDigits:0}));
  if (tot) tot.textContent = parts.length > 0 ? parts.join(' · ') : '—';

  const btn = document.getElementById('bulkAddSaveBtn');
  if (btn) {
    btn.disabled = tasks.length === 0;
    btn.textContent = tasks.length === 0 ? 'Add Tasks' : `Add ${tasks.length} Task${tasks.length!==1?'s':''}`;
    btn.style.opacity = tasks.length === 0 ? '0.5' : '1';
    btn.style.cursor = tasks.length === 0 ? 'not-allowed' : 'pointer';
  }
}

async function saveBulkTasks() {
  const ta = document.getElementById('bulkAddTextarea');
  if (!ta) return;
  const parsedTasks = parseBulkTaskLines(ta.value);
  if (parsedTasks.length === 0) { toast('No tasks to add'); return; }

  const { projId, sectionId } = _bulkAddContext;
  if (!projId) { toast('⚠ No project context'); return; }

  const defaults = {
    salesCat:    document.getElementById('bulkSalesCat').value || '',
    assign:      document.getElementById('bulkAssignee').value || '',
    status:      document.getElementById('bulkStatus').value || 'new',
    revenueType: document.getElementById('bulkRevenueType').value || 'fixed',
  };
  const assignEmp = employees.find(e => e.initials === defaults.assign);

  const btn = document.getElementById('bulkAddSaveBtn');
  if (btn) { btn.disabled = true; btn.textContent = 'Saving…'; btn.style.cursor = 'wait'; }

  // ── Calculate insertion point ────────────────────────────────────────
  // Build flat ordered list of items in this project
  const allItems = [
    ...taskStore.filter(t => t.proj === projId).map(t => ({ type:'task',    id: t._id, num: t.taskNum||0, obj: t })),
    ...sectionStore.filter(s => s.projId === projId).map(s => ({ type:'section', id: s._id, num: s.taskNum||0, obj: s })),
  ].sort((a,b) => a.num - b.num);

  let insertAfterNum;
  if (sectionId) {
    const secItem = allItems.find(x => x.type === 'section' && x.id === sectionId);
    const secNum = secItem ? secItem.num : 0;
    const nextSec = allItems.find(x => x.type === 'section' && x.num > secNum);
    const boundary = nextSec ? nextSec.num : Infinity;
    const itemsInSection = allItems.filter(x => x.num > secNum && x.num < boundary);
    insertAfterNum = itemsInSection.length > 0
      ? itemsInSection[itemsInSection.length - 1].num
      : secNum;
  } else {
    insertAfterNum = allItems.length > 0 ? allItems[allItems.length - 1].num : 0;
  }

  // Shift items after insertion point by N
  const N = parsedTasks.length;
  const itemsToShift = allItems.filter(x => x.num > insertAfterNum);
  if (itemsToShift.length > 0) {
    itemsToShift.forEach(x => { x.obj.taskNum = x.num + N; });
    if (sb) {
      try {
        await Promise.all(itemsToShift.map(x =>
          x.type === 'task'
            ? sb.from('tasks').update({ task_num: x.obj.taskNum }).eq('id', x.id)
            : sb.from('task_sections').update({ task_num: x.obj.taskNum }).eq('id', x.id)
        ));
      } catch (e) { console.error('Bulk shift failed:', e); }
    }
  }
  if (window._projTaskNums) delete window._projTaskNums[projId];

  // ── Insert each task in order ────────────────────────────────────────
  const today = new Date().toISOString().split('T')[0];
  const _proj = projects.find(p => p.id === projId);
  let savedCount = 0;
  const noPriceTasks = [];

  for (let i = 0; i < parsedTasks.length; i++) {
    const pt = parsedTasks[i];
    const taskNum = insertAfterNum + 1 + i;

    const row = {
      name: pt.name,
      description: '',
      project_id: projId,
      assignee: defaults.assign || '',
      completed_date: null,
      due_date: null,
      status: defaults.status,
      priority: 'low',
      section: 'sprint',
      done: false,
      sales_category: defaults.salesCat || null,
      fixed_price: pt.fixedPrice || null,
      budget_hours: pt.budgetHours || null,
      revenue_type: defaults.revenueType,
      task_num: taskNum,
      section_id: sectionId || null,
      created_at: new Date().toISOString(),
    };

    const saved = await dbInsert('tasks', row);
    if (!saved) {
      toast(`⚠ Failed at row ${i+1}: "${pt.name}"`);
      break;
    }

    // Mark as locally inserted so realtime subscription skips it
    if (!window._localInsertIds) window._localInsertIds = new Set();
    window._localInsertIds.add(saved.id);
    setTimeout(() => window._localInsertIds?.delete(saved.id), 8000);

    taskStore.push({
      _id: saved.id,
      taskNum,
      name: pt.name,
      assign: defaults.assign || '',
      assignId: assignEmp ? assignEmp.id : '',
      due: '',
      due_raw: '',
      completedDate: '',
      salesCat: defaults.salesCat,
      fixedPrice: pt.fixedPrice,
      approved: false,
      budgetHours: pt.budgetHours,
      sectionId: sectionId || null,
      overdue: false,
      done: false,
      proj: projId,
      status: defaults.status,
      priority: 'low',
      section: 'sprint',
      createdAt: today,
      revenueType: defaults.revenueType,
    });

    if (typeof logActivity === 'function') {
      logActivity('tasks', saved.id, pt.name, 'Task Created (Bulk)' + (_proj ? ' on ' + _proj.name : ''));
    }
    if (!pt.fixedPrice && defaults.revenueType !== 'nocharge') {
      noPriceTasks.push({ id: saved.id, name: pt.name });
    }
    savedCount++;
  }

  // Notify Linda about no-price tasks (one chatter per task — matches existing pattern)
  for (const np of noPriceTasks) {
    notifyLindaNoPriceTask(np.id, np.name, projId);
  }

  if (typeof syncProjBilledRevenue === 'function') syncProjBilledRevenue(projId);

  closeBulkAddModal();
  if (savedCount === parsedTasks.length) {
    toast(`✓ Added ${savedCount} task${savedCount!==1?'s':''}`);
  } else if (savedCount > 0) {
    toast(`⚠ Added ${savedCount} of ${parsedTasks.length} task${parsedTasks.length!==1?'s':''}`);
  }

  // Re-render
  if (activeProjectId) {
    renderTasksPanel(activeProjectId);
    const subInfo = document.getElementById('sub-info');
    if (subInfo && subInfo.classList.contains('active') && typeof renderInfoTasks === 'function') {
      renderInfoTasks(activeProjectId, currentTaskFilter);
    }
    if (typeof renderProjSummary === 'function') renderProjSummary(activeProjectId);
  }
}

// Esc-to-close handler for the bulk add modal
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') {
    const ov = document.getElementById('bulkAddOverlay');
    if (ov && ov.classList.contains('open')) closeBulkAddModal();
  }
});


// ===== MOVE EXISTING TASKS INTO A SECTION =====
// ===== MOVE EXISTING TASKS INTO A SECTION =====
// Opens a modal listing every project task that ISN'T already in the target
// section. User checks the ones to move, clicks Apply. Each selected task
// gets section_id updated and its task_num reordered so it physically appears
// at the end of the section's region.

let _manageSecContext = { projId: null, sectionId: null };
let _manageSelectedIds = new Set();

function ensureManageSectionModal() {
  if (document.getElementById('manageSecOverlay')) return;

  if (!document.getElementById('manageSecStyles')) {
    const st = document.createElement('style');
    st.id = 'manageSecStyles';
    st.textContent = `
      .ms-overlay{
        position:fixed;inset:0;z-index:10000;
        background:rgba(0,0,0,0.55);
        display:flex;align-items:center;justify-content:center;
        opacity:0;pointer-events:none;
        transition:opacity 0.18s ease;
      }
      .ms-overlay.open{opacity:1;pointer-events:auto;}
      .ms-modal{
        width:600px;max-width:94vw;height:78vh;max-height:680px;
        background:var(--surface);
        border:1.5px solid var(--border);border-radius:12px;
        display:flex;flex-direction:column;
        box-shadow:0 18px 56px rgba(0,0,0,0.45);
        font-family:'DM Sans',sans-serif;
      }
      .ms-header{
        display:flex;align-items:center;justify-content:space-between;
        padding:14px 20px;border-bottom:1px solid var(--border);
      }
      .ms-title{font-size:15px;font-weight:700;color:var(--text);}
      .ms-close{
        background:none;border:none;color:var(--muted);
        font-size:18px;cursor:pointer;padding:2px 8px;border-radius:4px;
      }
      .ms-close:hover{background:var(--surface2);color:var(--text);}
      .ms-search{position:relative;margin:14px 20px 6px;}
      .ms-search input{
        width:100%;box-sizing:border-box;
        padding:9px 12px 9px 32px;
        font-size:13px;font-family:'DM Sans',sans-serif;
        border:1.5px solid var(--border);border-radius:8px;
        background:var(--bg);color:var(--text);outline:none;
      }
      .ms-search input:focus{border-color:var(--amber,#c07a1a);}
      .ms-search::before{
        content:"🔍";position:absolute;left:10px;top:50%;
        transform:translateY(-50%);font-size:12px;opacity:0.6;pointer-events:none;
      }
      .ms-actions-bar{
        display:flex;align-items:center;justify-content:space-between;
        padding:0 20px 8px;
        font-size:11.5px;color:var(--muted);
      }
      .ms-actions-bar button{
        background:none;border:none;color:var(--amber,#c07a1a);
        font-size:11.5px;font-weight:600;cursor:pointer;
        padding:2px 8px;border-radius:4px;
      }
      .ms-actions-bar button:hover{background:var(--surface2);}
      .ms-body{flex:1;overflow-y:auto;padding:0 20px 8px;}
      .ms-task-row{
        display:flex;align-items:center;gap:10px;
        padding:8px 10px;border-radius:6px;
        cursor:pointer;
        border:1px solid transparent;
        margin-bottom:2px;
      }
      .ms-task-row:hover{background:var(--surface2);}
      .ms-task-row.ms-checked{
        background:rgba(192,122,26,0.10);
        border-color:rgba(192,122,26,0.30);
      }
      .ms-task-row input[type="checkbox"]{
        width:16px;height:16px;cursor:pointer;flex-shrink:0;
        accent-color:var(--amber,#c07a1a);
      }
      .ms-task-num{
        font-family:'JetBrains Mono',monospace;font-size:10.5px;
        color:var(--muted);width:22px;flex-shrink:0;text-align:right;
      }
      .ms-task-name{
        flex:1;font-size:13px;color:var(--text);
        white-space:nowrap;overflow:hidden;text-overflow:ellipsis;
      }
      .ms-task-meta{
        font-size:10.5px;font-family:'JetBrains Mono',monospace;
        color:var(--muted);flex-shrink:0;
      }
      .ms-task-badge{
        font-size:10px;font-weight:600;letter-spacing:0.3px;
        padding:2px 8px;border-radius:4px;
        flex-shrink:0;max-width:140px;
        white-space:nowrap;overflow:hidden;text-overflow:ellipsis;
      }
      .ms-badge-unsec{background:rgba(120,120,130,0.14);color:var(--muted);}
      .ms-badge-other{background:rgba(91,156,246,0.14);color:#5b9cf6;}
      .ms-empty{
        padding:40px 20px;text-align:center;
        color:var(--muted);font-size:13px;line-height:1.6;
      }
      .ms-footer{
        display:flex;justify-content:space-between;align-items:center;gap:10px;
        padding:12px 20px;border-top:1px solid var(--border);
      }
      .ms-footer-info{font-size:12px;color:var(--muted);}
      .ms-footer-info b{color:var(--text);font-weight:700;}
      .ms-footer-actions{display:flex;gap:10px;}

      .itt-section-movein-btn{}
    `;
    document.head.appendChild(st);
  }

  const overlay = document.createElement('div');
  overlay.id = 'manageSecOverlay';
  overlay.className = 'ms-overlay';
  overlay.innerHTML = `
    <div class="ms-modal" onclick="event.stopPropagation()">
      <div class="ms-header">
        <div class="ms-title" id="manageSecTitle">Move Tasks Into Section</div>
        <button class="ms-close" onclick="closeManageSectionModal()">✕</button>
      </div>
      <div class="ms-search">
        <input id="manageSecSearch" type="text" placeholder="Filter tasks by name…" oninput="filterManageList()">
      </div>
      <div class="ms-actions-bar">
        <span id="manageSecAvail">0 tasks available</span>
        <div>
          <button onclick="manageSelectAllVisible()">Select all visible</button>
          <button onclick="manageDeselectAll()">Clear</button>
        </div>
      </div>
      <div class="ms-body" id="manageSecBody"></div>
      <div class="ms-footer">
        <div class="ms-footer-info" id="manageSecCount"><b>0</b> selected</div>
        <div class="ms-footer-actions">
          <button class="btn btn-ghost" style="border:1px solid var(--border)" onclick="closeManageSectionModal()">Cancel</button>
          <button class="btn btn-primary" id="manageSecSaveBtn" onclick="saveManageSection()">Move Tasks</button>
        </div>
      </div>
    </div>
  `;
  overlay.addEventListener('click', e => { if (e.target === overlay) closeManageSectionModal(); });
  document.body.appendChild(overlay);
}

function openManageSectionTasksModal(sectionId, projId) {
  if (typeof can === 'function' && !can('edit_tasks')) { toast('Permission denied'); return; }

  const section = sectionStore.find(s => s._id === sectionId);
  if (!section) { toast('Section not found'); return; }

  ensureManageSectionModal();

  _manageSecContext = { projId, sectionId };
  _manageSelectedIds = new Set();

  document.getElementById('manageSecTitle').textContent = `Move Tasks → ${section.name}`;

  // Get all tasks in this project that aren't already in this section
  const projSections = sectionStore.filter(s => s.projId === projId);
  const sectionNameMap = {};
  projSections.forEach(s => sectionNameMap[s._id] = s.name);

  const availableTasks = taskStore
    .filter(t => t.proj === projId && t.sectionId !== sectionId)
    .sort((a,b) => {
      // Unsectioned first, then by section, then by taskNum
      const aSec = a.sectionId || '';
      const bSec = b.sectionId || '';
      if (aSec === bSec) return (a.taskNum||0) - (b.taskNum||0);
      if (!aSec) return -1;
      if (!bSec) return 1;
      return (sectionNameMap[aSec]||'').localeCompare(sectionNameMap[bSec]||'');
    });

  const body = document.getElementById('manageSecBody');
  if (availableTasks.length === 0) {
    body.innerHTML = `<div class="ms-empty">No other tasks in this project.<br>All existing tasks are already in <b>${section.name}</b>, or there are no other tasks yet.</div>`;
  } else {
    body.innerHTML = availableTasks.map(t => {
      const priceStr  = t.fixedPrice  ? '$' + t.fixedPrice.toLocaleString('en-US', {minimumFractionDigits:0, maximumFractionDigits:0}) : '';
      const budgetStr = t.budgetHours ? `${t.budgetHours}h` : '';
      const meta = [budgetStr, priceStr].filter(Boolean).join(' · ');
      const badge = t.sectionId
        ? `<span class="ms-task-badge ms-badge-other" title="Currently in section">${(sectionNameMap[t.sectionId] || 'unknown').replace(/[<>]/g,'')}</span>`
        : `<span class="ms-task-badge ms-badge-unsec">no section</span>`;
      const taskNameLower = (t.name||'').toLowerCase().replace(/"/g,'&quot;');
      const safeName = (t.name||'').replace(/</g,'&lt;').replace(/>/g,'&gt;');
      return `
        <label class="ms-task-row" data-task-id="${t._id}" data-task-name="${taskNameLower}">
          <input type="checkbox" class="ms-task-cb" data-task-id="${t._id}" onchange="toggleManageTask('${t._id}', this)">
          <span class="ms-task-num">${t.taskNum||''}</span>
          <span class="ms-task-name">${safeName}</span>
          ${meta ? `<span class="ms-task-meta">${meta}</span>` : ''}
          ${badge}
        </label>
      `;
    }).join('');
  }

  document.getElementById('manageSecAvail').textContent =
    `${availableTasks.length} task${availableTasks.length!==1?'s':''} available`;
  document.getElementById('manageSecSearch').value = '';
  updateManageSelectionInfo();

  document.getElementById('manageSecOverlay').classList.add('open');
  setTimeout(() => document.getElementById('manageSecSearch').focus(), 100);
}

function closeManageSectionModal() {
  document.getElementById('manageSecOverlay')?.classList.remove('open');
}

function toggleManageTask(taskId, cb) {
  const row = document.querySelector(`.ms-task-row[data-task-id="${taskId}"]`);
  if (cb.checked) {
    _manageSelectedIds.add(taskId);
    if (row) row.classList.add('ms-checked');
  } else {
    _manageSelectedIds.delete(taskId);
    if (row) row.classList.remove('ms-checked');
  }
  updateManageSelectionInfo();
}

function manageSelectAllVisible() {
  document.querySelectorAll('.ms-task-row').forEach(row => {
    if (row.style.display === 'none') return;
    const cb = row.querySelector('input[type="checkbox"]');
    const id = row.dataset.taskId;
    if (cb && !cb.checked) {
      cb.checked = true;
      _manageSelectedIds.add(id);
      row.classList.add('ms-checked');
    }
  });
  updateManageSelectionInfo();
}

function manageDeselectAll() {
  document.querySelectorAll('.ms-task-row input[type="checkbox"]').forEach(cb => {
    cb.checked = false;
    cb.closest('.ms-task-row')?.classList.remove('ms-checked');
  });
  _manageSelectedIds.clear();
  updateManageSelectionInfo();
}

function filterManageList() {
  const q = (document.getElementById('manageSecSearch').value || '').trim().toLowerCase();
  document.querySelectorAll('.ms-task-row').forEach(row => {
    const name = row.dataset.taskName || '';
    row.style.display = (!q || name.includes(q)) ? '' : 'none';
  });
}

function updateManageSelectionInfo() {
  const n = _manageSelectedIds.size;
  const cntEl = document.getElementById('manageSecCount');
  if (cntEl) cntEl.innerHTML = `<b>${n}</b> selected`;
  const btn = document.getElementById('manageSecSaveBtn');
  if (btn) {
    btn.disabled = n === 0;
    btn.textContent = n === 0 ? 'Move Tasks' : `Move ${n} Task${n!==1?'s':''}`;
    btn.style.opacity = n === 0 ? '0.5' : '1';
    btn.style.cursor = n === 0 ? 'not-allowed' : 'pointer';
  }
}

async function saveManageSection() {
  const { projId, sectionId } = _manageSecContext;
  if (!projId || !sectionId) return;
  if (_manageSelectedIds.size === 0) { toast('Select tasks to move'); return; }

  const selectedIds = [..._manageSelectedIds];
  const btn = document.getElementById('manageSecSaveBtn');
  if (btn) { btn.disabled = true; btn.textContent = 'Moving…'; btn.style.cursor = 'wait'; }

  // ── Build new ordering ──────────────────────────────────────────────
  // Get all items in project sorted by current taskNum
  const allItems = [
    ...taskStore.filter(t => t.proj === projId).map(t => ({ type:'task',    id: t._id, obj: t, num: t.taskNum||0 })),
    ...sectionStore.filter(s => s.projId === projId).map(s => ({ type:'section', id: s._id, obj: s, num: s.taskNum||0 })),
  ].sort((a,b) => a.num - b.num);

  // Locate the target section and the next section header after it
  const secIdx = allItems.findIndex(x => x.type === 'section' && x.id === sectionId);
  if (secIdx < 0) { toast('Section not found'); return; }
  const nextSecIdxOriginal = allItems.findIndex((x,i) => i > secIdx && x.type === 'section');
  const nextSecId = nextSecIdxOriginal >= 0 ? allItems[nextSecIdxOriginal].id : null;

  // Pull moved items out of the original ordering
  const selSet = new Set(selectedIds);
  const movedItems = [];
  const remaining = [];
  allItems.forEach(x => {
    if (x.type === 'task' && selSet.has(x.id)) movedItems.push(x);
    else remaining.push(x);
  });

  // Insert moved items just before the next section in `remaining`
  // (or at the very end of `remaining` if there's no next section)
  let insertAt;
  if (nextSecId) {
    insertAt = remaining.findIndex(x => x.type === 'section' && x.id === nextSecId);
    if (insertAt < 0) insertAt = remaining.length;
  } else {
    insertAt = remaining.length;
  }

  const newOrder = [
    ...remaining.slice(0, insertAt),
    ...movedItems,
    ...remaining.slice(insertAt),
  ];

  // Reassign taskNum 1..N for everything (track which actually changed)
  const taskUpdates = []; // {id, task_num, section_id?}
  const sectionUpdates = []; // {id, task_num}
  newOrder.forEach((x, i) => {
    const newNum = i + 1;
    const oldNum = x.obj.taskNum || 0;
    if (x.type === 'task') {
      const isMoved = selSet.has(x.id);
      if (newNum !== oldNum || isMoved) {
        x.obj.taskNum = newNum;
        if (isMoved) x.obj.sectionId = sectionId;
        const update = { id: x.id, task_num: newNum };
        if (isMoved) update.section_id = sectionId;
        taskUpdates.push(update);
      }
    } else {
      if (newNum !== oldNum) {
        x.obj.taskNum = newNum;
        sectionUpdates.push({ id: x.id, task_num: newNum });
      }
    }
  });

  // Persist to Supabase
  if (sb) {
    try {
      const updates = [
        ...taskUpdates.map(u => {
          const patch = { task_num: u.task_num };
          if ('section_id' in u) patch.section_id = u.section_id;
          return sb.from('tasks').update(patch).eq('id', u.id);
        }),
        ...sectionUpdates.map(u => sb.from('task_sections').update({ task_num: u.task_num }).eq('id', u.id)),
      ];
      const results = await Promise.all(updates);
      const failed = results.filter(r => r && r.error);
      if (failed.length > 0) {
        console.error('Move-in errors:', failed);
        toast(`⚠ ${failed.length} update${failed.length!==1?'s':''} failed — refresh to verify`);
      }
    } catch (e) {
      console.error('Bulk move failed:', e);
      toast('⚠ Move failed — please refresh');
      if (btn) { btn.disabled = false; btn.textContent = 'Move Tasks'; btn.style.cursor = 'pointer'; }
      return;
    }
  }

  // Activity log
  const _proj = projects.find(p => p.id === projId);
  const _sec  = sectionStore.find(s => s._id === sectionId);
  if (typeof logActivity === 'function') {
    logActivity('tasks', sectionId, _sec?.name || 'section',
      `Moved ${selectedIds.length} task${selectedIds.length!==1?'s':''} into "${_sec?.name||''}"` + (_proj ? ' on ' + _proj.name : ''));
  }

  // Invalidate any cached task num maps
  if (window._projTaskNums) delete window._projTaskNums[projId];

  closeManageSectionModal();
  toast(`✓ Moved ${selectedIds.length} task${selectedIds.length!==1?'s':''} into ${_sec?.name||'section'}`);

  if (activeProjectId) {
    renderTasksPanel(activeProjectId);
    const subInfo = document.getElementById('sub-info');
    if (subInfo && subInfo.classList.contains('active') && typeof renderInfoTasks === 'function') {
      renderInfoTasks(activeProjectId, currentTaskFilter);
    }
    if (typeof renderProjSummary === 'function') renderProjSummary(activeProjectId);
  }
}

// Esc-to-close handler for the move-in modal
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') {
    const ov = document.getElementById('manageSecOverlay');
    if (ov && ov.classList.contains('open')) closeManageSectionModal();
  }
});


// ===== MULTI-SELECT ROWS → ADD TO SECTION =====
// ===== MULTI-SELECT ROWS → ADD TO SECTION =====
// Lets the user toggle a checkbox mode directly on the main task table,
// check off several tasks, then drop them into an existing section — or
// a brand-new one typed on the spot — in a single action. This is the
// fast path for what previously took: create section → open each task's
// pencil icon → pick the section, one row at a time.

let _taskSelectMode = false;
let _selectedTaskIds = new Set();
let _taskSelectProjId = null; // guards against stale selections surviving a project switch

function toggleTaskSelectMode(projId) {
  if (typeof can === 'function' && !can('edit_tasks')) { toast('Permission denied'); return; }
  _taskSelectMode = !_taskSelectMode;
  _selectedTaskIds.clear();
  _taskSelectProjId = _taskSelectMode ? projId : null;
  renderTasksPanel(projId);
}

function toggleTaskRowSelect(taskId, checked, projId) {
  if (checked) _selectedTaskIds.add(taskId);
  else _selectedTaskIds.delete(taskId);
  renderTasksPanel(projId);
}

function clearTaskSelection(projId) {
  _selectedTaskIds.clear();
  renderTasksPanel(projId);
}

// ── Quick section picker: pick an existing section or type a new one ──────
let _quickSecContext = { projId: null };

function ensureQuickSectionModal() {
  if (document.getElementById('quickSecOverlay')) return;

  if (!document.getElementById('quickSecStyles')) {
    const st = document.createElement('style');
    st.id = 'quickSecStyles';
    st.textContent = `
      .qs-overlay{
        position:fixed;inset:0;z-index:10100;
        background:rgba(0,0,0,0.55);
        display:flex;align-items:center;justify-content:center;
        opacity:0;pointer-events:none;
        transition:opacity 0.18s ease;
      }
      .qs-overlay.open{opacity:1;pointer-events:auto;}
      .qs-modal{
        width:420px;max-width:92vw;max-height:80vh;
        background:var(--surface);
        border:1.5px solid var(--border);border-radius:12px;
        display:flex;flex-direction:column;
        box-shadow:0 18px 56px rgba(0,0,0,0.45);
        font-family:'DM Sans',sans-serif;
      }
      .qs-header{
        display:flex;align-items:center;justify-content:space-between;
        padding:14px 20px;border-bottom:1px solid var(--border);
      }
      .qs-title{font-size:15px;font-weight:700;color:var(--text);}
      .qs-close{
        background:none;border:none;color:var(--muted);
        font-size:18px;cursor:pointer;padding:2px 8px;border-radius:4px;
      }
      .qs-close:hover{background:var(--surface2);color:var(--text);}
      .qs-body{padding:14px 20px;flex:1;overflow-y:auto;}
      .qs-option{
        display:flex;align-items:center;gap:10px;
        padding:9px 10px;border-radius:7px;
        cursor:pointer;border:1px solid transparent;
        margin-bottom:4px;
      }
      .qs-option:hover{background:var(--surface2);}
      .qs-option.qs-checked{
        background:rgba(192,122,26,0.10);
        border-color:rgba(192,122,26,0.30);
      }
      .qs-option input[type="radio"]{
        width:15px;height:15px;cursor:pointer;flex-shrink:0;
        accent-color:var(--amber,#c07a1a);
      }
      .qs-option-name{font-size:13.5px;color:var(--text);flex:1;}
      .qs-new-row{
        display:flex;flex-direction:column;gap:8px;
        padding:9px 10px;border-radius:7px;
        border:1px dashed var(--border);
        margin-top:6px;
      }
      .qs-new-row.qs-checked{border-color:rgba(192,122,26,0.45);background:rgba(192,122,26,0.06);}
      .qs-new-toprow{display:flex;align-items:center;gap:10px;}
      .qs-new-input{
        width:100%;box-sizing:border-box;
        padding:7px 10px;
        font-size:13px;font-family:'DM Sans',sans-serif;
        border:1.5px solid var(--border);border-radius:6px;
        background:var(--bg);color:var(--text);outline:none;
        display:none;
      }
      .qs-new-input.show{display:block;}
      .qs-new-input:focus{border-color:var(--amber,#c07a1a);}
      .qs-empty{padding:20px 10px;text-align:center;color:var(--muted);font-size:12.5px;}
      .qs-footer{
        display:flex;justify-content:flex-end;gap:10px;
        padding:12px 20px;border-top:1px solid var(--border);
      }
    `;
    document.head.appendChild(st);
  }

  const overlay = document.createElement('div');
  overlay.id = 'quickSecOverlay';
  overlay.className = 'qs-overlay';
  overlay.innerHTML = `
    <div class="qs-modal" onclick="event.stopPropagation()">
      <div class="qs-header">
        <div class="qs-title" id="quickSecTitle">Add to Section</div>
        <button class="qs-close" onclick="closeQuickSectionPicker()">✕</button>
      </div>
      <div class="qs-body" id="quickSecBody"></div>
      <div class="qs-footer">
        <button class="btn btn-ghost" style="border:1px solid var(--border)" onclick="closeQuickSectionPicker()">Cancel</button>
        <button class="btn btn-primary" id="quickSecApplyBtn" onclick="applyQuickSectionPick()">Add Tasks</button>
      </div>
    </div>
  `;
  overlay.addEventListener('click', e => { if (e.target === overlay) closeQuickSectionPicker(); });
  document.body.appendChild(overlay);
}

function openQuickSectionPicker(projId) {
  if (_selectedTaskIds.size === 0) { toast('Select at least one task first'); return; }
  ensureQuickSectionModal();
  _quickSecContext = { projId };

  const sections = sectionStore.filter(s => s.projId === projId)
    .sort((a,b) => (a.taskNum||0) - (b.taskNum||0));

  document.getElementById('quickSecTitle').textContent =
    `Add ${_selectedTaskIds.size} Task${_selectedTaskIds.size!==1?'s':''} to Section`;

  const existingHtml = sections.map((s,i) => `
    <label class="qs-option" data-qs-row="${s._id}">
      <input type="radio" name="qsSectionChoice" value="${s._id}" ${i===0?'checked':''} onchange="updateQuickSecSelection()">
      <span class="qs-option-name">${s.name}</span>
    </label>
  `).join('');

  const body = document.getElementById('quickSecBody');
  body.innerHTML = `
    ${sections.length === 0 ? `<div class="qs-empty">No sections yet on this project — create one below.</div>` : existingHtml}
    <div class="qs-new-row" data-qs-row="__new__">
      <label class="qs-new-toprow">
        <input type="radio" name="qsSectionChoice" value="__new__" ${sections.length===0?'checked':''} onchange="updateQuickSecSelection()">
        <span class="qs-option-name">+ New section</span>
      </label>
      <input type="text" id="qsNewSectionName" class="qs-new-input ${sections.length===0?'show':''}" placeholder="Section name" maxlength="80" onkeydown="if(event.key==='Enter'){event.preventDefault();applyQuickSectionPick();}">
    </div>
  `;

  updateQuickSecSelection();
  document.getElementById('quickSecOverlay').classList.add('open');
  setTimeout(() => {
    const checked = document.querySelector('input[name="qsSectionChoice"]:checked');
    if (checked && checked.value === '__new__') document.getElementById('qsNewSectionName')?.focus();
  }, 100);
}

function updateQuickSecSelection() {
  const checked = document.querySelector('input[name="qsSectionChoice"]:checked');
  document.querySelectorAll('.qs-option, .qs-new-row').forEach(row => row.classList.remove('qs-checked'));
  if (checked) {
    document.querySelector(`[data-qs-row="${checked.value}"]`)?.classList.add('qs-checked');
  }
  const newInput = document.getElementById('qsNewSectionName');
  if (newInput) {
    if (checked && checked.value === '__new__') {
      newInput.classList.add('show');
      newInput.focus();
    } else {
      newInput.classList.remove('show');
    }
  }
}

function closeQuickSectionPicker() {
  document.getElementById('quickSecOverlay')?.classList.remove('open');
}

async function applyQuickSectionPick() {
  const { projId } = _quickSecContext;
  if (!projId) return;
  if (_selectedTaskIds.size === 0) { toast('Select at least one task first'); return; }

  const checked = document.querySelector('input[name="qsSectionChoice"]:checked');
  if (!checked) { toast('Pick a section'); return; }

  const btn = document.getElementById('quickSecApplyBtn');
  if (btn) { btn.disabled = true; btn.textContent = 'Adding…'; btn.style.cursor = 'wait'; }

  // Everything below is wrapped so the button can NEVER get stuck on
  // "Adding…" — any thrown/rejected error (network hiccup, RLS denial,
  // Supabase client throwing instead of returning {error}, etc.) is caught
  // here and the button is always restored in `finally`.
  try {
    let sectionId = checked.value;

    // Create a brand-new section on the fly if that's what was chosen
    if (sectionId === '__new__') {
      const name = (document.getElementById('qsNewSectionName')?.value || '').trim();
      if (!name) {
        toast('Enter a section name');
        document.getElementById('qsNewSectionName')?.focus();
        return;
      }
      const maxNum = Math.max(0,
        ...taskStore.filter(t=>t.proj===projId).map(t=>t.taskNum||0),
        ...sectionStore.filter(s=>s.projId===projId).map(s=>s.taskNum||0)
      ) + 1;
      let newId = 'local-' + Date.now();
      if (sb) {
        const { data, error } = await sb.from('task_sections')
          .insert({ project_id: projId, name, task_num: maxNum, collapsed: false })
          .select().single();
        if (error) { console.error('Create section failed:', error); toast('⚠ Could not create section: ' + (error.message || 'unknown error')); return; }
        if (data) newId = data.id;
      }
      sectionStore.push({ _id: newId, projId, name, taskNum: maxNum, collapsed: false });
      sectionId = newId;
    }

    await assignSelectedTasksToSection(projId, sectionId);

    closeQuickSectionPicker();
    _taskSelectMode = false;
    _selectedTaskIds.clear();

    if (activeProjectId) {
      renderTasksPanel(activeProjectId);
      const subInfo = document.getElementById('sub-info');
      if (subInfo && subInfo.classList.contains('active') && typeof renderInfoTasks === 'function') {
        renderInfoTasks(activeProjectId, currentTaskFilter);
      }
      if (typeof renderProjSummary === 'function') renderProjSummary(activeProjectId);
    }
  } catch (e) {
    console.error('Add to section failed:', e);
    toast('⚠ Something went wrong adding tasks to the section — check the console and try again');
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = 'Add Tasks'; btn.style.cursor = 'pointer'; }
  }
}

// Moves every currently-selected task into `sectionId`, reordering task_num so
// they land at the end of that section's region. Mirrors saveManageSection's
// reordering algorithm — kept as a separate function so the existing "Move In"
// modal on each section header is untouched.
async function assignSelectedTasksToSection(projId, sectionId) {
  const selectedIds = [..._selectedTaskIds].filter(id => {
    const t = taskStore.find(x => x._id === id);
    return t && t.sectionId !== sectionId; // skip tasks already in the target section
  });
  if (selectedIds.length === 0) {
    toast('Selected tasks are already in that section');
    return;
  }

  const allItems = [
    ...taskStore.filter(t => t.proj === projId).map(t => ({ type:'task',    id: t._id, obj: t, num: t.taskNum||0 })),
    ...sectionStore.filter(s => s.projId === projId).map(s => ({ type:'section', id: s._id, obj: s, num: s.taskNum||0 })),
  ].sort((a,b) => a.num - b.num);

  const secIdx = allItems.findIndex(x => x.type === 'section' && x.id === sectionId);
  if (secIdx < 0) { toast('Section not found'); return; }
  const nextSecIdxOriginal = allItems.findIndex((x,i) => i > secIdx && x.type === 'section');
  const nextSecId = nextSecIdxOriginal >= 0 ? allItems[nextSecIdxOriginal].id : null;

  const selSet = new Set(selectedIds);
  const movedItems = [];
  const remaining = [];
  allItems.forEach(x => {
    if (x.type === 'task' && selSet.has(x.id)) movedItems.push(x);
    else remaining.push(x);
  });

  let insertAt;
  if (nextSecId) {
    insertAt = remaining.findIndex(x => x.type === 'section' && x.id === nextSecId);
    if (insertAt < 0) insertAt = remaining.length;
  } else {
    insertAt = remaining.length;
  }

  const newOrder = [
    ...remaining.slice(0, insertAt),
    ...movedItems,
    ...remaining.slice(insertAt),
  ];

  const taskUpdates = [];
  const sectionUpdates = [];
  newOrder.forEach((x, i) => {
    const newNum = i + 1;
    const oldNum = x.obj.taskNum || 0;
    if (x.type === 'task') {
      const isMoved = selSet.has(x.id);
      if (newNum !== oldNum || isMoved) {
        x.obj.taskNum = newNum;
        if (isMoved) x.obj.sectionId = sectionId;
        const update = { id: x.id, task_num: newNum };
        if (isMoved) update.section_id = sectionId;
        taskUpdates.push(update);
      }
    } else {
      if (newNum !== oldNum) {
        x.obj.taskNum = newNum;
        sectionUpdates.push({ id: x.id, task_num: newNum });
      }
    }
  });

  if (sb) {
    try {
      const updates = [
        ...taskUpdates.map(u => {
          const patch = { task_num: u.task_num };
          if ('section_id' in u) patch.section_id = u.section_id;
          return sb.from('tasks').update(patch).eq('id', u.id);
        }),
        ...sectionUpdates.map(u => sb.from('task_sections').update({ task_num: u.task_num }).eq('id', u.id)),
      ];
      const results = await Promise.all(updates);
      const failed = results.filter(r => r && r.error);
      if (failed.length > 0) {
        console.error('Quick-add-to-section errors:', failed);
        toast(`⚠ ${failed.length} update${failed.length!==1?'s':''} failed — refresh to verify`);
      }
    } catch (e) {
      console.error('Quick-add-to-section failed:', e);
      toast('⚠ Move failed — please refresh');
      return;
    }
  }

  const _proj = projects.find(p => p.id === projId);
  const _sec  = sectionStore.find(s => s._id === sectionId);
  if (typeof logActivity === 'function') {
    logActivity('tasks', sectionId, _sec?.name || 'section',
      `Added ${selectedIds.length} task${selectedIds.length!==1?'s':''} to "${_sec?.name||''}"` + (_proj ? ' on ' + _proj.name : ''));
  }

  if (window._projTaskNums) delete window._projTaskNums[projId];

  toast(`✓ Added ${selectedIds.length} task${selectedIds.length!==1?'s':''} to ${_sec?.name||'section'}`);
}

// Esc-to-close handler for the quick section picker
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') {
    const ov = document.getElementById('quickSecOverlay');
    if (ov && ov.classList.contains('open')) closeQuickSectionPicker();
  }
});


// ===== TASK CHECKLISTS =====
// ===== TASK CHECKLISTS =====
// Lightweight steps inside a task. Deliberately NOT subtasks: a checklist item
// has no price, no budget hours, no assignee, no due date, and no time can be
// logged against it. The task stays the billing and costing unit.
//
// Nothing outside this block and the edit modal reads task_checklist, which is
// why getHoursForTask, syncProjBilledRevenue, billed_revenue_*, task_cost,
// timesheets, scheduler, My Tasks, reports, search and the job pack are all
// untouched. If an item ever needs its own price or its own hours, it isn't a
// checklist any more — it's a subtask, and this design no longer applies.
//
// The expansion panel is rendered as a SIBLING of .itt-row, never a child.
// That is what keeps it out of taskDrop()'s allItems renumbering and out of
// reach of closest('.itt-row') during a drag.

let checklistStore = [];        // [{_id, taskId, name, done, sortOrder}]
const _clExpanded = new Set();  // taskIds whose panel is open in the task table

function clItems(taskId) {
  return checklistStore
    .filter(c => c.taskId === taskId)
    .sort((a, b) => (a.sortOrder || 0) - (b.sortOrder || 0));
}

function clCounts(taskId) {
  const items = clItems(taskId);
  return { done: items.filter(i => i.done).length, total: items.length };
}

function _clEsc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// Re-render the tasks panel for whichever project this task belongs to.
// focusAdd re-focuses that task's "add item" input after the rebuild, so
// typing several items in a row feels continuous.
function _clRerender(taskId, focusAdd) {
  const t = taskStore.find(x => x._id === taskId);
  const projId = (t && t.proj) || activeProjectId;
  if (projId && typeof renderTasksPanel === 'function') renderTasksPanel(projId);
  if (focusAdd) {
    setTimeout(() => {
      const el = document.querySelector('.cl-add-input[data-task="' + taskId + '"]');
      if (el) el.focus();
    }, 0);
  }
}

// ── HTML builders, called from renderTasksPanel ────────────────────────────

// Sits in the Task name cell, next to where the NC badge already goes.
function clBadgeHtml(taskId) {
  const canEdit = (typeof can === 'function') ? can('edit_tasks') : true;
  const c = clCounts(taskId);

  if (c.total === 0) {
    if (!canEdit) return '';
    return `<button class="cl-hint" title="Start a checklist"
      onclick="clStart('${taskId}');event.stopPropagation()">+ &#9745;</button>`;
  }

  const open = _clExpanded.has(taskId);
  const allDone = c.done === c.total;
  return `<button class="cl-badge${open ? ' open' : ''}${allDone ? ' all-done' : ''}"
    title="${open ? 'Hide checklist' : 'Show checklist'}"
    onclick="clToggle('${taskId}');event.stopPropagation()"
    ><span class="cl-chev">&#9654;</span>&#9745; ${c.done}/${c.total}</button>`;
}

// Emitted immediately AFTER the closing </div> of .itt-row — a sibling row in
// the .itt-table grid, which is a single-column grid, so it just becomes the
// next row. It never participates in the 17-column .itt-row grid.
function clPanelHtml(taskId) {
  if (!_clExpanded.has(taskId)) return '';
  const canEdit = (typeof can === 'function') ? can('edit_tasks') : true;
  const items = clItems(taskId);

  const rows = items.map(i => `
    <div class="cl-item${i.done ? ' done' : ''}">
      <button class="cl-check${i.done ? ' done' : ''}"
        title="${i.done ? 'Uncheck' : 'Check off'}"
        onclick="clToggleItem('${i._id}');event.stopPropagation()">&#10003;</button>
      <span class="cl-text">${_clEsc(i.name)}</span>
      ${canEdit ? `<button class="cl-del" title="Delete item"
        onclick="clDeleteItem('${i._id}');event.stopPropagation()">&#10005;</button>` : ''}
    </div>`).join('');

  const empty = items.length === 0
    ? '<div class="cl-empty">No items yet &mdash; add the first step below.</div>'
    : '';

  const add = canEdit ? `
    <div class="cl-add">
      <span class="cl-plus">+</span>
      <input type="text" class="cl-add-input" data-task="${taskId}"
        placeholder="add item" maxlength="200" autocomplete="off"
        onclick="event.stopPropagation()"
        onkeydown="if(event.key==='Enter'){event.preventDefault();clAddItem('${taskId}',this);}else if(event.key==='Escape'){this.value='';this.blur();}">
    </div>` : '';

  return `<div class="cl-panel" onclick="event.stopPropagation()">${empty}${rows}${add}</div>`;
}

// ── Mutations from the task table (each saves immediately) ─────────────────

function clToggle(taskId) {
  if (_clExpanded.has(taskId)) _clExpanded.delete(taskId);
  else _clExpanded.add(taskId);
  _clRerender(taskId);
}

function clStart(taskId) {
  if (typeof can === 'function' && !can('edit_tasks')) { toast('Permission denied'); return; }
  _clExpanded.add(taskId);
  _clRerender(taskId, true);
}

async function clAddItem(taskId, inputEl) {
  if (typeof can === 'function' && !can('edit_tasks')) { toast('Permission denied'); return; }
  const name = (inputEl.value || '').trim();
  if (!name) return;
  inputEl.value = '';

  const sort = Math.max(0, ...clItems(taskId).map(i => i.sortOrder || 0)) + 1;
  let newId = 'local-' + Date.now();

  if (sb) {
    const { data, error } = await sb.from('task_checklist')
      .insert({ task_id: taskId, name, done: false, sort_order: sort })
      .select().single();
    if (error) { console.error('checklist insert', error); toast('⚠ Could not add item'); return; }
    newId = data.id;
  }

  checklistStore.push({ _id: newId, taskId, name, done: false, sortOrder: sort });
  _clRerender(taskId, true);
}

// Deliberately NOT gated on edit_tasks — a tech running the test needs to tick
// off steps. Change this line if you'd rather it match the other inline edits.
async function clToggleItem(itemId) {
  const item = checklistStore.find(c => c._id === itemId);
  if (!item) return;

  const next = !item.done;
  item.done = next;

  if (sb && !String(itemId).startsWith('local-')) {
    const { error } = await sb.from('task_checklist')
      .update({ done: next, completed_at: next ? new Date().toISOString() : null })
      .eq('id', itemId);
    if (error) { item.done = !next; console.error('checklist update', error); toast('⚠ Could not save'); return; }
  }

  _clRerender(item.taskId);

  // A nudge, not an automatic status change — status still only moves when a
  // person moves it, so guardStatusChange and the billing rules stay in charge.
  const c = clCounts(item.taskId);
  if (next && c.total > 0 && c.done === c.total) {
    toast('✓ All ' + c.total + ' checklist items done — ready to mark complete?');
  }
}

async function clDeleteItem(itemId) {
  if (typeof can === 'function' && !can('edit_tasks')) { toast('Permission denied'); return; }
  const item = checklistStore.find(c => c._id === itemId);
  if (!item) return;
  const taskId = item.taskId;

  if (sb && !String(itemId).startsWith('local-')) {
    const { error } = await sb.from('task_checklist').delete().eq('id', itemId);
    if (error) { console.error('checklist delete', error); toast('⚠ Could not delete item'); return; }
  }

  checklistStore = checklistStore.filter(c => c._id !== itemId);
  _clRerender(taskId);
}

// ── Edit-modal working copy ────────────────────────────────────────────────
// The modal has Cancel, so its edits are held in a working copy and only
// written on Save Changes. Cancel throws them away.

let _etChecklist = [];          // working copy while the modal is open
let _etChecklistDeleted = [];   // ids removed during this editing session

function clOpenModalChecklist(taskId) {
  _etChecklist = clItems(taskId).map(i => ({ ...i }));
  _etChecklistDeleted = [];
  const addEl = document.getElementById('etChecklistAdd');
  if (addEl) addEl.value = '';
  clRenderModalList();
}

function clRenderModalList() {
  const body = document.getElementById('etChecklistBody');
  const cnt  = document.getElementById('etChecklistCount');
  if (!body) return;

  const done = _etChecklist.filter(i => i.done).length;
  if (cnt) {
    cnt.textContent = done + ' / ' + _etChecklist.length;
    cnt.classList.toggle('all-done', _etChecklist.length > 0 && done === _etChecklist.length);
  }

  body.innerHTML = _etChecklist.length === 0
    ? '<div class="cl-empty">No items yet &mdash; add the first step below.</div>'
    : _etChecklist.map((i, idx) => `
      <div class="cl-item${i.done ? ' done' : ''}">
        <button type="button" class="cl-check${i.done ? ' done' : ''}"
          title="${i.done ? 'Uncheck' : 'Check off'}"
          onclick="clModalToggle(${idx})">&#10003;</button>
        <span class="cl-text">${_clEsc(i.name)}</span>
        <button type="button" class="cl-del" title="Remove item"
          onclick="clModalDelete(${idx})">&#10005;</button>
      </div>`).join('');
}

function clModalToggle(idx) {
  if (!_etChecklist[idx]) return;
  _etChecklist[idx].done = !_etChecklist[idx].done;
  clRenderModalList();
}

function clModalDelete(idx) {
  const item = _etChecklist[idx];
  if (!item) return;
  if (item._id && !String(item._id).startsWith('new-')) _etChecklistDeleted.push(item._id);
  _etChecklist.splice(idx, 1);
  clRenderModalList();
}

function clModalAdd(inputEl) {
  const name = (inputEl.value || '').trim();
  if (!name) return;
  const sort = Math.max(0, ..._etChecklist.map(i => i.sortOrder || 0)) + 1;
  _etChecklist.push({
    _id: 'new-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7),
    taskId: editingTaskId, name, done: false, sortOrder: sort,
  });
  inputEl.value = '';
  clRenderModalList();
  inputEl.focus();
}

// Called from saveEditTask(), BEFORE closeEditTaskModal() nulls editingTaskId.
async function clSaveModalChanges(taskId) {
  if (!taskId) return;
  const origById = new Map(clItems(taskId).map(i => [i._id, i]));

  for (const delId of _etChecklistDeleted) {
    if (sb) {
      const { error } = await sb.from('task_checklist').delete().eq('id', delId);
      if (error) { console.error('checklist delete', error); continue; }
    }
    checklistStore = checklistStore.filter(c => c._id !== delId);
  }

  for (let idx = 0; idx < _etChecklist.length; idx++) {
    const item = _etChecklist[idx];
    const sort = idx + 1;                        // renumber to the on-screen order
    const isNew = String(item._id).startsWith('new-');

    if (isNew) {
      let newId = 'local-' + Date.now() + '-' + idx;
      if (sb) {
        const { data, error } = await sb.from('task_checklist')
          .insert({
            task_id: taskId, name: item.name, done: item.done, sort_order: sort,
            completed_at: item.done ? new Date().toISOString() : null,
          })
          .select().single();
        if (error) { console.error('checklist insert', error); continue; }
        newId = data.id;
      }
      checklistStore.push({ _id: newId, taskId, name: item.name, done: item.done, sortOrder: sort });
    } else {
      const before = origById.get(item._id);
      const changed = !before || before.name !== item.name
        || before.done !== item.done || before.sortOrder !== sort;
      if (changed && sb) {
        const upd = { name: item.name, done: item.done, sort_order: sort };
        // Only stamp completed_at when doneness actually flipped, so re-saving
        // a task doesn't keep resetting the timestamp on already-done items.
        if (!before || before.done !== item.done) {
          upd.completed_at = item.done ? new Date().toISOString() : null;
        }
        const { error } = await sb.from('task_checklist').update(upd).eq('id', item._id);
        if (error) { console.error('checklist update', error); continue; }
      }
      const live = checklistStore.find(c => c._id === item._id);
      if (live) { live.name = item.name; live.done = item.done; live.sortOrder = sort; }
    }
  }

  _etChecklist = [];
  _etChecklistDeleted = [];
}

// Drop a deleted task's items from memory. The DB side is handled by
// ON DELETE CASCADE, so this is purely to keep checklistStore honest.
function clForgetTask(taskId) {
  checklistStore = checklistStore.filter(c => c.taskId !== taskId);
  _clExpanded.delete(taskId);
}
