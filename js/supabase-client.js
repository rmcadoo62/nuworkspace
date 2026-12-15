
// ===== SUPABASE CONFIG =====
// ===== SUPABASE CONFIG =====
// Paste your Project URL and anon key from supabase.com → Project Settings → API
const SUPABASE_URL = localStorage.getItem('nuworkspace_sb_url') || 'https://swuuxzmgmldvvomsgmjf.supabase.co';
const SUPABASE_KEY = localStorage.getItem('nuworkspace_sb_key') || 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InN3dXV4em1nbWxkdnZvbXNnbWpmIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzI4MjcyMzMsImV4cCI6MjA4ODQwMzIzM30.GinbXqvBHcvYRaACBhgpd_Si8-qIDDj7PlbTCINcSU8';

let sb = null; // Supabase client
let projectContactsStore = []; // [{id, projId, contactId, addedAt}]

// ===== COMPANY HELPER =====
// Single source of truth for "is this a Ballantine employee?". Reads the
// employees.company column (NU Labs / Ballantine dropdown on Edit Employee).
// Falls back to the old Department == 'Ballantine' convention only when the
// row has no company value (e.g. company column not loaded yet).
function isBallantineEmp(e) {
  if (!e) return false;
  if (e.company) return String(e.company).toLowerCase() === 'ballantine';
  return String(e.dept || e.department || '').trim().toLowerCase() === 'ballantine';
}

// ===== DB HELPERS =====
// ===== DB HELPERS =====
// orderCol: sort column for stable paging; defaults to created_at (some tables use another name).
async function dbFetch(table, query, orderCol) {
  if (!sb) return [];
  const PAGE = 1000;
  let all = [], page = 0;
  while (true) {
    const { data, error } = await sb.from(table).select(query || '*')
      .order(orderCol || 'created_at', {ascending: true})
      .range(page * PAGE, page * PAGE + PAGE - 1);
    if (error) { console.error(table, error); break; }
    if (!data || data.length === 0) break;
    all = all.concat(data);
    if (data.length < PAGE) break;
    page++;
  }
  return all;
}

async function dbInsert(table, row) {
  if (!sb) return null;
  const { data, error } = await sb.from(table).insert(row).select().single();
  if (error) { console.error('insert', table, error); return null; }
  return data;
}

async function dbUpdate(table, id, updates) {
  if (!sb) return;
  // project_info uses project_id as its key, not id
  const keyCol = table === 'project_info' ? 'project_id' : 'id';
  const { error } = await sb.from(table).update(updates).eq(keyCol, id);
  if (error) console.error('update', table, id, error);
}

async function dbDelete(table, id) {
  if (!sb) return;
  const { error } = await sb.from(table).delete().eq('id', id);
  if (error) console.error('delete', table, error);
}


// ===== LOAD ALL DATA =====
// ===== LOAD ALL DATA =====
let _dashResizeTimer = null;
window.addEventListener('resize', () => {
  clearTimeout(_dashResizeTimer);
  _dashResizeTimer = setTimeout(() => {
    const dashPanel = document.getElementById('panel-dashboard');
    if (dashPanel && dashPanel.classList.contains('active')) {
      renderDashboard();
    }
  }, 150);
});

// Track which closed projects have been lazy-loaded this session
const _loadedClosedProjects = new Set();

