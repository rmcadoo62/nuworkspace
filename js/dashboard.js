
// ===== ALL PROJECTS DASHBOARD =====
// ===== ALL PROJECTS DASHBOARD =====
function renderDashboard() {
  const wrap = document.getElementById('dashWrap');
  if (!wrap) return;

  const totalTasks   = taskStore.length;
  const doneTasks    = taskStore.filter(t => t.done).length;
  const overdueTasks = taskStore.filter(t => t.overdue && !t.done).length;
  // Note: computed but not currently displayed anywhere in this file.
  // Includes 'inprogress' alongside 'active' since In Progress jobs are, if
  // anything, more actively worked than plain Active — excluding them would
  // undercount.
  const activeProjCount = projects.filter(p => {
    const info = projectInfo[p.id];
    return !info || info.status === 'active' || info.status === 'inprogress';
  }).length;

  const pct = totalTasks ? Math.round(doneTasks / totalTasks * 100) : 0;

  // Tasks due in next 7 days (not done)
  const now = new Date(); now.setHours(0,0,0,0);
  const in7 = new Date(now); in7.setDate(now.getDate() + 7);
  const dueSoon = taskStore
    .filter(t => {
      if (t.done) return false;
      if (!t.due_raw) return false;
      const d = new Date(t.due_raw + 'T00:00:00');
      return d <= in7;
    })
    .sort((a,b) => new Date(a.due_raw+'T00:00:00') - new Date(b.due_raw+'T00:00:00'))
    .slice(0, 8);

  // Status style map (currently unreferenced in this file — kept in sync
  // with the live status maps elsewhere in case it's wired up later)
  const statusStyle = {
    active:       {label:'Active',        bg:'rgba(76,175,125,0.15)',  color:'#4caf7d'},
    inprogress:   {label:'In Progress',   bg:'rgba(45,212,191,0.15)',  color:'#2dd4bf'},
    'on-hold':    {label:'On Hold',       bg:'rgba(232,162,52,0.15)',  color:'#e8a234'},
    onhold:       {label:'On Hold',       bg:'rgba(232,162,52,0.15)',  color:'#e8a234'},
    complete:     {label:'Complete',      bg:'rgba(91,156,246,0.15)',  color:'#5b9cf6'},
    testcomplete: {label:'Test Complete', bg:'rgba(91,156,246,0.15)',  color:'#5b9cf6'},
    cancelled:    {label:'Cancelled',     bg:'rgba(224,92,92,0.15)',   color:'#e05c5c'},
    closed:       {label:'Closed',        bg:'rgba(85,85,102,0.15)',   color:'#888899'},
    jobprep:      {label:'Procedure',     bg:'rgba(167,139,250,0.15)', color:'#a78bfa'},
    pending:      {label:'Pending',       bg:'rgba(232,162,52,0.15)',  color:'#e8a234'},
    pendretest:   {label:'Pend-Retest',   bg:'rgba(251,146,60,0.15)',  color:'#fb923c'},
  };



  // Due soon rows
  const dueSoonHTML = dueSoon.length === 0
    ? `<div class="dash-empty">No tasks due in the next 7 days.</div>`
    : dueSoon.map(t => {
        const p  = projects.find(x => x.id === t.proj);
        const emp = employees.find(e => e.initials === t.assign || e.id === t.assign);
        const avColor = emp ? emp.color : '#7a7a85';
        const d  = t.due_raw ? new Date(t.due_raw + 'T00:00:00') : null;
        const isOv = d && d < now;
        const dateLabel = d ? d.toLocaleDateString('en-US',{month:'short',day:'numeric'}) : '—';
        return `
          <div class="dash-due-row" onclick="selectProjectById('${t.proj}')">
            <div class="dash-due-proj-dot" style="background:${p ? p.color : '#7a7a85'}"></div>
            <div class="dash-due-name">${t.name}</div>
            ${p ? `<div class="dash-due-proj" style="background:${p.color}18;color:${p.color}">${p.emoji} ${p.name}</div>` : ''}
            <div class="dash-due-assign" style="background:${avColor}">${t.assign || '?'}</div>
            <div class="dash-due-date ${isOv?'overdue':''}">${isOv ? '⚠ ' : ''}${dateLabel}</div>
          </div>`;
      }).join('');

  // Overdue tasks
  const overdueList = taskStore.filter(t => t.overdue && !t.done).slice(0, 6);
  const overdueHTML = overdueList.length === 0
    ? `<div class="dash-empty">&#x1F389; No overdue tasks!</div>`
    : overdueList.map(t => {
        const p = projects.find(x => x.id === t.proj);
        const emp = employees.find(e => e.initials === t.assign);
        const avColor = emp ? emp.color : '#7a7a85';
        return `
          <div class="dash-due-row" onclick="selectProjectById('${t.proj}')">
            <div class="dash-due-proj-dot" style="background:var(--red)"></div>
            <div class="dash-due-name">${t.name}</div>
            ${p ? `<div class="dash-due-proj" style="background:${p.color}18;color:${p.color}">${p.emoji} ${p.name}</div>` : ''}
            <div class="dash-due-assign" style="background:${avColor}">${t.assign || '?'}</div>
            <div class="dash-due-date overdue">${t.due || '—'}</div>
          </div>`;
      }).join('');

  // ── Billed by Month chart data ────────────────────────────────────────
  // billedMonthlyData is the source of truth — it covers ALL projects including closed.
  // It is kept current by the billed_revenue_monthly table in Supabase.
  const totalBilledAllProjects = Object.values(projectInfo).reduce((s, p) => s + (p.billedRevenue||0), 0);
  const BILLED_CHART_MONTHS = 24; // rolling window — adjust here if it gets too crowded
  const monthMap = {};
  for (let i = BILLED_CHART_MONTHS - 1; i >= 0; i--) {
    const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() - i);
    const key = d.getFullYear() + '-' + String(d.getMonth()+1).padStart(2,'0');
    monthMap[key] = { label: d.toLocaleDateString('en-US',{month:'short', year:'2-digit'}), val: window.billedMonthlyData?.[key] || 0 };
  }
  const billedTasks = taskStore.filter(t => t.status === 'billed');
  const todayStr = new Date().toISOString().split('T')[0];
  const chartLabels  = Object.values(monthMap).map(m => m.label);
  const chartData    = Object.values(monthMap).map(m => m.val);
  const chartKeys    = Object.keys(monthMap); // e.g. ['2025-03', ...]
  // Trailing 3-month moving average (includes current month).
  // Month 1 = itself, Month 2 = avg of months 1-2, Month 3+ = full 3-mo avg.
  const movingAvg = chartData.map((_, i) => {
    const start = Math.max(0, i - 2);
    const slice = chartData.slice(start, i + 1);
    return slice.reduce((s, v) => s + v, 0) / slice.length;
  });
  const totalBilled  = chartData[chartData.length - 1] || 0; // current month from chart
  // Note: totalBilledAllProjects is the accurate all-time total across all projects
  // Sum ALL billed tasks directly — not just those with a date
  // Same rule as the Billing Queue (jhBill in job-holds.js), so the two pages always agree:
  // ready = can be billed now; waiting = done, but held (Need Updated PO, Bill When Complete).
  const _doneByJob = {};
  taskStore.forEach(t => {
    if (t.status !== 'complete' || t.revenueType === 'nocharge' || (projectInfo[t.proj]||{}).status === 'closed') return;
    (_doneByJob[t.proj] = _doneByJob[t.proj] || []).push(t);
  });
  let readyToBill = 0, waitingToBill = 0;
  Object.keys(_doneByJob).forEach(projId => {
    const b = jhBill(projId, _doneByJob[projId]);
    readyToBill   += b.ready.reduce((s,t) => s + (t.fixedPrice||0), 0);
    waitingToBill += b.held.reduce((s,h) => s + (h.t.fixedPrice||0), 0);
  });
  const fmt$ = n => '$' + (n||0).toLocaleString('en-US',{minimumFractionDigits:0,maximumFractionDigits:0});

  // ── Quarterly billed data (Jan 2024 → current year) — used by Quarterly view ──
  // Sums billedMonthlyData into Q1–Q4 buckets per year.
  const _qStartYear = 2024;
  const _qEndYear   = new Date().getFullYear();
  const _qYears = [];
  for (let y = _qStartYear; y <= _qEndYear; y++) _qYears.push(y);
  const _qBuckets = { q1: [], q2: [], q3: [], q4: [] };
  _qYears.forEach(y => {
    const sumQ = (m1, m2, m3) =>
      (window.billedMonthlyData?.[y + '-' + String(m1).padStart(2,'0')] || 0) +
      (window.billedMonthlyData?.[y + '-' + String(m2).padStart(2,'0')] || 0) +
      (window.billedMonthlyData?.[y + '-' + String(m3).padStart(2,'0')] || 0);
    _qBuckets.q1.push(sumQ(1,  2,  3));
    _qBuckets.q2.push(sumQ(4,  5,  6));
    _qBuckets.q3.push(sumQ(7,  8,  9));
    _qBuckets.q4.push(sumQ(10, 11, 12));
  });
  // Stash on window so the chart-draw helpers (called from setBilledView too) can read it.
  window._billedChartMonthly   = { labels: chartLabels, data: chartData, keys: chartKeys, movingAvg };
  window._billedChartQuarterly = { years: _qYears, q1: _qBuckets.q1, q2: _qBuckets.q2, q3: _qBuckets.q3, q4: _qBuckets.q4 };

  // Preserve view choice across full re-renders.
  const _savedBilledView = window._billedView || 'monthly';



  // Backlog detail — all non-billed, non-cancelled tasks on open projects
  const backlogDetailTasks = taskStore
    .filter(t => {
      if (t.status === 'billed') return false;
      if (t.status === 'cancelled') return false;
      const proj = projectInfo[t.proj];
      if (proj && proj.status === 'closed') return false;
      const projObj = projects.find(p => p.id === t.proj);
      if (projObj && /^N/i.test((projObj.name||'').trim())) return false; // exclude N jobs
      return true;
    })
    .sort((a,b) => {
      const pA = (projects.find(p=>p.id===a.proj)||{}).name||'', pB = (projects.find(p=>p.id===b.proj)||{}).name||'';
      return pB.localeCompare(pA, undefined, {numeric:true}); // descending by project number
    });

  // Backlog: sum of all task prices excluding billed and cancelled
  const backlogTotal = taskStore.reduce((sum, t) => {
    if (t.status === 'billed') return sum;
    if (t.status === 'cancelled') return sum;
    const proj = projectInfo[t.proj];
    if (proj && proj.status === 'closed') return sum;
    return sum + (parseFloat(t.fixedPrice) || 0);
  }, 0);

  // Backlog by sales category (stored on window so setBacklogView can access it)
  window._backlogByCat = {};
  window._backlogDetailTasks = backlogDetailTasks;
  backlogDetailTasks.forEach(t => {
    const cat = t.salesCat || 'Uncategorized';
    window._backlogByCat[cat] = (window._backlogByCat[cat] || 0) + (t.fixedPrice || 0);
  });

  wrap.innerHTML = `
    <div class="dash-topbar" style="display:flex;align-items:center;margin-bottom:14px">
      <button id="dashRefreshBtn" onclick="refreshDashboard(this)" title="Reload all dashboard data from the server"
        style="margin-left:auto;display:inline-flex;align-items:center;gap:6px;font-size:12px;padding:5px 12px;border-radius:7px;border:1px solid var(--border);background:transparent;color:var(--muted);cursor:pointer;font-family:'DM Sans',sans-serif;font-weight:600">
        <span class="rk-icon" style="display:inline-block;font-size:14px;line-height:1">&#x21BB;</span>
        <span class="rk-label">Refresh</span>
      </button>
    </div>

    <div class="dash-charts-row">
      <div class="dash-chart-card">
        <div class="dash-chart-title"><span>💰</span> Billed Revenue
          <div style="display:flex;gap:4px;margin-left:auto">
            <button id="billedBtnMonthly"   onclick="setBilledView('monthly')"   style="font-size:11px;padding:3px 10px;border-radius:6px;border:1px solid var(--border);background:transparent;color:var(--muted);cursor:pointer;font-family:'DM Sans',sans-serif;font-weight:600">Monthly</button>
            <button id="billedBtnQuarterly" onclick="setBilledView('quarterly')" style="font-size:11px;padding:3px 10px;border-radius:6px;border:1px solid var(--border);background:transparent;color:var(--muted);cursor:pointer;font-family:'DM Sans',sans-serif;font-weight:600">Quarterly</button>
          </div>
          <span style="margin-left:12px;font-size:13px;font-family:monospace;color:var(--green);letter-spacing:0;text-transform:none;font-weight:700">${fmt$(totalBilled)} this month</span><span style="font-size:11px;font-family:'JetBrains Mono',monospace;color:#c084fc;letter-spacing:0;text-transform:none;font-weight:600;margin-left:12px">${fmt$(readyToBill)} ready to bill</span>${waitingToBill ? `<span style="font-size:11px;font-family:'JetBrains Mono',monospace;color:var(--amber);letter-spacing:0;text-transform:none;font-weight:600;margin-left:12px" title="Done, but on hold. See Waiting to bill in the Billing Queue.">${fmt$(waitingToBill)} waiting</span>` : ''}</div>
        <canvas id="billedByMonthChart" height="110"></canvas>
      </div>
    </div>


    <div class="dash-charts-row" style="margin-top:20px">
      <div class="dash-chart-card" style="display:flex;flex-direction:column;align-items:center;padding-bottom:12px">
        <div class="dash-chart-title" style="width:100%">
          <span>📦</span> Backlog
          <span style="margin-left:8px;font-family:monospace;font-size:15px;color:var(--text);letter-spacing:0;text-transform:none;font-weight:700">${fmt$(backlogTotal)}</span>
          <span style="font-size:11px;color:var(--muted);letter-spacing:0;text-transform:none;font-weight:400;margin-left:6px">excl. billed</span>
          <div style="display:flex;gap:4px;margin-left:auto">
            <button id="backlogBtnChart" onclick="setBacklogView('chart')" style="font-size:11px;padding:3px 10px;border-radius:6px;border:1px solid var(--amber-dim);background:var(--amber-glow);color:var(--amber);cursor:pointer;font-family:'DM Sans',sans-serif;font-weight:600">Chart</button>
            <button id="backlogBtnSummary" onclick="setBacklogView('summary')" style="font-size:11px;padding:3px 10px;border-radius:6px;border:1px solid var(--border);background:transparent;color:var(--muted);cursor:pointer;font-family:'DM Sans',sans-serif;font-weight:600">Summary</button>
            <button id="backlogBtnDetail" onclick="setBacklogView('detail')" style="font-size:11px;padding:3px 10px;border-radius:6px;border:1px solid var(--border);background:transparent;color:var(--muted);cursor:pointer;font-family:'DM Sans',sans-serif;font-weight:600">Detail</button>
            <button id="backlogBtnCategory" onclick="setBacklogView('category')" style="font-size:11px;padding:3px 10px;border-radius:6px;border:1px solid var(--border);background:transparent;color:var(--muted);cursor:pointer;font-family:'DM Sans',sans-serif;font-weight:600">By Category</button>
          </div>
        </div>
        <div id="backlogChartWrap" style="display:flex;flex-direction:column;align-items:center;width:100%">
          <canvas id="backlogGaugeChart" width="400" height="210" style="display:block;margin:0 auto"></canvas>
          <div style="display:flex;gap:24px;margin-top:-8px;font-size:11px;color:var(--muted)">
            <span style="display:flex;align-items:center;gap:5px"><span style="width:10px;height:10px;border-radius:2px;background:#e05c5c;display:inline-block"></span>$0 – $1M</span>
            <span style="display:flex;align-items:center;gap:5px"><span style="width:10px;height:10px;border-radius:2px;background:#4caf7d;display:inline-block"></span>$1M – $2M</span>
          </div>
        </div>
        <div id="backlogSummaryWrap" style="display:none;max-height:400px;overflow-y:scroll;width:100%">
          ${(() => {
            const projMap = {};
            backlogDetailTasks.forEach(t => {
              const p = projects.find(x=>x.id===t.proj);
              const key = t.proj;
              if (!projMap[key]) projMap[key] = {proj:p, tasks:[], total:0};
              projMap[key].tasks.push(t);
              projMap[key].total += (t.fixedPrice||0);
            });
            const rows = Object.values(projMap).sort((a,b)=>((b.proj?.name||'').localeCompare(a.proj?.name||'', undefined, {numeric:true})));
            if (!rows.length) return '<div style="padding:24px;text-align:center;color:var(--muted)">No backlog.</div>';
            return '<table style="width:100%;border-collapse:collapse;font-size:12px">'+
              '<thead><tr style="border-bottom:2px solid var(--border);position:sticky;top:0;background:var(--surface)">'+
              '<th style="text-align:left;padding:8px 12px;font-size:10px;font-weight:600;letter-spacing:.8px;text-transform:uppercase;color:var(--muted)">Project</th>'+
              '<th style="text-align:right;padding:8px 12px;font-size:10px;font-weight:600;letter-spacing:.8px;text-transform:uppercase;color:var(--muted)"># Tasks</th>'+
              '<th style="text-align:right;padding:8px 12px;font-size:10px;font-weight:600;letter-spacing:.8px;text-transform:uppercase;color:var(--muted)">Total</th>'+
              '</tr></thead><tbody>'+
              rows.map((r,i)=>
                '<tr style="border-bottom:1px solid var(--border);background:'+(i%2===1?'var(--surface2)':'')+'">'+
                '<td style="padding:7px 12px;color:var(--text)">'+(r.proj?r.proj.emoji+' '+r.proj.name:'—')+'</td>'+
                '<td style="padding:7px 12px;text-align:right;color:var(--muted)">'+r.tasks.length+'</td>'+
                '<td style="padding:7px 12px;text-align:right;font-family:monospace;font-weight:700;color:var(--green)">'+fmt$(r.total)+'</td>'+
                '</tr>'
              ).join('')+
              '</tbody></table>';
          })()}
        </div>
        <div id="backlogDetailWrap" style="display:none;max-height:400px;overflow-y:scroll;width:100%">
          ${(() => {
            const projMap2 = {};
            backlogDetailTasks.forEach(t => {
              const key = t.proj;
              if (!projMap2[key]) projMap2[key] = {proj:projects.find(x=>x.id===t.proj), tasks:[], total:0};
              projMap2[key].tasks.push(t);
              projMap2[key].total += (t.fixedPrice||0);
            });
            const rows2 = Object.values(projMap2).sort((a,b)=>((b.proj?.name||'').localeCompare(a.proj?.name||'', undefined, {numeric:true})));
            if (!rows2.length) return '<div style="padding:24px;text-align:center;color:var(--muted)">No backlog.</div>';
            const statusColors = {new:'var(--muted)',inprogress:'var(--green)',complete:'var(--blue)',cancelled:'var(--amber)',prohold:'var(--amber)'};
            return '<table style="width:100%;border-collapse:collapse;font-size:12px">'+
              '<thead><tr style="border-bottom:2px solid var(--border);position:sticky;top:0;background:var(--surface)">'+
              '<th style="text-align:left;padding:8px 12px;font-size:10px;font-weight:600;letter-spacing:.8px;text-transform:uppercase;color:var(--muted)">Project / Task</th>'+
              '<th style="text-align:left;padding:8px 12px;font-size:10px;font-weight:600;letter-spacing:.8px;text-transform:uppercase;color:var(--muted)">Cat</th>'+
              '<th style="text-align:left;padding:8px 12px;font-size:10px;font-weight:600;letter-spacing:.8px;text-transform:uppercase;color:var(--muted)">Status</th>'+
              '<th style="text-align:right;padding:8px 12px;font-size:10px;font-weight:600;letter-spacing:.8px;text-transform:uppercase;color:var(--muted)">Price</th>'+
              '</tr></thead><tbody>'+
              rows2.map(r => {
                return '<tr style="background:var(--surface2);border-bottom:1px solid var(--border)">'+
                  '<td colspan="3" style="padding:8px 12px;font-weight:700;color:var(--text)">'+(r.proj?r.proj.emoji+' '+r.proj.name:'—')+'</td>'+
                  '<td style="padding:8px 12px;text-align:right;font-family:monospace;font-weight:700;color:var(--green)">'+fmt$(r.total)+'</td>'+
                  '</tr>'+
                  r.tasks.map(t =>
                    '<tr style="border-bottom:1px solid var(--border)">'+
                    '<td style="padding:5px 12px 5px 24px;color:var(--text);font-size:11px">'+t.name+'</td>'+
                    '<td style="padding:5px 12px;color:var(--amber);font-weight:600;font-size:11px">'+(t.salesCat||'—')+'</td>'+
                    '<td style="padding:5px 12px"><span style="font-size:10px;padding:2px 6px;border-radius:4px;background:'+(statusColors[t.status]||'var(--muted)')+'22;color:'+(statusColors[t.status]||'var(--muted)')+'">'+t.status+'</span></td>'+
                    '<td style="padding:5px 12px;text-align:right;font-family:monospace;color:var(--green);font-size:11px">'+(t.fixedPrice>0?fmt$(t.fixedPrice):'—')+'</td>'+
                    '</tr>'
                  ).join('');
              }).join('')+
              '</tbody></table>';
          })()}
        </div>
        <div id="backlogCategoryWrap" style="display:none;width:100%">
          <canvas id="backlogByCatChart" height="120"></canvas>
          <div id="backlogCatTable" style="max-height:340px;overflow-y:scroll;width:100%;margin-top:8px"></div>
        </div>
      </div>
    </div>

  `;
  // Draw chart after DOM renders
  setTimeout(() => {
    const canv = document.getElementById('billedByMonthChart');
    if (!canv || typeof Chart === 'undefined') return;


    // Destroy existing chart instance if any
    const existing = Chart.getChart(canv);
    if (existing) existing.destroy();

    // Dispatch to the right chart-draw helper based on saved view (Monthly default).
    // Helper functions defined at module scope below.
    setBilledView(_savedBilledView);

  ////// ── Backlog gauge (Sales by Category moved to its own Admin page 11/5/2026) ──
  setTimeout(() => {


    // ── Backlog Gauge ──
    window._drawBacklogGauge = function() {
      const c = document.getElementById('backlogGaugeChart');
      if (!c) return;
      // Destroy any existing Chart.js instance
      const existing = Chart.getChart(c);
      if (existing) existing.destroy();

      const W = c.width, H = c.height;
      const ctx = c.getContext('2d');
      ctx.clearRect(0, 0, W, H);

      const MAX1 = 1000000, MAX2 = 2000000;
      const val = backlogTotal;
      const pct = Math.min(val / MAX2, 1);

      const cx = W / 2, cy = H - 20;
      const r = Math.min(W, H * 2) / 2 - 30;
      const startA = Math.PI, endA = 0; // left to right

      // Background arc
      ctx.beginPath();
      ctx.arc(cx, cy, r, Math.PI, 0, false);
      ctx.lineWidth = 28;
      ctx.strokeStyle = 'rgba(128,128,140,0.15)';
      ctx.stroke();

      // Red segment (0 to $1M)
      const midA = Math.PI * (1 - 0.5); // 50% = $1M
      const valA  = Math.PI * (1 - pct);
      ctx.beginPath();
      ctx.arc(cx, cy, r, Math.PI, pct <= 0.5 ? valA : midA, false);
      ctx.lineWidth = 28;
      ctx.strokeStyle = '#e05c5c';
      ctx.stroke();

      // Green segment ($1M to value)
      if (pct > 0.5) {
        ctx.beginPath();
        ctx.arc(cx, cy, r, midA, valA, false);
        ctx.lineWidth = 28;
        ctx.strokeStyle = '#4caf7d';
        ctx.stroke();
      }

      // Tick labels
      const ticks = [{p:0,lbl:'$0'},{p:0.5,lbl:'$1M'},{p:1,lbl:'$2M'}];
      ticks.forEach(({p, lbl}) => {
        const a = Math.PI * (1 - p);
        const tx = cx + Math.cos(a) * (r + 22);
        const ty = cy - Math.sin(a) * (r + 22);
        ctx.save();
        ctx.fillStyle = '#9a9aaa';
        ctx.font = '600 11px DM Sans,sans-serif';
        ctx.textAlign = p === 0 ? 'right' : p === 1 ? 'left' : 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(lbl, tx, ty);
        ctx.restore();
      });

      // Needle
      const needleA = Math.PI * (1 - pct);
      const needleLen = r - 16;
      const nx = cx + Math.cos(needleA) * needleLen;
      const ny = cy - Math.sin(needleA) * needleLen;
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(needleA + Math.PI/2) * 5, cy - Math.sin(needleA + Math.PI/2) * 5);
      ctx.lineTo(nx, ny);
      ctx.lineTo(cx + Math.cos(needleA - Math.PI/2) * 5, cy - Math.sin(needleA - Math.PI/2) * 5);
      ctx.closePath();
      ctx.fillStyle = '#e8e8f0';
      ctx.shadowColor = 'rgba(0,0,0,0.4)';
      ctx.shadowBlur = 5;
      ctx.fill();
      ctx.restore();

      // Hub
      ctx.beginPath();
      ctx.arc(cx, cy, 10, 0, Math.PI * 2);
      ctx.fillStyle = '#e8e8f0';
      ctx.fill();

      // Value label
      const lbl = val >= 1000000 ? '$' + (val/1000000).toFixed(2) + 'M' : '$' + Math.round(val).toLocaleString();
      ctx.save();
      ctx.fillStyle = val < MAX1 ? '#e05c5c' : '#4caf7d';
      ctx.font = 'bold 15px DM Sans,sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'bottom';
      ctx.fillText(lbl, cx, cy - r * 0.3);
      ctx.restore();
    };
    window._drawBacklogGauge();
  }, 120);

  // ── Booking Report chart ─────────────────────────────────────────────
  setTimeout(() => {
    const bookCanv = document.getElementById('bookingByCatChart');
    if (!bookCanv || typeof Chart === 'undefined' || !window._bookingCats?.length) return;
    const existingB = Chart.getChart(bookCanv);
    if (existingB) existingB.destroy();
    const COLORS = ['#5b9cf6','#a78bfa','#e8a234','#4caf7d','#e05c5c','#f472b6',
                    '#34d399','#fb923c','#60a5fa','#c084fc','#facc15','#2dd4bf'];
    const byCat = window._bookingByCat || {};
    const cats  = window._bookingCats  || [];
    new Chart(bookCanv, {
      type: 'bar',
      data: {
        labels: cats,
        datasets: [{ data: cats.map(c => byCat[c]),
          backgroundColor: cats.map((_,i) => COLORS[i%COLORS.length]+'cc'),
          borderColor:     cats.map((_,i) => COLORS[i%COLORS.length]),
          borderWidth:1, borderRadius:4 }]
      },
      options: {
        responsive:true,
        plugins:{ legend:{display:false}, tooltip:{ callbacks:{ label: ctx => ' $'+ctx.parsed.y.toLocaleString('en-US',{minimumFractionDigits:0,maximumFractionDigits:0}) } } },
        scales:{
          x:{ ticks:{color:'var(--muted)',font:{size:11}}, grid:{color:'rgba(128,128,128,0.1)'} },
          y:{ ticks:{color:'var(--muted)',font:{size:11}, callback: v=>'$'+(v>=1000?(v/1000).toFixed(0)+'k':v)}, grid:{color:'rgba(128,128,128,0.1)'} }
        }
      }
    });
  }, 150);

}, 80);
}

