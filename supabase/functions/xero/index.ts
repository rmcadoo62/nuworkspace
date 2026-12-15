import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";

// ============================================================================
// xero  —  NUWorkspace <-> Xero (NU Laboratories, Inc. only)
// ----------------------------------------------------------------------------
// Deploy with Verify JWT OFF. Xero's redirect after approval arrives here as a
// plain browser GET with no Supabase login, so the gateway check can't be on.
// Every other entry point checks the caller itself, FIRST, before doing
// anything:
//
//   GET  ?code=&state=        Xero callback. Only accepted with a state value
//                             this function issued in the last 10 minutes.
//   POST {action:'keepalive'} Daily pg_cron ping. Needs the x-cron-key header,
//                             which must match xero_connection.cron_key.
//   POST {action:...}         Everything else. Needs a NUWorkspace login whose
//                             role has manage_xero ticked.
//
// Tokens live only in public.xero_connection (RLS on, no policies: only this
// function's service role can read it). The browser never sees a Xero token.
//
//   POST {action:'sync_contacts'} with x-cron-key: nightly client sync (pg_cron).
//   POST {action:'push_invoices'} with x-cron-key: nightly invoice push 04:37 UTC
//        (11:37 pm Eastern). Manually: create_invoices or manage_xero.
//   POST {action:'void_invoice_xero', invoiceId}: voids it in Xero (needs
//        void_invoices); the browser then calls SQL void_invoice() for Workspace.
//
// Later features (invoice push, bills, cash) add actions here and
// call xeroFetch(), which handles token refresh.
// ============================================================================

const SUPABASE_URL   = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY    = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const CLIENT_ID      = Deno.env.get("XERO_CLIENT_ID") ?? "";
const CLIENT_SECRET  = Deno.env.get("XERO_CLIENT_SECRET") ?? "";
const RESEND_API_KEY = Deno.env.get("RESEND_API_KEY") ?? "";

// Must match the Redirect URI on the Xero developer app exactly.
const REDIRECT_URI = "https://swuuxzmgmldvvomsgmjf.supabase.co/functions/v1/xero";
const APP_URL      = "https://workspace.nulabs.com";
// Where the callback may send the browser back to (production + local dev).
const ALLOWED_RETURN = [APP_URL, "http://localhost:8000", "http://127.0.0.1:8000"];

const SCOPES = [
  "openid", "profile", "email", "offline_access",
  "accounting.contacts",
  "accounting.invoices",          // sales invoices, bills, credit notes, POs
  "accounting.payments",
  "accounting.attachments",
  "accounting.settings",          // chart of accounts, tracking categories, branding
  "accounting.banktransactions.read",
  "accounting.reports.banksummary.read",
  "accounting.reports.aged.read",
  "accounting.reports.tenninetynine.read", // 1099 report (LEC, Leoni, M&M)
].join(" ");

const TOKEN_URL  = "https://identity.xero.com/connect/token";
const REVOKE_URL = "https://identity.xero.com/connect/revocation";
const AUTH_URL   = "https://login.xero.com/identity/connect/authorize";
const API_BASE   = "https://api.xero.com";

const CAPABILITY = "manage_xero";
const STATE_TTL_MS = 10 * 60 * 1000;

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-cron-key",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function redirect(url: string) {
  return new Response(null, { status: 302, headers: { Location: url } });
}

function returnUrl(base: string, params: Record<string, string>) {
  const u = new URL(ALLOWED_RETURN.includes(base) ? base : APP_URL);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  u.hash = "setup";
  return u.toString();
}

const db = () => createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false } });

// ── Caller checks ───────────────────────────────────────────────────────────

// Returns the employee row if the bearer token is a real NUWorkspace login
// whose role has manage_xero; otherwise null. Fails closed on any error.
async function requireXeroAdmin(sb: any, req: Request) {
  return await requireCaps(sb, req, [CAPABILITY]);
}

// Same check for any of the listed capabilities (invoice push / void).
async function requireCaps(sb: any, req: Request, caps: string[]) {
  try {
    const auth = req.headers.get("Authorization") || "";
    const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
    if (!token) return null;
    const { data: userData, error: userErr } = await sb.auth.getUser(token);
    const email = userData?.user?.email?.trim().toLowerCase();
    if (userErr || !email) return null;

    const { data: emps } = await sb.from("employees")
      .select("id, name, email, role_id")
      .ilike("email", email);
    const emp = (emps || []).find((e: any) => (e.email || "").trim().toLowerCase() === email);
    if (!emp || !emp.role_id) return null;

    const { data: role } = await sb.from("permission_roles")
      .select("id, capabilities").eq("id", emp.role_id).maybeSingle();
    if (!role || !role.capabilities || !caps.some((k) => role.capabilities[k] === true)) return null;
    return emp;
  } catch (e) {
    console.error("auth check failed:", e);
    return null;
  }
}

async function cronKeyOk(sb: any, req: Request) {
  const given = req.headers.get("x-cron-key") || "";
  if (!given) return false;
  const { data } = await sb.from("xero_connection").select("cron_key").eq("id", 1).maybeSingle();
  return !!(data && data.cron_key && data.cron_key === given);
}

// ── Token handling ──────────────────────────────────────────────────────────

function basicAuth() {
  return "Basic " + btoa(`${CLIENT_ID}:${CLIENT_SECRET}`);
}