async function loadAllData() {
  showAppLoader(true);
  try {
    // Helper: paginate any table with optional filter
    async function fetchAllPages(table, selectCols, orderCol, filterFn) {
      let rows = [], page = 0;
      while (true) {
        let q = sb.from(table).select(selectCols).range(page * 1000, page * 1000 + 999);
        // Always order — paginated queries without .order() silently drop rows
        // because Postgres is free to return rows in any order between pages.
        q = q.order(orderCol || 'id', { ascending: true });
        if (filterFn) q = filterFn(q);
        const { data, error } = await q;
        if (error) {
          // Previously errors were silently discarded, which is how an expired
          // JWT overnight caused every table to load as [] and the app to look
          // completely blank until Ctrl+Shift+R. Throwing here lets the startup
          // catch block show a real error instead of a blank screen.
          console.error('[loadAllData] ' + table + ' query failed:', error);
          throw new Error('Load failed for ' + table + ': ' + (error.message||'unknown'));
        }
        if (!data || data.length === 0) break;
        rows = rows.concat(data);
        if (data.length < 1000) break;
        page++;
      }
      return rows;
    }

    // Load timesheet data from Jan 1 2023 onward at startup; pre-2023 loaded on demand per project
    const tsWeekCutoff = new Date('2023-01-01');
    const tsCutoffStr = tsWeekCutoff.toISOString().split('T')[0];

    // Phase 1: load projects and project_info first so we can filter tasks by open projects
    const [projRows, infoRows] = await Promise.all([
      fetchAllPages('projects',     '*', 'created_at'),
      fetchAllPages('project_info', '*', null, null),
    ]);

    // Get open project IDs (everything except closed)
    const openProjInfoMap = {};
    infoRows.forEach(r => { openProjInfoMap[r.project_id] = r.status || 'active'; });
    const openProjIds = projRows
      .filter(p => (openProjInfoMap[p.id] || 'active') !== 'closed')
      .map(p => p.id);

    // Phase 2: load remaining tables in parallel, filtering tasks to open projects only
    const [taskRows, empRows, clientRows, contactRows, expRows, , sectionRows, roleRows, billedMonthlyRows, billedCatRows, articleRows, projectContactRows, bookingTaskRows, checklistRows] = await Promise.all([
      (async () => {
        // Only load tasks for open projects (145 open vs 2252 closed)
        let rows = [], page = 0;
        while (true) {
          const { data, error } = await sb.from('tasks').select('*')
            .in('project_id', openProjIds)
            .order('id', { ascending: true })
            .range(page * 1000, page * 1000 + 999);
          // Unchecked, a failure here left `data` undefined and broke the loop
          // as if the table were exhausted — so an error mid-pagination produced
          // a PARTIAL task list that looked complete. Match fetchAllPages: throw.
          if (error) throw new Error('Load failed for tasks: ' + (error.message||'unknown'));
          if (!data || data.length === 0) break;
          rows = rows.concat(data);
          if (data.length < 1000) break;
          page++;
        }
        return rows;
      })(),
      dbFetch('employees'),
      dbFetch('clients'),
      dbFetch('contacts'),
      fetchAllPages('expenses',       '*', null,  null),  // expenses are small, load all
      Promise.resolve([]), // placeholder — timesheets loaded separately below
      fetchAllPages('task_sections',  '*', null,  null),
      fetchAllPages('permission_roles','*', null, null),
      (async () => {
        let rows = [], page = 0;
        while (true) {
          const { data, error } = await sb.from('billed_revenue_monthly').select('*')
            .order('year_month', { ascending: true })
            .range(page * 1000, page * 1000 + 999);
          if (error) throw new Error('Load failed for billed_revenue_monthly: ' + (error.message||'unknown'));
          if (!data || data.length === 0) break;
          rows = rows.concat(data);
          if (data.length < 1000) break;
          page++;
        }
        return rows;
      })(),
      (async () => {
        let rows = [], page = 0;
        while (true) {
          const { data, error } = await sb.from('billed_revenue_by_category').select('*')
            .order('year_month', { ascending: true })
            .range(page * 1000, page * 1000 + 999);
          if (error) throw new Error('Load failed for billed_revenue_by_category: ' + (error.message||'unknown'));
          if (!data || data.length === 0) break;
          rows = rows.concat(data);
          if (data.length < 1000) break;
          page++;
        }
        return rows;
      })(),
      fetchAllPages('test_articles', '*', 'created_at'),
      dbFetch('project_contacts', '*', 'added_at'),
      (async () => {
        // Booking report needs current-year activity from CLOSED projects too.
        // taskStore is open-projects-only (the 145-vs-2252 perf cutoff), so closing a
        // job mid-year would erase its bookings/reversals from the dashboard. Pull a
        // bounded slice — created OR cancelled in the current year, across ALL projects.
        const ys = new Date().getFullYear() + '-01-01';
        let rows = [], page = 0;
        while (true) {
          const { data, error } = await sb.from('tasks')
            .select('id,project_id,status,sales_category,fixed_price,cancelled_date,created_at,name,is_legacy_import')
            .or(`created_at.gte.${ys},cancelled_date.gte.${ys}`)
            .order('id', { ascending: true })
            .range(page * 1000, page * 1000 + 999);
          if (error) throw new Error('Load failed for tasks (booking slice): ' + (error.message||'unknown'));
          if (!data || data.length === 0) break;
          rows = rows.concat(data);
          if (data.length < 1000) break;
          page++;
        }
        return rows;
      })(),
      // Task checklists — loaded for ALL tasks, not just open projects. The
      // table is tiny next to tasks, and it means loadClosedProject() needs no
      // change: a closed job's checklists are already in memory.
      fetchAllPages('task_checklist', '*', null, null),
    ]);

    // Projects
    projects = projRows.map(r => ({
      id: r.id, name: r.name, color: r.color, emoji: r.emoji, desc: r.description || '', description: r.description || '',
      createdAt: r.created_at ? r.created_at.split('T')[0] : '',
      skip_survey: r.skip_survey === true,   // Carry through so the Customer Surveys eligibility filter works after a full reload
      is_internal: r.is_internal === true   // Carry through so report/dashboard internal-project exclusions survive a full reload
    }));

    // Project info
    const loadedProjectIds = new Set(infoRows.map(r => r.project_id));
    infoRows.forEach(r => {
      projectInfo[r.project_id] = {
        po: r.po_number||'', contract: r.contract_amount||'',
        phase: r.phase||'Waiting on TP Approval', status: r.status||'active',
        startDate: r.start_date||'', endDate: r.end_date||'', tentativeTestDate: r.tentative_test_date||'',
        client: r.client||'', clientContact: r.client_contact||'',
        clientEmail: r.client_email||'', clientPhone: r.client_phone||'',
        clientId: r.client_id||null, contactId: r.contact_id||null,
        billingType: r.billing_type||'Fixed Fee', invoiced: r.invoiced||'',
        remaining: r.remaining||'', notes: r.notes||'', desc: r.description||'',
        dcas: r.dcas||'', customerWitness: r.customer_witness||'', tpApproval: r.tp_approval||'', dpas: r.dpas||'', cui: r.cui||'',
        testDesc: r.test_description||'', testArticleDesc: r.test_article_description||'', quoteNumber: r.quote_number||'',
        creditHold: r.credit_hold||false,
        needUpdatedPo: r.need_updated_po||false, holdReports: r.hold_reports, billWhenComplete: r.bill_when_complete||false,
        testcompleteDate: r.testcomplete_date||'',
        billedRevenue: r.billed_revenue ? parseFloat(r.billed_revenue) : 0,
        expectedRevenue: r.expected_revenue ? parseFloat(r.expected_revenue) : 0,
        actualHours: r.actual_hours ? parseFloat(r.actual_hours) : 0,
      };
    });

    // Billed monthly summary (for accurate chart across all projects including closed)
    window.billedMonthlyData = {};
    billedMonthlyRows.forEach(r => {
      if (!window.billedMonthlyData[r.year_month]) window.billedMonthlyData[r.year_month] = 0;
      window.billedMonthlyData[r.year_month] += parseFloat(r.amount) || 0;
    });

    // Billed by category summary
    window.billedCatData = {}; // { 'YYYY-MM': { cat: amount } }
    billedCatRows.forEach(r => {
      if (!window.billedCatData[r.year_month]) window.billedCatData[r.year_month] = {};
      window.billedCatData[r.year_month][r.sales_category || 'Uncategorized'] =
        (window.billedCatData[r.year_month][r.sales_category || 'Uncategorized'] || 0) + (parseFloat(r.amount) || 0);
    });

    // Tasks
    taskStore = taskRows.map(r => ({
      _id: r.id, taskNum: r.task_num||0, name: r.name, desc: r.description||'', assign: r.assignee||'', assignId: r.assignee_id||'',
      due: r.due_date ? new Date(r.due_date+'T00:00:00').toLocaleDateString('en-US',{month:'short',day:'numeric'}) : '',
      due_raw: r.due_date||'',
      overdue: r.due_date ? new Date(r.due_date+'T00:00:00') < new Date() && !r.done : false,
      done: r.done||false, proj: r.project_id||'',
      status: r.status||'new', priority: r.priority||'medium',
      section: r.section||'sprint',
      sectionId: r.section_id||null,
      salesCat: r.sales_category||'',
      fixedPrice: r.fixed_price ? parseFloat(r.fixed_price) : 0,
      budgetHours: r.budget_hours ? parseFloat(r.budget_hours) : 0,
      taskStartDate: r.task_start_date||'',
      completedDate: r.completed_date||'',
      billedDate: r.billed_date||'',
      cancelledDate: r.cancelled_date||'',
      quoteNum: r.quote_number||'',
      poNumber: r.po_number||'',
      peachtreeInv: r.peachtree_inv||'',
      createdAt: r.created_at ? r.created_at.split('T')[0] : '',
      revenueType: r.revenue_type||'fixed',
      isLegacyImport: r.is_legacy_import === true,
    }));

    // Booking report supplement — current-year tasks from CLOSED projects only.
    // Open-project tasks already live in taskStore (and stay live-editable); here we
    // keep just the closed-project rows so the dashboard booking grid stays whole
    // after a job is closed mid-year. Project names resolve via the global `projects`
    // array, which loads all projects (open + closed).
    {
      const _openSet = new Set(openProjIds);
      window._bookingClosedTasks = (bookingTaskRows || [])
        .filter(r => !_openSet.has(r.project_id))
        .map(r => ({
          _id: r.id, proj: r.project_id||'', status: r.status||'new',
          salesCat: r.sales_category||'', name: r.name||'',
          fixedPrice: r.fixed_price ? parseFloat(r.fixed_price) : 0,
          cancelledDate: r.cancelled_date||'',
          createdAt: r.created_at ? r.created_at.split('T')[0] : '',
          isLegacyImport: r.is_legacy_import === true,
        }));
    }

    // Task Sections
    sectionStore = sectionRows.map(r => ({
      _id: r.id, projId: r.project_id, name: r.name,
      taskNum: r.task_num||0, collapsed: r.collapsed||false,
    }));

    // Task Checklists
    checklistStore = (checklistRows || []).map(r => ({
      _id: r.id,
      taskId: r.task_id,
      name: r.name || '',
      done: r.done || false,
      sortOrder: r.sort_order || 0,
    }));

    // Permission Roles
    permissionRoles = (roleRows||[]).map(r => ({
      id: r.id, name: r.name, description: r.description||'',
      capabilities: r.capabilities||{}, sortOrder: r.sort_order||0,
    })).sort((a,b) => a.sortOrder - b.sortOrder);

    // Assign task_num per project
    const projTaskNums = {};
    taskStore.forEach(t => {
      if (!projTaskNums[t.proj]) projTaskNums[t.proj] = 0;
      if (!t.taskNum) {
        projTaskNums[t.proj]++;
        t.taskNum = projTaskNums[t.proj];
      } else {
        projTaskNums[t.proj] = Math.max(projTaskNums[t.proj], t.taskNum);
      }
    });
    window._projTaskNums = projTaskNums;

    // Employees
    employees = empRows.map(r => ({
      id: r.id, name: r.name, initials: r.initials||getInitials(r.name),
      role: r.role||'', dept: r.department||'', company: r.company||null,
      email: r.email||'', personalEmail: r.personal_email||'', phone: r.phone||'', color: r.color||'#5b9cf6',
      isApprover: r.is_approver||false, isPaperTs: r.is_paper_ts||false, approverId: r.approver_id||null,
      hireDate: r.hire_date||'',
      permissionLevel: r.permission_level||'employee',
      roleId: r.role_id||null,
      empType: r.employment_type||'fulltime',
      sickBank: parseFloat(r.sick_bank)||0,
      vacBank: parseFloat(r.vac_bank)||0,
      lastAccrualDate: r.last_accrual_date||null,
      isOwner: !!r.is_owner,
      isActive: r.is_active !== false,
      terminationDate: r.termination_date||'',
      canPurchase: r.can_purchase !== false,
      purchaseLimit: parseFloat(r.purchase_limit)||0,
      purchaseApproverId: r.purchase_approver_id||null,
    }));

    // Clients & Contacts
    clientStore = clientRows.map(r => ({
      id: r.id, name: r.name||'',
      address: r.address||'', city: r.city||'', state: r.state||'',
      zip: r.zip||'', phone: r.phone||'', website: r.website||'', notes: r.notes||'',
      accountingEmail: r.accounting_email||'',
      terms: r.terms||'Net 30', peachtreeCustomerId: r.peachtree_customer_id||''
    }));
    contactStore = contactRows.map(r => ({
      id: r.id, clientId: r.client_id||null,
      firstName: r.first_name||'', lastName: r.last_name||'',
      email: r.email||'',
      title: r.title||'',
      phone: r.phone||'',
      lastEmailAt: r.last_email_at || null,
      emailInvalid: !!r.email_invalid,
      emailInvalidAt: r.email_invalid_at || null,
      // Outreach Status — Push 1
      outreachStatus: r.outreach_status || 'cold',
      lastActiveAt: r.last_active_at || null,
      outreachNotes: r.outreach_notes || '',
    }));
    projectContactsStore = (projectContactRows||[]).map(r => ({
      id: r.id,
      projId: r.project_id,
      contactId: r.contact_id,
      addedAt: r.added_at || null,
    }));

    // Expenses
    expenseStore = expRows.map(r => ({
      _id: r.id, projId: r.proj_id,
      taskId: r.task_id||null,
      name: r.name||'', planned: r.planned_amount ? parseFloat(r.planned_amount) : 0,
      actual: r.actual_cost ? parseFloat(r.actual_cost) : 0,
    }));

    // Test Articles
    articleStore = (articleRows || []).map(mapArticle);

    // Timesheet — loaded sequentially AFTER other queries, with count-based pagination
    // to guarantee all rows are fetched regardless of Supabase rate limiting
    const tsRows = await (async () => {
      // First get the exact count so we know how many pages to fetch.
      // The error MUST be checked. Unchecked, a failed count (expired JWT, RLS,
      // network) left `count` undefined, totalPages 0, and the loop below never
      // ran — yielding an EMPTY timesheet with no error raised anywhere.
      const { count, error: countErr } = await sb.from('timesheet_entries')
        .select('*', { count: 'exact', head: true })
        .gte('week_start', tsCutoffStr);
      if (countErr) throw new Error('Timesheet count failed: ' + (countErr.message||'unknown'));
      const totalPages = Math.ceil((count || 0) / 1000);
      let rows = [];
      for (let page = 0; page < totalPages; page++) {
        let data = null, lastErr = null;
        // Retry up to 3 times per page. The count above already told us this
        // page should exist, so BOTH an error and an empty body mean the fetch
        // failed — retry on either. Previously res.error was never read, which
        // made a rate-limited response indistinguishable from a real result.
        for (let attempt = 0; attempt < 3; attempt++) {
          const res = await sb.from('timesheet_entries').select('*')
            .gte('week_start', tsCutoffStr)
            .order('id', { ascending: true })
            .range(page * 1000, page * 1000 + 999);
          if (res.error) lastErr = res.error;
          else if (res.data && res.data.length > 0) { data = res.data; break; }
          await new Promise(r => setTimeout(r, 300 * (attempt + 1)));
        }
        // Never skip a page silently. `if (data)` used to drop 1000 entries and
        // carry on — and because the order is by id, that's an arbitrary slice
        // of weeks across all employees, not one visible block. Payroll and
        // billing read this. Fail loudly instead.
        if (!data) {
          throw new Error('Timesheet page ' + (page + 1) + ' of ' + totalPages +
            ' failed after 3 attempts' +
            (lastErr ? ': ' + (lastErr.message||'unknown') : ' (empty response)'));
        }
        rows = rows.concat(data);
      }
      return rows;
    })();

    // Timesheet
    tsRows.forEach(r => {
      const empId = r.employee_id || '__unknown__';
      const storeKey = empId + '|' + r.week_start;
      if (r.is_overhead && r.overhead_cat) {
        const ohKey = 'oh_' + storeKey;
        if (!tsData[ohKey]) tsData[ohKey] = {};
        tsData[ohKey][r.overhead_cat] = JSON.parse(r.hours_json || '{}');
      } else {
        if (!tsData[storeKey]) tsData[storeKey] = [];
        // Dedup guard: loadAllData() can fire more than once per session
        // (startup + doLogin + admin re-init). Without this, every re-run
        // appends a fresh copy of each row, doubling/tripling the totals the
        // Approvals cards read from tsData[storeKey]. Matches the guard already
        // used by the two sibling loaders below. Keeps the loader idempotent.
        if (!tsData[storeKey].find(x => x._id === r.id)) {
          tsData[storeKey].push({
            _id: r.id, projId: r.project_id||'', taskName: r.task_name||'',
            taskId: r.task_id||null,
            isOverhead: r.is_overhead||false, overheadCat: r.overhead_cat||'',
            hours: JSON.parse(r.hours_json||'{}'),
          });
        }
      }
    });

  } catch(e) {
    // Rethrow. This catch used to swallow everything and fall through to
    // bootApp() below, which booted the app with empty stores and no message —
    // defeating the `throw` in fetchAllPages that exists specifically to
    // surface expired-JWT/RLS failures, and leaving all three callers'
    // error handlers unreachable dead code:
    //   app.js:207   → "Data failed to load: … Reload now?"
    //   auth.js:1141 → "Signed in, but data load failed."
    //   admin.js:35  → "Connection failed: …"
    // Hide the loader first: auth.js and admin.js don't, and their error text
    // would otherwise sit invisible behind the full-screen overlay.
    console.error('loadAllData', e);
    showAppLoader(false);
    throw e;
  }
  // project_info for ALL projects (open + closed) is loaded above — no need to reload on Show Closed
  if (typeof closedProjectsLoaded !== 'undefined') closedProjectsLoaded = true;
  showAppLoader(false);
  bootApp();
}

