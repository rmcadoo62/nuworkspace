
// ===== CONSTANTS =====
// ===== CONSTANTS =====

// ===== STATUS COLOR HELPER =====
// ===== STATUS COLOR HELPER =====
const STATUS_COLORS = {
  'new':        '#7a7a85',
  'inprogress': '#4caf7d',
  'prohold':    '#e8a234',
  'accthold':   '#e05c5c',
  'complete':   '#888899',
  'cancelled':  '#5b7fa6',
  'billed':     '#c084fc',
};
function statusColor(s) { return STATUS_COLORS[s] || '#7a7a85'; }
function statusLabel(s) {
  return {'new':'New','inprogress':'In Progress','prohold':'Production Hold','accthold':'Accounting Hold','complete':'Complete','cancelled':'Cancelled','billed':'Billed'}[s] || s;
}

const TASK_STATUSES = {
    new: {dot:'#7a7a85', label:'New'},
    inprogress: {dot:'#4caf7d', label:'In Progress'},
    prohold: {dot:'#e8a234', label:'Production Hold'},
    accthold: {dot:'#e05c5c', label:'Accounting Hold'},
    complete: {dot:'#888899', label:'Complete'},
    cancelled: {dot:'#5b7fa6', label:'Cancelled'},
    billed:    {dot:'#c084fc', label:'Billed'},
  };
const COLORS=['#5b9cf6','#a78bfa','#e8a234','#4caf7d','#e05c5c','#f472b6','#34d399','#fb923c','#60a5fa','#c084fc','#facc15','#2dd4bf'];
const EMOJIS=['📦','🚀','💡','🎯','🛠️','📊','🔬','🎨','📱','💻','🌐','📝','🔒','⚡','🤝','🏆','📌','🗂️','🔑','🛡️','🌟','🧩'];


// ===== SIDEBAR =====
// ===== SIDEBAR =====



// ===== VIEW SWITCH =====
// ===== VIEW SWITCH =====
function switchView(v,tab){
  document.querySelectorAll('.view-tab').forEach(t=>t.classList.remove('active'));
  tab.classList.add('active');
  document.querySelectorAll('.view-panel').forEach(p=>p.classList.remove('active'));
  document.getElementById('panel-'+v).classList.add('active');
  if(v==='info' && activeProjectId) renderInfoSheet(activeProjectId);
  else if(v==='info') renderInfoSheet(null);
  else if(v==='tasks' && activeProjectId) renderTasksPanel(activeProjectId);
  else if(v==='expenses' && activeProjectId) renderExpensesPanel(activeProjectId);
  else if(v==='invoicing') {} // placeholder
}


// ===== TOAST =====
// ===== TOAST =====
let toastT;
function toast(msg){
  const el=document.getElementById('toast');
  document.getElementById('toastMsg').textContent=msg;
  el.classList.add('show');
  clearTimeout(toastT);
  toastT=setTimeout(()=>el.classList.remove('show'),3200);
}


// ===== KEYBOARD =====
// ===== KEYBOARD =====
document.addEventListener('keydown',e=>{
  if(e.key==='Escape'){closeTaskModal();closeProjectModal();}
  if((e.metaKey||e.ctrlKey)&&e.key==='Enter'){
    if(document.getElementById('taskModal').classList.contains('open'))saveTask();
    if(document.getElementById('projectModal').classList.contains('open'))saveProject();
  }
});


// ===== RE-RENDER ALL VIEWS =====
// ===== RE-RENDER ALL VIEWS =====
function renderAllViews() {
  renderTaskListView();
  updateStatsBar();
}


// ===== CONFIRM DELETE MODAL =====
// ===== CONFIRM DELETE MODAL =====
function showConfirmModal(msg, fn, opts) {
  opts = opts || {};
  const title  = opts.title  || 'Confirm Delete';
  const btnTxt = opts.btnTxt || 'Yes, Delete';
  const color  = opts.color  || 'var(--red)';
  const icon   = opts.icon   || '&#x26A0;';
  document.getElementById('confirmDeleteMsg').textContent = msg;
  const titleEl = document.getElementById('confirmModalTitle');
  titleEl.innerHTML = icon + ' ' + title;
  titleEl.style.color = color;
  const btn = document.getElementById('confirmDeleteBtn');
  btn.textContent = btnTxt;
  btn.style.background = color;
  btn.style.borderColor = color;
  btn.style.color = '#fff';
  btn.onclick = () => { closeConfirmModal(); fn(); };
  document.getElementById('confirmDeleteModal').classList.add('open');
}
function closeConfirmModal() {
  document.getElementById('confirmDeleteModal').classList.remove('open');
}
function confirmDeleteProject(projId) {
  const proj = projects.find(p => p.id === projId);
  if (!proj) return;
  showConfirmModal(
    'Are you sure you want to delete "' + proj.name + '"? This is only for jobs opened by mistake. It permanently removes the job, its tasks and its chatter, and cannot be undone. If the job has hours, expenses, billing or other real work on it, nothing will be deleted.',
    () => deleteProject(projId)
  );
}
function confirmDeleteTask() {
  showConfirmModal(
    'Are you sure you want to delete this task? This cannot be undone.',
    () => deleteTask()
  );
}