async function tokenRequest(params: Record<string, string>) {
  const res = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { Authorization: basicAuth(), "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params).toString(),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = body.error_description || body.error || `HTTP ${res.status}`;
    const err = new Error(`Xero token request failed: ${msg}`) as any;
    err.xeroError = body.error || "";
    throw err;
  }
  return body as { access_token: string; refresh_token: string; expires_in: number; scope?: string };
}

async function readConn(sb: any) {
  const { data, error } = await sb.from("xero_connection").select("*").eq("id", 1).maybeSingle();
  if (error) throw error;
  return data;
}

async function markError(sb: any, message: string) {
  await sb.from("xero_connection")
    .update({ status: "error", last_error: message, refreshing_until: null, updated_at: new Date().toISOString() })
    .eq("id", 1);
}

// Refresh the tokens. Only one caller refreshes at a time: Xero hands back a
// new refresh token every time, so two refreshes racing can end the login.
async function refreshTokens(sb: any) {
  const now = new Date();
  const lockUntil = new Date(now.getTime() + 30_000).toISOString();
  const { data: claimed } = await sb.from("xero_connection")
    .update({ refreshing_until: lockUntil })
    .eq("id", 1)
    .or(`refreshing_until.is.null,refreshing_until.lt.${now.toISOString()}`)
    .select("*");

  if (!claimed || !claimed.length) {
    // Someone else is refreshing; wait for their result.
    for (let i = 0; i < 8; i++) {
      await new Promise((r) => setTimeout(r, 1500));
      const c = await readConn(sb);
      if (!c.refreshing_until || new Date(c.refreshing_until) < new Date()) return c;
    }
    throw new Error("Timed out waiting for another Xero token refresh");
  }

  const conn = claimed[0];
  if (!conn.refresh_token) {
    await sb.from("xero_connection").update({ refreshing_until: null }).eq("id", 1);
    throw new Error("Not connected to Xero");
  }
  try {
    const t = await tokenRequest({ grant_type: "refresh_token", refresh_token: conn.refresh_token });
    const upd = {
      access_token: t.access_token,
      refresh_token: t.refresh_token,
      access_expires_at: new Date(Date.now() + (t.expires_in - 60) * 1000).toISOString(),
      scopes: t.scope ?? conn.scopes,
      last_refreshed_at: new Date().toISOString(),
      status: "connected",
      last_error: null,
      refreshing_until: null,
      updated_at: new Date().toISOString(),
    };
    await sb.from("xero_connection").update(upd).eq("id", 1);
    return { ...conn, ...upd };
  } catch (e: any) {
    const msg = e.xeroError === "invalid_grant"
      ? "Xero login expired or was revoked. Reconnect from Setup > Xero Connection."
      : String(e.message || e);
    await markError(sb, msg);
    throw new Error(msg);
  }
}

async function getAccessToken(sb: any, force = false) {
  let conn = await readConn(sb);
  if (!conn || !conn.refresh_token || conn.status === "disconnected") throw new Error("Not connected to Xero");
  const fresh = conn.access_token && conn.access_expires_at &&
    new Date(conn.access_expires_at).getTime() - Date.now() > 120_000;
  if (force || !fresh) conn = await refreshTokens(sb);
  return { token: conn.access_token as string, tenantId: conn.tenant_id as string };
}

// For all later features: calls the Xero API for NU Labs with a valid token.
async function xeroFetch(sb: any, path: string, init: RequestInit = {}) {
  const { token, tenantId } = await getAccessToken(sb);
  const headers = new Headers(init.headers || {});
  headers.set("Authorization", `Bearer ${token}`);
  headers.set("xero-tenant-id", tenantId);
  headers.set("Accept", "application/json");
  const res = await fetch(`${API_BASE}${path}`, { ...init, headers });
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    const msg = (body && (body.Detail || body.Message || body.title)) || `HTTP ${res.status}`;
    throw new Error(`Xero API ${path}: ${msg}`);
  }
  return body;
}

// ── Email (keepalive failures) ──────────────────────────────────────────────

async function emailXeroAdmins(sb: any, subject: string, html: string) {
  if (!RESEND_API_KEY) return;
  const { data: roles } = await sb.from("permission_roles").select("id, capabilities");
  const roleIds = (roles || []).filter((r: any) => r.capabilities && r.capabilities[CAPABILITY] === true).map((r: any) => r.id);
  if (!roleIds.length) return;
  const { data: emps } = await sb.from("employees").select("email").in("role_id", roleIds);
  const to = [...new Set((emps || []).map((e: any) => (e.email || "").trim()).filter(Boolean))];
  if (!to.length) return;
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${RESEND_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: "NULabs <notifications@mail.nulabs.com>", to, subject, html }),
  });
  if (!res.ok) console.error("Resend error:", await res.text());
}

// ── Callback (GET from Xero) ────────────────────────────────────────────────

