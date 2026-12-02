import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";

// ============================================================================
// accrual-rollover
// ----------------------------------------------------------------------------
// Replaces the manual "someone updates vac_bank/sick_bank by hand" process for
// BOTH full-time and part-time employees. Runs daily.
//
// FULL-TIME (anniversary-year based) -- policy confirmed with Linda, Dec 2026:
//   - Vacation: first-year 80h lump sum, or the year's full quarterly
//     allotment (5-year/8h-per-year bump, capped at 120h/year earned)
//   - Vacation CARRYOVER is capped at 120h: whatever is over 120h at the
//     anniversary is lost (handbook 7.9 -- use it or lose it)
//   - Sick: +24h for each of Jan 1 / May 1 that fell in the window. The sick
//     bank is UNCAPPED and keeps growing.
//   - The bank covers sick days, judged day by day against what was in the
//     bank on that date, but no more than 48h of sick can be USED in one
//     anniversary year. Sick beyond that (or beyond the bank) spills to
//     vacation (no payback once sick is accrued)
//
// PART-TIME (calendar-year based, no vacation benefit):
//   - Sick accrues at 1h per 30h actually worked (project hours + non-PTO
//     overhead categories), capped at 40h of NEW accrual per calendar year --
//     mirrors getPartTimeSickAccrued() in employees.js exactly
//   - Subtracts actual Sick usage logged during that calendar year
//   - No clawback: existing balance is never reduced by the accrual step
//
// Writes results straight to vac_bank/sick_bank, advances last_accrual_date,
// logs to activity_log. Loops per employee in case more than one window has
// passed since the last run.
// ============================================================================

const SICK_CATS = ["Sick", "Sick Time", "\u2B21 Sick Time"];
const SICK_YEAR_USE_CAP = 48;   // max sick hours usable per anniversary year
const VAC_CARRYOVER_CAP = 120;  // max vacation hours carried to the next anniversary year
const NON_WORK_CATS = ["Sick", "Sick Time", "Vacation Time", "Personal Time", "Holiday", "Snow Day"];

function ymd(d: Date) { return d.toISOString().slice(0, 10); }

function addYears(d: Date, n: number) {
  const nd = new Date(d);
  nd.setFullYear(nd.getFullYear() + n);
  return nd;
}

function vacationAllotmentForYearsOfService(years: number) {
  if (years < 5) return 80;
  return Math.min(120, 80 + Math.floor(years - 5) * 8);
}

function normalizeCat(cat: string) {
  return (cat || "").replace(/^\d+-/, "").replace(/^\u2B21\s*/, "").trim();
}

