
// ===== EMPLOYEE STORE =====
// ===== EMPLOYEE STORE =====
let employees = []; // loaded from Supabase

let editingEmpId = null;
let empColor = '#5b4fcf';

// ===== BALLANTINE ACCRUAL CUTOFF =====
// One-time migration rule: Ballantine employees were onboarded into NUWorkspace
// on 2026-04-12 with opening balances that already reflected any drops occurring
// earlier in their anniversary year. Suppress those earlier drops to avoid
// double-counting. In future anniversary years this has no effect (no drops will
// fall before April 12, 2026 once new anniversary cycles begin).
const BALLANTINE_ACCRUAL_START = new Date('2026-04-12T00:00:00');
const _isBallantineDept = (emp) => isBallantineEmp(emp);
const _dropIsCreditable = (emp, dropDate) => !_isBallantineDept(emp) || dropDate >= BALLANTINE_ACCRUAL_START;

// ===== SICK POLICY (confirmed with Linda, Dec 2026) =====
// Full-time: +24h Jan 1 and +24h May 1. The sick bank is UNCAPPED and keeps
// growing, and it covers sick days — but no more than SICK_YEAR_USE_CAP hours of
// sick can be used in one anniversary year. Sick past that comes out of vacation.
const SICK_YEAR_USE_CAP = 48;
// Vacation: at each anniversary only VAC_CARRYOVER_CAP hours carry forward
// (handbook 7.9); the balance can run over it during the year (use it or lose it).
const VAC_CARRYOVER_CAP = 120;

// ===== ANNIVERSARY TRACKER (employee list bar + card chip) =====
// Next anniversary, days left, how far through the year, and — for full-time
// past their first year — whether they're on track to lose vacation over the
// 120h carryover cap. Projected = balance today + drops still to come this
// anniversary year (including the one on the anniversary itself).
const ANNIV_SOON_DAYS = 30;
function _annivStatus(emp) {
  if (!emp || !emp.hireDate || emp.isActive === false || emp.terminationDate) return null;
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const hire = new Date(emp.hireDate + 'T00:00:00');
  let next = new Date(hire); next.setFullYear(today.getFullYear());
  if (next < today) next.setFullYear(today.getFullYear() + 1);
  const prev = new Date(next); prev.setFullYear(next.getFullYear() - 1);
  const daysLeft = Math.round((next - today) / 86400000);
  const frac = Math.min(1, Math.max(0, (today - prev) / (next - prev)));
  const years = next.getFullYear() - hire.getFullYear();
  let projected = null, mustUse = 0;
  if (emp.empType !== 'parttime' && !emp.isOwner && !isInFirstYear(emp.hireDate) && typeof _computeTimeOffSummary === 'function') {
    try {
      const t = _computeTimeOffSummary(emp);
      if (t) {
        const dropAmt = getVacationAllotment(emp.hireDate) / 4;
        let upcoming = 0;
        for (let q = 1; q <= 4; q++) {
          const d = new Date(prev); d.setMonth(d.getMonth() + q * 3);
          if (d > today && d <= next) upcoming += dropAmt;
        }
        projected = t.vacBankBalance + upcoming;
        mustUse = Math.max(0, projected - VAC_CARRYOVER_CAP);
      }
    } catch (e) { /* summary is best-effort here */ }
  }
  const tone = mustUse > 0 && daysLeft <= 60 ? 'risk' : daysLeft <= ANNIV_SOON_DAYS ? 'soon' : 'normal';
  return { next, daysLeft, frac, years, projected, mustUse, tone };
}
const _annivColor = tone => tone === 'risk' ? '#d04040' : tone === 'soon' ? '#c07a1a' : '#8a8a99';

// ===== SICK ALLOTMENT AS-OF =====
// Returns the sick bank available as of `asOfDate` — opening balance plus every
// creditable Jan 1 / May 1 drop within the anniversary year on or before that
// date (full 24h each; the bank is uncapped). Used by the chronological
// overage walk so each sick entry is judged against the bank that existed on the day
// it was taken, not against today's accumulated total. This is the fix for the
// regression where a May 1 drop retroactively covered an April sick day and silently
// short-circuited the spill-to-vacation rule.
function _sickAllotmentAsOf(asOfDate, opening, annivRange, emp) {
  if (!annivRange) return opening;
  let running = opening;
  for (let y = annivRange.start.getFullYear(); y <= annivRange.end.getFullYear(); y++) {
    for (const mo of [0, 4]) { // Jan=0, May=4
      const drop = new Date(y, mo, 1);
      if (drop > annivRange.start && drop <= annivRange.end &&
          drop <= asOfDate && _dropIsCreditable(emp, drop)) {
        // Full 24h every drop. The old version capped growth at 48h, which made
        // a bank over 48 cover unlimited sick and a bank under 48 grow too
        // slowly. The 48h limit is now on USE per year (SICK_YEAR_USE_CAP),
        // applied in the overage walks.
        running += 24;
      }
    }
  }
  return running;
}

// ===== SICK ENTRIES IN RANGE =====
// Collects per-day sick hours from tsData inside the anniversary window, merging
// the multiple legacy category labels into a single number per day. Returned sorted
// chronologically so the overage walk can process them in order.
function _collectSickEntriesInRange(empId, annivRange) {
  if (!annivRange) return [];
  const SICK_CAT_KEYS = ['Sick', 'Sick Time', '\u2B21 Sick Time'];
  const entries = [];
  const rangeStart = annivRange.start;
  const rangeEnd   = annivRange.end;
  Object.keys(tsData).forEach(key => {
    if (!key.startsWith('oh_' + empId + '|')) return;
    const weekKey = key.split('|')[1];
    if (!weekKey) return;
    const weekDate = new Date(weekKey + 'T00:00:00');
    const weekEnd = new Date(weekDate); weekEnd.setDate(weekDate.getDate() + 6);
    if (weekEnd < rangeStart || weekDate >= rangeEnd) return;
    const oh = tsData[key] || {};
    const byDay = {};
    SICK_CAT_KEYS.forEach(cat => {
      Object.entries(oh[cat] || {}).forEach(([di, hrs]) => {
        byDay[di] = (byDay[di] || 0) + (parseFloat(hrs) || 0);
      });
    });
    Object.entries(byDay).forEach(([di, hrs]) => {
      if (hrs <= 0) return;
      const d = new Date(weekDate);
      d.setDate(weekDate.getDate() + parseInt(di));
      if (d < rangeStart || d >= rangeEnd) return;
      entries.push({ date: d.toISOString().slice(0,10), hrs: hrs });
    });
  });
  entries.sort((a,b) => a.date.localeCompare(b.date));
  return entries;
}



// ===== EMPLOYEES PANEL =====
// ===== EMPLOYEES PANEL =====
function openEmployeesPanel(el) {

  document.querySelectorAll('.nav-item').forEach(n => n.classList.remove('active'));
  if (el) el.classList.add('active');
  activeProjectId = null;
  
  activeProjectId = null;
  document.querySelectorAll('.nav-item').forEach(n => n.classList.remove('active'));
  if (el) el.classList.add('active');
  document.getElementById('topbarName').textContent = 'Employees';
  document.querySelectorAll('.view-panel').forEach(p => p.classList.remove('active'));
  document.getElementById('panel-employees').classList.add('active');
  _myInfoReadOnly = false;  // ensure full edit rights in the manager view
  _loadCmmcScreenedIds().then(() => renderEmployeesPanel(''));
}

let empDetailOpen = null;
let empProfileTab = 'profile'; // 'profile' | 'lifecycle' | 'hrrecords'
let lifecycleCache = {}; // empId -> lifecycle records
let hrRecordsCache = {}; // empId -> { reviews: [], discipline: [] }
let _myInfoReadOnly = false; // when true, Lifecycle/HR tabs render read-only even for managers
// Note: `templates` is declared in admin.js. We populate it here on demand.

// Ensure the templates global is populated from Supabase before any lifecycle
// rendering touches it. Safe to call repeatedly — only hits the DB once.
async function _ensureTemplatesLoaded() {
  if (typeof templates !== 'undefined' && templates && templates.length) return;
  if (!sb) return;
  try {
    const { data, error } = await sb.from('templates')
      .select('*')
      .eq('is_active', true)
      .order('sort_order');
    if (error) {
      console.error('Failed to load templates:', error);
      if (typeof templates !== 'undefined') templates = [];
      return;
    }
    // Assign to the shared global (declared in admin.js)
    templates = data || [];
  } catch (e) {
    console.error('Failed to load templates:', e);
    if (typeof templates !== 'undefined') templates = [];
  }
}

// ── Time-off helpers ────────────────────────────────────────────────────────

// ── Company Holidays: hybrid DB + federal-rule fallback ─────────────────────
//
// The official source of truth is the `company_holidays` Supabase table,
// editable from Setup → Scheduler Settings → Company Holidays. The table is
// loaded into `_holidaysCache` at app boot (current year + next year, see
// app.js) and refreshed when the admin saves edits.
//
// `getHolidays(year)` stays synchronous so existing callers (Home upcoming
// card, scheduler stripe, employee card chips, PTO accrual walk) don't have
// to change. If the requested year is not yet cached, the federal-rule
// calculation is returned synchronously and a background fetch populates the
// cache for next time. If the year exists in DB but has zero rows (admin
// intentionally cleared it), we honor that as "no paid holidays" rather than
// silently falling back, by storing an empty array in the cache.

const _holidaysCache = {};          // { 2026: [...], 2027: [...] }
const _holidaysFetchInFlight = {};  // { 2026: Promise, ... }

// Federal-rule calculation. Used as: (a) the seed source for the
// "Auto-seed from federal rules" button in Setup, (b) the synchronous
// fallback when a year has not yet been loaded from the DB.
function getHolidaysFromFederalRule(year) {
  // Compute variable holidays for a given year
  const easterDate = y => {
    const f = Math.floor, a = y%19, b = f(y/100), c = y%100,
      d = f(b/4), e = b%4, g = f((8*b+13)/25), h = (19*a+b-d-g+15)%30,
      i = f(c/4), k = c%4, l = (32+2*e+2*i-h-k)%7,
      m = f((a+11*h+19*l)/433), n = f((h+l-7*m+90)/25), p = (h+l-7*m+33*n+19)%32;
    return new Date(y, n-1, p);
  };
  const addDays = (d, n) => { const r = new Date(d); r.setDate(r.getDate()+n); return r; };
  const nthWeekday = (y, m, wd, n) => { const d = new Date(y, m, 1); let c = 0; while(d.getMonth()===m){if(d.getDay()===wd){c++;if(c===n)return new Date(d);}d.setDate(d.getDate()+1);} };
  const lastWeekday = (y, m, wd) => { const d = new Date(y, m+1, 0); while(d.getDay()!==wd)d.setDate(d.getDate()-1); return d; };
  const fmt = d => d.getFullYear() + '-' + String(d.getMonth()+1).padStart(2,'0') + '-' + String(d.getDate()).padStart(2,'0');
  const easter = easterDate(year);
  const goodFriday = addDays(easter, -2);
  const memorialDay = lastWeekday(year, 4, 1); // last Monday of May
  const laborDay = nthWeekday(year, 8, 1, 1);  // 1st Monday Sep
  const columbusDay = nthWeekday(year, 9, 1, 2); // 2nd Monday Oct
  const thanksgiving = nthWeekday(year, 10, 4, 4); // 4th Thursday Nov
  const blackFriday = addDays(thanksgiving, 1);
  // Federal observed-date rule: fixed-date holidays falling on Saturday shift
  // to the Friday before; those falling on Sunday shift to the Monday after.
  // Floating Monday/Thursday holidays (MLK, Presidents', Memorial, Labor,
  // Columbus, Thanksgiving) never need shifting. Good Friday is always Friday.
  // Black Friday is always Friday (follows Thanksgiving).
  //
  // Collision rule: if the observed (shifted) date is already another holiday,
  // the shift is skipped — that day simply isn't observed as a workday holiday.
  // This handles Christmas Day on Saturday (would shift onto Christmas Eve Fri)
  // and New Year's Day on Saturday (would shift onto New Year's Eve Fri).
  const FIXED_HOLIDAYS_OBSERVED = new Set([
    "New Year's Eve", "New Year's Day", "Juneteenth", "Independence Day",
    "Veterans Day", "Christmas Eve", "Christmas Day"
  ]);
  const observedDate = (d) => {
    const dow = d.getDay();
    if (dow === 6) return addDays(d, -1); // Saturday → Friday before
    if (dow === 0) return addDays(d,  1); // Sunday → Monday after
    return d;
  };

  const raw = [
    { name: "New Year's Eve",    date: new Date(year-1, 11, 31) },
    { name: "New Year's Day",    date: new Date(year, 0, 1) },
    { name: "Martin Luther King Jr. Day", date: nthWeekday(year, 0, 1, 3) },
    { name: "Presidents' Day",   date: nthWeekday(year, 1, 1, 3) },
    { name: "Good Friday",       date: goodFriday },
    { name: "Memorial Day",      date: memorialDay },
    { name: "Juneteenth",        date: new Date(year, 5, 19) },
    { name: "Independence Day",  date: new Date(year, 6, 4) },
    { name: "Labor Day",         date: laborDay },
    { name: "Columbus Day",      date: columbusDay },
    { name: "Veterans Day",      date: new Date(year, 10, 11) },
    { name: "Thanksgiving Day",  date: thanksgiving },
    { name: "Black Friday",      date: blackFriday },
    { name: "Christmas Eve",     date: new Date(year, 11, 24) },
    { name: "Christmas Day",     date: new Date(year, 11, 25) },
  ];

  // First pass: compute target dates with observed-rule shifting applied.
  const targets = raw.map(h => {
    if (!FIXED_HOLIDAYS_OBSERVED.has(h.name)) return { ...h, target: h.date, shifted: false };
    const target = observedDate(h.date);
    return { ...h, target, shifted: target.getTime() !== h.date.getTime() };
  });

  // Second pass: detect collisions. If a shifted holiday lands on a date that's
  // already occupied by another holiday's target date, skip the shift entirely.
  const occupiedByUnshifted = new Set(
    targets.filter(t => !t.shifted).map(t => fmt(t.target))
  );

  const holidays = targets
    .filter(t => !(t.shifted && occupiedByUnshifted.has(fmt(t.target))))
    .map(t => ({
      name: t.shifted ? `${t.name} (observed)` : t.name,
      date: fmt(t.target)
    }));

  return holidays;
}

// ── Hybrid getHolidays: cache → DB → federal fallback ───────────────────────

// Synchronous getter. Returns DB-backed holidays for the year if cached,
// otherwise federal-rule fallback. Triggers a background DB fetch on miss
// so subsequent calls get the real data.
function getHolidays(year) {
  if (_holidaysCache[year] !== undefined) {
    return _holidaysCache[year];
  }
  // Cache miss → kick off async fetch (fire-and-forget) and return fallback
  loadHolidaysFromDB(year).catch(err =>
    console.warn('[holidays] background fetch failed for ' + year + ':', err)
  );
  return getHolidaysFromFederalRule(year);
}

// Async DB loader. Fetches the year's holidays from Supabase and stores them
// in the cache. If the year has zero rows in the DB, we still cache an empty
// array (the admin's intent — no holidays — rather than continuing to fall
// back to federal-rule forever). Multiple concurrent calls for the same year
// share one in-flight promise.
async function loadHolidaysFromDB(year) {
  if (_holidaysFetchInFlight[year]) return _holidaysFetchInFlight[year];
  if (typeof sb === 'undefined' || !sb) {
    // Supabase client not yet initialized — fall back to federal rule.
    // app.js calls loadHolidaysFromDB after auth, so this should be rare.
    return getHolidaysFromFederalRule(year);
  }
  const promise = (async () => {
    try {
      const { data, error } = await sb.from('company_holidays')
        .select('name, holiday_date, sort_order')
        .eq('year', year)
        .neq('status', 'pending_add')   // approved schedule only (editors can read pending rows)
        .order('holiday_date', { ascending: true });
      if (error) throw error;
      if (data && data.length > 0) {
        // Sort by sort_order first (nulls last), then by date
        const rows = data.slice().sort((a, b) => {
          const sa = a.sort_order == null ? Infinity : a.sort_order;
          const sb_ = b.sort_order == null ? Infinity : b.sort_order;
          if (sa !== sb_) return sa - sb_;
          return a.holiday_date.localeCompare(b.holiday_date);
        });
        _holidaysCache[year] = rows.map(r => ({
          name: r.name,
          date: r.holiday_date  // already in YYYY-MM-DD form
        }));
      } else {
        // No rows configured for this year → federal-rule fallback. We do
        // NOT cache an empty array here, because "no rows" most likely means
        // "admin hasn't set this year up yet", not "no paid holidays". Cache
        // the fallback so we don't re-query on every call.
        _holidaysCache[year] = getHolidaysFromFederalRule(year);
      }
      return _holidaysCache[year];
    } catch (e) {
      console.error('[holidays] DB load failed for ' + year + ':', e);
      // On error, fall back to federal rule but don't cache — we'll retry
      // next time. Returning here avoids breaking the page.
      return getHolidaysFromFederalRule(year);
    } finally {
      delete _holidaysFetchInFlight[year];
    }
  })();
  _holidaysFetchInFlight[year] = promise;
  return promise;
}

// Invalidate cache for a given year (called from Setup after admin saves).
// Force-refetches and re-warms the cache so the next getHolidays() call
// returns fresh data.
async function invalidateHolidaysCache(year) {
  delete _holidaysCache[year];
  delete _holidaysFetchInFlight[year];
  return loadHolidaysFromDB(year);
}

// Expose to admin.js (Setup UI) and app.js (boot pre-warm)
window.loadHolidaysFromDB = loadHolidaysFromDB;
window.invalidateHolidaysCache = invalidateHolidaysCache;
window.getHolidaysFromFederalRule = getHolidaysFromFederalRule;

// ── Vacation request helpers (shared with timesheet.js Approvals tab) ───────

// Working days in a request: Mon–Fri only, minus approved company holidays.
// Thu → following Mon is 3, not 5. Dates are 'YYYY-MM-DD' strings.
function vacationWorkdays(startStr, endStr) {
  if (!startStr || !endStr) return 0;
  const fmt = d => d.getFullYear() + '-' + String(d.getMonth()+1).padStart(2,'0') + '-' + String(d.getDate()).padStart(2,'0');
  const d = new Date(startStr + 'T00:00:00');
  const end = new Date(endStr + 'T00:00:00');
  const holCache = {};
  let n = 0;
  while (d <= end) {
    const dow = d.getDay();
    if (dow !== 0 && dow !== 6) {
      const y = d.getFullYear();
      if (!holCache[y]) holCache[y] = new Set((getHolidays(y) || []).map(h => h.date));
      if (!holCache[y].has(fmt(d))) n++;
    }
    d.setDate(d.getDate() + 1);
  }
  return n;
}

// Does employee e's role hold capability cap? Mirrors can() in auth.js for
// someone other than the signed-in user.
function _empHasCap(e, cap) {
  if (e.roleId && typeof permissionRoles !== 'undefined' && permissionRoles.length) {
    const r = permissionRoles.find(x => x.id === e.roleId);
    if (r) return !!((r.capabilities || {})[cap]);
  }
  // Roleless fallback mirrors can() in auth.js: approve_all_timesheets follows manager level
  return cap === 'approve_all_timesheets' && e.permissionLevel === 'manager';
}

// Signed-in user can do the HR step (Setup > Permissions > "HR Review Time Off").
function canHrReviewTimeOff() {
  return !!(currentEmployee && (currentEmployee.isOwner || (typeof can === 'function' && can('hr_review_time_off'))));
}

// Active employees whose role holds HR Review Time Off, excluding excludeId.
function _hrReviewerIds(excludeId) {
  return employees
    .filter(e => e.isActive !== false && e.id !== excludeId && _empHasCap(e, 'hr_review_time_off'))
    .map(e => e.id);
}

// Who gives the final (supervisor) approval: the employee's Reports To person,
// or, if none is set, the owners.
function _vacSupervisorNotifyIds(emp) {
  const sup = emp.approverId && employees.find(e => e.id === emp.approverId && e.isActive !== false);
  const ids = sup ? [sup.id]
    : employees.filter(e => e.isActive !== false && e.isOwner).map(e => e.id);
  return [...new Set(ids)].filter(id => id !== emp.id);
}

// Can the signed-in user give the final approval for this employee?
function _canFinalApproveVacation(emp) {
  if (!currentEmployee || !emp) return false;
  if (emp.approverId) return emp.approverId === currentEmployee.id;
  return !!currentEmployee.isOwner;
}

// Status badge text/colour. 'pending' now means "waiting on the supervisor".
function vacStatusMeta(r) {
  if (r.status === 'hr_review') return { color: '#e8a234', label: '⏳ Waiting on HR' };
  if (r.status === 'pending') {
    const emp = employees.find(e => e.id === r.employee_id);
    const sup = emp && emp.approverId && employees.find(e => e.id === emp.approverId);
    return { color: '#e8a234', label: sup ? '⏳ Waiting on ' + sup.name.split(' ')[0] : '⏳ No supervisor set — waiting on owners' };
  }
  if (r.status === 'approved') return { color: '#4caf7d', label: '✓ Approved' };
  if (r.status === 'rejected') return { color: '#d04040', label: '✗ Rejected' };
  return { color: '#888', label: r.status };
}

// Email via the send-notification edge function's generic 'purchase_notice'
// type (subject + lines + link to Workspace). Best-effort: never blocks or
// fails the approval itself.
function _vacEmail(ids, subject, lines) {
  if (!sb || !ids || !ids.length) return;
  try {
    sb.functions.invoke('send-notification', {
      body: { type: 'purchase_notice', data: { recipientIds: ids, subject, lines: lines || [] } },
    }).catch(e => console.warn('[vacation] email notice failed', e));
  } catch (e) { console.warn('[vacation] email notice failed', e); }
}

// ── Half-day vacation ──
// vacation_requests.half_day is null (full days), 'am' or 'pm'. Half days are
// always a single date. Times match the Scheduler's AM / PM quick-fill.
const VAC_HALF = {
  am: { label: 'morning',   start: '08:00', end: '12:00' },
  pm: { label: 'afternoon', start: '12:00', end: '17:00' },
};
// "3 days", "1 day" or "½ day, afternoon"
function vacDaysText(r) {
  const days = vacationWorkdays(r.start_date, r.end_date);
  if (VAC_HALF[r.half_day] && days > 0) return '½ day, ' + VAC_HALF[r.half_day].label;
  return days + ' day' + (days !== 1 ? 's' : '');
}
// "Dec 22, 2026 → Dec 24, 2026" or "Dec 22, 2026, ½ day afternoon"
function vacRangeText(r, fmt) {
  const half = VAC_HALF[r.half_day];
  return half ? `${fmt(r.start_date)}, ½ day ${half.label}` : `${fmt(r.start_date)} → ${fmt(r.end_date)}`;
}

// Plain-text lines describing a request, for emails.
function _vacEmailLines(req, empName) {
  const fmtD = d => new Date(d + 'T00:00:00').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
  const half = VAC_HALF[req.half_day];
  const lines = [
    'Employee: ' + empName,
    (half ? 'Date: ' : 'Dates: ') + vacRangeText(req, fmtD),
    'Workdays: ' + (half ? '½' : vacationWorkdays(req.start_date, req.end_date)),
  ];
  if (req.notes) lines.push('Notes: ' + req.notes);
  return lines;
}

async function _vacNotify(ids, preview, email) {
  if (email) _vacEmail(ids, email.subject, email.lines);
  if (!sb || !ids || !ids.length) return;
  try {
    const { error } = await sb.from('chatter_notifs').insert(ids.map(nid => ({
      employee_id:   nid,
      proj_id:       null,
      msg_id:        null,
      from_name:     currentEmployee?.name || 'Manager',
      from_initials: currentEmployee?.initials || 'M',
      from_color:    currentEmployee?.color || '#888',
      preview:       preview,
      is_read:       false,
      created_at:    new Date().toISOString(),
    })));
    if (error) console.error('vacation notif insert error:', error);
  } catch(e) { console.error('vacation notif exception:', e); }
}

function getVacationAllotment(hireDateStr) {
  if (!hireDateStr) return 0;
  const hire = new Date(hireDateStr + 'T00:00:00');
  const today = new Date();
  const yearsWorked = (today - hire) / (365.25 * 24 * 60 * 60 * 1000);
  if (yearsWorked < 5) return 80; // 2 weeks
  // After 5 years: 80 + 8hrs (1 day) per additional year, max 120hrs (3 weeks)
  return Math.min(120, 80 + Math.floor(yearsWorked - 5) * 8);
}

function getFirstAnniversary(hireDateStr) {
  if (!hireDateStr) return null;
  const hire = new Date(hireDateStr + 'T00:00:00');
  const anniv = new Date(hire);
  anniv.setFullYear(hire.getFullYear() + 1);
  return anniv;
}

function isInFirstYear(hireDateStr) {
  if (!hireDateStr) return false;
  const firstAnniv = getFirstAnniversary(hireDateStr);
  return firstAnniv > new Date();
}

function getQuarterlyAccrual(hireDateStr, annivStart, emp) {
  // Returns how much vacation has accrued so far in the current anniversary year.
  // Rule: NO vacation accrues during the first year of employment.
  // On the first anniversary the full allotment drops at once.
  // From year 2 onward, quarterly drops apply.
  // `emp` optional — if provided and employee is Ballantine (company), drops before
  // BALLANTINE_ACCRUAL_START are suppressed (already in their opening balance).
  const today = new Date();

  if (!hireDateStr) return 0;

  // Still in first year — no vacation earned yet
  if (isInFirstYear(hireDateStr)) return 0;

  const allotment = getVacationAllotment(hireDateStr);
  const dropAmt = allotment / 4;

  if (!annivStart) {
    // Fallback: if no annivStart, use calendar quarters but only after first anniversary
    const quarter = Math.floor(today.getMonth() / 3) + 1;
    return dropAmt * quarter;
  }

  // Is this the first anniversary year? (annivStart === first anniversary date)
  const firstAnniv = getFirstAnniversary(hireDateStr);
  const isFirstAnnivYear = Math.abs(annivStart - firstAnniv) < 24 * 60 * 60 * 1000; // within 1 day

  if (isFirstAnnivYear) {
    // The 80h lump sum already dropped at the first anniversary and is reflected
    // in the employee's vacBank opening balance. Just apply standard quarterly drops.
    let accrued = 0;
    for (let q = 1; q <= 4; q++) {
      const dropDate = new Date(annivStart.getFullYear(), annivStart.getMonth() + (q * 3), annivStart.getDate());
      if (dropDate <= today && _dropIsCreditable(emp, dropDate)) accrued += dropAmt;
    }
    return accrued;
  }

  // Year 2+ — standard quarterly drops from annivStart
  let accrued = 0;
  for (let q = 1; q <= 4; q++) {
    const dropDate = new Date(annivStart.getFullYear(), annivStart.getMonth() + (q * 3), annivStart.getDate());
    if (dropDate <= today && _dropIsCreditable(emp, dropDate)) accrued += dropAmt;
  }
  return accrued;
}

function getPartTimeSickAccrued(empId, calYear) {
  // Part-time only: 1h sick per 30h worked, calendar year Jan 1 – Dec 31, max 40h
  // Counts both project hours AND overhead work hours (General Overhead, Sales Support, etc.)
  // Does NOT count sick/vacation/holiday/personal/snow day hours
  const NON_WORK_CATS = ['Sick', 'Sick Time', 'Vacation Time', 'Personal Time', 'Holiday', 'Snow Day'];
  const yr = calYear || new Date().getFullYear();
  const rangeStart = new Date(yr, 0, 1);
  const rangeEnd   = new Date(yr + 1, 0, 1);
  let totalHoursWorked = 0;
  Object.entries(tsData).forEach(([key, rows]) => {
    const isOh = key.startsWith('oh_');
    const baseKey = isOh ? key.slice(3) : key;
    if (!baseKey.startsWith(empId + '|')) return;
    const weekKey = baseKey.split('|')[1];
    if (!weekKey) return;
    const weekDate = new Date(weekKey + 'T00:00:00');
    if (weekDate < rangeStart || weekDate >= rangeEnd) return;
    if (!isOh && Array.isArray(rows)) {
      // Regular project hours
      rows.forEach(row => {
        if (row.hours) totalHoursWorked += Object.values(row.hours).reduce((s,h)=>s+(parseFloat(h)||0),0);
      });
    } else if (isOh && rows && typeof rows === 'object') {
      // Overhead work hours only — skip PTO categories
      Object.entries(rows).forEach(([cat, dayMap]) => {
        const normCat = cat.replace(/^\d+-/, '').replace(/^⬡\s*/, '').trim();
        if (NON_WORK_CATS.some(c => normCat.includes(c))) return;
        if (!dayMap) return;
        Object.values(dayMap).forEach(h => { totalHoursWorked += parseFloat(h) || 0; });
      });
    }
  });
  return Math.min(40, Math.floor(totalHoursWorked / 30)); // 1h per 30h worked, capped at 40h
}

function getTimeOffUsed(empId, year, annivStart, annivEnd) {
  const used = { vacation: 0, sick: 0, holiday: 0, holidayDays: [] };
  // If anniversary dates provided, use them; otherwise fall back to calendar year
  const rangeStart = annivStart || new Date(year, 0, 1);
  const rangeEnd   = annivEnd   || new Date(year + 1, 0, 1);
  const allWeekKeys = new Set();
  Object.keys(tsData).forEach(k => {
    if (k.startsWith(empId + '|') && !k.startsWith('oh_')) allWeekKeys.add(k.split('|')[1]);
    if (k.startsWith('oh_' + empId + '|')) allWeekKeys.add(k.split('|')[1]);
  });
  allWeekKeys.forEach(weekKey => {
    if (!weekKey) return;
    const weekDate = new Date(weekKey + 'T00:00:00');
    // Include week if any day of it could fall in range (week spans Mon-Sun)
    const weekEnd = new Date(weekDate); weekEnd.setDate(weekDate.getDate() + 6);
    if (weekEnd < rangeStart || weekDate >= rangeEnd) return;
    const ohKey = 'oh_' + empId + '|' + weekKey;
    const oh = tsData[ohKey] || {};
    // Vacation — check each day individually so Dec weeks don't bleed into next year
    const vacByDay = oh['Vacation Time'] || {};
    Object.entries(vacByDay).forEach(([di, hrs]) => {
      const h = parseFloat(hrs) || 0;
      if (h <= 0) return;
      const d = new Date(weekDate);
      d.setDate(weekDate.getDate() + parseInt(di));
      if (d < rangeStart || d >= rangeEnd) return;
      used.vacation += h;
    });
    // Sick — check each day individually too
    // Merge all sick category variants into one map per day
    const sickMerged = {};
    ['Sick', 'Sick Time', '⬡ Sick Time'].forEach(cat => {
      Object.entries(oh[cat] || {}).forEach(([di, hrs]) => {
        sickMerged[di] = (sickMerged[di] || 0) + (parseFloat(hrs) || 0);
      });
    });
    Object.entries(sickMerged).forEach(([di, h]) => {
      if (h <= 0) return;
      const d = new Date(weekDate);
      d.setDate(weekDate.getDate() + parseInt(di));
      if (d < rangeStart || d >= rangeEnd) return;
      used.sick += h;
    });
    // Holiday / Snow Day - track per day
    // Merge Holiday and Snow Day into one map
    const holMerged = {};
    ['Holiday', 'Snow Day'].forEach(cat => {
      Object.entries(oh[cat] || {}).forEach(([di, hrs]) => {
        holMerged[di] = (holMerged[di] || 0) + (parseFloat(hrs) || 0);
      });
    });
    const holByDay = holMerged;
    Object.entries(holByDay).forEach(([di, hrs]) => {
      const h = parseFloat(hrs) || 0;
      if (h <= 0) return;
      // di is 0=Sun...6=Sat, week starts Sunday
      const d = new Date(weekDate);
      d.setDate(weekDate.getDate() + parseInt(di));
      if (d < rangeStart || d >= rangeEnd) return;
      const dateStr = d.getFullYear() + '-' + String(d.getMonth()+1).padStart(2,'0') + '-' + String(d.getDate()).padStart(2,'0');
      used.holiday += h;
      used.holidayDays.push({ date: dateStr, hrs: h });
    });
  });
  return used;
}

// ── Employee panel ───────────────────────────────────────────────────────────

let showInactiveEmployees = false;
let empDeptFilter = 'all'; // 'all' | 'nulabs' | 'ballantine'
let cmmcScreenedIds = new Set(); // employee_ids with a completed screening record

async function _loadCmmcScreenedIds() {
  try {
    const { data } = await sb.from('cmmc_personnel_records')
      .select('employee_id')
      .eq('record_type', 'screening');
    cmmcScreenedIds = new Set((data || []).map(r => r.employee_id).filter(Boolean));
  } catch(e) {
    cmmcScreenedIds = new Set();
  }
}

function toggleInactiveEmployees() {
  showInactiveEmployees = !showInactiveEmployees;
  renderEmployeesPanel(document.getElementById('empSearch')?.value || '');
}

function setEmpDeptFilter(dept) {
  empDeptFilter = dept;
  renderEmployeesPanel(document.getElementById('empSearch')?.value || '');
}

function renderEmployeesPanel(search) {
  const q = (search || '').toLowerCase();
  const filtered = employees.filter(e => {
    const _empInactive = e.isActive === false || !!e.terminationDate;
    if (!showInactiveEmployees && _empInactive) return false;
    if (empDeptFilter === 'ballantine' && !isBallantineEmp(e)) return false;
    if (empDeptFilter === 'nulabs' && isBallantineEmp(e)) return false;
    return e.name.toLowerCase().includes(q) ||
      e.role.toLowerCase().includes(q) ||
      (e.dept || '').toLowerCase().includes(q);
  }).sort((a, b) => {
    const lastA = a.name.trim().split(' ').slice(-1)[0].toLowerCase();
    const lastB = b.name.trim().split(' ').slice(-1)[0].toLowerCase();
    return lastA.localeCompare(lastB);
  });
  const inactiveCount = employees.filter(e => e.isActive === false || !!e.terminationDate).length;
  const deptBtn = (label, val) => `<button onclick="setEmpDeptFilter('${val}')"
    style="flex:1;padding:4px 6px;font-size:10px;font-weight:600;border-radius:6px;cursor:pointer;border:1px solid var(--border);
    background:${empDeptFilter===val?'var(--amber)':'var(--surface2)'};color:${empDeptFilter===val?'#000':'var(--muted)'};transition:background .15s">${label}</button>`;
  const body = document.getElementById('empPanelBody');
  body.innerHTML = `
    <div style="display:flex;height:100%;gap:0;overflow:hidden">
      <!-- Left: employee list -->
      <div style="width:260px;flex-shrink:0;border-right:1px solid var(--border);overflow-y:auto;background:var(--surface)">
        <div style="padding:16px 14px 10px;border-bottom:1px solid var(--border);display:flex;align-items:center;gap:8px">
          <input style="flex:1;background:var(--surface2);border:1px solid var(--border);border-radius:8px;padding:6px 10px;font-size:12px;color:var(--text);font-family:'DM Sans',sans-serif;outline:none"
            placeholder="Search…" value="${q}" oninput="renderEmployeesPanel(this.value)" id="empSearch" />
          <button onclick="openEmployeeModal(null)" style="background:var(--amber);border:none;border-radius:8px;padding:6px 10px;font-size:11px;font-weight:600;color:#000;cursor:pointer;white-space:nowrap">+ Add</button>
        </div>
        ${can('manage_employees') ? `<div style="padding:6px 14px;border-bottom:1px solid var(--border)">
          <button onclick="openBulkLifecycleModal()" style="width:100%;background:none;border:1px solid var(--border);border-radius:6px;padding:4px 8px;font-size:10px;color:var(--muted);cursor:pointer;text-align:left">
            📋 Bulk lifecycle update
          </button>
        </div>` : ''}
        <div style="padding:6px 14px;border-bottom:1px solid var(--border);display:flex;gap:4px">
          ${deptBtn('All', 'all')}
          ${deptBtn('NU Labs', 'nulabs')}
          ${deptBtn('Ballantine', 'ballantine')}
        </div>
        ${inactiveCount > 0 ? `<div style="padding:6px 14px;border-bottom:1px solid var(--border)">
          <button onclick="toggleInactiveEmployees()" style="width:100%;background:none;border:1px solid var(--border);border-radius:6px;padding:4px 8px;font-size:10px;color:var(--muted);cursor:pointer;text-align:left">
            ${showInactiveEmployees ? '👁 Hide' : '👁 Show'} ${inactiveCount} inactive employee${inactiveCount!==1?'s':''}
          </button>
        </div>` : ''}
        <div>
          ${filtered.map(e => {
            const isInactive = e.isActive === false || !!e.terminationDate;
            const termLabel = e.terminationDate ? 'Terminated ' + new Date(e.terminationDate+'T00:00:00').toLocaleDateString('en-US',{month:'short',day:'numeric',year:'numeric'}) : 'Inactive';
            const hasScreening = cmmcScreenedIds.has(e.id);
            const isBallantine = isBallantineEmp(e);
            const shieldBadge = isInactive || isBallantine ? '' :
              hasScreening
                ? `<span title="CMMC screening record on file" style="font-size:13px;line-height:1;flex-shrink:0">🛡️</span>`
                : `<span title="No CMMC screening record — click to add" style="font-size:12px;flex-shrink:0;opacity:0.5;cursor:pointer" onclick="event.stopPropagation();openCompliancePanel(null);complianceSwitchTab('personnel')">⚠️</span>`;
            return `
            <div onclick="showEmpProfile('${e.id}')" id="emplistrow-${e.id}"
              style="display:flex;align-items:center;gap:10px;padding:10px 14px;cursor:pointer;border-bottom:1px solid var(--border);transition:background .12s;opacity:${isInactive?'0.55':'1'};${empDetailOpen===e.id?'background:var(--surface2);border-left:3px solid var(--amber);':'border-left:3px solid transparent;'}"
              onmouseover="if('${e.id}'!==empDetailOpen)this.style.background='var(--surface2)'" onmouseout="if('${e.id}'!==empDetailOpen)this.style.background=''">
              <div style="width:34px;height:34px;border-radius:50%;background:${e.color};display:flex;align-items:center;justify-content:center;font-size:11px;font-weight:700;color:#fff;flex-shrink:0">${e.initials}</div>
              <div style="overflow:hidden;flex:1">
                <div style="font-size:13px;font-weight:600;color:var(--text);white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${e.name}</div>
                <div style="font-size:11px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${isInactive ? '<span style="color:var(--red);font-weight:600">'+termLabel+'</span>' : e.role+(e.dept?' · '+e.dept:'')}</div>
                ${(() => {
                  const a = isInactive ? null : _annivStatus(e);
                  if (!a) return '';
                  const c = _annivColor(a.tone);
                  const dateStr = a.next.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
                  const label = a.daysLeft === 0 ? 'Anniversary today' : a.daysLeft <= 60 ? `Anniv. in ${a.daysLeft} day${a.daysLeft === 1 ? '' : 's'}` : '';
                  const tip = `Next anniversary ${a.next.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })} (${a.daysLeft} days)` + (a.mustUse > 0 ? ` — must use ${+a.mustUse.toFixed(1)}h of vacation or lose it` : '');
                  return `<div title="${tip}" style="display:flex;align-items:center;gap:6px;margin-top:4px">
                    <div style="flex:1;height:3px;border-radius:2px;background:var(--surface3);overflow:hidden"><div style="height:100%;width:${Math.round(a.frac * 100)}%;background:${c}"></div></div>
                    ${label ? `<span style="font-size:10px;font-weight:600;color:${c};white-space:nowrap">${label}${a.tone === 'risk' ? ' ⚠' : ''}</span>` : `<span style="font-size:10px;color:var(--muted);white-space:nowrap">${dateStr}</span>`}
                  </div>`;
                })()}
              </div>
              ${shieldBadge}
            </div>`;}).join('')}
        </div>
      </div>
      <!-- Right: profile -->
      <div id="empProfilePane" style="flex:1;overflow-y:auto;padding:28px 32px;background:var(--bg)">
        <div style="display:flex;align-items:center;justify-content:center;height:100%;color:var(--muted);font-size:14px;flex-direction:column;gap:10px">
          <div style="font-size:36px">👤</div>
          <div>Select an employee to view their profile</div>
        </div>
      </div>
    </div>
  `;
  if (empDetailOpen) showEmpProfile(empDetailOpen);
}

function showEmpProfile(empId, annivOffset) {
  annivOffset = annivOffset || 0;
  empDetailOpen = empId;
  // Highlight in list
  document.querySelectorAll('[id^="emplistrow-"]').forEach(el => {
    const eid = el.id.replace('emplistrow-','');
    el.style.background = eid === empId ? 'var(--surface2)' : '';
    el.style.borderLeft = eid === empId ? '3px solid var(--amber)' : '3px solid transparent';
  });
  const pane = document.getElementById('empProfilePane');
  if (!pane) return;
  const emp = employees.find(e => e.id === empId);
  if (!emp) return;

  const isInactive = emp.isActive === false || !!emp.terminationDate;
  const year = new Date().getFullYear() + annivOffset;
  // Calculate anniversary year window from hire date, shifted by annivOffset
  const _annivRange = (() => {
    if (!emp.hireDate) return null;
    const hire = new Date(emp.hireDate + 'T00:00:00');
    const now = new Date();
    let annivStart = new Date(hire); annivStart.setFullYear(now.getFullYear());
    if (annivStart > now) annivStart.setFullYear(now.getFullYear() - 1);
    // Shift by offset
    annivStart.setFullYear(annivStart.getFullYear() + annivOffset);
    const annivEnd = new Date(annivStart); annivEnd.setFullYear(annivStart.getFullYear() + 1);
    return { start: annivStart, end: annivEnd };
  })();
  // ---- Pre-settled window handling ----
  // If last_accrual_date is set in the future, an admin or the accrual-rollover
  // automation has already manually closed out this employee's current window
  // -- vacBank/sickBank already reflect everything through that date. Re-walking
  // historical drops/usage between the true anniversary start and today would
  // double-count them. This only affects the math below; the true _annivRange
  // is kept as-is for header labels and the historical drill-down lists further
  // down. Once last_accrual_date passes, this stops applying automatically.
  const _preSettled = !!(emp.lastAccrualDate && new Date(emp.lastAccrualDate + 'T00:00:00') > new Date());
  const _effectiveAnnivRange = (_preSettled && _annivRange) ? { start: new Date(), end: _annivRange.end } : _annivRange;
  // Part-time: sick tracking uses calendar year; full-time uses anniversary year
  const isPartTime = emp.empType === 'parttime';
  const usedStart = isPartTime ? new Date(year, 0, 1) : _effectiveAnnivRange?.start;
  const usedEnd   = isPartTime ? new Date(year + 1, 0, 1) : _effectiveAnnivRange?.end;
  const used = getTimeOffUsed(empId, year, usedStart, usedEnd);
  // For holiday display, always use calendar year so Jan holidays aren't missed for mid-year hire dates
  const usedHolidays = getTimeOffUsed(empId, year, null, null);
  const vacAllotment = getVacationAllotment(emp.hireDate);
  const vacAccrued = _preSettled ? 0 : getQuarterlyAccrual(emp.hireDate, _annivRange?.start, emp);
  const vacOpeningBalance = emp.vacBank || 0;
  const today = new Date();

  // Sick accrual: opening balance (sick_bank) + drops on Jan 1 and May 1 within anniversary year, capped at 48h
  // Part-time: NJ rule — 1h per 30h worked, no fixed drops
  // sickAllotment is the as-of-TODAY total (used by display widgets that show
  // "X of Y accrued"). The actual overage/bank-used totals come from the
  // chronological walk further down, which evaluates each entry against the
  // allotment that existed on the day it was taken.
  let sickAllotment = 0;
  const sickOpeningBalance = emp.sickBank || 0;
  if (isPartTime) {
    const ptAccrued = getPartTimeSickAccrued(empId, new Date().getFullYear());
    sickAllotment = sickOpeningBalance + ptAccrued;
  } else if (emp.hireDate && _effectiveAnnivRange) {
    sickAllotment = _sickAllotmentAsOf(today, sickOpeningBalance, _effectiveAnnivRange, emp);
  } else {
    if (today >= new Date(year, 0, 1)) sickAllotment += 24;
    if (today >= new Date(year, 4, 1)) sickAllotment += 24;
  }

  // Chronological overage walk. For full-time, non-first-year employees we judge
  // each sick entry against the allotment that existed on that date. Anything
  // unbacked spills to vacation immediately and the drop that arrives later does
  // NOT retroactively rebate — policy: no payback once sick is accrued.
  //
  // First-year hires keep the old aggregate math (used.sick vs today's
  // sickAllotment) because their overage is held against future drops rather
  // than spilled, and the two formulations produce the same final bank balance
  // once a drop settles the debt.
  //
  // Part-time also keeps the old math — accrual is NJ "1h per 30h worked"
  // without scheduled drop dates, so there's no chronological allotment curve.
  const _isFirstYearFT = isInFirstYear(emp.hireDate) && !isPartTime;
  let _rawSickOverage;
  let _bankUsedTotal;
  let _chronoTaggedEntries = null;
  if (!isPartTime && emp.hireDate && _effectiveAnnivRange && !_isFirstYearFT) {
    const _sickEntries = _collectSickEntriesInRange(empId, _effectiveAnnivRange);
    let _bankUsedRunning = 0;
    _chronoTaggedEntries = _sickEntries.map(e => {
      const entryDate = new Date(e.date + 'T00:00:00');
      const allotAsOf = _sickAllotmentAsOf(entryDate, sickOpeningBalance, _effectiveAnnivRange, emp);
      // Covered by the bank as of that day, but never more than 48h used this year
      const cap = Math.max(0, Math.min(allotAsOf, SICK_YEAR_USE_CAP) - _bankUsedRunning);
      const bankHrs = Math.min(e.hrs, cap);
      const overageHrs = e.hrs - bankHrs;
      _bankUsedRunning += bankHrs;
      return { ...e, bankHrs, overageHrs };
    });
    _rawSickOverage = _chronoTaggedEntries.reduce((s, e) => s + e.overageHrs, 0);
    _bankUsedTotal = _bankUsedRunning;
  } else {
    _rawSickOverage = Math.max(0, used.sick - sickAllotment);
    _bankUsedTotal = Math.max(0, used.sick - _rawSickOverage);
  }

  // sickBankBalance = true running balance (opening + all drops up to today − bank-drawn hours).
  // The "bank-drawn" subtrahend is _bankUsedTotal, NOT used.sick — hours that spilled
  // to vacation never touched the sick bank and must not be deducted from it.
  const sickBankBalance = (() => {
    if (isPartTime) return Math.max(0, sickAllotment - _bankUsedTotal);
    if (!emp.hireDate || !_effectiveAnnivRange) return sickOpeningBalance - _bankUsedTotal;
    let running = sickOpeningBalance;
    const annivStart = _effectiveAnnivRange.start;
    const annivEnd   = _effectiveAnnivRange.end;
    for (let y = annivStart.getFullYear(); y <= annivEnd.getFullYear(); y++) {
      for (const mo of [0, 4]) {
        const drop = new Date(y, mo, 1);
        if (drop > annivStart && drop <= annivEnd && drop <= today && _dropIsCreditable(emp, drop)) {
          running += 24; // no cap on bank balance
        }
      }
    }
    return Math.max(0, running - _bankUsedTotal);
  })();

  // Calculate sick overage. For first-year employees the "spill to vacation" rule
  // doesn't apply — they have no vacation bank to pay from. Their sick debt is
  // held against future sick drops and settles itself as drops arrive. Only the
  // pathological excess beyond the 48h annual cap would actually spill to vacation.
  let sickOverage;            // the portion that actually hits vacation
  let firstYearPendingDebt;   // first-year-only: sick debt awaiting future drops
  if (_isFirstYearFT) {
    // Future drops remaining in this anniversary year (Jan 1 / May 1 that haven't happened yet)
    let futureSickCapacity = 0;
    if (_annivRange) {
      const annivStart = _annivRange.start;
      const annivEnd   = _annivRange.end;
      for (let y = annivStart.getFullYear(); y <= annivEnd.getFullYear(); y++) {
        for (const mo of [0, 4]) {
          const drop = new Date(y, mo, 1);
          if (drop > annivStart && drop <= annivEnd && drop > today && _dropIsCreditable(emp, drop)) {
            futureSickCapacity += 24;
          }
        }
      }
    }
    // Only spill to vacation what even future drops cannot cover
    sickOverage = Math.max(0, _rawSickOverage - futureSickCapacity);
    firstYearPendingDebt = _rawSickOverage - sickOverage;
  } else {
    sickOverage = _rawSickOverage;
    firstYearPendingDebt = 0;
  }
  // Vacation bank: opening balance + accrued so far - used (incl. sick overage charged to vacation)
  const vacBankBalance = vacOpeningBalance + vacAccrued - (used.vacation + sickOverage);
  const holidays = getHolidays(year);
  const approver = employees.find(e => e.id === emp.approverId);
  // Full-time past the first year get the Time Off calendar + ledger in place
  // of the old vacation/sick bars (same condition as _toInfo below).
  const _ledgerMode = !!(_annivRange && !isPartTime && !_isFirstYearFT && _chronoTaggedEntries);

  const fmtDate = d => d ? new Date(d+'T00:00:00').toLocaleDateString('en-US',{month:'long',day:'numeric',year:'numeric'}) : '—';
  const yearsWorked = emp.hireDate ? ((new Date() - new Date(emp.hireDate+'T00:00:00')) / (365.25*24*60*60*1000)).toFixed(1) : null;

  const bar = (used, allotment, color) => {
    const pct = allotment > 0 ? Math.min(100, (used/allotment)*100) : 0;
    const over = used > allotment;
    return `<div style="background:var(--surface2);border-radius:6px;height:8px;overflow:hidden;margin-top:6px">
      <div style="height:100%;border-radius:6px;width:${pct}%;background:${over?'var(--red)':color};transition:width .4s"></div>
    </div>
    <div style="display:flex;justify-content:space-between;margin-top:4px;font-size:10px;color:var(--muted)">
      <span>${used.toFixed(1)} hrs used${over?' ⚠ Over allotment':''}</span>
      <span>${allotment} hrs allotted</span>
    </div>`;
  };

  // Timesheet history
  // Deduplicate: one entry per week, keeping best status (approved > submitted > rejected > draft)
  const statusPriority = {approved:3, submitted:2, rejected:1};
  const weekBest = {};
  Object.values(tsWeekStatuses)
    .filter(ws => ws.employeeId === empId)
    .forEach(ws => {
      const existing = weekBest[ws.weekKey];
      if (!existing || (statusPriority[ws.status]||0) > (statusPriority[existing.status]||0)) {
        weekBest[ws.weekKey] = ws;
      }
    });
  const weeks = Object.values(weekBest)
    .sort((a,b) => b.weekKey.localeCompare(a.weekKey))
    .slice(0, 10);

  const statusBadge = s => ({
    submitted: '<span style="background:rgba(232,162,52,0.15);color:#e8a234;padding:2px 8px;border-radius:10px;font-size:10px;font-weight:600">⏳ Pending</span>',
    approved:  '<span style="background:rgba(76,175,125,0.15);color:#4caf7d;padding:2px 8px;border-radius:10px;font-size:10px;font-weight:600">✓ Approved</span>',
    rejected:  '<span style="background:rgba(224,92,92,0.15);color:#e05c5c;padding:2px 8px;border-radius:10px;font-size:10px;font-weight:600">✗ Rejected</span>',
  }[s] || '<span style="color:var(--muted);font-size:10px">Draft</span>');

  const fmtWeek = wk => { const sat = new Date(wk+'T00:00:00'); sat.setDate(sat.getDate()+6); return sat.toLocaleDateString('en-US',{month:'short',day:'numeric',year:'numeric'}); };

  const tsRows = weeks.map(ws => {
    const storeKey = empId + '|' + ws.weekKey;
    let hrs = 0;
    (tsData[storeKey]||[]).forEach(r => Object.values(r.hours||{}).forEach(h => hrs+=(parseFloat(h)||0)));
    const oh = tsData['oh_'+storeKey]||{};
    OVERHEAD_CATS.forEach(cat => Object.values(oh[cat]||{}).forEach(h => hrs+=(parseFloat(h)||0)));
    return `<tr style="border-bottom:1px solid var(--border)">
      <td style="padding:8px 12px;font-size:12px;font-family:'JetBrains Mono',monospace">${fmtWeek(ws.weekKey)}</td>
      <td style="padding:8px 12px">${statusBadge(ws.status)}</td>
      <td style="padding:8px 12px;font-family:'JetBrains Mono',monospace;font-size:13px;font-weight:600">${hrs.toFixed(1)}h</td>
      <td style="padding:8px 12px;font-size:11px;color:var(--muted)">${ws.rejectionNote?'✗ '+ws.rejectionNote:ws.approvedBy?'✓ Approved':'—'}</td>
      <td style="padding:8px 12px;text-align:right">
        <button onclick="viewEmployeeTimesheet('${empId}','${ws.weekKey}')"
          style="background:var(--surface2);border:1px solid var(--border);border-radius:6px;padding:3px 10px;font-size:11px;color:var(--text);cursor:pointer">View</button>
      </td>
    </tr>`;
  }).join('');

  // ===== Weekly Hours Pivot Table (anniversary year × categories) =====
  // Replaces the legacy Chart.js bar chart — avoids stale-canvas issues and
  // makes per-category hours explicit and scannable.
  const PIVOT_CATEGORIES = [
    { key:'project',  label:'Direct to Job'    },
    { key:'genoh',    label:'General Overhead' },
    { key:'salessup', label:'Sales Support'    },
    { key:'vacation', label:'Vacation Time'    },
    { key:'personal', label:'Personal Time'    },
    { key:'holiday',  label:'Holiday'          },
    { key:'snow',     label:'Snow Day'         },
    { key:'sick',     label:'Sick'             },
  ];

  // Snap a date to the Sunday on or before it (timesheets are Sun–Sat weeks)
  const _sundayOnOrBefore = (d) => {
    const x = new Date(d);
    x.setDate(x.getDate() - x.getDay());
    x.setHours(0,0,0,0);
    return x;
  };

  // Anniversary window for full-time, calendar-year for part-time (matches PTO tracking)
  const _yearAnchor = isPartTime
    ? new Date(year, 0, 1)
    : ((_annivRange && _annivRange.start)
        ? _annivRange.start
        : new Date((new Date().getFullYear() + (annivOffset || 0)), 0, 1));
  const _yearStart = _sundayOnOrBefore(_yearAnchor);
  const pivotWeeks = [];
  for (let i = 0; i < 52; i++) {
    const d = new Date(_yearStart);
    d.setDate(d.getDate() + 7 * i);
    pivotWeeks.push(d.toISOString().split('T')[0]);
  }
  const _todayWeekKey = _sundayOnOrBefore(new Date()).toISOString().split('T')[0];

  // Aggregate hours per category per week
  const pivotData = {};
  PIVOT_CATEGORIES.forEach(c => { pivotData[c.key] = {}; });

  pivotWeeks.forEach(wk => {
    const storeKey = empId + '|' + wk;
    const rows = tsData[storeKey] || [];
    let projHrs = 0;
    rows.forEach(r => {
      if (r && r.hours) projHrs += Object.values(r.hours).reduce((s,h)=>s+(parseFloat(h)||0),0);
    });
    if (projHrs > 0) pivotData.project[wk] = projHrs;

    // Overhead — normalize category names (strip "290-" / "⬡ ")
    const oh = tsData['oh_' + storeKey] || {};
    const ohNorm = {};
    Object.entries(oh).forEach(([cat, dayMap]) => {
      if (!dayMap) return;
      const nc = cat.replace(/^\d+-/, '').replace(/^⬡\s*/, '').trim();
      const hrs = Object.values(dayMap).reduce((s,h)=>s+(parseFloat(h)||0),0);
      ohNorm[nc] = (ohNorm[nc] || 0) + hrs;
    });
    Object.entries(ohNorm).forEach(([cat, hrs]) => {
      if (hrs <= 0) return;
      let k = 'genoh'; // unknown cats fall into the "other work" bucket
      if (cat === 'General Overhead')      k = 'genoh';
      else if (cat === 'Sales Support')    k = 'salessup';
      else if (cat === 'Vacation Time')    k = 'vacation';
      else if (cat === 'Personal Time')    k = 'personal';
      else if (cat === 'Holiday')          k = 'holiday';
      else if (cat === 'Snow Day')         k = 'snow';
      else if (cat === 'Sick' || cat === 'Sick Time') k = 'sick';
      pivotData[k][wk] = (pivotData[k][wk] || 0) + hrs;
    });
  });

  // Per-week totals and utilization
  const _utilCutoff = new Date('2026-03-09T00:00:00');
  const weekTotals = {};
  const weekUtil = {}; // null = not computable (pre-cutoff, future, or zero in-building)
  pivotWeeks.forEach(wk => {
    const t = PIVOT_CATEGORIES.reduce((s,c) => s + (pivotData[c.key][wk]||0), 0);
    weekTotals[wk] = t;
    const inBuilding = (pivotData.project[wk]||0) + (pivotData.genoh[wk]||0) + (pivotData.salessup[wk]||0);
    const wkDate = new Date(wk + 'T00:00:00');
    if (wkDate < _utilCutoff || wk > _todayWeekKey || inBuilding <= 0) {
      weekUtil[wk] = null;
    } else {
      weekUtil[wk] = Math.round(((pivotData.project[wk]||0) / inBuilding) * 100);
    }
  });

  // YTD totals per category (sum only up to current week) + weighted utilization
  const ytd = {};
  PIVOT_CATEGORIES.forEach(c => {
    ytd[c.key] = pivotWeeks.reduce((s,wk) => s + (wk <= _todayWeekKey ? (pivotData[c.key][wk]||0) : 0), 0);
  });
  const ytdTotal = PIVOT_CATEGORIES.reduce((s,c) => s + ytd[c.key], 0);
  const ytdInBuilding = ytd.project + ytd.genoh + ytd.salessup;
  const ytdUtil = ytdInBuilding > 0 ? Math.round((ytd.project / ytdInBuilding) * 100) : null;
  const weeksLoggedCount = pivotWeeks.filter(wk => wk <= _todayWeekKey && (weekTotals[wk]||0) > 0).length;

  // Formatters / helpers
  const _fmtHdr = (wk) => { const s = new Date(wk+'T00:00:00'); s.setDate(s.getDate()+6); return s.toLocaleDateString('en-US',{month:'short',day:'numeric'}); };
  const _fmtRange = (d) => d ? d.toLocaleDateString('en-US',{month:'short',day:'numeric',year:'numeric'}) : '';
  const _utilColor = u => u === null ? 'var(--muted)' : u >= 80 ? 'var(--green)' : u >= 60 ? 'var(--amber)' : 'var(--red)';
  const _cellBg = (wk) => {
    if (wk === _todayWeekKey) return 'rgba(232,162,52,0.12)';
    if (wk > _todayWeekKey)   return 'var(--surface2)';
    return 'var(--surface)';
  };
  const _numCell = (val, wk, opts) => {
    opts = opts || {};
    const isFuture = wk > _todayWeekKey;
    const bg = _cellBg(wk);
    const borders = 'border-bottom:1px solid var(--border);' + (opts.topBorder ? 'border-top:2px solid var(--border);' : '');
    const fw = opts.bold ? 'font-weight:700' : '';
    let display;
    if (val > 0) display = val.toFixed(1);
    else if (isFuture) display = '';
    else display = '<span style="color:var(--muted)">—</span>';
    return '<td style="background:'+bg+';padding:6px;'+borders+';text-align:right;font-family:\'JetBrains Mono\',monospace;font-size:12px;'+fw+'">'+display+'</td>';
  };
  const _utilCell = (wk) => {
    const u = weekUtil[wk];
    const isFuture = wk > _todayWeekKey;
    const bg = _cellBg(wk);
    let display;
    if (u !== null) display = '<span style="color:'+_utilColor(u)+';font-weight:600">'+u+'%</span>';
    else if (isFuture) display = '';
    else display = '<span style="color:var(--muted)">—</span>';
    return '<td style="background:'+bg+';padding:6px;border-bottom:1px solid var(--border);text-align:right;font-family:\'JetBrains Mono\',monospace;font-size:11px">'+display+'</td>';
  };

  // Sticky-cell base styles
  const STICKY_L_TH = 'position:sticky;left:0;z-index:3;background:var(--surface2);padding:8px 12px;border-bottom:1px solid var(--border);border-right:1px solid var(--border);font-weight:600;font-size:11px;color:var(--muted);text-align:left;min-width:140px';
  const STICKY_R_TH = 'position:sticky;right:0;z-index:3;background:var(--surface2);padding:8px 12px;border-bottom:1px solid var(--border);border-left:1px solid var(--border);font-weight:600;font-size:11px;color:var(--text);text-align:center;min-width:68px';
  const STICKY_L_TD = 'position:sticky;left:0;z-index:2;background:var(--surface);padding:8px 12px;border-bottom:1px solid var(--border);border-right:1px solid var(--border);font-size:12px;color:var(--text);min-width:140px';
  const STICKY_R_TD = 'position:sticky;right:0;z-index:2;background:var(--surface2);padding:6px 12px;border-bottom:1px solid var(--border);border-left:1px solid var(--border);text-align:right;font-family:\'JetBrains Mono\',monospace;font-size:12px;font-weight:700;min-width:68px';

  const annivLabel = isPartTime
    ? 'Calendar year ' + year
    : ((_annivRange && _annivRange.start)
        ? _fmtRange(_annivRange.start) + ' – ' + _fmtRange(_annivRange.end)
        : 'Year ' + (new Date().getFullYear() + (annivOffset || 0)));

  let weeklyHoursChartHtml =
    '<div style="background:var(--surface);border:1px solid var(--border);border-radius:12px;padding:20px;margin-bottom:20px">'+
      '<div style="display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:12px;gap:12px;flex-wrap:wrap">'+
        '<div>'+
          '<div style="font-size:13px;font-weight:700;color:var(--text)">📋 Weekly Hours — '+(isPartTime ? 'Calendar Year' : 'Anniversary Year')+'</div>'+
          '<div style="font-size:11px;color:var(--muted);margin-top:2px">'+annivLabel+'</div>'+
        '</div>'+
        '<div style="font-size:12px;color:var(--muted);text-align:right">'+
          (ytdUtil !== null ? 'Avg utilization <span style="font-weight:700;color:'+_utilColor(ytdUtil)+'">'+ytdUtil+'%</span> · ' : '')+
          weeksLoggedCount+' of 52 weeks logged'+
        '</div>'+
      '</div>'+
      '<div style="overflow-x:auto;border:1px solid var(--border);border-radius:8px">'+
        '<table id="empPivot_'+empId+'" style="border-collapse:separate;border-spacing:0;width:max-content;font-size:12px">'+
          '<thead>'+
            // Row 1: week numbers
            '<tr>'+
              '<th style="'+STICKY_L_TH+';border-bottom:0">&nbsp;</th>'+
              pivotWeeks.map((wk, i) => {
                const bg = _cellBg(wk);
                const isNow = wk === _todayWeekKey;
                const weight = isNow ? '700' : '600';
                const col = isNow ? 'var(--amber)' : 'var(--muted)';
                const idAttr = isNow ? ' id="empPivotNowCol_'+empId+'"' : '';
                return '<th'+idAttr+' style="background:'+bg+';padding:6px 6px 2px;border-bottom:0;font-weight:'+weight+';font-size:10px;color:'+col+';text-align:center;min-width:50px;font-family:\'JetBrains Mono\',monospace">Wk '+(i+1)+'</th>';
              }).join('')+
              '<th style="'+STICKY_R_TH+';border-bottom:0">&nbsp;</th>'+
            '</tr>'+
            // Row 2: week-ending dates
            '<tr>'+
              '<th style="'+STICKY_L_TH+'">Category</th>'+
              pivotWeeks.map(wk => {
                const bg = _cellBg(wk);
                return '<th style="background:'+bg+';padding:2px 6px 8px;border-bottom:1px solid var(--border);font-weight:500;font-size:10px;color:var(--muted);text-align:center;min-width:50px;font-family:\'JetBrains Mono\',monospace">'+_fmtHdr(wk)+'</th>';
              }).join('')+
              '<th style="'+STICKY_R_TH+'">YTD</th>'+
            '</tr>'+
          '</thead>'+
          '<tbody>'+
            PIVOT_CATEGORIES.map(c => '<tr>'+
              '<td style="'+STICKY_L_TD+'">'+c.label+'</td>'+
              pivotWeeks.map(wk => _numCell(pivotData[c.key][wk]||0, wk)).join('')+
              '<td style="'+STICKY_R_TD+'">'+(ytd[c.key] > 0 ? ytd[c.key].toFixed(1) : '<span style="color:var(--muted);font-weight:400">—</span>')+'</td>'+
            '</tr>').join('')+
            // Total row
            '<tr>'+
              '<td style="'+STICKY_L_TD.replace('background:var(--surface)','background:var(--surface2)')+';border-top:2px solid var(--border);font-weight:700">Total</td>'+
              pivotWeeks.map(wk => _numCell(weekTotals[wk]||0, wk, {topBorder:true, bold:true})).join('')+
              '<td style="'+STICKY_R_TD+';border-top:2px solid var(--border)">'+(ytdTotal > 0 ? ytdTotal.toFixed(1) : '—')+'</td>'+
            '</tr>'+
            // Utilization row
            '<tr>'+
              '<td style="'+STICKY_L_TD+';font-style:italic;color:var(--muted)">Utilization</td>'+
              pivotWeeks.map(wk => _utilCell(wk)).join('')+
              '<td style="'+STICKY_R_TD+';font-size:11px">'+(ytdUtil !== null ? '<span style="color:'+_utilColor(ytdUtil)+'">'+ytdUtil+'%</span>' : '<span style="color:var(--muted);font-weight:400">—</span>')+'</td>'+
            '</tr>'+
          '</tbody>'+
        '</table>'+
      '</div>'+
      '<div style="display:flex;gap:16px;margin-top:10px;font-size:10.5px;color:var(--muted);align-items:center;flex-wrap:wrap">'+
        '<span><span style="display:inline-block;width:10px;height:10px;background:rgba(232,162,52,0.25);vertical-align:middle;margin-right:5px;border-radius:2px;border:1px solid rgba(232,162,52,0.4)"></span>current week</span>'+
        '<span><span style="display:inline-block;width:10px;height:10px;background:var(--surface2);vertical-align:middle;margin-right:5px;border-radius:2px;border:1px solid var(--border)"></span>future (not yet entered)</span>'+
        '<span style="margin-left:auto;opacity:0.7">← scroll left for earlier weeks</span>'+
      '</div>'+
    '</div>';

    pane.innerHTML = `
    ${_myInfoReadOnly ? '' : `
    <!-- Tab bar (shown only in manager-view of Employees panel; in My Info the outer tab bar handles this) -->
    <div style="display:flex;gap:0;border-bottom:1.5px solid var(--border);margin-bottom:24px;background:var(--bg);position:sticky;top:0;z-index:10">
      ${['profile','lifecycle','hrrecords'].map(t => {
        const labels = { profile:'👤 Profile', lifecycle:'🔄 Lifecycle', hrrecords:'📋 HR Records' };
        const active = empProfileTab === t;
        return `<button onclick="switchEmpTab('${empId}','${t}')"
          style="padding:10px 20px;background:transparent;border:none;border-bottom:2.5px solid ${active?'var(--amber)':'transparent'};font-family:'DM Sans',sans-serif;font-size:13px;font-weight:${active?'600':'500'};color:${active?'var(--amber)':'var(--muted)'};cursor:pointer;transition:all var(--transition);margin-bottom:-1.5px;white-space:nowrap">
          ${labels[t]}
        </button>`;
      }).join('')}
    </div>`}
    <div id="empTabContent" style="padding:0 28px 28px">
    ${empProfileTab === 'profile' ? `
    <div style="display:flex;align-items:flex-start;justify-content:space-between;margin-bottom:24px;flex-wrap:wrap;gap:12px">
      <div style="display:flex;align-items:center;gap:16px">
        <div style="width:64px;height:64px;border-radius:50%;background:${emp.color};display:flex;align-items:center;justify-content:center;font-size:22px;font-weight:700;color:#fff;flex-shrink:0">${emp.initials}</div>
        <div>
          <div style="font-family:'DM Serif Display',serif;font-size:24px;color:var(--text)">${emp.name}</div>
          <div style="font-size:13px;color:var(--muted);margin-top:2px">${emp.role}${emp.dept?' · '+emp.dept:''}</div>
          ${yearsWorked ? `<div style="font-size:11px;color:var(--muted);margin-top:3px">Hired ${fmtDate(emp.hireDate)} · ${yearsWorked} yrs seniority</div>` : ''}
          ${(() => {
            const a = isInactive ? null : _annivStatus(emp);
            if (!a) return '';
            const c = _annivColor(a.tone);
            const bg = a.tone === 'risk' ? 'rgba(208,64,64,0.08)' : a.tone === 'soon' ? 'rgba(232,162,52,0.10)' : 'var(--surface2)';
            const bd = a.tone === 'risk' ? 'rgba(208,64,64,0.35)' : a.tone === 'soon' ? 'rgba(232,162,52,0.35)' : 'var(--border)';
            const when = a.daysLeft === 0 ? 'today' : `in ${a.daysLeft} day${a.daysLeft === 1 ? '' : 's'}`;
            return `<div style="display:inline-flex;align-items:center;gap:6px;margin-top:6px;padding:3px 10px;border-radius:12px;background:${bg};border:1px solid ${bd};font-size:11px;color:${c};font-weight:600">
              🎂 Next anniversary ${a.next.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })} · ${when} (${a.years} yrs)
            </div>`;
          })()}
        </div>
      </div>
      ${isManager() && !_myInfoReadOnly ? `<div style="display:flex;gap:8px;flex-wrap:wrap">
        ${(typeof canViewAs === 'function' && canViewAs() && (typeof realEmployee === 'undefined' || !realEmployee || realEmployee.id !== empId)) ? `<button onclick="startViewAs('${empId}')" title="Step into this employee's view (read-only)" style="background:rgba(232,162,52,0.12);border:1px solid rgba(232,162,52,0.45);border-radius:8px;padding:6px 14px;font-size:12px;color:var(--amber);cursor:pointer">👁 View as</button>` : ''}
        <button onclick="openEmployeeModal('${empId}')" style="background:var(--surface2);border:1px solid var(--border);border-radius:8px;padding:6px 14px;font-size:12px;color:var(--text);cursor:pointer">✎ Edit</button>
        <button onclick="deleteEmployee('${empId}')" style="background:transparent;border:1px solid rgba(224,92,92,0.4);border-radius:8px;padding:6px 14px;font-size:12px;color:var(--red);cursor:pointer">✕ Remove</button>
      </div>` : ''}
    </div>

    <!-- CMMC Screening status banner (active, non-Ballantine employees only) -->
    ${!isInactive && !isBallantineEmp(emp) ? (() => {
      const screened = cmmcScreenedIds.has(empId);
      return screened
        ? `<div style="display:flex;align-items:center;gap:10px;padding:10px 14px;background:rgba(46,158,98,0.07);border:1px solid rgba(46,158,98,0.3);border-radius:8px;margin-bottom:18px;font-size:12.5px">
            <span style="font-size:16px">🛡️</span>
            <div style="flex:1;color:var(--green);font-weight:600">CMMC Pre-Employment Screening on file</div>
            <button onclick="openCompliancePanel(null);complianceSwitchTab('personnel')"
              style="background:transparent;border:1px solid rgba(46,158,98,0.4);border-radius:6px;padding:4px 10px;font-size:11px;color:var(--green);cursor:pointer">View Record</button>
          </div>`
        : `<div style="display:flex;align-items:center;gap:10px;padding:10px 14px;background:rgba(232,162,52,0.07);border:1px solid rgba(232,162,52,0.35);border-radius:8px;margin-bottom:18px;font-size:12.5px">
            <span style="font-size:16px">⚠️</span>
            <div style="flex:1;color:var(--amber);font-weight:600">No CMMC Pre-Employment Screening record found</div>
            <button onclick="openCompliancePanel(null);complianceSwitchTab('personnel')"
              style="background:var(--amber);border:none;border-radius:6px;padding:4px 10px;font-size:11px;color:#000;font-weight:600;cursor:pointer">+ Add Screening</button>
          </div>`;
    })() : ''}

    <!-- Info cards row -->
    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:12px;margin-bottom:24px">
      ${emp.email ? `<div style="background:var(--surface);border:1px solid var(--border);border-radius:10px;padding:12px 14px">
        <div style="font-size:10px;font-weight:600;letter-spacing:.8px;text-transform:uppercase;color:var(--muted);margin-bottom:4px">Work Email</div>
        <div style="font-size:12px;color:var(--text)">${emp.email}</div>
      </div>` : ''}
      ${emp.personalEmail ? `<div style="background:var(--surface);border:1px solid var(--border);border-radius:10px;padding:12px 14px">
        <div style="font-size:10px;font-weight:600;letter-spacing:.8px;text-transform:uppercase;color:var(--muted);margin-bottom:4px">Personal Email</div>
        <div style="font-size:12px;color:var(--text)">${emp.personalEmail}</div>
      </div>` : ''}
      ${emp.phone ? `<div style="background:var(--surface);border:1px solid var(--border);border-radius:10px;padding:12px 14px">
        <div style="font-size:10px;font-weight:600;letter-spacing:.8px;text-transform:uppercase;color:var(--muted);margin-bottom:4px">Phone</div>
        <div style="font-size:12px;color:var(--text)">${emp.phone}</div>
      </div>` : ''}
      <div style="background:var(--surface);border:1px solid var(--border);border-radius:10px;padding:12px 14px">
        <div style="font-size:10px;font-weight:600;letter-spacing:.8px;text-transform:uppercase;color:var(--muted);margin-bottom:4px">Permission Role</div>
        <div style="font-size:12px;color:var(--text)">${(()=>{ const r = permissionRoles.find(r=>r.id===emp.roleId); return r ? r.name : '<span style="color:var(--muted)">—</span>'; })()}</div>
      </div>
      <div style="background:var(--surface);border:1px solid var(--border);border-radius:10px;padding:12px 14px">
        <div style="font-size:10px;font-weight:600;letter-spacing:.8px;text-transform:uppercase;color:var(--muted);margin-bottom:4px">Approver</div>
        <div style="font-size:12px;color:var(--text)">${approver ? approver.name : '—'}</div>
      </div>
      <div style="background:var(--surface);border:1px solid var(--border);border-radius:10px;padding:12px 14px">
        <div style="font-size:10px;font-weight:600;letter-spacing:.8px;text-transform:uppercase;color:var(--muted);margin-bottom:4px">Timesheet</div>
        <div style="font-size:12px;color:var(--text)">${emp.isPaperTs ? '📄 Paper' : '💻 Digital'}</div>
      </div>
    </div>

    <!-- Time off year calendar (filled by renderTimeOffYearGrid after render) -->
    ${_annivRange ? `<div id="toYearGrid-${empId}"></div>` : ''}

    <!-- Time off section. Full-time past the first year: the calendar + ledger
         above replace this whole block (holidays show on the calendar too), so
         it's hidden for them; part-timers and first-year hires still use it. -->
    <div style="display:${_ledgerMode ? 'none' : 'block'};background:var(--surface);border:1px solid var(--border);border-radius:12px;padding:20px;margin-bottom:20px">
      <div style="display:${_ledgerMode ? 'none' : 'flex'};align-items:center;gap:10px;margin-bottom:16px">
        <div style="font-size:13px;font-weight:700;color:var(--text)">🏖 Time Off</div>
        <div style="display:flex;align-items:center;gap:6px;margin-left:auto">
          <button onclick="showEmpProfile('${empId}', ${annivOffset - 1})" style="background:var(--surface2);border:1px solid var(--border);border-radius:5px;padding:3px 8px;cursor:pointer;font-size:12px;color:var(--muted)">◀</button>
          <div style="font-size:12px;font-weight:600;color:var(--text);min-width:160px;text-align:center">
            ${_annivRange ? _annivRange.start.toLocaleDateString('en-US',{month:'short',year:'numeric'}) + ' – ' + new Date(_annivRange.end-1).toLocaleDateString('en-US',{month:'short',year:'numeric'}) : String(year)}
            ${annivOffset === 0 ? '<span style="font-size:10px;color:var(--green);margin-left:4px">Current</span>' : ''}
          </div>
          <button onclick="showEmpProfile('${empId}', ${annivOffset + 1})" ${annivOffset >= 0 ? 'disabled' : ''} style="background:var(--surface2);border:1px solid var(--border);border-radius:5px;padding:3px 8px;font-size:12px;color:var(--muted);${annivOffset >= 0 ? 'opacity:.3;cursor:not-allowed' : 'cursor:pointer'}">▶</button>
        </div>
      </div>
      <div style="display:${_ledgerMode ? 'none' : 'grid'};grid-template-columns:${isPartTime?'1fr':'1fr 1fr'};gap:20px">
        <!-- Vacation -->
        ${isPartTime ? '<div style="display:none">' : '<div>'}
          <div style="display:flex;justify-content:space-between;align-items:baseline">
            <div style="font-size:12px;font-weight:600;color:var(--text)">Vacation</div>
            <div style="font-size:13px;font-weight:600;color:${isInFirstYear(emp.hireDate) ? 'var(--muted)' : (annivOffset === 0 && vacBankBalance < 0 ? 'rgba(208,64,64,0.95)' : 'var(--blue)')}">
              ${isInFirstYear(emp.hireDate) && annivOffset === 0
                ? '0h — first year'
                : annivOffset === 0 ? vacBankBalance.toFixed(2)+'h bank balance' : (used.vacation + sickOverage).toFixed(1)+'h used'}
            </div>
          </div>
          ${isInFirstYear(emp.hireDate) && annivOffset === 0 ? (() => {
            const firstAnniv = getFirstAnniversary(emp.hireDate);
            const fmtAnniv = firstAnniv ? firstAnniv.toLocaleDateString('en-US',{month:'long',day:'numeric',year:'numeric'}) : '';
            return '<div style="margin-top:8px;padding:10px 12px;background:rgba(232,162,52,0.08);border:1px solid rgba(232,162,52,0.25);border-radius:8px;font-size:12px;color:var(--amber)">'+
              '⏳ No vacation accrues during the first year of employment.<br>'+
              '<b>80h will be available on ' + fmtAnniv + '</b> (first anniversary).'+
            '</div>';
          })() : (() => {
            // ===== Two-row vacation display =====
            // Row 1 (usage): a pure bucket-fill gauge — used vs. total available.
            //   NO time axis lives on this bar, so the fill can't be misread against dates.
            // Row 2 (accrual schedule): the four quarterly drops as discrete cells,
            //   marked received (past) or upcoming (future). NO fill bar here, so the
            //   schedule can't be misread as consumption.
            // This separation is the fix for the old single-bar dual-axis confusion.
            // Total available = opening balance + what has actually dropped so far
            // (NOT the full-year allotment). This makes "Remaining" reconcile with the
            // headline bank balance: opening + accrued − used = bank balance.
            const totalAvail = annivOffset === 0 ? vacOpeningBalance + vacAccrued : vacAllotment;
            const usedHrs = used.vacation + sickOverage;
            const usedPct = totalAvail > 0 ? Math.min(100, (usedHrs / totalAvail) * 100) : 0;
            const over = usedHrs > totalAvail;
            const remainingHrs = totalAvail - usedHrs; // may be negative when overdrawn
            const fmtShort = d => d.toLocaleDateString('en-US',{month:'short',day:'numeric'});
            const today2 = new Date();

            // Quarterly drop dates/amounts from annivStart. For past anniversary years
            // (annivOffset !== 0) the whole year has elapsed, so every drop reads received.
            const drops = [];
            if (_annivRange) {
              const dropAmt = vacAllotment / 4;
              for (let q = 1; q <= 4; q++) {
                const dropDate = new Date(_annivRange.start);
                dropDate.setMonth(dropDate.getMonth() + (q * 3));
                const past = annivOffset === 0 ? (dropDate <= today2) : true;
                drops.push({ date: dropDate, amt: dropAmt, past, label: fmtShort(dropDate) });
              }
            }

            return `
              <!-- Row 1: usage gauge (quantity only, no time axis) -->
              <div style="font-size:10px;color:var(--muted);margin-top:10px;margin-bottom:6px">
                ${usedHrs.toFixed(1)}h used of ${totalAvail.toFixed(1)}h total
              </div>
              <div style="background:var(--surface2);border-radius:6px;height:12px;overflow:hidden">
                <div style="height:100%;border-radius:6px;width:${usedPct}%;background:${over?'rgba(208,64,64,0.85)':'var(--blue)'};transition:width .4s"></div>
              </div>
              <div style="display:flex;justify-content:space-between;font-size:10px;color:var(--muted);margin-top:5px">
                <span><span style="display:inline-block;width:8px;height:8px;border-radius:2px;background:${over?'rgba(208,64,64,0.85)':'var(--blue)'};margin-right:5px"></span>Used ${usedHrs.toFixed(1)}h</span>
                <span>${over ? 'Overdrawn '+Math.abs(remainingHrs).toFixed(1)+'h' : 'Remaining '+remainingHrs.toFixed(1)+'h'}</span>
              </div>

              <!-- Row 2: accrual schedule (time only, no fill) -->
              <div style="display:flex;justify-content:space-between;align-items:baseline;margin-top:16px;margin-bottom:10px">
                <span style="font-size:10px;font-weight:600;text-transform:uppercase;letter-spacing:.6px;color:var(--muted)">Accrual Schedule</span>
                <span style="font-size:10px;color:var(--muted)">${annivOffset === 0 ? `opened ${vacOpeningBalance}h · earns +${(vacAllotment/4)}h / quarter` : `${vacAllotment}h allotted`}</span>
              </div>
              <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:6px;margin-bottom:8px">
                ${drops.map(d => `
                  <div style="text-align:center">
                    <div style="font-size:10px;font-weight:600;color:${d.past?'var(--blue)':'var(--muted)'}">${d.past?'✓ ':''}${d.label}</div>
                    <div style="font-size:9px;color:var(--muted);margin-top:1px">+${d.amt}h</div>
                    <div style="height:4px;border-radius:2px;margin-top:5px;background:${d.past?'var(--blue)':'var(--surface2)'}"></div>
                  </div>
                `).join('')}
              </div>
              <div style="font-size:9px;color:var(--muted);margin-bottom:8px">${annivOffset === 0 ? 'Filled = already received · faded = arrives later this year' : 'All quarters received'}</div>`;
          })()}
          ${(() => {
            // Build vacation drill-down using anniversary range
            const vacEntries = [];
            const _vrs = _annivRange?.start || new Date(year, 0, 1);
            const _vre = _annivRange?.end   || new Date(year + 1, 0, 1);
            Object.keys(tsData).forEach(key => {
              if (!key.startsWith('oh_' + empId + '|')) return;
              const weekKey = key.split('|')[1];
              if (!weekKey) return;
              const weekDate = new Date(weekKey + 'T00:00:00');
              const weekEnd = new Date(weekDate); weekEnd.setDate(weekDate.getDate() + 6);
              if (weekEnd < _vrs || weekDate >= _vre) return;
              const oh = tsData[key] || {};
              const vacByDay = oh['Vacation Time'] || {};
              Object.entries(vacByDay).forEach(([di, hrs]) => {
                const h = parseFloat(hrs)||0;
                if (h <= 0) return;
                const d = new Date(weekDate);
                d.setDate(weekDate.getDate() + parseInt(di));
                if (d < _vrs || d >= _vre) return;
                vacEntries.push({ date: d.toISOString().slice(0,10), hrs: h });
              });
            });
            vacEntries.sort((a,b) => a.date.localeCompare(b.date));
            if (vacEntries.length === 0) return '';
            return '<div style="margin-top:8px;padding:8px 10px;background:var(--surface2);border-radius:6px;border:1px solid var(--border)">' +
              '<div style="font-size:10px;font-weight:600;letter-spacing:.7px;text-transform:uppercase;color:var(--muted);margin-bottom:6px">Vacation Days Used</div>' +
              '<div style="display:flex;flex-wrap:wrap;gap:5px">' +
              vacEntries.map(e =>
                '<span style="font-size:10px;padding:2px 8px;border-radius:6px;background:rgba(58,127,212,0.12);border:1px solid rgba(58,127,212,0.3);color:var(--blue)">' +
                new Date(e.date+'T00:00:00').toLocaleDateString('en-US',{month:'short',day:'numeric',weekday:'short'}) + ' — ' + e.hrs + 'h' +
                '</span>'
              ).join('') +
              '</div></div>';
          })()}
          ${sickOverage > 0 ? `<div style="margin-top:6px;padding:5px 9px;border-radius:6px;background:rgba(208,64,64,0.08);border:1px solid rgba(208,64,64,0.25);font-size:11px;color:var(--muted)"><span style="color:rgba(208,64,64,0.85);font-weight:600">+ ${sickOverage.toFixed(1)}h</span> charged from sick overage</div>` : ''}
        </div>
        <!-- Sick -->
        <div>
          <div style="display:flex;justify-content:space-between;align-items:baseline">
            <div style="font-size:12px;font-weight:600;color:var(--text)">Sick</div>
            <div style="font-size:13px;font-weight:600;color:var(--amber)">${sickBankBalance.toFixed(1)}h bank balance</div>
          </div>
          ${(() => {
            if (isPartTime) {
              // Part-time: show hours worked and NJ accrual rate
              const ptAccrued = getPartTimeSickAccrued(empId, new Date().getFullYear());
              const totalHrsWorked = ptAccrued * 30;
              const usedPct = sickAllotment > 0 ? Math.min(100, (used.sick / sickAllotment) * 100) : 0;
              return `
                <div style="background:var(--surface2);border-radius:6px;height:10px;margin-top:10px;overflow:hidden">
                  <div style="height:100%;border-radius:6px;width:${usedPct}%;background:var(--amber);transition:width .4s"></div>
                </div>
                <div style="display:flex;justify-content:space-between;margin-top:6px;font-size:10px;color:var(--muted)">
                  <span>${used.sick.toFixed(1)}h used of ${sickAllotment}h accrued</span>
                  <span>~${totalHrsWorked}h worked · 1h per 30h (NJ)</span>
                </div>`;
            }
            // ===== Two-row sick display (mirrors vacation) =====
            // Row 1 (usage): bucket-fill gauge of bank-drawn hours vs. allotment.
            //   No time axis on the bar, so fill can't be misread against drop dates.
            // Row 2 (accrual schedule): the Jan 1 / May 1 drops as discrete cells,
            //   marked received or upcoming. No fill here.
            const usedSick = used.sick;
            // "Over" means there was chronological overage on any day — not just
            // a comparison against today's accumulated allotment. A May 1 drop
            // does not retroactively rescue an April sick day, so we trigger the
            // overage label whenever any spill or pending-debt occurred.
            const over = _rawSickOverage > 0;
            // Sick bar is a "what's in the sick ledger" gauge, not a cumulative-used counter.
            // Overage hours have been transferred out to the vacation ledger and no longer
            // count against the sick bucket, so the bar only ever shows bank-drawn hours.
            const inBucket = _bankUsedTotal;
            // toVacation is the portion actually charged to vacation, matching the outer
            // sickOverage calc — for first-year employees this excludes pending-drop debt.
            const toVacation = sickOverage;
            const sickUsedPct = sickAllotment > 0 ? Math.min(100, (inBucket / sickAllotment) * 100) : 0;
            const fmtShort = d => d.toLocaleDateString('en-US',{month:'short',day:'numeric'});
            const today2 = new Date();
            // Drops: Jan 1 / May 1 at +24h. For past anniversary years every drop reads received.
            const sickDrops = [];
            if (_annivRange) {
              for (let y = _annivRange.start.getFullYear(); y <= _annivRange.end.getFullYear(); y++) {
                for (const mo of [0, 4]) {
                  const dropDate = new Date(y, mo, 1);
                  if (dropDate > _annivRange.start && dropDate <= _annivRange.end) {
                    const past = annivOffset === 0 ? (dropDate <= today2) : true;
                    sickDrops.push({ date: dropDate, amt: 24, past, label: fmtShort(dropDate) });
                  }
                }
              }
            }
            // Label tells the full story: what's in the sick bucket right now, plus any
            // hours that were taken this year but transferred out to vacation — or, for
            // first-year employees, held pending against a future sick drop.
            let leftLabel;
            if (over && firstYearPendingDebt > 0 && toVacation === 0) {
              // First-year employee: all overage is pending against future drops, no vacation spill
              leftLabel = inBucket.toFixed(1) + 'h in bucket \u00b7 ' + firstYearPendingDebt.toFixed(1) + 'h pending next sick drop';
            } else if (over && firstYearPendingDebt > 0) {
              // First-year employee with overage exceeding what future drops can cover (rare)
              leftLabel = inBucket.toFixed(1) + 'h in bucket \u00b7 ' + firstYearPendingDebt.toFixed(1) + 'h pending + ' + toVacation.toFixed(1) + 'h \u2192 vacation';
            } else if (over && inBucket === 0) {
              leftLabel = '0.0h in bucket \u00b7 ' + usedSick.toFixed(1) + 'h taken this year (all \u2192 vacation)';
            } else if (over) {
              leftLabel = inBucket.toFixed(1) + 'h in bucket \u00b7 ' + toVacation.toFixed(1) + 'h of ' + usedSick.toFixed(1) + 'h taken went \u2192 vacation';
            } else {
              leftLabel = usedSick.toFixed(1) + 'h used';
            }
            return `
              <!-- Row 1: usage gauge (quantity only, no time axis) -->
              <div style="display:flex;justify-content:space-between;font-size:10px;color:var(--muted);margin-top:10px;margin-bottom:6px;gap:10px">
                <span>${leftLabel}</span>
                <span style="white-space:nowrap">opened ${sickOpeningBalance}h + up to 48h drops</span>
              </div>
              <div style="background:var(--surface2);border-radius:6px;height:12px;overflow:hidden">
                <div style="height:100%;border-radius:6px;width:${sickUsedPct}%;background:var(--amber);transition:width .4s"></div>
              </div>
              <div style="display:flex;justify-content:space-between;font-size:10px;color:var(--muted);margin-top:5px">
                <span><span style="display:inline-block;width:8px;height:8px;border-radius:2px;background:var(--amber);margin-right:5px"></span>Used ${usedSick.toFixed(1)}h</span>
                <span>Bank ${sickBankBalance.toFixed(1)}h</span>
              </div>

              <!-- Row 2: accrual schedule (time only, no fill) -->
              <!-- 4-slot grid matching vacation's quarters, so Jan/May land under the
                   same columns as vacation's quarterly drops. Each drop is placed in the
                   quarter slot it falls into relative to the anniversary start; empty
                   quarters render as placeholder cells to keep the columns aligned. -->
              <div style="display:flex;justify-content:space-between;align-items:baseline;margin-top:16px;margin-bottom:10px">
                <span style="font-size:10px;font-weight:600;text-transform:uppercase;letter-spacing:.6px;color:var(--muted)">Accrual Schedule</span>
                <span style="font-size:10px;color:var(--muted)">drops +24h on Jan 1 &amp; May 1</span>
              </div>
              <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:6px;margin-bottom:8px">
                ${(() => {
                  const slots = [null, null, null, null];
                  if (_annivRange) {
                    const aMonth = _annivRange.start.getMonth();
                    const aYear  = _annivRange.start.getFullYear();
                    sickDrops.forEach(d => {
                      // Whole-quarter offset of this drop from the anniversary start.
                      const monthsIn = (d.date.getFullYear() - aYear) * 12 + (d.date.getMonth() - aMonth);
                      const slot = Math.min(3, Math.max(0, Math.floor(monthsIn / 3)));
                      slots[slot] = d;
                    });
                  }
                  return slots.map(d => {
                    if (!d) return '<div></div>';
                    return `<div style="text-align:center">
                      <div style="font-size:10px;font-weight:600;color:${d.past?'var(--amber)':'var(--muted)'}">${d.past?'✓ ':''}${d.label}</div>
                      <div style="font-size:9px;color:var(--muted);margin-top:1px">+${d.amt}h</div>
                      <div style="height:4px;border-radius:2px;margin-top:5px;background:${d.past?'var(--amber)':'var(--surface2)'}"></div>
                    </div>`;
                  }).join('');
                })()}
              </div>
              <div style="font-size:9px;color:var(--muted);margin-bottom:8px">${annivOffset === 0 ? 'Filled = already received · faded = arrives later this year' : 'All drops received'}</div>${(() => {
                // Show the next upcoming drop (if any) and what the bank will look like after.
                // Overage under Interpretation A is already paid from vacation — future drops
                // create fresh sick capacity, they do NOT retroactively rebate vacation.
                const futureDrops = sickDrops.filter(d => !d.past);
                if (futureDrops.length === 0) return '';
                const next = futureDrops[0];
                // Projected bank after drop = current bank + drop amount (capped at 48 by policy,
                // but actual cap logic runs in getTimeOffUsed so keep this display simple).
                const _curBank = Math.max(0, sickBankBalance);
                const projectedBank = _curBank + Math.max(0, Math.min(next.amt, 48 - _curBank));
                return '<div style="margin-top:2px;font-size:10px;color:var(--muted);font-style:italic">Next drop ' + next.label + ' (+' + next.amt + 'h) → sick bank will be ' + projectedBank.toFixed(1) + 'h</div>';
              })()}`;
          })()}
          ${(() => {
            // Sick-days drill-down — mirrors the vacation list, colors overage chips
            // in soft red so it's visually obvious which day(s) hit the vacation bank.
            if (isPartTime) return ''; // part-time sick accounting works differently
            // Prefer the chronological tagging computed earlier (non-first-year FT path).
            // First-year hires fall through to the inline build, which uses today's
            // sickAllotment — matching their old display behavior since debt is held
            // rather than spilled.
            let tagged = _chronoTaggedEntries;
            if (!tagged) {
              const sickEntries = [];
              const _srs = _annivRange?.start || new Date(year, 0, 1);
              const _sre = _annivRange?.end   || new Date(year + 1, 0, 1);
              const SICK_CAT_KEYS = ['Sick', 'Sick Time', '\u2B21 Sick Time'];
              Object.keys(tsData).forEach(key => {
                if (!key.startsWith('oh_' + empId + '|')) return;
                const weekKey = key.split('|')[1];
                if (!weekKey) return;
                const weekDate = new Date(weekKey + 'T00:00:00');
                const weekEnd = new Date(weekDate); weekEnd.setDate(weekDate.getDate() + 6);
                if (weekEnd < _srs || weekDate >= _sre) return;
                const oh = tsData[key] || {};
                // Merge all sick variants per day so we don't double-count
                const byDay = {};
                SICK_CAT_KEYS.forEach(cat => {
                  Object.entries(oh[cat] || {}).forEach(([di, hrs]) => {
                    byDay[di] = (byDay[di] || 0) + (parseFloat(hrs) || 0);
                  });
                });
                Object.entries(byDay).forEach(([di, hrs]) => {
                  if (hrs <= 0) return;
                  const d = new Date(weekDate);
                  d.setDate(weekDate.getDate() + parseInt(di));
                  if (d < _srs || d >= _sre) return;
                  sickEntries.push({ date: d.toISOString().slice(0,10), hrs: hrs });
                });
              });
              sickEntries.sort((a,b) => a.date.localeCompare(b.date));
              if (sickEntries.length === 0) return '';
              // Walk chronologically and tag hours past the allotment as 'overage'.
              // First-year fallback uses today's sickAllotment — debt-held semantics.
              let runningUsed = 0;
              tagged = sickEntries.map(e => {
                const before = runningUsed;
                runningUsed += e.hrs;
                const bankHrs    = Math.max(0, Math.min(e.hrs, sickAllotment - before));
                const overageHrs = Math.max(0, e.hrs - bankHrs);
                return { ...e, bankHrs, overageHrs };
              });
            }
            if (!tagged || tagged.length === 0) return '';
            return '<div style="margin-top:8px;padding:8px 10px;background:var(--surface2);border-radius:6px;border:1px solid var(--border)">' +
              '<div style="font-size:10px;font-weight:600;letter-spacing:.7px;text-transform:uppercase;color:var(--muted);margin-bottom:6px">Sick Days Used</div>' +
              '<div style="display:flex;flex-wrap:wrap;gap:5px">' +
              tagged.map(e => {
                const dateLabel = new Date(e.date+'T00:00:00').toLocaleDateString('en-US',{month:'short',day:'numeric',weekday:'short'});
                // First-year employees: overage is held against future drops, not charged to vacation.
                // Use a muted amber "pending" treatment instead of the red "redirect" treatment.
                const isFirstYearHold = isInFirstYear(emp.hireDate) && firstYearPendingDebt > 0;
                // Fully from sick bank → amber. Fully overage → soft red (or amber-pending for first-year). Split → show both.
                if (e.overageHrs === 0) {
                  return '<span title="Drawn from sick bank" style="font-size:10px;padding:2px 8px;border-radius:6px;background:rgba(232,162,52,0.12);border:1px solid rgba(232,162,52,0.35);color:var(--amber)">' + dateLabel + ' — ' + e.hrs + 'h</span>';
                }
                if (e.bankHrs === 0) {
                  if (isFirstYearHold) {
                    return '<span title="Pending — will be covered by next sick drop" style="font-size:10px;padding:2px 8px;border-radius:6px;background:rgba(232,162,52,0.08);border:1px dashed rgba(232,162,52,0.5);color:var(--amber);font-style:italic">\u29D6 ' + dateLabel + ' — ' + e.hrs + 'h</span>';
                  }
                  return '<span title="Sick bank empty — charged against vacation" style="font-size:10px;padding:2px 8px;border-radius:6px;background:rgba(208,64,64,0.1);border:1px solid rgba(208,64,64,0.3);color:rgba(208,64,64,0.95)">↪ ' + dateLabel + ' — ' + e.hrs + 'h</span>';
                }
                // Split day: part sick bank, part overage
                if (isFirstYearHold) {
                  return '<span title="' + e.bankHrs + 'h from sick bank, ' + e.overageHrs + 'h pending next drop" style="font-size:10px;padding:2px 8px;border-radius:6px;background:rgba(232,162,52,0.12);border:1px dashed rgba(232,162,52,0.5);color:var(--amber)">' + dateLabel + ' — ' + e.bankHrs + 'h <span style="font-style:italic">+ ' + e.overageHrs + 'h \u29D6</span></span>';
                }
                return '<span title="' + e.bankHrs + 'h from sick bank, ' + e.overageHrs + 'h charged against vacation" style="font-size:10px;padding:2px 8px;border-radius:6px;background:rgba(232,162,52,0.12);border:1px solid rgba(208,64,64,0.3);color:var(--amber)">' + dateLabel + ' — ' + e.bankHrs + 'h <span style="color:rgba(208,64,64,0.95)">+ ' + e.overageHrs + 'h ↪</span></span>';
              }).join('') +
              '</div></div>';
          })()}
          ${sickOverage > 0 ? `<div style="margin-top:6px;padding:5px 9px;border-radius:6px;background:rgba(208,64,64,0.08);border:1px solid rgba(208,64,64,0.25);font-size:11px;color:var(--muted)"><span style="color:rgba(208,64,64,0.85);font-weight:600">↪ ${sickOverage.toFixed(1)}h</span> charged against vacation bank</div> ` : ''}
        </div>
      </div>
      <!-- Holiday -->
      <div style="${_ledgerMode ? '' : 'margin-top:16px;padding-top:16px;border-top:1px solid var(--border)'}">
        <div style="display:flex;justify-content:space-between;align-items:baseline;margin-bottom:10px">
          <div style="font-size:12px;font-weight:600;color:var(--text)">Holidays</div>
          <div style="font-size:11px;color:var(--muted)">${used.holiday.toFixed(1)} hrs logged</div>
        </div>
        <div style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:10px">
          ${holidays.filter(h=>h.date.startsWith(String(year))).map(h => {
            const taken = (usedHolidays.holidayDays||[]).find(d => d.date === h.date);
            return taken
              ? `<span title="${taken.hrs}hrs logged" style="font-size:10px;padding:3px 8px;border-radius:8px;background:rgba(76,175,125,0.15);border:1px solid rgba(76,175,125,0.4);color:#4caf7d">✓ ${h.name}</span>`
              : `<span style="font-size:10px;padding:3px 8px;border-radius:8px;background:var(--surface2);border:1px solid var(--border);color:var(--muted)">${h.name}</span>`;
          }).join('')}
        </div>
        ${(() => {
          const knownDates = new Set(holidays.map(h => h.date));
          const extraDays = (usedHolidays.holidayDays||[]).filter(d => !knownDates.has(d.date));
          if (extraDays.length === 0) return '';
          return `<div style="margin-top:8px;padding-top:8px;border-top:1px solid var(--border)">
            <div style="font-size:10px;font-weight:600;letter-spacing:.7px;text-transform:uppercase;color:var(--amber);margin-bottom:6px">Extra Paid Days</div>
            <div style="display:flex;flex-wrap:wrap;gap:6px">
              ${extraDays.map(d =>
                `<span style="font-size:10px;padding:3px 8px;border-radius:8px;background:rgba(232,162,52,0.12);border:1px solid rgba(232,162,52,0.35);color:#e8a234">
                  ${new Date(d.date+'T00:00:00').toLocaleDateString('en-US',{month:'short',day:'numeric'})} — ${d.hrs}hrs
                </span>`
              ).join('')}
            </div>
          </div>`;
        })()}
      </div>
    </div>

    <!-- Weekly hours bar chart -->
    ${weeklyHoursChartHtml}

    <!-- Timesheet history -->
    <div style="background:var(--surface);border:1px solid var(--border);border-radius:12px;padding:20px">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px">
        <div style="font-size:13px;font-weight:700;color:var(--text)">📅 Timesheet History</div>
        <div style="font-size:11px;color:var(--muted)">Last 10 weeks</div>
      </div>
      ${weeks.length === 0
        ? `<div style="text-align:center;padding:20px;color:var(--muted);font-size:13px">No timesheets submitted yet.</div>`
        : `<table style="width:100%;border-collapse:collapse">
            <thead><tr style="border-bottom:1px solid var(--border)">
              <th style="text-align:left;padding:6px 12px;font-size:10px;font-weight:600;letter-spacing:.8px;text-transform:uppercase;color:var(--muted)">Week Of</th>
              <th style="text-align:left;padding:6px 12px;font-size:10px;font-weight:600;letter-spacing:.8px;text-transform:uppercase;color:var(--muted)">Status</th>
              <th style="text-align:left;padding:6px 12px;font-size:10px;font-weight:600;letter-spacing:.8px;text-transform:uppercase;color:var(--muted)">Hours</th>
              <th style="text-align:left;padding:6px 12px;font-size:10px;font-weight:600;letter-spacing:.8px;text-transform:uppercase;color:var(--muted)">Notes</th>
              <th></th>
            </tr></thead>
            <tbody>${tsRows}</tbody>
          </table>`}
    </div>
  ` : empProfileTab === 'hrrecords' ? `<div id="hrRecordsTabInner"></div>` : `<div id="lifecycleTabInner"></div>`}
  </div>
  `;

  // Scroll the pivot table so the current week lands at the right edge of the
  // visible scroll area (just left of the sticky YTD column). If you're viewing
  // a past anniversary year, no current week exists in view so we scroll to the end.
  if (empProfileTab === 'profile' && _annivRange) {
    // Hand the calendar the exact numbers the Time Off block below computed,
    // so the two can never disagree. Bars only for full-time, past first year —
    // the cases the chronological walk covers. For past anniversary years the
    // opening balance isn't stored, so (like the block below) the bar uses the
    // year's allotment as the total.
    let _toInfo = null;
    if (!isPartTime && !_isFirstYearFT && _chronoTaggedEntries) {
      const vacDrops = [];
      for (let q = 1; q <= 4; q++) {
        const d = new Date(_annivRange.start); d.setMonth(d.getMonth() + q * 3);
        vacDrops.push({ date: d, amt: vacAllotment / 4, received: d <= today });
      }
      const sickDrops = [];
      for (let y = _annivRange.start.getFullYear(); y <= _annivRange.end.getFullYear(); y++) {
        for (const mo of [0, 4]) {
          const d = new Date(y, mo, 1);
          if (d > _annivRange.start && d <= _annivRange.end && _dropIsCreditable(emp, d)) {
            sickDrops.push({ date: d, amt: 24, received: d <= today });
          }
        }
      }
      const _pastYear = annivOffset !== 0;
      _toInfo = {
        pastYear: _pastYear,
        vacOpening: _pastYear ? 0 : vacOpeningBalance,
        vacAccrued: _pastYear ? vacAllotment : vacAccrued,
        vacUsed: used.vacation,
        sickOverage, vacLeft: vacBankBalance,
        vacDrops, sickOpening: sickOpeningBalance, sickDrops,
        sickBankUsed: _bankUsedTotal, sickBankLeft: sickBankBalance,
        sickEntries: _chronoTaggedEntries,
        // Last year only: this year's opening IS last year's ending balance
        // (the rollover wrote it), so the ledger can work last year's running
        // balances backwards from it.
        endVac:  annivOffset === -1 ? (emp.vacBank || 0) : null,
        endSick: annivOffset === -1 ? (emp.sickBank || 0) : null,
      };
    }
    // Part-time sick runs on the calendar year (NJ accrual), so their calendar
    // and ledger use Jan 1 – Dec 31 of the year being viewed.
    const _gridRange = isPartTime ? { start: new Date(year, 0, 1), end: new Date(year + 1, 0, 1) } : _annivRange;
    renderTimeOffYearGrid(empId, _gridRange, _toInfo, {
      partTime: isPartTime, annivOffset,
      ptSickOpening: (isPartTime && annivOffset === 0) ? sickOpeningBalance : null,
    });
  }

  if (empProfileTab === 'profile') {
    setTimeout(() => {
      const table = document.getElementById('empPivot_' + empId);
      if (!table) return;
      const scroller = table.parentElement;
      if (!scroller) return;
      const nowCol = document.getElementById('empPivotNowCol_' + empId);
      if (nowCol) {
        // Find the sticky YTD column width so we don't hide the current week under it
        const ytdTh = table.querySelector('thead tr:last-child th:last-child');
        const ytdW = ytdTh ? ytdTh.offsetWidth : 68;
        // Target scroll: place current-week column flush against the YTD sticky edge
        const target = nowCol.offsetLeft + nowCol.offsetWidth - (scroller.clientWidth - ytdW);
        scroller.scrollLeft = Math.max(0, target);
      } else {
        // No current week in this view (viewing a prior anniversary year) — show the tail end
        scroller.scrollLeft = scroller.scrollWidth;
      }
    }, 40);
  }

  // If not profile tab, load tab content
  if (empProfileTab === 'lifecycle') {
    _loadLifecycleTab(empId, emp);
  } else if (empProfileTab === 'hrrecords') {
    _loadHrRecordsTab(empId, emp);
  }
}

// ════════════════════════════════════════════════════════════════════
//  UNIFIED EMPLOYEE LIFECYCLE SYSTEM  
// ════════════════════════════════════════════════════════════════════

function switchEmpTab(empId, tab) {
  empProfileTab = tab;
  showEmpProfile(empId);
}

// ── Load unified lifecycle data ─────────────────────────────────────────────

async function _loadLifecycleTab(empId, emp) {
  const inner = document.getElementById('lifecycleTabInner');
  if (!inner) return;
  inner.innerHTML = '<div style="padding:20px;color:var(--muted);font-size:13px">Loading…</div>';

  // Make sure template definitions are in memory before we filter them
  await _ensureTemplatesLoaded();
  if (!templates.length) {
    inner.innerHTML = '<div style="padding:20px;color:var(--red);font-size:13px">No lifecycle templates found. Check the <code>templates</code> table in Supabase.</div>';
    return;
  }

  // Determine employee track
  const isBallantine = isBallantineEmp(emp);
  const track = isBallantine ? 'ballantine' : 'nulabs';
  
  // Load lifecycle data for this employee
  let lifecycleData = {};
  if (!lifecycleCache[empId]) {
    const { data } = await sb.from('employee_lifecycle')
      .select('*')
      .eq('employee_id', empId);
    lifecycleCache[empId] = data || [];
  }
  
  // Convert array to lookup object
  lifecycleCache[empId].forEach(record => {
    lifecycleData[record.template_key] = record;
  });

  // Get applicable templates for this track
  const applicableTemplates = templates.filter(t => 
    (t.track === track || t.track === 'both') && 
    (t.type === 'onboarding' || t.type === 'offboarding')
  );
  
  // Get unique template keys (each key appears in both onboarding and offboarding)
  const templateKeys = [...new Set(applicableTemplates.map(t => t.key))]
    .sort((a, b) => {
      const aTemplate = applicableTemplates.find(t => t.key === a && t.type === 'onboarding')
        || applicableTemplates.find(t => t.key === a && t.type === 'offboarding');
      const bTemplate = applicableTemplates.find(t => t.key === b && t.type === 'onboarding')
        || applicableTemplates.find(t => t.key === b && t.type === 'offboarding');
      return (aTemplate?.sort_order || 0) - (bTemplate?.sort_order || 0);
    });

  // Partition keys into the two lifecycle sections. A key's section comes from
  // its onboarding template (falls back to the offboarding template); anything
  // unset defaults to HR / Building, the catch-all bucket.
  const _grpOf = (key) => {
    const ob = applicableTemplates.find(t => t.key === key && t.type === 'onboarding');
    const of = applicableTemplates.find(t => t.key === key && t.type === 'offboarding');
    const g = (ob?.lifecycle_group || of?.lifecycle_group || '').toLowerCase();
    return g === 'it' ? 'it' : 'hr';
  };
  const itKeys = templateKeys.filter(k => _grpOf(k) === 'it');
  const hrKeys = templateKeys.filter(k => _grpOf(k) === 'hr');
  const orderedRows = [];
  if (itKeys.length) { orderedRows.push({ __section: 'IT / Computer' }); itKeys.forEach(k => orderedRows.push({ key: k })); }
  if (hrKeys.length) { orderedRows.push({ __section: 'HR / Building' }); hrKeys.forEach(k => orderedRows.push({ key: k })); }

  // Calculate progress
  const applicableItems = templateKeys.filter(key => !lifecycleData[key]?.is_na);
  const onboardingComplete = applicableItems.filter(key => lifecycleData[key]?.onboarding_date).length;
  const offboardingComplete = applicableItems.filter(key => lifecycleData[key]?.offboarding_date).length;
  
  const canEdit = can('manage_employees') && !_myInfoReadOnly;
  const isInactive = emp.isActive === false || !!emp.terminationDate;

  inner.innerHTML = `
    <div style="margin-bottom:20px">
      <div style="display:flex;align-items:center;gap:20px;margin-bottom:12px">
        <div style="background:var(--surface2);border-radius:8px;padding:8px 12px;border-left:3px solid #4caf7d">
          <div style="font-size:10px;font-weight:600;letter-spacing:.8px;text-transform:uppercase;color:var(--muted);margin-bottom:2px">Onboarding Progress</div>
          <div style="font-size:16px;font-weight:700;color:#4caf7d">${onboardingComplete} / ${applicableItems.length} applicable</div>
        </div>
        <div style="background:var(--surface2);border-radius:8px;padding:8px 12px;border-left:3px solid #e05c5c">
          <div style="font-size:10px;font-weight:600;letter-spacing:.8px;text-transform:uppercase;color:var(--muted);margin-bottom:2px">Offboarding Progress</div>
          <div style="font-size:16px;font-weight:700;color:#e05c5c">${offboardingComplete} / ${applicableItems.length} applicable</div>
        </div>
      </div>
      
      ${!isInactive ? `
        <div style="display:flex;align-items:center;gap:10px;padding:10px 14px;background:rgba(232,162,52,0.07);border:1px solid rgba(232,162,52,0.35);border-radius:8px;font-size:12.5px">
          <span style="font-size:16px">⚠️</span>
          <div style="color:var(--amber);font-weight:600">This employee is currently active. Offboarding items are for future use.</div>
        </div>
      ` : ''}
    </div>

    <div style="background:var(--surface);border:1px solid var(--border);border-radius:12px;overflow:hidden">
      <table style="width:100%;border-collapse:collapse">
        <thead>
          <tr style="background:var(--surface2);border-bottom:1px solid var(--border)">
            <th style="text-align:left;padding:12px 16px;font-size:12px;font-weight:600;color:var(--text)">Template Item</th>
            <th style="text-align:center;padding:12px 16px;font-size:12px;font-weight:600;color:var(--text);width:140px">Onboarding</th>
            <th style="text-align:center;padding:12px 16px;font-size:12px;font-weight:600;color:var(--text);width:140px">Offboarding</th>
            <th style="text-align:center;padding:12px 16px;font-size:12px;font-weight:600;color:var(--text);width:80px">N/A</th>
            <th style="text-align:center;padding:12px 16px;font-size:12px;font-weight:600;color:var(--text);width:80px">Help</th>
          </tr>
        </thead>
        <tbody>
          ${orderedRows.map(row => {
            if (row.__section) {
              return `<tr><td colspan="5" style="padding:10px 16px;background:var(--surface2);font-size:11px;font-weight:700;letter-spacing:.8px;text-transform:uppercase;color:var(--muted);border-top:1px solid var(--border);border-bottom:1px solid var(--border)">${row.__section}</td></tr>`;
            }
            const key = row.key;
            const onboardingTemplate = applicableTemplates.find(t => t.key === key && t.type === 'onboarding');
            const offboardingTemplate = applicableTemplates.find(t => t.key === key && t.type === 'offboarding');
            const record = lifecycleData[key] || {};
            const isNA = record.is_na || false;
            const onboardingDate = record.onboarding_date || '';
            const offboardingDate = record.offboarding_date || '';
            const onbNotes = record.onboarding_notes || '';
            const offNotes = record.offboarding_notes || '';
            const showOnbNotes = !isNA && onboardingTemplate?.notes_enabled;
            const showOffNotes = !isNA && offboardingTemplate?.notes_enabled;
            
            return `
              <tr style="border-bottom:${(showOnbNotes || showOffNotes) ? 'none' : '1px solid var(--border)'};${isNA ? 'opacity:0.5;' : ''}" data-key="${key}">
                <td style="padding:12px 16px;font-size:13px;color:var(--text)">${onboardingTemplate?.label || offboardingTemplate?.label || key}${(onboardingTemplate && offboardingTemplate && offboardingTemplate.label && offboardingTemplate.label !== onboardingTemplate.label) ? `<div style="font-size:11px;color:#e05c5c;margin-top:3px">● ${offboardingTemplate.label}</div>` : ''}</td>
                <td style="text-align:center;padding:12px 16px">
                  ${!onboardingTemplate ? `<span style="color:var(--border);font-size:14px">—</span>` :
                    isNA ? `<span style="color:var(--muted);font-size:12px">N/A</span>` : 
                    canEdit ? `
                      <div style="display:inline-flex;align-items:center;gap:6px">
                        <span style="font-size:14px;font-weight:700;line-height:1;color:${onboardingDate ? '#4caf7d' : 'var(--border)'}">${onboardingDate ? '✓' : '○'}</span>
                        <input type="date" value="${onboardingDate}" 
                          onchange="updateLifecycleItem('${empId}', '${key}', 'onboarding_date', this.value)"
                          style="border:1px solid ${onboardingDate ? '#4caf7d' : 'var(--border)'};border-radius:4px;padding:4px 6px;font-size:12px;background:${onboardingDate ? 'rgba(76,175,125,0.10)' : 'var(--bg)'};color:${onboardingDate ? '#4caf7d' : 'var(--text)'};font-weight:${onboardingDate ? '600' : 'normal'}">
                      </div>` :
                    (onboardingDate ? `<span style="color:#4caf7d;font-weight:600">✓ ${formatLifecycleDate(onboardingDate)}</span>` : 
                     `<span style="color:var(--muted)">⏸️ pending</span>`)
                  }
                </td>
                <td style="text-align:center;padding:12px 16px">
                  ${!offboardingTemplate ? `<span style="color:var(--border);font-size:14px">—</span>` :
                    isNA ? `<span style="color:var(--muted);font-size:12px">N/A</span>` : 
                    canEdit ? `
                      <div style="display:inline-flex;align-items:center;gap:6px">
                        <span style="font-size:14px;font-weight:700;line-height:1;color:${offboardingDate ? '#e05c5c' : 'var(--border)'}">${offboardingDate ? '●' : '○'}</span>
                        <input type="date" value="${offboardingDate}" 
                          onchange="updateLifecycleItem('${empId}', '${key}', 'offboarding_date', this.value)"
                          style="border:1px solid ${offboardingDate ? '#e05c5c' : 'var(--border)'};border-radius:4px;padding:4px 6px;font-size:12px;background:${offboardingDate ? 'rgba(224,92,92,0.10)' : 'var(--bg)'};color:${offboardingDate ? '#e05c5c' : 'var(--text)'};font-weight:${offboardingDate ? '600' : 'normal'}">
                      </div>` :
                    (offboardingDate ? `<span style="color:#e05c5c;font-weight:600">● ${formatLifecycleDate(offboardingDate)}</span>` : 
                     `<span style="color:var(--muted)">⏸️ pending</span>`)
                  }
                </td>
                <td style="text-align:center;padding:12px 16px">
                  ${canEdit ? `<input type="checkbox" ${isNA ? 'checked' : ''} 
                    onchange="updateLifecycleItem('${empId}', '${key}', 'is_na', this.checked)"
                    style="width:16px;height:16px;accent-color:var(--amber)">` : 
                    (isNA ? '☑️' : '☐')
                  }
                </td>
                <td style="text-align:center;padding:12px 16px">
                  <button onclick="showLifecycleInstructions('${key}','${track}')" 
                    style="background:var(--amber-dim);border:1px solid var(--amber);border-radius:4px;padding:4px 8px;font-size:11px;color:var(--text);cursor:pointer">
                    💡 How-to
                  </button>
                </td>
              </tr>
              ${showOnbNotes ? `
                <tr style="border-bottom:${showOffNotes ? 'none' : '1px solid var(--border)'}">
                  <td colspan="5" style="padding:0 16px 10px 16px">
                    <div style="display:flex;align-items:center;gap:8px;padding-left:8px">
                      <span style="font-size:11px;font-weight:600;color:#4caf7d;min-width:130px;text-transform:uppercase;letter-spacing:0.5px">📝 Onboarding Notes</span>
                      ${canEdit ? `
                        <input type="text" value="${onbNotes.replace(/"/g,'&quot;')}" placeholder="e.g. Dell Latitude s/n ABC123, assigned to desk 4…"
                          onchange="updateLifecycleItem('${empId}', '${key}', 'onboarding_notes', this.value)"
                          style="flex:1;border:1px solid var(--border);border-radius:4px;padding:4px 8px;font-size:12px;background:var(--bg);color:var(--text);font-family:'DM Sans',sans-serif"
                          onfocus="this.style.borderColor='#4caf7d'" onblur="this.style.borderColor='var(--border)'">
                      ` : `<span style="flex:1;font-size:12px;color:var(--muted);font-style:${onbNotes ? 'normal' : 'italic'}">${onbNotes || '(none)'}</span>`}
                    </div>
                  </td>
                </tr>
              ` : ''}
              ${showOffNotes ? `
                <tr style="border-bottom:1px solid var(--border)">
                  <td colspan="5" style="padding:0 16px 10px 16px">
                    <div style="display:flex;align-items:center;gap:8px;padding-left:8px">
                      <span style="font-size:11px;font-weight:600;color:#e05c5c;min-width:130px;text-transform:uppercase;letter-spacing:0.5px">📝 Offboarding Notes</span>
                      ${canEdit ? `
                        <input type="text" value="${offNotes.replace(/"/g,'&quot;')}" placeholder="e.g. Retrieved, wiped, returned to inventory…"
                          onchange="updateLifecycleItem('${empId}', '${key}', 'offboarding_notes', this.value)"
                          style="flex:1;border:1px solid var(--border);border-radius:4px;padding:4px 8px;font-size:12px;background:var(--bg);color:var(--text);font-family:'DM Sans',sans-serif"
                          onfocus="this.style.borderColor='#e05c5c'" onblur="this.style.borderColor='var(--border)'">
                      ` : `<span style="flex:1;font-size:12px;color:var(--muted);font-style:${offNotes ? 'normal' : 'italic'}">${offNotes || '(none)'}</span>`}
                    </div>
                  </td>
                </tr>
              ` : ''}
            `;
          }).join('')}
        </tbody>
      </table>
    </div>
    
    ${canEdit ? `
      <div style="margin-top:16px;text-align:center;color:var(--muted);font-size:12px">
        Changes are saved automatically
      </div>
    ` : ''}
  `;
}

// ── Update lifecycle item ─────────────────────────────────────────────

async function updateLifecycleItem(empId, templateKey, field, value) {
  try {
    // Prepare the update data
    const updateData = {
      employee_id: empId,
      template_key: templateKey,
      [field]: field === 'is_na' ? value : (value || null)
    };
    
    // If setting N/A, clear both dates
    if (field === 'is_na' && value) {
      updateData.onboarding_date = null;
      updateData.offboarding_date = null;
    }
    
    const { data, error } = await sb
      .from('employee_lifecycle')
      .upsert(updateData, { 
        onConflict: 'employee_id,template_key',
        ignoreDuplicates: false 
      })
      .select()
      .single();
      
    if (error) throw error;
    
    // Update cache
    lifecycleCache[empId] = lifecycleCache[empId] || [];
    const existingIndex = lifecycleCache[empId].findIndex(r => r.template_key === templateKey);
    if (existingIndex >= 0) {
      lifecycleCache[empId][existingIndex] = data;
    } else {
      lifecycleCache[empId].push(data);
    }
    
    // Refresh the lifecycle tab to show updated progress
    const emp = employees.find(e => e.id === empId);
    if (emp) _loadLifecycleTab(empId, emp);
    
  } catch (e) {
    console.error('Failed to update lifecycle item:', e);
    toast('⚠ Update failed');
  }
}

// ════════════════════════════════════════════════════════════════════
//  BULK LIFECYCLE UPDATE  (manager-only, opens from Employees panel)
// ════════════════════════════════════════════════════════════════════

let _bulkState = null;
let _bulkAllLifecycle = {};   // employee_id -> { template_key -> record }
let _bulkLastUpdCount = 0;

async function openBulkLifecycleModal() {
  if (!can('manage_employees')) return;
  await _ensureTemplatesLoaded();
  if (!templates || !templates.length) {
    toast('⚠ No lifecycle templates found');
    return;
  }

  // Get unique template keys, sorted
  const onbTemplates = templates.filter(t => t.type === 'onboarding');
  const uniqueKeys = [...new Map(onbTemplates.map(t => [t.key, t])).values()]
    .sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0));
  if (!uniqueKeys.length) {
    toast('⚠ No active onboarding templates');
    return;
  }

  _bulkState = {
    templateKey: uniqueKeys[0].key,
    action: 'onboarding_date',          // 'onboarding_date' | 'offboarding_date' | 'is_na'
    date: new Date().toISOString().slice(0, 10),
    tracks: { nulabs: true, ballantine: false },
    status: 'active',                    // 'active' | 'inactive' | 'all'
    skipExisting: true,
    excludedEmpIds: new Set()
  };

  // Load current lifecycle data once for the preview
  const { data, error } = await sb.from('employee_lifecycle').select('*').limit(5000);
  _bulkAllLifecycle = {};
  if (error) {
    console.error('Failed to load lifecycle for bulk:', error);
    toast('⚠ Could not load existing lifecycle data');
    return;
  }
  (data || []).forEach(r => {
    if (!_bulkAllLifecycle[r.employee_id]) _bulkAllLifecycle[r.employee_id] = {};
    _bulkAllLifecycle[r.employee_id][r.template_key] = r;
  });

  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop';
  backdrop.id = 'bulkLifecycleModal';
  backdrop.onclick = e => { if (e.target === backdrop) backdrop.remove(); };
  backdrop.innerHTML = `
    <div class="modal" style="width:660px;max-width:95vw">
      <div class="modal-header">
        <div class="modal-title">Bulk Lifecycle Update</div>
        <button class="modal-close" onclick="document.getElementById('bulkLifecycleModal').remove()">✕</button>
      </div>
      <div class="modal-body" id="bulkLifecycleBody"></div>
      <div class="modal-footer" style="justify-content:flex-end">
        <button onclick="document.getElementById('bulkLifecycleModal').remove()"
          style="background:var(--surface2);border:1px solid var(--border);border-radius:7px;padding:8px 16px;font-size:12.5px;color:var(--text);cursor:pointer">Cancel</button>
        <button id="bulkApplyBtn" onclick="applyBulkLifecycle()"
          style="background:var(--amber);border:none;border-radius:7px;padding:8px 18px;font-size:12.5px;font-weight:600;color:#000;cursor:pointer">Apply</button>
      </div>
    </div>
  `;
  document.body.appendChild(backdrop);
  requestAnimationFrame(() => backdrop.classList.add('open'));
  _renderBulkBody();
}

function _bulkSetState(patch) {
  if (!_bulkState) return;
  _bulkState = { ..._bulkState, ...patch, tracks: { ..._bulkState.tracks, ...(patch.tracks || {}) } };
  _renderBulkBody();
}

function _bulkToggleRow(empId, checked) {
  if (!_bulkState) return;
  if (checked) _bulkState.excludedEmpIds.delete(empId);
  else _bulkState.excludedEmpIds.add(empId);
  _renderBulkBody();
}

function _bulkActionBtn(act, label) {
  const on = _bulkState.action === act;
  return `<button onclick="_bulkSetState({action:'${act}'})"
    style="padding:7px 12px;font-size:12px;border:1px solid ${on?'transparent':'var(--border)'};
    background:${on?'var(--amber)':'var(--surface2)'};color:${on?'#000':'var(--text)'};
    border-radius:6px;cursor:pointer;font-weight:${on?'600':'500'};font-family:'DM Sans',sans-serif">${label}</button>`;
}

function _bulkRowEvaluate(emp) {
  const empTrack = isBallantineEmp(emp) ? 'ballantine' : 'nulabs';

  if (!_bulkState.tracks[empTrack]) return { excluded: true };

  const isInactive = emp.isActive === false || !!emp.terminationDate;
  if (_bulkState.status === 'active' && isInactive) return { excluded: true };
  if (_bulkState.status === 'inactive' && !isInactive) return { excluded: true };

  // Does the chosen template apply to this employee's track?
  const applicableTracks = templates
    .filter(t => t.key === _bulkState.templateKey)
    .map(t => t.track);
  if (!applicableTracks.includes(empTrack)) {
    const trackLabel = empTrack === 'ballantine' ? 'Ballantine' : 'NU Labs';
    return { greyed: true, reason: 'not applicable to ' + trackLabel + ' track' };
  }

  const existing = _bulkAllLifecycle[emp.id] && _bulkAllLifecycle[emp.id][_bulkState.templateKey];

  if (_bulkState.action === 'is_na') {
    if (existing && existing.is_na) return { greyed: true, reason: 'already N/A' };
    return { willUpdate: true, existing };
  }

  const existingDate = existing && existing[_bulkState.action];
  if (_bulkState.skipExisting && existingDate) {
    return { greyed: true, reason: existingDate + ' already set' };
  }
  return { willUpdate: true, existing, existingDate };
}

function _renderBulkBody() {
  const body = document.getElementById('bulkLifecycleBody');
  if (!body) return;

  const onbTemplates = templates.filter(t => t.type === 'onboarding');
  const uniqueKeys = [...new Map(onbTemplates.map(t => [t.key, t])).values()]
    .sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0));
  const opts = uniqueKeys.map(t =>
    `<option value="${t.key}" ${t.key === _bulkState.templateKey ? 'selected' : ''}>${t.label}</option>`
  ).join('');

  const isNA = _bulkState.action === 'is_na';

  // Sort employees by last name
  const sortedEmps = [...employees].sort((a, b) => {
    const lastA = a.name.trim().split(' ').slice(-1)[0].toLowerCase();
    const lastB = b.name.trim().split(' ').slice(-1)[0].toLowerCase();
    return lastA.localeCompare(lastB);
  });

  let updCount = 0, skipCount = 0, exclCount = 0;
  const rowHtml = sortedEmps.map(emp => {
    const ev = _bulkRowEvaluate(emp);
    if (ev.excluded) { exclCount++; return ''; }
    const userExcluded = _bulkState.excludedEmpIds.has(emp.id);
    const willUpdate = !!ev.willUpdate && !userExcluded;
    if (willUpdate) updCount++; else skipCount++;

    let metaHtml;
    if (ev.greyed) {
      metaHtml = `<span style="color:var(--amber)">${ev.reason}</span>`;
    } else if (isNA) {
      metaHtml = `<span style="color:#4caf7d">mark N/A · clears dates</span>`;
    } else {
      const fromTxt = ev.existingDate
        ? `<span style="color:var(--amber)">${ev.existingDate}</span>`
        : '<span style="color:var(--muted)">—</span>';
      metaHtml = `${fromTxt}<span style="color:var(--muted);margin:0 6px">→</span><span style="color:#4caf7d;font-weight:600">${_bulkState.date || '—'}</span>`;
    }

    return `
      <div style="display:grid;grid-template-columns:24px 1fr auto;align-items:center;gap:8px;padding:7px 12px;font-size:13px;border-bottom:1px solid var(--border);${ev.greyed?'opacity:0.5;':''}">
        <input type="checkbox" ${willUpdate?'checked':''} ${ev.greyed?'disabled':''}
          onchange="_bulkToggleRow('${emp.id}', this.checked)">
        <div style="color:var(--text);${ev.greyed?'text-decoration:line-through':''}">${emp.name}</div>
        <div style="font-size:12px">${metaHtml}</div>
      </div>`;
  }).join('');

  _bulkLastUpdCount = updCount;

  body.innerHTML = `
    <div>
      <div style="font-size:11px;font-weight:600;letter-spacing:.6px;text-transform:uppercase;color:var(--muted);margin-bottom:10px">1 · What to update</div>
      <div style="display:grid;grid-template-columns:1fr 160px;gap:12px;margin-bottom:12px">
        <div>
          <label style="display:block;font-size:11px;color:var(--muted);margin-bottom:4px">Lifecycle item</label>
          <select onchange="_bulkSetState({templateKey: this.value})"
            style="width:100%;background:var(--surface2);border:1px solid var(--border);border-radius:6px;padding:7px 10px;font-size:13px;color:var(--text);font-family:'DM Sans',sans-serif;outline:none">${opts}</select>
        </div>
        <div>
          <label style="display:block;font-size:11px;color:var(--muted);margin-bottom:4px">Date</label>
          <input type="date" value="${_bulkState.date}" ${isNA?'disabled':''}
            onchange="_bulkSetState({date: this.value})"
            style="width:100%;background:var(--surface2);border:1px solid var(--border);border-radius:6px;padding:7px 10px;font-size:13px;color:var(--text);color-scheme:dark;outline:none;opacity:${isNA?0.4:1}">
        </div>
      </div>
      <div style="display:flex;gap:6px;flex-wrap:wrap">
        ${_bulkActionBtn('onboarding_date', 'Set onboarding date')}
        ${_bulkActionBtn('offboarding_date', 'Set offboarding date')}
        ${_bulkActionBtn('is_na', 'Mark N/A')}
      </div>
    </div>

    <div>
      <div style="font-size:11px;font-weight:600;letter-spacing:.6px;text-transform:uppercase;color:var(--muted);margin-bottom:10px">2 · Who to include</div>
      <div style="display:flex;gap:32px;flex-wrap:wrap;margin-bottom:10px">
        <div>
          <div style="font-size:11px;color:var(--muted);margin-bottom:4px">Track</div>
          <label style="display:flex;gap:6px;align-items:center;font-size:13px;color:var(--text);padding:3px 0;cursor:pointer">
            <input type="checkbox" ${_bulkState.tracks.nulabs?'checked':''} onchange="_bulkSetState({tracks:{nulabs:this.checked}})"> NU Labs
          </label>
          <label style="display:flex;gap:6px;align-items:center;font-size:13px;color:var(--text);padding:3px 0;cursor:pointer">
            <input type="checkbox" ${_bulkState.tracks.ballantine?'checked':''} onchange="_bulkSetState({tracks:{ballantine:this.checked}})"> Ballantine
          </label>
        </div>
        <div>
          <div style="font-size:11px;color:var(--muted);margin-bottom:4px">Status</div>
          ${['active','inactive','all'].map(s => `
            <label style="display:flex;gap:6px;align-items:center;font-size:13px;color:var(--text);padding:3px 0;cursor:pointer">
              <input type="radio" name="bulkStatus" ${_bulkState.status===s?'checked':''} onchange="_bulkSetState({status:'${s}'})"> ${s==='active'?'Active employees':s==='inactive'?'Inactive only':'All'}
            </label>`).join('')}
        </div>
      </div>
      <label style="display:flex;gap:6px;align-items:center;font-size:13px;color:var(--text);padding:8px 10px;background:var(--surface2);border-radius:6px;cursor:pointer">
        <input type="checkbox" ${_bulkState.skipExisting?'checked':''} onchange="_bulkSetState({skipExisting:this.checked})">
        Skip employees who already have this date set
      </label>
    </div>

    <div>
      <div style="display:flex;justify-content:space-between;align-items:baseline;margin-bottom:8px">
        <div style="font-size:11px;font-weight:600;letter-spacing:.6px;text-transform:uppercase;color:var(--muted)">3 · Preview</div>
        <div style="font-size:12px;color:var(--muted)">
          <strong style="color:var(--text);font-weight:600">${updCount}</strong> will update ·
          ${skipCount} will skip ·
          ${exclCount} excluded
        </div>
      </div>
      <div style="border:1px solid var(--border);border-radius:8px;max-height:240px;overflow-y:auto;background:var(--surface2)">
        ${rowHtml || '<div style="padding:20px;text-align:center;color:var(--muted);font-size:12px">No employees match these filters</div>'}
      </div>
    </div>
  `;

  // Update apply button label/disabled
  const applyBtn = document.getElementById('bulkApplyBtn');
  if (applyBtn) {
    applyBtn.textContent = updCount === 0 ? 'Apply' : `Apply ${updCount} update${updCount===1?'':'s'}`;
    applyBtn.disabled = updCount === 0;
    applyBtn.style.opacity = updCount === 0 ? '0.4' : '1';
    applyBtn.style.cursor = updCount === 0 ? 'not-allowed' : 'pointer';
  }
}

async function applyBulkLifecycle() {
  if (!_bulkState || _bulkLastUpdCount === 0) return;
  const btn = document.getElementById('bulkApplyBtn');
  if (btn) { btn.disabled = true; btn.textContent = 'Applying…'; }

  const updates = [];
  employees.forEach(emp => {
    const ev = _bulkRowEvaluate(emp);
    if (ev.excluded || ev.greyed) return;
    if (_bulkState.excludedEmpIds.has(emp.id)) return;

    const row = {
      employee_id: emp.id,
      template_key: _bulkState.templateKey
    };
    if (_bulkState.action === 'is_na') {
      row.is_na = true;
      row.onboarding_date = null;
      row.offboarding_date = null;
    } else {
      row[_bulkState.action] = _bulkState.date || null;
    }
    updates.push(row);
  });

  if (!updates.length) {
    toast('⚠ No updates to apply');
    if (btn) { btn.disabled = false; btn.textContent = 'Apply'; }
    return;
  }

  try {
    const { error } = await sb.from('employee_lifecycle').upsert(updates, {
      onConflict: 'employee_id,template_key',
      ignoreDuplicates: false
    });
    if (error) throw error;

    lifecycleCache = {};   // invalidate so next drill-in is fresh
    document.getElementById('bulkLifecycleModal')?.remove();
    toast('✅ Updated ' + updates.length + ' employee' + (updates.length === 1 ? '' : 's'));

    // Refresh currently-open lifecycle tab if any
    if (empDetailOpen && empProfileTab === 'lifecycle') {
      const emp = employees.find(e => e.id === empDetailOpen);
      if (emp) _loadLifecycleTab(empDetailOpen, emp);
    }
  } catch (e) {
    console.error('Bulk lifecycle update failed:', e);
    toast('⚠ Update failed: ' + (e.message || e));
    if (btn) { btn.disabled = false; btn.textContent = 'Apply'; }
  }
}

// ── Show tabbed how-to modal ─────────────────────────────────────────────

function showLifecycleInstructions(templateKey, track) {
  // Match the same track rule the checklist row uses (_loadLifecycleTab), so the
  // modal shows the employee's company template, not whichever track comes first.
  const _trackOk = t => !track || t.track === track || t.track === 'both';
  const onboardingTemplate = templates.find(t => t.key === templateKey && t.type === 'onboarding' && _trackOk(t));
  const offboardingTemplate = templates.find(t => t.key === templateKey && t.type === 'offboarding' && _trackOk(t));
  
  if (!onboardingTemplate && !offboardingTemplate) {
    alert('Template instructions not found');
    return;
  }
  
  // Use whichever template exists for the title; prefer onboarding's label if available
  const titleLabel = onboardingTemplate?.label || offboardingTemplate?.label || templateKey;
  
  // Default active tab — onboarding if it exists, else offboarding
  const startTab = onboardingTemplate ? 'onboarding' : 'offboarding';
  
  const onbContent = onboardingTemplate
    ? (onboardingTemplate.instructions || 'No instructions provided.')
    : '<div style="color:var(--muted);font-style:italic">No onboarding template configured for this item.</div>';
  const offContent = offboardingTemplate
    ? (offboardingTemplate.instructions || 'No instructions provided.')
    : '<div style="color:var(--muted);font-style:italic">No offboarding template configured for this item.</div>';
  
  // Create modal backdrop
  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop';
  backdrop.id = 'lifecycleInstructionsModal';
  backdrop.onclick = e => { if(e.target===backdrop) backdrop.remove(); };
  
  const onbTabActive = startTab === 'onboarding';
  const offTabActive = startTab === 'offboarding';
  
  backdrop.innerHTML = `
    <div class="modal" style="width:680px;max-height:80vh">
      <div class="modal-header">
        <div class="modal-title">Instructions: ${titleLabel}</div>
        <button class="modal-close" onclick="document.getElementById('lifecycleInstructionsModal').remove()">✕</button>
      </div>
      <div style="display:flex;border-bottom:1px solid var(--border)">
        <button id="onboardingTab" onclick="switchInstructionTab('onboarding')" 
          style="flex:1;padding:10px 16px;background:${onbTabActive?'var(--amber)':'var(--surface2)'};border:none;font-size:13px;font-weight:${onbTabActive?'600':'400'};color:${onbTabActive?'var(--bg)':'var(--muted)'};cursor:pointer">
          📋 Onboarding${!onboardingTemplate ? ' (missing)' : ''}
        </button>
        <button id="offboardingTab" onclick="switchInstructionTab('offboarding')" 
          style="flex:1;padding:10px 16px;background:${offTabActive?'var(--amber)':'var(--surface2)'};border:none;font-size:13px;font-weight:${offTabActive?'600':'400'};color:${offTabActive?'var(--bg)':'var(--muted)'};cursor:pointer">
          🚪 Offboarding${!offboardingTemplate ? ' (missing)' : ''}
        </button>
      </div>
      <div class="modal-body" style="padding:20px;max-height:400px;overflow-y:auto">
        <div id="onboardingInstructions" style="display:${onbTabActive?'block':'none'};font-size:13px;line-height:1.5;color:var(--text)">
          ${onbContent}
        </div>
        <div id="offboardingInstructions" style="display:${offTabActive?'block':'none'};font-size:13px;line-height:1.5;color:var(--text)">
          ${offContent}
        </div>
      </div>
      <div class="modal-footer">
        <button onclick="document.getElementById('lifecycleInstructionsModal').remove()" 
          style="background:var(--surface2);border:1px solid var(--border);border-radius:6px;padding:8px 16px;font-size:13px;color:var(--text);cursor:pointer">
          Close
        </button>
      </div>
    </div>
  `;
  
  document.body.appendChild(backdrop);
  requestAnimationFrame(() => backdrop.classList.add('open'));
}

// ── Switch instruction tab ─────────────────────────────────────────────

function switchInstructionTab(tab) {
  const onboardingTab = document.getElementById('onboardingTab');
  const offboardingTab = document.getElementById('offboardingTab');
  const onboardingInstructions = document.getElementById('onboardingInstructions');
  const offboardingInstructions = document.getElementById('offboardingInstructions');
  
  if (tab === 'onboarding') {
    onboardingTab.style.background = 'var(--amber)';
    onboardingTab.style.color = 'var(--bg)';
    offboardingTab.style.background = 'var(--surface2)';
    offboardingTab.style.color = 'var(--muted)';
    onboardingInstructions.style.display = 'block';
    offboardingInstructions.style.display = 'none';
  } else {
    offboardingTab.style.background = 'var(--amber)';
    offboardingTab.style.color = 'var(--bg)';
    onboardingTab.style.background = 'var(--surface2)';
    onboardingTab.style.color = 'var(--muted)';
    offboardingInstructions.style.display = 'block';
    onboardingInstructions.style.display = 'none';
  }
}

// ── Format date helper ─────────────────────────────────────────────

function formatLifecycleDate(dateStr) {
  if (!dateStr) return '';
  const date = new Date(dateStr);
  return date.toLocaleDateString('en-US', { month: '2-digit', day: '2-digit', year: 'numeric' });
}

// ── Load onboarding/offboarding templates from DB (legacy fallback helper) ─
async function _loadOnboardingItems(track, type) {
  if (!sb) return [];
  
  try {
    const { data } = await sb.from('templates')
      .select('*')
      .eq('track', track)
      .eq('type', type)
      .eq('is_active', true)
      .order('sort_order');
    
    // Map database structure to expected format
    return (data || []).map(tmpl => ({
      key: tmpl.key,
      label: tmpl.label,
      instructions: tmpl.instructions || '',
      notes: tmpl.notes_enabled || false,
      notesLabel: tmpl.notes_enabled ? 'Notes' : undefined
    }));
  } catch (e) {
    console.error('Failed to load onboarding templates:', e);
    return [];
  }
}

// Offboarding = reverse of onboarding with revoke language
async function _buildOffboardingItems(track) {
  // Load onboarding templates from database
  const src = await _loadOnboardingItems(track, 'onboarding');
  
  const labels = {
    credentials:  { label: 'Credentials Revoked (AD + Email Disabled)', instructions: `In Active Directory Users and Computers, right-click the employee account and select Disable Account. In Google Workspace Admin disable the user account. Revoke any active sessions. This must be completed on or before the employee's last day.` },
    computer:     { label: 'Computer Removed from Domain & Retrieved', instructions: `Retrieve the assigned workstation from the employee. In Active Directory Users and Computers, delete or disable the computer object. Wipe the workstation before reassigning using a secure erase method.` },
    nuworkspace:  { label: 'NUWorkspace Account Deactivated', instructions: `In NUWorkspace Setup → Employees, set the employee's termination date and mark as inactive. In Supabase Authentication → Users, disable or delete the user account so they can no longer log in.` },
    office:       { label: 'Office 365 License Revoked', instructions: `In Microsoft 365 Admin Center, remove the employee's license assignment. Sign out all active sessions. Archive or transfer their email and OneDrive data per company policy before deleting.` },
    zac:          { label: 'ZAC / Phone Extension Removed', instructions: `Log into Zultys Administration panel. Remove the employee's user account and extension. Reassign the extension if needed. Confirm the employee can no longer access the phone system.` },
    alarm:        { label: 'Alarm Code Deleted', instructions: `Enter alarm panel admin mode. Delete the employee's alarm code. Confirm it no longer works. Consider whether combination codes for CUI areas need to be changed per the CMMC offboarding checklist.` },
    duo:          { label: 'Duo MFA Enrollment Removed', instructions: `Log into Duo Admin Panel. Find the employee under Users. Delete the user or remove all enrolled devices. Confirm they can no longer authenticate via Duo. This must be done on or before the last day.` },
    blumira:      { label: 'Blumira Agent Removed from Computer', instructions: `If the computer is being returned or reassigned, uninstall the Blumira agent. In the Blumira dashboard remove the device from the sensor list. If the workstation is being wiped this step is covered by the wipe process.` },
    withsecure:   { label: 'WithSecure EPP Uninstalled', instructions: `In WithSecure Elements Security Center, remove the device from the management console. Uninstall the endpoint protection agent from the workstation if it is being reassigned. If being wiped, the wipe process covers this.` },
    bitlocker:    { label: 'BitLocker Status Verified Before Wipe', instructions: `Before wiping or reassigning the workstation, confirm BitLocker is still active and that the recovery key is stored in Active Directory. Perform a secure wipe using BitLocker encryption + format, or use the manufacturer's secure erase tool for SSDs.` },
    vpn:          { label: 'VPN Access Removed', instructions: `Log into UniFi Network dashboard. Go to Settings → Teleport & VPN → VPN Server. Remove the employee's VPN user account. Confirm they can no longer establish a VPN connection. Revoke any VPN client config files that were issued.` },
    email:        { label: 'Email Account Disabled', instructions: `In Google Workspace Admin disable the employee's account. Set up an out-of-office reply if needed. Archive the mailbox per company policy. Remove from all distribution lists.` },
    sql:          { label: 'SQL Server Access Revoked', instructions: `Remove the employee's SQL Server login and database user accounts. Revoke any permissions granted. Confirm they can no longer connect to the database.` },
    dba:          { label: 'DBA Software Access Revoked', instructions: `Remove the employee's DBA manufacturing software user account and any related licenses. Uninstall the software from the returned workstation if being reassigned.` },
    synology:     { label: 'Synology Private Share Access Revoked', instructions: `In Synology DSM → Control Panel → Shared Folder → Ballantine share → Permissions, remove the employee's AD account. Confirm they can no longer access the share.` },
    handbook:     { label: 'Handbook Acknowledgment Filed', instructions: `Confirm the signed employee handbook acknowledgment is on file. Note the handbook version that was in effect at the time of the employee's hire. Retain per company records retention policy.` },
  };
  return src.map(item => ({
    key: item.key,
    label: labels[item.key]?.label || `${item.label} — Revoked`,
    notes: false,
    instructions: labels[item.key]?.instructions || `Reverse the ${item.label} step completed during onboarding.`,
  }));
}

// ── Load and render checklist ─────────────────────────────────────

async function _loadOnboardingTab(empId, emp, tabType) {
  const inner = document.getElementById('onboardingTabInner');
  if (!inner) return;
  inner.innerHTML = '<div style="padding:20px;color:var(--muted);font-size:13px">Loading…</div>';

  // Load or use cached record
  if (!onboardingCache[empId]) {
    const { data } = await sb.from('employee_onboarding')
      .select('*')
      .eq('employee_id', empId)
      .maybeSingle();
    onboardingCache[empId] = data || { employee_id: empId };
  }

  const rec = onboardingCache[empId];
  const isBallantine = isBallantineEmp(emp);
  const track = isBallantine ? 'ballantine' : 'nulabs';
  const items = tabType === 'onboarding'
    ? await _loadOnboardingItems(track, 'onboarding')
    : await _buildOffboardingItems(track);

  const prefix = tabType === 'onboarding' ? 'ob_' : 'off_';
  const canEdit = can('manage_employees');
  const isInactive = emp.isActive === false || !!emp.terminationDate;

  // Progress
  const done = items.filter(item => rec[prefix + item.key + '_done']).length;
  const pct  = items.length ? Math.round((done / items.length) * 100) : 0;
  const progressColor = pct === 100 ? 'var(--green)' : pct > 50 ? 'var(--amber)' : 'var(--blue)';

  // Offboarding warning banner for active employees
  const offboardingBanner = tabType === 'offboarding' && !isInactive
    ? `<div style="display:flex;align-items:center;gap:10px;padding:10px 14px;background:rgba(232,162,52,0.07);border:1px solid rgba(232,162,52,0.35);border-radius:8px;margin-bottom:18px;font-size:12.5px">
        <span style="font-size:16px">⚠️</span>
        <div style="color:var(--amber);font-weight:600">This employee is currently active. Complete this checklist on or before their last day.</div>
      </div>` : '';

  const itemsHtml = items.map(item => {
    const doneKey  = prefix + item.key + '_done';
    const dateKey  = prefix + item.key + '_date';
    const notesKey = prefix + item.key + '_notes';
    const isDone   = !!rec[doneKey];
    const dateVal  = rec[dateKey] || '';
    const notesVal = rec[notesKey] || '';

    return `
      <div id="obitem_${prefix}${item.key}" style="border:1.5px solid ${isDone?'rgba(46,158,98,0.3)':'var(--border)'};border-radius:10px;margin-bottom:8px;overflow:hidden;background:${isDone?'rgba(46,158,98,0.04)':'var(--surface)'}">
        <!-- Item header -->
        <div style="display:flex;align-items:center;gap:12px;padding:12px 16px">
          <input type="checkbox" ${isDone?'checked':''} ${canEdit?'':'disabled'}
            onchange="_obToggle('${empId}','${prefix}','${item.key}',this.checked)"
            style="width:17px;height:17px;cursor:${canEdit?'pointer':'default'};flex-shrink:0;accent-color:var(--green)"/>
          <div style="flex:1;font-size:13px;font-weight:600;color:${isDone?'var(--muted)':'var(--text)'};${isDone?'text-decoration:line-through':''}">
            ${item.label}
          </div>
          ${canEdit ? `<input type="date" value="${dateVal}" style="color-scheme:light;background:var(--surface2);border:1px solid var(--border);border-radius:6px;padding:4px 8px;font-size:11.5px;color:var(--text);font-family:'DM Sans',sans-serif;cursor:pointer"
            onchange="_obDateChange('${empId}','${prefix}','${item.key}',this.value)"/>` :
            (dateVal ? `<span style="font-size:11.5px;color:var(--muted);font-family:'JetBrains Mono',monospace">${dateVal}</span>` : '')}
          <button onclick="_obToggleInstructions('${prefix}${item.key}')"
            style="padding:4px 10px;border:1px solid var(--border);border-radius:6px;background:transparent;font-size:11px;color:var(--muted);cursor:pointer;font-family:'DM Sans',sans-serif;white-space:nowrap;flex-shrink:0"
            onmouseover="this.style.borderColor='var(--amber-dim)';this.style.color='var(--amber)'"
            onmouseout="this.style.borderColor='var(--border)';this.style.color='var(--muted)'">
            💡 How-to
          </button>
        </div>
        <!-- Instructions (collapsed) -->
        <div id="obinstr_${prefix}${item.key}" style="display:none;padding:0 16px 12px 44px">
          <div style="background:rgba(192,122,26,0.05);border:1px solid rgba(192,122,26,0.2);border-radius:7px;padding:10px 14px;font-size:12px;color:var(--text);line-height:1.65">
            ${item.instructions}
          </div>
        </div>
        <!-- Notes field -->
        ${item.notes && canEdit ? `
        <div style="padding:0 16px 12px 44px">
          <input type="text" placeholder="${item.notesLabel||'Notes…'}" value="${(notesVal||'').replace(/"/g,'&quot;')}"
            onchange="_obNotesChange('${empId}','${prefix}','${item.key}',this.value)"
            style="width:100%;background:var(--surface2);border:1px solid var(--border);border-radius:6px;padding:5px 10px;font-size:12px;color:var(--text);font-family:'DM Sans',sans-serif;outline:none"
            onfocus="this.style.borderColor='var(--amber-dim)'" onblur="this.style.borderColor='var(--border)'"/>
        </div>` : (item.notes && notesVal ? `<div style="padding:0 16px 12px 44px;font-size:12px;color:var(--muted);font-style:italic">${notesVal}</div>` : '')}
      </div>`;
  }).join('');

  inner.innerHTML = `
    <!-- Progress -->
    <div style="background:var(--surface);border:1.5px solid var(--border);border-radius:10px;padding:14px 18px;margin-bottom:18px">
      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px">
        <div style="font-size:13px;font-weight:600;color:var(--text)">${tabType === 'onboarding' ? '✅ Onboarding Progress' : '🚪 Offboarding Progress'}</div>
        <div style="font-size:13px;font-weight:700;color:${progressColor};font-family:'JetBrains Mono',monospace">${done} / ${items.length}</div>
      </div>
      <div style="background:var(--surface2);border-radius:6px;height:8px;overflow:hidden">
        <div style="height:100%;border-radius:6px;width:${pct}%;background:${progressColor};transition:width .4s"></div>
      </div>
      <div style="font-size:11px;color:var(--muted);margin-top:6px">${pct}% complete${pct===100?' — ✓ All steps done':''}</div>
    </div>

    ${offboardingBanner}

    ${!canEdit ? `<div style="background:var(--surface2);border:1px solid var(--border);border-radius:8px;padding:8px 14px;margin-bottom:14px;font-size:12px;color:var(--muted)">
      👁 Read-only view — only Owners and Managers can update the checklist.
    </div>` : ''}

    ${itemsHtml}

    ${canEdit ? `<div style="margin-top:16px;display:flex;justify-content:flex-end">
      <button onclick="_obSave('${empId}')"
        style="padding:8px 20px;background:var(--amber);color:#000;border:none;border-radius:8px;font-size:13px;font-weight:600;cursor:pointer;font-family:'DM Sans',sans-serif">
        💾 Save Checklist
      </button>
    </div>` : ''}
  `;
}

function _obToggleInstructions(key) {
  const el = document.getElementById(`obinstr_${key}`);
  if (el) el.style.display = el.style.display === 'none' ? 'block' : 'none';
}

function _obToggle(empId, prefix, key, checked) {
  if (!onboardingCache[empId]) onboardingCache[empId] = { employee_id: empId };
  onboardingCache[empId][prefix + key + '_done'] = checked;
  // Auto-set today's date if checking and no date set
  const dateKey = prefix + key + '_date';
  if (checked && !onboardingCache[empId][dateKey]) {
    const today = new Date().toISOString().split('T')[0];
    onboardingCache[empId][dateKey] = today;
    // Update the date input if visible
    const inputs = document.querySelectorAll(`#obitem_${prefix}${key} input[type="date"]`);
    inputs.forEach(i => i.value = today);
  }
  // Update item appearance
  const item = document.getElementById(`obitem_${prefix}${key}`);
  if (item) {
    item.style.borderColor = checked ? 'rgba(46,158,98,0.3)' : 'var(--border)';
    item.style.background  = checked ? 'rgba(46,158,98,0.04)' : 'var(--surface)';
    const label = item.querySelector('div[style*="font-weight:600"]');
    if (label) {
      label.style.color = checked ? 'var(--muted)' : 'var(--text)';
      label.style.textDecoration = checked ? 'line-through' : '';
    }
  }
}

function _obDateChange(empId, prefix, key, value) {
  if (!onboardingCache[empId]) onboardingCache[empId] = { employee_id: empId };
  onboardingCache[empId][prefix + key + '_date'] = value || null;
}

function _obNotesChange(empId, prefix, key, value) {
  if (!onboardingCache[empId]) onboardingCache[empId] = { employee_id: empId };
  onboardingCache[empId][prefix + key + '_notes'] = value || null;
}

async function _obSave(empId) {
  const rec = onboardingCache[empId];
  if (!rec) return;

  const now = new Date().toISOString();
  const payload = { 
    ...rec, 
    employee_id: empId, 
    updated_at: now,
    created_at: rec.created_at || now  // Preserve original created_at if it exists
  };

  const { data, error } = await sb.from('employee_onboarding')
    .upsert(payload, { 
      onConflict: 'employee_id',
      ignoreDuplicates: false 
    })
    .select()
    .single();

  if (error) { 
    alert('Save failed: ' + error.message); 
    return; 
  }
  
  // Update cache with the saved record (including id if it was a new insert)
  onboardingCache[empId] = data;
  toast('✅ Checklist saved.');

  // Refresh progress bar
  const emp = employees.find(e => e.id === empId);
  if (emp) _loadOnboardingTab(empId, emp, empProfileTab);
}

window.deleteEmployee = function deleteEmployee(id) {
  if (!confirm('Remove this employee?')) return;
  employees = employees.filter(e => e.id !== id);
  renderEmployeesPanel('');
  renderSidebarTeam();
  toast('Employee removed');
}


// ===== EMPLOYEE MODAL =====
// ===== EMPLOYEE MODAL =====
function openEmployeeModal(id) {
  editingEmpId = null; // always reset first
  editingEmpId = (id && id !== 'undefined' && id !== 'null') ? id : null;
  const emp = id ? employees.find(e => e.id === id) : null;
  if (emp) {
    empColor = emp.color;
  } else {
    // Pick the color least used by existing employees
    const usedColors = employees.map(e => e.color);
    const colorCounts = {};
    COLORS.forEach(c => colorCounts[c] = 0);
    usedColors.forEach(c => { if (colorCounts[c] !== undefined) colorCounts[c]++; });
    empColor = COLORS.reduce((a, b) => colorCounts[a] <= colorCounts[b] ? a : b);
  }

  document.getElementById('empModalTitle').textContent = emp ? 'Edit Employee' : 'Add Employee';
  document.getElementById('empSaveBtn').textContent = emp ? 'Save Changes' : 'Add Employee';
  document.getElementById('empName').value  = emp ? emp.name  : '';
  document.getElementById('empRole').value  = emp ? emp.role  : '';
  document.getElementById('empDept').value  = emp ? emp.dept  : '';
  if (document.getElementById('empCompany')) document.getElementById('empCompany').value = emp && isBallantineEmp(emp) ? 'Ballantine' : 'NU Labs';
  document.getElementById('empEmail').value = emp ? emp.email : '';
  if (document.getElementById('empPersonalEmail')) document.getElementById('empPersonalEmail').value = emp ? (emp.personalEmail || '') : '';
  document.getElementById('empPhone').value    = emp ? emp.phone    : '';
  document.getElementById('empHireDate').value = emp ? emp.hireDate : '';
  if (document.getElementById('empTermDate')) document.getElementById('empTermDate').value = emp ? (emp.terminationDate || '') : '';
  if (document.getElementById('empType')) document.getElementById('empType').value = emp ? (emp.empType || 'fulltime') : 'fulltime';
  if (document.getElementById('empActive')) document.getElementById('empActive').value = emp ? (emp.isActive !== false ? 'true' : 'false') : 'true';
  if (document.getElementById('empSickBank')) document.getElementById('empSickBank').value = emp ? (emp.sickBank || 0) : 0;
  if (document.getElementById('empVacBank'))  document.getElementById('empVacBank').value  = emp ? (emp.vacBank  || 0) : 0;

  buildEmpColorSwatches();
  updateEmpPreview();
  // Populate approver dropdown
  const approverSel = document.getElementById('empApprover');
  approverSel.innerHTML = '<option value="">— None —</option>' +
    employees.filter(e => e.isActive !== false).map(e =>
      '<option value="'+e.id+'" '+(emp && emp.approverId===e.id ? 'selected' : '')+'>'+e.name+'</option>'
    ).join('');
  const _isAppr = document.getElementById('empIsApprover'); if(_isAppr) _isAppr.checked = emp ? !!emp.isApprover : false;
  const _isPaper = document.getElementById('empIsPaperTs'); if(_isPaper) _isPaper.checked = emp ? !!emp.isPaperTs : false;
  _empFillPurchasing(emp);
  // Populate role dropdown from permissionRoles
  const _perm = document.getElementById('empPermLevel');
  if (_perm) {
    _perm.innerHTML = '<option value="">— No role assigned —</option>' +
      permissionRoles.map(r => `<option value="${r.id}" ${emp && emp.roleId === r.id ? 'selected' : ''}>${r.name}</option>`).join('');
    if (!emp && _perm.options.length > 1) _perm.selectedIndex = 1; // default to first role for new employees
  }
  document.getElementById('employeeModal').classList.add('open');
  setTimeout(() => document.getElementById('empName').focus(), 80);
}

// ===== PURCHASING (Batch 4) — employee card fields =====
// PR Approver choices: active employees whose role has Approve PRs, never the
// person themselves. A saved approver who has since lost the permission is
// still shown (flagged) so opening the card doesn't silently drop them.
function _empRoleCan(e, cap) {
  const r = (typeof permissionRoles !== 'undefined' ? permissionRoles : []).find(x => x.id === e.roleId);
  return !!(r && r.capabilities && r.capabilities[cap]);
}
function _empFillPurchasing(emp) {
  const cb  = document.getElementById('empCanPurchase');
  const lim = document.getElementById('empPurchaseLimit');
  const sel = document.getElementById('empPurchaseApprover');
  if (!cb || !lim || !sel) return;
  cb.checked = emp ? emp.canPurchase !== false : true;
  lim.value  = emp ? (emp.purchaseLimit || 0) : 0;
  const cur  = emp ? (emp.purchaseApproverId || '') : '';
  const opts = employees
    .filter(e => e.isActive !== false && (!emp || e.id !== emp.id) && _empRoleCan(e, 'approve_purchases'))
    .sort((a, b) => a.name.localeCompare(b.name));
  if (cur && !opts.some(e => e.id === cur)) {
    const kept = employees.find(e => e.id === cur);
    if (kept) opts.push({ ...kept, _noPerm: true });
  }
  sel.innerHTML = '<option value="">— None —</option>' + opts.map(e =>
    `<option value="${e.id}" ${e.id === cur ? 'selected' : ''}>${e.name}${e._noPerm ? ' (no Approve PRs permission)' : ''}</option>`).join('');
  const help = document.getElementById('empPurchaseHelp');
  if (help) help.dataset.none = opts.length ? '' : '1';
  _empPurchasingToggle();
}
function _empPurchasingToggle() {
  const on = !!document.getElementById('empCanPurchase')?.checked;
  const row = document.getElementById('empPurchasingFields');
  if (row) { row.style.opacity = on ? '' : '.45'; row.querySelectorAll('input,select').forEach(x => x.disabled = !on); }
  const help = document.getElementById('empPurchaseHelp');
  if (help) help.textContent = !on
    ? 'Purchase requests are turned off for this person.'
    : help.dataset.none
      ? 'No one has the Approve PRs permission yet — turn it on in Setup → Permissions, then pick an approver here.'
      : 'Requests at or under the limit are approved automatically and get a PO number. Anything over goes to the PR Approver, or straight to that person\'s own PR Approver if it is over their limit too. Only people with the Approve PRs permission are listed.';
}
window._empPurchasingToggle = _empPurchasingToggle;

function closeEmployeeModal() {
  document.getElementById('employeeModal').classList.remove('open');
  editingEmpId = null;
}

function buildEmpColorSwatches() {
  document.getElementById('empColorSwatches').innerHTML = COLORS.map(c => `
    <div class="swatch ${c === empColor ? 'sel' : ''}" style="background:${c}"
      onclick="empColor='${c}';buildEmpColorSwatches();updateEmpPreview()"></div>
  `).join('');
}

function updateEmpPreview() {
  const name = document.getElementById('empName').value.trim();
  const initials = (name ? uniqueInitials(name, editingEmpId) : '') || '?';
  const el = document.getElementById('empAvPreview');
  el.textContent = initials;
  el.style.background = empColor;
}

function getInitials(name) {
  const parts = name.trim().split(' ').filter(Boolean);
  return parts.length >= 2
    ? (parts[0][0] + parts[parts.length-1][0]).toUpperCase()
    : name.slice(0,2).toUpperCase();
}

// Returns an uppercase initials string that no OTHER employee already uses.
// Initials are the assignee/display key across the app, so collisions must be
// avoided. Resolution order:
//   1. first-initial + last-initial          (Ragen McAdoo -> RM)
//   2. first two letters of the FIRST name    (Russ McAdoo -> RU, Robert Miller -> RO)
//   3. first-initial + each later first-name letter (R+S, R+B, ...)
//   4. numeric suffix on the base             (RM2, RM3, ...)
// excludeId = the employee being edited, so they don't clash with themselves.
// Checks against ALL employees (active and inactive), since historical tasks
// can still point at an inactive person's initials.
function uniqueInitials(name, excludeId) {
  const clean = s => (s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const parts = (name || '').trim().split(/\s+/).filter(Boolean);
  const first = parts[0] || '';

  const taken = new Set(
    employees
      .filter(e => e.id !== excludeId)
      .map(e => clean(e.initials))
      .filter(Boolean)
  );

  const cands = [getInitials(name)];                    // 1
  if (first.length >= 2) cands.push(first.slice(0, 2)); // 2
  for (let i = 2; i < first.length; i++) cands.push(first[0] + first[i]); // 3

  for (const c of cands) {
    const v = clean(c);
    if (v && !taken.has(v)) return v;
  }
  const base = clean(getInitials(name)) || clean(first).slice(0, 2) || 'X'; // 4
  for (let n = 2; n < 100; n++) { const v = base + n; if (!taken.has(v)) return v; }
  return base;
}

async function saveEmployee() {
  const _editingId = editingEmpId; // declare FIRST — used below in sick/vac bank fallbacks
  // Capture ALL field values synchronously before any async work
  const _name      = document.getElementById('empName').value.trim();
  const _role      = document.getElementById('empRole').value.trim();
  const _dept      = document.getElementById('empDept').value.trim();
  const _company   = (document.getElementById('empCompany') && document.getElementById('empCompany').value === 'Ballantine') ? 'Ballantine' : 'NU Labs';
  const _email         = document.getElementById('empEmail').value.trim();
  const _personalEmail = document.getElementById('empPersonalEmail') ? document.getElementById('empPersonalEmail').value.trim() : '';
  const _phone     = document.getElementById('empPhone').value.trim();
  const _hireDate  = document.getElementById('empHireDate').value || '';
  // Preserve existing sick_bank from DB if the UI field doesn't exist — never overwrite with 0
  const _sickBankEl = document.getElementById('empSickBank');
  const _sickBank = _sickBankEl ? (parseFloat(_sickBankEl.value) || 0) : ((_editingId ? (employees.find(e=>e.id===_editingId)?.sickBank || 0) : 0));
  // Preserve existing vac_bank from DB if the UI field doesn't exist — never overwrite with 0
  const _vacBankEl = document.getElementById('empVacBank');
  const _vacBank = _vacBankEl ? (parseFloat(_vacBankEl.value) || 0) : ((_editingId ? (employees.find(e=>e.id===_editingId)?.vacBank || 0) : 0));
  const _roleId = document.getElementById('empPermLevel').value || null;
  const _empType   = document.getElementById('empType') ? document.getElementById('empType').value : 'fulltime';
  const _termDate  = document.getElementById('empTermDate') ? document.getElementById('empTermDate').value : '';
  const _isActive  = _termDate ? false : (document.getElementById('empActive') ? document.getElementById('empActive').value !== 'false' : true);
  const _color     = empColor;
  const _canPurchase = document.getElementById('empCanPurchase') ? document.getElementById('empCanPurchase').checked : true;
  const _limitEl     = document.getElementById('empPurchaseLimit');
  const _purchLimit  = _limitEl ? Math.max(0, Math.round((parseFloat(_limitEl.value) || 0) * 100) / 100) : 0;
  const _purchApprover = document.getElementById('empPurchaseApprover') ? (document.getElementById('empPurchaseApprover').value || null) : null;

  if (_editingId && _purchApprover && _purchApprover === _editingId) {
    toast('⚠ Someone cannot be their own PR Approver');
    return;
  }

  if (!_name) {
    const inp = document.getElementById('empName');
    inp.style.borderColor = 'var(--red)'; inp.style.boxShadow = '0 0 0 3px rgba(224,92,92,0.18)';
    inp.focus(); setTimeout(() => { inp.style.borderColor=''; inp.style.boxShadow=''; }, 1800);
    return;
  }

  // Initials are the assignee key — auto-derive and force uniqueness so two
  // people can never collide (e.g. Ragen McAdoo = RM, Russ McAdoo = RU).
  const _baseInitials  = getInitials(_name);
  const _finalInitials = uniqueInitials(_name, _editingId);
  const _adjNote = (_finalInitials && _finalInitials !== _baseInitials)
    ? ` — initials saved as ${_finalInitials} (${_baseInitials} already in use)`
    : '';

  const data = {
    name: _name, initials: _finalInitials,
    role: _role, dept: _dept, company: _company, email: _email, phone: _phone, personalEmail: _personalEmail,
    hireDate: _hireDate, sickBank: _sickBank, vacBank: _vacBank, color: _color,
  };

  const dbPayload = {
    name: data.name, initials: data.initials,
    role: data.role, department: data.dept, company: data.company,
    email: data.email, phone: data.phone, personal_email: _personalEmail||null,
    color: data.color,
    hire_date: data.hireDate || null,
    // sick_bank and vac_bank are managed directly in Supabase — never overwrite from the app
    role_id: _roleId || null,
    employment_type: _empType,
    is_active: _isActive,
    termination_date: _termDate || null,
    approver_id: document.getElementById('empApprover') ? (document.getElementById('empApprover').value || null) : null,
    is_approver: document.getElementById('empIsApprover') ? document.getElementById('empIsApprover').checked : false,
    is_paper_ts: document.getElementById('empIsPaperTs') ? document.getElementById('empIsPaperTs').checked : false,
    can_purchase: _canPurchase,
    purchase_limit: _purchLimit,
    purchase_approver_id: _purchApprover,
  };

  if (_editingId) {
    editingEmpId = _editingId;
    const idx = employees.findIndex(e => e.id === _editingId);
    if (idx > -1) employees[idx] = {...employees[idx], ...data, empType: _empType, roleId: _roleId, terminationDate: _termDate, isActive: _isActive, isPaperTs: document.getElementById('empIsPaperTs')?.checked||false, isApprover: document.getElementById('empIsApprover')?.checked||false, approverId: document.getElementById('empApprover')?.value||null, canPurchase: _canPurchase, purchaseLimit: _purchLimit, purchaseApproverId: _purchApprover};
    if (sb) {
      const { error } = await sb.from('employees').update(dbPayload).eq('id', _editingId);
      if (error) { console.error('saveEmployee update error:', error); toast('⚠ Save error: ' + error.message); return; }
      const { data: fresh } = await sb.from('employees').select('*').eq('id', _editingId).single();
      if (fresh) {
        const idx2 = employees.findIndex(e => e.id === _editingId);
        if (idx2 > -1) employees[idx2] = { ...employees[idx2],
          name: fresh.name, initials: fresh.initials,
          role: fresh.role, dept: fresh.department||'', company: fresh.company||null,
          email: fresh.email||'', phone: fresh.phone||'',
          color: fresh.color, hireDate: fresh.hire_date||'',
          sickBank: parseFloat(fresh.sick_bank)||0,
                  vacBank: parseFloat(fresh.vac_bank)||0,
          permissionLevel: fresh.permission_level||'employee',
          roleId: fresh.role_id||null,
          empType: fresh.employment_type||'fulltime',
          isOwner: !!fresh.is_owner,
          isPaperTs: !!fresh.is_paper_ts,
          isApprover: !!fresh.is_approver,
          approverId: fresh.approver_id||null,
          terminationDate: fresh.termination_date||'',
          personalEmail: fresh.personal_email||'',
          canPurchase: fresh.can_purchase !== false,
          purchaseLimit: parseFloat(fresh.purchase_limit)||0,
          purchaseApproverId: fresh.purchase_approver_id||null,
        };
      }
    }
    toast('Employee updated' + _adjNote);
  } else {
    if (sb) {
      const { data: d, error } = await sb.from('employees').insert(dbPayload).select().single();
      if (error) { console.error('saveEmployee insert error:', error); toast('⚠ Save error: ' + error.message); return; }
      if (d) {
        employees.push({
          id: d.id, name: d.name, initials: d.initials,
          role: d.role, dept: d.department||'', company: d.company||null,
          email: d.email||'', phone: d.phone||'',
          color: d.color, hireDate: d.hire_date||'',
          sickBank: parseFloat(d.sick_bank)||0,
          vacBank: parseFloat(d.vac_bank)||0,
          permissionLevel: d.permission_level||'employee',
          roleId: d.role_id||null,
          empType: d.employment_type||'fulltime',
          isOwner: !!d.is_owner,
          approverId: d.approver_id||null,
          isApprover: !!d.is_approver,
          isPaperTs: !!d.is_paper_ts,
          isActive: d.is_active !== false,
          canPurchase: d.can_purchase !== false,
          purchaseLimit: parseFloat(d.purchase_limit)||0,
          purchaseApproverId: d.purchase_approver_id||null,
        });
      }
    } else {
      employees.push({id: 'emp'+Date.now(), ...data, roleId: _roleId});
    }
    toast(data.name + ' added' + _adjNote);
  }
  closeEmployeeModal();
  renderEmployeesPanel('');
  renderSidebarTeam();
}





// ===== SIDEBAR TEAM AVATARS =====
// ===== SIDEBAR TEAM AVATARS =====
function renderSidebarTeam() {
  // Only show team when logged in
  const teamDiv = document.getElementById('sidebarTeam');
  if (!currentUser) { if (teamDiv) teamDiv.innerHTML = ''; return; }
  const container = document.getElementById('sidebarTeam');
  const label = document.getElementById('teamLabel');
  if (!container) return;
  const activeEmps = employees.filter(e => e.isActive !== false);
  if (label) label.textContent = 'Team · ' + activeEmps.length + ' member' + (activeEmps.length !== 1 ? 's' : '');
  if (activeEmps.length === 0) {
    container.innerHTML = '<div style="padding:6px 8px;font-size:11.5px;color:var(--muted)">No employees yet</div>';
    return;
  }
  container.innerHTML = activeEmps.map(e =>
    `<div class="avatar" style="background:${e.color};color:#fff" title="${e.name}" onclick="openEmployeesPanel(null)">${e.initials}</div>`
  ).join('');
}


function pickField(label, val, key, projId, options) {
  const cur = options.find(o => o.value === val);
  const color = cur ? (cur.color || 'var(--text)') : 'var(--muted)';
  const canEditInfo = (typeof can === 'function' && can('edit_project_info'));
  let valueHtml;
  if (canEditInfo) {
    const opts = options.map(o =>
      '<option value="' + o.value + '" ' + (val === o.value ? 'selected' : '') + ' style="color:' + o.color + '">' + o.label + '</option>'
    ).join('');
    valueHtml = '<select class="yn-select" onchange="setYnField(\'' + projId + '\',\'' + key + '\',this.value)" style="color:' + color + '">' +
      '<option value="">—</option>' + opts + '</select>';
  } else {
    const lbl = cur ? cur.label : '—';
    valueHtml = '<span class="yn-static" style="color:' + color + ';font-size:13px">' + lbl + '</span>';
  }
  return '<div class="info-field" data-key="' + key + '"><div class="info-field-label">' + label + '</div><div class="info-field-value">' + valueHtml + '</div></div>';
}

function ynField(label, val, key, projId) {
  return pickField(label, val, key, projId, [
    {value:'Yes', label:'Yes', color:'var(--green)'},
    {value:'No',  label:'No',  color:'var(--red)'}
  ]);
}

function setYnField(projId, key, val) {
  if (typeof requireInfoEdit === 'function' && !requireInfoEdit()) return;
  if (!projectInfo[projId]) return;
  projectInfo[projId][key] = val;
  if (sb) {
    const colMap = {dcas:'dcas', customerWitness:'customer_witness', tpApproval:'tp_approval', dpas:'dpas', cui:'cui'};
    const col = colMap[key];
    if (col) sb.from('project_info').upsert({project_id: projId, [col]: val||null},{onConflict:'project_id'}).then(({error})=>{ if(error) console.error('yn upsert',error); });
  }
  const sel = event.target;
  const colorMap = {Yes:'var(--green)', No:'var(--red)', CNF:'var(--blue)', Partial:'var(--amber)', 'Not Required':'var(--muted)', DO:'var(--purple)', DX:'var(--amber)'};
  sel.style.color = colorMap[val] || 'var(--muted)';
}

// ===== SUPABASE PATCHES =====
// Patch deleteEmployee
const _origDeleteEmployee = typeof deleteEmployee !== "undefined" ? deleteEmployee : ()=>{};
window.deleteEmployee = async function(id) {
  if (!confirm('Remove this employee?')) return;
  await dbDelete('employees', id);
  employees = employees.filter(e => e.id !== id);
  renderEmployeesPanel('');
  renderSidebarTeam();
  toast('Employee removed');
};



// ===== TIME OFF YEAR CALENDAR =====
// One row per month across the employee's anniversary year, one cell per day.
// Taken days come from the same timesheet overhead entries (tsData oh_ keys)
// as the Weekly Hours table, so they always agree with its YTD totals.
// Approved / pending vacation requests not yet on a timesheet are drawn as
// outlined cells. Totals live in the Time Off block and Weekly Hours table.
// Calendar layout: 'date' = day 1–31 in fixed columns; 'weekday' = each month
// starts under its weekday so weekends line up as columns. Remembered per browser.
function _toCalLayout() {
  // Default is By weekday; 'date' only if someone picked it.
  try { return localStorage.getItem('nuws.toCalLayout') === 'date' ? 'date' : 'weekday'; } catch (e) { return 'weekday'; }
}
window._setToCalLayout = function(mode) {
  try { localStorage.setItem('nuws.toCalLayout', mode); } catch (e) {}
  if (window._toCalLastArgs) renderTimeOffYearGrid(...window._toCalLastArgs);
};

async function renderTimeOffYearGrid(empId, range, info, opts) {
  window._toCalLastArgs = [empId, range, info, opts];
  const partTime = !!(opts && opts.partTime);
  const host = document.getElementById('toYearGrid-' + empId);
  if (!host || !range) return;
  const ymd = d => d.getFullYear() + '-' + String(d.getMonth()+1).padStart(2,'0') + '-' + String(d.getDate()).padStart(2,'0');
  const start = new Date(range.start); start.setHours(0,0,0,0);
  const end = new Date(range.end); end.setHours(0,0,0,0);   // exclusive
  const todayStr = ymd(new Date());

  // Logged time off per day from timesheets: { 'YYYY-MM-DD': { V, S, H, P } }
  const CATS = {
    V: ['Vacation Time'],
    S: ['Sick', 'Sick Time', '⬡ Sick Time'],
    H: ['Holiday', 'Snow Day'],
    P: ['Personal Time'],
  };
  const logged = {};
  Object.keys(typeof tsData !== 'undefined' ? tsData : {}).forEach(key => {
    if (!key.startsWith('oh_' + empId + '|')) return;
    const weekKey = key.split('|')[1];
    if (!weekKey) return;
    const weekDate = new Date(weekKey + 'T00:00:00');
    const oh = tsData[key] || {};
    Object.entries(CATS).forEach(([code, names]) => {
      names.forEach(cat => {
        Object.entries(oh[cat] || {}).forEach(([di, hrs]) => {
          const h = parseFloat(hrs) || 0;
          if (h <= 0) return;
          const d = new Date(weekDate); d.setDate(weekDate.getDate() + parseInt(di));
          if (d < start || d >= end) return;
          const k = ymd(d);
          logged[k] = logged[k] || {};
          logged[k][code] = (logged[k][code] || 0) + h;
        });
      });
    });
  });

  // Company holidays in range (approved schedule)
  const holidays = {};
  for (let y = start.getFullYear(); y <= end.getFullYear(); y++) {
    (getHolidays(y) || []).forEach(h => { holidays[h.date] = h.name; });
  }

  // Vacation requests: approved = planned, pending/hr_review = pending
  const reqDays = {};
  const reqHalf = {}; // day -> 'am' | 'pm' when the request is a half day
  if (sb) {
    try {
      const { data } = await sb.from('vacation_requests')
        .select('*')
        .eq('employee_id', empId)
        .in('status', ['approved', 'pending', 'hr_review'])
        .lte('start_date', ymd(new Date(end.getTime() - 86400000)))
        .gte('end_date', ymd(start));
      (data || []).forEach(r => {
        const d = new Date(r.start_date + 'T00:00:00');
        const e = new Date(r.end_date + 'T00:00:00');
        while (d <= e) {
          const k = ymd(d);
          if (r.status === 'approved' || !reqDays[k]) {
            reqDays[k] = r.status === 'approved' ? 'planned' : 'pending';
            reqHalf[k] = r.half_day || null;
          }
          d.setDate(d.getDate() + 1);
        }
      });
    } catch (e) { console.warn('[time off grid] request load failed', e); }
  }
  if (!document.getElementById('toYearGrid-' + empId)) return; // navigated away

  // Sick policy (per Russ/Linda, Dec 2026): the sick bank (carryover + drops)
  // covers sick days, but no more than SICK_USE_CAP hours of sick can be used
  // in one anniversary year. Anything past that comes out of vacation. The
  // bank itself is uncapped and keeps growing.
  const SICK_USE_CAP = 48;
  const VAC_CARRY_CAP = 120; // handbook 7.9: up to three weeks carries to the next anniversary year
  const sickSplit = {};
  let yearUsed = 0, yearOver = 0;
  if (info) {
    // Past years: that year's opening bank isn't stored, so only the 48h cap applies.
    const bankAsOf = dt => info.pastYear ? Infinity
      : info.sickOpening + info.sickDrops.filter(d => d.date <= dt).reduce((a, d) => a + d.amt, 0);
    (info.sickEntries || []).forEach(e => {
      const avail = Math.max(0, bankAsOf(new Date(e.date + 'T00:00:00')) - yearUsed);
      const capLeft = Math.max(0, SICK_USE_CAP - yearUsed);
      const fromSick = Math.min(e.hrs, capLeft, avail);
      const over = e.hrs - fromSick;
      const why = over > 0 && capLeft <= avail ? 'cap' : 'bank';
      yearUsed += fromSick; yearOver += over;
      sickSplit[e.date] = { ...e, bankHrs: fromSick, overageHrs: over, why };
    });
  }
  const dropsByDay = {};
  if (info) {
    info.vacDrops.forEach(d => { const k = ymd(d.date); (dropsByDay[k] = dropsByDay[k] || []).push({ t: 'Vacation', amt: d.amt, received: d.received }); });
    info.sickDrops.forEach(d => { const k = ymd(d.date); (dropsByDay[k] = dropsByDay[k] || []).push({ t: 'Sick', amt: d.amt, received: d.received }); });
  }
  const OVER = '#d04040';
  const WEEKEND = 'var(--border)';

  const COLOR = { V: '#3a7fd4', S: '#c07a1a', H: '#2e9e62', P: '#7c5cbf' };
  const LABEL = { V: 'Vacation', S: 'Sick', H: 'Holiday', P: 'Personal' };
  const MONTHS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
  const DOW = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
  const cellBase = 'height:22px;border-radius:3px;display:flex;align-items:center;justify-content:center;font-size:10px;font-weight:700;box-sizing:border-box;';
  const aligned = _toCalLayout() === 'weekday';
  const SLOTS = aligned ? 37 : 31;   // 37 = a month starting Saturday with 31 days
  const cols = `grid-template-columns:40px repeat(${SLOTS},minmax(${aligned ? 14 : 16}px,1fr));`;
  const DOW1 = ['S','M','T','W','T','F','S'];

  let rowsHtml = `<div style="display:grid;${cols}gap:2px;margin-bottom:3px">
    <div></div>${Array.from({length: SLOTS}, (_, i) => aligned
      ? `<div style="text-align:center;font-size:9px;${i % 7 === 0 || i % 7 === 6 ? 'font-weight:700;color:var(--text)' : 'color:var(--muted)'}">${DOW1[i % 7]}</div>`
      : `<div style="text-align:center;font-size:9px;color:var(--muted)">${i+1}</div>`).join('')}
  </div>`;

  const lastDay = new Date(end.getTime() - 86400000);
  let m = new Date(start.getFullYear(), start.getMonth(), 1);
  while (m <= lastDay) {
    const y = m.getFullYear(), mo = m.getMonth();
    const dim = new Date(y, mo + 1, 0).getDate();
    let cells = '';
    const firstDow = new Date(y, mo, 1).getDay();
    for (let c = 0; c < SLOTS; c++) {
      const day = aligned ? c - firstDow + 1 : c + 1;
      if (day < 1 || day > dim) { cells += '<div></div>'; continue; }
      const d = new Date(y, mo, day);
      const k = ymd(d);
      if (d < start || d >= end) { cells += '<div></div>'; continue; }
      const dow = d.getDay();
      const weekend = dow === 0 || dow === 6;
      const lg = logged[k];
      let style = cellBase + 'background:' + (weekend ? WEEKEND : 'var(--surface2)') + ';border:1px solid transparent;';
      let txt = '';
      let tip = DOW[dow] + ' ' + MONTHS[mo] + ' ' + day + ', ' + y;
      if (lg) {
        // Biggest category for the day wins the cell; tooltip lists all.
        const code = Object.keys(lg).sort((a, b) => lg[b] - lg[a])[0];
        const hrs = lg[code];
        let c = COLOR[code];
        const sp = code === 'S' ? sickSplit[k] : null;
        let bg;
        if (sp && sp.overageHrs > 0 && sp.bankHrs > 0) {
          // Part from the sick bank, part spilled to vacation
          const bankPct = Math.round(sp.bankHrs / (sp.bankHrs + sp.overageHrs) * 100);
          bg = `linear-gradient(to right, ${COLOR.S} ${bankPct}%, ${OVER} ${bankPct}%)`;
          c = OVER;
        } else if (sp && sp.overageHrs > 0) {
          c = OVER;
        }
        if (!bg) bg = hrs >= 6 ? c : `linear-gradient(to top, ${c} 50%, ${weekend ? WEEKEND : 'var(--surface2)'} 50%)`;
        style = cellBase + `background:${bg};color:#fff;border:1px solid ${c};`;
        txt = code;
        tip += ' — ' + Object.entries(lg).map(([c2, h]) => LABEL[c2] + ' ' + (+h.toFixed(2)) + 'h').join(', ');
        if (sp) {
          const why = sp.why === 'cap' ? 'over the 48h yearly limit' : 'sick bank empty';
          tip += sp.overageHrs > 0
            ? (sp.bankHrs > 0 ? ` (${+sp.bankHrs.toFixed(2)}h from sick bank, ${+sp.overageHrs.toFixed(2)}h ${why} — taken from vacation)` : ` (${why} — taken from vacation)`)
            : ' (sick bank)';
        }
      } else if (holidays[k] && !weekend && !partTime) {
        // Part-timers don't get paid holidays, so don't mark them on their calendar
        style = cellBase + `background:rgba(46,158,98,0.15);color:#2e9e62;border:1px solid rgba(46,158,98,0.35);`;
        txt = 'H';
        tip += ' — ' + holidays[k];
      } else if (reqDays[k] && !weekend) {
        const planned = reqDays[k] === 'planned';
        style = cellBase + `background:transparent;color:#3a7fd4;border:1.5px ${planned ? 'solid' : 'dashed'} ${planned ? '#3a7fd4' : 'rgba(58,127,212,0.55)'};`;
        const half = VAC_HALF[reqHalf[k]];
        txt = planned ? (half ? '½' : 'V') : '';
        tip += ' — Vacation ' + (half ? '(½ day, ' + half.label + ') ' : '') + (planned ? 'approved' : 'requested, waiting on approval');
      }
      const drops = dropsByDay[k];
      let dropBadge = '';
      if (drops) {
        const dropTxt = drops.map(x => (x.received ? '' : 'Upcoming: ') + '+' + (+x.amt.toFixed(2)) + 'h ' + x.t.toLowerCase() + ' drop').join(', ');
        if (!lg && !(holidays[k] && !weekend)) {
          const sick = drops.some(x => x.t === 'Sick');
          const dc = sick ? COLOR.S : COLOR.V;
          style = cellBase + `background:${drops.every(x => x.received) ? 'rgba(46,158,98,0.15)' : 'transparent'};color:${dc};border:1.5px ${drops.every(x => x.received) ? 'solid' : 'dashed'} #2e9e62;font-size:9px;`;
          txt = '+' + Math.round(drops.reduce((a, x) => a + x.amt, 0));
        } else {
          // Day already shows something (holiday, sick…): add the drop as a
          // small green badge in the corner so neither one hides the other.
          const amt = Math.round(drops.reduce((a, x) => a + x.amt, 0));
          const recv = drops.every(x => x.received);
          dropBadge = `<span style="position:absolute;top:-6px;right:-6px;font-size:8px;font-weight:700;line-height:1;padding:1px 2px;border-radius:3px;background:${recv ? '#2e9e62' : 'var(--surface)'};color:${recv ? '#fff' : '#2e9e62'};border:1px ${recv ? 'solid' : 'dashed'} #2e9e62;z-index:1">+${amt}</span>`;
        }
        tip += ' — ' + dropTxt;
      }
      if (k === todayStr) style += 'box-shadow:0 0 0 2px #39ff14, 0 0 6px 1px rgba(57,255,20,0.7);';
      // Weekday layout: date numbers aren't in fixed columns, so show them —
      // faint in empty days, tiny in the corner of days that carry a letter.
      const dayNum = !aligned ? '' : txt
        ? `<span style="position:absolute;top:1px;left:2px;font-size:7px;font-weight:400;line-height:1;opacity:.85">${day}</span>`
        : `<span style="font-size:9px;font-weight:400;color:var(--muted)">${day}</span>`;
      cells += `<div title="${tip.replace(/"/g, '&quot;')}" style="${style}position:relative;">${txt}${aligned && !txt ? dayNum : ''}${aligned && txt ? dayNum : ''}${dropBadge}</div>`;
    }
    rowsHtml += `<div style="display:grid;${cols}gap:2px;margin-bottom:2px;align-items:center">
      <div style="font-size:11px;font-weight:600;color:var(--muted)">${MONTHS[mo]}${mo === 0 || m.getTime() === new Date(start.getFullYear(), start.getMonth(), 1).getTime() ? ' <span style="font-weight:400;font-size:9px">' + String(y).slice(2) + '</span>' : ''}</div>
      ${cells}
    </div>`;
    m = new Date(y, mo + 1, 1);
  }

  const sw = (bg, border, label) => `<span style="display:inline-flex;align-items:center;gap:5px;margin-right:14px"><span style="width:12px;height:12px;border-radius:3px;display:inline-block;box-sizing:border-box;background:${bg};border:${border}"></span>${label}</span>`;
  const fmtR = d => d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

  // ── Headline numbers (the ledger below has the detail) ──
  let barsHtml = '';
  if (info) {
    const h = n => (+n.toFixed(1)) + 'h';
    const vacSoFar = info.vacOpening + info.vacAccrued;
    const vacUpcoming = info.vacDrops.filter(d => !d.received);
    const vacUpAmt = vacUpcoming.reduce((a, d) => a + d.amt, 0);
    const vacLeft = vacSoFar - info.vacUsed - yearOver;
    const sickLeft = Math.max(0, SICK_USE_CAP - yearUsed);
    const sickBank = info.sickOpening + info.sickDrops.filter(d => d.received).reduce((a, d) => a + d.amt, 0) - yearUsed;
    const tile = (label, big, bigColor, sub) => `
      <div style="flex:1;min-width:200px;background:var(--surface2);border-radius:8px;padding:10px 14px">
        <div style="font-size:10px;font-weight:700;letter-spacing:.6px;text-transform:uppercase;color:var(--muted)">${label}</div>
        <div style="font-size:20px;font-weight:700;color:${bigColor};margin-top:2px">${big}</div>
        <div style="font-size:11px;color:var(--muted);margin-top:2px">${sub}</div>
      </div>`;
    const vacTile = info.pastYear
      ? tile('Vacation this year', h(info.vacUsed + yearOver) + ' used', 'var(--text)',
          h(info.vacAccrued) + ' allotted' + (yearOver > 0 ? ` · includes <b style="color:${OVER}">${h(yearOver)}</b> of sick not covered by the sick bank` : ''))
      : tile('Vacation balance', h(vacLeft), vacLeft < 0 ? OVER : COLOR.V,
          (vacUpAmt > 0 ? '+' + h(vacUpAmt) + ' still to come this year' : 'All drops received') +
          (yearOver > 0 ? ` · <b style="color:${OVER}">${h(yearOver)}</b> of sick taken from it` : ''));
    const sickTile = tile('Sick used this year', h(yearUsed) + ' <span style="font-size:13px;color:var(--muted);font-weight:600">of ' + SICK_USE_CAP + 'h</span>',
      yearOver > 0 ? OVER : COLOR.S,
      (yearOver > 0 ? `<b style="color:${OVER}">+${h(yearOver)} not covered → from vacation</b>` : h(sickLeft) + ' left this year') +
      (info.pastYear ? '' : ' · sick bank ' + h(sickBank)));
    let warn = '';
    if (!info.pastYear) {
      const projected = vacLeft + vacUpAmt;   // balance at the anniversary if nothing more is used
      if (projected > VAC_CARRY_CAP) {
        const annivStr = end.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
        warn = `<div style="margin-top:8px;padding:6px 10px;border-radius:6px;background:rgba(232,162,52,0.10);border:1px solid rgba(232,162,52,0.35);font-size:11px;color:var(--amber)">
          ⚠ On track for ${h(projected)} at the anniversary. Only ${VAC_CARRY_CAP}h carries over — <b>${h(projected - VAC_CARRY_CAP)}</b> must be used by ${annivStr} or it's lost.</div>`;
      }
    }
    barsHtml = `<div style="display:flex;gap:10px;flex-wrap:wrap">${vacTile}${sickTile}</div>${warn}<div style="height:16px"></div>`;
  }

  // Year arrows live here now (the old Time Off block is reduced to holidays)
  const offset = (opts && opts.annivOffset) || 0;
  const nav = info ? `
      <div style="display:flex;align-items:center;gap:6px;margin-left:auto">
        <button onclick="showEmpProfile('${empId}', ${offset - 1})" style="background:var(--surface2);border:1px solid var(--border);border-radius:5px;padding:3px 8px;cursor:pointer;font-size:12px;color:var(--muted)">◀</button>
        <div style="font-size:12px;font-weight:600;color:var(--text);min-width:190px;text-align:center">${fmtR(start)} – ${fmtR(lastDay)}${offset === 0 ? '<span style="font-size:10px;color:var(--green);margin-left:6px">Current</span>' : ''}</div>
        <button onclick="showEmpProfile('${empId}', ${offset + 1})" ${offset >= 0 ? 'disabled' : ''} style="background:var(--surface2);border:1px solid var(--border);border-radius:5px;padding:3px 8px;font-size:12px;color:var(--muted);${offset >= 0 ? 'opacity:.4;cursor:default' : 'cursor:pointer'}">▶</button>
      </div>`
    : `<div style="font-size:11px;color:var(--muted);margin-left:auto">${fmtR(start)} – ${fmtR(lastDay)}</div>`;

  host.innerHTML = `
  <div style="background:var(--surface);border:1px solid var(--border);border-radius:12px;padding:20px;margin-bottom:20px">
    <div style="display:flex;align-items:center;gap:10px;margin-bottom:14px">
      <div style="font-size:13px;font-weight:700;color:var(--text)">📅 Time Off</div>
      <div style="display:inline-flex;border:1px solid var(--border);border-radius:6px;overflow:hidden;font-size:11px">
        <button onclick="_setToCalLayout('date')" style="border:none;padding:3px 9px;cursor:pointer;background:${aligned ? 'var(--surface)' : 'var(--surface2)'};color:${aligned ? 'var(--muted)' : 'var(--text)'};font-weight:${aligned ? 400 : 700}">By date</button>
        <button onclick="_setToCalLayout('weekday')" style="border:none;border-left:1px solid var(--border);padding:3px 9px;cursor:pointer;background:${aligned ? 'var(--surface2)' : 'var(--surface)'};color:${aligned ? 'var(--text)' : 'var(--muted)'};font-weight:${aligned ? 700 : 400}">By weekday</button>
      </div>
      ${nav}
    </div>
    ${barsHtml}
    <div style="overflow-x:auto"><div style="min-width:640px">${rowsHtml}</div></div>
    <div style="font-size:11px;color:var(--muted);margin-top:12px;line-height:2">
      ${sw(COLOR.V, '1px solid ' + COLOR.V, 'Vacation')}
      ${sw(COLOR.S, '1px solid ' + COLOR.S, 'Sick')}
      ${info ? sw(OVER, '1px solid ' + OVER, 'Sick not covered (bank empty or over 48h) — from vacation') : ''}
      ${info ? sw('rgba(46,158,98,0.15)', '1.5px solid #2e9e62', 'Accrual drop') : ''}
      ${sw(COLOR.P, '1px solid ' + COLOR.P, 'Personal')}
      ${sw(COLOR.H, '1px solid ' + COLOR.H, 'Holiday taken')}
      ${partTime ? '' : sw('rgba(46,158,98,0.15)', '1px solid rgba(46,158,98,0.35)', 'Company holiday')}
      ${sw('linear-gradient(to top,#3a7fd4 50%,var(--surface2) 50%)', '1px solid #3a7fd4', 'Partial day')}
      ${sw('transparent', '1.5px solid #3a7fd4', 'Approved, not taken yet')}
      ${sw('transparent', '1.5px dashed rgba(58,127,212,0.55)', 'Requested')}
      ${sw(WEEKEND, '1px solid transparent', 'Weekend')}
      ${sw('var(--surface2)', '2px solid #39ff14', 'Today')}
      <span style="margin-left:4px">Hover a day for details.</span>
    </div>
  </div>
  ${info ? _buildTimeOffLedger(empId, start, end, info, sickSplit) : ''}
  ${partTime ? _buildPartTimeLedger(empId, start, end, opts.ptSickOpening) : ''}`;
}

// ===== PART-TIME LEDGER =====
// Matches Linda's part-time sheets: calendar year, no vacation. Sick accrues
// 1h for every 30h worked (project hours + non-PTO overhead), counted on the
// running total so a week that crosses a 30h boundary earns the hour, up to
// 40h of new accrual per year (NJ Earned Sick Leave; same rule as
// getPartTimeSickAccrued and the rollover function). Usage over 40h in a year
// is flagged. `opening` is the sick bank at Jan 1 — null for past years, which
// aren't stored, so balances are hidden there.
function _buildPartTimeLedger(empId, start, end, opening) {
  const PT_SICK_CAP = 40;
  const ymd = d => d.getFullYear() + '-' + String(d.getMonth()+1).padStart(2,'0') + '-' + String(d.getDate()).padStart(2,'0');
  const fmt = n => (n == null || Math.abs(n) < 0.005) ? '' : (+n.toFixed(2)).toString();
  const fmtBal = n => (+n.toFixed(2)).toString();
  const sunday = d => { const x = new Date(d); x.setDate(x.getDate() - x.getDay()); x.setHours(0,0,0,0); return x; };
  const todayWk = ymd(sunday(new Date()));
  const showBal = opening != null;
  const NON_WORK = ['Vacation Time', 'Sick', 'Sick Time', 'Holiday', 'Snow Day', 'Personal Time'];

  let cumWorked = 0, accruedSoFar = 0, usedSoFar = 0, bal = opening || 0;
  const tot = { worked: 0, paid: 0, hol: 0, acc: 0, used: 0 };
  const rows = [];
  for (let w = sunday(start); w < end; w.setDate(w.getDate() + 7)) {
    const wk = ymd(w);
    const wEnd = new Date(w); wEnd.setDate(w.getDate() + 6);
    const inRange = d => d >= start && d < end;
    let worked = 0, hol = 0, sick = 0, other = 0;
    (tsData[empId + '|' + wk] || []).forEach(r => {
      Object.entries((r && r.hours) || {}).forEach(([di, h]) => {
        const d = new Date(w); d.setDate(w.getDate() + parseInt(di));
        if (inRange(d)) worked += parseFloat(h) || 0;
      });
    });
    Object.entries(tsData['oh_' + empId + '|' + wk] || {}).forEach(([cat, dayMap]) => {
      const nc = String(cat).replace(/^\d+-/, '').replace(/^⬡\s*/, '').trim();
      Object.entries(dayMap || {}).forEach(([di, h]) => {
        const d = new Date(w); d.setDate(w.getDate() + parseInt(di));
        if (!inRange(d)) return;
        const hrs = parseFloat(h) || 0;
        if (nc === 'Holiday' || nc === 'Snow Day') hol += hrs;
        else if (nc === 'Sick' || nc === 'Sick Time') sick += hrs;
        else if (NON_WORK.includes(nc)) other += hrs;
        else worked += hrs;
      });
    });
    const before = Math.min(PT_SICK_CAP, Math.floor(cumWorked / 30));
    cumWorked += worked;
    const after = Math.min(PT_SICK_CAP, Math.floor(cumWorked / 30));
    const acc = after - before;
    accruedSoFar += acc;
    const overCap = Math.max(0, (usedSoFar + sick) - PT_SICK_CAP) - Math.max(0, usedSoFar - PT_SICK_CAP);
    usedSoFar += sick;
    bal += acc - sick;
    tot.worked += worked; tot.paid += worked + hol + sick + other; tot.hol += hol; tot.acc += acc; tot.used += sick;
    rows.push({ wk, wEnd: new Date(wEnd), worked, paid: worked + hol + sick + other, hol, acc, sick, overCap, bal,
      future: wk > todayWk, current: wk === todayWk });
  }

  const th = (t, extra) => `<th style="padding:5px 8px;font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:.5px;color:var(--muted);text-align:right;white-space:nowrap;border-bottom:1px solid var(--border);${extra || ''}">${t}</th>`;
  const td = (v, extra) => `<td style="padding:4px 8px;text-align:right;font-family:'JetBrains Mono',monospace;font-size:11.5px;white-space:nowrap;${extra || ''}">${v}</td>`;
  const sepL = 'border-left:1px solid var(--border);';
  const SBG = 'rgba(192,122,26,0.07)';
  const fmtWk = d => d.toLocaleDateString('en-US', { month: '2-digit', day: '2-digit', year: '2-digit' });

  const body = rows.map(r => `<tr style="${r.current ? 'background:rgba(57,255,20,0.10);' : (r.future ? 'opacity:.6;' : '')}border-bottom:1px solid var(--surface2)">
      ${td(fmtWk(r.wEnd), 'text-align:left;color:var(--text)')}
      ${td(r.future ? '' : fmt(r.worked))}
      ${td(r.future ? '' : fmt(r.paid))}
      ${td(fmt(r.hol))}
      ${td(r.acc ? `<span style="color:#2e9e62;font-weight:700">+${fmt(r.acc)}</span>` : '', sepL + 'background:' + SBG)}
      ${td(r.overCap > 0 ? `<span title="${fmt(r.overCap)}h past the ${PT_SICK_CAP}h yearly limit" style="color:#d04040;font-weight:700">${fmt(r.sick)} ⚑</span>` : fmt(r.sick), 'background:' + SBG)}
      ${showBal ? td(r.future ? '' : fmtBal(r.bal), 'background:' + SBG + ';font-weight:700') : ''}
    </tr>`).join('');

  const open = showBal ? `<tr style="background:var(--surface2)">
      ${td('Previous year total', 'text-align:left;font-family:inherit;font-weight:700;color:var(--muted)')}
      ${td('')}${td('')}${td('')}${td('', sepL)}${td('')}${td(fmtBal(opening), 'font-weight:700')}
    </tr>` : '';
  const totals = `<tr style="border-top:2px solid var(--border);background:var(--surface2)">
      ${td('Total', 'text-align:left;font-family:inherit;font-weight:700')}
      ${td(fmtBal(tot.worked), 'font-weight:700')}${td(fmtBal(tot.paid), 'font-weight:700')}${td(fmt(tot.hol), 'font-weight:700')}
      ${td(fmt(tot.acc), sepL + 'font-weight:700')}${td(fmt(tot.used), 'font-weight:700')}${showBal ? td('') : ''}
    </tr>`;

  return `
  <div style="background:var(--surface);border:1px solid var(--border);border-radius:12px;padding:20px;margin-bottom:20px">
    <div style="display:flex;align-items:baseline;gap:10px;margin-bottom:12px">
      <div style="font-size:13px;font-weight:700;color:var(--text)">📒 Accrued Hours Ledger — Part Time</div>
      <div style="font-size:11px;color:var(--muted);margin-left:auto">Calendar year · sick accrues 1h per 30h worked, up to ${PT_SICK_CAP}h a year${showBal ? '' : ' · past year: opening balance isn\'t stored'}</div>
    </div>
    <div style="overflow:auto;max-height:520px;border:1px solid var(--border);border-radius:8px">
      <table style="border-collapse:collapse;width:100%">
        <thead style="position:sticky;top:0;background:var(--surface);z-index:1">
          <tr>
            ${th('', 'border-bottom:none')}${th('Hours', 'border-bottom:none')}${th('Hours', 'border-bottom:none')}${th('', 'border-bottom:none')}
            <th colspan="${showBal ? 3 : 2}" style="padding:5px 8px;font-size:10px;font-weight:700;text-transform:uppercase;color:#c07a1a;text-align:center;${sepL}background:${SBG}">Sick</th>
          </tr>
          <tr>
            ${th('Week ending', 'text-align:left')}${th('Worked')}${th('Paid')}${th('Holiday')}
            ${th('Accrued', sepL + 'background:' + SBG)}${th('Used', 'background:' + SBG)}${showBal ? th('Balance', 'background:' + SBG) : ''}
          </tr>
        </thead>
        <tbody>${open}${body}${totals}</tbody>
      </table>
    </div>
    <div style="font-size:10px;color:var(--muted);margin-top:8px">${tot.acc >= PT_SICK_CAP ? `Reached the ${PT_SICK_CAP}h accrual limit for the year · ` : ''}⚑ = sick past the ${PT_SICK_CAP}h yearly limit · green row = this week · faded rows = future weeks</div>
  </div>`;
}

// ===== TIME OFF LEDGER =====
// Mirrors Linda's paper/Excel accrued-hours ledger: one row per Sun–Sat week
// of the anniversary year with hours worked/paid/holiday, vacation and sick
// accrued/used, and running balances. Same data as the calendar above (tsData
// overhead + project rows; drops and the sick split come from the calendar).
// Sick hours past the 48h yearly limit are shown as vacation used, flagged,
// the way Linda records them. Future weeks carry the scheduled drops forward.
function _buildTimeOffLedger(empId, start, end, info, sickSplit) {
  const ymd = d => d.getFullYear() + '-' + String(d.getMonth()+1).padStart(2,'0') + '-' + String(d.getDate()).padStart(2,'0');
  const fmt = n => (n == null || Math.abs(n) < 0.005) ? '' : (+n.toFixed(2)).toString();
  const fmtBal = n => (+n.toFixed(2)).toString();
  const sunday = d => { const x = new Date(d); x.setDate(x.getDate() - x.getDay()); x.setHours(0,0,0,0); return x; };
  const todayWk = ymd(sunday(new Date()));
  // Past years: the opening balance isn't stored. Last year is the exception —
  // its ending balance is this year's opening, so balances are worked back.
  const backCalc = info.pastYear && info.endVac != null;
  const showBal = !info.pastYear || backCalc;
  const WORK_SKIP = ['Vacation Time', 'Sick', 'Sick Time', 'Holiday', 'Snow Day', 'Personal Time'];

  let vacBal = info.vacOpening, sickBal = info.sickOpening;
  const tot = { worked: 0, paid: 0, hol: 0, vacAcc: 0, vacUsed: 0, sickAcc: 0, sickUsed: 0 };
  const rows = [];
  for (let w = sunday(start); w < end; w.setDate(w.getDate() + 7)) {
    const wk = ymd(w);
    const wEnd = new Date(w); wEnd.setDate(w.getDate() + 6);
    const inRange = d => d >= start && d < end && d >= w && d <= wEnd;

    // Hours from the timesheet, counting only days inside the anniversary year
    let worked = 0, hol = 0, vacLogged = 0, personal = 0;
    (tsData[empId + '|' + wk] || []).forEach(r => {
      Object.entries((r && r.hours) || {}).forEach(([di, h]) => {
        const d = new Date(w); d.setDate(w.getDate() + parseInt(di));
        if (inRange(d)) worked += parseFloat(h) || 0;
      });
    });
    Object.entries(tsData['oh_' + empId + '|' + wk] || {}).forEach(([cat, dayMap]) => {
      const nc = String(cat).replace(/^\d+-/, '').replace(/^⬡\s*/, '').trim();
      Object.entries(dayMap || {}).forEach(([di, h]) => {
        const d = new Date(w); d.setDate(w.getDate() + parseInt(di));
        if (!inRange(d)) return;
        const hrs = parseFloat(h) || 0;
        if (nc === 'Holiday' || nc === 'Snow Day') hol += hrs;
        else if (nc === 'Vacation Time') vacLogged += hrs;
        else if (nc === 'Personal Time') personal += hrs;
        else if (!WORK_SKIP.includes(nc)) worked += hrs;
      });
    });
    // Sick split for days in this week (from the calendar's walk)
    let sickUsed = 0, sickOver = 0;
    for (let i = 0; i < 7; i++) {
      const d = new Date(w); d.setDate(w.getDate() + i);
      if (!inRange(d)) continue;
      const sp = sickSplit[ymd(d)];
      if (sp) { sickUsed += sp.bankHrs; sickOver += sp.overageHrs; }
    }
    // A drop dated ON the anniversary (the 4th quarter's) belongs to the year
    // that is closing — Linda books it in the last week of the year, and the
    // rollover counts it there before the 120h cap. Put it in the final row.
    const nextWeek = new Date(w); nextWeek.setDate(w.getDate() + 7);
    const isLastRow = nextWeek >= end;
    const dropHere = x => inRange(x.date) || (isLastRow && x.date.getTime() === end.getTime());
    const vacAcc = info.vacDrops.filter(dropHere).reduce((a, x) => a + x.amt, 0);
    const sickAcc = info.sickDrops.filter(dropHere).reduce((a, x) => a + x.amt, 0);
    const vacUsed = vacLogged + sickOver;
    const paid = worked + hol + vacLogged + sickUsed + sickOver + personal;
    vacBal += vacAcc - vacUsed;
    sickBal += sickAcc - sickUsed;
    tot.worked += worked; tot.paid += paid; tot.hol += hol;
    tot.vacAcc += vacAcc; tot.vacUsed += vacUsed; tot.sickAcc += sickAcc; tot.sickUsed += sickUsed;
    rows.push({ wk, wEnd: new Date(wEnd), worked, paid, hol, vacAcc, vacUsed, sickOver, vacBal, sickAcc, sickUsed, sickBal,
      future: wk > todayWk, current: wk === todayWk });
  }

  // Last year: shift the running balances so the year ends on this year's opening.
  let openVac = info.vacOpening, openSick = info.sickOpening;
  let capNote = '';
  if (backCalc && rows.length) {
    const last = rows[rows.length - 1];
    const shiftV = info.endVac - last.vacBal, shiftS = info.endSick - last.sickBal;
    rows.forEach(r => { r.vacBal += shiftV; r.sickBal += shiftS; });
    openVac += shiftV; openSick += shiftS;
    if (info.endVac >= VAC_CARRYOVER_CAP) capNote = ' If the 120h cap trimmed the carryover, the opening shown is lower than the real one.';
  }
  const th = (t, extra) => `<th style="padding:5px 8px;font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:.5px;color:var(--muted);text-align:right;white-space:nowrap;border-bottom:1px solid var(--border);${extra || ''}">${t}</th>`;
  const td = (v, extra) => `<td style="padding:4px 8px;text-align:right;font-family:'JetBrains Mono',monospace;font-size:11.5px;white-space:nowrap;${extra || ''}">${v}</td>`;
  const sepL = 'border-left:1px solid var(--border);';
  const VBG = 'rgba(58,127,212,0.06)', SBG = 'rgba(192,122,26,0.07)';
  const fmtWk = d => d.toLocaleDateString('en-US', { month: '2-digit', day: '2-digit', year: '2-digit' });

  const body = rows.map(r => {
    const rowBg = r.current ? 'background:rgba(57,255,20,0.10);' : (r.future ? 'opacity:.6;' : '');
    const drop = (v, c) => v ? `<span style="color:${c};font-weight:700">+${fmt(v)}</span>` : '';
    const vacUsedCell = r.sickOver > 0
      ? `<span title="${fmt(r.sickOver)}h of this is sick not covered by the sick bank (bank empty or over the 48h yearly limit), charged to vacation" style="color:#d04040;font-weight:700">${fmt(r.vacUsed)} ⚑</span>`
      : fmt(r.vacUsed);
    return `<tr style="${rowBg}border-bottom:1px solid var(--surface2)">
      ${td(fmtWk(r.wEnd), 'text-align:left;color:var(--text)')}
      ${td(r.future ? '' : fmt(r.worked))}
      ${td(r.future ? '' : fmt(r.paid))}
      ${td(fmt(r.hol))}
      ${td(drop(r.vacAcc, '#2e9e62'), sepL + 'background:' + VBG)}
      ${td(vacUsedCell, 'background:' + VBG)}
      ${showBal ? td(fmtBal(r.vacBal), 'background:' + VBG + ';font-weight:700;color:' + (r.vacBal < 0 ? '#d04040' : 'var(--text)')) : ''}
      ${td(drop(r.sickAcc, '#2e9e62'), sepL + 'background:' + SBG)}
      ${td(fmt(r.sickUsed), 'background:' + SBG)}
      ${showBal ? td(fmtBal(r.sickBal), 'background:' + SBG + ';font-weight:700') : ''}
      ${showBal ? td(fmtBal(r.vacBal + r.sickBal), sepL + 'font-weight:700') : ''}
    </tr>`;
  }).join('');

  const open = showBal ? `<tr style="background:var(--surface2)">
      ${td('Previous year total', 'text-align:left;font-family:inherit;font-weight:700;color:var(--muted)')}
      ${td('')}${td('')}${td('')}
      ${td('', sepL)}${td('')}${td(fmtBal(openVac), 'font-weight:700')}
      ${td('', sepL)}${td('')}${td(fmtBal(openSick), 'font-weight:700')}
      ${td(fmtBal(openVac + openSick), sepL + 'font-weight:700')}
    </tr>` : '';
  const totals = `<tr style="border-top:2px solid var(--border);background:var(--surface2)">
      ${td('Total', 'text-align:left;font-family:inherit;font-weight:700')}
      ${td(fmtBal(tot.worked), 'font-weight:700')}${td(fmtBal(tot.paid), 'font-weight:700')}${td(fmt(tot.hol), 'font-weight:700')}
      ${td(fmt(tot.vacAcc), sepL + 'font-weight:700')}${td(fmt(tot.vacUsed), 'font-weight:700')}${showBal ? td('') : ''}
      ${td(fmt(tot.sickAcc), sepL + 'font-weight:700')}${td(fmt(tot.sickUsed), 'font-weight:700')}${showBal ? td('') : ''}
      ${showBal ? td('', sepL) : ''}
    </tr>`;

  return `
  <div style="background:var(--surface);border:1px solid var(--border);border-radius:12px;padding:20px;margin-bottom:20px">
    <div style="display:flex;align-items:baseline;gap:10px;margin-bottom:12px">
      <div style="font-size:13px;font-weight:700;color:var(--text)">📒 Accrued Hours Ledger</div>
      <div style="font-size:11px;color:var(--muted);margin-left:auto">${backCalc ? 'Last year — balances worked back from this year\'s opening balance.' + capNote : showBal ? 'Same layout as Linda\'s accrued hours sheet · future weeks show scheduled drops' : 'Past year — opening balance isn\'t stored, so running balances aren\'t shown'}</div>
    </div>
    <div style="overflow:auto;max-height:520px;border:1px solid var(--border);border-radius:8px">
      <table style="border-collapse:collapse;width:100%">
        <thead style="position:sticky;top:0;background:var(--surface);z-index:1">
          <tr>
            ${th('', 'border-bottom:none')}${th('Hours', 'border-bottom:none')}${th('Hours', 'border-bottom:none')}${th('', 'border-bottom:none')}
            <th colspan="${showBal ? 3 : 2}" style="padding:5px 8px;font-size:10px;font-weight:700;text-transform:uppercase;color:#3a7fd4;text-align:center;${sepL}background:${VBG}">Vacation</th>
            <th colspan="${showBal ? 3 : 2}" style="padding:5px 8px;font-size:10px;font-weight:700;text-transform:uppercase;color:#c07a1a;text-align:center;${sepL}background:${SBG}">Sick</th>
            ${showBal ? th('', sepL + 'border-bottom:none') : ''}
          </tr>
          <tr>
            ${th('Week ending', 'text-align:left')}${th('Worked')}${th('Paid')}${th('Holiday')}
            ${th('Accrued', sepL + 'background:' + VBG)}${th('Used', 'background:' + VBG)}${showBal ? th('Balance', 'background:' + VBG) : ''}
            ${th('Accrued', sepL + 'background:' + SBG)}${th('Used', 'background:' + SBG)}${showBal ? th('Balance', 'background:' + SBG) : ''}
            ${showBal ? th('Total', sepL) : ''}
          </tr>
        </thead>
        <tbody>${open}${body}${totals}</tbody>
      </table>
    </div>
    <div style="font-size:10px;color:var(--muted);margin-top:8px">⚑ = sick not covered by the sick bank (bank empty or over 48h a year), charged to vacation — hover for hours · green row = this week · faded rows = future weeks</div>
  </div>`;
}

// ===== VACATION REQUESTS =====
// ===== VACATION REQUESTS =====
let vacationRequestCache = {}; // empId -> array of requests

async function loadAndRenderVacRequests(empId) {
  const el = document.getElementById('vacReqList-' + empId);
  if (!el) return;
  if (!sb) { el.innerHTML = '<div style="color:var(--muted);font-size:12px">Not connected.</div>'; return; }
  try {
    const { data } = await sb.from('vacation_requests')
      .select('*')
      .eq('employee_id', empId)
      .order('created_at', { ascending: false });
    vacationRequestCache[empId] = data || [];
  } catch(e) {
    vacationRequestCache[empId] = [];
  }
  renderVacReqList(empId);
}

function renderVacReqList(empId) {
  const el = document.getElementById('vacReqList-' + empId);
  if (!el) return;
  const requests = vacationRequestCache[empId] || [];
  const fmtD = d => new Date(d + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  const canManage = isManager() || isApprover;
  const canHr = canHrReviewTimeOff();
  const meId = (typeof currentEmployee !== 'undefined' ? currentEmployee?.id : null);

  // Preserve any open forms (new request or reject inline)
  const newForm = document.getElementById('vacNewReqForm-' + empId);
  const newFormHtml = newForm ? newForm.outerHTML : '';

  if (requests.length === 0) {
    el.innerHTML = newFormHtml + '<div style="color:var(--muted);font-size:12px;padding:4px 0">No vacation requests yet.</div>';
    return;
  }

  const rows = requests.map(r => {
    const { color: sc, label: sl } = vacStatusMeta(r);
    const open = r.status === 'pending' || r.status === 'hr_review';
    // HR acts on hr_review (not their own); supervisors/managers act on pending.
    const reqEmp = employees.find(e => e.id === r.employee_id);
    const canAct = (r.status === 'hr_review' && canHr && r.employee_id !== meId) ||
      (r.status === 'pending' && r.employee_id !== meId && _canFinalApproveVacation(reqEmp));
    const canDelete = canManage || canHr;
    return `
    <div data-req-id="${r.id}" style="display:flex;align-items:flex-start;gap:12px;padding:10px 12px;border:1px solid var(--border);border-radius:8px;margin-bottom:8px;background:var(--bg)">
      <div style="flex:1;min-width:0">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
          <div style="font-size:13px;font-weight:600;color:var(--text)">${r.half_day ? fmtD(r.start_date) : fmtD(r.start_date) + ' → ' + fmtD(r.end_date)}</div>
          <span style="font-size:10px;color:var(--muted)">${vacDaysText(r)}</span>
          <span style="font-size:10px;font-weight:700;padding:2px 8px;border-radius:10px;background:${sc}22;color:${sc};border:1px solid ${sc}44">${sl}</span>
        </div>
        ${r.notes ? `<div style="font-size:11px;color:var(--muted);margin-top:3px">${r.notes}</div>` : ''}
        ${r.approver_note ? `<div style="font-size:11px;color:var(--muted);margin-top:3px;font-style:italic">💬 ${r.approver_note}</div>` : ''}
        <div style="font-size:10px;color:var(--muted);margin-top:4px">Submitted ${new Date(r.created_at).toLocaleDateString('en-US',{month:'short',day:'numeric',year:'numeric'})}</div>
      </div>
      ${canAct ? `
        <div style="display:flex;gap:6px;flex-shrink:0;margin-top:2px">
          <button onclick="approveVacationRequest('${r.id}','${empId}')"
            style="background:rgba(76,175,125,0.15);border:1px solid rgba(76,175,125,0.4);border-radius:6px;padding:3px 10px;font-size:11px;font-weight:600;color:#4caf7d;cursor:pointer">✓ ${r.status === 'hr_review' ? 'HR Approve' : 'Approve'}</button>
          <button onclick="openRejectVacForm('${r.id}','${empId}')"
            style="background:rgba(208,64,64,0.1);border:1px solid rgba(208,64,64,0.3);border-radius:6px;padding:3px 10px;font-size:11px;font-weight:600;color:var(--red);cursor:pointer">✗ Reject</button>
          <button onclick="deleteVacationRequest('${r.id}','${empId}')"
            style="background:var(--surface2);border:1px solid var(--border);border-radius:6px;padding:3px 8px;font-size:11px;color:var(--muted);cursor:pointer">🗑</button>
        </div>
      ` : ''}
      ${!canAct && canDelete ? `
        <button onclick="deleteVacationRequest('${r.id}','${empId}')"
          style="background:var(--surface2);border:1px solid var(--border);border-radius:6px;padding:3px 8px;font-size:11px;color:var(--muted);cursor:pointer;flex-shrink:0">🗑</button>
      ` : ''}
      ${!canDelete && open && r.employee_id === meId ? `
        <button onclick="cancelVacationRequest('${r.id}','${empId}')"
          style="background:var(--surface2);border:1px solid var(--border);border-radius:6px;padding:3px 10px;font-size:11px;color:var(--muted);cursor:pointer;flex-shrink:0">✕ Cancel</button>
      ` : ''}
      ${!canDelete && r.status === 'approved' && r.employee_id === meId ? `
        <button onclick="cancelVacationRequest('${r.id}','${empId}')"
          style="background:rgba(208,64,64,0.08);border:1px solid rgba(208,64,64,0.25);border-radius:6px;padding:3px 10px;font-size:11px;color:var(--red);cursor:pointer;flex-shrink:0">✕ Cancel Vacation</button>
      ` : ''}
    </div>`;
  }).join('');

  el.innerHTML = newFormHtml + rows;
}

function openVacationRequestForm(empId) {
  if (document.getElementById('vacNewReqForm-' + empId)) return;
  const el = document.getElementById('vacReqList-' + empId);
  if (!el) return;
  const today = new Date().toISOString().slice(0, 10);
  const formHtml = `
  <div id="vacNewReqForm-${empId}" style="background:var(--surface2);border:1px solid var(--border);border-radius:8px;padding:14px;margin-bottom:12px">
    <div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.8px;color:var(--muted);margin-bottom:10px">New Vacation Request</div>
    <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:flex-end">
      <div>
        <div style="font-size:10px;text-transform:uppercase;letter-spacing:.7px;color:var(--muted);margin-bottom:4px">Start Date</div>
        <input type="date" id="vacStart-${empId}" value="${today}" onchange="vacHalfChanged('${empId}')"
          style="background:var(--surface);border:1.5px solid var(--border);border-radius:6px;padding:5px 8px;font-size:12px;color:var(--text);font-family:'DM Sans',sans-serif;outline:none;color-scheme:light">
      </div>
      <div>
        <div style="font-size:10px;text-transform:uppercase;letter-spacing:.7px;color:var(--muted);margin-bottom:4px">End Date</div>
        <input type="date" id="vacEnd-${empId}" value="${today}"
          style="background:var(--surface);border:1.5px solid var(--border);border-radius:6px;padding:5px 8px;font-size:12px;color:var(--text);font-family:'DM Sans',sans-serif;outline:none;color-scheme:light">
      </div>
      <div>
        <div style="font-size:10px;text-transform:uppercase;letter-spacing:.7px;color:var(--muted);margin-bottom:4px">Time Off</div>
        <select id="vacHalf-${empId}" onchange="vacHalfChanged('${empId}')"
          style="background:var(--surface);border:1.5px solid var(--border);border-radius:6px;padding:5px 8px;font-size:12px;color:var(--text);font-family:'DM Sans',sans-serif;outline:none">
          <option value="">Full day</option>
          <option value="am">½ day, morning</option>
          <option value="pm">½ day, afternoon</option>
        </select>
      </div>
      <div style="flex:1;min-width:180px">
        <div style="font-size:10px;text-transform:uppercase;letter-spacing:.7px;color:var(--muted);margin-bottom:4px">Notes (optional)</div>
        <input type="text" id="vacNotes-${empId}" placeholder="Any details or context…"
          style="width:100%;background:var(--surface);border:1.5px solid var(--border);border-radius:6px;padding:5px 8px;font-size:12px;color:var(--text);font-family:'DM Sans',sans-serif;outline:none;box-sizing:border-box">
      </div>
    </div>
    <div style="display:flex;gap:8px;margin-top:10px">
      <button onclick="submitVacationRequest('${empId}')"
        style="background:var(--amber-glow);border:1px solid var(--amber-dim);border-radius:6px;padding:5px 14px;font-size:12px;font-weight:600;color:var(--amber);cursor:pointer">Submit Request</button>
      <button onclick="cancelVacationForm('${empId}')"
        style="background:var(--surface);border:1px solid var(--border);border-radius:6px;padding:5px 12px;font-size:12px;color:var(--muted);cursor:pointer">Cancel</button>
    </div>
  </div>`;
  el.insertAdjacentHTML('afterbegin', formHtml);
}

// A half day is one date, so End Date follows Start Date and is locked.
function vacHalfChanged(empId) {
  const half  = document.getElementById('vacHalf-'  + empId);
  const start = document.getElementById('vacStart-' + empId);
  const end   = document.getElementById('vacEnd-'   + empId);
  if (!half || !start || !end) return;
  end.disabled = !!half.value;
  end.style.opacity = half.value ? '0.5' : '';
  if (half.value) end.value = start.value;
}

function cancelVacationForm(empId) {
  document.getElementById('vacNewReqForm-' + empId)?.remove();
}

async function cancelVacationRequest(reqId, empId) {
  if (!confirm('Cancel this vacation request?')) return;
  if (!sb) return;
  try {
    await sb.from('vacation_requests').delete().eq('id', reqId);
    // Also remove scheduler block if it exists
    await sb.from('schedule_blocks').delete().eq('id', 'vac_' + reqId);
    if (typeof window.schedAddBlock === 'function') {
      // Remove from in-memory schedBlocks
      const idx = (window._schedBlocks||[]).findIndex(b => b.id === 'vac_' + reqId);
      if (idx > -1) window._schedBlocks.splice(idx, 1);
    }
  } catch(e) { toast('⚠ Could not cancel request'); return; }
  vacationRequestCache[empId] = (vacationRequestCache[empId] || []).filter(r => r.id !== reqId);
  renderVacReqList(empId);
  toast('Vacation request cancelled');
}

async function deleteVacationRequest(reqId, empId) {
  if (!confirm('Delete this vacation request? This will also remove the scheduler block if one was created.')) return;
  if (!sb) return;
  try {
    await sb.from('vacation_requests').delete().eq('id', reqId);
    await sb.from('schedule_blocks').delete().eq('id', 'vac_' + reqId);
    // Also remove from in-memory scheduler state so the calendar updates without reload
    if (Array.isArray(window._schedBlocks)) {
      const idx = window._schedBlocks.findIndex(b => b.id === 'vac_' + reqId);
      if (idx > -1) window._schedBlocks.splice(idx, 1);
    }
  } catch(e) { toast('⚠ Could not delete request'); console.error('delete vacation error:', e); return; }
  vacationRequestCache[empId] = (vacationRequestCache[empId] || []).filter(r => r.id !== reqId);
  toast('Request deleted');
  _refreshVacationContexts(empId);
}

async function submitVacationRequest(empId) {
  const startDate = document.getElementById('vacStart-' + empId)?.value;
  const halfDay   = document.getElementById('vacHalf-'  + empId)?.value || null;
  const endDate   = halfDay ? startDate : document.getElementById('vacEnd-' + empId)?.value;
  const notes     = document.getElementById('vacNotes-' + empId)?.value.trim() || null;

  if (!startDate || !endDate) { toast('⚠ Please enter start and end dates'); return; }
  if (startDate > endDate)    { toast('⚠ End date must be on or after start date'); return; }

  const emp      = employees.find(e => e.id === empId);
  if (!emp) return;

  const row = {
    employee_id:   empId,
    employee_name: emp.name,
    start_date:    startDate,
    end_date:      endDate,
    notes:         notes,
    status:        'pending',
    approver_id:   emp.approverId || null,
  };

  if (halfDay) row.half_day = halfDay;

  // Two-step approval: HR reviews first, then the supervisor. If nobody else
  // holds HR Review Time Off (or the requester is the only one), the request
  // goes straight to the supervisor so it can't get stuck.
  const hrIds = _hrReviewerIds(empId);
  if (hrIds.length > 0) row.status = 'hr_review';

  let saved;
  try {
    const { data, error } = await sb.from('vacation_requests').insert(row).select().single();
    if (error) { toast('⚠ ' + error.message); return; }
    saved = data;
  } catch(e) { toast('⚠ Error saving request'); return; }

  if (!vacationRequestCache[empId]) vacationRequestCache[empId] = [];
  vacationRequestCache[empId].unshift(saved);

  // Notify whoever acts next: HR reviewers for hr_review, otherwise the
  // employee's Supervisor/Approver (or Approve All holders if none is set).
  const fmtD = d => new Date(d + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  const preview = `${emp.name} requested vacation: ${vacRangeText(row, fmtD)}||empId:${empId}`;
  const notifyIds = row.status === 'hr_review' ? hrIds : _vacSupervisorNotifyIds(emp);

  if (sb && notifyIds.length > 0) {
    try {
      const { error: notifErr } = await sb.from('chatter_notifs').insert(
        notifyIds.map(nid => ({
          employee_id:    nid,
          proj_id:        null,
          msg_id:         null,
          from_name:      emp.name,
          from_initials:  emp.initials,
          from_color:     emp.color,
          preview:        preview,
          is_read:        false,
          created_at:     new Date().toISOString(),
        }))
      );
      if (notifErr) {
        toast('⚠ Notification error: ' + notifErr.message);
        console.error('Vacation notif insert error:', notifErr);
      }
    } catch(e) {
      toast('⚠ Notification failed: ' + e.message);
      console.error('Vacation notification exception:', e);
    }
  } else if (notifyIds.length === 0) {
    console.warn('Vacation request: no approver found to notify — set a Reports To on this employee. Employees:', employees.map(e => ({name:e.name, approverId:e.approverId, roleId:e.roleId})));
  }

  _vacEmail(notifyIds,
    `Vacation request from ${emp.name} — ` + (row.status === 'hr_review' ? 'waiting on HR review' : 'waiting on your approval'),
    _vacEmailLines(saved || row, emp.name));

  cancelVacationForm(empId);
  renderVacReqList(empId);
  toast('✅ Vacation request submitted');
}

async function approveVacationRequest(reqId, empId) {
  if (!sb) return;
  const emp = employees.find(e => e.id === empId);
  if (!emp) return;

  // Read the row fresh from the DB first: its current status decides whether
  // this is the HR step or the supervisor step. Falls back to the cache. (The
  // Approvals panel never seeds vacationRequestCache, so the cache alone used
  // to leave req undefined and skip the calendar block and notification.)
  let req = null;
  try {
    const { data } = await sb.from('vacation_requests').select('*').eq('id', reqId).single();
    if (data) req = data;
  } catch(e) { console.error('vacation approve req fetch:', e); }
  if (!req) req = (vacationRequestCache[empId] || []).find(r => r.id === reqId) || null;
  const _cached = (vacationRequestCache[empId] || []).find(r => r.id === reqId);
  const nowIso = new Date().toISOString();
  const fmtD0 = d => new Date(d + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

  // HR step. If the HR person is also this employee's supervisor, one click
  // covers both steps and we fall through to the full approval below.
  const hrUpdate = {};
  if (req && req.status === 'hr_review') {
    if (!canHrReviewTimeOff()) { toast('⚠ This request is waiting on HR review'); return; }
    hrUpdate.hr_reviewed_by = currentEmployee?.id || null;
    hrUpdate.hr_reviewed_at = nowIso;
    const alsoSupervisor = emp.approverId && emp.approverId === currentEmployee?.id;
    if (!alsoSupervisor) {
      try {
        const { error: hrErr } = await sb.from('vacation_requests')
          .update({ status: 'pending', ...hrUpdate, updated_at: nowIso })
          .eq('id', reqId);
        if (hrErr) { toast('⚠ Error approving request: ' + hrErr.message); console.error('vacation HR approve error:', hrErr); return; }
      } catch(e) { toast('⚠ Error approving request'); console.error('vacation HR approve exception:', e); return; }
      if (_cached) Object.assign(_cached, { status: 'pending' }, hrUpdate);
      const range = vacRangeText(req, fmtD0);
      const sup = emp.approverId && employees.find(e => e.id === emp.approverId);
      const lines = _vacEmailLines(req, emp.name);
      await _vacNotify(_vacSupervisorNotifyIds(emp), `${emp.name} requested vacation (HR approved): ${range}||empId:${empId}`,
        { subject: `Vacation request from ${emp.name} — waiting on your approval`, lines: lines.concat('HR approved by ' + (currentEmployee?.name || 'HR')) });
      await _vacNotify([empId], `Your vacation request (${range}) passed HR review and is waiting on ${sup ? sup.name.split(' ')[0] : 'your supervisor'}||empId:${empId}`,
        { subject: 'Your vacation request passed HR review', lines: lines.concat('Now waiting on ' + (sup ? sup.name : 'your supervisor') + ' for final approval.') });
      toast('✅ HR approved — sent to ' + (sup ? sup.name : 'supervisor'));
      _refreshVacationContexts(empId);
      return;
    }
  }

  // Final approval belongs to the Reports To person (owners if none is set).
  if (!hrUpdate.hr_reviewed_by && !_canFinalApproveVacation(emp)) {
    const sup = emp.approverId && employees.find(e => e.id === emp.approverId);
    toast('⚠ Final approval is ' + (sup ? sup.name + '\'s' : 'the owners\'') + ' — this request reports to them');
    return;
  }

  // Step 1 — mark the request approved in vacation_requests
  try {
    const { error: updErr } = await sb.from('vacation_requests')
      .update({ status: 'approved', approver_id: currentEmployee?.id || null, ...hrUpdate, updated_at: nowIso })
      .eq('id', reqId);
    if (updErr) { toast('⚠ Error approving request: ' + updErr.message); console.error('vacation approve update error:', updErr); return; }
  } catch(e) { toast('⚠ Error approving request'); console.error('vacation approve exception:', e); return; }

  if (req) req.status = 'approved';
  if (_cached && _cached !== req) Object.assign(_cached, { status: 'approved' }, hrUpdate);

  // Step 2 — create the calendar (schedule_blocks) entry. Do the upsert
  // directly here (instead of through window.schedSaveBlock) so we can
  // actually error-check the result; the IIFE-wrapped helper swallows
  // errors silently which masked an RLS rejection in the past.
  let scheduleOk = false;
  let scheduleErrMsg = '';
  if (req) {
    const half = VAC_HALF[req.half_day];
    const blockRow = {
      id:             'vac_' + reqId,
      row_id:         'emp_' + empId,
      cat:            '__emp__',
      start_date:     req.start_date,
      end_date:       req.end_date,
      start_time:     half ? half.start : null,
      end_time:       half ? half.end : null,
      label:          emp.name + ' — Vacation',
      proj_id:        null,
      task_id:        null,
      emp_id:         empId,
      emp_event_type: 'vacation',
      flag:           null,
    };
    try {
      const { error: insErr } = await sb.from('schedule_blocks').upsert(blockRow, { onConflict: 'id' });
      if (insErr) {
        scheduleErrMsg = insErr.message || 'unknown error';
        console.error('vacation schedule_blocks upsert error:', insErr);
      } else {
        scheduleOk = true;
        // Also update in-memory scheduler state so the calendar reflects the
        // new block without a page reload if the user navigates there.
        if (typeof window.schedAddBlock === 'function') {
          window.schedAddBlock({
            id:           blockRow.id,
            rowId:        blockRow.row_id,
            cat:          blockRow.cat,
            empId:        empId,
            empEventType: 'vacation',
            label:        blockRow.label,
            start:        blockRow.start_date,
            end:          blockRow.end_date,
            projId:       null,
            taskId:       null,
            flag:         null,
            startTime:    blockRow.start_time,
            endTime:      blockRow.end_time,
          });
        }
      }
    } catch(e) {
      scheduleErrMsg = e?.message || String(e);
      console.error('vacation schedule_blocks upsert exception:', e);
    }
  }

  // Step 3 — notify the employee
  if (req) {
    const fmtD = d => new Date(d + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
    try {
      await sb.from('chatter_notifs').insert({
        employee_id:   empId,
        proj_id:       null,
        msg_id:        null,
        from_name:     currentEmployee?.name || 'Manager',
        from_initials: currentEmployee?.initials || 'M',
        from_color:    currentEmployee?.color || '#888',
        preview:       `✓ Your vacation (${vacRangeText(req, fmtD)}) has been approved`,
        is_read:       false,
        created_at:    new Date().toISOString(),
      });
    } catch(e) {}
    _vacEmail([empId], 'Your vacation has been approved',
      _vacEmailLines(req, emp.name).concat('Approved by ' + (currentEmployee?.name || 'your supervisor') + '.'));
  }

  // Step 4 — honest toast, then re-render whichever surfaces are visible
  if (scheduleOk) {
    toast('✅ Vacation approved & added to calendar');
  } else {
    toast('⚠ Vacation approved, but calendar entry failed: ' + (scheduleErrMsg || 'unknown') + ' — check RLS on schedule_blocks');
  }
  _refreshVacationContexts(empId);
}

// Helper — re-render whatever vacation-displaying surfaces are currently
// visible after an approve/reject/delete. Cheaper than blindly calling all
// renderers; safer than guessing which one the user is looking at.
function _refreshVacationContexts(empId) {
  // 1. Approvals badge (Approvals nav item)
  if (typeof updateApprovalsBadge === 'function') {
    try { updateApprovalsBadge(); } catch(e) {}
  }
  // 2. Approvals panel — re-render if visible (refreshes whichever tab is active)
  const apprPanel = document.getElementById('panel-approvals');
  if (apprPanel && apprPanel.classList.contains('active') && typeof renderApprovalsPanel === 'function') {
    try { renderApprovalsPanel(); } catch(e) { console.warn('renderApprovalsPanel failed:', e); }
  }
  // 3. My Info → Vacation tab — re-render if visible
  const myInfoPanel = document.getElementById('panel-myinfo');
  if (myInfoPanel && myInfoPanel.classList.contains('active') && window._myInfoActiveTab === 'vacation' && currentEmployee) {
    if (typeof renderMyInfoVacationTab === 'function') {
      try { renderMyInfoVacationTab(currentEmployee.id); } catch(e) {}
    }
  }
  // 4. Employee profile's inline vacation list — only if the request belongs
  // to the employee currently being viewed in Employees panel
  if (empId && typeof renderVacReqList === 'function' && document.getElementById('vacReqList-' + empId)) {
    try { renderVacReqList(empId); } catch(e) {}
  }
}

function openRejectVacForm(reqId, empId) {
  if (document.getElementById('rejectVacInline-' + reqId)) return;
  const el = document.getElementById('vacReqList-' + empId);
  if (!el) return;
  const formHtml = `
  <div id="rejectVacInline-${reqId}" style="background:rgba(208,64,64,0.06);border:1px solid rgba(208,64,64,0.25);border-radius:8px;padding:12px;margin-bottom:8px">
    <div style="font-size:11px;font-weight:600;color:var(--red);margin-bottom:8px">Reject / Suggest Alternative</div>
    <input type="text" id="rejectVacNote-${reqId}" placeholder="Optional: suggest alternative dates or reason…"
      style="width:100%;background:var(--surface);border:1.5px solid rgba(208,64,64,0.3);border-radius:6px;padding:6px 10px;font-size:12px;color:var(--text);font-family:'DM Sans',sans-serif;outline:none;box-sizing:border-box;margin-bottom:8px">
    <div style="display:flex;gap:8px">
      <button onclick="confirmRejectVacation('${reqId}','${empId}')"
        style="background:rgba(208,64,64,0.15);border:1px solid rgba(208,64,64,0.4);border-radius:6px;padding:4px 12px;font-size:12px;font-weight:600;color:var(--red);cursor:pointer">Confirm Reject</button>
      <button onclick="document.getElementById('rejectVacInline-${reqId}')?.remove()"
        style="background:var(--surface);border:1px solid var(--border);border-radius:6px;padding:4px 10px;font-size:12px;color:var(--muted);cursor:pointer">Cancel</button>
    </div>
  </div>`;
  el.insertAdjacentHTML('afterbegin', formHtml);
}

async function confirmRejectVacation(reqId, empId) {
  if (!sb) return;
  const note = document.getElementById('rejectVacNote-' + reqId)?.value.trim() || null;

  // Same cache gap as approve: the Approvals panel doesn't seed the cache, so
  // read the row from the DB or the employee never gets the rejection notice.
  let req = (vacationRequestCache[empId] || []).find(r => r.id === reqId);
  if (!req) {
    try {
      const { data } = await sb.from('vacation_requests').select('*').eq('id', reqId).single();
      if (data) req = data;
    } catch(e) { console.error('vacation reject req fetch:', e); }
  }
  const upd = { status: 'rejected', approver_note: note, updated_at: new Date().toISOString() };
  if (req && req.status === 'hr_review') { upd.hr_reviewed_by = currentEmployee?.id || null; upd.hr_reviewed_at = upd.updated_at; }

  try {
    const { error: updErr } = await sb.from('vacation_requests')
      .update(upd)
      .eq('id', reqId);
    if (updErr) { toast('⚠ Error rejecting request: ' + updErr.message); console.error('vacation reject error:', updErr); return; }
  } catch(e) { toast('⚠ Error rejecting request'); console.error('vacation reject exception:', e); return; }

  if (req) Object.assign(req, upd);

  // Notify employee
  if (req) {
    const fmtD = d => new Date(d + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
    try {
      await sb.from('chatter_notifs').insert({
        employee_id:   empId,
        proj_id:       null,
        msg_id:        null,
        from_name:     currentEmployee?.name || 'Manager',
        from_initials: currentEmployee?.initials || 'M',
        from_color:    currentEmployee?.color || '#888',
        preview:       `✗ Your vacation request (${vacRangeText(req, fmtD)}) was not approved${note ? ': ' + note : ''}`,
        is_read:       false,
        created_at:    new Date().toISOString(),
      });
    } catch(e) {}
    const rEmp = employees.find(e => e.id === empId);
    _vacEmail([empId], 'Your vacation request was not approved',
      _vacEmailLines(req, rEmp?.name || req.employee_name || '').concat(
        'Not approved by ' + (currentEmployee?.name || 'your manager') + (note ? ': ' + note : '.')));
  }

  document.getElementById('rejectVacInline-' + reqId)?.remove();
  toast('Request rejected');
  _refreshVacationContexts(empId);
}


// ===== MY INFO TAB RENDERERS =====
// ===== MY INFO TAB RENDERERS =====

async function renderMyInfoVacationTab(empId) {
  const pane = document.getElementById('myInfoPane-vacation');
  if (!pane) return;
  const emp = employees.find(e => e.id === empId);
  if (!emp) return;

  // This tab is now strictly for the signed-in employee's own vacation
  // requests and history. Approval actions for OTHER employees' requests
  // live in the Approvals panel (panel-approvals) → Vacation Requests tab,
  // alongside timesheet approvals — one consistent home for "things waiting
  // for my decision." This keeps My Info focused on "things about me."
  pane.innerHTML = `
    <div style="background:var(--surface);border:1px solid var(--border);border-radius:12px;padding:20px;margin-bottom:20px">
      <div style="display:flex;align-items:center;gap:10px;margin-bottom:12px">
        <div style="font-size:13px;font-weight:700;color:var(--text)">✈️ My Vacation Requests</div>
        <button onclick="openVacationRequestForm('${empId}')"
          style="margin-left:auto;background:var(--amber-glow);border:1px solid var(--amber-dim);border-radius:6px;padding:4px 12px;font-size:11px;font-weight:600;color:var(--amber);cursor:pointer">
          + New Request
        </button>
      </div>
      <div id="vacReqList-${empId}">
        <div style="color:var(--muted);font-size:12px;padding:4px 0">Loading…</div>
      </div>
    </div>`;
  // Load this employee's own requests into the placeholder
  loadAndRenderVacRequests(empId);
}

function renderMyInfoChatterTab(empId) {
  const pane = document.getElementById('myInfoPane-chatter');
  if (!pane) return;
  pane.innerHTML = '<div style="color:var(--muted);font-size:13px;padding:20px 0">Loading…</div>';
  _loadMyChatter(empId).then(html => { if (pane) pane.innerHTML = html; });
}

async function _loadMyChatter(empId) {
  if (!sb || !currentUser) return '<div style="color:var(--muted);font-size:13px">Not signed in.</div>';

  // Build the "sent" query. In a normal (non-View-As) login the actor IS the
  // target, so currentUser.id (the auth UUID stored in chatter.author_id) is
  // correct and behavior is byte-identical to pre-fix. During View-As, the
  // actor (currentUser) is the impersonator and we don't have a reliable
  // client-side way to get the target's auth UUID — employees.id is not the
  // same UUID as auth.users.id; the two tables are linked by email match in
  // afterLogin(). Match by chatter.author_name instead. This is brittle to
  // display-name changes, consistent with other name-based gates already in
  // the codebase, and acceptable because View-As is owner-only and read-only.
  let sentQuery;
  if (typeof isImpersonating === 'function' && isImpersonating()) {
    const targetEmp  = (typeof employees !== 'undefined') ? employees.find(e => e.id === empId) : null;
    const targetName = targetEmp?.name || null;
    sentQuery = targetName
      ? sb.from('chatter').select('*').eq('author_name', targetName).order('created_at', { ascending: false }).limit(100)
      : Promise.resolve({ data: [] });
  } else {
    sentQuery = sb.from('chatter').select('*').eq('author_id', currentUser.id).order('created_at', { ascending: false }).limit(100);
  }

  let sent = [], mentioned = [];
  try {
    const [sentRes, mentionedRes] = await Promise.all([
      sentQuery,
      sb.from('chatter').select('*').contains('notify_ids', [empId]).order('created_at', { ascending: false }).limit(100),
    ]);
    sent      = sentRes.data      || [];
    mentioned = mentionedRes.data || [];
  } catch(e) {
    return '<div style="color:var(--red);font-size:13px">Error loading chatter history.</div>';
  }

  // Merge + deduplicate — tag each as sent/mentioned/both
  const msgMap = {};
  sent.forEach(r => { msgMap[r.id] = { ...r, _sent: true, _mentioned: false }; });
  mentioned.forEach(r => {
    if (msgMap[r.id]) msgMap[r.id]._mentioned = true;
    else msgMap[r.id] = { ...r, _sent: false, _mentioned: true };
  });

  const msgs = Object.values(msgMap).sort((a, b) => new Date(b.created_at) - new Date(a.created_at));

  if (msgs.length === 0) {
    return `<div style="display:flex;align-items:center;justify-content:center;height:200px;flex-direction:column;gap:10px;color:var(--muted)">
      <div style="font-size:32px">💬</div>
      <div style="font-size:14px">No chatter messages yet</div>
    </div>`;
  }

  const fmtDate = d => new Date(d).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
  const textFmt = t => (t || '')
    .replace(/\n/g, '<br>')
    .replace(/@([\w][\w ]*?)(?=\s|$|<br>)/g, '<span style="color:var(--amber);font-weight:600">@$1</span>');

  const sentCount      = msgs.filter(m => m._sent).length;
  const mentionedCount = msgs.filter(m => m._mentioned && !m._sent).length;

  const rows = msgs.map(r => {
    const proj = (typeof projects !== 'undefined') && projects.find(p => p.id === r.proj_id);
    const projLabel = proj ? `${proj.emoji || ''} ${proj.name}` : '—';
    const tag = r._sent && r._mentioned
      ? '<span style="font-size:9px;font-weight:700;padding:1px 6px;border-radius:8px;background:rgba(124,92,191,0.15);color:var(--purple);border:1px solid rgba(124,92,191,0.3)">Sent + Mentioned</span>'
      : r._sent
        ? '<span style="font-size:9px;font-weight:700;padding:1px 6px;border-radius:8px;background:rgba(58,127,212,0.12);color:var(--blue);border:1px solid rgba(58,127,212,0.3)">Sent</span>'
        : '<span style="font-size:9px;font-weight:700;padding:1px 6px;border-radius:8px;background:rgba(232,162,52,0.12);color:var(--amber);border:1px solid rgba(232,162,52,0.3)">Mentioned</span>';

    return `
    <div onclick="if(typeof selectProject==='function'&&'${r.proj_id}'){selectProject('${r.proj_id}',null);setTimeout(()=>switchProjTab('sub-chatter'),250);}"
      style="padding:12px 14px;border:1px solid var(--border);border-radius:8px;margin-bottom:8px;background:var(--bg);cursor:pointer;transition:background .12s"
      onmouseover="this.style.background='var(--surface2)'" onmouseout="this.style.background='var(--bg)'">
      <div style="display:flex;align-items:center;gap:8px;margin-bottom:6px;flex-wrap:wrap">
        <div style="font-size:11px;font-weight:600;color:var(--amber)">${projLabel}</div>
        ${tag}
        <div style="font-size:10px;color:var(--muted);margin-left:auto;white-space:nowrap">${fmtDate(r.created_at)}</div>
      </div>
      ${!r._sent ? `<div style="font-size:11px;color:var(--muted);margin-bottom:4px">from <strong style="color:var(--text)">${r.author_name}</strong></div>` : ''}
      <div style="font-size:13px;color:var(--text);line-height:1.5">${textFmt(r.text)}</div>
      ${r.attachments && r.attachments.length ? `<div style="font-size:11px;color:var(--muted);margin-top:4px">📎 ${r.attachments.length} attachment${r.attachments.length>1?'s':''}</div>` : ''}
    </div>`;
  }).join('');

  return `
    <div style="display:flex;align-items:center;gap:12px;margin-bottom:8px;flex-wrap:wrap">
      <div style="font-size:13px;font-weight:700;color:var(--text)">💬 My Chatter</div>
      <div style="display:flex;gap:8px;margin-left:auto">
        <span style="font-size:11px;padding:3px 10px;border-radius:10px;background:rgba(58,127,212,0.1);color:var(--blue);border:1px solid rgba(58,127,212,0.25)">${sentCount} sent</span>
        <span style="font-size:11px;padding:3px 10px;border-radius:10px;background:rgba(232,162,52,0.1);color:var(--amber);border:1px solid rgba(232,162,52,0.25)">${mentionedCount} mentions</span>
      </div>
    </div>
    <div style="font-size:11px;color:var(--muted);margin-bottom:14px">Last 100 messages · Click any row to jump to that project's chatter</div>
    ${rows}`;
}

// ════════════════════════════════════════════════════════════════════
//  PHASE 2 — HR RECORDS (Performance Reviews + Disciplinary Actions)
// ════════════════════════════════════════════════════════════════════

// ── Shared constants ───────────────────────────────────────────────
const HR_TIERS = [
  { key:'verbal',        label:'Verbal Warning',        color:'#5b9cf6' },
  { key:'written',       label:'Written Warning',       color:'#e8a234' },
  { key:'final_written', label:'Final Written Warning', color:'#e05c5c' },
  { key:'demotion',      label:'Demotion',              color:'#9c56a4' },
  { key:'transfer',      label:'Transfer',              color:'#888899' },
  { key:'forced_leave',  label:'Forced Leave',          color:'#e05c5c' },
  { key:'termination',   label:'Termination',           color:'#e05c5c' },
];
const HR_CATEGORIES = [
  { key:'attendance',      label:'Attendance',              policy:'§4.1 Attendance',             counted:true },
  { key:'vacation',        label:'Vacation Shortage',       policy:'§7.8 Vacation',               counted:true },
  { key:'conduct',         label:'Standards of Conduct',    policy:'§5.5 Standards of Conduct',   counted:false },
  { key:'safety',          label:'Safety Violation',        policy:'§8.2 General Safety',         counted:false },
  { key:'drug_alcohol',    label:'Drug/Alcohol Policy',     policy:'§8.1 Drug and Alcohol',       counted:false },
  { key:'harassment',      label:'Harassment / EEO',        policy:'EEO & Nonharassment',         counted:false },
  { key:'violence',        label:'Workplace Violence',      policy:'§8.3 Workplace Violence',     counted:false },
  { key:'confidentiality', label:'Confidentiality / TS',    policy:'Trade Secrets / §6.2',        counted:false },
  { key:'falsify_time',    label:'Falsifying Time Records', policy:'§4.6 Recording Time',         counted:false },
  { key:'other',           label:'Other',                   policy:'',                            counted:false },
];
// ── Staff Performance Review categories (mirrors NU Laboratories Staff form, NUI #28) ──
const STAFF_REVIEW_CATEGORIES = [
  {
    key:'knowledge', label:'Knowledge of Job', max:20,
    tiers:[
      { score:4,  desc:'Lacks understanding of the job. Needs constant supervision and instruction.' },
      { score:8,  desc:'Less than adequate. Must be supervised and instructed more than necessary.' },
      { score:12, desc:'Has sufficient knowledge. Occasional supervision and/or instruction.' },
      { score:16, desc:'Better than normally expected knowledge of the job. Seldom needs supervision.' },
      { score:20, desc:'Exceptionally knowledgeable about all aspects of the job. Needs no supervision.' },
    ]
  },
  {
    key:'quantity', label:'Quantity of Work', max:10,
    tiers:[
      { score:2,  desc:'Inadequate production.' },
      { score:4,  desc:'Production slower than normally expected.' },
      { score:6,  desc:'Production adequate for requirements of the job.' },
      { score:8,  desc:'Usually produces more than expected.' },
      { score:10, desc:'Consistently produces an exceptional amount of work.' },
    ]
  },
  {
    key:'quality', label:'Quality of Work', max:20,
    tiers:[
      { score:4,  desc:'Careless. Work quality poor. Needs constant correction. Repeats mistakes.' },
      { score:8,  desc:'Occasionally careless. Work needs more than normal amount of correction.' },
      { score:12, desc:'Accuracy and thoroughness meet job requirements. Work needs only occasional correction.' },
      { score:16, desc:'Consistently more thorough and accurate than expected. Work seldom needs correction.' },
      { score:20, desc:'Exceptionally thorough and accurate. Work never needs correction.' },
    ]
  },
  {
    key:'initiative', label:'Initiative', max:10,
    tiers:[
      { score:2,  desc:'Must be told what to do. Never makes suggestions.' },
      { score:4,  desc:'Often needs help getting started. Seldom makes suggestions.' },
      { score:6,  desc:'Proceeds on own work without prompting. Occasionally makes suggestions.' },
      { score:8,  desc:'Proceeds on own work without prompting. Frequently offers suggestions.' },
      { score:10, desc:'Resourceful and imaginative. Consistently looks for ways to increase efficiency and makes suggestions to improve own work and that of the department.' },
    ]
  },
  {
    key:'cooperation', label:'Cooperation', max:15,
    tiers:[
      { score:3,  desc:'Uncooperative. Refuses when asked for help.' },
      { score:6,  desc:'Cooperates reluctantly but will do so when pressed.' },
      { score:9,  desc:'Cooperates well when assistance is requested.' },
      { score:12, desc:'Very cooperative. Willingly responds to requests for help.' },
      { score:15, desc:'Extremely cooperative. Always willing to go the extra mile.' },
    ]
  },
  {
    key:'responsibility', label:'Responsibility', max:15,
    tiers:[
      { score:3,  desc:'Refuses any responsibility. Lacks interest in job and department.' },
      { score:6,  desc:'Hesitates to accept any responsibility toward own job or department function.' },
      { score:9,  desc:'Accepts but does not seek responsibility. Is comfortable with job as described.' },
      { score:12, desc:'Accepts and handles responsibility well. Has better than normally expected interest in the job.' },
      { score:15, desc:'Welcomes, accepts, and handles responsibility exceptionally well. Has total interest in the job and department.' },
    ]
  },
  {
    key:'dependability', label:'Dependability', max:10,
    commentHint:'Comment here on attendance and punctuality.',
    tiers:[
      { score:2,  desc:'Cannot be depended upon.' },
      { score:4,  desc:'Often undependable.' },
      { score:6,  desc:'Usually dependable.' },
      { score:8,  desc:'Unusually dependable.' },
      { score:10, desc:'Exceptionally dependable.' },
    ]
  },
];

// Total → Performance Rating conversion (1-9 scale, per paper form)
const REVIEW_RATING_BANDS = [
  { min:92, rating:9 }, { min:83, rating:8 }, { min:74, rating:7 },
  { min:65, rating:6 }, { min:56, rating:5 }, { min:47, rating:4 },
  { min:38, rating:3 }, { min:29, rating:2 }, { min:0,  rating:1 },
];
function _reviewRatingFor(total) {
  for (const b of REVIEW_RATING_BANDS) if (total >= b.min) return b.rating;
  return 1;
}
function _reviewRatingBandLabel(rating) {
  const bands = { 9:'92–100', 8:'83–91', 7:'74–82', 6:'65–73', 5:'56–64', 4:'47–55', 3:'38–46', 2:'29–37', 1:'20–28' };
  return bands[rating] || '';
}

// ── Supervisor Performance Review categories (mirrors NU Laboratories Supervisor form, NUI #29) ──
// Note: The first 7 keys deliberately match STAFF_REVIEW_CATEGORIES keys so both forms share DB columns.
// The 8th key 'support' is Supervisor-only and uses dedicated columns (support_score/support_comment).
const SUPERVISOR_REVIEW_CATEGORIES = [
  {
    key:'knowledge', label:'Understanding of the Job Supervised', max:20,
    tiers:[
      { score:4,  desc:'Inadequate.' },
      { score:8,  desc:'Fair understanding. Not always sufficient.' },
      { score:12, desc:'Good understanding of all jobs supervised.' },
      { score:16, desc:'Well informed in all phases of jobs supervised.' },
      { score:20, desc:'Thorough knowledge of own and related responsibilities.' },
    ]
  },
  {
    key:'quantity', label:'Consistency & Accuracy of Judgment', max:20,
    tiers:[
      { score:4,  desc:'Often hasty and inaccurate.' },
      { score:8,  desc:'Sometimes makes decisions without regard to consequences.' },
      { score:12, desc:'Generally reliable.' },
      { score:16, desc:'Very good. Based on sound reasoning.' },
      { score:20, desc:'Superior. Completely reliable.' },
    ]
  },
  {
    key:'quality', label:'Satisfactory Work by Group Supervised', max:15,
    tiers:[
      { score:3,  desc:'Unsatisfactory. Does not meet needs or deadlines.' },
      { score:6,  desc:'Generally satisfactory but occasionally gets behind.' },
      { score:9,  desc:'Usually meets production requirements and deadlines.' },
      { score:12, desc:'Group produces more than expected and meets deadlines.' },
      { score:15, desc:'Consistently gets maximum production from the group.' },
    ]
  },
  {
    key:'initiative', label:'Harmony & Cooperation with Employees Supervised', max:15,
    tiers:[
      { score:3,  desc:'Ineffective. Does not develop cooperative attitudes.' },
      { score:6,  desc:'Some lack of skill in handling people.' },
      { score:9,  desc:'Usually maintains smooth relationships and cooperation.' },
      { score:12, desc:'Consistently maintains effective relationships and cooperation.' },
      { score:15, desc:'Superior. Develops utmost cooperation.' },
    ]
  },
  {
    key:'cooperation', label:'Proceeds on Own Initiative', max:10,
    tiers:[
      { score:2,  desc:'Lacks initiative.' },
      { score:4,  desc:'Occasional inability to plan or organize. Needs to be prodded.' },
      { score:6,  desc:'Meets needs of the position to get work done.' },
      { score:8,  desc:'Careful and effective in planning, organizing, and delegating.' },
      { score:10, desc:'Unusual ability to plan, organize, and delegate.' },
    ]
  },
  {
    key:'responsibility', label:'Trains & Develops Employees', max:10,
    tiers:[
      { score:2,  desc:'Lacks ability to train and develop.' },
      { score:4,  desc:'Not always thorough in training employees.' },
      { score:6,  desc:'All employees sufficiently trained to do the job expected.' },
      { score:8,  desc:'Thorough. Interested in employee development and progress.' },
      { score:10, desc:'All employees are thoroughly trained and encouraged to seek promotional opportunities.' },
    ]
  },
  {
    key:'dependability', label:'Work Under Pressure (Emergencies, Deadlines)', max:5,
    tiers:[
      { score:1, desc:'Unstable. Cannot cope with emergencies and deadlines.' },
      { score:2, desc:'Sometimes reacts adversely.' },
      { score:3, desc:'Usually handles pressures well.' },
      { score:4, desc:'Very stable under pressure.' },
      { score:5, desc:'Exceptionally calm and effective under pressure.' },
    ]
  },
  {
    key:'support', label:'Supports the Organization', max:5,
    tiers:[
      { score:1, desc:'Rarely.' },
      { score:2, desc:'Reluctantly.' },
      { score:3, desc:'Usually.' },
      { score:4, desc:'Consistently.' },
      { score:5, desc:'Always.' },
    ]
  },
];

// Form-type registry: single source of truth for review metadata.
const REVIEW_FORM_TYPES = {
  staff:      { label:'Staff',      formNum:'NUI #28', categories: STAFF_REVIEW_CATEGORIES },
  supervisor: { label:'Supervisor', formNum:'NUI #29', categories: SUPERVISOR_REVIEW_CATEGORIES },
};

function _reviewCategoriesFor(formType) {
  const ft = REVIEW_FORM_TYPES[formType] || REVIEW_FORM_TYPES.staff;
  return ft.categories;
}
function _reviewFormLabel(formType) { return REVIEW_FORM_TYPES[formType]?.label   || 'Staff'; }
function _reviewFormNum(formType)   { return REVIEW_FORM_TYPES[formType]?.formNum || 'NUI #28'; }

// Helpers
function _hrTier(key)     { return HR_TIERS.find(t => t.key === key) || {label:key, color:'var(--muted)'}; }
function _hrCategory(key) { return HR_CATEGORIES.find(c => c.key === key) || {label:key, policy:'', counted:false}; }
function _hrFmtDate(s)    { if(!s) return ''; const d=new Date(s); return d.toLocaleDateString('en-US',{month:'short',day:'numeric',year:'numeric'}); }
function _hrIsWithin12mo(dateStr) {
  if (!dateStr) return false;
  const d = new Date(dateStr);
  const cutoff = new Date(); cutoff.setFullYear(cutoff.getFullYear() - 1);
  return d >= cutoff;
}

// ── Load HR Records for an employee (with cache) ───────────────────
async function _loadHrRecordsTab(empId, emp) {
  const inner = document.getElementById('hrRecordsTabInner');
  if (!inner) return;
  inner.innerHTML = '<div style="padding:20px;color:var(--muted);font-size:13px">Loading…</div>';

  if (!hrRecordsCache[empId]) {
    const [revRes, discRes] = await Promise.all([
      sb.from('performance_reviews').select('*').eq('employee_id', empId).order('review_date', {ascending:false}),
      sb.from('disciplinary_actions').select('*').eq('employee_id', empId).order('incident_date', {ascending:false}),
    ]);
    hrRecordsCache[empId] = {
      reviews:    revRes.data  || [],
      discipline: discRes.data || [],
    };
  }
  _renderHrRecordsTab(empId, emp);
}

function _renderHrRecordsTab(empId, emp) {
  const inner = document.getElementById('hrRecordsTabInner');
  if (!inner) return;
  const rawData = hrRecordsCache[empId] || { reviews: [], discipline: [] };
  // In self-view, only show records that have been released to the employee — drafts stay private to managers
  const data = _myInfoReadOnly
    ? {
        reviews:    rawData.reviews.filter(r => r.released_to_employee_at),
        discipline: rawData.discipline.filter(d => d.released_to_employee_at),
      }
    : rawData;
  const canEdit = isManager() && !_myInfoReadOnly;

  // Category counters (rolling 12-mo + all-time), counted categories only
  const counters = HR_CATEGORIES.filter(c => c.counted).map(c => {
    const all = data.discipline.filter(d => d.category === c.key);
    const rolling = all.filter(d => _hrIsWithin12mo(d.incident_date));
    return { ...c, count12: rolling.length, countAll: all.length };
  });
  // All-time totals per non-counted category
  const otherCounts = HR_CATEGORIES.filter(c => !c.counted).map(c => {
    return { ...c, countAll: data.discipline.filter(d => d.category === c.key).length };
  }).filter(c => c.countAll > 0);

  // Status pill helper — shared status logic, plus the acknowledged date when present
  const statusPill = (rec) => {
    const m = _reviewStatusMeta(rec);
    const dateSuffix = rec.employee_acknowledged_at ? ` ${_hrFmtDate(rec.employee_acknowledged_at)}` : '';
    return `<span style="display:inline-flex;align-items:center;gap:4px;padding:2px 8px;border-radius:10px;background:${m.bg};color:${m.color};font-size:10.5px;font-weight:600">${m.icon} ${m.label}${dateSuffix}</span>`;
  };

  // Counter card markup
  const counterHtml = counters.map(c => `
    <div style="background:var(--surface2);border:1px solid var(--border);border-radius:8px;padding:10px 14px;min-width:180px;flex:1">
      <div style="font-size:10.5px;font-weight:600;letter-spacing:.6px;text-transform:uppercase;color:var(--muted);margin-bottom:4px">${c.label}</div>
      <div style="display:flex;align-items:baseline;gap:8px">
        <div style="font-size:20px;font-weight:700;color:${c.count12 >= 3 ? '#e05c5c' : c.count12 >= 2 ? '#e8a234' : 'var(--text)'}">${c.count12}</div>
        <div style="font-size:11px;color:var(--muted)">last 12 mo</div>
      </div>
      <div style="font-size:10.5px;color:var(--muted);margin-top:2px">Total all-time: ${c.countAll}</div>
    </div>
  `).join('');
  const otherCountHtml = otherCounts.length ? `
    <div style="margin-top:8px;font-size:11.5px;color:var(--muted)">
      Other categories: ${otherCounts.map(c => `<span style="margin-right:10px"><b style="color:var(--text)">${c.countAll}</b> ${c.label}</span>`).join('')}
    </div>` : '';

  // Reviews list
  const reviewsHtml = data.reviews.length === 0
    ? `<div style="padding:28px;text-align:center;color:var(--muted);font-size:13px;background:var(--surface);border:1px dashed var(--border);border-radius:10px">No performance reviews yet.</div>`
    : data.reviews.map(r => _renderReviewCard(r, canEdit, emp)).join('');

  // Disciplinary list
  const discHtml = data.discipline.length === 0
    ? `<div style="padding:28px;text-align:center;color:var(--muted);font-size:13px;background:var(--surface);border:1px dashed var(--border);border-radius:10px">No disciplinary actions on record.</div>`
    : data.discipline.map(d => _renderDisciplineCard(d, canEdit, emp)).join('');

  inner.innerHTML = `
    <!-- COMPANY DOCUMENTS -->
    <div id="hrCompanyDocsSection_${empId}" style="margin-bottom:22px">
      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:10px">
        <div style="font-family:'DM Serif Display',serif;font-size:18px;color:var(--text)">📖 Company Documents</div>
      </div>
      <div id="hrCompanyDocsList_${empId}" style="display:flex;flex-direction:column;gap:8px">
        <div style="padding:14px;text-align:center;color:var(--muted);font-size:12.5px;background:var(--surface);border:1px dashed var(--border);border-radius:10px">Loading…</div>
      </div>
    </div>

    ${counters.length ? `
      <div style="display:flex;gap:12px;flex-wrap:wrap;margin-bottom:8px">${counterHtml}</div>
      ${otherCountHtml}
    ` : ''}

    <!-- PERFORMANCE REVIEWS -->
    <div style="margin-top:26px;display:flex;align-items:center;justify-content:space-between;margin-bottom:12px">
      <div style="font-family:'DM Serif Display',serif;font-size:18px;color:var(--text)">📝 Performance Reviews</div>
      ${canEdit ? `
        <div style="position:relative" id="revTypePickerWrap_${empId}">
          <button onclick="_toggleReviewTypePicker('${empId}',event)" style="background:var(--amber);color:#0e0e0f;border:none;border-radius:7px;padding:6px 14px;font-size:12.5px;font-weight:600;cursor:pointer;display:inline-flex;align-items:center;gap:6px">+ New Review<span style="font-size:9px;opacity:.65">▼</span></button>
          <div id="revTypePicker_${empId}" style="display:none;position:absolute;right:0;top:calc(100% + 4px);background:var(--surface);border:1px solid var(--border);border-radius:8px;box-shadow:0 8px 24px rgba(0,0,0,0.35);z-index:250;min-width:200px;overflow:hidden">
            <button onclick="_closeReviewTypePicker('${empId}');openReviewModal('${empId}',null,'staff')" class="rev-picker-opt">📋 Staff Review<span class="rev-picker-formnum">NUI #28</span></button>
            <button onclick="_closeReviewTypePicker('${empId}');openReviewModal('${empId}',null,'supervisor')" class="rev-picker-opt">🧭 Supervisor Review<span class="rev-picker-formnum">NUI #29</span></button>
          </div>
        </div>` : ''}
    </div>
    <div style="display:flex;flex-direction:column;gap:10px">${reviewsHtml}</div>

    <!-- DISCIPLINARY ACTIONS -->
    <div style="margin-top:26px;display:flex;align-items:center;justify-content:space-between;margin-bottom:12px">
      <div style="font-family:'DM Serif Display',serif;font-size:18px;color:var(--text)">⚠️ Disciplinary Actions</div>
      ${canEdit ? `<button onclick="openDisciplineModal('${empId}')" style="background:var(--red);color:#fff;border:none;border-radius:7px;padding:6px 14px;font-size:12.5px;font-weight:600;cursor:pointer">+ New Action</button>` : ''}
    </div>
    <div style="display:flex;flex-direction:column;gap:10px">${discHtml}</div>
  `;
  // Re-target status pill renderer for all cards (attached to window for expand handlers)
  window._hrStatusPill = statusPill;

  // Populate Company Documents section (async — handbook only for now)
  _loadHrCompanyDocs(empId);
}

// ── Company Documents (handbook) loader for HR Records tab ──────────
function _hrDocEsc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')
    .replace(/"/g,'&quot;').replace(/'/g,'&#39;');
}

async function _loadHrCompanyDocs(empId) {
  const list = document.getElementById(`hrCompanyDocsList_${empId}`);
  if (!list) return;
  try {
    const { data, error } = await sb
      .from('hr_documents')
      .select('id, doc_key, doc_name, storage_path, filename, file_size_bytes, uploaded_at')
      .eq('doc_key', 'handbook')
      .maybeSingle();
    if (error) throw error;

    if (!data) {
      list.innerHTML = `
        <div style="padding:18px;text-align:center;color:var(--muted);font-size:12.5px;background:var(--surface);border:1px dashed var(--border);border-radius:10px">
          No Employee Handbook has been uploaded yet.
          ${isManager() ? `<div style="margin-top:6px;font-size:11.5px">Managers can upload it from <b>Setup → Company Documents</b>.</div>` : ''}
        </div>`;
      return;
    }

    const uploaded = data.uploaded_at
      ? new Date(data.uploaded_at).toLocaleDateString('en-US', { month:'short', day:'numeric', year:'numeric' })
      : '—';

    list.innerHTML = `
      <div style="display:flex;align-items:center;gap:12px;padding:12px 16px;background:var(--surface);border:1.5px solid var(--border);border-radius:10px;transition:border-color var(--transition)"
        onmouseover="this.style.borderColor='var(--amber-dim)'" onmouseout="this.style.borderColor='var(--border)'">
        <div style="font-size:22px;flex-shrink:0">📕</div>
        <div style="flex:1;min-width:0">
          <div style="font-size:13.5px;font-weight:600;color:var(--text);white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${_hrDocEsc(data.doc_name)}</div>
          <div style="font-size:11.5px;color:var(--muted);margin-top:2px">Posted ${uploaded}</div>
        </div>
        <button onclick="openPdfViewer({bucket:'hr-documents',path:'${_hrDocEsc(data.storage_path)}',filename:'${_hrDocEsc(data.filename)}',title:'${_hrDocEsc(data.doc_name)}'})"
          style="padding:6px 14px;border:1px solid var(--amber-dim);border-radius:7px;background:transparent;font-size:12px;color:var(--amber);cursor:pointer;font-family:'DM Sans',sans-serif;font-weight:600"
          onmouseover="this.style.background='var(--amber-glow)'"
          onmouseout="this.style.background='transparent'">
          👁 View
        </button>
      </div>`;
  } catch (err) {
    list.innerHTML = `
      <div style="padding:14px;color:var(--red);font-size:12.5px;background:var(--surface);border:1px solid var(--border);border-radius:10px">
        Could not load company documents: ${_hrDocEsc(err.message || err)}
      </div>`;
  }
}

// ── Review Card ────────────────────────────────────────────────────
function _renderReviewCard(r, canEdit, emp) {
  const total   = r.total_score;
  const rating  = r.performance_rating;
  const statusPill = (window._hrStatusPill) ? window._hrStatusPill(r) : '';
  const ackAgreePill = r.agreement_status
    ? `<span style="padding:2px 8px;border-radius:10px;background:${r.agreement_status==='agree'?'rgba(76,175,125,0.15)':'rgba(224,92,92,0.15)'};color:${r.agreement_status==='agree'?'#4caf7d':'#e05c5c'};font-size:10.5px;font-weight:600">${r.agreement_status==='agree'?'Agreed':'Disagreed'}</span>`
    : '';
  return `
    <div style="background:var(--surface);border:1px solid var(--border);border-radius:10px;overflow:hidden">
      <div style="padding:12px 16px;display:flex;align-items:center;gap:12px;cursor:pointer" onclick="_hrToggleCard('rev_${r.id}')">
        <div style="flex:1;display:flex;align-items:center;gap:10px;flex-wrap:wrap">
          <div style="font-size:13px;font-weight:600;color:var(--text)">Staff Review — ${_hrFmtDate(r.review_date)}</div>
          ${(total != null) ? `<span style="display:inline-flex;align-items:center;padding:2px 8px;border-radius:10px;background:rgba(91,156,246,0.12);color:#5b9cf6;font-size:11px;font-weight:600">Score ${total}/100</span>` : ''}
          ${(rating != null) ? `<span style="display:inline-flex;align-items:center;padding:2px 8px;border-radius:10px;background:rgba(232,162,52,0.15);color:var(--amber);font-size:11px;font-weight:700">Rating ${rating}/9</span>` : `<span style="font-size:11px;color:var(--muted);font-style:italic">Not scored</span>`}
          ${statusPill}
          ${ackAgreePill}
          ${r.reviewer_name ? `<span style="font-size:11px;color:var(--muted)">by ${r.reviewer_name}</span>` : ''}
        </div>
        <span id="rev_${r.id}_chev" style="font-size:11px;color:var(--muted)">▼</span>
      </div>
      <div id="rev_${r.id}" style="display:none;padding:0 16px 14px 16px;border-top:1px solid var(--border)">
        ${_renderReviewDetail(r, canEdit, emp)}
      </div>
    </div>
  `;
}

function _renderReviewDetail(r, canEdit, emp) {
  const scoreRows = _reviewCategoriesFor(r.form_type).map(cat => {
    const v = r[`${cat.key}_score`];
    const c = r[`${cat.key}_comment`];
    return `
      <div style="padding:8px 0;border-bottom:1px dotted var(--border)">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:10px">
          <div style="font-size:12.5px;color:var(--text);font-weight:500">${cat.label}</div>
          <div style="font-family:'JetBrains Mono',monospace;font-weight:700;font-size:13px;color:${v!=null?'#5b9cf6':'var(--muted)'}">${v!=null ? v : '—'}<span style="color:var(--muted);font-weight:400">/${cat.max}</span></div>
        </div>
        ${c ? `<div style="font-size:11.5px;color:var(--muted);margin-top:3px;white-space:pre-wrap">${(c||'').replace(/</g,'&lt;')}</div>` : ''}
      </div>`;
  }).join('');

  // Decide whether to show employee-acknowledge panel (self view, released, not yet acked)
  const selfView     = !isManager() || _myInfoReadOnly || (currentEmployee && currentEmployee.id === r.employee_id && !canEdit);
  const canAck       = selfView && r.released_to_employee_at && !r.employee_acknowledged_at
                       && currentEmployee && currentEmployee.id === r.employee_id;

  const agreementBlock = r.employee_acknowledged_at
    ? `
      <div style="font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:.6px;color:var(--muted);margin:14px 0 6px">Employee Acknowledgment</div>
      <div style="background:var(--surface2);border-radius:7px;padding:10px 12px;font-size:12.5px;color:var(--text);line-height:1.55">
        <div>
          <b style="color:${r.agreement_status==='agree'?'#4caf7d':'#e05c5c'}">${r.agreement_status==='agree'?'✓ I AM IN AGREEMENT':'✕ I DO NOT AGREE'}</b>
          · signed <b>${(r.employee_signature_name||'').replace(/</g,'&lt;')}</b>
          · ${_hrFmtDate(r.employee_acknowledged_at)}
        </div>
        ${r.disagreement_explanation ? `<div style="margin-top:6px;white-space:pre-wrap;color:var(--muted);font-size:12px">${(r.disagreement_explanation||'').replace(/</g,'&lt;')}</div>` : ''}
      </div>`
    : '';

  return `
    <div style="margin-top:12px">
      ${(r.job_title || r.division) ? `
        <div style="display:flex;gap:18px;font-size:11.5px;color:var(--muted);margin-bottom:10px">
          ${r.job_title ? `<div><b style="color:var(--text);font-weight:500">${(r.job_title||'').replace(/</g,'&lt;')}</b> · Job Title</div>` : ''}
          ${r.division  ? `<div><b style="color:var(--text);font-weight:500">${(r.division ||'').replace(/</g,'&lt;')}</b> · Department</div>` : ''}
        </div>` : ''}

      <div style="font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:.6px;color:var(--muted);margin-bottom:6px">Category Scores</div>
      ${scoreRows}
      <div style="display:flex;align-items:center;justify-content:space-between;padding:10px 12px;margin-top:10px;background:var(--surface2);border-radius:7px">
        <div style="font-size:12.5px;color:var(--text);font-weight:600">Total</div>
        <div style="display:flex;align-items:center;gap:14px">
          <div style="font-family:'JetBrains Mono',monospace;font-weight:700;font-size:15px;color:#5b9cf6">${r.total_score ?? '—'}<span style="color:var(--muted);font-weight:400;font-size:13px">/100</span></div>
          <div style="font-family:'JetBrains Mono',monospace;font-weight:700;font-size:15px;color:var(--amber)">Rating ${r.performance_rating ?? '—'}<span style="color:var(--muted);font-weight:400;font-size:13px">/9</span></div>
        </div>
      </div>

      ${r.listed_objectives ? `
        <div style="font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:.6px;color:var(--muted);margin:14px 0 6px">Listed Objectives</div>
        <div style="font-size:13px;color:var(--text);line-height:1.55;white-space:pre-wrap">${(r.listed_objectives||'').replace(/</g,'&lt;')}</div>` : ''}
      ${r.how_to_accomplish ? `
        <div style="font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:.6px;color:var(--muted);margin:14px 0 6px">How to Accomplish</div>
        <div style="font-size:13px;color:var(--text);line-height:1.55;white-space:pre-wrap">${(r.how_to_accomplish||'').replace(/</g,'&lt;')}</div>` : ''}
      ${r.employee_input ? `
        <div style="font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:.6px;color:var(--muted);margin:14px 0 6px">Employee Input</div>
        <div style="font-size:13px;color:var(--text);line-height:1.55;white-space:pre-wrap;background:var(--surface2);padding:10px 12px;border-radius:6px">${(r.employee_input||'').replace(/</g,'&lt;')}</div>` : ''}

      ${agreementBlock}

      ${canAck ? `
        <div style="display:flex;gap:8px;margin-top:16px;padding:12px;border:1px solid var(--amber-dim);border-radius:8px;background:var(--amber-glow);align-items:center;flex-wrap:wrap">
          <div style="font-size:12.5px;color:var(--text);flex:1;min-width:220px">
            <b>Your review has been released.</b> Please read it and acknowledge.
          </div>
          <button onclick="openReviewModal('${r.employee_id}','${r.id}')" style="background:var(--amber);color:#0e0e0f;border:none;border-radius:6px;padding:6px 14px;font-size:12px;font-weight:600;cursor:pointer">Open &amp; Acknowledge</button>
        </div>` : ''}

      <div style="display:flex;gap:8px;margin-top:16px;padding-top:14px;border-top:1px solid var(--border);flex-wrap:wrap">
        ${canEdit ? `<button onclick="openReviewModal('${r.employee_id}','${r.id}')" style="background:var(--surface2);border:1px solid var(--border);border-radius:6px;padding:5px 12px;font-size:12px;color:var(--text);cursor:pointer">✎ Edit</button>` : ''}
        ${canEdit && !r.released_to_employee_at ? `<button onclick="releaseHrRecord('performance_reviews','${r.id}','${r.employee_id}')" style="background:rgba(91,156,246,0.15);border:1px solid #5b9cf6;border-radius:6px;padding:5px 12px;font-size:12px;color:#5b9cf6;cursor:pointer;font-weight:600">🔓 Release to Employee</button>` : ''}
        <button onclick="exportReviewPdf('${r.id}','${r.employee_id}')" style="background:var(--surface2);border:1px solid var(--border);border-radius:6px;padding:5px 12px;font-size:12px;color:var(--text);cursor:pointer">📄 Export PDF</button>
        ${canEdit ? `<button onclick="deleteHrRecord('performance_reviews','${r.id}','${r.employee_id}')" style="background:transparent;border:1px solid rgba(224,92,92,0.4);border-radius:6px;padding:5px 12px;font-size:12px;color:#e05c5c;cursor:pointer;margin-left:auto">✕ Delete</button>` : ''}
      </div>
    </div>
  `;
}

// ── Discipline Card ────────────────────────────────────────────────
function _renderDisciplineCard(d, canEdit, emp) {
  const tier = _hrTier(d.tier);
  const cat  = _hrCategory(d.category);
  const statusPill = (window._hrStatusPill) ? window._hrStatusPill(d) : '';
  return `
    <div style="background:var(--surface);border:1px solid var(--border);border-left:3px solid ${tier.color};border-radius:10px;overflow:hidden">
      <div style="padding:12px 16px;display:flex;align-items:center;gap:12px;cursor:pointer" onclick="_hrToggleCard('disc_${d.id}')">
        <div style="flex:1;display:flex;align-items:center;gap:10px;flex-wrap:wrap">
          <div style="font-size:13px;font-weight:600;color:var(--text)">${_hrFmtDate(d.incident_date)}</div>
          <span style="padding:2px 10px;border-radius:10px;background:${tier.color}22;color:${tier.color};font-size:11px;font-weight:700">${tier.label}</span>
          <span style="font-size:11.5px;color:var(--muted)">${cat.label}</span>
          ${statusPill}
          ${d.issued_by_name ? `<span style="font-size:11px;color:var(--muted)">by ${d.issued_by_name}</span>` : ''}
        </div>
        <span id="disc_${d.id}_chev" style="font-size:11px;color:var(--muted)">▼</span>
      </div>
      <div id="disc_${d.id}" style="display:none;padding:0 16px 14px 16px;border-top:1px solid var(--border)">
        ${_renderDisciplineDetail(d, canEdit, emp)}
      </div>
    </div>
  `;
}

function _renderDisciplineDetail(d, canEdit, emp) {
  const ackMap = { pending:['Pending','var(--muted)'], signed:['Signed','#4caf7d'], refused:['Refused to Sign','#e05c5c'] };
  const [ackLabel, ackColor] = ackMap[d.emp_ack_status] || ackMap.pending;
  return `
    <div style="margin-top:12px">
      <div style="font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:.6px;color:var(--muted);margin-bottom:6px">Description</div>
      <div style="font-size:13px;color:var(--text);line-height:1.55;white-space:pre-wrap">${(d.description||'').replace(/</g,'&lt;')}</div>
      ${d.policy_cited ? `
        <div style="font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:.6px;color:var(--muted);margin:12px 0 4px">Handbook Policy Cited</div>
        <div style="font-size:12.5px;color:var(--text);font-family:'JetBrains Mono',monospace">${(d.policy_cited||'').replace(/</g,'&lt;')}</div>` : ''}
      ${d.witnesses ? `
        <div style="font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:.6px;color:var(--muted);margin:12px 0 4px">Witnesses</div>
        <div style="font-size:12.5px;color:var(--text)">${(d.witnesses||'').replace(/</g,'&lt;')}</div>` : ''}
      ${d.corrective_action ? `
        <div style="font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:.6px;color:var(--muted);margin:12px 0 4px">Corrective Action Plan</div>
        <div style="font-size:12.5px;color:var(--text);line-height:1.55;white-space:pre-wrap">${(d.corrective_action||'').replace(/</g,'&lt;')}</div>` : ''}
      <div style="display:flex;gap:16px;align-items:center;margin-top:14px;padding:10px 12px;background:var(--surface2);border-radius:7px">
        <div>
          <div style="font-size:10.5px;font-weight:600;text-transform:uppercase;letter-spacing:.6px;color:var(--muted)">Paper Ack</div>
          <div style="font-size:12.5px;color:${ackColor};font-weight:600">${ackLabel}${d.emp_ack_date ? ' · '+_hrFmtDate(d.emp_ack_date) : ''}</div>
        </div>
      </div>
      ${d.employee_comment ? `
        <div style="font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:.6px;color:var(--muted);margin:14px 0 6px">Employee Response (from My Info)</div>
        <div style="font-size:13px;color:var(--text);line-height:1.55;white-space:pre-wrap;background:var(--surface2);padding:10px 12px;border-radius:6px">${(d.employee_comment||'').replace(/</g,'&lt;')}</div>` : ''}
      ${canEdit ? `
        <div style="display:flex;gap:8px;margin-top:16px;padding-top:14px;border-top:1px solid var(--border);flex-wrap:wrap">
          <button onclick="openDisciplineModal('${d.employee_id}','${d.id}')" style="background:var(--surface2);border:1px solid var(--border);border-radius:6px;padding:5px 12px;font-size:12px;color:var(--text);cursor:pointer">✎ Edit</button>
          ${!d.released_to_employee_at ? `<button onclick="releaseHrRecord('disciplinary_actions','${d.id}','${d.employee_id}')" style="background:rgba(91,156,246,0.15);border:1px solid #5b9cf6;border-radius:6px;padding:5px 12px;font-size:12px;color:#5b9cf6;cursor:pointer;font-weight:600">🔓 Release to Employee</button>` : ''}
          <button onclick="deleteHrRecord('disciplinary_actions','${d.id}','${d.employee_id}')" style="background:transparent;border:1px solid rgba(224,92,92,0.4);border-radius:6px;padding:5px 12px;font-size:12px;color:#e05c5c;cursor:pointer;margin-left:auto">✕ Delete</button>
        </div>` : ''}
    </div>
  `;
}

// ── Form-type picker (Staff vs Supervisor dropdown on + New Review) ───────
function _toggleReviewTypePicker(empId, event) {
  if (event) event.stopPropagation();
  // Close any other open picker first
  document.querySelectorAll('[id^="revTypePicker_"]').forEach(el => {
    if (el.id !== `revTypePicker_${empId}`) el.style.display = 'none';
  });
  const picker = document.getElementById(`revTypePicker_${empId}`);
  if (!picker) return;
  const nowOpen = picker.style.display === 'none' || !picker.style.display;
  picker.style.display = nowOpen ? 'block' : 'none';
  if (nowOpen) {
    // Close on outside click — one-shot listener
    setTimeout(() => {
      const onDocClick = (e) => {
        const wrap = document.getElementById(`revTypePickerWrap_${empId}`);
        if (!wrap || !wrap.contains(e.target)) {
          _closeReviewTypePicker(empId);
          document.removeEventListener('click', onDocClick);
        }
      };
      document.addEventListener('click', onDocClick);
    }, 0);
  }
}
function _closeReviewTypePicker(empId) {
  const picker = document.getElementById(`revTypePicker_${empId}`);
  if (picker) picker.style.display = 'none';
}

function _hrToggleCard(id) {
  const el = document.getElementById(id);
  const chev = document.getElementById(id+'_chev');
  if (!el) return;
  const open = el.style.display !== 'none';
  el.style.display = open ? 'none' : 'block';
  if (chev) chev.textContent = open ? '▼' : '▲';
}

// ── Release / Delete ───────────────────────────────────────────────
async function releaseHrRecord(table, id, empId) {
  if (!confirm('Release this record to the employee? This cannot be undone — once released, the employee can see it in My Info.')) return;
  const releasedBy = currentEmployee?.id || null;
  const { error } = await sb.from(table).update({
    released_to_employee_at: new Date().toISOString(),
    released_by: releasedBy,
  }).eq('id', id);
  if (error) { alert('Release failed: ' + error.message); return; }
  delete hrRecordsCache[empId];
  await _loadHrRecordsTab(empId, employees.find(e => e.id === empId));
  toast('🔓 Released to employee');
}

// ============================================================================
// Phase 3 — HR review approval queue (surfaces as a tab in the Approvals panel)
// ----------------------------------------------------------------------------
// Managers/HR approve a supervisor-submitted review (which sets hr_approved_* and
// auto-posts it to the employee) or return it with a note (which clears the
// submission and reopens it for the supervisor). Mirrors the timesheet
// approve / reject-with-note flow. Rendering lives here; the Approvals panel in
// timesheet.js calls _renderApprovalsReviewsTab() and reads _cachedPendingReviewCount.
// ============================================================================

let _cachedPendingReviewCount = 0;

async function _fetchPendingReviewCount() {
  if (typeof isManager !== 'function' || !isManager()) return 0;
  try {
    const { count, error } = await sb.from('performance_reviews')
      .select('id', { count: 'exact', head: true })
      .not('submitted_for_approval_at', 'is', null)
      .is('hr_approved_at', null);
    if (error) { console.warn('[approvals] review count error:', error.message); return 0; }
    _cachedPendingReviewCount = count || 0;
    return _cachedPendingReviewCount;
  } catch (e) { console.warn('[approvals] review count exception:', e); return 0; }
}

async function _renderApprovalsReviewsTab() {
  const content = document.getElementById('approvalsTabContent');
  if (!content) return;
  content.innerHTML = `<div style="font-size:13px;color:var(--muted)">Loading…</div>`;

  let pending = [], approved = [];
  try {
    const [pRes, aRes] = await Promise.all([
      sb.from('performance_reviews').select('*').not('submitted_for_approval_at', 'is', null).is('hr_approved_at', null).order('submitted_for_approval_at', { ascending: true }),
      sb.from('performance_reviews').select('*').not('hr_approved_at', 'is', null).order('hr_approved_at', { ascending: false }).limit(10),
    ]);
    if (pRes.error) throw pRes.error;
    pending  = pRes.data || [];
    approved = aRes.data || [];
  } catch (err) {
    content.innerHTML = `<div style="padding:14px;color:var(--red);font-size:13px">Could not load reviews: ${(err.message || err)}</div>`;
    return;
  }
  _cachedPendingReviewCount = pending.length;
  window._apprReviews = [...pending, ...approved]; // for seeding the modal on Open

  const empName  = (id) => { const e = employees.find(x => x.id === id); return e ? e.name : 'Employee'; };
  const fmt      = (d)  => (typeof _hrFmtDate === 'function') ? _hrFmtDate(d) : d;
  const esc      = (s)  => String(s == null ? '' : s).replace(/</g, '&lt;');
  const formOf   = (t)  => (typeof _reviewFormLabel === 'function') ? _reviewFormLabel(t) : 'Staff';

  const pendingHtml = pending.length === 0
    ? `<div style="font-size:13px;color:var(--muted);font-style:italic">Nothing waiting for approval.</div>`
    : pending.map(r => `
        <div style="border:1px solid var(--border);border-radius:10px;padding:14px 16px;margin-bottom:10px;background:var(--surface)">
          <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap">
            <div style="flex:1;min-width:200px">
              <div style="font-size:13.5px;font-weight:600;color:var(--text)">${esc(empName(r.employee_id))}</div>
              <div style="font-size:11.5px;color:var(--muted);margin-top:2px">${formOf(r.form_type)} Review · ${fmt(r.review_date)} · by ${esc(r.reviewer_name || '—')}</div>
            </div>
            <div style="display:flex;align-items:center;gap:8px">
              ${r.total_score != null ? `<span style="padding:2px 8px;border-radius:10px;background:rgba(91,156,246,0.12);color:#5b9cf6;font-size:11px;font-weight:600">Score ${r.total_score}/100</span>` : ''}
              ${r.performance_rating != null ? `<span style="padding:2px 8px;border-radius:10px;background:rgba(232,162,52,0.15);color:var(--amber);font-size:11px;font-weight:700">Rating ${r.performance_rating}/9</span>` : ''}
            </div>
          </div>
          <div style="display:flex;gap:8px;margin-top:12px;flex-wrap:wrap;align-items:center">
            <button onclick="_apprOpenReview('${r.employee_id}','${r.id}')" style="background:var(--surface2);border:1px solid var(--border);border-radius:6px;padding:5px 12px;font-size:12px;color:var(--text);cursor:pointer">👁 Open</button>
            <button onclick="approveReview('${r.id}','${r.employee_id}')" style="background:rgba(76,175,125,0.15);border:1px solid #4caf7d;border-radius:6px;padding:5px 12px;font-size:12px;color:#4caf7d;cursor:pointer;font-weight:600">✓ Approve &amp; Post</button>
            <button onclick="showReviewReturnInput('${r.id}')" style="background:transparent;border:1px solid rgba(224,92,92,0.4);border-radius:6px;padding:5px 12px;font-size:12px;color:#e05c5c;cursor:pointer">↩ Return</button>
          </div>
          <div id="revReturnWrap_${r.id}" style="display:none;margin-top:10px;gap:8px;align-items:center">
            <input id="revReturnNote_${r.id}" placeholder="Reason for return (optional)…" style="flex:1;min-width:220px;background:var(--surface2);border:1px solid var(--border);border-radius:6px;padding:6px 10px;font-size:12px;color:var(--text);font-family:'DM Sans',sans-serif;outline:none" />
            <button onclick="confirmReturnReview('${r.id}','${r.employee_id}')" style="background:rgba(224,92,92,0.15);border:1px solid #e05c5c;border-radius:6px;padding:6px 12px;font-size:12px;color:#e05c5c;cursor:pointer;font-weight:600">Send back</button>
            <button onclick="hideReviewReturnInput('${r.id}')" style="background:var(--surface2);border:1px solid var(--border);border-radius:6px;padding:6px 12px;font-size:12px;color:var(--muted);cursor:pointer">Cancel</button>
          </div>
        </div>`).join('');

  const approvedHtml = approved.length === 0
    ? `<div style="font-size:13px;color:var(--muted);font-style:italic">No approved reviews yet.</div>`
    : approved.map(r => `
        <div style="display:flex;align-items:center;gap:10px;padding:8px 0;border-bottom:1px dotted var(--border)">
          <div style="flex:1"><span style="font-size:12.5px;color:var(--text);font-weight:500">${esc(empName(r.employee_id))}</span> <span style="font-size:11.5px;color:var(--muted)">· ${formOf(r.form_type)} · ${fmt(r.review_date)}</span></div>
          <span style="font-size:11px;color:#4caf7d">✓ ${fmt(r.hr_approved_at)}</span>
        </div>`).join('');

  content.innerHTML = `
    <div style="font-size:14px;color:var(--muted);margin-bottom:14px">${pending.length} pending</div>
    <div style="background:var(--surface);border:1px solid var(--border);border-radius:12px;padding:20px;margin-bottom:20px">
      <div style="font-size:13px;font-weight:700;color:var(--text);margin-bottom:12px">⏳ Pending Approval</div>
      ${pendingHtml}
    </div>
    <div style="background:var(--surface);border:1px solid var(--border);border-radius:12px;padding:20px">
      <div style="font-size:13px;font-weight:700;color:var(--text);margin-bottom:12px">📋 Recently Approved</div>
      ${approvedHtml}
    </div>`;
}

// Seed hrRecordsCache from the queue's data so the modal finds the existing record.
function _apprOpenReview(empId, id) {
  if (typeof hrRecordsCache !== 'undefined' && Array.isArray(window._apprReviews)) {
    hrRecordsCache[empId] = hrRecordsCache[empId] || { reviews: [], discipline: [] };
    hrRecordsCache[empId].reviews = window._apprReviews.filter(r => r.employee_id === empId);
  }
  if (typeof openReviewModal === 'function') openReviewModal(empId, id);
}

function showReviewReturnInput(id) {
  const w = document.getElementById('revReturnWrap_' + id);
  if (w) { w.style.display = 'flex'; document.getElementById('revReturnNote_' + id)?.focus(); }
}
function hideReviewReturnInput(id) {
  const w = document.getElementById('revReturnWrap_' + id);
  if (w) w.style.display = 'none';
}

// Approve = stamp HR approval AND auto-post to the employee in one action.
async function approveReview(id, empId) {
  const now = new Date().toISOString();
  const me  = currentEmployee?.id || null;
  const { error } = await sb.from('performance_reviews').update({
    hr_approved_at: now, hr_approved_by: me,
    released_to_employee_at: now, released_by: me,
    hr_returned_at: null, hr_returned_by: null, hr_rejection_note: null,
  }).eq('id', id);
  if (error) { alert('Approve failed: ' + error.message); return; }

  // Notify the employee (review posted) and the submitting supervisor (approved).
  try {
    const subj = employees.find(e => e.id === empId);
    const rows = [{
      employee_id: empId, proj_id: null, msg_id: null,
      from_name: currentEmployee?.name || 'HR', from_initials: currentEmployee?.initials || 'HR', from_color: currentEmployee?.color || '#888',
      preview: `📋 Your performance review is ready. Please review and acknowledge.||myinfo:hrrecords`,
      is_read: false, created_at: now,
    }];
    if (subj && subj.approverId && subj.approverId !== me) {
      rows.push({
        employee_id: subj.approverId, proj_id: null, msg_id: null,
        from_name: currentEmployee?.name || 'HR', from_initials: currentEmployee?.initials || 'HR', from_color: currentEmployee?.color || '#888',
        preview: `✓ Review for ${subj.name} approved and posted to the employee.||empHr:${empId}`,
        is_read: false, created_at: now,
      });
    }
    await sb.from('chatter_notifs').insert(rows);
  } catch (e) { console.warn('approve notif failed:', e); }

  if (typeof hrRecordsCache !== 'undefined') delete hrRecordsCache[empId];
  toast('✓ Review approved and posted to employee');
  if (typeof renderApprovalsPanel === 'function') renderApprovalsPanel();
  if (typeof updateApprovalsBadge === 'function') updateApprovalsBadge();
}

// Return = clear the submission and reopen for the supervisor, with a note.
async function confirmReturnReview(id, empId) {
  const note = (document.getElementById('revReturnNote_' + id)?.value || '').trim();
  const now  = new Date().toISOString();
  const { error } = await sb.from('performance_reviews').update({
    hr_returned_at: now, hr_returned_by: currentEmployee?.id || null,
    hr_rejection_note: note || null,
    submitted_for_approval_at: null, submitted_by: null,
  }).eq('id', id);
  if (error) { alert('Return failed: ' + error.message); return; }

  try {
    const subj = employees.find(e => e.id === empId);
    if (subj && subj.approverId && subj.approverId !== currentEmployee?.id) {
      await sb.from('chatter_notifs').insert([{
        employee_id: subj.approverId, proj_id: null, msg_id: null,
        from_name: currentEmployee?.name || 'HR', from_initials: currentEmployee?.initials || 'HR', from_color: currentEmployee?.color || '#888',
        preview: `↩ Review for ${subj.name} was returned${note ? ': ' + note : ''}. Please revise and resubmit.||empHr:${empId}`,
        is_read: false, created_at: now,
      }]);
    }
  } catch (e) { console.warn('return notif failed:', e); }

  if (typeof hrRecordsCache !== 'undefined') delete hrRecordsCache[empId];
  toast('↩ Review returned to supervisor');
  if (typeof renderApprovalsPanel === 'function') renderApprovalsPanel();
  if (typeof updateApprovalsBadge === 'function') updateApprovalsBadge();
}

async function deleteHrRecord(table, id, empId) {
  const typeLabel = table === 'performance_reviews' ? 'performance review' : 'disciplinary action';
  if (!confirm(`Delete this ${typeLabel}? This cannot be undone.`)) return;
  const { error } = await sb.from(table).delete().eq('id', id);
  if (error) { alert('Delete failed: ' + error.message); return; }
  delete hrRecordsCache[empId];
  await _loadHrRecordsTab(empId, employees.find(e => e.id === empId));
  toast('✕ Record deleted');
}

// ── Review modal (create + edit + acknowledge) ────────────────────
// Modes:
//   manager_new    — admin/manager creating a new review
//   manager_edit   — admin/manager editing an existing draft or released (not yet acked) review
//   employee_ack   — subject employee viewing their released, unacknowledged review
//   readonly       — anything else (acknowledged, or viewer not allowed to edit)
// Canonical status for a review/discipline record. Used by the modal badge,
// the HR-records card pill, and the My Team surface so all three agree.
// Precedence: acknowledged > posted(released) > submitted-to-HR > returned > draft.
function _reviewStatusMeta(rec) {
  rec = rec || {};
  if (rec.employee_acknowledged_at) return { label:'Acknowledged', icon:'🟢', color:'#4caf7d', bg:'rgba(76,175,125,0.15)' };
  if (rec.released_to_employee_at)  return { label:'Released',     icon:'🔵', color:'#5b9cf6', bg:'rgba(91,156,246,0.15)' };
  if (rec.submitted_for_approval_at && !rec.hr_approved_at) return { label:'Submitted to HR', icon:'🟠', color:'#e8a234', bg:'rgba(232,162,52,0.20)' };
  if (rec.hr_returned_at)            return { label:'Returned by HR', icon:'↩', color:'#e05c5c', bg:'rgba(224,92,92,0.15)' };
  return { label:'Draft', icon:'🟡', color:'#e8a234', bg:'rgba(232,162,52,0.15)' };
}

function openReviewModal(empId, reviewId, formType) {
  const emp = employees.find(e => e.id === empId);
  if (!emp) return;
  const existing = reviewId ? (hrRecordsCache[empId]?.reviews || []).find(r => r.id === reviewId) : null;

  // Resolve form type: explicit arg > existing record > 'staff' default
  const resolvedFormType = formType || existing?.form_type || 'staff';
  const categories = _reviewCategoriesFor(resolvedFormType);

  const isSelf = currentEmployee && currentEmployee.id === emp.id;
  const isMgr  = isManager() && !_myInfoReadOnly;
  // Supervisor author: a non-manager who is this employee's Supervisor/Approver and
  // holds the supervise_team capability. They may author/edit only while the record is
  // still in their hands — not submitted to HR, not approved, not acknowledged. This
  // mirrors the timesheet submit lock and the RLS supervisor-update policy.
  const isSup = !isMgr && !_myInfoReadOnly && typeof can === 'function' && can('supervise_team')
                && emp.approverId && currentEmployee && emp.approverId === currentEmployee.id;
  const supEditable = isSup && !existing?.submitted_for_approval_at && !existing?.hr_approved_at && !existing?.employee_acknowledged_at;
  let mode;
  if (!existing && (isMgr || isSup))                                                 mode = 'manager_new';
  else if (existing && isMgr && !existing.employee_acknowledged_at)                  mode = 'manager_edit';
  else if (existing && supEditable)                                                  mode = 'manager_edit';
  else if (existing && isSelf && existing.released_to_employee_at && !existing.employee_acknowledged_at) mode = 'employee_ack';
  else                                                                                mode = 'readonly';

  let mgrs = employees.filter(e => ['manager','Manager','owner','Owner','admin','Admin'].includes(e.permissionLevel) && e.isActive !== false);
  // A supervisor authoring their own report's review is the reviewer — make sure they're selectable.
  if (isSup && currentEmployee && !mgrs.some(m => m.id === currentEmployee.id)) mgrs = [currentEmployee, ...mgrs];

  // Modal state lives on window for inline handlers
  const state = window._reviewState = {
    empId, reviewId: existing?.id || null, mode,
    formType: resolvedFormType,
    scores: {}, comments: {}, expandedCat: categories[0].key,
    actorIsSupervisor:       isSup && !isMgr,
    reviewDate:              existing?.review_date || new Date().toISOString().slice(0,10),
    reviewerId:              existing?.reviewer_id || ((isMgr || isSup) ? currentEmployee?.id : null),
    jobTitle:                existing?.job_title || emp.role || '',
    division:                existing?.division  || emp.dept || '',
    listedObjectives:        existing?.listed_objectives || '',
    howToAccomplish:         existing?.how_to_accomplish  || '',
    employeeInput:           existing?.employee_input || '',
    agreementStatus:         existing?.agreement_status || '',
    disagreementExplanation: existing?.disagreement_explanation || '',
    employeeSignatureName:   existing?.employee_signature_name || (isSelf ? emp.name : ''),
  };
  categories.forEach(c => {
    state.scores[c.key]   = existing?.[`${c.key}_score`]   ?? null;
    state.comments[c.key] = existing?.[`${c.key}_comment`] ?? '';
  });

  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop';
  backdrop.id = 'reviewModal';
  backdrop.onclick = e => { if(e.target===backdrop) closeReviewModal(); };

  const _sm = _reviewStatusMeta(existing || {});
  const statusBadge = `<span class="rev-status-pill" style="background:${_sm.bg};color:${_sm.color}">${_sm.label}</span>`;

  backdrop.innerHTML = `
    <div class="modal rev-modal" style="width:900px;max-width:95vw;max-height:92vh;display:flex;flex-direction:column">
      <div class="modal-header" style="display:flex;align-items:center;gap:12px">
        <div class="modal-title" style="flex:1">${_reviewFormLabel(state.formType)} Performance Review — ${emp.name}</div>
        ${statusBadge}
        <button class="modal-close" onclick="closeReviewModal()">✕</button>
      </div>
      <div class="modal-body rev-body" style="display:grid;grid-template-columns:1fr 240px;gap:0;padding:0;overflow:hidden;flex:1;min-height:0">
        <div class="rev-main" style="padding:18px 22px;overflow-y:auto">
          ${_renderReviewMeta(state, mgrs)}
          <div class="rev-section-label">I · Rating Categories</div>
          <div class="rev-cats">${_renderReviewCategoriesInner(state)}</div>
          ${_renderReviewObjectives(state)}
          ${_renderReviewEmployeeInput(state)}
          ${(state.mode === 'employee_ack') ? _renderReviewAgreement(state) : (existing?.employee_acknowledged_at ? _renderReviewAckSummary(existing) : '')}
        </div>
        <div class="rev-sidebar" style="background:var(--surface2);border-left:1px solid var(--border);padding:18px 16px;overflow-y:auto">
          ${_renderReviewSidebar(state)}
        </div>
      </div>
      <div class="modal-footer" style="flex-shrink:0">
        ${_renderReviewFooter(state)}
      </div>
    </div>
  `;
  document.body.appendChild(backdrop);
  requestAnimationFrame(() => backdrop.classList.add('open'));
  _reviewRecompute();
}

function closeReviewModal() {
  document.getElementById('reviewModal')?.remove();
  window._reviewState = null;
}

function _reviewFieldsDisabled() {
  const m = window._reviewState?.mode;
  return (m === 'employee_ack' || m === 'readonly') ? 'disabled' : '';
}

function _renderReviewMeta(state, mgrs) {
  const dis = (state.mode === 'employee_ack' || state.mode === 'readonly') ? 'disabled' : '';
  const reviewerOpts = mgrs.map(m => `<option value="${m.id}" ${state.reviewerId===m.id?'selected':''}>${m.name}</option>`).join('');
  return `
    <div class="rev-meta-grid">
      <div class="rev-field">
        <div class="rev-field-label">Review Date *</div>
        <input type="date" id="rev_date" value="${state.reviewDate}" ${dis} onchange="_reviewState.reviewDate=this.value">
      </div>
      <div class="rev-field">
        <div class="rev-field-label">Reviewer *</div>
        <select id="rev_reviewer" ${dis} onchange="_reviewState.reviewerId=this.value">
          <option value="">— Select reviewer —</option>
          ${reviewerOpts}
        </select>
      </div>
      <div class="rev-field">
        <div class="rev-field-label">Job Title</div>
        <input type="text" id="rev_jobTitle" value="${(state.jobTitle||'').replace(/"/g,'&quot;')}" ${dis} onchange="_reviewState.jobTitle=this.value">
      </div>
      <div class="rev-field">
        <div class="rev-field-label">Department</div>
        <input type="text" id="rev_division" value="${(state.division||'').replace(/"/g,'&quot;')}" ${dis} onchange="_reviewState.division=this.value">
      </div>
    </div>
  `;
}

function _renderReviewCategoriesInner(state) {
  const readonly = (state.mode === 'employee_ack' || state.mode === 'readonly');
  const dis      = readonly ? 'disabled' : '';
  return _reviewCategoriesFor(state.formType).map(cat => {
    const expanded = (state.expandedCat === cat.key);
    const score    = state.scores[cat.key];
    const comment  = state.comments[cat.key] || '';
    const nearest  = (score == null) ? null : cat.tiers.reduce((p,t)=>Math.abs(t.score-score)<Math.abs(p.score-score)?t:p, cat.tiers[0]);

    if (!expanded) {
      return `
        <div class="rev-cat rev-cat-collapsed" data-catkey="${cat.key}" onclick="_reviewExpandCat('${cat.key}')">
          <div class="rev-cat-label">${cat.label}<span class="rev-cat-max">/ ${cat.max}</span></div>
          <div class="rev-cat-right">
            <span class="rev-cat-score" data-catkey="${cat.key}">${score != null ? score : '—'}</span>
            <span class="rev-cat-caret">▸</span>
          </div>
        </div>`;
    }

    const tierCells = cat.tiers.map(t => {
      const active = nearest && nearest.score === t.score;
      const clickAttr = readonly ? '' : `onclick="_reviewSetScore('${cat.key}',${t.score})"`;
      return `
        <div class="rev-tier ${active?'rev-tier-active':''}" data-catkey="${cat.key}" data-tier-score="${t.score}" ${clickAttr}>
          <div class="rev-tier-score">${t.score}${active?' ←':''}</div>
          <div class="rev-tier-desc">${t.desc}</div>
        </div>`;
    }).join('');

    return `
      <div class="rev-cat rev-cat-expanded" data-catkey="${cat.key}">
        <div class="rev-cat-header" onclick="_reviewExpandCat('${cat.key}')">
          <div class="rev-cat-label">${cat.label}<span class="rev-cat-max">/ ${cat.max}</span></div>
          <div class="rev-cat-right">
            <span class="rev-cat-score" data-catkey="${cat.key}">${score != null ? score : '—'}</span>
            <span class="rev-cat-caret">▾</span>
          </div>
        </div>
        <div class="rev-tier-grid">${tierCells}</div>
        <div class="rev-slider-row">
          <input type="range" min="0" max="${cat.max}" step="1" value="${score != null ? score : 0}" ${dis}
                 class="rev-slider" data-catkey="${cat.key}"
                 oninput="_reviewSetScore('${cat.key}', parseInt(this.value,10))">
          <input type="number" min="0" max="${cat.max}" value="${score != null ? score : ''}" ${dis}
                 class="rev-score-num" data-catkey="${cat.key}" placeholder="—"
                 onchange="_reviewSetScore('${cat.key}', this.value===''?null:parseInt(this.value,10))">
          <span class="rev-slider-max">/ ${cat.max}</span>
        </div>
        <textarea ${dis} class="rev-comment" placeholder="${cat.commentHint || 'Comments…'}"
                  onchange="_reviewState.comments['${cat.key}']=this.value">${(comment||'').replace(/</g,'&lt;')}</textarea>
      </div>`;
  }).join('');
}

function _renderReviewObjectives(state) {
  const dis = (state.mode === 'employee_ack' || state.mode === 'readonly') ? 'disabled' : '';
  return `
    <div class="rev-section-label" style="margin-top:20px">II · Specifics of Comments</div>
    <div class="rev-field">
      <div class="rev-field-label">Listed Objectives</div>
      <textarea ${dis} class="rev-longtext" onchange="_reviewState.listedObjectives=this.value"
                placeholder="Goals and targets for the upcoming period…">${(state.listedObjectives||'').replace(/</g,'&lt;')}</textarea>
    </div>
    <div class="rev-field" style="margin-top:10px">
      <div class="rev-field-label">How to Accomplish</div>
      <textarea ${dis} class="rev-longtext" onchange="_reviewState.howToAccomplish=this.value"
                placeholder="Concrete steps, support, resources, or training needed…">${(state.howToAccomplish||'').replace(/</g,'&lt;')}</textarea>
    </div>`;
}

function _renderReviewEmployeeInput(state) {
  const canWrite = (state.mode === 'employee_ack');
  const dis = canWrite ? '' : 'disabled';
  const hint = canWrite
    ? 'Add your own comments before acknowledging.'
    : 'Writable by the employee after the review is released.';
  return `
    <div class="rev-section-label" style="margin-top:20px">III · Employee Input</div>
    <div class="rev-field-label" style="color:var(--muted);font-size:11px;margin-bottom:6px">${hint}</div>
    <textarea ${dis} class="rev-longtext" onchange="_reviewState.employeeInput=this.value"
              placeholder="Your comments, disagreements, or context…">${(state.employeeInput||'').replace(/</g,'&lt;')}</textarea>`;
}

function _renderReviewAgreement(state) {
  return `
    <div class="rev-agreement">
      <div class="rev-section-label" style="margin-top:20px">IV · Your Acknowledgment</div>
      <div style="font-size:12.5px;color:var(--text);margin-bottom:10px">This performance review has been discussed with me and:</div>
      <label class="rev-agree-opt">
        <input type="radio" name="rev_agreement" value="agree" ${state.agreementStatus==='agree'?'checked':''}
               onchange="_reviewState.agreementStatus='agree';_reviewToggleDisagreement()">
        <span><b style="color:#4caf7d">✓ I AM IN AGREEMENT</b></span>
      </label>
      <label class="rev-agree-opt">
        <input type="radio" name="rev_agreement" value="disagree" ${state.agreementStatus==='disagree'?'checked':''}
               onchange="_reviewState.agreementStatus='disagree';_reviewToggleDisagreement()">
        <span><b style="color:#e05c5c">✕ I DO NOT AGREE</b> (please explain below)</span>
      </label>
      <div id="rev_disagreeBox" style="display:${state.agreementStatus==='disagree'?'block':'none'};margin-top:8px">
        <textarea class="rev-longtext" onchange="_reviewState.disagreementExplanation=this.value"
                  placeholder="Explanation…">${(state.disagreementExplanation||'').replace(/</g,'&lt;')}</textarea>
      </div>
      <div class="rev-field" style="margin-top:14px">
        <div class="rev-field-label">Signature (type your full name)</div>
        <input type="text" id="rev_sigName" value="${(state.employeeSignatureName||'').replace(/"/g,'&quot;')}"
               onchange="_reviewState.employeeSignatureName=this.value"
               placeholder="Your full name">
      </div>
    </div>`;
}

function _renderReviewAckSummary(r) {
  return `
    <div class="rev-section-label" style="margin-top:20px">IV · Acknowledgment</div>
    <div style="background:var(--surface2);border-radius:7px;padding:12px 14px;font-size:12.5px;color:var(--text);line-height:1.55">
      <div><b style="color:${r.agreement_status==='agree'?'#4caf7d':'#e05c5c'}">${r.agreement_status==='agree'?'✓ I AM IN AGREEMENT':'✕ I DO NOT AGREE'}</b>
        · signed <b>${(r.employee_signature_name||'').replace(/</g,'&lt;')}</b>
        · ${_hrFmtDate(r.employee_acknowledged_at)}
      </div>
      ${r.disagreement_explanation ? `<div style="margin-top:6px;white-space:pre-wrap;color:var(--muted);font-size:12px">${(r.disagreement_explanation||'').replace(/</g,'&lt;')}</div>` : ''}
    </div>`;
}

function _renderReviewSidebar(state) {
  return `
    <div class="rev-sidebar-form">${_reviewFormLabel(state.formType)} Form · ${_reviewFormNum(state.formType)}</div>
    <div class="rev-sidebar-label">Total Score</div>
    <div id="rev_totalOut" class="rev-sidebar-total">0</div>
    <div class="rev-sidebar-hint">of 100</div>

    <div class="rev-sidebar-label" style="margin-top:18px">Performance Rating</div>
    <div id="rev_ratingOut" class="rev-sidebar-rating">—</div>
    <div id="rev_ratingBand" class="rev-sidebar-hint" style="text-align:center"></div>

    <div class="rev-sidebar-label" style="margin-top:18px">Scale (1–9)</div>
    <div class="rev-scale">
      <div><span>9</span><span>92–100</span></div>
      <div><span>8</span><span>83–91</span></div>
      <div><span>7</span><span>74–82</span></div>
      <div><span>6</span><span>65–73</span></div>
      <div><span>5</span><span>56–64</span></div>
      <div><span>4</span><span>47–55</span></div>
      <div><span>3</span><span>38–46</span></div>
      <div><span>2</span><span>29–37</span></div>
      <div><span>1</span><span>20–28</span></div>
    </div>`;
}

function _renderReviewFooter(state) {
  const cancelBtn = `<button class="rev-btn rev-btn-cancel" onclick="closeReviewModal()">Cancel</button>`;
  const pdfBtn    = state.reviewId
    ? `<button class="rev-btn" onclick="exportReviewPdf('${state.reviewId}','${state.empId}')">📄 Export PDF</button>`
    : '';

  if (state.mode === 'employee_ack') {
    return `${cancelBtn}${pdfBtn}<button id="revSaveBtnAck" class="rev-btn rev-btn-primary" onclick="saveReview('ack')" style="margin-left:auto">✓ Acknowledge</button>`;
  }
  if (state.mode === 'readonly') {
    return `${cancelBtn}${pdfBtn}`;
  }
  // Supervisor author — Save Draft + Submit to HR (no Release; posting is HR's, via approval).
  if (state.actorIsSupervisor) {
    const submitBtn  = `<button id="revSaveBtnSubmit" class="rev-btn rev-btn-release" onclick="saveReview('submit')">📤 Submit to HR</button>`;
    const draftLabel = state.reviewId ? 'Save Changes' : 'Save Draft';
    return `${cancelBtn}${pdfBtn}${submitBtn}<button id="revSaveBtnDraft" class="rev-btn rev-btn-primary" onclick="saveReview('draft')" style="margin-left:auto">${draftLabel}</button>`;
  }
  // manager_new / manager_edit — Save & Release available anytime (no draft-first requirement)
  const releaseBtn = !state.released
    ? `<button id="revSaveBtnRelease" class="rev-btn rev-btn-release" onclick="saveReview('release')">🔓 Save &amp; Release</button>`
    : '';
  const draftLabel = state.reviewId ? 'Save Changes' : 'Save Draft';
  return `${cancelBtn}${pdfBtn}${releaseBtn}<button id="revSaveBtnDraft" class="rev-btn rev-btn-primary" onclick="saveReview('draft')" style="margin-left:auto">${draftLabel}</button>`;
}

// ── Modal interactions ────────────────────────────────────────────
function _reviewExpandCat(key) {
  if (!window._reviewState) return;
  window._reviewState.expandedCat = (window._reviewState.expandedCat === key) ? null : key;
  const host = document.querySelector('.rev-cats');
  if (host) host.innerHTML = _renderReviewCategoriesInner(window._reviewState);
}

function _reviewSetScore(key, val) {
  if (!window._reviewState) return;
  const cat = _reviewCategoriesFor(window._reviewState.formType).find(c => c.key === key);
  if (!cat) return;
  if (val != null && !isNaN(val)) val = Math.max(0, Math.min(cat.max, val));
  else if (isNaN(val)) val = null;
  window._reviewState.scores[key] = val;

  // Update tier highlight in-place (no re-render, to preserve slider drag)
  const nearest = (val == null) ? null : cat.tiers.reduce((p,t)=>Math.abs(t.score-val)<Math.abs(p.score-val)?t:p, cat.tiers[0]);
  document.querySelectorAll(`.rev-tier[data-catkey="${key}"]`).forEach(el => {
    const ts = parseInt(el.dataset.tierScore, 10);
    const active = nearest && nearest.score === ts;
    el.classList.toggle('rev-tier-active', active);
    const lab = el.querySelector('.rev-tier-score');
    if (lab) lab.textContent = ts + (active ? ' ←' : '');
  });
  // Update displayed score numbers
  document.querySelectorAll(`.rev-cat-score[data-catkey="${key}"]`).forEach(el => {
    el.textContent = val != null ? val : '—';
  });
  // Sync slider + number input (only when they're not the active element, to avoid disrupting drag)
  const slider = document.querySelector(`.rev-slider[data-catkey="${key}"]`);
  if (slider && document.activeElement !== slider) slider.value = val != null ? val : 0;
  const num = document.querySelector(`.rev-score-num[data-catkey="${key}"]`);
  if (num && document.activeElement !== num) num.value = val != null ? val : '';

  _reviewRecompute();
}

function _reviewRecompute() {
  if (!window._reviewState) return;
  const categories = _reviewCategoriesFor(window._reviewState.formType);
  const total = categories.reduce((sum, c) => sum + (window._reviewState.scores[c.key] || 0), 0);
  const allScored = categories.every(c => window._reviewState.scores[c.key] != null);
  const rating = allScored ? _reviewRatingFor(total) : null;

  const totalOut = document.getElementById('rev_totalOut');
  if (totalOut) totalOut.textContent = total;
  const ratingOut = document.getElementById('rev_ratingOut');
  if (ratingOut) ratingOut.textContent = rating != null ? rating : '—';
  const bandOut = document.getElementById('rev_ratingBand');
  if (bandOut) bandOut.textContent = rating != null ? _reviewRatingBandLabel(rating) : `Score all ${categories.length} categories`;
}

function _reviewToggleDisagreement() {
  const box = document.getElementById('rev_disagreeBox');
  if (!box || !window._reviewState) return;
  box.style.display = window._reviewState.agreementStatus === 'disagree' ? 'block' : 'none';
}

// ── Save ───────────────────────────────────────────────────────────
async function saveReview(action) {
  const s = window._reviewState;
  if (!s) return;

  // Re-entrancy guard — prevents double-clicks from firing duplicate inserts
  if (window._reviewSaving) return;
  window._reviewSaving = true;
  // Visually disable all save buttons during the save
  ['revSaveBtnDraft','revSaveBtnRelease','revSaveBtnAck','revSaveBtnSubmit'].forEach(id => {
    const b = document.getElementById(id);
    if (b) { b.disabled = true; b.style.opacity = '.55'; b.style.cursor = 'wait'; }
  });
  try {
    await _saveReviewInner(action, s);
  } finally {
    window._reviewSaving = false;
    // Buttons are either gone (modal closed) or still in DOM (error path); re-enable if still present
    ['revSaveBtnDraft','revSaveBtnRelease','revSaveBtnAck','revSaveBtnSubmit'].forEach(id => {
      const b = document.getElementById(id);
      if (b) { b.disabled = false; b.style.opacity = ''; b.style.cursor = ''; }
    });
  }
}

async function _saveReviewInner(action, s) {

  // Employee acknowledgment path
  if (action === 'ack') {
    if (!s.agreementStatus) { alert('Please select Agree or Disagree before acknowledging.'); return; }
    if (s.agreementStatus === 'disagree' && !(s.disagreementExplanation||'').trim()) {
      alert('Please explain why you disagree.'); return;
    }
    if (!(s.employeeSignatureName||'').trim()) { alert('Please type your name as your signature.'); return; }
    const payload = {
      employee_input:           s.employeeInput || null,
      agreement_status:         s.agreementStatus,
      disagreement_explanation: s.agreementStatus === 'disagree' ? (s.disagreementExplanation || null) : null,
      employee_signature_name:  s.employeeSignatureName.trim(),
      employee_acknowledged_at: new Date().toISOString(),
    };
    const { error } = await sb.from('performance_reviews').update(payload).eq('id', s.reviewId);
    if (error) { alert('Acknowledge failed: ' + error.message); return; }

    // Notify the reviewing manager — skip self-review (manager reviewed themselves)
    try {
      const reviewRow = (hrRecordsCache[s.empId]?.reviews || []).find(r => r.id === s.reviewId);
      const reviewerId = reviewRow?.reviewer_id;
      if (reviewerId && reviewerId !== s.empId) {
        const subject = employees.find(e => e.id === s.empId);
        const icon = s.agreementStatus === 'agree' ? '✓' : '⚠';
        const label = s.agreementStatus === 'agree' ? 'Agreed' : 'Disagreed';
        const { error: notifErr } = await sb.from('chatter_notifs').insert([{
          employee_id:   reviewerId,
          proj_id:       null,
          msg_id:        null,
          from_name:     subject?.name || 'Employee',
          from_initials: subject?.initials || 'E',
          from_color:    subject?.color || '#888',
          preview:       `${icon} ${subject?.name || 'Employee'} acknowledged their review (${label})||empHr:${s.empId}`,
          is_read:       false,
          created_at:    new Date().toISOString(),
        }]);
        if (notifErr) { toast('⚠ Notif error: ' + notifErr.message); console.error('review-ack notif insert error:', notifErr); }
      }
    } catch(e) { console.warn('review-ack notif insert failed:', e); }

    closeReviewModal();
    delete hrRecordsCache[s.empId];
    await _loadHrRecordsTab(s.empId, employees.find(e => e.id === s.empId));
    toast('✓ Review acknowledged');
    return;
  }

  // Manager save (draft or release)
  if (!s.reviewDate) { alert('Review date is required.'); return; }
  if (!s.reviewerId) { alert('Please select a reviewer.'); return; }

  const categories = _reviewCategoriesFor(s.formType);
  const total = categories.reduce((sum, c) => sum + (s.scores[c.key] || 0), 0);
  const allScored = categories.every(c => s.scores[c.key] != null);
  const rating = allScored ? _reviewRatingFor(total) : null;

  const reviewerEmp = employees.find(e => e.id === s.reviewerId);

  const payload = {
    employee_id:        s.empId,
    form_type:          s.formType || 'staff',
    review_date:        s.reviewDate,
    reviewer_id:        s.reviewerId,
    reviewer_name:      reviewerEmp?.name || null,
    job_title:          s.jobTitle || null,
    division:           s.division || null,
    total_score:        allScored ? total : null,
    performance_rating: rating,
    listed_objectives:  s.listedObjectives || null,
    how_to_accomplish:  s.howToAccomplish  || null,
  };
  categories.forEach(c => {
    payload[`${c.key}_score`]   = (s.scores[c.key] != null) ? s.scores[c.key] : null;
    payload[`${c.key}_comment`] = s.comments[c.key] || null;
  });

  if (action === 'release') {
    if (!allScored) { alert(`Please score all ${categories.length} categories before releasing.`); return; }
    payload.released_to_employee_at = new Date().toISOString();
    payload.released_by             = currentEmployee?.id || null;
  }

  if (action === 'submit') {
    if (!allScored) { alert(`Please score all ${categories.length} categories before submitting to HR.`); return; }
    payload.submitted_for_approval_at = new Date().toISOString();
    payload.submitted_by              = currentEmployee?.id || null;
    // Resubmission after an HR return clears the prior return marker so the status reads "Submitted to HR".
    payload.hr_returned_at   = null;
    payload.hr_returned_by   = null;
    payload.hr_rejection_note = null;
  }

  let err;
  if (s.reviewId) {
    ({ error: err } = await sb.from('performance_reviews').update(payload).eq('id', s.reviewId));
  } else {
    payload.created_by = currentEmployee?.id || null;
    ({ error: err } = await sb.from('performance_reviews').insert(payload));
  }
  if (err) { alert('Save failed: ' + err.message); return; }

  // On release, notify the subject employee so they see the red-badge and can jump to HR Records
  if (action === 'release') {
    try {
      const { error: notifErr } = await sb.from('chatter_notifs').insert([{
        employee_id:   s.empId,
        proj_id:       null,
        msg_id:        null,
        from_name:     currentEmployee?.name || 'Manager',
        from_initials: currentEmployee?.initials || 'M',
        from_color:    currentEmployee?.color || '#888',
        preview:       `📋 Your performance review is ready. Please review and acknowledge.||myinfo:hrrecords`,
        is_read:       false,
        created_at:    new Date().toISOString(),
      }]);
      if (notifErr) { toast('⚠ Notif error: ' + notifErr.message); console.error('review-release notif insert error:', notifErr); }
    } catch(e) { console.warn('review-release notif insert failed:', e); }
  }

  // On submit, notify managers/HR (the approvers) so it lands in their queue.
  if (action === 'submit') {
    try {
      const subject = employees.find(e => e.id === s.empId);
      const recipients = employees.filter(e =>
        e.isActive !== false &&
        ['manager','Manager','owner','Owner','admin','Admin'].includes(e.permissionLevel) &&
        e.id !== currentEmployee?.id);
      if (recipients.length) {
        const rows = recipients.map(rcp => ({
          employee_id:   rcp.id,
          proj_id:       null,
          msg_id:        null,
          from_name:     currentEmployee?.name || 'Supervisor',
          from_initials: currentEmployee?.initials || 'S',
          from_color:    currentEmployee?.color || '#888',
          preview:       `📤 ${currentEmployee?.name || 'A supervisor'} submitted a review for ${subject?.name || 'an employee'} for your approval||empHr:${s.empId}`,
          is_read:       false,
          created_at:    new Date().toISOString(),
        }));
        const { error: notifErr } = await sb.from('chatter_notifs').insert(rows);
        if (notifErr) console.error('review-submit notif insert error:', notifErr);
      }
    } catch(e) { console.warn('review-submit notif insert failed:', e); }
  }

  closeReviewModal();
  delete hrRecordsCache[s.empId];
  await _loadHrRecordsTab(s.empId, employees.find(e => e.id === s.empId));
  // If the My Team surface is open, refresh its review list too.
  if (typeof window._myTeamAfterSave === 'function') { try { window._myTeamAfterSave(s.empId); } catch(_e) {} }
  const _doneMsg = action === 'release' ? '🔓 Review released to employee'
                 : action === 'submit'  ? '📤 Review submitted to HR for approval'
                 : (s.reviewId ? '✓ Review updated' : '✓ Review created');
  toast(_doneMsg);
}

// ── PDF export (mirrors NUI #28 Staff / NUI #29 Supervisor paper forms) ───
async function exportReviewPdf(reviewId, empId) {
  const r = (hrRecordsCache[empId]?.reviews || []).find(x => x.id === reviewId);
  if (!r) { alert('Review not found.'); return; }
  const emp = employees.find(e => e.id === empId);
  if (!window.jspdf || !window.jspdf.jsPDF) { alert('PDF library not loaded.'); return; }

  const { jsPDF } = window.jspdf;
  const doc = new jsPDF({ unit:'pt', format:'letter' });
  const pageW = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();
  const margin = 40;
  let y = margin;

  // Header
  const formLbl = _reviewFormLabel(r.form_type);
  const formNum = _reviewFormNum(r.form_type);
  doc.setFont('helvetica','bold'); doc.setFontSize(14);
  doc.text('NU LABORATORIES', pageW/2, y, { align:'center' }); y += 18;
  doc.text(`${formLbl.toUpperCase()} EMPLOYEE — PERFORMANCE REVIEW`, pageW/2, y, { align:'center' }); y += 16;
  doc.setDrawColor(180); doc.line(margin, y, pageW-margin, y); y += 16;

  // Metadata
  doc.setFontSize(9); doc.setFont('helvetica','normal');
  const labelVal = (label, val, x, yy) => {
    doc.setTextColor(120); doc.text(label, x, yy);
    doc.setTextColor(0); doc.setFont('helvetica','bold');
    doc.text(val || '—', x, yy+12); doc.setFont('helvetica','normal');
  };
  labelVal('NAME',             emp?.name || '',                  margin,       y);
  labelVal('DATE OF REVIEW',   _hrFmtDate(r.review_date),        margin + 180, y);
  labelVal('JOB TITLE',        r.job_title || '',                margin + 340, y);
  y += 30;
  labelVal('DEPARTMENT',       r.division || 'NU Laboratories',  margin,       y);
  labelVal('REVIEWER',         r.reviewer_name || '',            margin + 180, y);
  labelVal('FORM',             `${formNum} (${formLbl})`,        margin + 340, y);
  y += 26;

  // Category table
  const body = _reviewCategoriesFor(r.form_type).map(cat => {
    const score   = r[`${cat.key}_score`];
    const comment = r[`${cat.key}_comment`] || '';
    return [ cat.label, `${score != null ? score : '—'} / ${cat.max}`, comment ];
  });
  doc.autoTable({
    startY: y,
    head: [['Category','Score','Comments']],
    body,
    theme: 'grid',
    styles: { fontSize: 9, cellPadding: 5, valign: 'top', overflow: 'linebreak' },
    headStyles: { fillColor: [60,60,60], textColor: 255, fontStyle: 'bold' },
    columnStyles: { 0:{ cellWidth: 130, fontStyle:'bold' }, 1:{ cellWidth: 55, halign:'center' }, 2:{ cellWidth: 'auto' } },
    margin: { left: margin, right: margin },
  });
  y = doc.lastAutoTable.finalY + 12;

  // Totals
  doc.setFont('helvetica','bold'); doc.setFontSize(11);
  doc.text(`TOTAL SCORE: ${r.total_score != null ? r.total_score : '—'} / 100`, margin, y);
  doc.text(`PERFORMANCE RATING: ${r.performance_rating != null ? r.performance_rating : '—'} / 9`, margin + 240, y);
  y += 20;

  // Sections
  const addSection = (label, text) => {
    if (!text) return;
    if (y > pageH - 140) { doc.addPage(); y = margin; }
    doc.setFont('helvetica','bold'); doc.setFontSize(9); doc.setTextColor(80);
    doc.text(label.toUpperCase(), margin, y); y += 12;
    doc.setFont('helvetica','normal'); doc.setFontSize(10); doc.setTextColor(0);
    const lines = doc.splitTextToSize(text, pageW - margin*2);
    doc.text(lines, margin, y); y += lines.length * 12 + 10;
  };
  addSection('II · Listed Objectives', r.listed_objectives);
  addSection('    How to Accomplish',  r.how_to_accomplish);
  addSection('III · Employee Input',   r.employee_input);

  // Signature / agreement
  if (y > pageH - 110) { doc.addPage(); y = margin; }
  doc.setDrawColor(180); doc.line(margin, y, pageW-margin, y); y += 14;
  doc.setFont('helvetica','bold'); doc.setFontSize(10); doc.setTextColor(0);
  doc.text('This performance review has been discussed with me and:', margin, y); y += 14;
  doc.setFont('helvetica','normal');
  const ack = r.agreement_status;
  doc.text(`[${ack==='agree'?'X':' '}] I AM IN AGREEMENT`,   margin, y);
  doc.text(`[${ack==='disagree'?'X':' '}] I DO NOT AGREE`, margin + 200, y); y += 14;
  if (ack === 'disagree' && r.disagreement_explanation) {
    doc.setTextColor(60);
    const lines = doc.splitTextToSize(r.disagreement_explanation, pageW - margin*2);
    doc.text(lines, margin, y); y += lines.length * 12 + 6;
    doc.setTextColor(0);
  }
  y += 6;
  doc.setTextColor(120); doc.setFontSize(9);
  doc.text(`SIGNATURE: ${r.employee_signature_name || '— not signed —'}`, margin, y);
  doc.text(`DATE: ${r.employee_acknowledged_at ? _hrFmtDate(r.employee_acknowledged_at) : '—'}`, margin + 320, y); y += 14;
  doc.text(`RELEASED BY: ${r.reviewer_name || ''}${r.released_to_employee_at ? '  ·  ' + _hrFmtDate(r.released_to_employee_at) : '  ·  not released'}`, margin, y);

  // Footer
  doc.setFontSize(8); doc.setTextColor(150);
  doc.text(formNum, pageW - margin, pageH - 20, { align:'right' });

  const fname = `Performance_Review_${(emp?.name||'employee').replace(/\s+/g,'_')}_${r.review_date}.pdf`;
  doc.save(fname);
}

// ── Discipline modal (create + edit) ───────────────────────────────
function openDisciplineModal(empId, actionId) {
  const emp = employees.find(e => e.id === empId);
  if (!emp) return;
  const existing = actionId ? (hrRecordsCache[empId]?.discipline || []).find(d => d.id === actionId) : null;
  let mgrs = employees.filter(e => ['manager','Manager','owner','Owner','admin','Admin'].includes(e.permissionLevel) && e.isActive !== false);

  // Actor context (mirrors the review modal). A supervisor may author/edit a report's
  // disciplinary action only while it's still in their hands (not submitted, approved,
  // or acknowledged); after that it's read-only for them. Managers edit as before.
  const isMgr = isManager() && !_myInfoReadOnly;
  const isSup = !isMgr && !_myInfoReadOnly && typeof can === 'function' && can('supervise_team')
                && emp.approverId && currentEmployee && emp.approverId === currentEmployee.id;
  const supEditable = isSup && !existing?.submitted_for_approval_at && !existing?.hr_approved_at && !existing?.employee_acknowledged_at;
  const locked = isSup && !supEditable;   // supervisor viewing a submitted/approved record
  window._discCtx = { actorIsSupervisor: isSup && !isMgr, locked };
  if (isSup && currentEmployee && !mgrs.some(m => m.id === currentEmployee.id)) mgrs = [currentEmployee, ...mgrs];

  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop';
  backdrop.id = 'discModal';
  backdrop.onclick = e => { if(e.target===backdrop) backdrop.remove(); };

  backdrop.innerHTML = `
    <div class="modal" style="width:680px;max-height:90vh">
      <div class="modal-header">
        <div class="modal-title">${existing ? '✎ Edit' : '+ New'} Disciplinary Action — ${emp.name}</div>
        <button class="modal-close" onclick="document.getElementById('discModal').remove()">✕</button>
      </div>
      <div class="modal-body">
        <input type="hidden" id="disc_id" value="${existing?.id || ''}">
        <input type="hidden" id="disc_empId" value="${empId}">
        <div class="field-row">
          <div class="field">
            <div class="field-label">Incident Date *</div>
            <input type="date" id="disc_date" class="f-input" value="${existing?.incident_date || new Date().toISOString().slice(0,10)}">
          </div>
          <div class="field">
            <div class="field-label">Warning Tier *</div>
            <select id="disc_tier" class="f-select">
              ${HR_TIERS.map(t => `<option value="${t.key}" ${existing?.tier===t.key?'selected':''}>${t.label}</option>`).join('')}
            </select>
          </div>
        </div>
        <div class="field-row">
          <div class="field">
            <div class="field-label">Category *</div>
            <select id="disc_category" class="f-select" onchange="_hrPolicyAutoFill()">
              ${HR_CATEGORIES.map(c => `<option value="${c.key}" data-policy="${c.policy}" ${existing?.category===c.key?'selected':''}>${c.label}</option>`).join('')}
            </select>
          </div>
          <div class="field">
            <div class="field-label">Handbook Policy Cited</div>
            <input type="text" id="disc_policy" class="f-input" value="${(existing?.policy_cited||'').replace(/"/g,'&quot;')}" placeholder="e.g. §4.1 Attendance">
          </div>
        </div>
        <div class="field">
          <div class="field-label">Description of Incident *</div>
          <textarea id="disc_desc" class="f-textarea" placeholder="What happened, when, and how…">${(existing?.description||'').replace(/</g,'&lt;')}</textarea>
        </div>
        <div class="field">
          <div class="field-label">Witness(es)</div>
          <input type="text" id="disc_witnesses" class="f-input" value="${(existing?.witnesses||'').replace(/"/g,'&quot;')}" placeholder="Names of anyone present, if any">
        </div>
        <div class="field">
          <div class="field-label">Corrective Action Plan</div>
          <textarea id="disc_corrective" class="f-textarea" placeholder="Expected changes, follow-up date, consequences of repeat…">${(existing?.corrective_action||'').replace(/</g,'&lt;')}</textarea>
        </div>
        <div class="field">
          <div class="field-label">Issued By *</div>
          <select id="disc_issuer" class="f-select">
            <option value="">— Select —</option>
            ${mgrs.map(m => `<option value="${m.id}" data-name="${m.name}" ${existing?.issued_by_id===m.id?'selected':''}>${m.name}</option>`).join('')}
          </select>
        </div>
        <div class="modal-div"></div>
        <div class="field-row">
          <div class="field">
            <div class="field-label">Paper Acknowledgment</div>
            <select id="disc_ack" class="f-select">
              <option value="pending" ${existing?.emp_ack_status==='pending'||!existing?'selected':''}>Pending</option>
              <option value="signed"  ${existing?.emp_ack_status==='signed'?'selected':''}>Signed</option>
              <option value="refused" ${existing?.emp_ack_status==='refused'?'selected':''}>Refused to Sign</option>
            </select>
          </div>
          <div class="field">
            <div class="field-label">Acknowledgment Date</div>
            <input type="date" id="disc_ackDate" class="f-input" value="${existing?.emp_ack_date || ''}">
          </div>
        </div>
      </div>
      <div class="modal-footer">
        <button class="modal-close" style="margin-left:auto;background:var(--surface2);border:1px solid var(--border);border-radius:7px;padding:8px 16px;font-size:12.5px;color:var(--text);cursor:pointer" onclick="document.getElementById('discModal').remove()">${locked ? 'Close' : 'Cancel'}</button>
        ${locked ? '' : (window._discCtx && window._discCtx.actorIsSupervisor
          ? `<button onclick="saveDiscipline('draft')" style="background:var(--surface2);border:1px solid var(--border);border-radius:7px;padding:8px 16px;font-size:12.5px;color:var(--text);cursor:pointer">${existing?'Save Changes':'Save Draft'}</button>
             <button id="discSubmitBtn" onclick="saveDiscipline('submit')" style="background:var(--red);color:#fff;border:none;border-radius:7px;padding:8px 18px;font-size:12.5px;font-weight:600;cursor:pointer">📤 Submit to HR</button>`
          : `<button onclick="saveDiscipline('save')" style="background:var(--red);color:#fff;border:none;border-radius:7px;padding:8px 18px;font-size:12.5px;font-weight:600;cursor:pointer">${existing?'Save Changes':'Create Action'}</button>`)}
      </div>
    </div>
  `;
  document.body.appendChild(backdrop);
  requestAnimationFrame(() => backdrop.classList.add('open'));

  // Lock the form when a supervisor is viewing a record that's already past their hands.
  if (locked) {
    backdrop.querySelectorAll('input, select, textarea').forEach(el => { el.disabled = true; });
  }

  // Auto-fill policy if new and category default selected
  if (!existing && !locked) _hrPolicyAutoFill();
}

function _hrPolicyAutoFill() {
  const catSel = document.getElementById('disc_category');
  const polIn  = document.getElementById('disc_policy');
  if (!catSel || !polIn) return;
  // Only auto-fill if empty, to not clobber manual edits
  if (polIn.value.trim()) return;
  const suggested = catSel.selectedOptions[0]?.dataset.policy || '';
  polIn.value = suggested;
}

async function saveDiscipline(action) {
  action = action || 'save';                       // 'save' (manager) | 'draft' | 'submit' (supervisor)
  const isSupAction = (action === 'draft' || action === 'submit');
  const id    = document.getElementById('disc_id').value || null;
  const empId = document.getElementById('disc_empId').value;
  const date  = document.getElementById('disc_date').value;
  const tier  = document.getElementById('disc_tier').value;
  const cat   = document.getElementById('disc_category').value;
  const desc  = document.getElementById('disc_desc').value.trim();
  const issuerSel = document.getElementById('disc_issuer');
  let issuerId   = issuerSel.value || null;
  let issuerName = issuerSel.selectedOptions[0]?.dataset.name || null;
  // A supervisor authoring is the issuer by default if none chosen.
  if (!issuerId && isSupAction && currentEmployee) { issuerId = currentEmployee.id; issuerName = currentEmployee.name; }

  if (!date)    { alert('Incident date is required'); return; }
  if (!tier)    { alert('Warning tier is required'); return; }
  if (!cat)     { alert('Category is required'); return; }
  if (!desc)    { alert('Description is required'); return; }
  if (!issuerId){ alert('Please select who issued this'); return; }

  const payload = {
    employee_id: empId,
    incident_date: date,
    tier, category: cat,
    description: desc,
    policy_cited:      document.getElementById('disc_policy').value || null,
    witnesses:         document.getElementById('disc_witnesses').value || null,
    corrective_action: document.getElementById('disc_corrective').value || null,
    issued_by_id: issuerId,
    issued_by_name: issuerName,
    emp_ack_status: document.getElementById('disc_ack').value || 'pending',
    emp_ack_date:   document.getElementById('disc_ackDate').value || null,
  };

  if (action === 'submit') {
    payload.submitted_for_approval_at = new Date().toISOString();
    payload.submitted_by              = currentEmployee?.id || null;
    payload.hr_returned_at   = null;
    payload.hr_returned_by   = null;
    payload.hr_rejection_note = null;
  }

  let err;
  if (id) {
    ({ error: err } = await sb.from('disciplinary_actions').update(payload).eq('id', id));
  } else {
    ({ error: err } = await sb.from('disciplinary_actions').insert(payload));
  }
  if (err) { alert('Save failed: ' + err.message); return; }

  // On submit, notify managers/HR so it lands in the Discipline approval tab.
  if (action === 'submit') {
    try {
      const subject = employees.find(e => e.id === empId);
      const recipients = employees.filter(e =>
        e.isActive !== false &&
        ['manager','Manager','owner','Owner','admin','Admin'].includes(e.permissionLevel) &&
        e.id !== currentEmployee?.id);
      if (recipients.length) {
        const rows = recipients.map(rcp => ({
          employee_id: rcp.id, proj_id: null, msg_id: null,
          from_name: currentEmployee?.name || 'Supervisor', from_initials: currentEmployee?.initials || 'S', from_color: currentEmployee?.color || '#888',
          preview: `📤 ${currentEmployee?.name || 'A supervisor'} submitted a disciplinary action for ${subject?.name || 'an employee'} for your approval||empHr:${empId}`,
          is_read: false, created_at: new Date().toISOString(),
        }));
        await sb.from('chatter_notifs').insert(rows);
      }
    } catch (e) { console.warn('discipline-submit notif failed:', e); }
  }

  document.getElementById('discModal')?.remove();
  delete hrRecordsCache[empId];
  await _loadHrRecordsTab(empId, employees.find(e => e.id === empId));
  if (typeof window._myTeamAfterSave === 'function') { try { window._myTeamAfterSave(empId); } catch(_e) {} }
  toast(action === 'submit' ? '📤 Disciplinary action submitted to HR'
        : action === 'draft' ? (id ? '✓ Draft updated' : '✓ Draft saved')
        : (id ? '✓ Action updated' : '✓ Action created'));
}

// ============================================================================
// Phase 4 — Time-off summary (read-only, shared with My Team)
// ----------------------------------------------------------------------------
// Faithful reproduction of the vacation/sick bank math in showEmpProfile, factored
// into a pure read-only helper so the My Team panel shows the SAME numbers as the
// employee card. Reuses the exact same helpers (getTimeOffUsed, getVacationAllotment,
// getQuarterlyAccrual, _sickAllotmentAsOf, _collectSickEntriesInRange, _dropIsCreditable),
// which read the globally-loaded tsData. Returns hours.
// ============================================================================
function _computeTimeOffSummary(emp, annivOffset) {
  annivOffset = annivOffset || 0;
  if (!emp) return null;
  const year = new Date().getFullYear() + annivOffset;
  const today = new Date();
  const _annivRange = (() => {
    if (!emp.hireDate) return null;
    const hire = new Date(emp.hireDate + 'T00:00:00');
    const now = new Date();
    let annivStart = new Date(hire); annivStart.setFullYear(now.getFullYear());
    if (annivStart > now) annivStart.setFullYear(now.getFullYear() - 1);
    annivStart.setFullYear(annivStart.getFullYear() + annivOffset);
    const annivEnd = new Date(annivStart); annivEnd.setFullYear(annivStart.getFullYear() + 1);
    return { start: annivStart, end: annivEnd };
  })();
  // Pre-settled window handling -- see matching comment in the employee-card
  // renderer above. Mirrors that logic so My Team shows the same numbers.
  const _preSettled = !!(emp.lastAccrualDate && new Date(emp.lastAccrualDate + 'T00:00:00') > new Date());
  const _effectiveAnnivRange = (_preSettled && _annivRange) ? { start: new Date(), end: _annivRange.end } : _annivRange;
  const isPartTime = emp.empType === 'parttime';
  const usedStart = isPartTime ? new Date(year, 0, 1) : _effectiveAnnivRange?.start;
  const usedEnd   = isPartTime ? new Date(year + 1, 0, 1) : _effectiveAnnivRange?.end;
  const used = getTimeOffUsed(emp.id, year, usedStart, usedEnd);
  const vacAccrued = _preSettled ? 0 : getQuarterlyAccrual(emp.hireDate, _annivRange?.start, emp);
  const vacOpeningBalance = emp.vacBank || 0;

  let sickAllotment = 0;
  const sickOpeningBalance = emp.sickBank || 0;
  if (isPartTime) {
    sickAllotment = sickOpeningBalance + getPartTimeSickAccrued(emp.id, new Date().getFullYear());
  } else if (emp.hireDate && _effectiveAnnivRange) {
    sickAllotment = _sickAllotmentAsOf(today, sickOpeningBalance, _effectiveAnnivRange, emp);
  } else {
    if (today >= new Date(year, 0, 1)) sickAllotment += 24;
    if (today >= new Date(year, 4, 1)) sickAllotment += 24;
  }

  const _isFirstYearFT = isInFirstYear(emp.hireDate) && !isPartTime;
  let _rawSickOverage, _bankUsedTotal;
  if (!isPartTime && emp.hireDate && _effectiveAnnivRange && !_isFirstYearFT) {
    const _sickEntries = _collectSickEntriesInRange(emp.id, _effectiveAnnivRange);
    let _bankUsedRunning = 0, _overageRunning = 0;
    _sickEntries.forEach(e => {
      const entryDate = new Date(e.date + 'T00:00:00');
      const allotAsOf = _sickAllotmentAsOf(entryDate, sickOpeningBalance, _effectiveAnnivRange, emp);
      // Covered by the bank as of that day, but never more than 48h used this year
      const cap = Math.max(0, Math.min(allotAsOf, SICK_YEAR_USE_CAP) - _bankUsedRunning);
      const bankHrs = Math.min(e.hrs, cap);
      _bankUsedRunning += bankHrs;
      _overageRunning  += (e.hrs - bankHrs);
    });
    _rawSickOverage = _overageRunning;
    _bankUsedTotal  = _bankUsedRunning;
  } else {
    _rawSickOverage = Math.max(0, used.sick - sickAllotment);
    _bankUsedTotal  = Math.max(0, used.sick - _rawSickOverage);
  }

  const sickBankBalance = (() => {
    if (isPartTime) return Math.max(0, sickAllotment - _bankUsedTotal);
    if (!emp.hireDate || !_effectiveAnnivRange) return sickOpeningBalance - _bankUsedTotal;
    let running = sickOpeningBalance;
    const annivStart = _effectiveAnnivRange.start, annivEnd = _effectiveAnnivRange.end;
    for (let y = annivStart.getFullYear(); y <= annivEnd.getFullYear(); y++) {
      for (const mo of [0, 4]) {
        const drop = new Date(y, mo, 1);
        if (drop > annivStart && drop <= annivEnd && drop <= today && _dropIsCreditable(emp, drop)) running += 24;
      }
    }
    return Math.max(0, running - _bankUsedTotal);
  })();

  let sickOverage;
  if (_isFirstYearFT) {
    let futureSickCapacity = 0;
    if (_annivRange) {
      const annivStart = _annivRange.start, annivEnd = _annivRange.end;
      for (let y = annivStart.getFullYear(); y <= annivEnd.getFullYear(); y++) {
        for (const mo of [0, 4]) {
          const drop = new Date(y, mo, 1);
          if (drop > annivStart && drop <= annivEnd && drop > today && _dropIsCreditable(emp, drop)) futureSickCapacity += 24;
        }
      }
    }
    sickOverage = Math.max(0, _rawSickOverage - futureSickCapacity);
  } else {
    sickOverage = _rawSickOverage;
  }
  const vacBankBalance = vacOpeningBalance + vacAccrued - (used.vacation + sickOverage);

  return {
    vacBankBalance, sickBankBalance,
    usedVacation: used.vacation || 0,
    usedSick: used.sick || 0,
    isPartTime,
  };
}

// ============================================================================
// Phase 4 — Disciplinary approval queue (Discipline tab in the Approvals panel)
// ----------------------------------------------------------------------------
// Mirror of the review approval flow: managers/HR approve a supervisor-submitted
// disciplinary action (auto-posts to the employee) or return it with a note.
// ============================================================================
let _cachedPendingDisciplineCount = 0;

async function _fetchPendingDisciplineCount() {
  if (typeof isManager !== 'function' || !isManager()) return 0;
  try {
    const { count, error } = await sb.from('disciplinary_actions')
      .select('id', { count: 'exact', head: true })
      .not('submitted_for_approval_at', 'is', null)
      .is('hr_approved_at', null);
    if (error) { console.warn('[approvals] discipline count error:', error.message); return 0; }
    _cachedPendingDisciplineCount = count || 0;
    return _cachedPendingDisciplineCount;
  } catch (e) { console.warn('[approvals] discipline count exception:', e); return 0; }
}

async function _renderApprovalsDisciplineTab() {
  const content = document.getElementById('approvalsTabContent');
  if (!content) return;
  content.innerHTML = `<div style="font-size:13px;color:var(--muted)">Loading…</div>`;

  let pending = [], approved = [];
  try {
    const [pRes, aRes] = await Promise.all([
      sb.from('disciplinary_actions').select('*').not('submitted_for_approval_at', 'is', null).is('hr_approved_at', null).order('submitted_for_approval_at', { ascending: true }),
      sb.from('disciplinary_actions').select('*').not('hr_approved_at', 'is', null).order('hr_approved_at', { ascending: false }).limit(10),
    ]);
    if (pRes.error) throw pRes.error;
    pending  = pRes.data || [];
    approved = aRes.data || [];
  } catch (err) {
    content.innerHTML = `<div style="padding:14px;color:var(--red);font-size:13px">Could not load disciplinary actions: ${(err.message || err)}</div>`;
    return;
  }
  _cachedPendingDisciplineCount = pending.length;
  window._apprDiscipline = [...pending, ...approved];

  const empName = (id) => { const e = employees.find(x => x.id === id); return e ? e.name : 'Employee'; };
  const fmt     = (d)  => (typeof _hrFmtDate === 'function') ? _hrFmtDate(d) : d;
  const esc     = (s)  => String(s == null ? '' : s).replace(/</g, '&lt;');
  const tierOf  = (k)  => (typeof _hrTier === 'function') ? (_hrTier(k).label || k) : k;
  const catOf   = (k)  => (typeof _hrCategory === 'function') ? (_hrCategory(k).label || k) : k;

  const pendingHtml = pending.length === 0
    ? `<div style="font-size:13px;color:var(--muted);font-style:italic">Nothing waiting for approval.</div>`
    : pending.map(d => `
        <div style="border:1px solid var(--border);border-radius:10px;padding:14px 16px;margin-bottom:10px;background:var(--surface)">
          <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap">
            <div style="flex:1;min-width:200px">
              <div style="font-size:13.5px;font-weight:600;color:var(--text)">${esc(empName(d.employee_id))}</div>
              <div style="font-size:11.5px;color:var(--muted);margin-top:2px">${esc(tierOf(d.tier))} · ${esc(catOf(d.category))} · ${fmt(d.incident_date)}</div>
            </div>
          </div>
          <div style="display:flex;gap:8px;margin-top:12px;flex-wrap:wrap;align-items:center">
            <button onclick="_apprOpenDiscipline('${d.employee_id}','${d.id}')" style="background:var(--surface2);border:1px solid var(--border);border-radius:6px;padding:5px 12px;font-size:12px;color:var(--text);cursor:pointer">👁 Open</button>
            <button onclick="approveDiscipline('${d.id}','${d.employee_id}')" style="background:rgba(76,175,125,0.15);border:1px solid #4caf7d;border-radius:6px;padding:5px 12px;font-size:12px;color:#4caf7d;cursor:pointer;font-weight:600">✓ Approve &amp; Post</button>
            <button onclick="showDiscReturnInput('${d.id}')" style="background:transparent;border:1px solid rgba(224,92,92,0.4);border-radius:6px;padding:5px 12px;font-size:12px;color:#e05c5c;cursor:pointer">↩ Return</button>
          </div>
          <div id="discReturnWrap_${d.id}" style="display:none;margin-top:10px;gap:8px;align-items:center">
            <input id="discReturnNote_${d.id}" placeholder="Reason for return (optional)…" style="flex:1;min-width:220px;background:var(--surface2);border:1px solid var(--border);border-radius:6px;padding:6px 10px;font-size:12px;color:var(--text);font-family:'DM Sans',sans-serif;outline:none" />
            <button onclick="confirmReturnDiscipline('${d.id}','${d.employee_id}')" style="background:rgba(224,92,92,0.15);border:1px solid #e05c5c;border-radius:6px;padding:6px 12px;font-size:12px;color:#e05c5c;cursor:pointer;font-weight:600">Send back</button>
            <button onclick="hideDiscReturnInput('${d.id}')" style="background:var(--surface2);border:1px solid var(--border);border-radius:6px;padding:6px 12px;font-size:12px;color:var(--muted);cursor:pointer">Cancel</button>
          </div>
        </div>`).join('');

  const approvedHtml = approved.length === 0
    ? `<div style="font-size:13px;color:var(--muted);font-style:italic">No approved actions yet.</div>`
    : approved.map(d => `
        <div style="display:flex;align-items:center;gap:10px;padding:8px 0;border-bottom:1px dotted var(--border)">
          <div style="flex:1"><span style="font-size:12.5px;color:var(--text);font-weight:500">${esc(empName(d.employee_id))}</span> <span style="font-size:11.5px;color:var(--muted)">· ${esc(tierOf(d.tier))} · ${fmt(d.incident_date)}</span></div>
          <span style="font-size:11px;color:#4caf7d">✓ ${fmt(d.hr_approved_at)}</span>
        </div>`).join('');

  content.innerHTML = `
    <div style="font-size:14px;color:var(--muted);margin-bottom:14px">${pending.length} pending</div>
    <div style="background:var(--surface);border:1px solid var(--border);border-radius:12px;padding:20px;margin-bottom:20px">
      <div style="font-size:13px;font-weight:700;color:var(--text);margin-bottom:12px">⏳ Pending Approval</div>
      ${pendingHtml}
    </div>
    <div style="background:var(--surface);border:1px solid var(--border);border-radius:12px;padding:20px">
      <div style="font-size:13px;font-weight:700;color:var(--text);margin-bottom:12px">📋 Recently Approved</div>
      ${approvedHtml}
    </div>`;
}

function _apprOpenDiscipline(empId, id) {
  if (typeof hrRecordsCache !== 'undefined' && Array.isArray(window._apprDiscipline)) {
    hrRecordsCache[empId] = hrRecordsCache[empId] || { reviews: [], discipline: [] };
    hrRecordsCache[empId].discipline = window._apprDiscipline.filter(d => d.employee_id === empId);
  }
  if (typeof openDisciplineModal === 'function') openDisciplineModal(empId, id);
}

function showDiscReturnInput(id) { const w = document.getElementById('discReturnWrap_' + id); if (w) { w.style.display = 'flex'; document.getElementById('discReturnNote_' + id)?.focus(); } }
function hideDiscReturnInput(id) { const w = document.getElementById('discReturnWrap_' + id); if (w) w.style.display = 'none'; }

async function approveDiscipline(id, empId) {
  const now = new Date().toISOString();
  const me  = currentEmployee?.id || null;
  const { error } = await sb.from('disciplinary_actions').update({
    hr_approved_at: now, hr_approved_by: me,
    released_to_employee_at: now, released_by: me,
    hr_returned_at: null, hr_returned_by: null, hr_rejection_note: null,
  }).eq('id', id);
  if (error) { alert('Approve failed: ' + error.message); return; }
  try {
    const subj = employees.find(e => e.id === empId);
    const rows = [{
      employee_id: empId, proj_id: null, msg_id: null,
      from_name: currentEmployee?.name || 'HR', from_initials: currentEmployee?.initials || 'HR', from_color: currentEmployee?.color || '#888',
      preview: `⚠️ A disciplinary record has been posted to your file. Please review and acknowledge.||myinfo:hrrecords`,
      is_read: false, created_at: now,
    }];
    if (subj && subj.approverId && subj.approverId !== me) {
      rows.push({
        employee_id: subj.approverId, proj_id: null, msg_id: null,
        from_name: currentEmployee?.name || 'HR', from_initials: currentEmployee?.initials || 'HR', from_color: currentEmployee?.color || '#888',
        preview: `✓ Disciplinary action for ${subj.name} approved and posted.||empHr:${empId}`,
        is_read: false, created_at: now,
      });
    }
    await sb.from('chatter_notifs').insert(rows);
  } catch (e) { console.warn('discipline approve notif failed:', e); }
  if (typeof hrRecordsCache !== 'undefined') delete hrRecordsCache[empId];
  toast('✓ Disciplinary action approved and posted');
  if (typeof renderApprovalsPanel === 'function') renderApprovalsPanel();
  if (typeof updateApprovalsBadge === 'function') updateApprovalsBadge();
}

async function confirmReturnDiscipline(id, empId) {
  const note = (document.getElementById('discReturnNote_' + id)?.value || '').trim();
  const now  = new Date().toISOString();
  const { error } = await sb.from('disciplinary_actions').update({
    hr_returned_at: now, hr_returned_by: currentEmployee?.id || null,
    hr_rejection_note: note || null,
    submitted_for_approval_at: null, submitted_by: null,
  }).eq('id', id);
  if (error) { alert('Return failed: ' + error.message); return; }
  try {
    const subj = employees.find(e => e.id === empId);
    if (subj && subj.approverId && subj.approverId !== currentEmployee?.id) {
      await sb.from('chatter_notifs').insert([{
        employee_id: subj.approverId, proj_id: null, msg_id: null,
        from_name: currentEmployee?.name || 'HR', from_initials: currentEmployee?.initials || 'HR', from_color: currentEmployee?.color || '#888',
        preview: `↩ Disciplinary action for ${subj.name} was returned${note ? ': ' + note : ''}. Please revise and resubmit.||empHr:${empId}`,
        is_read: false, created_at: now,
      }]);
    }
  } catch (e) { console.warn('discipline return notif failed:', e); }
  if (typeof hrRecordsCache !== 'undefined') delete hrRecordsCache[empId];
  toast('↩ Disciplinary action returned to supervisor');
  if (typeof renderApprovalsPanel === 'function') renderApprovalsPanel();
  if (typeof updateApprovalsBadge === 'function') updateApprovalsBadge();
}