async function handleCallback(sb: any, url: URL) {
  const state = url.searchParams.get("state") || "";
  const code = url.searchParams.get("code") || "";
  const xeroErr = url.searchParams.get("error") || "";

  let returnTo = APP_URL;
  let employeeId: string | null = null;
  if (state) {
    const { data: st } = await sb.from("xero_oauth_states").select("*").eq("state", state).maybeSingle();
    await sb.from("xero_oauth_states").delete().eq("state", state);
    if (st && Date.now() - new Date(st.created_at).getTime() < STATE_TTL_MS) {
      returnTo = st.return_to;
      employeeId = st.employee_id;
    } else {
      return redirect(returnUrl(APP_URL, { xero: "error", msg: "That Xero sign-in link expired. Click Connect again." }));
    }
  } else {
    return redirect(returnUrl(APP_URL, { xero: "error", msg: "Missing sign-in state. Click Connect again." }));
  }

  if (xeroErr) {
    const desc = url.searchParams.get("error_description") || xeroErr;
    return redirect(returnUrl(returnTo, { xero: "error", msg: `Xero said: ${desc}` }));
  }
  if (!code) return redirect(returnUrl(returnTo, { xero: "error", msg: "Xero returned no code." }));

  try {
    const t = await tokenRequest({ grant_type: "authorization_code", code, redirect_uri: REDIRECT_URI });
    const cRes = await fetch(`${API_BASE}/connections`, {
      headers: { Authorization: `Bearer ${t.access_token}`, "Content-Type": "application/json" },
    });
    const conns = await cRes.json().catch(() => []);
    const orgs = (Array.isArray(conns) ? conns : []).filter((c: any) => c.tenantType === "ORGANISATION");
    if (!orgs.length) throw new Error("No Xero organisation was connected.");
    // Free plan allows one connection; if there were ever more, take the newest.
    orgs.sort((a: any, b: any) => String(b.createdDateUtc || "").localeCompare(String(a.createdDateUtc || "")));
    const org = orgs[0];

    const nowIso = new Date().toISOString();
    const { error } = await sb.from("xero_connection").update({
      status: "connected",
      tenant_id: org.tenantId,
      tenant_name: org.tenantName,
      xero_connection_id: org.id,
      access_token: t.access_token,
      refresh_token: t.refresh_token,
      access_expires_at: new Date(Date.now() + (t.expires_in - 60) * 1000).toISOString(),
      scopes: t.scope ?? SCOPES,
      connected_by: employeeId,
      connected_at: nowIso,
      last_refreshed_at: nowIso,
      last_error: null,
      refreshing_until: null,
      updated_at: nowIso,
    }).eq("id", 1);
    if (error) throw error;
    return redirect(returnUrl(returnTo, { xero: "connected" }));
  } catch (e: any) {
    console.error("callback failed:", e);
    return redirect(returnUrl(returnTo, { xero: "error", msg: String(e.message || e).slice(0, 300) }));
  }
}

// ── Actions ─────────────────────────────────────────────────────────────────

async function actionStart(sb: any, emp: any, body: any) {
  if (!CLIENT_ID || !CLIENT_SECRET) return json({ error: "XERO_CLIENT_ID / XERO_CLIENT_SECRET are not set in Edge Function secrets." }, 500);
  const returnTo = ALLOWED_RETURN.includes(body.returnTo) ? body.returnTo : APP_URL;
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  const state = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

  await sb.from("xero_oauth_states").delete().lt("created_at", new Date(Date.now() - 3600_000).toISOString());
  const { error } = await sb.from("xero_oauth_states").insert({ state, employee_id: emp.id, return_to: returnTo });
  if (error) return json({ error: error.message }, 500);

  const u = new URL(AUTH_URL);
  u.searchParams.set("response_type", "code");
  u.searchParams.set("client_id", CLIENT_ID);
  u.searchParams.set("redirect_uri", REDIRECT_URI);
  u.searchParams.set("scope", SCOPES);
  u.searchParams.set("state", state);
  return json({ url: u.toString() });
}

async function actionStatus(sb: any) {
  const c = await readConn(sb);
  let connectedByName: string | null = null;
  if (c && c.connected_by) {
    const { data } = await sb.from("employees").select("name").eq("id", c.connected_by).maybeSingle();
    connectedByName = data?.name ?? null;
  }
  return json({
    status: c?.status ?? "disconnected",
    tenantName: c?.tenant_name ?? null,
    tenantId: c?.tenant_id ?? null,
    connectedAt: c?.connected_at ?? null,
    connectedByName,
    lastRefreshedAt: c?.last_refreshed_at ?? null,
    lastKeepaliveAt: c?.last_keepalive_at ?? null,
    lastError: c?.last_error ?? null,
    scopes: c?.scopes ?? null,
    contactSyncEnabled: !!c?.contact_sync_enabled,
    lastContactSyncAt: c?.last_contact_sync_at ?? null,
    lastContactSyncSummary: c?.last_contact_sync_summary ?? null,
  });
}

async function actionTest(sb: any) {
  const body = await xeroFetch(sb, "/api.xro/2.0/Organisation");
  const org = body?.Organisations?.[0] || {};
  return json({ ok: true, name: org.Name, legalName: org.LegalName, baseCurrency: org.BaseCurrency });
}