Deno.serve(async (req: Request) => {
  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const sb = createClient(supabaseUrl, serviceKey);

    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const { data: employees, error: empErr } = await sb
      .from("employees")
      .select("id,name,hire_date,vac_bank,sick_bank,last_accrual_date,employment_type,is_active")
      .eq("is_active", true)
      .in("employment_type", ["fulltime", "parttime"])
      .not("last_accrual_date", "is", null);

    if (empErr) throw empErr;

    const results: any[] = [];

    for (const emp of employees ?? []) {
      let lastAccrual = new Date(emp.last_accrual_date + "T00:00:00");
      let vac = parseFloat(emp.vac_bank) || 0;
      let sick = parseFloat(emp.sick_bank) || 0;
      let changed = false;
      let guard = 0;

      if (emp.employment_type === "parttime") {
        // ---- PART-TIME: calendar-year windows, hours-worked-based sick accrual ----
        while (true) {
          guard++;
          if (guard > 10) break;
          const windowEnd = addYears(lastAccrual, 1);
          if (windowEnd > today) break;
          const windowStart = lastAccrual;

          const { data: entries, error: tsErr } = await sb
            .from("timesheet_entries")
            .select("week_start,is_overhead,overhead_cat,hours_json")
            .eq("employee_id", emp.id)
            .gte("week_start", ymd(new Date(windowStart.getTime() - 7 * 24 * 60 * 60 * 1000)))
            .lt("week_start", ymd(windowEnd));
          if (tsErr) throw tsErr;

          let hoursWorked = 0;
          let sickUsed = 0;

          for (const row of entries ?? []) {
            const weekStart = new Date(row.week_start + "T00:00:00");
            let hrsObj: Record<string, unknown> = {};
            try { hrsObj = JSON.parse(row.hours_json); } catch { continue; }
            const cat = normalizeCat(row.overhead_cat || "");
            const isSickCat = row.is_overhead && SICK_CATS.some(c => cat.includes(c));
            const isNonWorkCat = row.is_overhead && NON_WORK_CATS.some(c => cat.includes(c));

            for (const [dayIdx, hrsRaw] of Object.entries(hrsObj)) {
              const hrs = parseFloat(String(hrsRaw)) || 0;
              if (hrs <= 0) continue;
              const d = new Date(weekStart);
              d.setDate(d.getDate() + parseInt(dayIdx, 10));
              if (d < windowStart || d >= windowEnd) continue;
              if (isSickCat) sickUsed += hrs;
              if (!isNonWorkCat) hoursWorked += hrs; // project hours OR non-PTO overhead
            }
          }

          const sickAccrued = Math.min(40, Math.floor(hoursWorked / 30));
          sick = Math.max(0, sick + sickAccrued - sickUsed);
          lastAccrual = windowEnd;
          changed = true;
        }
      } else {
        // ---- FULL-TIME: anniversary-year windows ----
        if (!emp.hire_date) continue;
        const hire = new Date(emp.hire_date + "T00:00:00");

        while (true) {
          guard++;
          if (guard > 15) break;
          const windowEnd = addYears(lastAccrual, 1);
          if (windowEnd > today) break;
          const windowStart = lastAccrual;
          const isFirstYearClose = windowStart.getTime() === hire.getTime();

          if (isFirstYearClose) {
            vac += 80;
          } else {
            const yearsAtClose = (windowEnd.getTime() - hire.getTime()) / (365.25 * 24 * 60 * 60 * 1000);
            vac += vacationAllotmentForYearsOfService(yearsAtClose);
          }

          const dropDates: Date[] = [];
          for (let y = windowStart.getFullYear(); y <= windowEnd.getFullYear(); y++) {
            for (const [mo, day] of [[0, 1], [4, 1]] as [number, number][]) {
              const d = new Date(y, mo, day);
              if (d > windowStart && d <= windowEnd) dropDates.push(d);
            }
          }
          // Drop dates in this window, kept so the walk below can tell what
          // was in the bank on each sick day. The bank is uncapped: every drop
          // adds the full 24h (matches _sickAllotmentAsOf in employees.js).
          dropDates.sort((a, b) => a.getTime() - b.getTime());
          const sickOpening = sick;
          const bankAsOf = (d: Date) => sickOpening + 24 * dropDates.filter(x => x <= d).length;

          const bufferStart = new Date(windowStart.getTime() - 7 * 24 * 60 * 60 * 1000);
          const { data: entries, error: tsErr } = await sb
            .from("timesheet_entries")
            .select("week_start,overhead_cat,hours_json")
            .eq("employee_id", emp.id)
            .eq("is_overhead", true)
            .gte("week_start", ymd(bufferStart))
            .lt("week_start", ymd(windowEnd));
          if (tsErr) throw tsErr;

          let usedVac = 0;
          const sickByDate: { date: Date; hrs: number }[] = [];

          for (const row of entries ?? []) {
            const weekStart = new Date(row.week_start + "T00:00:00");
            let hrsObj: Record<string, unknown> = {};
            try { hrsObj = JSON.parse(row.hours_json); } catch { continue; }
            const isSick = SICK_CATS.includes(row.overhead_cat);
            const isVac = row.overhead_cat === "Vacation Time";
            if (!isSick && !isVac) continue;
            for (const [dayIdx, hrsRaw] of Object.entries(hrsObj)) {
              const hrs = parseFloat(String(hrsRaw)) || 0;
              if (hrs <= 0) continue;
              const d = new Date(weekStart);
              d.setDate(d.getDate() + parseInt(dayIdx, 10));
              if (d < windowStart || d >= windowEnd) continue;
              if (isVac) usedVac += hrs;
              if (isSick) sickByDate.push({ date: d, hrs });
            }
          }

          // Chronological walk: each sick day is covered by what was in the bank
          // on that date, but no more than SICK_YEAR_USE_CAP hours a year.
          // Anything past either limit spills to vacation. Matches the overage
          // walks in employees.js exactly.
          sickByDate.sort((a, b) => a.date.getTime() - b.date.getTime());
          let bankUsedRunning = 0;
          let sickOverageTotal = 0;
          for (const e of sickByDate) {
            const cap = Math.max(0, Math.min(bankAsOf(e.date), SICK_YEAR_USE_CAP) - bankUsedRunning);
            const bankHrs = Math.min(e.hrs, cap);
            const overageHrs = e.hrs - bankHrs;
            bankUsedRunning += bankHrs;
            sickOverageTotal += overageHrs;
          }
          sick = Math.max(0, sickOpening + 24 * dropDates.length - bankUsedRunning);

          vac -= (usedVac + sickOverageTotal);
          // Carryover cap: only 120h moves into the next anniversary year.
          // A negative balance (overdrawn) is carried as-is.
          if (vac > VAC_CARRYOVER_CAP) vac = VAC_CARRYOVER_CAP;
          lastAccrual = windowEnd;
          changed = true;
        }
      }

      if (changed) {
        const newVac = Math.round(vac * 100) / 100;
        const newSick = Math.round(sick * 100) / 100;

        const { error: updErr } = await sb
          .from("employees")
          .update({ vac_bank: newVac, sick_bank: newSick, last_accrual_date: ymd(lastAccrual) })
          .eq("id", emp.id);
        if (updErr) throw updErr;

        await sb.from("activity_log").insert([
          { employee_id: emp.id, employee_name: emp.name, record_type: "employees", record_id: emp.id, record_label: emp.name, field_changed: "vac_bank", old_value: String(emp.vac_bank), new_value: String(newVac) },
          { employee_id: emp.id, employee_name: emp.name, record_type: "employees", record_id: emp.id, record_label: emp.name, field_changed: "sick_bank", old_value: String(emp.sick_bank), new_value: String(newSick) },
        ]);

        results.push({ id: emp.id, name: emp.name, employment_type: emp.employment_type, vac_bank: newVac, sick_bank: newSick, last_accrual_date: ymd(lastAccrual) });
      }
    }

    return new Response(JSON.stringify({ processed: results.length, results }), {
      headers: { "Content-Type": "application/json" },
    });
  } catch (err) {
    return new Response(JSON.stringify({ error: String(err) }), {
      status: 500,
      headers: { "Content-Type": "application/json" },
    });
  }
});