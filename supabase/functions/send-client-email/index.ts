// ============================================================================
// Supabase Edge Function: send-client-email
// Sends a plain-text email to one or more recipients via Resend.
// Path in Supabase: /functions/send-client-email/index.ts
// ============================================================================
//
// Requires env var:  RESEND_API_KEY   (same one used by send-notification)
//
// Request body:
//   {
//     to:        string | string[],   // recipient email(s)
//     cc?:       string[],            // optional CC list
//     bcc?:      string[],            // optional BCC list (used by Closure Notice
//                                     //   broadcasts so personal emails stay hidden)
//     subject:   string,
//     body:      string,              // plain text; \n becomes <br> in HTML output
//     fromName:  string,              // sender display name
//     fromEmail: string,              // must be on a Resend-verified domain (nulabs.com)
//     replyToEmail?: string,
//     attachments?: [{ filename: string, content: string /* base64 */ }]
//                                     // added Dec 14, 2026 for invoice PDFs (max 5, 10 MB total)
//   }
//
// Caller must be signed in (Dec 14, 2026): the Authorization header must carry a
// signed-in user's token (supabase-js functions.invoke sends it automatically)
// or the service-role key (server-side callers). Anything else gets 401.
// The database itself (Dec 15, 2026) sends an x-db-key header instead; it must match
// the db_email_key secret in the Supabase vault (checked by SQL check_db_email_key).
// Verify JWT stays OFF in the dashboard — this check replaces it.
//
// Response:  { success: true, id: "<resend_msg_id>" }  or  { error: "..." }
// ============================================================================

import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const RESEND_API_KEY = Deno.env.get('RESEND_API_KEY');
const SUPABASE_URL = Deno.env.get('SUPABASE_URL') ?? '';
const SUPABASE_ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY') ?? '';
const SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';

// True when the request comes from a signed-in user (or a server-side caller with the service key).
async function isSignedIn(req: Request): Promise<boolean> {
  const auth = req.headers.get('Authorization') || '';
  const token = auth.replace(/^Bearer\s+/i, '').trim();
  if (!token) return false;
  if (SERVICE_ROLE_KEY && token === SERVICE_ROLE_KEY) return true;
  if (token === SUPABASE_ANON_KEY) return false;          // anon key alone = not signed in
  try {
    const sb = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { auth: { persistSession: false } });
    const { data, error } = await sb.auth.getUser(token);
    return !error && !!data?.user;
  } catch (_) {
    return false;
  }
}

// True when the request comes from our own database (a trigger has no user login).
async function isOurDatabase(req: Request): Promise<boolean> {
  const key = (req.headers.get('x-db-key') || '').trim();
  if (!key || !SERVICE_ROLE_KEY) return false;
  try {
    const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, { auth: { persistSession: false } });
    const { data, error } = await admin.rpc('check_db_email_key', { p_key: key });
    return !error && data === true;
  } catch (_) {
    return false;
  }
}

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers':
    'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function json(obj: unknown, status: number) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
}

serve(async (req: Request) => {
  // CORS preflight
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  if (req.method !== 'POST') {
    return json({ error: 'Method not allowed' }, 405);
  }

  if (!RESEND_API_KEY) {
    return json({ error: 'RESEND_API_KEY not configured' }, 500);
  }

  if (!(await isSignedIn(req)) && !(await isOurDatabase(req))) {
    return json({ error: 'Not signed in' }, 401);
  }

  try {
    const payload = await req.json();
    const { to, cc, bcc, subject, body, fromName, fromEmail, replyToEmail, attachments } = payload || {};

    // Validate required fields
    if (!to || !subject || !body || !fromEmail) {
      return json({ error: 'Missing required fields: to, subject, body, fromEmail are all required.' }, 400);
    }

    // Build "From" header: `Display Name <email@nulabs.com>` if name provided,
    // else just the bare email. Resend requires the email domain to be verified.
    const fromHeader = fromName
      ? `${String(fromName).replace(/[<>"]/g, '')} <${fromEmail}>`
      : fromEmail;

    // Convert plain-text body to minimal HTML (escape + line breaks)
    const htmlBody = escapeHtml(String(body)).replace(/\n/g, '<br>');

    // Build Resend payload
    const resendPayload: Record<string, unknown> = {
      from:     fromHeader,
      to:       Array.isArray(to) ? to : [to],
      subject:  String(subject),
      html:     htmlBody,
      text:     String(body),
      reply_to: replyToEmail || fromEmail,  // replies go to real inbox (not verified-domain alias)
    };

    if (cc) {
      const ccArr = Array.isArray(cc) ? cc : [cc];
      const ccClean = ccArr.filter((x) => typeof x === 'string' && x.trim());
      if (ccClean.length) resendPayload.cc = ccClean;
    }

    if (bcc) {
      const bccArr = Array.isArray(bcc) ? bcc : [bcc];
      const bccClean = bccArr.filter((x) => typeof x === 'string' && x.trim());
      if (bccClean.length) resendPayload.bcc = bccClean;
    }

    // Attachments (base64). Resend: [{ filename, content }]
    if (attachments != null) {
      if (!Array.isArray(attachments) || attachments.length > 5) {
        return json({ error: 'attachments must be an array of at most 5 files' }, 400);
      }
      let totalLen = 0;
      const clean = [];
      for (const a of attachments) {
        if (!a || typeof a.filename !== 'string' || typeof a.content !== 'string' || !a.filename.trim()) {
          return json({ error: 'each attachment needs filename and base64 content' }, 400);
        }
        totalLen += a.content.length;
        clean.push({ filename: a.filename.replace(/[\r\n"\\/]/g, '').slice(0, 120), content: a.content });
      }
      if (totalLen > 14_000_000) {   // ~10 MB of binary as base64
        return json({ error: 'attachments too large (10 MB max)' }, 400);
      }
      if (clean.length) resendPayload.attachments = clean;
    }

    // Call Resend API
    const resp = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${RESEND_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(resendPayload),
    });

    const data = await resp.json().catch(() => ({}));

    if (!resp.ok) {
      const errMsg =
        (data && (data.message || data.error)) ||
        `Resend returned ${resp.status}`;
      console.error('Resend error:', resp.status, data);
      return json({ error: errMsg, details: data }, resp.status);
    }

    return json({ success: true, id: data?.id || null }, 200);
  } catch (err) {
    console.error('send-client-email unhandled error:', err);
    const message = err instanceof Error ? err.message : 'Unknown server error';
    return json({ error: message }, 500);
  }
});