async function actionDisconnect(sb: any) {
  const c = await readConn(sb);
  const notes: string[] = [];
  if (c?.refresh_token) {
    const r = await fetch(REVOKE_URL, {
      method: "POST",
      headers: { Authorization: basicAuth(), "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token: c.refresh_token }).toString(),
    });
    if (!r.ok) notes.push(`revoke: HTTP ${r.status}`);
  }
  await sb.from("xero_connection").update({
    status: "disconnected",
    access_token: null, refresh_token: null, access_expires_at: null,
    xero_connection_id: null, last_error: null, refreshing_until: null,
    updated_at: new Date().toISOString(),
  }).eq("id", 1);
  return json({ ok: true, notes });
}

async function actionKeepalive(sb: any) {
  const c = await readConn(sb);
  if (!c || c.status === "disconnected" || !c.refresh_token) return json({ ok: true, skipped: "not connected" });
  const nowIso = new Date().toISOString();
  try {
    // Force a refresh: this is what keeps an idle login from lapsing.
    await getAccessToken(sb, true);
    await xeroFetch(sb, "/api.xro/2.0/Organisation");
    await sb.from("xero_connection").update({ last_keepalive_at: nowIso }).eq("id", 1);
    return json({ ok: true });
  } catch (e: any) {
    const msg = String(e.message || e);
    await sb.from("xero_connection").update({ last_keepalive_at: nowIso }).eq("id", 1);
    await markError(sb, msg);
    await emailXeroAdmins(sb, "NUWorkspace lost its Xero connection",
      `<p>The daily Xero check from NUWorkspace failed:</p><p><b>${msg.replace(/</g, "&lt;")}</b></p>` +
      `<p>Open <a href="${APP_URL}/#setup">Setup &gt; Xero Connection</a> and click Reconnect.</p>`);
    return json({ ok: false, error: msg }, 200);
  }
}

// ── Client -> Xero contact sync (Phase 2) ───────────────────────────────────
// Scope: every client that has at least one project and no Xero contact yet,
// except clients marked xero_exclude (NU Labs itself: we don't bill ourselves).
// For each: work out its Xero name (city/state added only when another client
// has the same name), then link to the one Xero contact with that name, or
// create one. Anything unclear is left unlinked with a reason
// (clients.xero_sync_error) for review in Setup > Xero Connection. Re-runs are
// safe: linked clients drop out of scope; flagged ones are retried each night.

const CONTACT_BATCH = 50;

// clients.accounting_email can hold several addresses ("a@x.com; b@x.com") or a
// portal note ("Submit online thru Coupa Supplier Portal"). Xero's contact takes
// one address: the first valid one, or blank for a portal note.
const EMAIL_RE = /^[^@\s;,]+@[^@\s;,]+\.[^@\s;,]+$/;
function firstEmail(s: unknown) {
  return String(s ?? "").split(/[;,\s]+/).map((x) => x.trim()).find((x) => EMAIL_RE.test(x)) || "";
}

function normName(s: unknown) {
  return String(s ?? "").trim().replace(/\s+/g, " ").toLowerCase();
}
function cleanName(s: unknown) {
  return String(s ?? "").trim().replace(/\s+/g, " ");
}

// Cursor-paged read (PostgREST caps a page at 1000 rows).
async function fetchAllRows(sb: any, table: string, columns: string, apply?: (q: any) => any) {
  const out: any[] = [];
  let last: string | null = null;
  for (let i = 0; i < 200; i++) {
    let q = sb.from(table).select(columns).order("id").limit(1000);
    if (apply) q = apply(q);
    if (last) q = q.gt("id", last);
    const { data, error } = await q;
    if (error) throw error;
    out.push(...(data || []));
    if (!data || data.length < 1000) break;
    last = data[data.length - 1].id;
  }
  return out;
}

async function loadXeroContacts(sb: any) {
  const all: any[] = [];
  for (let page = 1; page <= 50; page++) {
    const b = await xeroFetch(sb, `/api.xro/2.0/Contacts?page=${page}&pageSize=1000&includeArchived=true&summaryOnly=true`);
    const list = b?.Contacts || [];
    all.push(...list);
    if (list.length < 1000) break;
  }
  return all;
}

function xeroNameFor(c: any, nameCounts: Map<string, number>): { name: string | null; reason?: string } {
  const base = cleanName(c.name);
  if (!base) return { name: null, reason: "Client has no name" };
  if ((nameCounts.get(normName(base)) || 0) > 1) {
    const loc = [c.city, c.state].map((x: any) => cleanName(x)).filter(Boolean).join(", ");
    if (!loc) return { name: null, reason: "Shares its name with another client and has no city/state to tell them apart" };
    return { name: `${base} (${loc})` };
  }
  return { name: base };
}

function contactPayload(c: any, name: string) {
  const p: any = { Name: name.slice(0, 255), ContactNumber: c.id };
  if (c.address || c.city || c.state || c.zip) {
    p.Addresses = [{
      AddressType: "POBOX",
      AddressLine1: cleanName(c.address).slice(0, 500),
      City: cleanName(c.city).slice(0, 255),
      Region: cleanName(c.state).slice(0, 255),
      PostalCode: cleanName(c.zip).slice(0, 50),
    }];
  }
  if (c.phone) p.Phones = [{ PhoneType: "DEFAULT", PhoneNumber: cleanName(c.phone).slice(0, 50) }];
  const em = firstEmail(c.accounting_email);
  if (em) p.EmailAddress = em;
  return p;
}

async function syncContacts(sb: any, opts: { dryRun: boolean; clientIds?: string[] }) {
  const cols = "id, name, address, city, state, zip, phone, accounting_email, xero_email_synced, xero_contact_id, xero_exclude";
  const allClients = await fetchAllRows(sb, "clients", cols);
  const nameCounts = new Map<string, number>();
  for (const c of allClients) nameCounts.set(normName(c.name), (nameCounts.get(normName(c.name)) || 0) + 1);

  let scope: any[];
  if (opts.clientIds && opts.clientIds.length) {
    const want = new Set(opts.clientIds);
    scope = allClients.filter((c) => want.has(c.id) && !c.xero_contact_id && !c.xero_exclude);
  } else {
    const pi = await fetchAllRows(sb, "project_info", "id, client_id", (q) => q.not("client_id", "is", null));
    const withProject = new Set(pi.map((r: any) => r.client_id));
    scope = allClients.filter((c) => withProject.has(c.id) && !c.xero_contact_id && !c.xero_exclude);
  }

  const usedIds = new Set(allClients.filter((c) => c.xero_contact_id).map((c) => c.xero_contact_id));
  const xero = scope.length ? await loadXeroContacts(sb) : [];
  const byName = new Map<string, any[]>();
  for (const x of xero) {
    const k = normName(x.Name);
    if (!byName.has(k)) byName.set(k, []);
    byName.get(k)!.push(x);
  }

  // Xero names inside this run must be unique too.
  const planned = scope.map((c) => ({ c, ...xeroNameFor(c, nameCounts) }));
  const runCounts = new Map<string, number>();
  for (const p of planned) if (p.name) runCounts.set(normName(p.name), (runCounts.get(normName(p.name)) || 0) + 1);

  const link: any[] = [], create: any[] = [], flag: any[] = [];
  for (const p of planned) {
    if (!p.name) { flag.push({ c: p.c, name: null, reason: p.reason }); continue; }
    if ((runCounts.get(normName(p.name)) || 0) > 1) {
      flag.push({ c: p.c, name: p.name, reason: "Another client would get the same Xero name (same name and city)" });
      continue;
    }
    const m = byName.get(normName(p.name)) || [];
    if (m.length > 1) { flag.push({ c: p.c, name: p.name, reason: `${m.length} Xero contacts already have this name` }); continue; }
    if (m.length === 1) {
      const x = m[0];
      if (x.ContactStatus === "ARCHIVED") { flag.push({ c: p.c, name: p.name, reason: "The matching Xero contact is archived" }); continue; }
      if (usedIds.has(x.ContactID)) { flag.push({ c: p.c, name: p.name, reason: "The matching Xero contact is already linked to another client" }); continue; }
      usedIds.add(x.ContactID);
      link.push({ c: p.c, name: x.Name, xeroId: x.ContactID });
      continue;
    }
    create.push({ c: p.c, name: p.name });
  }

  const nowIso = new Date().toISOString();
  const created: any[] = [];
  if (!opts.dryRun) {
    for (let i = 0; i < create.length; i += CONTACT_BATCH) {
      const batch = create.slice(i, i + CONTACT_BATCH);
      try {
        const res = await xeroFetch(sb, "/api.xro/2.0/Contacts?summarizeErrors=false", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ Contacts: batch.map((b) => contactPayload(b.c, b.name)) }),
        });
        const back = res?.Contacts || [];
        batch.forEach((b, j) => {
          const r = back[j];
          const errs = (r?.ValidationErrors || []).map((e: any) => e.Message).filter(Boolean);
          if (r && r.ContactID && !errs.length && r.StatusAttributeString !== "ERROR") {
            created.push({ c: b.c, name: r.Name || b.name, xeroId: r.ContactID });
          } else {
            flag.push({ c: b.c, name: b.name, reason: "Xero refused it: " + (errs.join("; ") || "no reason given") });
          }
        });
      } catch (e: any) {
        for (const b of batch) flag.push({ c: b.c, name: b.name, reason: "Xero call failed: " + String(e.message || e).slice(0, 300) });
      }
    }

    const writes: any[] = [
      ...link.map((l) => ({ id: l.c.id, u: { xero_contact_id: l.xeroId, xero_contact_name: l.name, xero_synced_at: nowIso, xero_sync_error: null } })),
      ...created.map((l) => ({ id: l.c.id, u: { xero_contact_id: l.xeroId, xero_contact_name: l.name, xero_synced_at: nowIso, xero_sync_error: null, xero_email_synced: l.c.accounting_email ?? null } })),
      ...flag.map((f) => ({ id: f.c.id, u: { xero_contact_name: f.name, xero_synced_at: nowIso, xero_sync_error: f.reason } })),
    ];
    for (let i = 0; i < writes.length; i += 20) {
      await Promise.all(writes.slice(i, i + 20).map(async (w) => {
        const { error } = await sb.from("clients").update(w.u).eq("id", w.id);
        if (error) console.error("client update failed", w.id, error.message);
      }));
    }
  }

  // Accounting email -> Xero contact, for every linked client whose email changed.
  // Clients linked earlier in this run already carry the email (or are refreshed next run).
  const justLinked = new Set([...link, ...created].map((l) => l.c.id));
  const emailRows = (opts.clientIds && opts.clientIds.length)
    ? allClients.filter((c) => opts.clientIds!.includes(c.id))
    : allClients;
  const emailPending = emailRows.filter((c) => c.xero_contact_id && !c.xero_exclude && !justLinked.has(c.id) &&
    (c.accounting_email || "") !== (c.xero_email_synced || ""));
  const emailProblems: any[] = [];
  let emailsUpdated = 0;
  if (!opts.dryRun) {
    for (let i = 0; i < emailPending.length; i += CONTACT_BATCH) {
      const batch = emailPending.slice(i, i + CONTACT_BATCH);
      try {
        const res = await xeroFetch(sb, "/api.xro/2.0/Contacts?summarizeErrors=false", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ Contacts: batch.map((c) => ({ ContactID: c.xero_contact_id, EmailAddress: firstEmail(c.accounting_email) })) }),
        });
        const back = res?.Contacts || [];
        await Promise.all(batch.map(async (c, j) => {
          const r = back[j];
          const errs = (r?.ValidationErrors || []).map((e: any) => e.Message).filter(Boolean);
          if (r && !errs.length && r.StatusAttributeString !== "ERROR") {
            emailsUpdated++;
            const { error } = await sb.from("clients").update({ xero_email_synced: c.accounting_email ?? null }).eq("id", c.id);
            if (error) console.error("email sync write failed", c.id, error.message);
          } else {
            emailProblems.push({ clientId: c.id, client: c.name, xeroName: null, reason: "Xero refused the email: " + (errs.join("; ") || "no reason given") });
          }
        }));
      } catch (e: any) {
        for (const c of batch) emailProblems.push({ clientId: c.id, client: c.name, xeroName: null, reason: "Xero email update failed: " + String(e.message || e).slice(0, 300) });
      }
    }
  }

  const row = (x: any) => ({ clientId: x.c.id, client: x.c.name, xeroName: x.name, ...(x.reason ? { reason: x.reason } : {}) });
  const summary = {
    dryRun: opts.dryRun,
    at: nowIso,
    inScope: scope.length,
    xeroContactsFound: xero.length,
    linked: link.length,
    created: opts.dryRun ? 0 : created.length,
    toCreate: opts.dryRun ? create.length : undefined,
    needsReview: flag.length,
    emailsToUpdate: opts.dryRun ? emailPending.length : undefined,
    emailsUpdated: opts.dryRun ? 0 : emailsUpdated,
    emailProblems: emailProblems.length,
  };
  if (!opts.dryRun && !(opts.clientIds && opts.clientIds.length)) {
    await sb.from("xero_connection").update({ last_contact_sync_at: nowIso, last_contact_sync_summary: summary }).eq("id", 1);
  }
  return {
    summary,
    linked: link.map(row),
    created: opts.dryRun ? [] : created.map(row),
    toCreate: opts.dryRun ? create.map(row) : [],
    needsReview: flag.map(row),
    emailProblems,
  };
}