function _setView3(prefix, view) {
  const views = ['chart','summary','detail'];
  views.forEach(v => {
    const wrap = document.getElementById(prefix + v.charAt(0).toUpperCase()+v.slice(1) + 'Wrap');
    const btn  = document.getElementById(prefix + 'Btn' + v.charAt(0).toUpperCase()+v.slice(1));
    if (wrap) wrap.style.display = v === view ? '' : 'none';
    if (btn) {
      const active = v === view;
      btn.style.background   = active ? 'var(--amber-glow)' : 'transparent';
      btn.style.color        = active ? 'var(--amber)' : 'var(--muted)';
      btn.style.borderColor  = active ? 'var(--amber-dim)' : 'var(--border)';
    }
  });
  // For backlog chart, destroy and redraw fresh so canvas sizes correctly
  if (prefix === 'backlog' && view === 'chart') {
    setTimeout(() => {
      if (typeof _drawBacklogGauge === 'function') _drawBacklogGauge();
    }, 50);
  }
}
function setSalesView(view)   { window._salesView = view; _setView3('sales', view); }

function setBacklogView(view) {
  const views = ['chart','summary','detail','category'];
  views.forEach(v => {
    const wrap = document.getElementById('backlog' + v.charAt(0).toUpperCase()+v.slice(1) + 'Wrap');
    const btn  = document.getElementById('backlogBtn' + v.charAt(0).toUpperCase()+v.slice(1));
    if (wrap) wrap.style.display = v === view ? '' : 'none';
    if (btn) {
      const active = v === view;
      btn.style.background  = active ? 'var(--amber-glow)' : 'transparent';
      btn.style.color       = active ? 'var(--amber)' : 'var(--muted)';
      btn.style.borderColor = active ? 'var(--amber-dim)' : 'var(--border)';
    }
  });
  if (view === 'chart') {
    setTimeout(() => { if (typeof _drawBacklogGauge === 'function') _drawBacklogGauge(); }, 50);
  }
  if (view === 'category') {
    // Reset any previous category filter when entering this view
    window._backlogCatFilter = null;
    setTimeout(() => _renderBacklogCategory(), 50);
  }
}

