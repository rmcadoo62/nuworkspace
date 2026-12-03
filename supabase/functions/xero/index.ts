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
// Later features (client sync, invoice push, bills, cash) add actions here and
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
    if (!role || !role.capabilities || role.capabilities[CAPABILITY] !== true) return null;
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

    const emp = await requireXeroAdmin(sb, req);
    if (!emp) return json({ error: "You need the Manage Xero Connection permission." }, 403);

    switch (action) {
      case "start":      return await actionStart(sb, emp, body);
      case "status":     return await actionStatus(sb);
      case "test":       return await actionTest(sb);
      case "disconnect": return await actionDisconnect(sb);
      default:           return json({ error: `Unknown action: ${action}` }, 400);
    }
  } catch (e: any) {
    console.error("xero function error:", e);
    return json({ error: String(e.message || e) }, 500);
  }
});