async function actionPreviewContacts(sb: any) {
  return json(await syncContacts(sb, { dryRun: true }));
}

// Manual "Sync clients now": runs for real and turns the nightly run on.
async function actionSyncContactsManual(sb: any) {
  const r = await syncContacts(sb, { dryRun: false });
  await sb.from("xero_connection").update({ contact_sync_enabled: true }).eq("id", 1);
  return json(r);
}

// Nightly (cron). Does nothing until the switch has been turned on.
async function actionSyncContactsCron(sb: any) {
  const c = await readConn(sb);
  if (!c || c.status !== "connected" || !c.refresh_token) return json({ ok: true, skipped: "not connected" });
  if (!c.contact_sync_enabled) return json({ ok: true, skipped: "contact sync is off" });
  const r = await syncContacts(sb, { dryRun: false });
  return json({ ok: true, summary: r.summary });
}

// One client, on demand (used by the Phase 3 invoice push as a backstop).
async function actionEnsureContact(sb: any, body: any) {
  const id = String(body.clientId || "");
  if (!id) return json({ error: "clientId is required" }, 400);
  const { data: c } = await sb.from("clients").select("id, xero_contact_id, xero_contact_name, xero_exclude").eq("id", id).maybeSingle();
  if (!c) return json({ error: "Client not found" }, 404);
  if (c.xero_contact_id) return json({ ok: true, xeroContactId: c.xero_contact_id, xeroName: c.xero_contact_name });
  if (c.xero_exclude) return json({ ok: false, reason: "This client is set to stay out of Xero" });
  const r = await syncContacts(sb, { dryRun: false, clientIds: [id] });
  const hit = [...r.linked, ...r.created][0];
  if (hit) return json({ ok: true, xeroName: hit.xeroName });
  return json({ ok: false, reason: r.needsReview[0]?.reason || "Not synced" });
}