// ── Backlog By Category — chart with click-to-filter drill-down ─────────
function _renderBacklogCategory() {
  const COLORS = ['#5b9cf6','#a78bfa','#e8a234','#4caf7d','#e05c5c','#f472b6',
                  '#34d399','#fb923c','#60a5fa','#c084fc','#facc15','#2dd4bf'];
  const fmt$ = n => '$' + (n||0).toLocaleString('en-US',{minimumFractionDigits:0,maximumFractionDigits:0});
  const byCat = window._backlogByCat || {};
  const tasks = window._backlogDetailTasks || [];
  const cats  = Object.keys(byCat).sort((a,b) => byCat[b] - byCat[a]);
  const filterCat = window._backlogCatFilter || null;

  // Draw bar chart with onClick handler
  const canv = document.getElementById('backlogByCatChart');
  if (canv && typeof Chart !== 'undefined') {
    const existing = Chart.getChart(canv);
    if (existing) existing.destroy();
    if (cats.length) {
      // Per-bar styling: dim non-selected bars when a filter is active
      const bgColors = cats.map((c,i) => {
        const base = COLORS[i % COLORS.length];
        if (!filterCat) return base + 'cc';
        return c === filterCat ? base + 'ff' : base + '33';
      });
      const borderColors = cats.map((c,i) => {
        const base = COLORS[i % COLORS.length];
        return (!filterCat || c === filterCat) ? base : base + '55';
      });
      const borderWidths = cats.map(c => c === filterCat ? 3 : 1);

      new Chart(canv, {
        type: 'bar',
        data: {
          labels: cats,
          datasets: [{ data: cats.map(c => byCat[c]),
            backgroundColor: bgColors,
            borderColor: borderColors,
            borderWidth: borderWidths,
            borderRadius: 4
          }]
        },
        options: {
          responsive: true,
          animation: false,
          onClick: (evt, els) => {
            if (!els.length) return;
            const i = els[0].index;
            if (typeof window._setBacklogCatFilter === 'function') {
              window._setBacklogCatFilter(cats[i]);
            }
          },
          onHover: (evt, els) => {
            if (evt && evt.native && evt.native.target) {
              evt.native.target.style.cursor = els.length ? 'pointer' : 'default';
            }
          },
          plugins: {
            legend: { display: false },
            tooltip: { callbacks: { label: ctx => ' ' + fmt$(ctx.parsed.y) } }
          },
          scales: {
            x: { ticks:{color:'var(--muted)',font:{size:11}}, grid:{color:'rgba(128,128,128,0.1)'} },
            y: { ticks:{color:'var(--muted)',font:{size:11}, callback: v=>'$'+(v>=1000?(v/1000).toFixed(0)+'k':v)}, grid:{color:'rgba(128,128,128,0.1)'} }
          }
        }
      });
    }
  }

  // Build / re-render table beneath the chart
  const tableEl = document.getElementById('backlogCatTable');
  if (!tableEl) return;
  if (!cats.length) {
    tableEl.innerHTML = '<div style="padding:24px;text-align:center;color:var(--muted)">No backlog.</div>';
    return;
  }

  // Group tasks by category
  const tasksByCat = {};
  tasks.forEach(t => {
    const cat = t.salesCat || 'Uncategorized';
    if (!tasksByCat[cat]) tasksByCat[cat] = [];
    tasksByCat[cat].push(t);
  });
  const statusColors = {new:'var(--muted)',inprogress:'var(--green)',complete:'var(--blue)',cancelled:'var(--amber)',prohold:'var(--amber)'};

  // Filter pill (shown when a category is selected)
  const pillHtml = filterCat
    ? '<div style="display:flex;align-items:center;gap:8px;padding:8px 12px;margin-bottom:8px;background:var(--amber-glow);border:1px solid var(--amber-dim);border-radius:6px">'+
        '<span style="font-size:10px;color:var(--muted);text-transform:uppercase;letter-spacing:.5px;font-weight:600">Filtered</span>'+
        '<span style="font-size:13px;color:var(--amber);font-weight:700">'+filterCat+'</span>'+
        '<span style="font-size:11px;color:var(--muted)">'+(tasksByCat[filterCat]||[]).length+' task'+((tasksByCat[filterCat]||[]).length!==1?'s':'')+' • '+fmt$(byCat[filterCat]||0)+'</span>'+
        '<button onclick="_clearBacklogCatFilter()" style="margin-left:auto;font-size:11px;padding:3px 10px;border-radius:5px;border:1px solid var(--amber-dim);background:transparent;color:var(--amber);cursor:pointer;font-family:\'DM Sans\',sans-serif;font-weight:600">✕ Clear</button>'+
      '</div>'
    : '<div style="font-size:11px;color:var(--muted);margin-bottom:6px;font-style:italic">Click a bar above to filter to one category.</div>';

  // Pick which categories to display in the table
  const visibleCats  = filterCat ? [filterCat] : cats;
  const visibleTotal = visibleCats.reduce((s,c) => s + (byCat[c]||0), 0);

  const taskRow = t => {
    const p = (typeof projects !== 'undefined') ? projects.find(x => x.id === t.proj) : null;
    const projLabel = p ? (p.emoji + ' ' + p.name) : '—';
    const projCell = p
      ? '<td style="padding:5px 12px;font-size:11px"><span onclick="_openProjectFromDash(\''+p.id+'\')" style="color:var(--blue);cursor:pointer;text-decoration:underline;text-decoration-color:transparent;transition:text-decoration-color .15s" onmouseover="this.style.textDecorationColor=\'var(--blue)\'" onmouseout="this.style.textDecorationColor=\'transparent\'">'+projLabel+'</span></td>'
      : '<td style="padding:5px 12px;color:var(--muted);font-size:11px">—</td>';
    return '<tr style="border-bottom:1px solid var(--border)">'+
      '<td style="padding:5px 12px 5px 24px;color:var(--text);font-size:11px">'+t.name+'</td>'+
      projCell+
      '<td style="padding:5px 12px"><span style="font-size:10px;padding:2px 6px;border-radius:4px;background:'+(statusColors[t.status]||'var(--muted)')+'22;color:'+(statusColors[t.status]||'var(--muted)')+'">'+t.status+'</span></td>'+
      '<td style="padding:5px 12px;text-align:right;font-family:monospace;color:var(--green);font-size:11px">'+(t.fixedPrice>0?fmt$(t.fixedPrice):'—')+'</td>'+
    '</tr>';
  };

  const tableHtml = '<table style="width:100%;border-collapse:collapse;font-size:12px">'+
    '<thead><tr style="border-bottom:2px solid var(--border);position:sticky;top:0;background:var(--surface)">'+
    '<th style="text-align:left;padding:8px 12px;font-size:10px;font-weight:600;letter-spacing:.8px;text-transform:uppercase;color:var(--muted)">Category / Task</th>'+
    '<th style="text-align:left;padding:8px 12px;font-size:10px;font-weight:600;letter-spacing:.8px;text-transform:uppercase;color:var(--muted)">Project</th>'+
    '<th style="text-align:left;padding:8px 12px;font-size:10px;font-weight:600;letter-spacing:.8px;text-transform:uppercase;color:var(--muted)">Status</th>'+
    '<th style="text-align:right;padding:8px 12px;font-size:10px;font-weight:600;letter-spacing:.8px;text-transform:uppercase;color:var(--muted)">Price</th>'+
    '</tr></thead><tbody>'+
    visibleCats.map(cat => {
      const ctasks = tasksByCat[cat] || [];
      const total  = byCat[cat] || 0;
      return '<tr style="background:var(--surface2);border-bottom:1px solid var(--border)">'+
        '<td colspan="3" style="padding:8px 12px;font-weight:700;color:var(--amber)">'+cat+'</td>'+
        '<td style="padding:8px 12px;text-align:right;font-family:monospace;font-weight:700;color:var(--amber)">'+fmt$(total)+'</td>'+
        '</tr>'+
        ctasks.map(taskRow).join('');
    }).join('')+
    '<tr style="border-top:2px solid var(--border);background:var(--surface2)">'+
    '<td colspan="3" style="padding:8px 12px;font-weight:700;color:var(--text)">'+(filterCat?'Filtered Total':'Total')+'</td>'+
    '<td style="padding:8px 12px;text-align:right;font-family:monospace;font-weight:700;color:var(--green)">'+fmt$(visibleTotal)+'</td>'+
    '</tr></tbody></table>';

  tableEl.innerHTML = pillHtml + tableHtml;
}

// Toggle filter (click same bar twice to clear)
window._setBacklogCatFilter = function(cat) {
  window._backlogCatFilter = (window._backlogCatFilter === cat) ? null : cat;
  _renderBacklogCategory();
};

// Clear filter (used by the ✕ button on the filter pill)
window._clearBacklogCatFilter = function() {
  window._backlogCatFilter = null;
  _renderBacklogCategory();
};

// Navigate to a project from a dashboard table cell
window._openProjectFromDash = function(id) {
  const n = document.getElementById('navProjects');
  if (n) n.click();
  setTimeout(() => { if (typeof selectProject === 'function') selectProject(id); }, 50);
};