function showAppLoader(show) {
  document.getElementById('appLoader').style.display = show ? 'flex' : 'none';
  document.getElementById('appShell').style.display  = show ? 'none'  : 'flex';
}

function bootApp() {
  renderSidebarTeam();
  renderProjectNav();
  rebuildProjDropdown();
  renderAllViews();
  // Show pending-approval count on Closing Report nav item (visible to Jordan only).
  // Recomputed in-memory; no DB lookup. Hidden for non-Jordan and at zero.
  if (typeof updateClosingBadge === 'function') updateClosingBadge();
  if (activeProjectId && projects.find(p => p.id === activeProjectId)) {
    selectProjectById(activeProjectId);
  } else {
    openHomePanel(document.getElementById('navHome'));
  }
}

// Lazy-load a closed project's tasks, expenses, and info on demand
async function loadClosedProject(projId) {
  if (_loadedClosedProjects.has(projId)) return; // already loaded this session
  _loadedClosedProjects.add(projId);

  try {
    // Show subtle loading indicator on project panel
    const loadingEl = document.getElementById('panel-project');
    if (loadingEl) loadingEl.style.opacity = '0.6';

    const [infoRows, taskRows, expRows, sectionRows, tsRows] = await Promise.all([
      sb.from('project_info').select('*').eq('project_id', projId).then(r => r.data || []),
      sb.from('tasks').select('*').eq('project_id', projId).then(r => r.data || []),
      sb.from('expenses').select('*').eq('proj_id', projId).then(r => r.data || []),
      sb.from('task_sections').select('*').eq('project_id', projId).then(r => r.data || []),
      sb.from('timesheet_entries').select('*').eq('project_id', projId).then(r => r.data || []),
    ]);

    // Merge project_info
    infoRows.forEach(r => {
      projectInfo[r.project_id] = {
        po: r.po_number||'', contract: r.contract_amount||'',
        phase: r.phase||'Waiting on TP Approval', status: r.status||'active',
        startDate: r.start_date||'', endDate: r.end_date||'', tentativeTestDate: r.tentative_test_date||'',
        client: r.client||'', clientContact: r.client_contact||'',
        clientEmail: r.client_email||'', clientPhone: r.client_phone||'',
        clientId: r.client_id||null, contactId: r.contact_id||null,
        billingType: r.billing_type||'Fixed Fee', invoiced: r.invoiced||'',
        remaining: r.remaining||'', notes: r.notes||'', desc: r.description||'',
        dcas: r.dcas||'', customerWitness: r.customer_witness||'',
        tpApproval: r.tp_approval||'', dpas: r.dpas||'', cui: r.cui||'',
        testDesc: r.test_description||'', testArticleDesc: r.test_article_description||'',
        quoteNumber: r.quote_number||'', creditHold: r.credit_hold||false,
        needUpdatedPo: r.need_updated_po||false, holdReports: r.hold_reports, billWhenComplete: r.bill_when_complete||false, testcompleteDate: r.testcomplete_date||'',
        billedRevenue: r.billed_revenue ? parseFloat(r.billed_revenue) : 0,
        expectedRevenue: r.expected_revenue ? parseFloat(r.expected_revenue) : 0,
        actualHours: r.actual_hours ? parseFloat(r.actual_hours) : 0,
      };
    });

    // Merge tasks (avoid duplicates)
    const existingIds = new Set(taskStore.map(t => t._id));
    taskRows.forEach(r => {
      if (existingIds.has(r.id)) return;
      taskStore.push({
        _id: r.id, taskNum: r.task_num||0, name: r.name, desc: r.description||'', assign: r.assignee||'', assignId: r.assignee_id||'',
        due: r.due_date ? new Date(r.due_date+'T00:00:00').toLocaleDateString('en-US',{month:'short',day:'numeric'}) : '',
        due_raw: r.due_date||'', overdue: false, done: r.done||false,
        proj: r.project_id||'', status: r.status||'new', priority: r.priority||'medium',
        section: r.section||'sprint', sectionId: r.section_id||null,
        salesCat: r.sales_category||'',
        fixedPrice: r.fixed_price ? parseFloat(r.fixed_price) : 0,
        budgetHours: r.budget_hours ? parseFloat(r.budget_hours) : 0,
        taskStartDate: r.task_start_date||'', completedDate: r.completed_date||'',
        billedDate: r.billed_date||'', cancelledDate: r.cancelled_date||'', quoteNum: r.quote_number||'',
        poNumber: r.po_number||'', peachtreeInv: r.peachtree_inv||'', invoiceId: r.invoice_id||null,
        createdAt: r.created_at ? r.created_at.split('T')[0] : '',
        revenueType: r.revenue_type||'fixed',
        isLegacyImport: r.is_legacy_import === true,
        approved: r.approved||false,
      });
    });

    // Merge expenses
    const existingExpIds = new Set(expenseStore.map(e => e._id));
    expRows.forEach(r => {
      if (existingExpIds.has(r.id)) return;
      expenseStore.push({
        _id: r.id, projId: r.proj_id, taskId: r.task_id||null,
        name: r.name||'', planned: r.planned_amount ? parseFloat(r.planned_amount) : 0,
        actual: r.actual_cost ? parseFloat(r.actual_cost) : 0,
      });
    });

    // Merge timesheet rows into tsData so Hours tab works
    tsRows.forEach(r => {
      const empId = r.employee_id || '__unknown__';
      const storeKey = empId + '|' + r.week_start;
      if (r.is_overhead && r.overhead_cat) {
        const ohKey = 'oh_' + storeKey;
        if (!tsData[ohKey]) tsData[ohKey] = {};
        tsData[ohKey][r.overhead_cat] = JSON.parse(r.hours_json || '{}');
      } else {
        if (!tsData[storeKey]) tsData[storeKey] = [];
        if (!tsData[storeKey].find(x => x._id === r.id)) {
          tsData[storeKey].push({
            _id: r.id, projId: r.project_id||'', taskName: r.task_name||'',
            taskId: r.task_id||null,
            isOverhead: false, overheadCat: '',
            hours: JSON.parse(r.hours_json||'{}'),
          });
        }
      }
    });

    // Merge task sections
    const existingSectionIds = new Set(sectionStore.map(s => s._id));
    sectionRows.forEach(r => {
      if (existingSectionIds.has(r.id)) return;
      sectionStore.push({ _id: r.id, projId: r.project_id, name: r.name, taskNum: r.task_num||0, collapsed: r.collapsed||false });
    });

    if (loadingEl) loadingEl.style.opacity = '1';
  } catch(e) {
    console.error('loadClosedProject failed:', e);
    _loadedClosedProjects.delete(projId); // allow retry
  }
}