async function actionContactIssues(sb: any) {
  const rows = await fetchAllRows(sb, "clients", "id, name, xero_contact_name, xero_sync_error",
    (q) => q.not("xero_sync_error", "is", null).is("xero_contact_id", null));
  return json({ needsReview: rows.map((r: any) => ({ clientId: r.id, client: r.name, xeroName: r.xero_contact_name, reason: r.xero_sync_error })) });
}

// ── Invoice push (Phase 3b, Dec 15, 2026) ───────────────────────────────────
// Sends Workspace invoices that are Sent, dated on/after invoice_settings.
// xero_push_from, and not yet in Xero. AUTHORISED, NoTax, Division tracking.
// Xero does not email them (the customer already has Workspace's email).
// Before creating, looks each number up in Xero so a run that created an
// invoice but failed to record it never makes a duplicate.

const DIVISION = { Name: "Division", Option: "Testing Operations" };

function nyToday(): string {
  return new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });
}

async function pushInvoices(sb: any, opts: { ids?: string[] } = {}) {
  const summary = { pushed: 0, linked: 0, failed: 0, errors: [] as { invoice: string; reason: string }[] };
  const { data: st } = await sb.from("invoice_settings").select("xero_push_from").eq("id", 1).maybeSingle();
  const from = st?.xero_push_from || "2999-01-01";

  let q = sb.from("invoices")
    .select("id, invoice_number, client_id, project_id, invoice_date, due_date, customer_po, total")
    .eq("status", "sent").is("xero_invoice_id", null).gte("invoice_date", from)
    .order("invoice_number");
  if (opts.ids && opts.ids.length) q = q.in("id", opts.ids);
  const { data: invs, error } = await q;
  if (error) throw new Error(error.message);
  if (!invs || !invs.length) return summary;

  const nowIso = () => new Date().toISOString();
  const fail = async (inv: any, msg: string) => {
    summary.failed++;
    summary.errors.push({ invoice: inv.invoice_number, reason: msg });
    await sb.from("invoices").update({ xero_push_error: msg, updated_at: nowIso() }).eq("id", inv.id);
  };
  const ok = async (inv: any, x: any, linked: boolean) => {
    if (linked) summary.linked++; else summary.pushed++;
    await sb.from("invoices").update({
      xero_invoice_id: x.InvoiceID, xero_status: x.Status, xero_pushed_at: nowIso(),
      xero_push_error: null, amount_due: x.AmountDue ?? null, updated_at: nowIso(),
    }).eq("id", inv.id);
  };

  const ids = invs.map((i: any) => i.id);
  const { data: lines } = await sb.from("invoice_lines")
    .select("invoice_id, description, amount, account_code, sort_order").in("invoice_id", ids).order("sort_order");

  // Backstop: make sure each customer has a Xero contact (same-day new clients)
  const clientIds = [...new Set(invs.map((i: any) => i.client_id).filter(Boolean))];
  const loadClients = async () =>
    (await sb.from("clients").select("id, name, xero_contact_id, xero_exclude").in("id", clientIds)).data || [];
  let clients = await loadClients();
  const missing = clients.filter((c: any) => !c.xero_contact_id && !c.xero_exclude).map((c: any) => c.id);
  if (missing.length) {
    try { await syncContacts(sb, { dryRun: false, clientIds: missing }); } catch (e) { console.error("ensure contacts:", e); }
    clients = await loadClients();
  }
  const cmap = new Map(clients.map((c: any) => [c.id, c]));
  const projIds = [...new Set(invs.map((i: any) => i.project_id).filter(Boolean))];
  const { data: projs } = await sb.from("projects").select("id, name").in("id", projIds);
  const pmap = new Map((projs || []).map((p: any) => [p.id, p.name]));

  const ready: { inv: any; x: any }[] = [];
  for (const inv of invs) {
    const c: any = cmap.get(inv.client_id);
    if (!c || !c.xero_contact_id) { await fail(inv, c && c.xero_exclude ? "Client is set to stay out of Xero" : "Customer has no Xero contact"); continue; }
    const ls = (lines || []).filter((l: any) => l.invoice_id === inv.id);
    if (!ls.length) { await fail(inv, "Invoice has no lines"); continue; }
    const bad = ls.filter((l: any) => !l.account_code);
    if (bad.length) { await fail(inv, "No Xero account for: " + bad.map((l: any) => l.description).join(", ")); continue; }
    const job = pmap.get(inv.project_id);
    const ref = [inv.customer_po ? `PO ${inv.customer_po}` : "", job ? `Job ${job}` : ""].filter(Boolean).join(" · ");
    ready.push({ inv, x: {
      Type: "ACCREC",
      Contact: { ContactID: c.xero_contact_id },
      InvoiceNumber: inv.invoice_number,
      Reference: ref.slice(0, 255),
      Date: inv.invoice_date,
      DueDate: inv.due_date || inv.invoice_date,
      Status: "AUTHORISED",
      LineAmountTypes: "NoTax",
      LineItems: ls.map((l: any) => ({
        Description: String(l.description || "").slice(0, 4000) || "—",
        Quantity: 1,
        UnitAmount: Number(l.amount) || 0,
        AccountCode: l.account_code,
        TaxType: "NONE",
        Tracking: [DIVISION],
      })),
    } });
  }

  for (let i = 0; i < ready.length; i += 50) {
    const chunk = ready.slice(i, i + 50);
    try {
      // Already in Xero? (created by an earlier run that didn't get recorded)
      const nums = chunk.map((r) => r.inv.invoice_number).join(",");
      const ex = await xeroFetch(sb, `/api.xro/2.0/Invoices?InvoiceNumbers=${encodeURIComponent(nums)}&Statuses=DRAFT,SUBMITTED,AUTHORISED,PAID&summaryOnly=true`);
      const exMap = new Map(((ex && ex.Invoices) || [])
        .filter((x: any) => x.Type === "ACCREC").map((x: any) => [x.InvoiceNumber, x]));
      const toSend: { inv: any; x: any }[] = [];
      for (const r of chunk) {
        const e: any = exMap.get(r.inv.invoice_number);
        if (e) await ok(r.inv, e, true); else toSend.push(r);
      }
      if (!toSend.length) continue;

      const res = await xeroFetch(sb, "/api.xro/2.0/Invoices?summarizeErrors=false", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ Invoices: toSend.map((r) => r.x) }),
      });
      const out = (res && res.Invoices) || [];
      for (let k = 0; k < toSend.length; k++) {
        const r = toSend[k];
        const x = out.find((o: any) => o.InvoiceNumber === r.inv.invoice_number) || out[k];
        const errs = (x && x.ValidationErrors) || [];
        if (!x || x.HasErrors || x.StatusAttributeString === "ERROR" || errs.length || !x.InvoiceID) {
          await fail(r.inv, errs.map((e: any) => e.Message).join("; ") || "Xero did not accept it");
        } else {
          await ok(r.inv, x, false);
        }
      }
    } catch (e: any) {
      for (const r of chunk) await fail(r.inv, String(e.message || e).slice(0, 500));
    }
  }
  return summary;
}