// ===== SALES BY CATEGORY (Admin page) =====
// Moved off the Dashboard 11/5/2026: now its own Admin page (#salesbycat), gated by
// view_rpt_salescat. Chart and Summary read window.billedCatData (all projects,
// including closed); Detail lists this year's billed tasks from taskStore.
function renderSalesByCategory() {
  const wrap = document.getElementById('salesCatWrap');
  if (!wrap) return;
  const fmt$ = n => '$' + (n||0).toLocaleString('en-US',{minimumFractionDigits:0,maximumFractionDigits:0});

  // Sales by Category detail — billed tasks this year by category and project
  const curYearStr = new Date().getFullYear().toString();
  const salesDetailTasks = taskStore
    .filter(t => t.status === 'billed' && (t.billedDate||'').slice(0,4) === curYearStr)
    .sort((a,b) => {
      const catA = a.salesCat||'?', catB = b.salesCat||'?';
      if (catA !== catB) return catA.localeCompare(catB);
      const pA = (projects.find(p=>p.id===a.proj)||{}).name||'', pB = (projects.find(p=>p.id===b.proj)||{}).name||'';
      return pA.localeCompare(pB);
    });

  wrap.innerHTML = `
      <div class="dash-chart-card">
        <div class="dash-chart-title">
          <span>📊</span> Sales by Category
          <div style="display:flex;gap:4px;margin-left:auto">
            <button id="salesBtnChart" onclick="setSalesView('chart')" style="font-size:11px;padding:3px 10px;border-radius:6px;border:1px solid var(--amber-dim);background:var(--amber-glow);color:var(--amber);cursor:pointer;font-family:'DM Sans',sans-serif;font-weight:600">Chart</button>
            <button id="salesBtnSummary" onclick="setSalesView('summary')" style="font-size:11px;padding:3px 10px;border-radius:6px;border:1px solid var(--border);background:transparent;color:var(--muted);cursor:pointer;font-family:'DM Sans',sans-serif;font-weight:600">Summary</button>
            <button id="salesBtnDetail" onclick="setSalesView('detail')" style="font-size:11px;padding:3px 10px;border-radius:6px;border:1px solid var(--border);background:transparent;color:var(--muted);cursor:pointer;font-family:'DM Sans',sans-serif;font-weight:600">Detail</button>
          </div>
        </div>
        <div id="salesChartWrap"><canvas id="salesByCatChart" height="140"></canvas></div>
        <div id="salesSummaryWrap" style="display:none;max-height:400px;overflow-y:scroll">
          ${(() => {
            const curYearStr2 = new Date().getFullYear().toString();
            const mnths = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
            const catRows = {};
            Object.entries(window.billedCatData||{}).forEach(([ym,cats]) => {
              if (ym.slice(0,4) !== curYearStr2) return;
              const mo = parseInt(ym.slice(5,7))-1;
              Object.entries(cats).forEach(([cat,amt]) => {
                if (!catRows[cat]) catRows[cat] = {months:{}, total:0};
                catRows[cat].months[mo] = (catRows[cat].months[mo]||0)+amt;
                catRows[cat].total += amt;
              });
            });
            const sortedCats2 = Object.entries(catRows).sort((a,b)=>b[1].total-a[1].total);
            const activeMos = [...new Set(Object.values(catRows).flatMap(r=>Object.keys(r.months).map(Number)))].sort((a,b)=>a-b);
            if (!sortedCats2.length) return '<div style="padding:24px;text-align:center;color:var(--muted)">No billed data this year.</div>';
            return '<table style="width:100%;border-collapse:collapse;font-size:12px">'+
              '<thead><tr style="border-bottom:2px solid var(--border);position:sticky;top:0;background:var(--surface)">'+
              '<th style="text-align:left;padding:8px 12px;font-size:10px;font-weight:600;letter-spacing:.8px;text-transform:uppercase;color:var(--muted)">Cat</th>'+
              activeMos.map(m=>'<th style="text-align:right;padding:8px 12px;font-size:10px;font-weight:600;letter-spacing:.8px;text-transform:uppercase;color:var(--muted)">'+mnths[m]+'</th>').join('')+
              '<th style="text-align:right;padding:8px 12px;font-size:10px;font-weight:600;letter-spacing:.8px;text-transform:uppercase;color:var(--amber)">Total</th>'+
              '</tr></thead><tbody>'+
              sortedCats2.map(([cat,row],i)=>
                '<tr style="border-bottom:1px solid var(--border);background:'+(i%2===1?'var(--surface2)':'')+'">'+
                '<td style="padding:7px 12px;font-weight:600;color:var(--amber)">'+cat+'</td>'+
                activeMos.map(m=>'<td style="padding:7px 12px;text-align:right;font-family:monospace;color:var(--muted)">'+(row.months[m]?fmt$(row.months[m]):'—')+'</td>').join('')+
                '<td style="padding:7px 12px;text-align:right;font-family:monospace;font-weight:700;color:var(--text)">'+fmt$(row.total)+'</td>'+
                '</tr>'
              ).join('')+
              '</tbody></table>';
          })()}
        </div>
        <div id="salesDetailWrap" style="display:none;max-height:400px;overflow-y:scroll">
          ${(() => {
            const mnthNames = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
            const byCatMonth = {};
            salesDetailTasks.forEach(t => {
              const cat = t.salesCat||'—';
              const mo = t.billedDate ? mnthNames[parseInt(t.billedDate.slice(5,7))-1]+' '+t.billedDate.slice(0,4) : 'Unknown';
              if (!byCatMonth[cat]) byCatMonth[cat] = {};
              if (!byCatMonth[cat][mo]) byCatMonth[cat][mo] = [];
              byCatMonth[cat][mo].push(t);
            });
            const sortedCats3 = Object.keys(byCatMonth).sort();
            if (!sortedCats3.length) return '<div style="padding:24px;text-align:center;color:var(--muted)">No billed data this year.</div>';
            return '<table style="width:100%;border-collapse:collapse;font-size:12px">'+
              '<thead><tr style="border-bottom:2px solid var(--border);position:sticky;top:0;background:var(--surface)">'+
              '<th style="text-align:left;padding:8px 12px;font-size:10px;font-weight:600;letter-spacing:.8px;text-transform:uppercase;color:var(--muted)">Cat / Month / Task</th>'+
              '<th style="text-align:left;padding:8px 12px;font-size:10px;font-weight:600;letter-spacing:.8px;text-transform:uppercase;color:var(--muted)">Project</th>'+
              '<th style="text-align:left;padding:8px 12px;font-size:10px;font-weight:600;letter-spacing:.8px;text-transform:uppercase;color:var(--muted)">Billed Date</th>'+
              '<th style="text-align:right;padding:8px 12px;font-size:10px;font-weight:600;letter-spacing:.8px;text-transform:uppercase;color:var(--muted)">Price</th>'+
              '</tr></thead><tbody>'+
              sortedCats3.map(cat => {
                const months = Object.keys(byCatMonth[cat]).sort();
                const catTotal = months.flatMap(m=>byCatMonth[cat][m]).reduce((s,t)=>s+(t.fixedPrice||0),0);
                return '<tr style="background:var(--surface2);border-bottom:1px solid var(--border)">'+
                  '<td colspan="3" style="padding:8px 12px;font-weight:700;color:var(--amber);font-size:12px">Cat '+cat+'</td>'+
                  '<td style="padding:8px 12px;text-align:right;font-family:monospace;font-weight:700;color:var(--amber)">'+fmt$(catTotal)+'</td>'+
                  '</tr>'+
                  months.map(mo => {
                    const tasks = byCatMonth[cat][mo];
                    const moTotal = tasks.reduce((s,t)=>s+(t.fixedPrice||0),0);
                    return '<tr style="background:rgba(128,128,128,0.05);border-bottom:1px solid var(--border)">'+
                      '<td style="padding:6px 12px 6px 24px;font-weight:600;color:var(--muted);font-size:11px">'+mo+'</td>'+
                      '<td colspan="2"></td>'+
                      '<td style="padding:6px 12px;text-align:right;font-family:monospace;color:var(--muted);font-size:11px">'+fmt$(moTotal)+'</td>'+
                      '</tr>'+
                      tasks.map(t => {
                        const p = projects.find(x=>x.id===t.proj);
                        return '<tr style="border-bottom:1px solid var(--border)">'+
                          '<td style="padding:5px 12px 5px 36px;color:var(--text);font-size:11px">'+t.name+'</td>'+
                          '<td style="padding:5px 12px;color:var(--muted);font-size:11px">'+(p?p.emoji+' '+p.name:'—')+'</td>'+
                          '<td style="padding:5px 12px;color:var(--muted);font-size:11px">'+(t.billedDate||'—')+'</td>'+
                          '<td style="padding:5px 12px;text-align:right;font-family:monospace;color:var(--blue);font-size:11px">'+(t.fixedPrice>0?fmt$(t.fixedPrice):'—')+'</td>'+
                        '</tr>';
                      }).join('');
                  }).join('');
              }).join('')+
              '</tbody></table>';
          })()}
        </div>
      </div>
  `;

  const _savedSalesView = window._salesView || 'chart';
  setTimeout(() => {
    const catCanv = document.getElementById('salesByCatChart');
    if (catCanv && typeof Chart !== 'undefined') {
      const existing2 = Chart.getChart(catCanv);
      if (existing2) existing2.destroy();
  
      // Use billedCatData for accurate totals across ALL projects including closed
      const curYear = new Date().getFullYear();
      // Build catTotals and per-month per-cat from billedCatData
      const catTotals = {};
      const catMonthData = {}; // { cat: { month: amount } }
      Object.entries(window.billedCatData || {}).forEach(([ym, cats]) => {
        const yr = parseInt(ym.slice(0,4));
        const mo = parseInt(ym.slice(5,7)) - 1; // 0-based month
        if (yr !== curYear) return;
        Object.entries(cats).forEach(([cat, amt]) => {
          catTotals[cat] = (catTotals[cat]||0) + amt;
          if (!catMonthData[cat]) catMonthData[cat] = {};
          catMonthData[cat][mo] = (catMonthData[cat][mo]||0) + amt;
        });
      });
  
      // Month colors Jan–Dec
      const monthColors = [
        'rgba(91,156,246,0.85)',   // Jan — blue
        'rgba(124,92,191,0.85)',   // Feb — purple
        'rgba(76,175,125,0.85)',   // Mar — green
        'rgba(251,146,60,0.85)',   // Apr — orange
        'rgba(232,162,52,0.85)',   // May — amber
        'rgba(224,92,92,0.85)',    // Jun — red
        'rgba(52,211,153,0.85)',   // Jul — teal
        'rgba(167,139,250,0.85)',  // Aug — lavender
        'rgba(251,191,36,0.85)',   // Sep — yellow
        'rgba(156,163,175,0.85)',  // Oct — grey
        'rgba(249,115,22,0.85)',   // Nov — deep orange
        'rgba(59,130,246,0.85)',   // Dec — bright blue
      ];
      const monthNames = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
      const _todayMonth = new Date().getMonth(); // 0-based
  
      const sortedCats = Object.entries(catTotals).sort((a,b) => b[1]-a[1]).map(([k]) => k);
  
      // Build one dataset per month (only months up to current)
      const datasets = [];
      for (let m = 0; m <= _todayMonth; m++) {
        const data = sortedCats.map(cat => {
          return (catMonthData[cat]?.[m]) || 0;
        });
        datasets.push({
          label: monthNames[m],
          data,
          backgroundColor: monthColors[m],
          borderColor: monthColors[m].replace('0.85','1'),
          borderWidth: 1,
          borderRadius: m === _todayMonth ? 5 : 0,
          borderSkipped: false,
          stack: 'cat'
        });
      }
  
      new Chart(catCanv, {
        type: 'bar',
        data: { labels: sortedCats, datasets },
        options: {
          responsive: true,
          plugins: {
            legend: {
              display: true, position: 'bottom',
              labels: { color: '#9a9aaa', font: { size: 10 }, boxWidth: 10, padding: 8,
                filter: item => datasets[item.datasetIndex]?.data.some(v => v > 0)
              }
            },
            tooltip: {
              callbacks: {
                label: ctx => ' ' + ctx.dataset.label + ': $' + ctx.parsed.y.toLocaleString('en-US',{minimumFractionDigits:0,maximumFractionDigits:0})
              }
            }
          },
          scales: {
            x: { stacked: true, ticks: { color: '#9a9aaa', font: { size: 10 } }, grid: { display: false } },
            y: { stacked: true, beginAtZero: true,
              ticks: { color: '#9a9aaa', font: { size: 10 }, callback: v => v >= 1000 ? '$'+(v/1000).toFixed(0)+'k' : '$'+v },
              grid: { color: 'rgba(255,255,255,0.05)' }
            }
          }
        },
        plugins: [{
          id: 'catStackTotals',
          afterDatasetsDraw(chart) {
            const ctx = chart.ctx;
            const meta0 = chart.getDatasetMeta(chart.data.datasets.length - 1);
            meta0.data.forEach((bar, idx) => {
              const total = chart.data.datasets.reduce((s, ds) => s + (ds.data[idx]||0), 0);
              if (!total) return;
              const lbl = total >= 1000 ? '$'+(total/1000).toFixed(1)+'k' : '$'+total.toFixed(0);
              ctx.save();
              ctx.fillStyle = '#c8c8d8'; ctx.font = '600 10px DM Sans,sans-serif';
              ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
              ctx.fillText(lbl, bar.x, bar.y - 3);
              ctx.restore();
            });
          }
        }]
      });
    }
    setSalesView(_savedSalesView);
  }, 50);
}

function openSalesByCategoryPanel(el) {
  if (!(typeof can === 'function' && can('view_rpt_salescat'))) {
    if (typeof toast === 'function') toast('⚠ You do not have access to Sales by Category');
    return;
  }
  document.querySelectorAll('.nav-item').forEach(n => n.classList.remove('active'));
  const nav = el || document.getElementById('navSalesCat');
  if (nav) nav.classList.add('active');
  if (typeof activeProjectId !== 'undefined') activeProjectId = null;
  const topbar = document.getElementById('topbarName');
  if (topbar) topbar.textContent = 'Sales by Category';
  showProjectView('panel-salescat');
  renderSalesByCategory();
}
window.renderSalesByCategory = renderSalesByCategory;
window.openSalesByCategoryPanel = openSalesByCategoryPanel;