// Track which projects have had full timesheet history loaded (pre-2023)
const _loadedFullTsProjects = new Set();

async function loadFullProjectTimesheets(projId) {
  if (_loadedFullTsProjects.has(projId)) return;
  _loadedFullTsProjects.add(projId);
  try {
    const { data } = await sb.from('timesheet_entries')
      .select('*')
      .eq('project_id', projId)
      .lt('week_start', '2023-01-01');
    if (!data || data.length === 0) return;
    data.forEach(r => {
      const empId = r.employee_id || '__unknown__';
      const storeKey = empId + '|' + r.week_start;
      if (r.is_overhead && r.overhead_cat) {
        const ohKey = 'oh_' + storeKey;
        if (!tsData[ohKey]) tsData[ohKey] = {};
        tsData[ohKey][r.overhead_cat] = JSON.parse(r.hours_json || '{}');
      } else {
        if (!tsData[storeKey]) tsData[storeKey] = [];
        if (!tsData[storeKey].find(x => x._id === r.id)) {
          tsData[storeKey].push({
            _id: r.id, projId: r.project_id||'', taskName: r.task_name||'',
            taskId: r.task_id||null,
            isOverhead: false, overheadCat: '',
            hours: JSON.parse(r.hours_json||'{}'),
          });
        }
      }
    });
  } catch(e) {
    console.error('loadFullProjectTimesheets failed:', e);
    _loadedFullTsProjects.delete(projId); // allow retry
  }
}