async function actionPushInvoicesCron(sb: any) {
  const c = await readConn(sb);
  if (!c || c.status !== "connected" || !c.refresh_token) return json({ ok: true, skipped: "not connected" });
  const r = await pushInvoices(sb);
  return json({ ok: true, summary: r });
}

async function actionPushInvoicesManual(sb: any, body: any) {
  const ids = Array.isArray(body.invoiceIds) ? body.invoiceIds.map(String) : undefined;
  const r = await pushInvoices(sb, { ids });
  return json({ ok: true, summary: r });
}

// Void in Xero. Unpaid, dated in the current month (Eastern), still AUTHORISED.
// Workspace's own void (SQL void_invoice) is called by the browser after this.
async function actionVoidInvoiceXero(sb: any, body: any) {
  const id = String(body.invoiceId || "");
  if (!id) return json({ error: "invoiceId is required" }, 400);
  const { data: inv } = await sb.from("invoices")
    .select("id, invoice_number, status, invoice_date, xero_invoice_id, xero_status").eq("id", id).maybeSingle();
  if (!inv) return json({ error: "Invoice not found" }, 404);
  if (inv.status !== "sent") return json({ error: `${inv.invoice_number} is not a sent invoice` }, 400);
  if (String(inv.invoice_date).slice(0, 7) !== nyToday().slice(0, 7)) {
    return json({ error: `${inv.invoice_number} is from an earlier month — use a credit memo instead of a void` }, 400);
  }
  if (!inv.xero_invoice_id) return json({ ok: true, notInXero: true });
  if (inv.xero_status === "VOIDED") return json({ ok: true, alreadyVoided: true });

  const cur = await xeroFetch(sb, `/api.xro/2.0/Invoices/${inv.xero_invoice_id}`);
  const x = cur && cur.Invoices && cur.Invoices[0];
  if (!x) return json({ error: "Not found in Xero" }, 404);
  if (x.Status === "VOIDED") {
    await sb.from("invoices").update({ xero_status: "VOIDED", updated_at: new Date().toISOString() }).eq("id", id);
    return json({ ok: true, alreadyVoided: true });
  }
  if (Number(x.AmountPaid || 0) > 0 || Number(x.AmountCredited || 0) > 0) {
    return json({ error: `${inv.invoice_number} has a payment or credit in Xero — it can't be voided` }, 400);
  }
  const res = await xeroFetch(sb, `/api.xro/2.0/Invoices/${inv.xero_invoice_id}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ Invoices: [{ InvoiceID: inv.xero_invoice_id, Status: "VOIDED" }] }),
  });
  const v = res && res.Invoices && res.Invoices[0];
  if (!v || v.Status !== "VOIDED") return json({ error: "Xero did not void it" }, 502);
  await sb.from("invoices").update({ xero_status: "VOIDED", amount_due: 0, updated_at: new Date().toISOString() }).eq("id", id);
  return json({ ok: true });
}

// ── Entry point ─────────────────────────────────────────────────────────────

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  const sb = db();
  try {
    if (req.method === "GET") return await handleCallback(sb, new URL(req.url));
    if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

    const body = await req.json().catch(() => ({}));
    const action = String(body.action || "");

    if (action === "keepalive") {
      if (!(await cronKeyOk(sb, req))) return json({ error: "Forbidden" }, 403);
      return await actionKeepalive(sb);
    }
    // Nightly contact sync from pg_cron (cron key, not a login).
    if (action === "sync_contacts" && req.headers.get("x-cron-key")) {
      if (!(await cronKeyOk(sb, req))) return json({ error: "Forbidden" }, 403);
      return await actionSyncContactsCron(sb);
    }

    // Nightly invoice push from pg_cron (cron key, not a login).
    if (action === "push_invoices" && req.headers.get("x-cron-key")) {
      if (!(await cronKeyOk(sb, req))) return json({ error: "Forbidden" }, 403);
      return await actionPushInvoicesCron(sb);
    }
    // Invoice actions for billing staff (not only Xero admins)
    if (action === "push_invoices") {
      if (!(await requireCaps(sb, req, ["create_invoices", CAPABILITY]))) return json({ error: "You need the Create & Send Invoices permission." }, 403);
      return await actionPushInvoicesManual(sb, body);
    }
    if (action === "void_invoice_xero") {
      if (!(await requireCaps(sb, req, ["void_invoices"]))) return json({ error: "You need the Undo / Void Invoices permission." }, 403);
      return await actionVoidInvoiceXero(sb, body);
    }

    const emp = await requireXeroAdmin(sb, req);
    if (!emp) return json({ error: "You need the Manage Xero Connection permission." }, 403);

    switch (action) {
      case "start":      return await actionStart(sb, emp, body);
      case "status":     return await actionStatus(sb);
      case "test":       return await actionTest(sb);
      case "disconnect": return await actionDisconnect(sb);
      case "preview_contacts": return await actionPreviewContacts(sb);
      case "sync_contacts":    return await actionSyncContactsManual(sb);
      case "ensure_contact":   return await actionEnsureContact(sb, body);
      case "contact_issues":   return await actionContactIssues(sb);
      default:           return json({ error: `Unknown action: ${action}` }, 400);
    }
  } catch (e: any) {
    console.error("xero function error:", e);
    return json({ error: String(e.message || e) }, 500);
  }
});