// ===== BOOKING REPORT (Admin page) =====
// Moved off the Dashboard 11/5/2026: now its own Admin page (#bookings), gated by
// view_rpt_bookings. Same data as before: open-project tasks (taskStore) plus the
// current-year snapshot of closed-project tasks (window._bookingClosedTasks).
function renderBookingReport() {
  const wrap = document.getElementById('bookingWrap');
  if (!wrap) return;

  // ── Booking Report — yearly grid with cross-month reversal tracking ────────
  const _now = new Date();
  const _curYear  = _now.getFullYear();
  const _curMonth = _now.getMonth(); // 0-based
  const _thisMonthKey   = _curYear + '-' + String(_curMonth+1).padStart(2,'0');
  const _thisYearStr    = String(_curYear);
  const _thisMonthLabel = _now.toLocaleDateString('en-US', {month:'long', year:'numeric'});
  const _monthNames     = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];

  // ── Preserve booking-report view state across full re-renders ─────────────
  const _savedBkView  = window._bkCurrentView  || 'year';
  const _savedBkMonth = (window._bkCurrentMonth != null) ? window._bkCurrentMonth : _curMonth;
  // _savedBkSort is NOT captured here — build fns read window._bkMonthSort directly
  //   so that setBkMonthSort() toggling works without a full re-render

  // Build yearly booking data per month per category
  const _yearBookings  = {}; // { mo: { cat: amount } }
  const _yearReversals = {}; // { mo: { cat: amount } }
  for (let m = 0; m <= _curMonth; m++) { _yearBookings[m] = {}; _yearReversals[m] = {}; }

  // Booking data spans open projects (live taskStore) + a current-year snapshot of
  // closed-project tasks (window._bookingClosedTasks). Without the latter, closing a
  // job mid-year silently erases its bookings AND its cancellation reversals here.
  const _internalProjIds = new Set(projects.filter(p => p.is_internal).map(p => p.id));
  // Legacy-import tasks (is_legacy_import flag) carry a placeholder created_at with no
  // real booking date, so any cancellation on them would show as a reversal with no
  // corresponding booking anywhere in the report. Excluded entirely, both sides.
  const _bkTasks = taskStore.concat(window._bookingClosedTasks || [])
    .filter(t => !_internalProjIds.has(t.proj))
    .filter(t => !t.isLegacyImport);

  _bkTasks.forEach(t => {
    const cat = t.salesCat || 'Uncategorized';
    // Positive booking — created this year, not currently cancelled
    const createdMo = (t.createdAt||'').slice(0,7);
    if (createdMo.slice(0,4) === _thisYearStr && t.status !== 'cancelled') {
      const mo = parseInt(createdMo.slice(5,7)) - 1;
      if (mo >= 0 && mo <= _curMonth) {
        _yearBookings[mo][cat] = (_yearBookings[mo][cat]||0) + (t.fixedPrice||0);
      }
    }
    // Negative reversal — cancelled this year (any booked month)
    const cancelledMo = (t.cancelledDate||'').slice(0,7);
    if (cancelledMo && cancelledMo.slice(0,4) === _thisYearStr) {
      const mo = parseInt(cancelledMo.slice(5,7)) - 1;
      if (mo >= 0 && mo <= _curMonth) {
        _yearReversals[mo][cat] = (_yearReversals[mo][cat]||0) + (t.fixedPrice||0);
      }
    }
  });

  // All cats that appear anywhere this year
  const _allCats = [...new Set([
    ...Object.values(_yearBookings).flatMap(m => Object.keys(m)),
    ...Object.values(_yearReversals).flatMap(m => Object.keys(m)),
  ])].sort();

  // ── Booking chart data — 12 months current year, net per month + 3-mo moving avg ──
  // Bars = net (bookings − reversals) per month; future months stay at 0.
  // Moving avg only spans months up to and including the current month (so it
  // doesn't get dragged down by empty future months).
  const _bkChartLabels = _monthNames.map((m,i) => m + ' ' + String(_curYear).slice(2));
  const _bkChartKeys   = _monthNames.map((_,i) => _curYear + '-' + String(i+1).padStart(2,'0'));
  const _bkChartData   = _monthNames.map((_,mi) => {
    if (mi > _curMonth) return 0;
    const book = Object.values(_yearBookings[mi]||{}).reduce((a,b)=>a+b,0);
    const rev  = Object.values(_yearReversals[mi]||{}).reduce((a,b)=>a+b,0);
    return book - rev;
  });
  const _bkChartMovingAvg = _bkChartData.map((_, i) => {
    if (i > _curMonth) return null; // don't draw line past current month
    const start = Math.max(0, i - 2);
    const slice = _bkChartData.slice(start, i + 1);
    return slice.reduce((s, v) => s + v, 0) / slice.length;
  });
  window._bookingChartData = {
    labels: _bkChartLabels,
    data:   _bkChartData,
    keys:   _bkChartKeys,
    movingAvg: _bkChartMovingAvg,
    curMonth: _curMonth,
  };

  // YTD summary numbers
  const _ytdBookings  = Object.values(_yearBookings).reduce((s,m)  => s + Object.values(m).reduce((a,b)=>a+b,0), 0);
  const _ytdReversals = Object.values(_yearReversals).reduce((s,m) => s + Object.values(m).reduce((a,b)=>a+b,0), 0);
  const _ytdNet       = _ytdBookings - _ytdReversals;
  const _thisMonthNet = Object.values(_yearBookings[_curMonth]||{}).reduce((a,b)=>a+b,0)
                      - Object.values(_yearReversals[_curMonth]||{}).reduce((a,b)=>a+b,0);

  // Stat card helpers
  const fmtStatPos = v => '$' + v.toLocaleString('en-US',{minimumFractionDigits:0,maximumFractionDigits:0});
  const fmtStatNeg = v => '($' + v.toLocaleString('en-US',{minimumFractionDigits:0,maximumFractionDigits:0}) + ')';

  // Cell display helpers
  const fmtBook    = v => {
    if (v > 0) return '<span style="color:var(--green);font-family:monospace">$'+v.toLocaleString('en-US',{minimumFractionDigits:0,maximumFractionDigits:0})+'</span>';
    if (v < 0) return '<span style="color:var(--red);font-family:monospace">($'+Math.abs(v).toLocaleString('en-US',{minimumFractionDigits:0,maximumFractionDigits:0})+')</span> <span style="color:var(--red);font-size:9px;font-weight:700;letter-spacing:.3px">CR</span>';
    return '<span style="color:var(--border)">—</span>';
  };
  const fmtRev     = v => v > 0 ? '<span style="color:var(--red);font-family:monospace">($'+v.toLocaleString('en-US',{minimumFractionDigits:0,maximumFractionDigits:0})+')</span>' : '<span style="color:var(--border)">—</span>';
  const fmtNetCell = v => {
    if (v === 0) return '<span style="color:var(--border)">—</span>';
    const abs = v.toLocaleString('en-US',{minimumFractionDigits:0,maximumFractionDigits:0});
    return v < 0
      ? '<span style="color:var(--red);font-family:monospace;font-weight:600">($'+Math.abs(v).toLocaleString('en-US',{minimumFractionDigits:0,maximumFractionDigits:0})+')</span>'
      : '<span style="font-family:monospace;font-weight:600">$'+abs+'</span>';
  };

  // Build year-grid HTML
  function buildYearGrid() {
    if (!_allCats.length) return '<div style="text-align:center;padding:32px;color:var(--muted);font-size:13px">No bookings this year yet.</div>';
    const moHeaders = _monthNames.slice(0,_curMonth+1).map((m,i) => {
      const isCur = i === _curMonth;
      return `<th style="text-align:right;padding:6px 10px;font-size:10px;font-weight:600;letter-spacing:.6px;text-transform:uppercase;color:${isCur?'var(--amber)':'var(--muted)'};white-space:nowrap;${isCur?'border-bottom:2px solid var(--amber)':''}">${m}</th>`;
    }).join('');
    const header = `<thead><tr>
      <th style="text-align:left;padding:6px 10px;font-size:10px;font-weight:600;letter-spacing:.6px;text-transform:uppercase;color:var(--muted)">Cat</th>
      ${moHeaders}
      <th style="text-align:right;padding:6px 10px;font-size:10px;font-weight:600;letter-spacing:.6px;text-transform:uppercase;color:var(--text);white-space:nowrap">YTD net</th>
    </tr></thead>`;
    const colNetTotals = new Array(_curMonth+1).fill(0);
    let ytdGrand = 0;
    const bodyRows = _allCats.map((cat,ci) => {
      let ytdCat = 0;
      const cells = _monthNames.slice(0,_curMonth+1).map((m,mi) => {
        const net = (_yearBookings[mi]?.[cat]||0) - (_yearReversals[mi]?.[cat]||0);
        colNetTotals[mi] += net;
        ytdCat += net;
        const isCur = mi === _curMonth;
        const bg = isCur ? 'background:rgba(232,162,52,0.06);' : ci%2===1 ? 'background:var(--surface2);' : '';
        return `<td style="text-align:right;padding:5px 10px;${bg}">${fmtNetCell(net)}</td>`;
      }).join('');
      ytdGrand += ytdCat;
      return `<tr style="border-bottom:0.5px solid var(--border);${ci%2===1?'background:var(--surface2)':''}">
        <td style="padding:5px 10px;font-weight:600;color:var(--amber)">Cat ${cat}</td>
        ${cells}
        <td style="text-align:right;padding:5px 10px">${fmtNetCell(ytdCat)}</td>
      </tr>`;
    }).join('');
    const totalCells = colNetTotals.map((v,mi) => {
      const isCur = mi === _curMonth;
      return `<td style="text-align:right;padding:7px 10px;font-weight:700;${isCur?'background:rgba(232,162,52,0.10);':'background:var(--surface2);'}">${fmtNetCell(v)}</td>`;
    }).join('');
    return `<div style="overflow-x:auto"><table style="width:100%;border-collapse:collapse;font-size:12px">
      ${header}<tbody>${bodyRows}
      <tr style="border-top:2px solid var(--border)">
        <td style="padding:7px 10px;font-weight:700;color:var(--text);background:var(--surface2)">Total</td>
        ${totalCells}
        <td style="text-align:right;padding:7px 10px;font-weight:700;background:var(--surface2)">${fmtNetCell(ytdGrand)}</td>
      </tr></tbody>
    </table></div>`;
  }

  // Build month summary (bookings / reversals / net) — By Category or By Job
  function buildMonthDetail(mo) {
    const sort = window._bkMonthSort || 'category';

    // ── By Category (default) ────────────────────────────────────────────
    if (sort === 'category') {
      const cats = [...new Set([...Object.keys(_yearBookings[mo]||{}), ...Object.keys(_yearReversals[mo]||{})])].sort();
      if (!cats.length) return `<div style="text-align:center;padding:24px;color:var(--muted);font-size:13px">No bookings in ${_monthNames[mo]} ${_curYear}.</div>`;
      let totBook = 0, totRev = 0;
      const rows = cats.map((cat,ci) => {
        const book = _yearBookings[mo]?.[cat]  || 0;
        const rev  = _yearReversals[mo]?.[cat] || 0;
        const net  = book - rev;
        totBook += book; totRev += rev;
        return `<tr style="border-bottom:0.5px solid var(--border);${ci%2===1?'background:var(--surface2)':''}">
          <td style="padding:6px 10px;font-weight:600;color:var(--amber)">Cat ${cat}</td>
          <td style="text-align:right;padding:6px 10px">${fmtBook(book)}</td>
          <td style="text-align:right;padding:6px 10px">${fmtRev(rev)}</td>
          <td style="text-align:right;padding:6px 10px">${fmtNetCell(net)}</td>
        </tr>`;
      }).join('');
      return `<table style="width:100%;border-collapse:collapse;font-size:12px">
        <thead><tr style="border-bottom:2px solid var(--border)">
          <th style="text-align:left;padding:6px 10px;font-size:10px;font-weight:600;letter-spacing:.6px;text-transform:uppercase;color:var(--muted)">Cat</th>
          <th style="text-align:right;padding:6px 10px;font-size:10px;font-weight:600;letter-spacing:.6px;text-transform:uppercase;color:var(--green)">Bookings</th>
          <th style="text-align:right;padding:6px 10px;font-size:10px;font-weight:600;letter-spacing:.6px;text-transform:uppercase;color:var(--red)">Reversals</th>
          <th style="text-align:right;padding:6px 10px;font-size:10px;font-weight:600;letter-spacing:.6px;text-transform:uppercase;color:var(--text)">Net</th>
        </tr></thead><tbody>${rows}
        <tr style="border-top:2px solid var(--border)">
          <td style="padding:7px 10px;font-weight:700;background:var(--surface2)">Total</td>
          <td style="text-align:right;padding:7px 10px;background:var(--surface2)">${fmtBook(totBook)}</td>
          <td style="text-align:right;padding:7px 10px;background:var(--surface2)">${fmtRev(totRev)}</td>
          <td style="text-align:right;padding:7px 10px;font-weight:700;background:var(--surface2)">${fmtNetCell(totBook-totRev)}</td>
        </tr></tbody>
      </table>`;
    }

    // ── By Job ────────────────────────────────────────────────────────────
    const moKey = _curYear + '-' + String(mo+1).padStart(2,'0');
    const cancelledInMo = new Set(_bkTasks.filter(t => (t.cancelledDate||'').slice(0,7) === moKey).map(t => t._id));
    const bookedTasks = _bkTasks.filter(t =>
      ((t.createdAt||'').slice(0,7) === moKey && t.status !== 'cancelled') || cancelledInMo.has(t._id)
    );
    if (!bookedTasks.length) return `<div style="text-align:center;padding:24px;color:var(--muted);font-size:13px">No bookings in ${_monthNames[mo]} ${_curYear}.</div>`;
    const byProj = {};
    bookedTasks.forEach(t => {
      if (!byProj[t.proj]) byProj[t.proj] = { proj: projects.find(x => x.id === t.proj), book: 0, rev: 0 };
      if (cancelledInMo.has(t._id)) byProj[t.proj].rev += (t.fixedPrice||0);
      else                           byProj[t.proj].book += (t.fixedPrice||0);
    });
    const projRows = Object.values(byProj).sort((a,b) =>
      ((a.proj?.name||'').localeCompare(b.proj?.name||'', undefined, {numeric:true}))
    );
    let totBook2 = 0, totRev2 = 0;
    const rows2 = projRows.map((r,ci) => {
      const net = r.book - r.rev;
      totBook2 += r.book; totRev2 += r.rev;
      return `<tr style="border-bottom:0.5px solid var(--border);${ci%2===1?'background:var(--surface2)':''}">
        <td style="padding:6px 10px;font-weight:600;color:var(--text)">${r.proj ? (r.proj.emoji ? r.proj.emoji+' ' : '')+r.proj.name : 'Unknown'}</td>
        <td style="text-align:right;padding:6px 10px">${fmtBook(r.book)}</td>
        <td style="text-align:right;padding:6px 10px">${fmtRev(r.rev)}</td>
        <td style="text-align:right;padding:6px 10px">${fmtNetCell(net)}</td>
      </tr>`;
    }).join('');
    return `<table style="width:100%;border-collapse:collapse;font-size:12px">
      <thead><tr style="border-bottom:2px solid var(--border)">
        <th style="text-align:left;padding:6px 10px;font-size:10px;font-weight:600;letter-spacing:.6px;text-transform:uppercase;color:var(--muted)">Job</th>
        <th style="text-align:right;padding:6px 10px;font-size:10px;font-weight:600;letter-spacing:.6px;text-transform:uppercase;color:var(--green)">Bookings</th>
        <th style="text-align:right;padding:6px 10px;font-size:10px;font-weight:600;letter-spacing:.6px;text-transform:uppercase;color:var(--red)">Reversals</th>
        <th style="text-align:right;padding:6px 10px;font-size:10px;font-weight:600;letter-spacing:.6px;text-transform:uppercase;color:var(--text)">Net</th>
      </tr></thead><tbody>${rows2}
      <tr style="border-top:2px solid var(--border)">
        <td style="padding:7px 10px;font-weight:700;background:var(--surface2)">Total</td>
        <td style="text-align:right;padding:7px 10px;background:var(--surface2)">${fmtBook(totBook2)}</td>
        <td style="text-align:right;padding:7px 10px;background:var(--surface2)">${fmtRev(totRev2)}</td>
        <td style="text-align:right;padding:7px 10px;font-weight:700;background:var(--surface2)">${fmtNetCell(totBook2-totRev2)}</td>
      </tr></tbody>
    </table>`;
  }

  // Build month task detail drill-down — By Category or By Job
  function buildMonthTaskDetail(mo) {
    const sort = window._bkMonthSort || 'category';
    const moKey = _curYear + '-' + String(mo+1).padStart(2,'0');
    const cancelledMo = new Set(_bkTasks.filter(t => (t.cancelledDate||'').slice(0,7) === moKey).map(t => t._id));
    const tasks = [
      ..._bkTasks.filter(t => (t.createdAt||'').slice(0,7) === moKey && t.status !== 'cancelled'),
      ..._bkTasks.filter(t => cancelledMo.has(t._id)),
    ].sort((a,b) => {
      if (sort === 'job') {
        const pA = (projects.find(p=>p.id===a.proj)||{}).name||'';
        const pB = (projects.find(p=>p.id===b.proj)||{}).name||'';
        return pA.localeCompare(pB, undefined, {numeric:true});
      }
      const catA = a.salesCat||'Uncategorized', catB = b.salesCat||'Uncategorized';
      if (catA !== catB) return catA.localeCompare(catB);
      return ((projects.find(p=>p.id===a.proj)||{}).name||'').localeCompare((projects.find(p=>p.id===b.proj)||{}).name||'');
    });
    if (!tasks.length) return `<div style="text-align:center;padding:24px;color:var(--muted);font-size:13px">No tasks for ${_monthNames[mo]} ${_curYear}.</div>`;
    const statusColors = {new:'var(--muted)',inprogress:'var(--green)',complete:'var(--blue)',billed:'#c084fc',cancelled:'var(--red)',prohold:'var(--amber)'};

    // ── By Category ───────────────────────────────────────────────────────
    if (sort === 'category') {
      const byCat = {};
      tasks.forEach(t => { const cat=t.salesCat||'Uncategorized'; if(!byCat[cat])byCat[cat]=[]; byCat[cat].push(t); });
      return '<table style="width:100%;border-collapse:collapse;font-size:12px;margin-top:12px">'+
        '<thead><tr style="border-bottom:2px solid var(--border)">'+
        '<th style="text-align:left;padding:6px 10px;font-size:10px;font-weight:600;letter-spacing:.6px;text-transform:uppercase;color:var(--muted)">Cat / Task</th>'+
        '<th style="text-align:left;padding:6px 10px;font-size:10px;font-weight:600;letter-spacing:.6px;text-transform:uppercase;color:var(--muted)">Project</th>'+
        '<th style="text-align:left;padding:6px 10px;font-size:10px;font-weight:600;letter-spacing:.6px;text-transform:uppercase;color:var(--muted)">Status</th>'+
        '<th style="text-align:right;padding:6px 10px;font-size:10px;font-weight:600;letter-spacing:.6px;text-transform:uppercase;color:var(--muted)">Price</th>'+
        '</tr></thead><tbody>'+
        Object.keys(byCat).sort().map(cat => {
          const catTasks = byCat[cat];
          const catNet = catTasks.reduce((s,t) => s + (cancelledMo.has(t._id) ? -(t.fixedPrice||0) : (t.fixedPrice||0)), 0);
          const catColor = catNet < 0 ? 'var(--red)' : 'var(--amber)';
          const catDisplay = catNet < 0
            ? '($'+Math.abs(catNet).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2})+')'
            : '$'+catNet.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});
          return '<tr style="background:var(--surface2);border-bottom:0.5px solid var(--border)">'+
            '<td colspan="3" style="padding:7px 10px;font-weight:700;color:var(--amber)">Cat '+cat+'</td>'+
            '<td style="padding:7px 10px;text-align:right;font-weight:700;color:'+catColor+'">'+catDisplay+'</td></tr>'+
            catTasks.map(t => {
              const p = projects.find(x=>x.id===t.proj);
              const isRev = cancelledMo.has(t._id);
              const isCredit = !isRev && t.fixedPrice < 0;
              const pColor = (isRev || isCredit) ? 'var(--red)' : 'var(--green)';
              const pDisplay = t.fixedPrice > 0
                ? (isRev ? '($'+t.fixedPrice.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2})+')' : '$'+t.fixedPrice.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2}))
                : isCredit ? '($'+Math.abs(t.fixedPrice).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2})+')<span style="font-size:9px;font-weight:700;margin-left:3px">CR</span>'
                : '—';
              return '<tr style="border-bottom:0.5px solid var(--border)">'+
                '<td style="padding:5px 10px 5px 22px;color:'+(isRev?'var(--muted)':'var(--text)')+';font-size:11px">'+
                  (isRev?'<span style="font-size:9px;font-weight:700;color:var(--red);margin-right:4px">↩ REVERSAL</span>':'')+
                  (isCredit?'<span style="font-size:9px;font-weight:700;color:var(--red);margin-right:4px">CR CREDIT</span>':'')+t.name+
                '</td>'+
                '<td style="padding:5px 10px;color:var(--muted);font-size:11px">'+(p?p.emoji+' '+p.name:'—')+'</td>'+
                '<td style="padding:5px 10px"><span style="font-size:10px;padding:2px 6px;border-radius:4px;background:'+(statusColors[t.status]||'var(--muted)')+'22;color:'+(statusColors[t.status]||'var(--muted)')+'">'+(t.status||'—')+'</span></td>'+
                '<td style="padding:5px 10px;text-align:right;font-family:monospace;color:'+pColor+';font-size:11px">'+pDisplay+'</td>'+
              '</tr>';
            }).join('');
        }).join('')+
        '</tbody></table>';
    }

    // ── By Job ────────────────────────────────────────────────────────────
    const byProj = {};
    tasks.forEach(t => {
      if (!byProj[t.proj]) byProj[t.proj] = { proj: projects.find(x=>x.id===t.proj), tasks: [] };
      byProj[t.proj].tasks.push(t);
    });
    const projList = Object.values(byProj).sort((a,b) =>
      ((a.proj?.name||'').localeCompare(b.proj?.name||'', undefined, {numeric:true}))
    );
    return '<table style="width:100%;border-collapse:collapse;font-size:12px;margin-top:12px">'+
      '<thead><tr style="border-bottom:2px solid var(--border)">'+
      '<th style="text-align:left;padding:6px 10px;font-size:10px;font-weight:600;letter-spacing:.6px;text-transform:uppercase;color:var(--muted)">Job / Task</th>'+
      '<th style="text-align:left;padding:6px 10px;font-size:10px;font-weight:600;letter-spacing:.6px;text-transform:uppercase;color:var(--muted)">Cat</th>'+
      '<th style="text-align:left;padding:6px 10px;font-size:10px;font-weight:600;letter-spacing:.6px;text-transform:uppercase;color:var(--muted)">Status</th>'+
      '<th style="text-align:right;padding:6px 10px;font-size:10px;font-weight:600;letter-spacing:.6px;text-transform:uppercase;color:var(--muted)">Price</th>'+
      '</tr></thead><tbody>'+
      projList.map(({proj, tasks: ptasks}) => {
        const projNet = ptasks.reduce((s,t) => s + (cancelledMo.has(t._id) ? -(t.fixedPrice||0) : (t.fixedPrice||0)), 0);
        const projColor = projNet < 0 ? 'var(--red)' : 'var(--green)';
        const projDisplay = projNet < 0
          ? '($'+Math.abs(projNet).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2})+')'
          : '$'+projNet.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});
        const projLabel = proj ? (proj.emoji ? proj.emoji+' ' : '')+proj.name : 'Unknown';
        return '<tr style="background:var(--surface2);border-bottom:0.5px solid var(--border)">'+
          '<td colspan="3" style="padding:7px 10px;font-weight:700;color:var(--text)">'+projLabel+'</td>'+
          '<td style="padding:7px 10px;text-align:right;font-weight:700;color:'+projColor+'">'+projDisplay+'</td></tr>'+
          ptasks.map(t => {
            const isRev = cancelledMo.has(t._id);
            const isCredit = !isRev && t.fixedPrice < 0;
            const pColor = (isRev || isCredit) ? 'var(--red)' : 'var(--green)';
            const pDisplay = t.fixedPrice > 0
              ? (isRev ? '($'+t.fixedPrice.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2})+')' : '$'+t.fixedPrice.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2}))
              : isCredit ? '($'+Math.abs(t.fixedPrice).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2})+')<span style="font-size:9px;font-weight:700;margin-left:3px">CR</span>'
              : '—';
            return '<tr style="border-bottom:0.5px solid var(--border)">'+
              '<td style="padding:5px 10px 5px 22px;color:'+(isRev?'var(--muted)':'var(--text)')+';font-size:11px">'+
                (isRev?'<span style="font-size:9px;font-weight:700;color:var(--red);margin-right:4px">↩ REVERSAL</span>':'')+
                (isCredit?'<span style="font-size:9px;font-weight:700;color:var(--red);margin-right:4px">CR CREDIT</span>':'')+t.name+
              '</td>'+
              '<td style="padding:5px 10px;color:var(--amber);font-weight:600;font-size:11px">'+(t.salesCat||'—')+'</td>'+
              '<td style="padding:5px 10px"><span style="font-size:10px;padding:2px 6px;border-radius:4px;background:'+(statusColors[t.status]||'var(--muted)')+'22;color:'+(statusColors[t.status]||'var(--muted)')+'">'+(t.status||'—')+'</span></td>'+
              '<td style="padding:5px 10px;text-align:right;font-family:monospace;color:'+pColor+';font-size:11px">'+pDisplay+'</td>'+
            '</tr>';
          }).join('');
      }).join('')+
      '</tbody></table>';
  }

  // Expose builders for setBkMonth (so clicking month tabs doesn't need full re-render)
  window._bkBuildMonthDetail     = buildMonthDetail;
  window._bkBuildMonthTaskDetail = buildMonthTaskDetail;

  wrap.innerHTML = `
      <div class="dash-chart-card">
        <div class="dash-chart-title">
          <span>📋</span> Booking Report — ${_curYear}
          <div style="display:flex;gap:4px;margin-left:auto">
            <button id="bkBtnYear"  onclick="setBkView('year')"  style="font-size:11px;padding:3px 10px;border-radius:6px;border:1px solid var(--amber-dim);background:var(--amber-glow);color:var(--amber);cursor:pointer;font-family:'DM Sans',sans-serif;font-weight:600">Full Year</button>
            <button id="bkBtnMonth" onclick="setBkView('month')" style="font-size:11px;padding:3px 10px;border-radius:6px;border:1px solid var(--border);background:transparent;color:var(--muted);cursor:pointer;font-family:'DM Sans',sans-serif;font-weight:600">By Month</button>
            <button id="bkBtnChart" onclick="setBkView('chart')" style="font-size:11px;padding:3px 10px;border-radius:6px;border:1px solid var(--border);background:transparent;color:var(--muted);cursor:pointer;font-family:'DM Sans',sans-serif;font-weight:600">Chart</button>
          </div>
        </div>
        <div style="display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px;margin-bottom:16px">
          <div style="background:var(--surface2);border-radius:8px;padding:12px 14px">
            <div style="font-size:10px;font-weight:600;letter-spacing:.6px;text-transform:uppercase;color:var(--muted);margin-bottom:4px">YTD Bookings</div>
            <div style="font-size:18px;font-weight:700;color:var(--green)">${fmtStatPos(_ytdBookings)}</div>
          </div>
          <div style="background:var(--surface2);border-radius:8px;padding:12px 14px">
            <div style="font-size:10px;font-weight:600;letter-spacing:.6px;text-transform:uppercase;color:var(--muted);margin-bottom:4px">YTD Reversals</div>
            <div style="font-size:18px;font-weight:700;color:var(--red)">${_ytdReversals>0?fmtStatNeg(_ytdReversals):'—'}</div>
          </div>
          <div style="background:var(--surface2);border-radius:8px;padding:12px 14px">
            <div style="font-size:10px;font-weight:600;letter-spacing:.6px;text-transform:uppercase;color:var(--muted);margin-bottom:4px">YTD Net</div>
            <div style="font-size:18px;font-weight:700;color:${_ytdNet<0?'var(--red)':'var(--text)'}">${_ytdNet<0?fmtStatNeg(Math.abs(_ytdNet)):fmtStatPos(_ytdNet)}</div>
          </div>
          <div style="background:var(--surface2);border-radius:8px;padding:12px 14px">
            <div style="font-size:10px;font-weight:600;letter-spacing:.6px;text-transform:uppercase;color:var(--muted);margin-bottom:4px">${_thisMonthLabel}</div>
            <div style="font-size:18px;font-weight:700;color:var(--amber)">${_thisMonthNet<0?fmtStatNeg(Math.abs(_thisMonthNet)):fmtStatPos(_thisMonthNet)}</div>
          </div>
        </div>
        <div id="bkYearWrap">${buildYearGrid()}</div>
        <div id="bkMonthWrap" style="display:none">
          <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;margin-bottom:10px">
            <div style="display:flex;gap:6px;flex-wrap:wrap" id="bkMonthTabs">
              ${_monthNames.slice(0,_curMonth+1).map((m,mi)=>`<button id="bkTab_${mi}" onclick="setBkMonth(${mi})" style="font-size:11px;padding:4px 12px;border-radius:6px;border:1px solid var(--border);background:${mi===_curMonth?'var(--surface2)':'transparent'};color:${mi===_curMonth?'var(--text)':'var(--muted)'};cursor:pointer;font-family:'DM Sans',sans-serif;font-weight:${mi===_curMonth?'600':'400'}">${m}</button>`).join('')}
            </div>
            <div style="display:flex;align-items:center;gap:6px;margin-left:auto">
              <span style="font-size:10px;color:var(--muted);text-transform:uppercase;letter-spacing:.5px;font-weight:600">Sort:</span>
              <button id="bkSortBtn_category" onclick="setBkMonthSort('category')" style="font-size:11px;padding:3px 10px;border-radius:6px;border:1px solid var(--amber-dim);background:var(--amber-glow);color:var(--amber);cursor:pointer;font-family:'DM Sans',sans-serif;font-weight:600">By Category</button>
              <button id="bkSortBtn_job"      onclick="setBkMonthSort('job')"      style="font-size:11px;padding:3px 10px;border-radius:6px;border:1px solid var(--border);background:transparent;color:var(--muted);cursor:pointer;font-family:'DM Sans',sans-serif;font-weight:600">By Job</button>
            </div>
          </div>
          <div id="bkMonthSummary">${buildMonthDetail(_curMonth)}</div>
          <div id="bkMonthDetail" style="display:none">${buildMonthTaskDetail(_curMonth)}</div>
          <div style="display:flex;gap:6px;margin-top:10px">
            <button id="bkDtlBtnSummary" onclick="setBkMonthSubview('summary')" style="font-size:11px;padding:3px 10px;border-radius:6px;border:1px solid var(--amber-dim);background:var(--amber-glow);color:var(--amber);cursor:pointer;font-family:'DM Sans',sans-serif;font-weight:600">Summary</button>
            <button id="bkDtlBtnDetail"  onclick="setBkMonthSubview('detail')"  style="font-size:11px;padding:3px 10px;border-radius:6px;border:1px solid var(--border);background:transparent;color:var(--muted);cursor:pointer;font-family:'DM Sans',sans-serif;font-weight:600">Detail</button>
          </div>
        </div>
        <div id="bkChartWrap" style="display:none">
          <canvas id="bookingByMonthChart" height="110"></canvas>
        </div>
      </div>
  `;

  // Restore view / month / sort state after the DOM is in place.
  setTimeout(() => {
      // ── Restore booking-report view / month / sort state ─────────────────
      setBkView(_savedBkView);
      if (_savedBkView === 'month') {
        setBkMonth(_savedBkMonth);
      }
      const _restoredSort = window._bkMonthSort || 'category';
      document.querySelectorAll('[id^="bkSortBtn_"]').forEach(btn => {
        const active = btn.id === 'bkSortBtn_' + _restoredSort;
        btn.style.background  = active ? 'var(--amber-glow)' : 'transparent';
        btn.style.color       = active ? 'var(--amber)' : 'var(--muted)';
        btn.style.borderColor = active ? 'var(--amber-dim)' : 'var(--border)';
      });
  }, 0);
}