// ===== STARTUP =====
// ===== STARTUP =====
(async function startup() {
  try {
    sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY, {
      auth: {
        storage: window.nulabsSessionStorage,
        autoRefreshToken: true,
        persistSession: true,
        detectSessionInUrl: true
      }
    });

    // Keep the session alive — handles silent token refresh and expiry across tabs
    sb.auth.onAuthStateChange(async (event, session) => {
      if (event === 'TOKEN_REFRESHED') {
        console.log('Auth: token refreshed silently');
      } else if (event === 'SIGNED_OUT') {
        // Session expired or signed out in another tab — force back to login
        currentUser = null; currentEmployee = null;
        document.getElementById('appShell').style.display = 'none';
        document.getElementById('loginScreen').style.display = 'flex';
      }
    });

    // Check session FIRST — only load data once we have a valid auth session.
    // Previously loadAllData() ran before the session check, so an expired token
    // caused Supabase RLS to silently return empty data, leaving the app blank
    // until a hard refresh (Ctrl+Shift+R).
    //
    // IMPORTANT: sb.auth.getSession() only reads the session from localStorage —
    // it does NOT validate the token against the server. When the tab has been
    // suspended overnight, the access token is typically expired but the library
    // hasn't yet noticed (autoRefreshToken timer didn't fire while suspended).
    // So the session "looks valid" here, but the very next query fails with
    // JWT expired, data comes back null, and the app renders blank.
    //
    // Fix: if the access token is already expired or within 60s of expiring,
    // force a refresh BEFORE loading data. That closes the morning-blank-app bug.
    let { data: { session } } = await sb.auth.getSession();
    if (session && session.expires_at) {
      const msUntilExpiry = (session.expires_at * 1000) - Date.now();
      if (msUntilExpiry < 60000) {
        console.log('[startup] Access token expired or expiring soon, refreshing before data load');
        const { data: refreshed, error: refreshErr } = await sb.auth.refreshSession();
        if (refreshErr) {
          // Refresh token itself is dead (user was away too long). Clean logout.
          console.error('[startup] Session refresh failed:', refreshErr);
          await sb.auth.signOut().catch(()=>{});
          document.getElementById('appShell').style.display = 'none';
          document.getElementById('loginScreen').style.display = 'flex';
          showAppLoader(false);
          return;
        }
        session = refreshed.session;
      }
    }

    // Cloudflare Access identity cross-check — see verifySessionMatchesCfAccess()
    // in auth.js for the full writeup. Cloudflare Access authenticates the
    // browser at the edge; it has no idea whether the app-level Supabase
    // session already sitting in this browser (via the shared .nulabs.com
    // cookie) actually belongs to the person who just cleared that gate. On a
    // shared machine (e.g. the lab PC), a previous person's still-valid
    // session cookie would otherwise silently carry over to whoever passes
    // Cloudflare Access next. Run this BEFORE loadAllData()/afterLogin() so a
    // mismatched session never gets the chance to render anyone's dashboard.
    if (session?.user && typeof verifySessionMatchesCfAccess === 'function') {
      const sessionOk = await verifySessionMatchesCfAccess(session);
      if (!sessionOk) {
        // Mismatch found and the stale session was already signed out inside
        // verifySessionMatchesCfAccess() — fall through exactly like the
        // "no session" path below.
        document.getElementById('appShell').style.display = 'none';
        document.getElementById('loginScreen').style.display = 'flex';
        showAppLoader(false);
        return;
      }
    }

    if (session?.user) {
      try {
        await loadAllData(); // load data with confirmed valid session
      } catch (loadErr) {
        // Load failed AFTER a valid session — not a config problem, so don't
        // drop the user to the admin setup screen. This is the failure mode
        // that used to render an empty app; now we surface it clearly.
        console.error('[startup] Initial data load failed:', loadErr);
        showAppLoader(false);
        const msg = 'Data failed to load: ' + (loadErr.message || 'unknown error') +
                    '\n\nThis is usually fixed by reloading. Reload now?';
        if (confirm(msg)) window.location.reload();
        return;
      }
      setTimeout(()=>{ if(typeof ittSetW==='function') ittSetW(ittGetW()); },200);

      // Pre-warm the holidays cache for current year + next year so the Home
      // upcoming-holidays card, scheduler stripe, employee card chips, and PTO
      // accrual walk all see the DB-backed list rather than the federal-rule
      // fallback. Fire-and-forget — cache misses fall back synchronously, so
      // we don't block startup waiting for these to complete.
      if (typeof window.loadHolidaysFromDB === 'function') {
        const _hYear = new Date().getFullYear();
        window.loadHolidaysFromDB(_hYear).catch(e =>
          console.warn('[startup] Holiday pre-warm failed for ' + _hYear + ':', e)
        );
        window.loadHolidaysFromDB(_hYear + 1).catch(e =>
          console.warn('[startup] Holiday pre-warm failed for ' + (_hYear+1) + ':', e)
        );
      }

      await afterLogin(session.user);
      if (typeof initRouter === 'function') initRouter();
    } else {
      document.getElementById('appShell').style.display = 'none';
      document.getElementById('loginScreen').style.display = 'flex';
      showAppLoader(false);
    }
  } catch(e) {
    console.error('Startup failed:', e);
    showSetupScreen();
  }
})();

// ============================================================