// ===== REALTIME RESYNC =====
// ===== REALTIME RESYNC =====
// Supabase Realtime does NOT back-fill missed events after a dropped/
// reconnected websocket (laptop sleep, wifi blip, backgrounded tab). A client
// can silently fall behind with zero signal that it happened — the symptom
// being "my screen shows a different task status than yours until I hit
// refresh." This section closes that gap with two triggers (tab regaining
// focus, and a realtime channel reporting it dropped-then-recovered), both
// funneling into one targeted resync rather than a full loadAllData() reload
// (which would flash the loading screen and reset in-progress UI state).

// Shared row → object mapping, used by BOTH the live realtime UPDATE handler
// below and resyncCoreData(), so the two can never silently drift apart.
function _mapProjectInfoRow(r) {
  return {
    po: r.po_number||'', contract: r.contract_amount||'',
    phase: r.phase||'Waiting on TP Approval', status: r.status||'active',
    startDate: r.start_date||'', endDate: r.end_date||'', tentativeTestDate: r.tentative_test_date||'',
    client: r.client||'', clientContact: r.client_contact||'',
    clientEmail: r.client_email||'', clientPhone: r.client_phone||'',
    clientId: r.client_id||null, contactId: r.contact_id||null,
    billingType: r.billing_type||'Fixed Fee', invoiced: r.invoiced||'',
    remaining: r.remaining||'', notes: r.notes||'', desc: r.description||'',
    dcas: r.dcas||'', customerWitness: r.customer_witness||'',
    tpApproval: r.tp_approval||'', dpas: r.dpas||'', cui: r.cui||'',
    testDesc: r.test_description||'', testArticleDesc: r.test_article_description||'',
    quoteNumber: r.quote_number||'', creditHold: r.credit_hold||false,
    needUpdatedPo: r.need_updated_po||false, holdReports: r.hold_reports, billWhenComplete: r.bill_when_complete||false, testcompleteDate: r.testcomplete_date||'',
    billedRevenue: r.billed_revenue ? parseFloat(r.billed_revenue) : 0,
    expectedRevenue: r.expected_revenue ? parseFloat(r.expected_revenue) : 0,
    actualHours: r.actual_hours ? parseFloat(r.actual_hours) : 0,
  };
}

function _mapTaskRow(r) {
  return {
    _id: r.id, taskNum: r.task_num||0, name: r.name, desc: r.description||'', assign: r.assignee||'', assignId: r.assignee_id||'',
    due: r.due_date ? new Date(r.due_date+'T00:00:00').toLocaleDateString('en-US',{month:'short',day:'numeric'}) : '',
    due_raw: r.due_date||'', overdue: false, done: r.done||false,
    proj: r.project_id||'', status: r.status||'new', priority: r.priority||'medium',
    section: r.section||'sprint', sectionId: r.section_id||null, salesCat: r.sales_category||'',
    fixedPrice: r.fixed_price ? parseFloat(r.fixed_price) : 0,
    budgetHours: r.budget_hours ? parseFloat(r.budget_hours) : 0,
    taskStartDate: r.task_start_date||'', completedDate: r.completed_date||'',
    billedDate: r.billed_date||'', cancelledDate: r.cancelled_date||'', quoteNum: r.quote_number||'',
    poNumber: r.po_number||'', peachtreeInv: r.peachtree_inv||'', invoiceId: r.invoice_id||null,
    createdAt: r.created_at ? r.created_at.split('T')[0] : '',
    revenueType: r.revenue_type||'fixed',
    approved: r.approved||false,
  };
}