function openBookingReportPanel(el) {
  if (!(typeof can === 'function' && can('view_rpt_bookings'))) {
    if (typeof toast === 'function') toast('⚠ You do not have access to the Booking Report');
    return;
  }
  document.querySelectorAll('.nav-item').forEach(n => n.classList.remove('active'));
  const nav = el || document.getElementById('navBookings');
  if (nav) nav.classList.add('active');
  if (typeof activeProjectId !== 'undefined') activeProjectId = null;
  const topbar = document.getElementById('topbarName');
  if (topbar) topbar.textContent = 'Booking Report';
  showProjectView('panel-bookings');
  renderBookingReport();
}
window.renderBookingReport = renderBookingReport;
window.openBookingReportPanel = openBookingReportPanel;

function setBkView(view) {
  if (view !== 'year' && view !== 'month' && view !== 'chart') view = 'year';
  window._bkCurrentView = view;
  const yearWrap  = document.getElementById('bkYearWrap');
  const monthWrap = document.getElementById('bkMonthWrap');
  const chartWrap = document.getElementById('bkChartWrap');
  const btnYear   = document.getElementById('bkBtnYear');
  const btnMonth  = document.getElementById('bkBtnMonth');
  const btnChart  = document.getElementById('bkBtnChart');
  if (!yearWrap) return;

  yearWrap.style.display  = view === 'year'  ? '' : 'none';
  monthWrap.style.display = view === 'month' ? '' : 'none';
  if (chartWrap) chartWrap.style.display = view === 'chart' ? '' : 'none';

  const styleBtn = (btn, active) => {
    if (!btn) return;
    btn.style.background  = active ? 'var(--amber-glow)' : 'transparent';
    btn.style.color       = active ? 'var(--amber)' : 'var(--muted)';
    btn.style.borderColor = active ? 'var(--amber-dim)' : 'var(--border)';
  };
  styleBtn(btnYear,  view === 'year');
  styleBtn(btnMonth, view === 'month');
  styleBtn(btnChart, view === 'chart');

  // Draw the booking chart on first switch — canvas must be visible for sizing
  if (view === 'chart') {
    setTimeout(() => _drawBookingChart(), 50);
  }
}

function setBkMonth(mo) {
  window._bkCurrentMonth = mo;
  document.querySelectorAll('[id^="bkTab_"]').forEach(btn => {
    const active = btn.id === 'bkTab_' + mo;
    btn.style.background  = active ? 'var(--surface2)' : 'transparent';
    btn.style.color       = active ? 'var(--text)' : 'var(--muted)';
    btn.style.fontWeight  = active ? '600' : '400';
  });
  if (window._bkBuildMonthDetail && window._bkBuildMonthTaskDetail) {
    document.getElementById('bkMonthSummary').innerHTML = window._bkBuildMonthDetail(mo);
    document.getElementById('bkMonthDetail').innerHTML  = window._bkBuildMonthTaskDetail(mo);
    setBkMonthSubview('summary');
  }
}

function setBkMonthSubview(sub) {
  const sumEl = document.getElementById('bkMonthSummary');
  const dtlEl = document.getElementById('bkMonthDetail');
  const btnS  = document.getElementById('bkDtlBtnSummary');
  const btnD  = document.getElementById('bkDtlBtnDetail');
  if (!sumEl) return;
  const isSummary = sub === 'summary';
  sumEl.style.display = isSummary ? '' : 'none';
  dtlEl.style.display = isSummary ? 'none' : '';
  btnS.style.background  = isSummary ? 'var(--amber-glow)' : 'transparent';
  btnS.style.color       = isSummary ? 'var(--amber)' : 'var(--muted)';
  btnS.style.borderColor = isSummary ? 'var(--amber-dim)' : 'var(--border)';
  btnD.style.background  = !isSummary ? 'var(--amber-glow)' : 'transparent';
  btnD.style.color       = !isSummary ? 'var(--amber)' : 'var(--muted)';
  btnD.style.borderColor = !isSummary ? 'var(--amber-dim)' : 'var(--border)';
}

function setBkMonthSort(sort) {
  window._bkMonthSort = sort;
  // Update sort button highlights
  document.querySelectorAll('[id^="bkSortBtn_"]').forEach(btn => {
    const active = btn.id === 'bkSortBtn_' + sort;
    btn.style.background  = active ? 'var(--amber-glow)' : 'transparent';
    btn.style.color       = active ? 'var(--amber)' : 'var(--muted)';
    btn.style.borderColor = active ? 'var(--amber-dim)' : 'var(--border)';
  });
  // Re-render both sub-panels with new sort
  const mo = (window._bkCurrentMonth != null) ? window._bkCurrentMonth : new Date().getMonth();
  if (window._bkBuildMonthDetail && window._bkBuildMonthTaskDetail) {
    document.getElementById('bkMonthSummary').innerHTML = window._bkBuildMonthDetail(mo);
    document.getElementById('bkMonthDetail').innerHTML  = window._bkBuildMonthTaskDetail(mo);
  }
}


async function editProjectName(projId) {
  const proj = projects.find(p => p.id === projId);
  if (!proj) return;
  const newName = window.prompt('Edit project name:', proj.name);
  if (!newName || !newName.trim() || newName.trim() === proj.name) return;
  proj.name = newName.trim();
  if (sb) await sb.from('projects').update({ name: proj.name }).eq('id', projId);
  document.getElementById('topbarName').textContent = (proj.emoji||'') + ' ' + proj.name;
  renderProjStickyHeader(projId);
  toast('Project name updated');
}

// Helper — select a project by id and navigate to its info sheet
function selectProjectById(id) {
  activeProjectId = id;
  const p = projects.find(x => x.id === id);
  if (!p) return;

  document.getElementById('topbarName').textContent = p.emoji + ' ' + p.name;
  document.querySelectorAll('.nav-item').forEach(n => n.classList.remove('active'));
  document.getElementById('navProjects')?.classList.add('active');
  showProjectView('panel-info');

  const info = projectInfo[id];
  const isClosed = !info || info.status === 'closed';
  if (isClosed && !_loadedClosedProjects.has(id)) {
    const infoWrap = document.getElementById('infoWrap');
    if (infoWrap) infoWrap.innerHTML = '<div style="padding:40px;text-align:center;color:var(--muted);font-size:13px;">&#x23F3; Loading project data…</div>';
    loadClosedProject(id).then(() => {
      renderInfoSheet(id);
      renderProjStickyHeader(id);
      switchProjTab('sub-info');
    });
  } else {
    renderAllViews();
    renderInfoSheet(id);
    renderProjStickyHeader(id);
    switchProjTab('sub-info');
  }
}



// ── Billed Revenue: Monthly / Quarterly view toggle ───────────────────────
// Both helpers read prepared data from window._billedChartMonthly / _billedChartQuarterly
// (populated each time renderDashboard() runs). setBilledView is the single entry point —
// called on toggle click and on dashboard re-render to restore the saved view.

function setBilledView(view) {
  if (view !== 'monthly' && view !== 'quarterly') view = 'monthly';
  window._billedView = view;

  // Button styling — match the amber-glow pattern used elsewhere on the dashboard
  const btnM = document.getElementById('billedBtnMonthly');
  const btnQ = document.getElementById('billedBtnQuarterly');
  if (btnM && btnQ) {
    const isM = view === 'monthly';
    btnM.style.background  = isM ? 'var(--amber-glow)' : 'transparent';
    btnM.style.color       = isM ? 'var(--amber)' : 'var(--muted)';
    btnM.style.borderColor = isM ? 'var(--amber-dim)' : 'var(--border)';
    btnQ.style.background  = !isM ? 'var(--amber-glow)' : 'transparent';
    btnQ.style.color       = !isM ? 'var(--amber)' : 'var(--muted)';
    btnQ.style.borderColor = !isM ? 'var(--amber-dim)' : 'var(--border)';
  }

  const canv = document.getElementById('billedByMonthChart');
  if (!canv || typeof Chart === 'undefined') return;
  const existing = Chart.getChart(canv);
  if (existing) existing.destroy();

  if (view === 'quarterly') _drawBilledQuarterly(canv);
  else                       _drawBilledMonthly(canv);
}

// Shared bar value-label plugin — also handles grouped bars correctly
const _billedBarValueLabels = {
  id: 'barValueLabels',
  afterDatasetsDraw(chart) {
    const ctx = chart.ctx;
    chart.data.datasets.forEach((dataset, i) => {
      if (dataset.type === 'line') return;
      const meta = chart.getDatasetMeta(i);
      meta.data.forEach((bar, idx) => {
        const val = dataset.data[idx];
        if (!val || val <= 0) return;
        const label = val >= 1000 ? '$' + (val/1000).toFixed(1) + 'k' : '$' + val.toFixed(0);
        ctx.save();
        ctx.fillStyle = '#c8c8d8';
        ctx.font = '600 10px DM Sans, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'bottom';
        ctx.fillText(label, bar.x, bar.y - 3);
        ctx.restore();
      });
    });
  }
};

function _drawBilledMonthly(canv) {
  const m = window._billedChartMonthly;
  if (!m) return;
  new Chart(canv, {
    type: 'bar',
    data: {
      labels: m.labels,
      datasets: [{
        label: 'Billed Revenue',
        data: m.data,
        backgroundColor: m.data.map(v => v > 0 ? 'rgba(76,175,125,0.7)' : 'rgba(122,122,133,0.2)'),
        borderColor:     m.data.map(v => v > 0 ? '#4caf7d' : 'rgba(122,122,133,0.3)'),
        borderWidth: 1.5, borderRadius: 5, borderSkipped: false, order: 1,
      },{
        type: 'line',
        label: '3-mo Moving Avg',
        data: m.movingAvg,
        borderColor: '#c07a1a', backgroundColor: 'rgba(192,122,26,0.15)',
        borderWidth: 2.5, pointRadius: 3, pointHoverRadius: 5,
        pointBackgroundColor: '#c07a1a', pointBorderColor: '#c07a1a',
        fill: false, tension: 0.3, spanGaps: false, order: 0,
      }]
    },
    options: {
      responsive: true,
      onHover: (e, els) => { e.native.target.style.cursor = els.length ? 'pointer' : 'default'; },
      onClick: (e, els) => {
        if (!els.length) return;
        const idx = els[0].index;
        showBilledAuditModal(m.keys[idx], m.labels[idx]);
      },
      plugins: {
        legend: {
          display: true, position: 'top', align: 'end',
          labels: { color: '#9a9aaa', font: { size: 10, family: 'DM Sans, sans-serif' }, boxWidth: 12, boxHeight: 8, padding: 10, usePointStyle: false }
        },
        tooltip: {
          mode: 'index', intersect: false,
          filter: (item) => item.parsed.y !== null && item.parsed.y !== undefined,
          callbacks: {
            label: ctx => {
              const v = ctx.parsed.y;
              const prefix = ctx.dataset.label === 'Billed Revenue' ? ' Billed: ' : ' 3-mo Avg: ';
              return prefix + '$' + (v||0).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});
            }
          }
        }
      },
      scales: {
        x: { ticks: { color: '#9a9aaa', font: { size: 10 } }, grid: { display: false } },
        y: {
          ticks: { color: '#9a9aaa', font: { size: 10 }, callback: v => v >= 1000 ? '$' + (v/1000).toFixed(0) + 'k' : '$' + v },
          grid: { color: 'rgba(255,255,255,0.05)' }, beginAtZero: true
        }
      }
    },
    plugins: [_billedBarValueLabels]
  });
}