// Re-render whichever panel is currently visible. Moved to module scope
// (was local to setupRealtime) so resyncCoreData() can call it too.
function refreshCurrentView() {
  const active = document.querySelector('.view-panel.active');
  if (!active) return;
  const id = active.id;
  if (id === 'panel-dashboard') renderDashboard();
  else if (id === 'panel-bookings') { if (typeof renderBookingReport === 'function') renderBookingReport(); }
  else if (id === 'panel-salescat') { if (typeof renderSalesByCategory === 'function') renderSalesByCategory(); }
  else if (id === 'panel-projects') { document.querySelector('#navProjects') && openProjectsTable(document.getElementById('navProjects')); }
  else if (id === 'panel-project') {
    if (activeProjectId) {
      renderProjSummary(activeProjectId);
      const activeSub = document.querySelector('.proj-sub.active');
      if (activeSub) {
        const sid = activeSub.id;
        if (sid === 'sub-info') renderInfoSheet(activeProjectId);
        else if (sid === 'sub-tasks') renderTasksPanel(activeProjectId);
        else if (sid === 'sub-expenses') renderExpensesPanel(activeProjectId);
      }
    }
  }
  else if (id === 'panel-timesheet') {
    // Never repaint the grid out from under someone mid-entry. Every realtime
    // event on projects/project_info/tasks (company-wide — including the
    // project_info.actual_hours echo from this user's own autosave) lands
    // here, and renderTimesheet() rebuilds innerHTML, destroying the focused
    // hour box or note and dropping the user's typing (Robert's bug report,
    // 9/18). Same guard pattern as the rt-task-checklist channel. Skipped
    // repaints catch up on the next normal render (week nav, add row, etc.).
    const ae = document.activeElement;
    if (ae && ae.closest && ae.closest('#panel-timesheet') &&
        (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA' || ae.tagName === 'SELECT')) return;
    renderTimesheet();
  }
}

let _resyncInFlight = false;
let _lastResyncAt = 0;

// Targeted catch-up fetch — NOT a full loadAllData() reload. Re-fetches only
// the two tables that drive what people are complaining goes stale
// (project_info status, task status) plus invalidates the active project's
// schedule-status cache, then re-renders. Throttled to avoid piling up calls
// if the tab flickers visible/hidden or a channel flaps.
async function resyncCoreData(force) {
  if (!sb || !currentUser) return;
  if (_resyncInFlight) return;
  const now = Date.now();
  if (!force && (now - _lastResyncAt) < 5000) return;
  _resyncInFlight = true;
  _lastResyncAt = now;
  try {
    // ── project_info: small table, full rebuild is cheap and authoritative ──
    const { data: infoRows, error: infoErr } = await sb.from('project_info').select('*');
    if (infoErr) throw infoErr;
    (infoRows || []).forEach(r => { projectInfo[r.project_id] = _mapProjectInfoRow(r); });

    // ── tasks: same "open projects only" scope loadAllData() already uses ──
    const openProjIds = projects
      .filter(p => ((projectInfo[p.id]||{}).status || 'active') !== 'closed')
      .map(p => p.id);
    if (openProjIds.length) {
      let taskRows = [], page = 0;
      while (true) {
        const { data, error } = await sb.from('tasks').select('*')
          .in('project_id', openProjIds)
          .order('created_at', { ascending: true })
          .range(page * 1000, page * 1000 + 999);
        if (error) throw error;
        if (!data || data.length === 0) break;
        taskRows = taskRows.concat(data);
        if (data.length < 1000) break;
        page++;
      }
      const freshIds = new Set(taskRows.map(r => r.id));
      // Update/insert
      taskRows.forEach(r => {
        const idx = taskStore.findIndex(t => t._id === r.id);
        if (idx > -1) taskStore[idx] = { ...taskStore[idx], ..._mapTaskRow(r) };
        else taskStore.push(_mapTaskRow(r));
      });
      // Drop tasks that vanished server-side while disconnected — but only
      // within the open-project scope we just fetched, so lazily-loaded
      // closed-project tasks elsewhere in taskStore are never touched.
      taskStore = taskStore.filter(t => !openProjIds.includes(t.proj) || freshIds.has(t._id));
    }

    // Schedule status is cached per-project and only recomputed on demand —
    // invalidate the active project's cache so its pill/status reflects
    // whatever just came back, next time it's rendered.
    if (activeProjectId && typeof refreshScheduleStatus === 'function') {
      refreshScheduleStatus(activeProjectId);
    }
    // ── shipping: test articles + packing lists (Dec 8, 2026) ──
    // Small tables (~1k articles), so a full re-fetch is cheap and catches
    // anything missed while the laptop slept or the channel was down.
    await _resyncArticles();
    _rtRenderShipping();
    _rtReloadPackingLists();

    if (typeof updateClosingBadge === 'function') updateClosingBadge();
    refreshCurrentView();
    if (activeProjectId && typeof renderProjStickyHeader === 'function') {
      renderProjStickyHeader(activeProjectId);
    }
    console.log('[resync] core data refreshed');
  } catch (e) {
    console.warn('[resync] failed (will retry on next trigger):', e);
  } finally {
    _resyncInFlight = false;
  }
}

// Trigger 1: tab regains focus after being backgrounded.
if (!window._resyncVisibilityBound) {
  window._resyncVisibilityBound = true;
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') resyncCoreData();
  });
}

// Trigger 2: a realtime channel reports it dropped, then recovers. Passed as
// the callback to every .subscribe() call in setupRealtime below. Supabase
// channel statuses: 'SUBSCRIBED' | 'CHANNEL_ERROR' | 'TIMED_OUT' | 'CLOSED'.
let _rtWasDown = false;
function _onChannelStatus(status) {
  if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
    _rtWasDown = true;
  } else if (status === 'SUBSCRIBED' && _rtWasDown) {
    _rtWasDown = false;
    resyncCoreData(true); // force — this is exactly the case the throttle shouldn't block
  }
}

// ===== SHIPPING LIVE DATA (Dec 8, 2026) =====
// Test articles and packing lists weren't live: Robert marked PL-2026-0018
// shipped, Scott's screen still held the items as In House, and his Edit
// receipt save wrote In House back over the shipment (job 13698). These keep
// articleStore / plStore current across screens. Renders are debounced
// because one receipt save or Mark Shipped fires an event per item.
let _shipRenderTimer = null;
function _rtRenderShipping() {
  clearTimeout(_shipRenderTimer);
  _shipRenderTimer = setTimeout(() => {
    if (document.getElementById('panel-shipping')?.classList.contains('active') &&
        typeof renderShippingGlobal === 'function') renderShippingGlobal();
    if (typeof activeProjectId !== 'undefined' && activeProjectId &&
        document.getElementById('shippingProjWrap') &&
        typeof renderShippingProjTab === 'function') renderShippingProjTab(activeProjectId);
  }, 300);
}

let _plReloadTimer = null;
function _rtReloadPackingLists() {
  // Packing lists load lazily (first visit to LOA → Packing Lists or a job's
  // Shipping tab). Not loaded yet = nothing on screen to keep current.
  if (typeof _plLoaded === 'undefined' || !_plLoaded || typeof loadPackingLists !== 'function') return;
  clearTimeout(_plReloadTimer);
  _plReloadTimer = setTimeout(async () => {
    await loadPackingLists();
    if (typeof plRefreshViews === 'function') plRefreshViews();
  }, 400);
}

// Full re-fetch of test_articles for the catch-up path. Cursor-paginated on
// id (offset paging drops rows — see learnings).
async function _resyncArticles() {
  if (typeof mapArticle !== 'function') return;
  let rows = [], last = null;
  while (true) {
    let q = sb.from('test_articles').select('*').order('id').limit(1000);
    if (last) q = q.gt('id', last);
    const { data, error } = await q;
    if (error) throw error;
    if (!data || !data.length) break;
    rows = rows.concat(data);
    last = data[data.length - 1].id;
    if (data.length < 1000) break;
  }
  articleStore = rows.map(mapArticle);
}