function _drawBilledQuarterly(canv) {
  const q = window._billedChartQuarterly;
  if (!q) return;

  // Dashboard-palette colors per quarter
  const Q_COLORS = {
    q1: { bg: 'rgba(232,162,52,0.78)',  border: '#e8a234' }, // amber
    q2: { bg: 'rgba(76,175,125,0.78)',  border: '#4caf7d' }, // green
    q3: { bg: 'rgba(91,140,196,0.78)',  border: '#5b8cc4' }, // blue
    q4: { bg: 'rgba(192,132,252,0.78)', border: '#c084fc' }, // purple
  };
  const mkDataset = (label, key) => ({
    label,
    data: q[key],
    backgroundColor: Q_COLORS[key].bg,
    borderColor:     Q_COLORS[key].border,
    borderWidth: 1,
    borderSkipped: false,
    stack: 'year', // single stack per year
  });

  // Stacked-bar value-label plugin — centers each segment's dollar value
  // inside the segment, and skips labels for segments too short to read.
  const stackedSegmentLabels = {
    id: 'stackedSegmentLabels',
    afterDatasetsDraw(chart) {
      const ctx = chart.ctx;
      chart.data.datasets.forEach((dataset, i) => {
        const meta = chart.getDatasetMeta(i);
        meta.data.forEach((bar, idx) => {
          const val = dataset.data[idx];
          if (!val || val <= 0) return;
          const segH = Math.abs(bar.base - bar.y);
          if (segH < 16) return; // too tight — skip
          const label = val >= 1000 ? '$' + (val/1000).toFixed(1) + 'k' : '$' + val.toFixed(0);
          const cy = (bar.y + bar.base) / 2;
          ctx.save();
          ctx.fillStyle = '#fff';
          ctx.font = '700 10px DM Sans, sans-serif';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.shadowColor = 'rgba(0,0,0,0.45)';
          ctx.shadowBlur = 2;
          ctx.fillText(label, bar.x, cy);
          ctx.restore();
        });
      });
    }
  };

  new Chart(canv, {
    type: 'bar',
    data: {
      labels: q.years.map(String),
      datasets: [
        mkDataset('Q1', 'q1'),
        mkDataset('Q2', 'q2'),
        mkDataset('Q3', 'q3'),
        mkDataset('Q4', 'q4'),
      ]
    },
    options: {
      responsive: true,
      // Per Russ: no-op click in this view (audits are done from Monthly)
      plugins: {
        legend: {
          display: true, position: 'top', align: 'end',
          labels: { color: '#9a9aaa', font: { size: 10, family: 'DM Sans, sans-serif' }, boxWidth: 12, boxHeight: 8, padding: 10, usePointStyle: false }
        },
        tooltip: {
          mode: 'index', intersect: false,
          filter: (item) => item.parsed.y !== null && item.parsed.y !== undefined && item.parsed.y > 0,
          callbacks: {
            label: ctx => ' ' + ctx.dataset.label + ': $' + (ctx.parsed.y||0).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2}),
            footer: items => {
              const total = items.reduce((s, it) => s + (it.parsed.y || 0), 0);
              return ' Total: $' + total.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});
            }
          }
        }
      },
      scales: {
        x: { stacked: true, ticks: { color: '#9a9aaa', font: { size: 11, weight: '600' } }, grid: { display: false } },
        y: {
          stacked: true,
          ticks: { color: '#9a9aaa', font: { size: 10 }, callback: v => v >= 1000 ? '$' + (v/1000).toFixed(0) + 'k' : '$' + v },
          grid: { color: 'rgba(255,255,255,0.05)' }, beginAtZero: true
        }
      }
    },
    plugins: [stackedSegmentLabels]
  });
}

// Booking-specific value-label plugin — handles negative values with ($X) format
const _bookingBarValueLabels = {
  id: 'bookingBarValueLabels',
  afterDatasetsDraw(chart) {
    const ctx = chart.ctx;
    chart.data.datasets.forEach((dataset, i) => {
      if (dataset.type === 'line') return;
      const meta = chart.getDatasetMeta(i);
      meta.data.forEach((bar, idx) => {
        const val = dataset.data[idx];
        if (val === null || val === undefined || val === 0) return;
        const abs = Math.abs(val);
        const fmt = abs >= 1000 ? '$' + (abs/1000).toFixed(1) + 'k' : '$' + abs.toFixed(0);
        const label = val < 0 ? '(' + fmt + ')' : fmt;
        ctx.save();
        ctx.fillStyle = val < 0 ? '#e05c5c' : '#c8c8d8';
        ctx.font = '600 10px DM Sans, sans-serif';
        ctx.textAlign = 'center';
        // For negative bars, the bar grows downward — label goes below the bar
        if (val < 0) {
          ctx.textBaseline = 'top';
          ctx.fillText(label, bar.x, bar.y + 3);
        } else {
          ctx.textBaseline = 'bottom';
          ctx.fillText(label, bar.x, bar.y - 3);
        }
        ctx.restore();
      });
    });
  }
};

// ── Booking chart drawer — net bookings per month + 3-mo moving avg ────────
// Bars are green for positive net months, red for negative, faded gray for
// zero/future. Clicking a bar jumps to that month's tab in the By Month view.
function _drawBookingChart() {
  const canv = document.getElementById('bookingByMonthChart');
  if (!canv || typeof Chart === 'undefined') return;
  const m = window._bookingChartData;
  if (!m) return;

  const existing = Chart.getChart(canv);
  if (existing) existing.destroy();

  const barColors = m.data.map((v, i) => {
    if (i > m.curMonth) return 'rgba(122,122,133,0.15)'; // future months
    if (v > 0) return 'rgba(76,175,125,0.7)';            // positive net — green
    if (v < 0) return 'rgba(224,92,92,0.7)';             // negative net — red
    return 'rgba(122,122,133,0.2)';                       // zero — faded
  });
  const borderColors = m.data.map((v, i) => {
    if (i > m.curMonth) return 'rgba(122,122,133,0.2)';
    if (v > 0) return '#4caf7d';
    if (v < 0) return '#e05c5c';
    return 'rgba(122,122,133,0.3)';
  });

  new Chart(canv, {
    type: 'bar',
    data: {
      labels: m.labels,
      datasets: [{
        label: 'Net Bookings',
        data: m.data,
        backgroundColor: barColors,
        borderColor:     borderColors,
        borderWidth: 1.5, borderRadius: 5, borderSkipped: false, order: 1,
      },{
        type: 'line',
        label: '3-mo Moving Avg',
        data: m.movingAvg,
        borderColor: '#c07a1a', backgroundColor: 'rgba(192,122,26,0.15)',
        borderWidth: 2.5, pointRadius: 3, pointHoverRadius: 5,
        pointBackgroundColor: '#c07a1a', pointBorderColor: '#c07a1a',
        fill: false, tension: 0.3, spanGaps: false, order: 0,
      }]
    },
    options: {
      responsive: true,
      onHover: (e, els) => { e.native.target.style.cursor = els.length ? 'pointer' : 'default'; },
      onClick: (e, els) => {
        if (!els.length) return;
        const idx = els[0].index;
        if (idx > m.curMonth) return; // ignore clicks on future months
        // Switch to By Month view and jump to the clicked month
        setBkView('month');
        if (typeof setBkMonth === 'function') setBkMonth(idx);
      },
      plugins: {
        legend: {
          display: true, position: 'top', align: 'end',
          labels: { color: '#9a9aaa', font: { size: 10, family: 'DM Sans, sans-serif' }, boxWidth: 12, boxHeight: 8, padding: 10, usePointStyle: false }
        },
        tooltip: {
          mode: 'index', intersect: false,
          filter: (item) => item.parsed.y !== null && item.parsed.y !== undefined,
          callbacks: {
            label: ctx => {
              const v = ctx.parsed.y;
              const prefix = ctx.dataset.label === 'Net Bookings' ? ' Net: ' : ' 3-mo Avg: ';
              const isNeg = v < 0;
              const abs = Math.abs(v||0).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});
              return prefix + (isNeg ? '($' + abs + ')' : '$' + abs);
            }
          }
        }
      },
      scales: {
        x: { ticks: { color: '#9a9aaa', font: { size: 10 } }, grid: { display: false } },
        y: {
          ticks: {
            color: '#9a9aaa', font: { size: 10 },
            callback: v => {
              const abs = Math.abs(v);
              const fmt = abs >= 1000 ? '$' + (abs/1000).toFixed(0) + 'k' : '$' + abs;
              return v < 0 ? '(' + fmt + ')' : fmt;
            }
          },
          grid: { color: 'rgba(255,255,255,0.05)' }, beginAtZero: true
        }
      }
    },
    plugins: [_bookingBarValueLabels]
  });
}


// ── Dashboard manual refresh ───────────────────────────────────────────────
// Targeted re-pull of ONLY the stores the dashboard reads, then re-render. This
// is the fix for billed-revenue (and bookings/backlog) drifting from the DB when
// changes happen out-of-band. It deliberately skips the heavy startup pulls the
// dashboard does not use (timesheets back to 2023, employees, clients, contacts,
// expenses, sections, roles, articles) — that is what makes it a few seconds
// instead of the full ~15s reload.
//
// Stores rebuilt (query shapes mirror loadAllData in supabase-client.js):
//   projects                    ← projects
//   projectInfo                 ← project_info      (billedRevenue + status)
//   window.billedMonthlyData    ← billed_revenue_monthly       (Billed Revenue chart)
//   window.billedCatData        ← billed_revenue_by_category    (Sales by Category chart)
//   taskStore                   ← tasks for open projects       (bookings/backlog/due/overdue)
//   window._bookingClosedTasks  ← current-year tasks, closed projects (booking grid)
//
// Note: taskStore is rebuilt to open-projects-only, exactly as loadAllData does.
// If a closed project happens to be open elsewhere its tasks would need re-loading,
// but nothing on the dashboard depends on that (closed-project money comes from the
// billed summary tables and the booking supplement above).
async function refreshDashboard(btn) {
  // Ensure the spin keyframes exist (injected once — dashboard.css is untouched).
  if (!document.getElementById('rk-refresh-style')) {
    const st = document.createElement('style');
    st.id = 'rk-refresh-style';
    st.textContent =
      '@keyframes rkspin{to{transform:rotate(360deg)}}' +
      '#dashRefreshBtn.refreshing{opacity:.7;cursor:default}' +
      '#dashRefreshBtn.refreshing .rk-icon{animation:rkspin .7s linear infinite}';
    document.head.appendChild(st);
  }

  if (btn && btn.dataset.busy === '1') return; // guard against double-clicks
  if (btn) {
    btn.dataset.busy = '1';
    btn.disabled = true;
    btn.classList.add('refreshing');
    const lbl = btn.querySelector('.rk-label');
    if (lbl) lbl.textContent = 'Refreshing…';
  }

  try {
    if (!sb) throw new Error('Supabase client not ready');

    // Local paginator — mirrors loadAllData's fetchAllPages (which is not in scope here).
    const fetchPages = async (table, sel, orderCol, filterFn) => {
      let rows = [], page = 0;
      while (true) {
        let q = sb.from(table).select(sel).range(page * 1000, page * 1000 + 999);
        q = q.order(orderCol || 'id', { ascending: true });
        if (filterFn) q = filterFn(q);
        const { data, error } = await q;
        if (error) throw new Error('Refresh failed for ' + table + ': ' + (error.message || 'unknown'));
        if (!data || data.length === 0) break;
        rows = rows.concat(data);
        if (data.length < 1000) break;
        page++;
      }
      return rows;
    };

    // Phase 1 — projects + project_info (needed to compute open-project IDs).
    const [projRows, infoRows] = await Promise.all([
      fetchPages('projects',     '*', 'created_at'),
      fetchPages('project_info', '*', 'id'),
    ]);
    const openProjInfoMap = {};
    infoRows.forEach(r => { openProjInfoMap[r.project_id] = r.status || 'active'; });
    const openProjIds = projRows
      .filter(p => (openProjInfoMap[p.id] || 'active') !== 'closed')
      .map(p => p.id);
    const _ys = new Date().getFullYear() + '-01-01';

    // Phase 2 — the dashboard data pulls, in parallel.
    const [taskRows, billedMonthlyRows, billedCatRows, bookingTaskRows] = await Promise.all([
      fetchPages('tasks', '*', 'id', q => q.in('project_id', openProjIds)),
      fetchPages('billed_revenue_monthly',     '*', 'year_month'),
      fetchPages('billed_revenue_by_category', '*', 'year_month'),
      fetchPages('tasks',
        'id,project_id,status,sales_category,fixed_price,cancelled_date,created_at,name,is_legacy_import',
        'id', q => q.or(`created_at.gte.${_ys},cancelled_date.gte.${_ys}`)),
    ]);

    // Rebuild stores — mapping identical to loadAllData.
    projects = projRows.map(r => ({
      id: r.id, name: r.name, color: r.color, emoji: r.emoji, desc: r.description || '', description: r.description || '',
      createdAt: r.created_at ? r.created_at.split('T')[0] : '',
      skip_survey: r.skip_survey === true,
      is_internal: r.is_internal === true
    }));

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

    window.billedMonthlyData = {};
    billedMonthlyRows.forEach(r => {
      if (!window.billedMonthlyData[r.year_month]) window.billedMonthlyData[r.year_month] = 0;
      window.billedMonthlyData[r.year_month] += parseFloat(r.amount) || 0;
    });

    window.billedCatData = {};
    billedCatRows.forEach(r => {
      if (!window.billedCatData[r.year_month]) window.billedCatData[r.year_month] = {};
      window.billedCatData[r.year_month][r.sales_category || 'Uncategorized'] =
        (window.billedCatData[r.year_month][r.sales_category || 'Uncategorized'] || 0) + (parseFloat(r.amount) || 0);
    });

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

    // Re-assign per-project task numbers, matching loadAllData.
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

  } catch (e) {
    console.error('refreshDashboard', e);
  } finally {
    // Stay on the dashboard — no navigation happened, so just re-render.
    // renderDashboard() rebuilds the button fresh, clearing the spinner/disabled state.
    renderDashboard();
  }
}