// ===== REALTIME SUBSCRIPTIONS =====
// ===== REALTIME SUBSCRIPTIONS =====
function setupRealtime() {
  if (!sb) return;
  if (window._realtimeActive) return; // prevent double-subscription
  window._realtimeActive = true;

  // refreshCurrentView() is now defined at module scope, above — used here
  // and by resyncCoreData().

  // ── PROJECTS ──────────────────────────────────────────────
  sb.channel('rt-projects')
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'projects' }, payload => {
      const r = payload.new;
      if (!projects.find(p => p.id === r.id)) {
        projects.push({ id: r.id, name: r.name, color: r.color, emoji: r.emoji||'📁', desc: r.description||'', skip_survey: r.skip_survey === true, is_internal: r.is_internal === true });
        toast('📁 New project: ' + r.name);
        refreshCurrentView();
      }
    })
    .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'projects' }, payload => {
      const r = payload.new;
      const p = projects.find(x => x.id === r.id);
      if (p) { p.name = r.name; p.color = r.color; p.emoji = r.emoji||p.emoji; p.desc = r.description||''; p.skip_survey = r.skip_survey === true; p.is_internal = r.is_internal === true; }
      refreshCurrentView();
    })
    .on('postgres_changes', { event: 'DELETE', schema: 'public', table: 'projects' }, payload => {
      projects = projects.filter(p => p.id !== payload.old.id);
      refreshCurrentView();
    })
    .subscribe(_onChannelStatus);

  // ── PROJECT_INFO ───────────────────────────────────────────
  sb.channel('rt-project-info')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'project_info' }, payload => {
      const r = payload.new || payload.old;
      if (!r) return;
      if (payload.eventType !== 'DELETE') {
        projectInfo[r.project_id] = _mapProjectInfoRow(r);
      } else {
        delete projectInfo[r.project_id];
      }
      // Closing-Report sidebar badge depends on projectInfo[].status — refresh
      // it on every project_info change so Jordan sees pending-approval count
      // update live when Linda flips a project to "closing" on her machine.
      if (typeof updateClosingBadge === 'function') updateClosingBadge();
      refreshCurrentView();
    })
    .subscribe(_onChannelStatus);

  // ── TASKS ──────────────────────────────────────────────────
  sb.channel('rt-tasks')
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'tasks' }, payload => {
      const r = payload.new;
      if (taskStore.find(t => t._id === r.id)) return;
      if (window._localInsertIds?.has(r.id)) return; // skip locally inserted tasks
      taskStore.unshift({
        _id: r.id, taskNum: r.task_num||0, name: r.name, desc: r.description||'', assign: r.assignee||'', assignId: r.assignee_id||'',
        due: r.due_date ? new Date(r.due_date+'T00:00:00').toLocaleDateString('en-US',{month:'short',day:'numeric'}) : '',
        due_raw: r.due_date||'', overdue: false, done: r.done||false,
        proj: r.project_id||'', status: r.status||'new', priority: r.priority||'medium',
        section: r.section||'sprint', salesCat: r.sales_category||'',
        fixedPrice: r.fixed_price ? parseFloat(r.fixed_price) : 0,
        budgetHours: r.budget_hours ? parseFloat(r.budget_hours) : 0,
        taskStartDate: r.task_start_date||'', completedDate: r.completed_date||'',
        billedDate: r.billed_date||'', cancelledDate: r.cancelled_date||'', quoteNum: r.quote_number||'',
        poNumber: r.po_number||'', peachtreeInv: r.peachtree_inv||'', invoiceId: r.invoice_id||null,
        createdAt: r.created_at ? r.created_at.split('T')[0] : '',
        revenueType: r.revenue_type||'fixed',
        approved: r.approved||false,
      });
      const proj = projects.find(p => p.id === r.project_id);
      toast('✅ New task: ' + r.name + (proj ? ' on ' + proj.name : ''));
      refreshCurrentView();
    })
    .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'tasks' }, payload => {
      const r = payload.new;
      const t = taskStore.find(x => x._id === r.id);
      const wasDone = t ? t.done : false;
      if (t) {
        t.name = r.name; t.desc = r.description||''; t.assign = r.assignee||''; t.assignId = r.assignee_id||''; t.done = r.done||false;
        t.status = r.status||t.status; t.priority = r.priority||t.priority;
        t.due_raw = r.due_date||'';
        t.due = r.due_date ? new Date(r.due_date+'T00:00:00').toLocaleDateString('en-US',{month:'short',day:'numeric'}) : '';
        t.section = r.section||t.section; t.fixedPrice = r.fixed_price ? parseFloat(r.fixed_price) : t.fixedPrice;
        t.completedDate = r.completed_date||''; t.billedDate = r.billed_date||'';
        t.cancelledDate = r.cancelled_date||'';
        t.approved = r.approved||false;
      }
      if (!wasDone && r.done) toast('✓ Task completed: ' + r.name);
      refreshCurrentView();
    })
    .on('postgres_changes', { event: 'DELETE', schema: 'public', table: 'tasks' }, payload => {
      taskStore = taskStore.filter(t => t._id !== payload.old.id);
      if (typeof clForgetTask === 'function') clForgetTask(payload.old.id);
      refreshCurrentView();
    })
    .subscribe(_onChannelStatus);

  // ── TEST_ARTICLES (Shipping & Receiving log) ───────────────
  // Insert/update replaces the row in articleStore; our own saves already
  // updated it locally, so the echo is harmless. Open Edit windows are left
  // alone (Russ, Dec 8) — the list behind them re-draws.
  sb.channel('rt-test-articles')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'test_articles' }, payload => {
      if (typeof mapArticle !== 'function') return;
      if (payload.eventType === 'DELETE') {
        const id = payload.old && payload.old.id;
        if (id) articleStore = articleStore.filter(a => a._id !== id);
      } else {
        const row = mapArticle(payload.new);
        const i = articleStore.findIndex(a => a._id === row._id);
        if (i > -1) articleStore[i] = row; else articleStore.push(row);
      }
      _rtRenderShipping();
    })
    .subscribe(_onChannelStatus);

  // ── PACKING_LISTS ──────────────────────────────────────────
  // Header changes only (status, tracking #, void). Lines can't change once a
  // list leaves draft, so header events are enough to keep the views right.
  sb.channel('rt-packing-lists')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'packing_lists' }, () => {
      _rtReloadPackingLists();
    })
    .subscribe(_onChannelStatus);

  // ── TASK_CHECKLIST ─────────────────────────────────────────
  // Two techs on the same task see each other's ticks without a reload.
  // Optional — delete this channel and everything else still works; checkboxes
  // just won't update until the next page load.
  sb.channel('rt-task-checklist')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'task_checklist' }, payload => {
      const r = payload.new || payload.old;
      if (!r) return;

      if (payload.eventType === 'DELETE') {
        checklistStore = checklistStore.filter(c => c._id !== r.id);
      } else {
        const row = {
          _id: r.id, taskId: r.task_id, name: r.name || '',
          done: r.done || false, sortOrder: r.sort_order || 0,
        };
        const idx = checklistStore.findIndex(c => c._id === r.id);
        if (idx > -1) checklistStore[idx] = row;
        else checklistStore.push(row);
      }

      // Never re-render out from under someone mid-keystroke — renderTasksPanel
      // rebuilds innerHTML, which would wipe a half-typed item.
      const el = document.activeElement;
      if (el && el.classList && el.classList.contains('cl-add-input')) return;

      const projPanel = document.getElementById('panel-project');
      const tasksSub  = document.getElementById('sub-tasks');
      if (activeProjectId
          && projPanel && projPanel.classList.contains('active')
          && tasksSub  && tasksSub.classList.contains('active')
          && typeof renderTasksPanel === 'function') {
        renderTasksPanel(activeProjectId);
      }
    })
    .subscribe(_onChannelStatus);

  // ── SCHEDULE_BLOCKS ────────────────────────────────────────
  // schedBlocks lives inside the scheduler IIFE — use the exposed window handlers
  sb.channel('rt-schedule-blocks')
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'schedule_blocks' }, payload => {
      if (typeof window.schedRealtimeInsert === 'function') window.schedRealtimeInsert(payload.new);
      _schedRerender();
    })
    .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'schedule_blocks' }, payload => {
      if (typeof window.schedRealtimeUpdate === 'function') window.schedRealtimeUpdate(payload.new);
      _schedRerender();
    })
    .on('postgres_changes', { event: 'DELETE', schema: 'public', table: 'schedule_blocks' }, payload => {
      if (typeof window.schedRealtimeDelete === 'function') window.schedRealtimeDelete(payload.old);
      _schedRerender();
    })
    .subscribe(_onChannelStatus);

  // ── TIMESHEET_WEEKS (live Approvals list + badge) ─────────────────────────
  // Added Dec 7, 2026. Needs timesheet_weeks in the supabase_realtime
  // publication (run in the SQL Editor). Every signed-in user can read this
  // table (auth_only policy), so the patch also keeps tsWeekStatuses current.
  sb.channel('rt-timesheet-weeks')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'timesheet_weeks' }, payload => {
      if (typeof applyTsWeekRealtime === 'function') applyTsWeekRealtime(payload);
    })
    .subscribe(_onChannelStatus);

  // ── CHATTER_NOTIFS (live bell for current user) ───────────────────────────
  const _myEmpId = currentEmployee?.id;
  if (_myEmpId) {
    sb.channel('rt-chatter-notifs')
      .on('postgres_changes', {
        event:  'INSERT',
        schema: 'public',
        table:  'chatter_notifs',
      }, (payload) => {
        if (payload.new?.employee_id === _myEmpId) {
          loadNotifs();
        }
      })
      .subscribe(_onChannelStatus);
  }

  // ── DIRECT_MESSAGES (live DM bubble) ──────────────────────────────────────
  // Routes incoming messages to dm.js. RLS already restricts the payload to
  // conversations the current user is a participant in, so no additional
  // employee_id filter needed in the callback.
  if (_myEmpId) {
    sb.channel('rt-direct-messages')
      .on('postgres_changes', {
        event:  'INSERT',
        schema: 'public',
        table:  'direct_messages',
      }, (payload) => {
        if (typeof window.dmOnIncomingMessage === 'function') {
          window.dmOnIncomingMessage(payload);
        }
      })
      .subscribe(_onChannelStatus);

    // Also watch for new conversation_participants rows naming me — that's
    // someone adding me to a group. Refresh the conv list so it appears.
    sb.channel('rt-conversation-participants')
      .on('postgres_changes', {
        event:  'INSERT',
        schema: 'public',
        table:  'conversation_participants',
      }, (payload) => {
        if (payload.new?.employee_id === _myEmpId &&
            typeof window.dmLoadConversations === 'function') {
          window.dmLoadConversations();
        }
      })
      .on('postgres_changes', {
        event:  'DELETE',
        schema: 'public',
        table:  'conversation_participants',
      }, (payload) => {
        // Someone removed me, or owner nuked the conversation (which cascades
        // to delete my participant row). Drop it from my view.
        if (typeof window.dmOnDeletedParticipant === 'function') {
          window.dmOnDeletedParticipant(payload);
        }
      })
      .on('postgres_changes', {
        event:  'UPDATE',
        schema: 'public',
        table:  'conversation_participants',
      }, (payload) => {
        // Someone opened a conversation — last_read_at changed.
        // Used to flip Sent → Read on my messages live.
        if (typeof window.dmOnParticipantUpdate === 'function') {
          window.dmOnParticipantUpdate(payload);
        }
      })
      .subscribe(_onChannelStatus);
  }

  // ── FEEDBACK_SUBMISSIONS (live Issue Tracker badge for Russ) ──────────────
  // Fixes the bug where the Issue Tracker badge stayed at the value it had at
  // login because nothing pushed updates. Now any insert/update/delete on
  // feedback_submissions mutates the in-memory issueTrackerData array in place
  // and refreshes the badge — no need to open the panel for the count to
  // update. Scoped to Russ since that's the only role that sees the badge.
  if (currentUser?.email === 'rmcadoo@nulabs.com') {
    sb.channel('rt-feedback-submissions')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'feedback_submissions' }, payload => {
        if (typeof issueTrackerData === 'undefined') return;
        if (payload.eventType === 'INSERT') {
          const r = payload.new;
          if (r && !issueTrackerData.find(i => i.id === r.id)) {
            issueTrackerData.unshift(r);
          }
        } else if (payload.eventType === 'UPDATE') {
          const r = payload.new;
          const idx = issueTrackerData.findIndex(i => i.id === r.id);
          if (idx >= 0) issueTrackerData[idx] = r;
          else issueTrackerData.unshift(r);
        } else if (payload.eventType === 'DELETE') {
          const oldId = payload.old?.id;
          if (oldId) issueTrackerData = issueTrackerData.filter(i => i.id !== oldId);
        }
        if (typeof updateIssueBadge === 'function') updateIssueBadge();
        // Re-render the panel if it's currently open
        const panel = document.getElementById('panel-issue-tracker');
        if (panel?.classList.contains('active') && typeof renderIssueTracker === 'function') {
          renderIssueTracker();
        }
      })
      .subscribe(_onChannelStatus);
  }

  console.log('\u2713 Realtime subscriptions active (projects, project_info, tasks, task_checklist, schedule_blocks, chatter_notifs, direct_messages, feedback_submissions)');
}

// Re-render the scheduler if it's currently visible
function _schedRerender() {
  const panel = document.getElementById('panel-scheduler');
  if (!panel?.classList.contains('active')) return;
  if (typeof schedView !== 'undefined' && schedView === 'calendar') {
    if (typeof renderSchedCalendar === 'function') renderSchedCalendar();
  } else {
    if (typeof renderSched === 'function') renderSched();
  }
}

