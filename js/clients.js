
// ===== CLIENTS PANEL =====
// ===== CLIENTS PANEL =====

// ===== SHIPPING & RECEIVING =====
// ===== SHIPPING & RECEIVING =====
let articleStore = []; // loaded at startup
let _editingArticleId = null;
let _articleProjId = null;
let _showArchivedShipping = false;

function mapArticle(r) {
  // Auto-derive status for legacy rows that don't have one set yet:
  //   shipped_date present → 'shipped'
  //   otherwise            → 'in_house'
  // New rows will always have an explicit status saved from the modal.
  const derived = r.shipped_date ? 'shipped' : 'in_house';
  return {
    _id: r.id, projId: r.project_id,
    receiptId: r.receipt_id || null,
    clientId: r.client_id||null,
    clientName: r.client_name||'',
    desc: r.description||'',
    receivedDate: r.received_date||'',
    receivedBy: r.received_by||'',
    receivedCarrier: r.received_carrier||'',
    receivedNotes: r.received_notes||'',
    shippedDate: r.shipped_date||'',
    carrier: r.carrier||'',
    notes: r.notes||'',
    status: r.status || derived,
    owner: r.owner === 'nu_labs' ? 'nu_labs' : 'client',
    retainedDate: r.retained_date||'',
    retainedBy: r.retained_by||'',
    retainedNote: r.retained_note||'',
    createdAt: r.created_at ? r.created_at.split('T')[0] : '',
  };
}

// ---- Ownership + Retained close-out (Dec 14, 2026) ----
// owner: 'client' (default) or 'nu_labs' — our own stand/fixture that travels with a
// job. status 'retained': NU Labs property closed out of the log without shipping.
// "Still here" = In House or In Storage; Shipped and Retained are both closed.
function artIsHere(a) { return !!a && (a.status === 'in_house' || a.status === 'in_storage'); }
function artClosedDate(a) { return a.status === 'shipped' ? a.shippedDate : a.status === 'retained' ? a.retainedDate : ''; }
function artOwnerPill(a) {
  return a && a.owner === 'nu_labs'
    ? ' <span title="NU Labs property — ours, stays here" style="display:inline-block;vertical-align:1px;margin-left:6px;font-size:9.5px;font-weight:700;letter-spacing:.4px;padding:1px 6px;border-radius:8px;background:rgba(124,108,200,0.12);color:#8a7fd0;border:1px solid rgba(124,108,200,0.3)">NU LABS</span>'
    : '';
}
function artLocalToday() { return new Date().toLocaleDateString('en-CA'); }
function artMe() { return (typeof currentEmployee !== 'undefined' && currentEmployee && currentEmployee.name) || null; }

// Close out as Retained: marks NU Labs-owned, stamps date/by/note. Returns true on success.
async function artRetain(ids, note) {
  if (!ids.length) return false;
  const today = artLocalToday(), me = artMe();
  const { error } = await sb.from('test_articles')
    .update({ status: 'retained', owner: 'nu_labs', retained_date: today, retained_by: me, retained_note: note || null })
    .in('id', ids);
  if (error) { toast('⚠ Close-out error: ' + error.message); return false; }
  articleStore.forEach(a => {
    if (!ids.includes(a._id)) return;
    Object.assign(a, { status: 'retained', owner: 'nu_labs', retainedDate: today, retainedBy: me || '', retainedNote: note || '' });
    const projLabel = projects.find(p => p.id === a.projId)?.name || a.desc;
    if (typeof logActivity === 'function') logActivity('shipping', a._id, projLabel, `🏷 Retained (NU Labs property): ${a.desc}${note ? ' — ' + note : ''}`);
  });
  return true;
}

function artRefreshViews(projId) {
  const pid = projId || activeProjectId;
  if (document.getElementById('panel-shipping')?.classList.contains('active')) renderShippingGlobal();
  if (pid && document.getElementById('sub-shipping')?.classList.contains('active')) renderShippingProjTab(pid);
  if (pid && typeof renderInfoSheet === 'function') renderInfoSheet(pid);
}

// "Close out" button in the article window — the after-the-fact fix when nobody
// ticked NU Labs property up front. Reopen by setting Status back to In House.
async function articleCloseOut() {
  const a = articleStore.find(x => x._id === _editingArticleId);
  if (!a || !artIsHere(a)) return;
  const note = prompt(`Close out "${a.desc}" as Retained?\n\nIt is marked NU Labs property and comes off the in-house list. Nothing ships.\n\nNote (optional):`, 'NU Labs property — stays here');
  if (note === null) return;
  if (!(await artRetain([a._id], note.trim()))) return;
  closeArticleModal();
  artRefreshViews(a.projId);
  toast('🏷 Closed out — retained');
}

// After customer items ship: any job that now has no customer-owned items here but
// still has NU Labs-owned ones gets a prompt to close those out. Returns true if any were.
async function artOfferRetain(shippedIds) {
  const pids = [...new Set(articleStore.filter(a => shippedIds.includes(a._id) && a.projId && a.owner !== 'nu_labs').map(a => a.projId))];
  let any = false;
  for (const pid of pids) {
    const here = articleStore.filter(a => a.projId === pid && artIsHere(a));
    if (!here.length || here.some(a => a.owner !== 'nu_labs')) continue;
    const proj = projects.find(p => p.id === pid);
    if (!confirm(`All of the customer's items on ${proj ? proj.name : 'this job'} have shipped.\n\nStill here, marked NU Labs property:\n${here.map(a => '  • ' + a.desc).join('\n')}\n\nClose ${here.length > 1 ? 'them' : 'it'} out as Retained (stays here, off the in-house list)?`)) continue;
    if (await artRetain(here.map(a => a._id), 'NU Labs property — stays here')) any = true;
  }
  return any;
}

function openShippingPanel(el) {
  activeProjectId = null;
  document.querySelectorAll('.nav-item').forEach(n => n.classList.remove('active'));
  if (el) el.classList.add('active');
  document.getElementById('topbarName').textContent = 'Shipping & Receiving';
  document.querySelectorAll('.view-panel').forEach(p => p.classList.remove('active'));
  document.getElementById('panel-shipping').classList.add('active');
  renderShippingGlobal();
}

function renderShippingGlobal() {
  const el = document.getElementById('shippingGlobalBody');
  if (!el) return;
  const fmt = d => d ? new Date(d+'T00:00:00').toLocaleDateString('en-US',{month:'short',day:'numeric',year:'numeric'}) : '—';

  // Determine archive cutoff: shipped 30+ days ago.
  // Only 'shipped' items can be archived — in-storage items stay visible indefinitely.
  const cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - 30);
  const cutoffStr = cutoff.toISOString().split('T')[0];

  const isArchived = a => (a.status === 'shipped' || a.status === 'retained') && !!artClosedDate(a) && artClosedDate(a) < cutoffStr;

  const inHouseCount   = articleStore.filter(a => a.status === 'in_house').length;
  const inStorageCount = articleStore.filter(a => a.status === 'in_storage').length;
  const totalCount     = articleStore.length;
  const esc = s => String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
  const statusRank = { in_house: 0, in_storage: 1, shipped: 2, retained: 2 };

  // A delivery that brought 2+ items shows as ONE row (its items sit underneath);
  // a single item stays a plain row. Receipts: js/receiving.js.
  const perReceipt = {};
  articleStore.forEach(a => { if (a.receiptId) (perReceipt[a.receiptId] = perReceipt[a.receiptId] || []).push(a); });
  const units = [], seenR = {};
  articleStore.forEach(a => {
    const grp = a.receiptId ? perReceipt[a.receiptId] : null;
    if (grp && grp.length > 1) {
      if (!seenR[a.receiptId]) { seenR[a.receiptId] = { kind: 'delivery', rid: a.receiptId, items: grp }; units.push(seenR[a.receiptId]); }
    } else units.push({ kind: 'item', a });
  });
  // A delivery archives only once every item on it has shipped 30+ days ago.
  const unitArchived = u => u.kind === 'item' ? isArchived(u.a) : u.items.every(isArchived);
  const unitRank = u => u.kind === 'item' ? (statusRank[u.a.status] ?? 3) : Math.min(...u.items.map(i => statusRank[i.status] ?? 3));
  const unitDate = u => (u.kind === 'item' ? u.a : u.items[0]).receivedDate || '';
  const archivedCount = units.filter(unitArchived).reduce((n, u) => n + (u.kind === 'item' ? 1 : u.items.length), 0);

  // Sort: in_house -> in_storage -> shipped, then by received date desc within each group
  const visibleUnits = units.filter(u => _showArchivedShipping || !unitArchived(u))
    .sort((a, b) => (unitRank(a) - unitRank(b)) || unitDate(b).localeCompare(unitDate(a)));

  // Build the status badge for a row.
  const statusBadge = a => {
    if (a.status === 'in_house')   return '<span style="display:inline-flex;align-items:center;gap:4px;font-size:10px;font-weight:700;padding:2px 8px;border-radius:10px;background:rgba(46,158,98,0.15);color:#2e9e62;border:1px solid rgba(46,158,98,0.3)">📦 In House</span>';
    if (a.status === 'in_storage') return '<span style="display:inline-flex;align-items:center;gap:4px;font-size:10px;font-weight:700;padding:2px 8px;border-radius:10px;background:rgba(232,162,52,0.15);color:#e8a234;border:1px solid rgba(232,162,52,0.3)">🗃 In Storage</span>';
    if (a.status === 'retained' && !isArchived(a)) return '<span title="Closed out — NU Labs property, stays here" style="display:inline-flex;align-items:center;gap:4px;font-size:10px;font-weight:700;padding:2px 8px;border-radius:10px;background:rgba(124,108,200,0.15);color:#8a7fd0;border:1px solid rgba(124,108,200,0.3)">&#x1F3F7; Retained</span>';
    // shipped / retained — archived variant when old enough
    if (isArchived(a))             return '<span style="font-size:10px;font-weight:600;padding:2px 8px;border-radius:10px;background:var(--surface2);color:var(--muted);border:1px solid var(--border)">🗄 Archived</span>';
    return '<span style="font-size:10px;font-weight:600;padding:2px 8px;border-radius:10px;background:var(--surface2);color:var(--muted);border:1px solid var(--border)">🚚 Shipped</span>';
  };
  // 📎 file counts are filled in after the table paints (_shipLoadAttCounts).
  const clip = (type, id, icon, title, onclick) => `<span data-att-type="${type}" data-att-id="${id}" data-att-icon="${icon}" title="${title}" ${onclick ? `onclick="event.stopPropagation();${onclick}"` : ''} style="display:none;margin-left:8px;font-size:10.5px;font-weight:600;color:var(--muted);${onclick ? 'cursor:pointer;' : ''}"></span>`;
  const editBtn = (onclick, label) => `<button onclick="${onclick}" style="background:transparent;border:1.5px solid var(--border);border-radius:6px;color:var(--muted);font-size:11px;padding:4px 10px;cursor:pointer;font-family:'DM Sans',sans-serif;transition:all .15s;white-space:nowrap" onmouseover="this.style.borderColor='var(--amber-dim)';this.style.color='var(--amber)'" onmouseout="this.style.borderColor='var(--border)';this.style.color='var(--muted)'">${label}</button>`;
  const th = 'padding:10px 14px;font-size:12px;color:var(--muted)';

  // One item (plain row, or an indented row under its delivery).
  const itemRow = (a, child) => {
    const proj = projects.find(p => p.id === a.projId);
    const archived = isArchived(a);
    const style = `border-bottom:1px solid var(--border);${archived ? 'opacity:0.6;' : ''}${child ? 'background:var(--surface2);' : ''}`;
    return `<tr style="${style}" onmouseover="this.style.background='var(--surface2)'" onmouseout="this.style.background='${child ? 'var(--surface2)' : ''}'">
      <td style="padding:10px 14px">${statusBadge(a)}</td>
      <td style="padding:10px 14px 10px ${child ? 36 : 14}px;font-size:13.5px;font-weight:500;color:var(--text)">${child ? '<span style="color:var(--muted);margin-right:6px">&#x21B3;</span>' : ''}${esc(a.desc)}${artOwnerPill(a)}${a.receiptId && !child ? clip('receipt', a.receiptId, '&#x1F4CE;', 'Delivery paperwork (bill of lading) — click to open the receipt', `openReceiptModal({receiptId:'${a.receiptId}'})`) : ''}${clip('test_article', a._id, '&#x1F5BC;', 'Files attached to this item')}</td>
      ${child ? '<td></td><td></td><td></td><td></td>' : `
      <td style="padding:10px 14px;font-size:12px;">${proj ? `<span onclick="navToProject('${a.projId}')" style="color:var(--amber);cursor:pointer;font-weight:600;white-space:nowrap" title="Go to project">${proj.emoji} ${proj.name}</span>` : '—'}</td>
      <td style="${th}">${esc(a.clientName) || (proj ? '' : '—')}</td>
      <td style="${th};font-family:'JetBrains Mono',monospace">${fmt(a.receivedDate)}</td>
      <td style="${th}">${esc(a.receivedBy)||'—'}</td>`}
      <td style="${th};font-family:'JetBrains Mono',monospace">${a.shippedDate ? fmt(a.shippedDate) : '—'}</td>
      <td style="${th}">${esc(a.carrier)||'—'}</td>
      <td style="padding:6px 10px;text-align:right">${editBtn(`openArticleModal('${a._id}','${a.projId}')`, '&#x270E; Edit / Ship')}</td>
    </tr>`;
  };

  // Ship… on a delivery row (Dec 10, 2026): opens the "Tick everything going in this
  // shipment" picker with the delivery's un-shipped items ticked; the job's other in-house
  // items are listed too, unticked. Continue makes an outgoing packing list to the client.
  const canPl = typeof plFromArticle === 'function' && typeof can === 'function' && can('create_packing_lists');
  const shipBtn = u => {
    const open = u.items.filter(artIsHere);
    if (!canPl || !open.length) return '';
    // NU Labs-owned items are listed but start unticked — they normally stay here.
    const theirs = open.filter(i => i.owner !== 'nu_labs');
    const tick = theirs.length ? theirs : [open[0]];
    return editBtn(`plFromArticle('${tick[0]._id}','outgoing',null,[${tick.map(i => `'${i._id}'`).join(',')}])`, '&#x1F69A; Ship&hellip;')
      .replace('<button ', '<button title="Make an outgoing packing list for items from this delivery" ') + ' ';
  };

  // One delivery: shipment-level row with the bill of lading paperclip.
  const isOpen = u => _shipOpen[u.rid] !== undefined ? _shipOpen[u.rid] : u.items.some(artIsHere);
  const deliveryRow = u => {
    const items = u.items, f = items[0];
    const projIds = [...new Set(items.map(i => i.projId).filter(Boolean))];
    const pr = projIds.length === 1 ? projects.find(p => p.id === projIds[0]) : null;
    const projCell = projIds.length > 1 ? '<span style="color:var(--muted)">Multiple jobs</span>'
      : pr ? `<span onclick="event.stopPropagation();navToProject('${pr.id}')" style="color:var(--amber);cursor:pointer;font-weight:600;white-space:nowrap" title="Go to project">${pr.emoji} ${pr.name}</span>` : '—';
    const cnt = k => items.filter(i => i.status === k).length;
    const chip = (n, label, bg, fg, bd) => n ? `<span style="display:inline-block;font-size:10px;font-weight:700;padding:2px 8px;border-radius:10px;margin:1px 4px 1px 0;background:${bg};color:${fg};border:1px solid ${bd}">${n} ${label}</span>` : '';
    const status = chip(cnt('in_house'), '📦 In House', 'rgba(46,158,98,0.15)', '#2e9e62', 'rgba(46,158,98,0.3)')
      + chip(cnt('in_storage'), '🗃 In Storage', 'rgba(232,162,52,0.15)', '#e8a234', 'rgba(232,162,52,0.3)')
      + chip(cnt('shipped'), '🚚 Shipped', 'var(--surface2)', 'var(--muted)', 'var(--border)')
      + chip(cnt('retained'), '&#x1F3F7; Retained', 'rgba(124,108,200,0.15)', '#8a7fd0', 'rgba(124,108,200,0.3)');
    const shippedN = cnt('shipped');
    const names = items.map(i => esc(i.desc) + (i.owner === 'nu_labs' ? ' (ours)' : '')).join(' · ');
    return `<tr style="border-bottom:1px solid var(--border);${items.every(isArchived) ? 'opacity:0.6;' : ''}cursor:pointer" onclick="openReceiptModal({receiptId:'${u.rid}'})"
        onmouseover="this.style.background='var(--surface2)'" onmouseout="this.style.background=''">
      <td style="padding:10px 14px;box-shadow:inset 3px 0 0 var(--amber-dim)">${status}</td>
      <td style="padding:10px 14px;font-size:13.5px;font-weight:600;color:var(--text)">
        Delivery &middot; ${items.length} items${clip('receipt', u.rid, '&#x1F4CE;', 'Bill of lading / delivery paperwork — click to open the receipt', `openReceiptModal({receiptId:'${u.rid}'})`)}
        ${`<div style="font-size:11.5px;font-weight:400;color:var(--muted);margin:2px 0 0 0;max-width:420px;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;word-break:break-word">${names}</div>`}</td>
      <td style="padding:10px 14px;font-size:12px">${projCell}</td>
      <td style="${th}">${esc(f.clientName) || '—'}</td>
      <td style="${th};font-family:'JetBrains Mono',monospace">${fmt(f.receivedDate)}</td>
      <td style="${th}">${esc(f.receivedBy) || '—'}</td>
      <td style="${th};font-family:'JetBrains Mono',monospace">${shippedN ? shippedN + ' of ' + items.length : '—'}</td>
      <td style="${th}">${esc(f.receivedCarrier) ? 'via ' + esc(f.receivedCarrier) : '—'}</td>
      <td style="padding:6px 10px;text-align:right;white-space:nowrap" onclick="event.stopPropagation()">${shipBtn(u)}${editBtn(`openReceiptModal({receiptId:'${u.rid}'})`, '&#x270E; Edit delivery (inbound)')}</td>
    </tr>`;
  };

  const rows = visibleUnits.length === 0
    ? `<tr><td colspan="9"><div style="text-align:center;padding:60px;color:var(--muted)"><div style="font-size:36px;margin-bottom:12px">📦</div><div>No articles logged yet.</div></div></td></tr>`
    : visibleUnits.map(u => u.kind === 'item' ? itemRow(u.a, false) : deliveryRow(u)).join('');

  const archiveBtnLabel = _showArchivedShipping
    ? `Hide Archived`
    : `🗄 Show Archived (${archivedCount})`;
  const archiveBtnStyle = `background:var(--surface2);border:1.5px solid var(--border);color:var(--muted);`;

  // Header stats — only show in-house / in-storage lines if they have any items
  const statsParts = [];
  if (inHouseCount   > 0) statsParts.push(`${inHouseCount} in house`);
  if (inStorageCount > 0) statsParts.push(`${inStorageCount} in storage`);
  statsParts.push(`${totalCount - archivedCount} active`);
  statsParts.push(`${archivedCount} archived`);

  el.innerHTML = `
    <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:24px;flex-wrap:wrap;gap:12px">
      <div>
        <div style="font-family:'DM Serif Display',serif;font-size:26px;color:var(--text)">📦 Shipping & Receiving</div>
        <div style="font-size:12px;color:var(--muted);margin-top:3px">${statsParts.join(' · ')}</div>
      </div>
      <div style="display:flex;gap:10px;align-items:center">
        ${archivedCount > 0 ? `<button onclick="_showArchivedShipping=!_showArchivedShipping;renderShippingGlobal()"
          style="${archiveBtnStyle}border-radius:8px;font-size:12px;font-weight:600;padding:7px 14px;cursor:pointer;font-family:'DM Sans',sans-serif;transition:all .15s"
          onmouseover="this.style.borderColor='var(--amber-dim)';this.style.color='var(--amber)'"
          onmouseout="this.style.borderColor='var(--border)';this.style.color='var(--muted)'">${archiveBtnLabel}</button>` : ''}
        ${typeof plNewOutgoing === 'function' && typeof can === 'function' && can('create_packing_lists') ? `<button class="btn btn-ghost" onclick="plNewOutgoing()" title="A blank outgoing packing list, not tied to any logged item (e.g. sending our own equipment to another lab): pick or type who it ships to and add the lines">&#x1F4E4; + Outgoing list</button>` : ''}
        ${typeof can === 'function' && can('log_articles_shipping') ? `<button class="btn btn-primary" onclick="openReceiptModal({})" title="For drop-offs before the job exists. Normally log articles from the project's Shipping tab.">+ Log Article</button>` : ''}
      </div>
    </div>
    <div style="background:var(--surface);border:1px solid var(--border);border-radius:12px;overflow-x:auto">
      <table style="width:100%;border-collapse:collapse">
        <thead>
          <tr style="border-bottom:2px solid var(--border);background:var(--surface2)">
            <th style="padding:9px 14px;font-size:10px;font-weight:600;letter-spacing:.8px;text-transform:uppercase;color:var(--muted);text-align:left">Status</th>
            <th style="padding:9px 14px;font-size:10px;font-weight:600;letter-spacing:.8px;text-transform:uppercase;color:var(--muted);text-align:left">Article</th>
            <th style="padding:9px 14px;font-size:10px;font-weight:600;letter-spacing:.8px;text-transform:uppercase;color:var(--muted);text-align:left">Project</th>
            <th style="padding:9px 14px;font-size:10px;font-weight:600;letter-spacing:.8px;text-transform:uppercase;color:var(--muted);text-align:left">Client</th>
            <th style="padding:9px 14px;font-size:10px;font-weight:600;letter-spacing:.8px;text-transform:uppercase;color:var(--muted);text-align:left">Received</th>
            <th style="padding:9px 14px;font-size:10px;font-weight:600;letter-spacing:.8px;text-transform:uppercase;color:var(--muted);text-align:left">Received By</th>
            <th style="padding:9px 14px;font-size:10px;font-weight:600;letter-spacing:.8px;text-transform:uppercase;color:var(--muted);text-align:left">Shipped</th>
            <th style="padding:9px 14px;font-size:10px;font-weight:600;letter-spacing:.8px;text-transform:uppercase;color:var(--muted);text-align:left">Carrier</th>
            <th style="padding:9px 14px;font-size:10px;font-weight:600;letter-spacing:.8px;text-transform:uppercase;color:var(--muted);text-align:right"></th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
    </div>`;
  _shipLoadAttCounts();
}

// Delivery rows: open/closed state (default: open while any item is still here).
let _shipOpen = {};
function _shipToggle(rid) {
  const row = articleStore.filter(a => a.receiptId === rid);
  const cur = _shipOpen[rid] !== undefined ? _shipOpen[rid] : row.some(artIsHere);
  _shipOpen[rid] = !cur;
  renderShippingGlobal();
}

// 📎 / 🖼 counts beside rows: one query per record type (in chunks), filled in after render.
function _shipSetClip(span, c) {
  span.textContent = c ? (span.dataset.attIcon || '') + ' ' + c : '';
  span.style.display = c ? '' : 'none';
}
async function _shipLoadAttCounts() {
  if (typeof attCounts !== 'function') return;
  const host = document.getElementById('shippingGlobalBody');
  if (!host) return;
  const byType = {};
  host.querySelectorAll('[data-att-type]').forEach(s => { (byType[s.dataset.attType] = byType[s.dataset.attType] || new Set()).add(s.dataset.attId); });
  for (const [type, set] of Object.entries(byType)) {
    const ids = [...set], counts = {};
    for (let i = 0; i < ids.length; i += 100) Object.assign(counts, await attCounts(type, ids.slice(i, i + 100)));
    document.querySelectorAll(`#shippingGlobalBody [data-att-type="${type}"]`).forEach(s => _shipSetClip(s, counts[s.dataset.attId]));
  }
}
document.addEventListener('att:changed', e => {
  const t = e.detail?.type;
  if (t !== 'receipt' && t !== 'test_article') return;
  document.querySelectorAll(`[data-att-type="${t}"][data-att-id="${e.detail.id}"]`).forEach(s => _shipSetClip(s, e.detail.count));
});

function renderShippingProjTab(projId) {
  const el = document.getElementById('shippingProjWrap');
  if (!el) return;
  const esc = s => String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
  const fmt = d => d ? new Date(d+'T00:00:00').toLocaleDateString('en-US',{month:'short',day:'numeric',year:'numeric'}) : '—';

  const statusRank = { in_house: 0, in_storage: 1, shipped: 2, retained: 2 };
  const articles = articleStore.filter(a => a.projId === projId)
    .sort((a,b) => {
      const ra = statusRank[a.status] ?? 3, rb = statusRank[b.status] ?? 3;
      if (ra !== rb) return ra - rb;
      return (b.receivedDate||'').localeCompare(a.receivedDate||'');
    });
  const inHouseCount   = articles.filter(a => a.status === 'in_house').length;
  const inStorageCount = articles.filter(a => a.status === 'in_storage').length;

  // Items from one delivery (same receipt, 2+ on this job) show as a single card.
  const rcCount = {};
  articles.forEach(a => { if (a.receiptId) rcCount[a.receiptId] = (rcCount[a.receiptId] || 0) + 1; });
  const units = [], seenRc = {};
  articles.forEach(a => {
    if (a.receiptId && rcCount[a.receiptId] > 1) {
      if (seenRc[a.receiptId]) { seenRc[a.receiptId].items.push(a); return; }
      const u = { rid: a.receiptId, items: [a] }; seenRc[a.receiptId] = u; units.push(u);
    } else units.push({ a });
  });
  const deliveryCard = u => {
    const items = u.items, f = items[0];
    const cnt = k => items.filter(i => i.status === k).length;
    const chip = (n, label, bg, fg, bd) => n ? `<span style="font-size:10px;font-weight:700;padding:3px 10px;border-radius:10px;background:${bg};color:${fg};border:1px solid ${bd};white-space:nowrap">${n} ${label}</span>` : '';
    const chips = chip(cnt('in_house'), 'In House', 'rgba(46,158,98,0.15)', '#2e9e62', 'rgba(46,158,98,0.3)')
      + chip(cnt('in_storage'), 'In Storage', 'rgba(232,162,52,0.15)', '#e8a234', 'rgba(232,162,52,0.3)')
      + chip(cnt('shipped'), 'Shipped', 'var(--surface2)', 'var(--muted)', 'var(--border)')
      + chip(cnt('retained'), 'Retained', 'rgba(124,108,200,0.15)', '#8a7fd0', 'rgba(124,108,200,0.3)');
    const allShipped = !items.some(artIsHere);
    const border = allShipped ? 'var(--border)' : items.some(i => i.status === 'in_house') ? 'rgba(46,158,98,0.4)' : 'rgba(232,162,52,0.4)';
    return `<div style="background:var(--surface);border:1px solid ${border};border-radius:10px;padding:16px 20px;margin-bottom:10px;display:flex;align-items:center;gap:16px;cursor:pointer;transition:all .15s"
      onclick="openReceiptModal({receiptId:'${u.rid}'})"
      onmouseover="this.style.background='var(--surface2)'" onmouseout="this.style.background='var(--surface)'">
      <div style="font-size:24px;flex-shrink:0">${allShipped ? '🚚' : '📦'}</div>
      <div style="flex:1;min-width:0">
        <div style="font-size:14px;font-weight:600;color:var(--text);margin-bottom:4px">Delivery &middot; ${items.length} items</div>
        <div style="font-size:12px;color:var(--muted);margin-bottom:4px">${items.map(i => esc(i.desc) + (i.owner === 'nu_labs' ? ' (ours)' : '')).join(' &middot; ')}</div>
        <div style="display:flex;flex-wrap:wrap;gap:12px;font-size:11px;color:var(--muted)">
          <span>📥 Received ${fmt(f.receivedDate)}${f.receivedBy ? ' by '+esc(f.receivedBy) : ''}${f.receivedCarrier ? ' via '+esc(f.receivedCarrier) : ''}</span>
          ${f.receivedNotes ? `<span>📝 ${esc(f.receivedNotes)}</span>` : ''}
          <span style="color:var(--amber);font-weight:600" title="Bill of lading and other paperwork for the whole delivery">&#x1F4CE; Delivery paperwork</span>
        </div>
      </div>
      <div style="display:flex;flex-direction:column;gap:4px;align-items:flex-end;flex-shrink:0">${chips}</div>
    </div>`;
  };

  const cards = articles.length === 0
    ? `<div style="text-align:center;padding:60px;color:var(--muted)"><div style="font-size:36px;margin-bottom:12px">📦</div><div>No articles logged for this project yet.</div></div>`
    : units.map(u => {
        if (u.items) return deliveryCard(u);
        const a = u.a;
        const status = a.status || 'in_house';
        const icon        = status === 'in_house' ? '📦' : status === 'in_storage' ? '🗃' : status === 'retained' ? '🏷' : '🚚';
        const borderColor = status === 'in_house' ? 'rgba(46,158,98,0.4)' : status === 'in_storage' ? 'rgba(232,162,52,0.4)' : 'var(--border)';
        const badge = status === 'in_house'
          ? '<span style="font-size:10px;font-weight:700;padding:3px 10px;border-radius:10px;background:rgba(46,158,98,0.15);color:#2e9e62;border:1px solid rgba(46,158,98,0.3);flex-shrink:0">In House</span>'
          : status === 'in_storage'
            ? '<span style="font-size:10px;font-weight:700;padding:3px 10px;border-radius:10px;background:rgba(232,162,52,0.15);color:#e8a234;border:1px solid rgba(232,162,52,0.3);flex-shrink:0">In Storage</span>'
            : status === 'retained'
              ? '<span title="Closed out — NU Labs property, stays here" style="font-size:10px;font-weight:700;padding:3px 10px;border-radius:10px;background:rgba(124,108,200,0.15);color:#8a7fd0;border:1px solid rgba(124,108,200,0.3);flex-shrink:0">Retained</span>'
              : '<span style="font-size:10px;font-weight:600;padding:3px 10px;border-radius:10px;background:var(--surface2);color:var(--muted);border:1px solid var(--border);flex-shrink:0">Shipped</span>';
        return `<div style="background:var(--surface);border:1px solid ${borderColor};border-radius:10px;padding:16px 20px;margin-bottom:10px;display:flex;align-items:center;gap:16px;cursor:pointer;transition:all .15s"
          onclick="openArticleModal('${a._id}','${projId}')"
          onmouseover="this.style.background='var(--surface2)'" onmouseout="this.style.background='var(--surface)'">
          <div style="font-size:24px;flex-shrink:0">${icon}</div>
          <div style="flex:1;min-width:0">
            <div style="font-size:14px;font-weight:600;color:var(--text);margin-bottom:4px">${a.desc}${artOwnerPill(a)}</div>
            <div style="display:flex;flex-wrap:wrap;gap:12px;font-size:11px;color:var(--muted)">
              <span>📥 Received ${fmt(a.receivedDate)}${a.receivedBy ? ' by '+a.receivedBy : ''}${a.receivedCarrier ? ' via '+a.receivedCarrier : ''}</span>
              ${a.receivedNotes ? `<span>📝 ${a.receivedNotes}</span>` : ''}
              ${a.shippedDate ? `<span>📤 Shipped ${fmt(a.shippedDate)}${a.carrier ? ' via '+a.carrier : ''}</span>` : ''}
              ${a.status === 'retained' ? `<span>🏷 Retained ${fmt(a.retainedDate)}${a.retainedBy ? ' by '+esc(a.retainedBy) : ''}${a.retainedNote ? ' — '+esc(a.retainedNote) : ''}</span>` : ''}
              ${a.notes ? `<span>📝 ${a.notes}</span>` : ''}
              ${a.receiptId ? `<span onclick="event.stopPropagation();openReceiptModal({receiptId:'${a.receiptId}'})" style="color:var(--amber);cursor:pointer;font-weight:600" title="Bill of lading and other paperwork for the whole delivery">&#x1F4CE; Delivery paperwork${articleStore.filter(x => x.receiptId === a.receiptId).length > 1 ? ' (' + articleStore.filter(x => x.receiptId === a.receiptId).length + ' items)' : ''}</span>` : ''}
            </div>
          </div>
          ${badge}
        </div>`;
      }).join('');

  // Header counts — show whichever statuses have items
  const headerParts = [];
  if (inHouseCount   > 0) headerParts.push(`<span style="color:#2e9e62;font-weight:600">${inHouseCount} in house</span>`);
  if (inStorageCount > 0) headerParts.push(`<span style="color:#e8a234;font-weight:600">${inStorageCount} in storage</span>`);
  const headerLine = headerParts.length > 0
    ? `<div style="font-size:12px;margin-top:2px">${headerParts.join(' · ')}</div>`
    : `<div style="font-size:12px;color:var(--muted);margin-top:2px">${articles.length} article${articles.length!==1?'s':''} logged</div>`;

  el.innerHTML = `
    <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:20px">
      <div>
        <div style="font-family:'DM Serif Display',serif;font-size:20px;color:var(--text)">📦 Shipping & Receiving</div>
        ${headerLine}
      </div>
      <button class="btn btn-primary" onclick="openReceiptModal({projId:'${projId}'})">+ Log Article</button>
    </div>
    ${cards}
    <div id="plProjSection" style="margin-top:26px"></div>`;
  if (typeof plRenderProjSection === 'function') plRenderProjSection(projId);
}

function openArticleModal(articleId, projId) {
  _editingArticleId = articleId || null;
  _articleProjId = projId || null;

  const a = articleId ? articleStore.find(x => x._id === articleId) : null;
  document.getElementById('articleModalTitle').textContent = a ? 'Edit Test Article' : 'Receive Test Article';
  document.getElementById('articleDeleteBtn').style.display = a ? 'inline-flex' : 'none';
  // Packing List: for saved articles that haven't shipped yet (packing.js).
  const packBtn = document.getElementById('articlePackBtn');
  const canPl = !!(a && artIsHere(a) && typeof plFromArticle === 'function' && typeof can === 'function' && can('create_packing_lists'));
  if (packBtn) packBtn.style.display = canPl ? 'inline-flex' : 'none';
  // Incoming list: document a drop-off that came without paperwork (packing.js).
  const inBtn = document.getElementById('articleIncomingBtn');
  if (inBtn) inBtn.style.display = canPl ? 'inline-flex' : 'none';
  // New article: "No packing list came with it" → Save goes straight into an incoming packing list.
  const noPlRow = document.getElementById('articleNoPlRow'), noPl = document.getElementById('articleNoPl');
  if (noPl) noPl.checked = false;
  if (noPlRow) noPlRow.style.display = (!a && typeof plFromArticle === 'function' && typeof can === 'function' && can('create_packing_lists')) ? 'flex' : 'none';
  // On a multi-item receipt: job, client and inbound details belong to the receipt
  // (receiving.js) — shown as a summary with "Edit receipt" instead of fields here.
  const onReceipt = !!(a && a.receiptId);
  const rBox = document.getElementById('articleReceiptBox');
  if (rBox) {
    rBox.style.display = a ? 'block' : 'none';
    rBox.innerHTML = a && typeof rcArticleSummary === 'function' ? rcArticleSummary(a) : '';
  }
  if (a && a.receiptId && typeof attMount === 'function') attMount('receipt', a.receiptId, 'rcItemAtt', { canAdd: true });
  ['articleClientField', 'articleInboundSection'].forEach(id => {
    const el = document.getElementById(id); if (el) el.style.display = onReceipt ? 'none' : '';
  });

  // Attachments: scanned delivery paperwork, box-label photos (attachments.js).
  if (typeof attMount === 'function') attMount('test_article', a ? a._id : null, 'articleAttachments');
  const today = new Date().toISOString().split('T')[0];
  document.getElementById('articleDesc').value = a ? a.desc : '';
  document.getElementById('articleReceivedDate').value = a ? a.receivedDate : today;
  // Carrier boxes: standard carriers plus anything typed before (packing.js plCarrierOptions).
  const cList = document.getElementById('articleCarrierList');
  if (cList) {
    const opts = typeof plCarrierOptions === 'function' ? plCarrierOptions()
      : ['UPS', 'FedEx', 'USPS', 'Customer Delivered', 'Customer Pickup', 'Hand Delivered'];
    cList.innerHTML = opts.map(c => `<option value="${String(c).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')}">`).join('');
  }
  const rcEl = document.getElementById('articleReceivedCarrier');
  if (rcEl) rcEl.value = a ? (a.receivedCarrier || '') : '';
  const rnEl = document.getElementById('articleReceivedNotes');
  if (rnEl) rnEl.value = a ? (a.receivedNotes || '') : '';
  // Date Shipped prefills with today (per Scott) so shipping an item costs zero
  // keystrokes. saveArticle() discards the date if no carrier is selected, so a
  // plain receive entry never gets a false ship date. Existing records keep
  // their saved date; already-shipped legacy rows are never touched.
  document.getElementById('articleShippedDate').value = a ? (a.shippedDate || today) : today;
  document.getElementById('articleCarrier').value = a ? (a.carrier || '') : '';
  document.getElementById('articleNotes').value = a ? a.notes : '';
  // Received By is auto-stamped: original receiver on existing records, the
  // logged-in user on new ones. Shown read-only in the Inbound header.
  const rbNote = document.getElementById('articleReceivedByNote');
  if (rbNote) {
    const rbName = a ? (a.receivedBy || '') : ((typeof currentEmployee !== 'undefined' && currentEmployee && currentEmployee.name) || '');
    rbNote.textContent = rbName ? '· received by ' + rbName : '';
  }
  // Status dropdown — defaults to 'in_house' for new records.
  const statusEl = document.getElementById('articleStatus');
  if (statusEl) statusEl.value = a ? (a.status || 'in_house') : 'in_house';
  // Owner + close-out (Dec 14, 2026).
  const ownerEl = document.getElementById('articleOwnerNu');
  if (ownerEl) ownerEl.checked = !!(a && a.owner === 'nu_labs');
  const coBtn = document.getElementById('articleCloseOutBtn');
  if (coBtn) coBtn.style.display = a && artIsHere(a) ? 'inline-flex' : 'none';
  const retInfo = document.getElementById('articleRetainedInfo');
  if (retInfo) {
    const on = !!(a && a.status === 'retained');
    retInfo.style.display = on ? 'block' : 'none';
    retInfo.textContent = on ? `🏷 Closed out ${a.retainedDate || ''}${a.retainedBy ? ' by ' + a.retainedBy : ''}${a.retainedNote ? ' — ' + a.retainedNote : ''}. Set Status back to In House to reopen.` : '';
  }

  // Project picker — show when no project context (global panel) or editing
  const projField = document.getElementById('articleProjField');
  const projSel   = document.getElementById('articleProjSelect');
  const effectiveProjId = projId || (a ? a.projId : null);
  const openProjects = projects.filter(p => (projectInfo[p.id]||{}).status !== 'closed')
    .sort((a,b) => a.name.localeCompare(b.name));

  // If the article is tied to a CLOSED project, include that project at the
  // top of the dropdown (flagged "(closed)") so the current linkage is
  // visible and editable on historical records. Without this, editing an
  // article from a closed project shows "— Select Project —" even though
  // the link is intact.
  const closedCurrent = effectiveProjId && !openProjects.find(p => p.id === effectiveProjId)
    ? projects.find(p => p.id === effectiveProjId)
    : null;
  const dropdownProjects = closedCurrent ? [closedCurrent, ...openProjects] : openProjects;

  projSel.innerHTML = '<option value="">— Select Project —</option>' +
    dropdownProjects.map(p => {
      const isClosed = closedCurrent && p.id === closedCurrent.id;
      return `<option value="${p.id}" ${effectiveProjId===p.id?'selected':''}>${p.emoji} ${p.name}${isClosed ? ' (closed)' : ''}</option>`;
    }).join('');
  // Hide picker only when opening from within a project tab (projId locked),
  // or when the job lives on the article's receipt.
  projField.style.display = (projId && !articleId) || onReceipt ? 'none' : '';

  // Populate client picker
  const clientSearch = document.getElementById('articleClientSearch');
  const clientIdInp  = document.getElementById('articleClientId');
  if (clientSearch && clientIdInp) {
    if (a) {
      // Editing existing article — use its saved client
      const existingClient = clientStore.find(c => c.id === a.clientId);
      clientSearch.value = existingClient ? existingClient.name : (a.clientName || '');
      clientIdInp.value  = a.clientId || '';
    } else if (projId) {
      // New article from within a project — auto-fill the project's client
      const info = projectInfo[projId] || {};
      const projClient = info.clientId ? clientStore.find(c => c.id === info.clientId) : null;
      clientSearch.value = projClient ? projClient.name : (info.client || '');
      clientIdInp.value  = info.clientId || '';
    } else {
      clientSearch.value = '';
      clientIdInp.value  = '';
    }
  }

  document.getElementById('articleModal').classList.add('open');
  setTimeout(() => document.getElementById('articleDesc').focus(), 80);
}

function closeArticleModal() {
  document.getElementById('articleModal').classList.remove('open');
  _editingArticleId = null;
}

// Auto-link outbound fields → status.
// The shipped date now prefills with today, so the date alone is no longer a
// "this shipped" signal — the CARRIER is. Date + carrier both present flips
// status to 'shipped' (even from an explicit 'in_storage' — a carrier is a
// strong enough signal the item actually left the building). Clearing the
// date reverts a 'shipped' status to 'in_house'. A date with no carrier
// leaves status alone; saveArticle() discards that date on save.
function articleOutboundChanged() {
  const dateEl    = document.getElementById('articleShippedDate');
  const carrierEl = document.getElementById('articleCarrier');
  const statusEl  = document.getElementById('articleStatus');
  if (!dateEl || !carrierEl || !statusEl) return;
  if (dateEl.value && carrierEl.value) {
    if (statusEl.value !== 'shipped') statusEl.value = 'shipped';
  } else if (!dateEl.value) {
    if (statusEl.value === 'shipped') statusEl.value = 'in_house';
  }
}

async function saveArticle() {
  const desc = document.getElementById('articleDesc').value.trim();
  if (!desc) {
    const inp = document.getElementById('articleDesc');
    inp.style.borderColor = 'var(--red)'; setTimeout(() => inp.style.borderColor='', 1800);
    return;
  }

  // Item on a receipt: job/client/inbound are the receipt's (receiving.js), not edited here.
  const onReceipt = !!(_editingArticleId && articleStore.find(a => a._id === _editingArticleId)?.receiptId);

  // Resolve project — use picker value if visible, otherwise use locked _articleProjId
  const projField = document.getElementById('articleProjField');
  const projSel   = document.getElementById('articleProjSelect');
  const resolvedProjId = (projField.style.display !== 'none' ? projSel.value : null) || _articleProjId;
  const hasClient = document.getElementById('articleClientId')?.value || document.getElementById('articleClientSearch')?.value.trim();
  if (!onReceipt && !resolvedProjId && !hasClient) {
    projSel.style.borderColor = 'var(--red)'; setTimeout(() => projSel.style.borderColor='', 1800);
    toast('⚠ Please select a project or client'); return;
  }

  const clientId   = document.getElementById('articleClientId')?.value || null;
  const clientName = document.getElementById('articleClientSearch')?.value.trim() || '';
  const resolvedClient = clientStore.find(c => c.id === clientId);

  const oldArticle = _editingArticleId ? articleStore.find(a => a._id === _editingArticleId) : null;
  const wantIncomingPl = !_editingArticleId && !!document.getElementById('articleNoPl')?.checked;
  let newArticleId = null;

  // Scott's rule: the shipped date prefills with today, so it only "counts"
  // when a carrier is selected. No carrier → discard the date. Exception:
  // records that were ALREADY shipped keep their date regardless, so opening
  // a legacy shipped record (which may have no carrier) for an unrelated edit
  // can never wipe its ship date.
  let shippedDate = document.getElementById('articleShippedDate').value || null;
  const outCarrier = document.getElementById('articleCarrier').value.trim() || null;
  const wasShipped = !!(oldArticle && oldArticle.shippedDate);
  let status = document.getElementById('articleStatus')?.value || 'in_house';
  if (shippedDate && !outCarrier && !wasShipped) {
    shippedDate = null;
    if (status === 'shipped') status = 'in_house'; // keep record consistent with the discarded date
  }

  // Received By is auto-stamped: logged-in user on create, original receiver
  // preserved on edit (the editor's name never overwrites the receiver's).
  const receivedBy = oldArticle
    ? (oldArticle.receivedBy || null)
    : ((typeof currentEmployee !== 'undefined' && currentEmployee && currentEmployee.name) || null);

  const payload = {
    project_id:       resolvedProjId || null,
    client_id:        clientId || null,
    client_name:      resolvedClient ? resolvedClient.name : clientName || null,
    description:      desc,
    received_date:    document.getElementById('articleReceivedDate').value || null,
    received_by:      receivedBy,
    received_carrier: document.getElementById('articleReceivedCarrier')?.value.trim() || null,
    received_notes:   document.getElementById('articleReceivedNotes')?.value.trim() || null,
    shipped_date:     shippedDate,
    carrier:          outCarrier,
    notes:            document.getElementById('articleNotes').value.trim() || null,
    status:           status,
    owner:            (status === 'retained' || document.getElementById('articleOwnerNu')?.checked) ? 'nu_labs' : 'client',
  };
  // Retained stamps: kept from an earlier close-out, set now if picked from Status, cleared when reopened.
  if (status === 'retained') {
    const was = oldArticle && oldArticle.status === 'retained';
    payload.retained_date = was && oldArticle.retainedDate ? oldArticle.retainedDate : artLocalToday();
    payload.retained_by   = was ? (oldArticle.retainedBy || null) : artMe();
    payload.retained_note = was ? (oldArticle.retainedNote || null) : null;
  } else {
    payload.retained_date = null; payload.retained_by = null; payload.retained_note = null;
  }
  const justShipped = oldArticle && status === 'shipped' && oldArticle.status !== 'shipped' ? oldArticle._id : null;

  if (onReceipt) {
    Object.assign(payload, {
      project_id: oldArticle.projId || null, client_id: oldArticle.clientId || null, client_name: oldArticle.clientName || null,
      received_date: oldArticle.receivedDate || null, received_by: oldArticle.receivedBy || null,
      received_carrier: oldArticle.receivedCarrier || null, received_notes: oldArticle.receivedNotes || null,
    });
  }

  if (_editingArticleId) {
    if (sb) {
      const { error } = await sb.from('test_articles').update(payload).eq('id', _editingArticleId);
      if (error) { toast('⚠ Save error: ' + error.message); return; }
    }
    const idx = articleStore.findIndex(a => a._id === _editingArticleId);
    if (idx > -1) articleStore[idx] = { ...articleStore[idx], ...mapArticle({ id: _editingArticleId, ...payload, receipt_id: articleStore[idx].receiptId, created_at: articleStore[idx].createdAt }) };
    // Log shipped event if shipped date was just set
    if (payload.shipped_date && (!oldArticle || !oldArticle.shippedDate)) {
      const projLabel = projects.find(p => p.id === resolvedProjId)?.name || desc;
      logActivity('shipping', _editingArticleId, projLabel, `📤 Shipped: ${desc}${payload.carrier ? ' via ' + payload.carrier : ''}`);
    }
    // Log received date change if it was updated
    if (oldArticle && payload.received_date && payload.received_date !== oldArticle.receivedDate) {
      const projLabel = projects.find(p => p.id === resolvedProjId)?.name || desc;
      logActivity('shipping', _editingArticleId, projLabel, `📥 Received date updated: ${desc}`);
    }
    // Job set for the first time (drop-off logged before the job existed):
    // its packing lists pick the job up too (packing.js).
    if (!onReceipt && oldArticle && !oldArticle.projId && payload.project_id && typeof plFillJobForArticles === 'function') {
      plFillJobForArticles([_editingArticleId], payload.project_id);
    }
    if (status === 'retained' && oldArticle && oldArticle.status !== 'retained') {
      const projLabel = projects.find(p => p.id === resolvedProjId)?.name || desc;
      logActivity('shipping', _editingArticleId, projLabel, `🏷 Retained (NU Labs property): ${desc}`);
    }
    toast('Article updated');
  } else {
    if (sb) {
      const { data, error } = await sb.from('test_articles').insert(payload).select().single();
      if (error) { toast('⚠ Save error: ' + error.message); return; }
      if (data) {
        newArticleId = data.id;
        articleStore.push(mapArticle(data));
        // Log received event for new article
        const projLabel = projects.find(p => p.id === resolvedProjId)?.name || desc;
        logActivity('shipping', data.id, projLabel, `📥 Received: ${desc}${payload.received_by ? ' — received by ' + payload.received_by : ''}`);
      }
    } else {
      articleStore.push({ _id: 'local-'+Date.now(), projId: resolvedProjId, desc, receivedDate: payload.received_date||'', receivedBy: payload.received_by||'', receivedCarrier: payload.received_carrier||'', receivedNotes: payload.received_notes||'', shippedDate: payload.shipped_date||'', carrier: payload.carrier||'', notes: payload.notes||'', status: payload.status, createdAt: new Date().toISOString().split('T')[0] });
    }
    toast('📦 Article logged');
  }

  closeArticleModal();
  // Refresh whichever view is active
  const activeProjId = resolvedProjId || activeProjectId;
  if (document.getElementById('panel-shipping')?.classList.contains('active')) renderShippingGlobal();
  if (document.getElementById('sub-shipping')?.classList.contains('active') && activeProjId) renderShippingProjTab(activeProjId);
  if (activeProjId) renderInfoSheet(activeProjId);
  // Last customer item on the job just shipped → offer to close out our own items still here.
  if (justShipped && await artOfferRetain([justShipped])) artRefreshViews(activeProjId);
  // No paperwork came with it → start the incoming packing list now, carrying the receipt details over.
  if (wantIncomingPl && newArticleId && typeof plFromArticle === 'function') {
    plFromArticle(newArticleId, 'incoming', { date: payload.received_date, via: payload.received_carrier });
  }
}

async function deleteArticle() {
  if (!_editingArticleId) return;
  if (!confirm('Delete this article record? This cannot be undone.')) return;
  if (sb) {
    const { error } = await sb.from('test_articles').delete().eq('id', _editingArticleId);
    if (error) { toast('⚠ Delete error'); return; }
  }
  articleStore = articleStore.filter(a => a._id !== _editingArticleId);
  toast('Article deleted');
  closeArticleModal();
  const activeProjId = activeProjectId;
  if (document.getElementById('panel-shipping')?.classList.contains('active')) renderShippingGlobal();
  if (activeProjId) { renderShippingProjTab(activeProjId); renderInfoSheet(activeProjId); }
}

function articleClientFilter(q) {
  const drop = document.getElementById('articleClientDrop');
  const idInp = document.getElementById('articleClientId');
  if (!drop) return;
  const matches = clientStore.filter(c => !q || c.name.toLowerCase().includes(q.toLowerCase())).slice(0, 8);
  if (!matches.length) { drop.style.display = 'none'; return; }
  drop.innerHTML = matches.map(c =>
    '<div style="padding:8px 12px;cursor:pointer;font-size:13px;color:var(--text);border-bottom:1px solid var(--border)" ' +
    'onmousedown="articlePickClient(\'' + c.id + '\',\'' + c.name.replace(/'/g,"\\'") + '\')"' +
    'onmouseover="this.style.background=\'var(--surface2)\'" onmouseout="this.style.background=\'\'">' +
    c.name + '</div>'
  ).join('');
  drop.style.display = '';
}

function articlePickClient(id, name) {
  document.getElementById('articleClientId').value = id;
  document.getElementById('articleClientSearch').value = name;
  document.getElementById('articleClientDrop').style.display = 'none';
}

function openClientsPanel(el) {
  activeProjectId = null;
  document.querySelectorAll('.nav-item').forEach(n => n.classList.remove('active'));
  if (el) el.classList.add('active');
  document.getElementById('topbarName').textContent = 'Clients';
  
  document.querySelectorAll('.view-panel').forEach(p => p.classList.remove('active'));
  document.getElementById('panel-clients').classList.add('active');
  renderClientsPanel('');
}

let _clientSearchQuery = '';
let _clientsPanelView  = 'all'; // 'all' | 'outreach'
let _outreachStatusFilter = 'all'; // 'all' | 'cold' | 'reached_out' | 'unresponsive'

// ===== OUTREACH STATUS — Push 1 =====
// Pill renderer for the 5 outreach states. Used in drawer contact rows.
// Colors are tuned for both light and dark mode by leaning on the existing
// CSS variables for amber/green/red and using neutral-with-alpha for cold.
function renderOutreachStatusPill(status, lastActiveAt) {
  const cfg = {
    cold:           { label: 'cold',           bg: 'rgba(136,135,128,0.15)', fg: 'var(--muted)' },
    reached_out:    { label: 'reached out',    bg: 'rgba(232,162,52,0.15)',  fg: 'var(--amber)' },
    unresponsive:   { label: 'unresponsive',   bg: 'rgba(208,64,64,0.10)',   fg: '#c97070' },
    active:         { label: 'active',         bg: 'rgba(46,158,98,0.15)',   fg: 'var(--green)' },
    do_not_contact: { label: 'do not contact', bg: 'rgba(208,64,64,0.20)',   fg: 'var(--red)' },
  };
  const c = cfg[status] || cfg.cold;
  const pill = `<span style="display:inline-flex;align-items:center;font-size:10.5px;font-weight:500;padding:2px 9px;border-radius:11px;background:${c.bg};color:${c.fg};white-space:nowrap;line-height:1.4;font-family:'DM Sans',sans-serif">${c.label}</span>`;
  if (status === 'active' && lastActiveAt) {
    const d = new Date(lastActiveAt).toLocaleDateString('en-US', { month:'short', day:'numeric' });
    return pill + `<span style="font-size:10.5px;color:var(--muted);font-weight:400;margin-left:6px" title="Last marked active">&middot; ${d}</span>`;
  }
  return pill;
}

// Mark a contact as active. Sets status=active + last_active_at=now().
// Used when a contact engages (replies, hands over a PO, joins a call, etc.)
// where there's no other automatic trigger.
async function markContactActive(id) {
  const ct = contactStore.find(c => c.id === id);
  if (!ct) return;
  const nowIso = new Date().toISOString();
  ct.outreachStatus = 'active';
  ct.lastActiveAt = nowIso;
  if (sb) {
    try {
      await sb.from('contacts').update({
        outreach_status: 'active',
        last_active_at: nowIso,
      }).eq('id', id);
    } catch(e) {
      console.warn('markContactActive DB update failed:', e);
      toast('⚠ Could not save — try again');
      return;
    }
  }
  toast('✓ Marked as active');
  // Re-render both layers — chip counts live in the outer panel, pill/notes
  // live in the drawer. Skipping the panel refresh when the drawer is open
  // (the previous behavior) left chip counts stale.
  if (typeof renderClientsPanel === 'function') renderClientsPanel();
  if (document.getElementById('clientDrawer')?.classList.contains('open')) {
    renderClientDrawerBody();
  }
}

// Compute contacts that are "due for outreach". Returns an array sorted
// by stalest-first.
// Outreach Status — Push 1 (revised):
//   • do_not_contact and active are always excluded
//   • statusFilter='all' or 'cold' (the default view) shows ONLY cold
//     contacts passing the staleness + no-open-project filters — i.e.
//     the "to-do list" of fresh outreach candidates. Emailing one moves
//     it to reached_out and it drops off this view.
//   • statusFilter='reached_out' shows all reached_out contacts regardless
//     of recency or client project state (pipeline tracking view)
//   • statusFilter='unresponsive' same idea — all unresponsive contacts
function _computeOutreachQueue(statusFilter) {
  const SIX_MONTHS_MS = 180 * 24 * 60 * 60 * 1000;
  const now = Date.now();

  // Which clients have at least one open project?
  const openByClient = {};
  for (const p of projects) {
    const pi = projectInfo[p.id] || {};
    if (!pi.clientId) continue;
    if ((pi.status || 'active') !== 'closed') openByClient[pi.clientId] = true;
  }

  return contactStore.filter(ct => {
    if (!ct.email || !ct.email.trim()) return false;       // must have email
    if (ct.emailInvalid) return false;                     // bounced/invalid
    if (ct.outreachStatus === 'do_not_contact') return false; // opt-out
    if (ct.outreachStatus === 'active') return false;      // currently engaged

    const status = ct.outreachStatus || 'cold';

    // Pipeline-tracking filters: show all contacts in that specific state
    // with no further gating. Lets the user see who they've reached out to
    // / given up on regardless of recency.
    if (statusFilter === 'reached_out') return status === 'reached_out';
    if (statusFilter === 'unresponsive') return status === 'unresponsive';

    // Default ('all' or 'cold' or anything else): show fresh-outreach
    // candidates only. Cold status + passing the staleness rules.
    if (status !== 'cold') return false;
    if (openByClient[ct.clientId]) return false;
    if (ct.lastEmailAt) {
      const lastMs = new Date(ct.lastEmailAt).getTime();
      if (lastMs > now - SIX_MONTHS_MS) return false;
    }
    return true;
  });
}

// Render the Due-for-Outreach view: contacts grouped by client, split into two
// sub-groups — past customers (had at least one closed job, stalest first) and
// prospects (never had a job, alphabetical). Search query (q) filters by
// contact name, contact email, or client name.
function _renderOutreachQueue(contacts, q) {
  const fmtDate = iso => iso
    ? new Date(iso).toLocaleDateString('en-US', {month:'short', day:'numeric', year:'numeric'})
    : 'Never';
  const esc = s => (s||'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');

  // Apply search filter
  let filtered = contacts;
  if (q) {
    const ql = q.toLowerCase();
    filtered = contacts.filter(ct => {
      const fullName = ((ct.firstName||'') + ' ' + (ct.lastName||'')).toLowerCase();
      const email = (ct.email||'').toLowerCase();
      const clientName = ((clientStore.find(c => c.id === ct.clientId)||{}).name || '').toLowerCase();
      return fullName.includes(ql) || email.includes(ql) || clientName.includes(ql);
    });
  }

  if (filtered.length === 0) {
    if (contacts.length === 0) {
      return `<div style="text-align:center;padding:60px 20px;color:var(--muted)">
        <div style="font-size:40px;margin-bottom:12px">🎉</div>
        <div style="font-size:14px;line-height:1.5">Everyone has been touched recently<br>or is at an active client.</div>
      </div>`;
    }
    return `<div style="text-align:center;padding:60px 20px;color:var(--muted);font-size:13px">No contacts match "${esc(q)}".</div>`;
  }

  // Group by client
  const byClient = {};
  for (const ct of filtered) {
    if (!byClient[ct.clientId]) byClient[ct.clientId] = [];
    byClient[ct.clientId].push(ct);
  }

  // Index closed projects by clientId in a single pass (avoids O(clients × projects)).
  // Since clients in this queue have no non-closed projects, their projects
  // are either all closed or none exist.
  const closedProjsByClient = {};
  for (const p of projects) {
    const pi = projectInfo[p.id] || {};
    if (pi.status !== 'closed' || !pi.clientId) continue;
    if (!closedProjsByClient[pi.clientId]) closedProjsByClient[pi.clientId] = [];
    closedProjsByClient[pi.clientId].push(p);
  }

  // Resolve per-client metadata: most recent closed project (by endDate desc, nulls last).
  const lastClosed = {}; // cid -> { jobNum, endDate } | null
  for (const cid of Object.keys(byClient)) {
    const list = closedProjsByClient[cid];
    if (!list || list.length === 0) { lastClosed[cid] = null; continue; }
    let top = list[0];
    let topEnd = (projectInfo[top.id]||{}).endDate || '';
    for (let i = 1; i < list.length; i++) {
      const e = (projectInfo[list[i].id]||{}).endDate || '';
      // Prefer non-empty endDate; among non-empty pick the larger (more recent).
      if ((e && !topEnd) || (e && topEnd && e > topEnd)) { top = list[i]; topEnd = e; }
    }
    lastClosed[cid] = {
      jobNum: (top.name.match(/^\d+/)||[''])[0],
      endDate: topEnd,
    };
  }

  // Split client ids into two sub-groups
  const customerIds = [];
  const prospectIds = [];
  for (const cid of Object.keys(byClient)) {
    if (lastClosed[cid]) customerIds.push(cid);
    else prospectIds.push(cid);
  }

  // Customers: oldest closed date first; missing endDate goes to bottom.
  customerIds.sort((a, b) => {
    const ad = lastClosed[a].endDate;
    const bd = lastClosed[b].endDate;
    if (!ad && !bd) return 0;
    if (!ad) return 1;
    if (!bd) return -1;
    return ad.localeCompare(bd);
  });

  // Prospects: alphabetical by client name.
  prospectIds.sort((a, b) => {
    const an = (clientStore.find(c => c.id === a) || {}).name || '';
    const bn = (clientStore.find(c => c.id === b) || {}).name || '';
    return an.localeCompare(bn);
  });

  // Within each client: never-contacted first, then oldest-last-contact first.
  for (const cid of [...customerIds, ...prospectIds]) {
    byClient[cid].sort((a, b) => {
      if (!a.lastEmailAt && !b.lastEmailAt) {
        return ((a.firstName||'') + (a.lastName||'')).localeCompare((b.firstName||'') + (b.lastName||''));
      }
      if (!a.lastEmailAt) return -1;
      if (!b.lastEmailAt) return 1;
      return new Date(a.lastEmailAt) - new Date(b.lastEmailAt);
    });
  }

  // Build one client section (header row + contact rows)
  const buildClientSection = (cid, isProspect) => {
    const client = clientStore.find(c => c.id === cid);
    const clientName = (client && client.name) || '(unknown client)';
    const cts = byClient[cid];

    const rows = cts.map(ct => {
      const fullName = ((ct.firstName||'') + ' ' + (ct.lastName||'')).trim() || '(no name)';
      const daysSince = ct.lastEmailAt
        ? Math.floor((Date.now() - new Date(ct.lastEmailAt).getTime()) / (1000 * 60 * 60 * 24))
        : null;
      const lastLabel = ct.lastEmailAt
        ? 'Last: ' + fmtDate(ct.lastEmailAt) + ' (' + daysSince + 'd ago)'
        : 'Never contacted';
      const tip = ('Send email to ' + (ct.firstName || 'this contact')
                   + ' • ' + lastLabel
                   + ' • ⚠ Due for outreach').replace(/"/g,'&quot;');
      return `<div style="display:flex;align-items:center;gap:12px;padding:10px 14px;background:var(--surface);border:1px solid var(--border);border-radius:8px;margin-bottom:6px">
        <div style="flex:1;min-width:0">
          <div style="font-size:13px;font-weight:600;color:var(--text)">${esc(fullName)}</div>
          <div style="font-size:11.5px;color:var(--blue);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(ct.email||'')}</div>
        </div>
        <div style="font-size:11px;color:var(--muted);font-family:'JetBrains Mono',monospace;flex-shrink:0">${esc(lastLabel)}</div>
        <button class="client-action-btn"
          onclick="openEmailContactModal({clientId:'${cid}',contactId:'${ct.id}'})"
          title="${tip}"
          style="color:var(--amber);flex-shrink:0">&#x2709;</button>
      </div>`;
    }).join('');

    // Right-side metadata: job# + closed date for customers, count only for prospects
    let headerMeta;
    if (isProspect) {
      headerMeta = `<div style="font-size:12px;color:var(--muted);white-space:nowrap">${cts.length} contact${cts.length!==1?'s':''}</div>`;
    } else {
      const m = lastClosed[cid];
      const dateLabel = m.endDate ? 'closed ' + fmtDate(m.endDate) : 'closed (date unknown)';
      headerMeta = `<div style="font-size:12px;color:var(--muted);white-space:nowrap">
        Last: <span style="font-family:'JetBrains Mono',monospace;color:var(--amber);font-weight:600">#${esc(m.jobNum||'?')}</span>
        <span style="opacity:.6"> · </span>${dateLabel}
        <span style="opacity:.6"> · </span>${cts.length} contact${cts.length!==1?'s':''}
      </div>`;
    }

    return `<div style="margin-bottom:18px">
      <div style="display:flex;align-items:baseline;justify-content:space-between;padding:10px 14px;margin-bottom:6px;gap:14px;background:rgba(232,162,52,0.08);border-left:3px solid var(--amber);border-radius:6px;cursor:pointer" onclick="openClientDrawer('${cid}')" title="Open client">
        <div style="font-size:14px;font-weight:600;color:var(--text)">${esc(clientName)}</div>
        ${headerMeta}
      </div>
      ${rows}
    </div>`;
  };

  const subgroupHeader = (label, count) =>
    `<div style="display:flex;align-items:center;gap:10px;margin:0 0 14px">
      <span style="font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;color:var(--muted)">${label}</span>
      <span style="flex:1;height:1px;background:var(--border)"></span>
      <span style="font-size:11px;color:var(--muted)">${count} client${count!==1?'s':''}</span>
    </div>`;

  const customerCount = customerIds.length;
  const prospectCount = prospectIds.length;

  let body = '';
  if (customerCount > 0) {
    body += `<div id="outreach-grp-customers" style="margin-bottom:28px;scroll-margin-top:60px">
      ${subgroupHeader('Past customers — oldest job first', customerCount)}
      ${customerIds.map(cid => buildClientSection(cid, false)).join('')}
    </div>`;
  }
  if (prospectCount > 0) {
    body += `<div id="outreach-grp-prospects" style="scroll-margin-top:60px">
      ${subgroupHeader('Prospects — never had a job', prospectCount)}
      ${prospectIds.map(cid => buildClientSection(cid, true)).join('')}
    </div>`;
  }

  // Summary banner with breakdown
  const totalContacts = filtered.length;
  const totalClients  = customerCount + prospectCount;
  const breakdownParts = [];
  if (customerCount > 0) breakdownParts.push(`<strong>${customerCount}</strong> past customer${customerCount!==1?'s':''}`);
  if (prospectCount > 0) breakdownParts.push(`<strong>${prospectCount}</strong> prospect${prospectCount!==1?'s':''}`);
  const breakdown = breakdownParts.length > 0 ? ' — ' + breakdownParts.join(' · ') : '';

  // Sticky jump-nav (only when both sub-groups exist; otherwise no need)
  let jumpNav = '';
  if (customerCount > 0 && prospectCount > 0) {
    const pillStyle = "background:var(--surface);border:1px solid var(--border);border-radius:14px;padding:4px 12px;font-size:11px;color:var(--text);cursor:pointer;font-family:inherit;transition:all .12s";
    const pillHover = "this.style.borderColor='var(--amber-dim)';this.style.color='var(--amber)'";
    const pillOut   = "this.style.borderColor='var(--border)';this.style.color='var(--text)'";
    jumpNav = `<div style="position:sticky;top:0;z-index:20;display:flex;align-items:center;gap:8px;padding:8px 0;margin-bottom:8px;background:var(--bg)">
      <span style="font-size:10px;font-weight:700;color:var(--muted);letter-spacing:1px;text-transform:uppercase;margin-right:4px">Jump to:</span>
      <button onclick="(document.getElementById('outreach-filter-bar')||document.getElementById('clientsPanelBody'))?.scrollIntoView({behavior:'smooth',block:'start'})" onmouseover="${pillHover}" onmouseout="${pillOut}" style="${pillStyle}">&#x2191; Top</button>
      <button onclick="document.getElementById('outreach-grp-customers').scrollIntoView({behavior:'smooth',block:'start'})" onmouseover="${pillHover}" onmouseout="${pillOut}" style="${pillStyle}">Past customers <span style="color:var(--muted)">${customerCount}</span></button>
      <button onclick="document.getElementById('outreach-grp-prospects').scrollIntoView({behavior:'smooth',block:'start'})" onmouseover="${pillHover}" onmouseout="${pillOut}" style="${pillStyle}">Prospects <span style="color:var(--muted)">${prospectCount}</span></button>
    </div>`;
  }

  // Banner description shifts based on which status filter is active. The
  // default view is the to-do list of fresh outreach; the other filters
  // are pipeline-tracking views.
  let bannerDetail;
  if (_outreachStatusFilter === 'reached_out') {
    bannerDetail = 'Contacts you\u2019ve emailed and are waiting on a response from. They stay here until you mark them <strong>Active</strong> (they replied) or <strong>Unresponsive</strong> (gave up).';
  } else if (_outreachStatusFilter === 'unresponsive') {
    bannerDetail = 'Contacts you\u2019ve tried multiple times without a response. Emailing one moves them back to <strong>Reached out</strong>.';
  } else {
    bannerDetail = 'Fresh outreach candidates \u2014 cold contacts with no open project at their client, not emailed in the last 6 months. Sending an email moves a contact to <strong>Reached out</strong> and they drop off this list.';
  }

  return `<div style="margin-top:8px">
    <div style="margin-bottom:14px;padding:10px 14px;background:var(--surface2);border-left:3px solid var(--amber);border-radius:4px;font-size:12.5px;color:var(--text);line-height:1.5">
      <strong>${totalContacts}</strong> contact${totalContacts!==1?'s':''} at <strong>${totalClients}</strong> client${totalClients!==1?'s':''}${q ? ' matching your search' : ''}${breakdown}. ${bannerDetail}
    </div>
    ${jumpNav}
    ${body}
  </div>`;
}

function renderClientsPanel(search) {
  if (search !== undefined) _clientSearchQuery = search;
  const q = _clientSearchQuery.toLowerCase().trim();

  // Build a per-client list of contact-name matches once, so we can both
  // (a) filter by it and (b) show a "↳ matched contact" badge on the card.
  const contactMatchesByClient = {};
  if (q) {
    for (const ct of contactStore) {
      const fullName = `${ct.firstName || ''} ${ct.lastName || ''}`.trim();
      const email    = ct.email || '';
      if (fullName.toLowerCase().includes(q) || email.toLowerCase().includes(q)) {
        if (!contactMatchesByClient[ct.clientId]) contactMatchesByClient[ct.clientId] = [];
        contactMatchesByClient[ct.clientId].push(fullName || email);
      }
    }
  }

  const filtered = clientStore
    .filter(c => {
      if (!q) return true;
      if (c.name.toLowerCase().includes(q)) return true;
      return !!contactMatchesByClient[c.id];
    })
    .sort((a, b) => a.name.localeCompare(b.name));

  const body = document.getElementById('clientsPanelBody');
  if (!body) return;

  // Save focus state so we can restore it after re-render (prevents single-char typing bug)
  const searchEl = body.querySelector('.emp-search');
  const wasFocused = searchEl && document.activeElement === searchEl;
  const selStart = wasFocused ? searchEl.selectionStart : null;
  const selEnd   = wasFocused ? searchEl.selectionEnd   : null;

  const esc = s => (s||'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
  const colors = ['#c07a1a','#3a7fd4','#2e9e62','#7c5cbf','#d04040','#2d8a6e'];

  // Compute Due-for-Outreach data only if the user has the capability.
  // Outreach Status — Push 1 (revised): chip counts come from three separate
  // filter calls because each status has different visibility rules in the
  // new model. The default ('all') view shows only cold candidates — that's
  // the to-do list. Reached-out and unresponsive chips reveal pipeline
  // contacts that are otherwise hidden from the default view.
  const canSendEmail = (typeof can === 'function') ? can('send_client_email') : true;
  const coldQueue         = canSendEmail ? _computeOutreachQueue('cold')         : [];
  const reachedOutQueue   = canSendEmail ? _computeOutreachQueue('reached_out')   : [];
  const unresponsiveQueue = canSendEmail ? _computeOutreachQueue('unresponsive') : [];
  const outreachCounts = {
    all:          coldQueue.length,        // "All due" == fresh outreach == cold
    cold:         coldQueue.length,
    reached_out:  reachedOutQueue.length,
    unresponsive: unresponsiveQueue.length,
  };
  let outreachContacts;
  if (_outreachStatusFilter === 'reached_out')      outreachContacts = reachedOutQueue;
  else if (_outreachStatusFilter === 'unresponsive') outreachContacts = unresponsiveQueue;
  else                                               outreachContacts = coldQueue;
  const outreachCount = coldQueue.length;  // tab badge — what's left to do

  // If user lost permission but is viewing the outreach tab, snap back to All
  if (!canSendEmail && _clientsPanelView === 'outreach') _clientsPanelView = 'all';

  // Tab bar — only rendered when user has email permission. Subtle bottom-border tabs.
  const tabBar = canSendEmail ? `
    <div style="display:flex;gap:0;margin:8px 0 18px;border-bottom:1.5px solid var(--border)">
      <button onclick="_clientsPanelView='all';renderClientsPanel()"
        style="background:transparent;border:none;border-bottom:2.5px solid ${_clientsPanelView==='all'?'var(--amber)':'transparent'};color:${_clientsPanelView==='all'?'var(--text)':'var(--muted)'};font-family:'DM Sans',sans-serif;font-size:13px;font-weight:600;padding:9px 18px;margin-bottom:-1.5px;cursor:pointer">All Clients</button>
      <button onclick="_clientsPanelView='outreach';renderClientsPanel()"
        style="background:transparent;border:none;border-bottom:2.5px solid ${_clientsPanelView==='outreach'?'var(--amber)':'transparent'};color:${_clientsPanelView==='outreach'?'var(--text)':'var(--muted)'};font-family:'DM Sans',sans-serif;font-size:13px;font-weight:600;padding:9px 18px;margin-bottom:-1.5px;cursor:pointer">Due for Outreach${outreachCount > 0 ? ` <span style="background:var(--amber);color:var(--bg);padding:1px 8px;border-radius:10px;font-size:10px;font-weight:700;margin-left:4px">${outreachCount}</span>` : ''}</button>
    </div>` : '';

  // Render the content area — either the All-Clients grid or the Outreach queue
  let contentHtml;
  if (_clientsPanelView === 'outreach' && canSendEmail) {
    // Outreach Status filter chip bar — sits above the existing customers/prospects split.
    // Bar has an anchor ID so the Top button in the queue's jump-nav can scroll to it.
    const chipFor = (key, label) => {
      const active = _outreachStatusFilter === key;
      const count = outreachCounts[key] || 0;
      return `<button onclick="_outreachStatusFilter='${key}';renderClientsPanel()"
        style="font-size:12px;padding:5px 12px;border-radius:14px;border:1px solid ${active?'var(--amber)':'var(--border)'};background:${active?'var(--amber)':'transparent'};color:${active?'var(--bg)':'var(--muted)'};cursor:pointer;font-family:'DM Sans',sans-serif;font-weight:500;white-space:nowrap"
        >${label} <span style="opacity:0.75;margin-left:4px;font-size:11px">${count}</span></button>`;
    };
    const filterBar = `<div id="outreach-filter-bar" style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin:0 0 14px 0;padding:10px 14px;background:var(--surface);border:1px solid var(--border);border-radius:10px;scroll-margin-top:60px">
      <span style="font-size:11px;color:var(--muted);text-transform:uppercase;letter-spacing:0.6px;margin-right:4px;font-weight:500">Status</span>
      ${chipFor('all','All due')}
      ${chipFor('cold','Cold')}
      ${chipFor('reached_out','Reached out')}
      ${chipFor('unresponsive','Unresponsive')}
    </div>`;
    contentHtml = filterBar + _renderOutreachQueue(outreachContacts, q);
  } else {
    contentHtml = `<div class="client-grid">
      ${filtered.map(c => {
        const contacts = contactStore.filter(ct => ct.clientId === c.id);
        const jobs = projects.filter(p => (projectInfo[p.id]||{}).clientId === c.id);
        const initials = c.name.split(' ').map(w=>w[0]||'').join('').substring(0,2).toUpperCase();
        const color = colors[Math.abs(c.name.split('').reduce((a,ch)=>a+ch.charCodeAt(0),0)) % colors.length];

        // Show "↳ Jennifer Lovelady" badge when this card surfaced via a
        // contact match and NOT via the client name. If client name also
        // matches the query, skip the badge (the name itself is the reason).
        let matchBadge = '';
        const nameMatched = q && c.name.toLowerCase().includes(q);
        const contactMatches = (q && !nameMatched) ? (contactMatchesByClient[c.id] || []) : [];
        if (contactMatches.length) {
          const shown = contactMatches.slice(0, 3).map(n => esc(n)).join(', ');
          const more  = contactMatches.length > 3 ? ` <span style="color:var(--muted)">+${contactMatches.length - 3} more</span>` : '';
          matchBadge = `<div style="margin-top:8px;padding-top:8px;border-top:1px dashed var(--border);font-size:11px;color:var(--amber);">↳ ${shown}${more}</div>`;
        }

        return `<div class="client-card" onclick="openClientDrawer('${c.id}')">
          <div class="client-actions">
            <button class="client-action-btn" onclick="event.stopPropagation();openClientDrawer('${c.id}')" title="Edit">&#x270E;</button>
            ${can('delete_clients') ? `<button class="client-action-btn" onclick="event.stopPropagation();deleteClient('${c.id}')" title="Delete" style="color:var(--muted)">&#x2715;</button>` : ''}
          </div>
          <div style="display:flex;align-items:center;gap:10px;margin-bottom:8px">
            <div style="width:36px;height:36px;border-radius:50%;background:${color};display:flex;align-items:center;justify-content:center;font-size:13px;font-weight:700;color:#fff;flex-shrink:0">${initials}</div>
            <div>
              <div class="client-name" style="margin-bottom:0">${esc(c.name)}</div>
              ${c.city||c.state ? `<div style="font-size:11px;color:var(--muted)">${esc([c.city,c.state].filter(Boolean).join(', '))}</div>` : ''}
            </div>
          </div>
          ${c.phone ? `<div style="font-size:12px;color:var(--muted);display:flex;align-items:center;gap:5px">📞 ${esc(c.phone)}</div>` : ''}
          ${c.website ? `<div style="font-size:12px;color:var(--blue);display:flex;align-items:center;gap:5px">🌐 ${esc(c.website)}</div>` : ''}
          <div style="display:flex;gap:12px;margin-top:10px;padding-top:10px;border-top:1px solid var(--border)">
            <div style="font-size:11px;color:var(--muted)">👤 <strong style="color:var(--text)">${contacts.length}</strong> contact${contacts.length!==1?'s':''}</div>
            <div style="font-size:11px;color:var(--muted)">📁 <strong style="color:var(--text)">${jobs.length}</strong> job${jobs.length!==1?'s':''}</div>
          </div>
          ${matchBadge}
        </div>`;
      }).join('')}
      ${filtered.length === 0 ? `<div style="color:var(--muted);font-size:13px;padding:20px 0">${q ? `No clients or contacts match "${esc(_clientSearchQuery)}".` : 'No clients yet — add one above.'}</div>` : ''}
    </div>`;
  }

  body.innerHTML = `
    <div class="emp-panel-header">
      <div class="emp-panel-title">Clients <span style="font-size:14px;color:var(--muted);font-family:'JetBrains Mono',monospace;font-weight:400">(${clientStore.length})</span></div>
      <input class="emp-search" placeholder="Search clients & contacts…" value="${_clientSearchQuery}" oninput="_clientSearchQuery=this.value;renderClientsPanel()" />
      ${can('add_clients') ? `<button class="emp-add-btn" style="background:var(--surface2);border:1.5px solid var(--border);color:var(--text);margin-right:8px" onclick="openSfImportPanel()" title="Import or backfill from a Salesforce CSV export">📥 Import CSV</button>` : ''}
      ${can('add_clients') ? `<button class="emp-add-btn" onclick="openNewClientDrawer()">+ Add Client</button>` : ''}
    </div>
    ${tabBar}
    ${contentHtml}`;

  // Restore focus and cursor position if the search input was active before re-render
  if (wasFocused) {
    const newSearchEl = body.querySelector('.emp-search');
    if (newSearchEl) {
      newSearchEl.focus();
      newSearchEl.setSelectionRange(selStart, selEnd);
    }
  }
}


// ===== CLIENT DETAIL DRAWER =====
// ===== CLIENT DETAIL DRAWER =====
let _clientDrawerId = null;
let _clientDrawerTab = 'dtab-info';

function openNewClientDrawer() {
  _clientDrawerId = null;
  _clientDrawerTab = 'dtab-info';
  document.getElementById('clientDrawerTitle').textContent = 'New Client';
  document.getElementById('clientSaveBar').style.display = 'flex';
  const delBtn = document.getElementById('clientDeleteBtn');
  if (delBtn) delBtn.style.display = 'none';
  _ensureQuotesTabButton();
  _ensureFeedbackTabButton();
  switchClientDrawerTab(document.querySelector('.client-dtab[data-dtab="dtab-info"]'), true);
  renderClientDrawerBody();
  document.getElementById('clientDrawer').classList.add('open');
  document.getElementById('clientDrawerBackdrop').classList.add('open');
  setTimeout(() => document.getElementById('cdName')?.focus(), 100);
}

function openClientDrawer(id) {
  _clientDrawerId = id;
  _clientDrawerTab = 'dtab-info';
  const c = clientStore.find(x => x.id === id);
  if (!c) return;
  document.getElementById('clientDrawerTitle').textContent = c.name;
  document.getElementById('clientSaveBar').style.display = 'flex';
  const delBtn = document.getElementById('clientDeleteBtn');
  if (delBtn) delBtn.style.display = can('delete_clients') ? 'inline-flex' : 'none';
  _ensureQuotesTabButton();
  _ensureFeedbackTabButton();
  document.querySelectorAll('.client-dtab').forEach(t => t.classList.remove('active'));
  document.querySelector('.client-dtab[data-dtab="dtab-info"]').classList.add('active');
  renderClientDrawerBody();
  document.getElementById('clientDrawer').classList.add('open');
  document.getElementById('clientDrawerBackdrop').classList.add('open');
}

function closeClientDrawer() {
  document.getElementById('clientDrawer').classList.remove('open');
  document.getElementById('clientDrawerBackdrop').classList.remove('open');
}

function switchClientDrawerTab(el, silent) {
  if (!el) return;
  document.querySelectorAll('.client-dtab').forEach(t => t.classList.remove('active'));
  el.classList.add('active');
  _clientDrawerTab = el.dataset.dtab;
  if (!silent) renderClientDrawerBody();
}

function renderClientDrawerBody() {
  const body = document.getElementById('clientDrawerBody');
  const c = _clientDrawerId ? clientStore.find(x => x.id === _clientDrawerId) : null;

  if (_clientDrawerTab === 'dtab-info') {
    body.innerHTML = `
      <div class="client-detail-section">
        <div class="client-detail-section-title">Company</div>
        <div class="client-field" style="margin-bottom:10px">
          <label>Company Name *</label>
          <input class="full" id="cdName" type="text" value="${(c?.name||'').replace(/"/g,'&quot;')}" placeholder="Company name" />
        </div>
        <div class="client-field-row">
          <div class="client-field"><label>Phone</label><input id="cdPhone" type="text" value="${(c?.phone||'').replace(/"/g,'&quot;')}" placeholder="+1 (555) 000-0000" /></div>
          <div class="client-field"><label>Website</label><input id="cdWebsite" type="text" value="${(c?.website||'').replace(/"/g,'&quot;')}" placeholder="www.example.com" /></div>
        </div>
        <div class="client-field" style="margin-top:10px">
          <label>Accounting Email <span style="font-weight:400;color:var(--muted)">(where invoices go)</span></label>
          <input class="full" id="cdAcctEmail" type="text" value="${(c?.accountingEmail||'').replace(/"/g,'&quot;')}" placeholder="ap@company.com" />
          <div style="font-size:11px;color:var(--muted);margin-top:4px">Separate several addresses with ;  &mdash; or, for customers billed through a portal, write the portal (e.g. "Coupa portal", "WAWF").</div>
        </div>
        <div class="client-field" style="margin-top:10px;max-width:240px">
          <label>Payment Terms <span style="font-weight:400;color:var(--muted)">(used on invoices)</span></label>
          <input class="full" id="cdTerms" type="text" list="cdTermsList" value="${(c?.terms||'Net 30').replace(/"/g,'&quot;')}" placeholder="Net 30" />
          <datalist id="cdTermsList">${['Net 15','Net 30','Net 35','Net 45','Net 60','Net 90','C.O.D.','Payment in Advance'].map(t => `<option value="${t}">`).join('')}</datalist>
        </div>
      </div>
      <div class="client-detail-section">
        <div class="client-detail-section-title">Address</div>
        <div class="client-field" style="margin-bottom:10px">
          <label>Street Address</label>
          <input class="full" id="cdAddress" type="text" value="${(c?.address||'').replace(/"/g,'&quot;')}" placeholder="123 Main St" />
        </div>
        <div class="client-field-row">
          <div class="client-field"><label>City</label><input id="cdCity" type="text" value="${(c?.city||'').replace(/"/g,'&quot;')}" placeholder="City" /></div>
          <div class="client-field"><label>State</label><input id="cdState" type="text" value="${(c?.state||'').replace(/"/g,'&quot;')}" placeholder="NJ" /></div>
        </div>
        <div class="client-field" style="max-width:140px">
          <label>ZIP</label>
          <input id="cdZip" type="text" value="${(c?.zip||'').replace(/"/g,'&quot;')}" placeholder="00000" />
        </div>
      </div>
      <div class="client-detail-section">
        <div class="client-detail-section-title">Notes</div>
        <div class="client-field">
          <textarea class="full" id="cdNotes" placeholder="Internal notes about this client…">${c?.notes||''}</textarea>
        </div>
      </div>`;

  } else if (_clientDrawerTab === 'dtab-contacts') {
    const contacts = _clientDrawerId ? contactStore.filter(ct => ct.clientId === _clientDrawerId) : [];
    // Has this client got any open (non-closed) project? Drives the amber rule:
    // a contact is "due for outreach" only if the client has NO open work AND
    // there's no recent email. Active-relationship contacts stay grey.
    const _drawerHasOpenProject = _clientDrawerId
      ? projects.some(p => {
          const pi = projectInfo[p.id] || {};
          return pi.clientId === _clientDrawerId && (pi.status || 'active') !== 'closed';
        })
      : false;
    const _canSendEmail = (typeof can === 'function') ? can('send_client_email') : true;
    body.innerHTML = `
      <div style="display:flex;justify-content:flex-end;margin-bottom:14px">
        ${can('add_contacts') ? `<button class="btn btn-primary" style="font-size:12px;padding:6px 14px" onclick="openContactModal(null,'${_clientDrawerId}')">+ Add Contact</button>` : ''}
      </div>
      ${contacts.length === 0 ? `<div style="text-align:center;padding:40px;color:var(--muted);font-size:13px">No contacts yet</div>` :
        contacts.map(ct => {
          const initials = (ct.firstName[0]||'')+(ct.lastName[0]||'');

          // Email indicator state for this contact
          let emailBtnHtml = '';
          if (_canSendEmail) {
            const hasEmail = !!(ct.email && ct.email.trim());
            const invalid = !!ct.emailInvalid;
            const disabled = !hasEmail || invalid;

            // Amber if (never emailed OR >6mo) AND no open project at this client.
            // Grey otherwise. Disabled state overrides both.
            const SIX_MONTHS_MS = 180 * 24 * 60 * 60 * 1000;
            const stale = !ct.lastEmailAt
              || (Date.now() - new Date(ct.lastEmailAt).getTime() > SIX_MONTHS_MS);
            const isAmber = stale && !_drawerHasOpenProject;

            const _daysSince = ct.lastEmailAt
              ? Math.floor((Date.now() - new Date(ct.lastEmailAt).getTime()) / (1000 * 60 * 60 * 24))
              : null;
            const lastLabel = ct.lastEmailAt
              ? new Date(ct.lastEmailAt).toLocaleDateString('en-US', {month:'short', day:'numeric', year:'numeric'}) + ' (' + _daysSince + 'd ago)'
              : 'Never';
            const tipParts = [];
            if (invalid)       tipParts.push('Email address marked invalid');
            else if (!hasEmail) tipParts.push('No email address on file');
            else {
              tipParts.push('Send email to ' + (ct.firstName || 'this contact'));
              tipParts.push('Last contact: ' + lastLabel);
              if (isAmber) tipParts.push('⚠ Due for outreach');
            }
            const tip = tipParts.join(' • ').replace(/"/g,'&quot;');

            const styleParts = ['margin-right:2px'];
            if (disabled)     styleParts.push('opacity:0.3','cursor:not-allowed');
            else if (isAmber) styleParts.push('color:var(--amber)');
            const onclick = disabled
              ? ''
              : `onclick="openEmailContactModal({clientId:'${_clientDrawerId}',contactId:'${ct.id}'})"`;
            emailBtnHtml = `<button class="client-action-btn" ${onclick} title="${tip}" style="${styleParts.join(';')}" ${disabled?'disabled':''}>&#x2709;</button>`;
          }

          return `<div style="background:var(--surface2);border:1px solid var(--border);border-radius:10px;padding:14px 16px;margin-bottom:8px;display:flex;align-items:flex-start;gap:12px">
            <div style="width:38px;height:38px;border-radius:50%;background:var(--amber);display:flex;align-items:center;justify-content:center;font-size:13px;font-weight:700;color:#fff;flex-shrink:0;margin-top:2px">${initials}</div>
            <div style="flex:1;min-width:0">
              <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
                <span style="font-size:13.5px;font-weight:600;color:var(--text)">${ct.firstName} ${ct.lastName}</span>
                ${renderOutreachStatusPill(ct.outreachStatus || 'cold', ct.lastActiveAt)}
              </div>
              ${ct.title ? `<div style="font-size:12px;color:var(--muted);margin-top:2px">${ct.title}</div>` : ''}
              ${ct.email ? `<div style="font-size:12px;color:var(--blue);margin-top:2px">${ct.email}${ct.emailInvalid ? ' <span style=\"color:var(--red);font-size:10px;font-weight:600\">⚠ INVALID</span>' : ''}</div>` : ''}
              ${ct.phone ? `<div style="font-size:12px;color:var(--muted);margin-top:2px">${ct.phone}</div>` : ''}
              ${(ct.outreachNotes && ct.outreachNotes.trim()) ? `<div style="font-size:11.5px;color:var(--muted);font-style:italic;margin-top:6px;padding-top:6px;border-top:1px dashed var(--border);line-height:1.4;white-space:pre-wrap;word-wrap:break-word">${(ct.outreachNotes||'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;')}</div>` : ''}
            </div>
            <div style="display:flex;align-items:center;gap:4px;flex-shrink:0">
              ${(ct.outreachStatus === 'reached_out' || ct.outreachStatus === 'unresponsive') ? `<button class="client-action-btn" onclick="markContactActive('${ct.id}')" title="Mark as active — they engaged" style="color:var(--green);font-size:11px;font-weight:600;padding:4px 10px;border:1px solid rgba(46,158,98,0.35);border-radius:5px;line-height:1;background:transparent;cursor:pointer;font-family:'DM Sans',sans-serif">&check; Active</button>` : ''}
              ${emailBtnHtml}
              <button class="client-action-btn" onclick="openContactModal('${ct.id}')" title="Edit">&#x270E;</button>
              ${can('delete_contacts') ? `<button class="client-action-btn" onclick="deleteContact('${ct.id}')" title="Delete">&#x2715;</button>` : ''}
            </div>
          </div>`;
        }).join('')}`;

  } else if (_clientDrawerTab === 'dtab-jobs') {
    const jobs = _clientDrawerId
      ? projects.filter(p => (projectInfo[p.id]||{}).clientId === _clientDrawerId)
          .sort((a,b) => b.name.localeCompare(a.name))
      : [];

    const fmt$ = n => n > 0 ? '$' + n.toLocaleString('en-US', {minimumFractionDigits:2, maximumFractionDigits:2}) : '—';
    const fmtH = h => h > 0 ? h.toFixed(1) + 'h' : '—';
    const fmtRate = (billed, hours) => (billed > 0 && hours > 0) ? '$' + (billed / hours).toFixed(2) + '/h' : '—';

    const statusColors = { active:'rgba(46,158,98,0.15)', inprogress:'rgba(45,212,191,0.15)', closed:'rgba(107,107,120,0.15)', jobprep:'rgba(91,156,246,0.15)' };
    const statusText   = { active:'Active', inprogress:'In Progress', closed:'Closed', jobprep:'Procedure' };

    // Totals across all jobs
    const totalBilled  = jobs.reduce((s,p) => s + ((projectInfo[p.id]||{}).billedRevenue||0), 0);
    const totalHours   = jobs.reduce((s,p) => s + ((projectInfo[p.id]||{}).actualHours||0), 0);
    const avgRate      = (totalBilled > 0 && totalHours > 0) ? totalBilled / totalHours : 0;

    // Build as a proper table so columns align regardless of content
    const th = (label, align='left') =>
      `<th style="padding:6px 8px;font-size:9px;font-weight:700;letter-spacing:.5px;text-transform:uppercase;color:var(--muted);text-align:${align};white-space:nowrap;border-bottom:2px solid var(--border)">${label}</th>`;

    const jobRows = jobs.map(p => {
      const info = projectInfo[p.id]||{};
      const st   = info.status||'active';
      const bil  = info.billedRevenue||0;
      const hrs  = info.actualHours||0;
      const td   = (val, color='var(--text)', align='left') =>
        `<td style="padding:6px 8px;font-size:11px;color:${color};text-align:${align};white-space:nowrap;border-bottom:1px solid var(--border);font-family:'JetBrains Mono',monospace">${val}</td>`;
      return `<tr style="cursor:pointer;transition:background .12s" onclick="closeClientDrawer();navToProject('${p.id}')"
          onmouseover="this.style.background='var(--surface2)'" onmouseout="this.style.background=''">
        <td style="padding:6px 8px;border-bottom:1px solid var(--border);font-size:11px;color:var(--muted);font-family:'JetBrains Mono',monospace;white-space:nowrap">${p.name.match(/^\d+/)?.[0]||''}</td>
        <td style="padding:6px 8px;border-bottom:1px solid var(--border);font-size:12px;color:var(--text);max-width:160px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${p.emoji||''} ${p.name}</td>
        <td style="padding:6px 8px;border-bottom:1px solid var(--border)">
          <span style="font-size:10px;font-weight:600;padding:2px 8px;border-radius:10px;background:${statusColors[st]||'var(--surface2)'};color:var(--muted);white-space:nowrap">${statusText[st]||st}</span>
        </td>
        ${td(fmt$(bil), bil > 0 ? 'var(--green)' : 'var(--muted)', 'right')}
        ${td(fmtH(hrs), hrs > 0 ? 'var(--blue)' : 'var(--muted)', 'right')}
        ${td(fmtRate(bil, hrs), (bil > 0 && hrs > 0) ? 'var(--amber)' : 'var(--muted)', 'right')}
        <td style="padding:6px 8px;border-bottom:1px solid var(--border);color:var(--muted);font-size:12px">›</td>
      </tr>`;
    }).join('');

    const table = `
      <div style="border:1px solid var(--border);border-radius:10px;overflow-x:auto">
        <table style="width:100%;border-collapse:collapse">
          <thead style="background:var(--surface2)">
            <tr>
              ${th('#')}${th('Job')}${th('Status')}${th('Billed','right')}${th('Hours','right')}${th('Job Rate','right')}${th('')}
            </tr>
          </thead>
          <tbody>${jobRows}</tbody>
        </table>
      </div>`;

    // Summary footer
    const summary = `
      <div style="margin-top:14px;border:1px solid var(--border);border-radius:10px;padding:14px 18px;background:var(--surface2);display:grid;grid-template-columns:1fr 1fr 1fr;gap:12px">
        <div>
          <div style="font-size:9px;font-weight:700;letter-spacing:1px;text-transform:uppercase;color:var(--muted);margin-bottom:4px">Total Billed</div>
          <div style="font-size:18px;font-family:'JetBrains Mono',monospace;font-weight:600;color:var(--green)">${fmt$(totalBilled)}</div>
        </div>
        <div>
          <div style="font-size:9px;font-weight:700;letter-spacing:1px;text-transform:uppercase;color:var(--muted);margin-bottom:4px">Total Hours</div>
          <div style="font-size:18px;font-family:'JetBrains Mono',monospace;font-weight:600;color:var(--blue)">${fmtH(totalHours)}</div>
        </div>
        <div>
          <div style="font-size:9px;font-weight:700;letter-spacing:1px;text-transform:uppercase;color:var(--muted);margin-bottom:4px">Avg Job Rate</div>
          <div style="font-size:18px;font-family:'JetBrains Mono',monospace;font-weight:600;color:var(--amber)">${fmtRate(totalBilled, totalHours)}</div>
        </div>
      </div>`;

    body.innerHTML = `
      <div style="font-size:12px;color:var(--muted);margin-bottom:10px">${jobs.length} project${jobs.length!==1?'s':''} linked to this client</div>
      ${jobs.length === 0
        ? `<div style="text-align:center;padding:40px;color:var(--muted);font-size:13px">No projects linked yet</div>`
        : table + summary}`;

  } else if (_clientDrawerTab === 'dtab-quotes') {
    // Server-side filtered query — only this client's quotes come back, so
    // we don't choke on the full quotes table. We snapshot drawer state at
    // call time so a slow load doesn't overwrite a tab/client switch.
    body.innerHTML = '<div style="text-align:center;padding:40px;color:var(--muted);font-size:13px">Loading quotes…</div>';
    const reqClientId = _clientDrawerId;
    const reqClientName = c?.name || '';
    _loadQuotesForClient(reqClientId, reqClientName).then(myQuotes => {
      if (_clientDrawerTab !== 'dtab-quotes') return;
      if (_clientDrawerId !== reqClientId)    return;
      body.innerHTML = _renderClientQuotesTab(myQuotes);
    }).catch(err => {
      console.error('Quotes load error:', err);
      if (_clientDrawerTab !== 'dtab-quotes') return;
      if (_clientDrawerId !== reqClientId)    return;
      body.innerHTML = '<div style="text-align:center;padding:40px;color:var(--red);font-size:13px">Could not load quotes. ' +
        (err.message ? '<br><span style="color:var(--muted);font-size:12px">'+err.message+'</span>' : '') +
        '<br><button onclick="renderClientDrawerBody()" style="margin-top:12px;padding:6px 14px;background:var(--surface2);border:1px solid var(--border);border-radius:6px;font-size:12px;color:var(--text);cursor:pointer">Retry</button></div>';
    });

  } else if (_clientDrawerTab === 'dtab-feedback') {
    // Customer feedback section. Pulls all survey_invitations for this
    // client's projects (sent and completed only — skipped intentionally
    // hidden). Snapshot drawer state so a slow load doesn't overwrite a
    // tab/client switch.
    body.innerHTML = '<div style="text-align:center;padding:40px;color:var(--muted);font-size:13px">Loading feedback…</div>';
    const reqClientId = _clientDrawerId;
    _loadSurveysForClient(reqClientId).then(payload => {
      if (_clientDrawerTab !== 'dtab-feedback') return;
      if (_clientDrawerId !== reqClientId)      return;
      body.innerHTML = _renderClientFeedbackTab(payload);
    }).catch(err => {
      console.error('Feedback load error:', err);
      if (_clientDrawerTab !== 'dtab-feedback') return;
      if (_clientDrawerId !== reqClientId)      return;
      body.innerHTML = '<div style="text-align:center;padding:40px;color:var(--red);font-size:13px">Could not load feedback. ' +
        (err.message ? '<br><span style="color:var(--muted);font-size:12px">'+err.message+'</span>' : '') +
        '<br><button onclick="renderClientDrawerBody()" style="margin-top:12px;padding:6px 14px;background:var(--surface2);border:1px solid var(--border);border-radius:6px;font-size:12px;color:var(--text);cursor:pointer">Retry</button></div>';
    });
  }
}

// ===== CLIENT DRAWER → QUOTES TAB =====
// ===== CLIENT DRAWER → QUOTES TAB =====

// Discover the client column name once, then cache per-client quote results.
// Loading every quote in the system (with line_items JSON) was timing out on
// large databases, so we now query filtered by client name at the DB level.
let _clientQuotesField = null;     // resolved client column on the quotes table
let _clientQuotesCache = {};       // clientId -> array of that client's quotes

// Inject the "💰 Quotes" tab button into the existing tab bar if it isn't
// already there. Idempotent — safe to call on every drawer open.
function _ensureQuotesTabButton() {
  if (document.querySelector('.client-dtab[data-dtab="dtab-quotes"]')) return;
  const jobsBtn = document.querySelector('.client-dtab[data-dtab="dtab-jobs"]');
  if (!jobsBtn || !jobsBtn.parentNode) return;
  const btn = document.createElement('div');
  btn.className = 'client-dtab';
  btn.setAttribute('data-dtab', 'dtab-quotes');
  btn.textContent = '💰 Quotes';
  btn.onclick = function() { switchClientDrawerTab(this); };
  jobsBtn.parentNode.insertBefore(btn, jobsBtn.nextSibling);
}

// Inject the "💬 Feedback" tab button into the client drawer tab bar.
// Idempotent. Inserts after the Quotes tab if present, else after Jobs.
function _ensureFeedbackTabButton() {
  if (document.querySelector('.client-dtab[data-dtab="dtab-feedback"]')) return;
  const anchor = document.querySelector('.client-dtab[data-dtab="dtab-quotes"]')
              || document.querySelector('.client-dtab[data-dtab="dtab-jobs"]');
  if (!anchor || !anchor.parentNode) return;
  const btn = document.createElement('div');
  btn.className = 'client-dtab';
  btn.setAttribute('data-dtab', 'dtab-feedback');
  btn.textContent = '💬 Feedback';
  btn.onclick = function() { switchClientDrawerTab(this); };
  anchor.parentNode.insertBefore(btn, anchor.nextSibling);
}

// One-row probe to find which column on the quotes table holds the client
// name. Vibrato writes free-text into different field names depending on the
// schema generation, so we have to discover it. Result is cached for the
// session; an empty string means "probed but no candidate matched."
async function _resolveClientQuotesField() {
  if (_clientQuotesField !== null) return _clientQuotesField || null;
  if (!sb) return null;
  const { data, error } = await sb.from('quotes').select('*').limit(1);
  if (error || !data || !data.length) {
    _clientQuotesField = '';
    return null;
  }
  const cols = Object.keys(data[0]);
  const candidates = ['client', 'client_name', 'customer', 'company', 'account'];
  for (const c of candidates) {
    if (cols.includes(c)) {
      _clientQuotesField = c;
      return c;
    }
  }
  _clientQuotesField = '';
  return null;
}

async function _loadQuotesForClient(clientId, clientName) {
  if (!clientId || !clientName) return [];
  if (_clientQuotesCache[clientId]) return _clientQuotesCache[clientId];
  if (!sb) return [];

  const field = await _resolveClientQuotesField();
  if (!field) {
    _clientQuotesCache[clientId] = [];
    return [];
  }

  // Server-side filter on the resolved column. ilike with no wildcards =
  // case-insensitive exact match. Trims whitespace defensively.
  const target = String(clientName).trim();
  if (!target) return [];

  let all = [], page = 0;
  while (true) {
    const { data, error } = await sb.from('quotes').select('*')
      .ilike(field, target)
      .order('created_at', { ascending: false })
      .range(page * 1000, page * 1000 + 999);
    if (error) throw error;
    if (!data || !data.length) break;
    all = all.concat(data);
    if (data.length < 1000) break;
    page++;
  }
  _clientQuotesCache[clientId] = all;
  return all;
}

// Pull the first non-empty value across a list of candidate field names.
// Quotes from Vibrato don't have a fixed schema — fields drift over time.
function _quoteField(row, candidates) {
  for (const k of candidates) {
    const v = row[k];
    if (v != null && v !== '') return v;
  }
  return null;
}

function _renderClientQuotesTab(quotes) {
  if (!quotes.length) {
    return '<div style="font-size:12px;color:var(--muted);margin-bottom:10px">0 quotes linked to this client</div>' +
           '<div style="text-align:center;padding:40px;color:var(--muted);font-size:13px">No quotes found for this client.<div style="font-size:11px;margin-top:6px">Quotes are matched by client name. If a quote in Vibrato uses a different spelling, it won\'t appear here.</div></div>';
  }

  // Sort: newest first by best-available date. We try several candidate date
  // columns because Vibrato schemas drift; rows with no parseable date sink
  // to the bottom and tiebreak alphabetically by opportunity name. This
  // avoids the "random order" symptom when date fields are inconsistent.
  const _bestDate = q => {
    const v = _quoteField(q, ['created_at', 'created', 'date', 'issue_date', 'updated_at']);
    if (!v) return null;
    const d = new Date(v);
    return isNaN(d.getTime()) ? null : d;
  };
  const _oppName = q => String(_quoteField(q, ['opportunity', 'opportunity_name', 'name', 'title', 'subject']) || '').toLowerCase();
  const sorted = [...quotes].sort((a, b) => {
    const da = _bestDate(a), db = _bestDate(b);
    if (da && db) return db - da;          // both dated: newest first
    if (da) return -1;                     // only a dated: a wins
    if (db) return 1;                      // only b dated: b wins
    return _oppName(a).localeCompare(_oppName(b));
  });

  // Stage normalization for consistent classification
  const normStage = v => String(v || '').toLowerCase().replace(/[\s-]+/g, '_');

  // Totals
  const totalValue = sorted.reduce((s, q) => {
    const t = parseFloat(_quoteField(q, ['total', 'amount', 'total_amount', 'quote_total', 'price'])) || 0;
    return s + t;
  }, 0);
  const wonValue = sorted.reduce((s, q) => {
    const stg = normStage(_quoteField(q, ['stage', 'status', 'phase']));
    if (stg === 'won' || stg === 'closed_won' || stg === 'approved') {
      const t = parseFloat(_quoteField(q, ['total', 'amount', 'total_amount', 'quote_total', 'price'])) || 0;
      return s + t;
    }
    return s;
  }, 0);
  const wonCount = sorted.filter(q => {
    const stg = normStage(_quoteField(q, ['stage', 'status', 'phase']));
    return stg === 'won' || stg === 'closed_won' || stg === 'approved';
  }).length;

  const fmt$ = n => n > 0 ? '$' + n.toLocaleString('en-US', {minimumFractionDigits:2, maximumFractionDigits:2}) : '—';
  const esc = s => String(s == null ? '' : s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');

  const th = (label, align='left') =>
    `<th style="padding:6px 8px;font-size:9px;font-weight:700;letter-spacing:.5px;text-transform:uppercase;color:var(--muted);text-align:${align};white-space:nowrap;border-bottom:2px solid var(--border)">${label}</th>`;

  const rows = sorted.map(q => {
    const opp   = _quoteField(q, ['opportunity', 'opportunity_name', 'name', 'title', 'subject']) || '(unnamed)';
    const stage = _quoteField(q, ['stage', 'status', 'phase']);
    const created = _quoteField(q, ['created_at', 'created', 'date', 'issue_date']);
    const total = parseFloat(_quoteField(q, ['total', 'amount', 'total_amount', 'quote_total', 'price'])) || 0;

    // stageBadge and fmtDate are global helpers from quotes.js
    const badge = (typeof stageBadge === 'function')
      ? stageBadge(stage)
      : (stage ? '<span style="font-size:11px;color:var(--muted)">'+esc(stage)+'</span>' : '<span style="color:var(--muted)">—</span>');
    const dateStr = (created && typeof fmtDate === 'function')
      ? fmtDate(created)
      : (created ? new Date(created).toLocaleDateString('en-US',{year:'numeric',month:'short',day:'numeric'}) : '—');

    return `<tr style="transition:background .12s" onmouseover="this.style.background='var(--surface2)'" onmouseout="this.style.background=''">
      <td style="padding:6px 8px;border-bottom:1px solid var(--border);font-size:12px;color:var(--text);max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${esc(opp)}">${esc(opp)}</td>
      <td style="padding:6px 8px;border-bottom:1px solid var(--border)">${badge}</td>
      <td style="padding:6px 8px;border-bottom:1px solid var(--border);font-size:11px;color:var(--muted);white-space:nowrap">${esc(dateStr)}</td>
      <td style="padding:6px 8px;border-bottom:1px solid var(--border);font-size:11px;color:${total>0?'var(--green)':'var(--muted)'};text-align:right;font-family:'JetBrains Mono',monospace;white-space:nowrap">${fmt$(total)}</td>
    </tr>`;
  }).join('');

  const table = `
    <div style="border:1px solid var(--border);border-radius:10px;overflow-x:auto">
      <table style="width:100%;border-collapse:collapse">
        <thead style="background:var(--surface2)">
          <tr>${th('Opportunity')}${th('Stage')}${th('Created')}${th('Total','right')}</tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
    </div>`;

  // Capture rate by dollars: won / quoted. Guard against divide-by-zero.
  const captureRate = totalValue > 0 ? (wonValue / totalValue) * 100 : 0;

  const summary = `
    <div style="margin-top:14px;border:1px solid var(--border);border-radius:10px;padding:14px 18px;background:var(--surface2);display:grid;grid-template-columns:1fr 1fr;gap:12px 18px">
      <div>
        <div style="font-size:9px;font-weight:700;letter-spacing:1px;text-transform:uppercase;color:var(--muted);margin-bottom:4px">Total Quoted</div>
        <div style="font-size:18px;font-family:'JetBrains Mono',monospace;font-weight:600;color:#5b9cf6">${fmt$(totalValue)}</div>
      </div>
      <div>
        <div style="font-size:9px;font-weight:700;letter-spacing:1px;text-transform:uppercase;color:var(--muted);margin-bottom:4px">Won Value</div>
        <div style="font-size:18px;font-family:'JetBrains Mono',monospace;font-weight:600;color:var(--green)">${fmt$(wonValue)}</div>
      </div>
      <div>
        <div style="font-size:9px;font-weight:700;letter-spacing:1px;text-transform:uppercase;color:var(--muted);margin-bottom:4px">Capture Rate</div>
        <div style="font-size:18px;font-family:'JetBrains Mono',monospace;font-weight:600;color:var(--amber)">${totalValue > 0 ? captureRate.toFixed(1) + '%' : '—'}</div>
      </div>
      <div>
        <div style="font-size:9px;font-weight:700;letter-spacing:1px;text-transform:uppercase;color:var(--muted);margin-bottom:4px">Won / Total</div>
        <div style="font-size:18px;font-family:'JetBrains Mono',monospace;font-weight:600;color:var(--text)">${wonCount} / ${sorted.length}</div>
      </div>
    </div>`;

  return `
    <div style="font-size:12px;color:var(--muted);margin-bottom:10px">${sorted.length} quote${sorted.length!==1?'s':''} linked to this client</div>
    ${table}
    ${summary}`;
}


// ===== CLIENT DRAWER → FEEDBACK TAB =====
// ===== CLIENT DRAWER → FEEDBACK TAB =====

// Load all survey invitations + responses for projects belonging to this
// client. Returns { sent, completed } where sent = invitations awaiting
// reply (status='sent') and completed = invitations with a response.
// Skipped surveys are intentionally not surfaced here — they're an
// internal operational concern, not customer-relationship data.
async function _loadSurveysForClient(clientId) {
  if (!clientId || !sb) return { sent: [], completed: [] };

  // Resolve which projects belong to this client. project_info.clientId
  // is the link field in the in-memory store.
  const clientProjectIds = projects
    .filter(p => (projectInfo[p.id] || {}).clientId === clientId)
    .map(p => p.id);
  if (!clientProjectIds.length) return { sent: [], completed: [] };

  // Fetch invitations for those projects in 'sent' or 'completed' status.
  const { data: invs, error: invErr } = await sb
    .from('survey_invitations')
    .select('id, status, contact_email, contact_name, sent_at, completed_at, project_id, template_snapshot')
    .in('project_id', clientProjectIds)
    .in('status', ['sent', 'completed'])
    .order('sent_at', { ascending: false, nullsFirst: false });
  if (invErr) throw invErr;
  if (!invs || !invs.length) return { sent: [], completed: [] };

  // Fetch responses for completed ones to get the score/NPS data.
  const completedIds = invs.filter(r => r.status === 'completed').map(r => r.id);
  const respMap = {};
  if (completedIds.length) {
    const { data: resps } = await sb
      .from('survey_responses')
      .select('invitation_id, nps_score, avg_likert, follow_up_requested')
      .in('invitation_id', completedIds);
    (resps || []).forEach(r => { respMap[r.invitation_id] = r; });
  }

  // Decorate with project name from in-memory store.
  const projMap = {};
  projects.forEach(p => { projMap[p.id] = p; });

  const decorate = inv => ({
    ...inv,
    project_name: projMap[inv.project_id]?.name || '—',
    response:     respMap[inv.id] || null,
  });

  return {
    sent:      invs.filter(r => r.status === 'sent').map(decorate),
    completed: invs.filter(r => r.status === 'completed').map(decorate),
  };
}

// Render the Feedback tab body. Two sections:
//  1. Awaiting Response — surveys sent but not yet completed (greyed out)
//  2. Customer Feedback — completed responses, click row to view detail
function _renderClientFeedbackTab(payload) {
  const { sent, completed } = payload;
  const total = sent.length + completed.length;

  if (total === 0) {
    return `
      <div style="text-align:center;padding:40px;color:var(--muted);font-size:13px">
        No surveys have been sent to this client yet.
      </div>`;
  }

  const fmtD = d => d
    ? new Date(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
    : '—';

  // ── Awaiting (sent but not completed) ──
  let awaitingHtml = '';
  if (sent.length) {
    const rows = sent.map(r => `
      <tr style="opacity:0.55">
        <td style="padding:9px 12px;font-size:12px;color:var(--muted);border-bottom:1px solid var(--border)">${(r.project_name||'').replace(/</g,'&lt;')}</td>
        <td style="padding:9px 12px;font-size:11px;color:var(--muted);border-bottom:1px solid var(--border);font-family:'JetBrains Mono',monospace">${(r.contact_name||'').replace(/</g,'&lt;') || '—'}</td>
        <td style="padding:9px 12px;font-size:11px;color:var(--muted);border-bottom:1px solid var(--border);font-family:'JetBrains Mono',monospace">${fmtD(r.sent_at)}</td>
        <td style="padding:9px 12px;font-size:10px;color:var(--muted);border-bottom:1px solid var(--border);text-align:right;font-style:italic">Awaiting reply</td>
      </tr>`).join('');
    awaitingHtml = `
      <div style="font-size:11px;font-weight:700;letter-spacing:.5px;text-transform:uppercase;color:var(--muted);margin:18px 0 8px">Awaiting Response (${sent.length})</div>
      <div style="border:1px solid var(--border);border-radius:10px;overflow:hidden">
        <table style="width:100%;border-collapse:collapse">
          <thead style="background:var(--surface2)">
            <tr>
              <th style="text-align:left;padding:8px 12px;font-size:9px;font-weight:700;letter-spacing:.5px;text-transform:uppercase;color:var(--muted);border-bottom:2px solid var(--border)">Project</th>
              <th style="text-align:left;padding:8px 12px;font-size:9px;font-weight:700;letter-spacing:.5px;text-transform:uppercase;color:var(--muted);border-bottom:2px solid var(--border)">Contact</th>
              <th style="text-align:left;padding:8px 12px;font-size:9px;font-weight:700;letter-spacing:.5px;text-transform:uppercase;color:var(--muted);border-bottom:2px solid var(--border)">Sent</th>
              <th style="text-align:right;padding:8px 12px;font-size:9px;font-weight:700;letter-spacing:.5px;text-transform:uppercase;color:var(--muted);border-bottom:2px solid var(--border)">Status</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </div>`;
  }

  // ── Completed (clickable to open detail modal) ──
  let completedHtml = '';
  let avgScore = null;
  let scaleMax = null;
  if (completed.length) {
    let scoreSum = 0, scoreCount = 0;
    completed.forEach(r => {
      if (r.response && r.response.avg_likert != null) {
        scoreSum += Number(r.response.avg_likert);
        scoreCount += 1;
      }
      if (scaleMax == null && r.template_snapshot && r.template_snapshot.scale_max != null) {
        scaleMax = Number(r.template_snapshot.scale_max);
      }
    });
    if (scoreCount > 0) avgScore = scoreSum / scoreCount;

    const rows = completed.map(r => {
      const resp = r.response || {};
      const npsCls = resp.nps_score >= 9 ? 'nps-promoter'
                   : resp.nps_score <= 6 ? 'nps-detractor'
                   : 'nps-passive';
      const nps = resp.nps_score != null
        ? `<span class="nps-pill ${npsCls}">${resp.nps_score}</span>`
        : '—';
      const avg = resp.avg_likert != null ? Number(resp.avg_likert).toFixed(2) : '—';
      const fu  = resp.follow_up_requested ? '<span style="color:var(--amber);font-weight:600">●</span>' : '';
      return `
        <tr style="cursor:pointer;transition:background .12s"
            onclick="(window.openSurveyResponseDetail || window.surveysOpenResponse)('${r.id}')"
            onmouseover="this.style.background='var(--surface2)'" onmouseout="this.style.background=''"
            title="Click to view full response">
          <td style="padding:10px 12px;font-size:12px;color:var(--text);border-bottom:1px solid var(--border)"><strong>${(r.project_name||'').replace(/</g,'&lt;')}</strong></td>
          <td style="padding:10px 12px;font-size:11px;color:var(--muted);border-bottom:1px solid var(--border);font-family:'JetBrains Mono',monospace">${fmtD(r.completed_at)}</td>
          <td style="padding:10px 12px;text-align:center;border-bottom:1px solid var(--border)">${nps}</td>
          <td style="padding:10px 12px;text-align:center;font-size:12px;font-weight:600;color:var(--text);border-bottom:1px solid var(--border)">${avg}</td>
          <td style="padding:10px 12px;text-align:center;border-bottom:1px solid var(--border)">${fu}</td>
        </tr>`;
    }).join('');

    const summary = (avgScore != null) ? `
      <div style="margin-top:12px;border:1px solid var(--border);border-radius:10px;padding:14px 18px;background:var(--surface2);display:grid;grid-template-columns:1fr 1fr;gap:12px">
        <div>
          <div style="font-size:9px;font-weight:700;letter-spacing:1px;text-transform:uppercase;color:var(--muted);margin-bottom:4px">Avg Score</div>
          <div style="font-size:18px;font-family:'DM Serif Display',serif;color:var(--text)">${avgScore.toFixed(2)}${scaleMax != null ? ` <span style="font-size:12px;color:var(--muted);font-family:inherit">/ ${scaleMax}</span>` : ''}</div>
        </div>
        <div>
          <div style="font-size:9px;font-weight:700;letter-spacing:1px;text-transform:uppercase;color:var(--muted);margin-bottom:4px">Responses</div>
          <div style="font-size:18px;font-family:'DM Serif Display',serif;color:var(--text)">${completed.length}</div>
        </div>
      </div>` : '';

    completedHtml = `
      <div style="font-size:11px;font-weight:700;letter-spacing:.5px;text-transform:uppercase;color:var(--muted);margin:18px 0 8px">Customer Feedback (${completed.length})</div>
      <div style="border:1px solid var(--border);border-radius:10px;overflow:hidden">
        <table style="width:100%;border-collapse:collapse">
          <thead style="background:var(--surface2)">
            <tr>
              <th style="text-align:left;padding:8px 12px;font-size:9px;font-weight:700;letter-spacing:.5px;text-transform:uppercase;color:var(--muted);border-bottom:2px solid var(--border)">Project</th>
              <th style="text-align:left;padding:8px 12px;font-size:9px;font-weight:700;letter-spacing:.5px;text-transform:uppercase;color:var(--muted);border-bottom:2px solid var(--border)">Completed</th>
              <th style="text-align:center;padding:8px 12px;font-size:9px;font-weight:700;letter-spacing:.5px;text-transform:uppercase;color:var(--muted);border-bottom:2px solid var(--border)">NPS</th>
              <th style="text-align:center;padding:8px 12px;font-size:9px;font-weight:700;letter-spacing:.5px;text-transform:uppercase;color:var(--muted);border-bottom:2px solid var(--border)">Avg</th>
              <th style="text-align:center;padding:8px 12px;font-size:9px;font-weight:700;letter-spacing:.5px;text-transform:uppercase;color:var(--muted);border-bottom:2px solid var(--border)" title="Follow-up requested">F/U</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
      ${summary}`;
  }

  return `
    <div style="font-size:12px;color:var(--muted);margin-bottom:6px">${total} survey${total!==1?'s':''} for this client</div>
    ${completedHtml}
    ${awaitingHtml}`;
}


async function saveClientDrawer() {
  const name = document.getElementById('cdName')?.value.trim();
  if (!name) { toast('Company name is required'); return; }
  const fields = {
    name,
    phone:   document.getElementById('cdPhone')?.value.trim()||null,
    website: document.getElementById('cdWebsite')?.value.trim()||null,
    accounting_email: document.getElementById('cdAcctEmail')?.value.trim()||null,
    terms:   document.getElementById('cdTerms')?.value.trim()||'Net 30',
    address: document.getElementById('cdAddress')?.value.trim()||null,
    city:    document.getElementById('cdCity')?.value.trim()||null,
    state:   document.getElementById('cdState')?.value.trim()||null,
    zip:     document.getElementById('cdZip')?.value.trim()||null,
    notes:   document.getElementById('cdNotes')?.value.trim()||null,
  };
  if (_clientDrawerId) {
    const c = clientStore.find(x => x.id === _clientDrawerId);
    if (c) Object.assign(c, { name: fields.name, phone: fields.phone||'', website: fields.website||'', accountingEmail: fields.accounting_email||'', terms: fields.terms, address: fields.address||'', city: fields.city||'', state: fields.state||'', zip: fields.zip||'', notes: fields.notes||'' });
    if (sb) await dbUpdate('clients', _clientDrawerId, fields);
    document.getElementById('clientDrawerTitle').textContent = name;
    toast('✓ Client saved');
  } else {
    const saved = sb ? await dbInsert('clients', fields) : null;
    const newId = saved?.id || 'local-' + Date.now();
    clientStore.push({ id: newId, name: fields.name, phone: fields.phone||'', website: fields.website||'', accountingEmail: fields.accounting_email||'', terms: fields.terms, address: fields.address||'', city: fields.city||'', state: fields.state||'', zip: fields.zip||'', notes: fields.notes||'' });
    _clientDrawerId = newId;
    document.getElementById('clientDrawerTitle').textContent = name;
    toast('✓ Client added');
  }
  renderClientsPanel('');
}


// ===== CLIENT MODAL (kept for backward compat, now routes to drawer) =====
// ===== CLIENT MODAL (kept for backward compat, now routes to drawer) =====
function openClientModal(id) { if (id) openClientDrawer(id); else openNewClientDrawer(); }

async function deleteClient(id) {
  if (!confirm('Delete this client and all their contacts?')) return;
  if (sb) {
    await sb.from('contacts').delete().eq('client_id', id);
    await dbDelete('clients', id);
  }
  clientStore = clientStore.filter(c => c.id !== id);
  contactStore = contactStore.filter(c => c.clientId !== id);
  renderClientsPanel('');
  toast('Client deleted');
}

async function deleteClientFromDrawer() {
  if (!_clientDrawerId) return;
  const c = clientStore.find(x => x.id === _clientDrawerId);
  if (!c) return;
  if (!confirm(`Delete "${c.name}" and all their contacts? This cannot be undone.`)) return;
  closeClientDrawer();
  await deleteClient(_clientDrawerId);
}


// ===== CONTACT MODAL =====
// ===== CONTACT MODAL =====
let _contactModalId = null;
let _contactModalClientId = null;

function openContactModal(id, clientId) {
  const ct = id ? contactStore.find(x => x.id === id) : null;
  _contactModalId = id || null;
  _contactModalClientId = clientId || (ct ? ct.clientId : null);
  document.getElementById('contactModalTitle').textContent = id ? 'Edit Contact' : 'Add Contact';
  document.getElementById('ctFirstName').value = ct ? ct.firstName : '';
  document.getElementById('ctLastName').value  = ct ? ct.lastName  : '';
  document.getElementById('ctTitle').value     = ct ? (ct.title||'') : '';
  document.getElementById('ctEmail').value     = ct ? ct.email     : '';
  document.getElementById('ctPhone').value     = ct ? (ct.phone||'') : '';

  // Outreach Status — Push 1: inject status dropdown + notes textarea once.
  // Anchored after the phone field's wrapping container; defensive across
  // class-name conventions (form-group / form-field / .field / .row).
  if (!document.getElementById('ctOutreachStatus')) {
    const phoneEl = document.getElementById('ctPhone');
    const anchor = phoneEl.closest('.form-group, .form-field, .field, .form-row, .row') || phoneEl.parentNode;
    const injected = document.createElement('div');
    injected.id = 'ctOutreachFieldsWrap';
    injected.innerHTML = `
      <div class="form-group" style="margin-top:12px">
        <label class="f-label" style="display:block;font-size:11px;color:var(--muted);text-transform:uppercase;letter-spacing:0.6px;margin-bottom:5px;font-weight:500">Outreach status</label>
        <select id="ctOutreachStatus" class="f-input" style="width:100%;padding:8px 10px;background:var(--surface);border:1px solid var(--border);border-radius:6px;color:var(--text);font-family:'DM Sans',sans-serif;font-size:13px">
          <option value="cold">Cold — never contacted</option>
          <option value="reached_out">Reached out — awaiting reply</option>
          <option value="unresponsive">Unresponsive — tried, no reply</option>
          <option value="active">Active — engaged / current customer</option>
          <option value="do_not_contact">Do not contact</option>
        </select>
      </div>
      <div class="form-group" style="margin-top:12px">
        <label class="f-label" style="display:block;font-size:11px;color:var(--muted);text-transform:uppercase;letter-spacing:0.6px;margin-bottom:5px;font-weight:500">Notes</label>
        <textarea id="ctNotes" class="f-input" rows="3" placeholder="Short context — e.g. consolidating vendors, prefers calls, etc." style="width:100%;padding:8px 10px;background:var(--surface);border:1px solid var(--border);border-radius:6px;color:var(--text);font-family:'DM Sans',sans-serif;font-size:12.5px;resize:vertical;min-height:60px;line-height:1.4"></textarea>
      </div>`;
    anchor.parentNode.insertBefore(injected, anchor.nextSibling);
  }
  document.getElementById('ctOutreachStatus').value = ct ? (ct.outreachStatus || 'cold') : 'cold';
  document.getElementById('ctNotes').value          = ct ? (ct.outreachNotes || '') : '';

  // If the client drawer is open, hide it while the contact modal is up so it
  // can't visually compete or steal clicks (its transform creates a stacking
  // context that z-index doesn't reliably beat). The drawer's internal state
  // is preserved — we just toggle .open. Restored in closeContactModal.
  const _drawer   = document.getElementById('clientDrawer');
  const _drawerBg = document.getElementById('clientDrawerBackdrop');
  window._contactModalHidDrawer = !!(_drawer && _drawer.classList.contains('open'));
  if (window._contactModalHidDrawer) {
    _drawer.classList.remove('open');
    if (_drawerBg) _drawerBg.classList.remove('open');
  }
  document.getElementById('contactModalOverlay').style.display='flex';
  setTimeout(() => document.getElementById('ctFirstName').focus(), 50);
}

function closeContactModal() {
  document.getElementById('contactModalOverlay').style.display='none';
  // Restore the client drawer if we hid it on open.
  if (window._contactModalHidDrawer) {
    const _drawer   = document.getElementById('clientDrawer');
    const _drawerBg = document.getElementById('clientDrawerBackdrop');
    if (_drawer)   _drawer.classList.add('open');
    if (_drawerBg) _drawerBg.classList.add('open');
    window._contactModalHidDrawer = false;
  }
}

async function saveContactModal() {
  const firstName = document.getElementById('ctFirstName').value.trim();
  if (!firstName) { document.getElementById('ctFirstName').style.borderColor='var(--red)'; setTimeout(()=>document.getElementById('ctFirstName').style.borderColor='',1500); return; }
  const lastName = document.getElementById('ctLastName').value.trim();
  const title    = document.getElementById('ctTitle').value.trim();
  const email    = document.getElementById('ctEmail').value.trim();
  const phone    = document.getElementById('ctPhone').value.trim();
  const outreachStatus = (document.getElementById('ctOutreachStatus')||{}).value || 'cold';
  const outreachNotes  = ((document.getElementById('ctNotes')||{}).value || '').trim();
  closeContactModal();
  await saveContactRecord(_contactModalId, _contactModalClientId, firstName, lastName, email, phone, title, outreachStatus, outreachNotes);
}

async function saveContactRecord(id, clientId, firstName, lastName, email, phone, title, outreachStatus, outreachNotes) {
  // Outreach Status — Push 1: status defaults to current value (or 'cold' for new).
  // If user manually moves to 'active' via the dropdown, stamp last_active_at
  // unless one is already set (don't clobber a previous timestamp).
  const ctExisting = id ? contactStore.find(x => x.id === id) : null;
  const prevStatus = ctExisting ? (ctExisting.outreachStatus || 'cold') : 'cold';
  const finalStatus = outreachStatus || prevStatus || 'cold';
  let lastActiveAtToWrite = ctExisting ? ctExisting.lastActiveAt : null;
  if (finalStatus === 'active' && prevStatus !== 'active' && !lastActiveAtToWrite) {
    lastActiveAtToWrite = new Date().toISOString();
  }
  const notesValue = (outreachNotes || '').trim();

  if (id) {
    const ct = contactStore.find(x => x.id === id);
    if (ct) {
      ct.firstName = firstName; ct.lastName = lastName; ct.email = email; ct.phone = phone||''; ct.title = title||'';
      ct.outreachStatus = finalStatus;
      ct.outreachNotes  = notesValue;
      ct.lastActiveAt   = lastActiveAtToWrite;
    }
    if (sb) await dbUpdate('contacts', id, {
      first_name: firstName, last_name: lastName, email: email||null, phone: phone||null, title: title||null,
      outreach_status: finalStatus,
      outreach_notes:  notesValue || null,
      last_active_at:  lastActiveAtToWrite,
    });
    toast('Contact updated');
  } else {
    const row = {
      client_id: clientId, first_name: firstName, last_name: lastName,
      email: email||null, title: title||null, phone: phone||null,
      outreach_status: finalStatus,
      outreach_notes:  notesValue || null,
      last_active_at:  lastActiveAtToWrite,
    };
    const saved = sb ? await dbInsert('contacts', row) : null;
    const newId = saved ? saved.id : 'local-' + Date.now();
    contactStore.push({
      id: newId, clientId, firstName, lastName, email, title: title||'', phone: phone||'',
      outreachStatus: finalStatus, outreachNotes: notesValue, lastActiveAt: lastActiveAtToWrite,
    });
    window._lastNewContactId = newId;
    toast('Contact added');
  }
  renderClientsPanel('');
  // Outreach Status — Push 1: also refresh the drawer body if it's the
  // contact's host client and the drawer is open, so the pill/notes/Mark
  // Active button reflect the edit immediately.
  if (typeof renderClientDrawerBody === 'function'
      && document.getElementById('clientDrawer')?.classList.contains('open')) {
    renderClientDrawerBody();
  }
  // After-save hooks: refresh project contact picker, or reopen the Email
  // Contact modal in whichever mode it was opened from.
  if (window._afterContactSaveProjId || window._afterContactSaveClientId) {
    const _pid       = window._afterContactSaveProjId;
    const _cid       = window._afterContactSaveClientId;
    const _mode      = window._afterContactSaveMode;        // 'project' | 'client'
    const _reopenEmail = window._afterContactSaveReopenEmail;
    window._afterContactSaveProjId       = null;
    window._afterContactSaveClientId     = null;
    window._afterContactSaveMode         = null;
    window._afterContactSaveReopenEmail  = false;
    // If this add-contact came from the Email Contact modal, re-open it
    // in the same mode it was in before. (Don't refresh the project picker
    // in that case — it isn't visible.)
    if (_reopenEmail && typeof openEmailContactModal === 'function') {
      if (_mode === 'client' && _cid) {
        openEmailContactModal({ clientId: _cid });
      } else if (_pid) {
        openEmailContactModal(_pid);
      }
    } else if (_mode === 'addl' && _pid && window._lastNewContactId) {
      // Came from the Additional Contacts "+ New Contact" link — link the new
      // contact to the project as an additional contact.
      await addAddlContact(_pid, window._lastNewContactId);
    } else if (_pid) {
      renderContactPickerList(_pid, '');
      const dd = document.getElementById('contactPickerDropdown');
      if (dd) dd.style.display = 'block';
    }
    window._lastNewContactId = null;
  }
}

async function deleteContact(id) {
  if (!confirm('Remove this contact?')) return;
  if (sb) await dbDelete('contacts', id);
  contactStore = contactStore.filter(c => c.id !== id);
  renderClientsPanel('');
  toast('Contact deleted');
}


// ===== CLIENT/CONTACT PICKERS ON INFO SHEET =====
// ===== CLIENT/CONTACT PICKERS ON INFO SHEET =====
function openClientPicker(projId) {
  const dd = document.getElementById('clientPickerDropdown');
  if (!dd) return;
  const isOpen = dd.style.display !== 'none';
  dd.style.display = isOpen ? 'none' : 'block';
  if (!isOpen) {
    renderClientPickerList(projId, '');
    setTimeout(() => document.getElementById('clientPickerSearch')?.focus(), 50);
  }
}

function renderClientPickerList(projId, search) {
  const list = document.getElementById('clientPickerList');
  if (!list) return;
  const q = search.toLowerCase();
  const filtered = clientStore.filter(c => c.name.toLowerCase().includes(q))
    .sort((a, b) => a.name.localeCompare(b.name));
  const exact = clientStore.find(c => c.name.toLowerCase() === q);
  const addNew = search.trim() && !exact
    ? `<div class="client-picker-item" style="color:var(--amber);font-weight:600;border-top:1px solid var(--border);margin-top:4px;padding-top:8px" onclick="createAndSelectClient('${projId}','${search.trim().replace(/'/g,"\\'")}')">&#xFF0B; Add "${search.trim()}" as new client</div>`
    : '';
  list.innerHTML = (filtered.map(c =>
    `<div class="client-picker-item" onclick="selectClient('${projId}','${c.id}')">${c.name}</div>`
  ).join('') || `<div style="padding:8px 12px;font-size:12px;color:var(--muted)">No clients found</div>`) + addNew;
}

async function createAndSelectClient(projId, name) {
  if (!name.trim()) return;
  const saved = sb ? await dbInsert('clients', { name: name.trim() }) : null;
  const newId = saved ? saved.id : 'local-' + Date.now();
  clientStore.push({ id: newId, name: name.trim() });
  renderClientsPanel('');
  await selectClient(projId, newId);
  toast('✓ Client "' + name + '" created and linked');
}

async function selectClient(projId, clientId) {
  const info = projectInfo[projId];
  const c = clientStore.find(x => x.id === clientId);
  if (!info || !c) return;
  info.clientId = clientId;
  info.client = c.name;
  // Clear contact if it doesn't belong to this client
  if (info.contactId) {
    const ct = contactStore.find(x => x.id === info.contactId);
    if (ct && ct.clientId !== clientId) { info.contactId = null; info.clientContact = ''; }
  }
  if (sb) await dbUpdate('project_info', projId, { client_id: clientId, client: c.name });
  document.getElementById('clientPickerDropdown').style.display = 'none';
  renderInfoSheet(projId);
  toast('Client saved');
}

async function clearClientPicker(projId) {
  const info = projectInfo[projId];
  if (!info) return;
  const _oldContactName = info.clientContact || null;
  info.clientId = null; info.client = '';
  info.contactId = null; info.clientContact = '';
  if (sb) await dbUpdate('project_info', projId, { client_id: null, client: null, contact_id: null, client_contact: null });
  document.getElementById('clientPickerDropdown').style.display = 'none';
  renderInfoSheet(projId);
}

function openContactPicker(projId) {
  const dd = document.getElementById('contactPickerDropdown');
  if (!dd) return;
  const isOpen = dd.style.display !== 'none';
  dd.style.display = isOpen ? 'none' : 'block';
  if (!isOpen) {
    renderContactPickerList(projId, '');
    setTimeout(() => document.getElementById('contactPickerSearch')?.focus(), 50);
  }
}

function renderContactPickerList(projId, search) {
  const list = document.getElementById('contactPickerList');
  if (!list) return;
  const info = projectInfo[projId] || {};
  const q = search.toLowerCase();
  let contacts = contactStore;
  // Filter to client's contacts if a client is selected
  if (info.clientId) contacts = contacts.filter(c => c.clientId === info.clientId);
  contacts = contacts.filter(c =>
    (c.firstName+' '+c.lastName).toLowerCase().includes(q) ||
    c.email.toLowerCase().includes(q)
  );
  list.innerHTML = contacts.map(c =>
    `<div class="client-picker-item" onclick="selectContact('${projId}','${c.id}')">
      <div>${c.firstName} ${c.lastName}</div>
      ${c.email ? `<div style="font-size:11px;color:var(--muted)">${c.email}</div>` : ''}
    </div>`
  ).join('') || `<div class="client-picker-item" style="color:var(--muted)">No contacts found</div>`;
  // Add "+ New Contact" option at bottom
  const info2 = projectInfo[projId] || {};
  list.innerHTML += `<div class="client-picker-item" style="color:var(--blue);border-top:1px solid var(--border);margin-top:4px;padding-top:8px"
    onclick="closeContactPickerAndAdd('${projId}')">+ New Contact</div>`;
}

function closeContactPickerAndAdd(projId) {
  const dd = document.getElementById('contactPickerDropdown');
  if (dd) dd.style.display = 'none';
  const info = projectInfo[projId] || {};
  openContactModal(null, info.clientId || null);
  // After saving, refresh the contact picker
  const _origSave = window._afterContactSaveProjId;
  window._afterContactSaveProjId = projId;
}

async function selectContact(projId, contactId) {
  const info = projectInfo[projId];
  const ct = contactStore.find(x => x.id === contactId);
  if (!info || !ct) return;
  const _oldContactName = info.clientContact || null;
  info.contactId = contactId;
  info.clientContact = ct.firstName + ' ' + ct.lastName;
  info.clientEmail = ct.email;
  if (sb) await dbUpdate('project_info', projId, {
    contact_id: contactId,
    client_contact: info.clientContact,
    client_email: ct.email||null
  });
  // If this contact was in the project's additional-contacts list, remove it
  // (no duplicates between primary slot and additional list).
  const dupIdx = projectContactsStore.findIndex(pc => pc.projId === projId && pc.contactId === contactId);
  if (dupIdx !== -1) {
    const dupRow = projectContactsStore[dupIdx];
    if (sb && dupRow.id && !String(dupRow.id).startsWith('local-')) {
      await sb.from('project_contacts').delete().eq('id', dupRow.id);
    }
    projectContactsStore.splice(dupIdx, 1);
  }
  document.getElementById('contactPickerDropdown').style.display = 'none';
  renderInfoSheet(projId);
  toast('Contact saved');
}

async function clearContactPicker(projId) {
  const info = projectInfo[projId];
  if (!info) return;
  const _oldContactName = info.clientContact || null;
  info.contactId = null; info.clientContact = ''; info.clientEmail = '';
  if (sb) await dbUpdate('project_info', projId, { contact_id: null, client_contact: null, client_email: null });
  document.getElementById('contactPickerDropdown').style.display = 'none';
  renderInfoSheet(projId);
}

// Close pickers when clicking outside
document.addEventListener('click', function(e) {
  if (!e.target.closest('#clientPickerWrap')) {
    document.getElementById('clientPickerDropdown')?.style && (document.getElementById('clientPickerDropdown').style.display = 'none');
  }
  if (!e.target.closest('#contactPickerWrap')) {
    document.getElementById('contactPickerDropdown')?.style && (document.getElementById('contactPickerDropdown').style.display = 'none');
  }
  if (!e.target.closest('#addlContactPickerWrap')) {
    document.getElementById('addlContactPickerDropdown')?.style && (document.getElementById('addlContactPickerDropdown').style.display = 'none');
  }
});

// ===== ADDITIONAL CONTACTS PICKER =====
// ===== ADDITIONAL CONTACTS PICKER =====
// Parallel to the primary contact picker. Pick from existing client contacts
// (excluding the primary + already-added additional) or "+ New Contact" to
// inline-create and auto-link as additional on save.

function openAddlContactPicker(projId) {
  const dd = document.getElementById('addlContactPickerDropdown');
  if (!dd) return;
  const isOpen = dd.style.display !== 'none';
  dd.style.display = isOpen ? 'none' : 'block';
  if (!isOpen) {
    renderAddlContactPickerList(projId, '');
    setTimeout(() => document.getElementById('addlContactPickerSearch')?.focus(), 50);
  }
}

function renderAddlContactPickerList(projId, search) {
  const list = document.getElementById('addlContactPickerList');
  if (!list) return;
  const info = projectInfo[projId] || {};
  const q = (search||'').toLowerCase();
  // Exclude primary contact + anyone already added as additional
  const excludeIds = new Set();
  if (info.contactId) excludeIds.add(info.contactId);
  projectContactsStore
    .filter(pc => pc.projId === projId)
    .forEach(pc => excludeIds.add(pc.contactId));
  let contacts = contactStore;
  if (info.clientId) contacts = contacts.filter(c => c.clientId === info.clientId);
  contacts = contacts.filter(c => !excludeIds.has(c.id));
  contacts = contacts.filter(c =>
    (c.firstName+' '+c.lastName).toLowerCase().includes(q) ||
    (c.email||'').toLowerCase().includes(q) ||
    (c.title||'').toLowerCase().includes(q)
  );
  list.innerHTML = contacts.map(c =>
    `<div class="client-picker-item" onclick="addAddlContact('${projId}','${c.id}')">
      <div>${c.firstName} ${c.lastName}</div>
      ${c.title ? `<div style="font-size:11px;color:var(--muted)">${c.title}</div>` : ''}
      ${c.email ? `<div style="font-size:11px;color:var(--muted)">${c.email}</div>` : ''}
    </div>`
  ).join('') || `<div class="client-picker-item" style="color:var(--muted)">No contacts available</div>`;
  list.innerHTML += `<div class="client-picker-item" style="color:var(--blue);border-top:1px solid var(--border);margin-top:4px;padding-top:8px"
    onclick="closeAddlContactPickerAndAdd('${projId}')">+ New Contact</div>`;
}

function closeAddlContactPickerAndAdd(projId) {
  const dd = document.getElementById('addlContactPickerDropdown');
  if (dd) dd.style.display = 'none';
  const info = projectInfo[projId] || {};
  // Tell the contact-save flow to auto-link the new contact to this project
  // as an additional contact when it's saved.
  window._afterContactSaveProjId = projId;
  window._afterContactSaveMode = 'addl';
  openContactModal(null, info.clientId || null);
}

async function addAddlContact(projId, contactId) {
  if (!projId || !contactId) return;
  // Guard: don't double-add or shadow the primary
  const info = projectInfo[projId] || {};
  if (info.contactId === contactId) { toast('Already the primary contact'); return; }
  if (projectContactsStore.some(pc => pc.projId === projId && pc.contactId === contactId)) {
    toast('Contact already added');
    return;
  }
  let newRow = null;
  if (sb) {
    const { data, error } = await sb.from('project_contacts')
      .insert({ project_id: projId, contact_id: contactId })
      .select().single();
    if (error) {
      if (error.code === '23505') { toast('Contact already added'); return; }
      console.error('addAddlContact', error);
      toast('Could not add contact');
      return;
    }
    newRow = data;
  }
  projectContactsStore.push({
    id: newRow ? newRow.id : 'local-pc-'+Date.now()+Math.random(),
    projId,
    contactId,
    addedAt: newRow ? newRow.added_at : new Date().toISOString(),
  });
  const dd = document.getElementById('addlContactPickerDropdown');
  if (dd) dd.style.display = 'none';
  renderInfoSheet(projId);
  toast('Contact added');
}

async function removeAddlContact(projId, contactId) {
  if (!projId || !contactId) return;
  const idx = projectContactsStore.findIndex(pc => pc.projId === projId && pc.contactId === contactId);
  if (idx === -1) return;
  const row = projectContactsStore[idx];
  if (sb && row.id && !String(row.id).startsWith('local-')) {
    const { error } = await sb.from('project_contacts').delete().eq('id', row.id);
    if (error) {
      console.error('removeAddlContact', error);
      toast('Could not remove contact');
      return;
    }
  }
  projectContactsStore.splice(idx, 1);
  renderInfoSheet(projId);
  toast('Contact removed');
}



// ===== SALESFORCE CSV IMPORT =====
// ===== SALESFORCE CSV IMPORT =====
let _sfParsed = []; // [{ accountName, city, state, zip, address, website, phone, contacts: [] }]


// ===== MERGE DUPLICATE CLIENTS =====
// ===== MERGE DUPLICATE CLIENTS =====
let _mergeDecisions = {}; // pairKey -> 'dismissed'
let _mergeAllPairs = [];  // cached ALL pairs (score > 0) from last scan, sorted desc
let _mergeHasScanned = false;
let _mergeDismissalsLoadPromise = null; // awaited by runMergeScan so we never render dismissed pairs
const _MERGE_THRESHOLD = 0.45;

async function loadMergeDismissals() {
  _mergeDecisions = {};
  if (!sb) return;
  try {
    const { data, error } = await sb.from('merge_dismissals').select('pair_key');
    if (error) throw error;
    (data || []).forEach(r => { _mergeDecisions[r.pair_key] = 'dismissed'; });
  } catch(e) {
    console.warn('Could not load merge dismissals:', e.message);
  }
}

function openMergeClientsPanel(el) {
  document.querySelectorAll('.nav-item').forEach(n => n.classList.remove('active'));
  if (el) el.classList.add('active');
  activeProjectId = null;
  document.getElementById('topbarName').textContent = 'Merge Duplicate Clients';
  document.querySelectorAll('.view-panel').forEach(p => p.classList.remove('active'));
  document.getElementById('panel-merge-clients').classList.add('active');
  document.getElementById('mergeResultsWrap').innerHTML = '<div style="color:var(--muted);font-size:13px">Click Scan to find potential duplicates.</div>';
  // Reset search UI — hidden until scan runs
  const searchWrap = document.getElementById('mergeSearchWrap');
  if (searchWrap) searchWrap.style.display = 'none';
  const searchInput = document.getElementById('mergeSearchInput');
  if (searchInput) searchInput.value = '';
  // Kick off dismissals fetch (fire-and-forget; runMergeScan awaits it)
  _mergeDismissalsLoadPromise = loadMergeDismissals();
}

// ─── Fuzzy string matching helpers for duplicate detection ──────────────────

// Levenshtein edit distance (iterative two-row, O(m·n) time, O(n) space)
function _mergeLevenshtein(a, b) {
  if (a === b) return 0;
  const m = a.length, n = b.length;
  if (!m) return n;
  if (!n) return m;
  let prev = new Array(n + 1);
  let curr = new Array(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;
  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    for (let j = 1; j <= n; j++) {
      const cost = a.charCodeAt(i-1) === b.charCodeAt(j-1) ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j-1] + 1, prev[j-1] + cost);
    }
    [prev, curr] = [curr, prev];
  }
  return prev[n];
}

// Word-level similarity: 1.0 for exact match, 0.85 for prefix match (mfg → mfghouse),
// 0.75 for abbreviation match (labs → laboratories, first 3 chars match),
// partial for typos within tolerance, 0 otherwise.
function _mergeWordSim(a, b) {
  if (a === b) return 1;
  if (!a || !b) return 0;
  if (a.length >= 3 && b.length >= 3) {
    const [shorter, longer] = a.length <= b.length ? [a, b] : [b, a];
    // Clean prefix match (one word is a literal prefix of the other)
    if (longer.startsWith(shorter)) return 0.85;
    // Abbreviation: first 3 chars match, shorter is ≤5 chars AND notably shorter (labs/laboratories, intl/international)
    if (shorter.length <= 5 && longer.length >= shorter.length + 3 &&
        shorter.slice(0, 3) === longer.slice(0, 3)) return 0.75;
  }
  const maxLen = Math.max(a.length, b.length);
  if (maxLen < 3) return 0; // too short to fuzzy-match reliably
  // Allowed edits scales with word length — more tolerant for longer words
  const allowed = maxLen <= 5 ? 1 : maxLen <= 8 ? 2 : Math.floor(maxLen * 0.2);
  const dist = _mergeLevenshtein(a, b);
  if (dist > allowed) return 0;
  return 1 - (dist / maxLen);
}

function mergeSimScore(a, b) {
  // Normalize: lowercase, strip common suffixes and punctuation
  const norm = s => s.toLowerCase()
    .replace(/[,\.\-\(\)\/]/g, ' ')
    .replace(/\b(inc|llc|ltd|corp|co|company|corporation|the|and|&|div|division|systems|technologies|technology|group|services|manufacturing|products|aerospace)\b/g,'')
    .replace(/\s+/g,' ').trim();
  const na = norm(a), nb = norm(b);
  if (!na || !nb) return 0;
  if (na === nb) return 1;
  // Tokenize (keep words 2+ chars so "DRS" survives)
  const wa = na.split(' ').filter(w => w.length >= 2);
  const wb = nb.split(' ').filter(w => w.length >= 2);
  if (!wa.length || !wb.length) return 0;

  // Greedy best-match: for each word in the shorter list, find its best fuzzy match
  // in the longer list (without reusing a matched word). Sum the similarities.
  const [shorter, longer] = wa.length <= wb.length ? [wa, wb] : [wb, wa];
  const used = new Set();
  let totalSim = 0;
  shorter.forEach(w => {
    let best = 0, bestIdx = -1;
    longer.forEach((w2, i) => {
      if (used.has(i)) return;
      const sim = _mergeWordSim(w, w2);
      if (sim > best) { best = sim; bestIdx = i; }
    });
    // Only count it as a match if the word is at least 70% similar
    if (bestIdx >= 0 && best >= 0.7) {
      totalSim += best;
      used.add(bestIdx);
    }
  });

  return totalSim / Math.max(wa.length, wb.length);
}

function runMergeScan() {
  const wrap = document.getElementById('mergeResultsWrap');
  wrap.innerHTML = '<div style="color:var(--muted);font-size:13px">Scanning…</div>';

  // Wait for persisted dismissals to load before rendering, so dismissed pairs stay hidden.
  const proceed = () => {
    // Compute ALL pairs with any positive score — we cache them so search can reach
    // below the 0.45 threshold (e.g. typos like "Elma Electoronics") without re-scanning.
    _mergeAllPairs = [];
    const seen = new Set();

    for (let i = 0; i < clientStore.length; i++) {
      for (let j = i + 1; j < clientStore.length; j++) {
        const a = clientStore[i], b = clientStore[j];
        const key = [a.id, b.id].sort().join('|');
        if (seen.has(key)) continue;
        const score = mergeSimScore(a.name, b.name);
        if (score > 0) {
          _mergeAllPairs.push({ a, b, score, key });
          seen.add(key);
        }
      }
    }
    _mergeAllPairs.sort((x, y) => y.score - x.score);
    _mergeHasScanned = true;

    // Reveal the search input now that we have data to filter
    const searchWrap = document.getElementById('mergeSearchWrap');
    if (searchWrap) searchWrap.style.display = '';

    renderMergeResults();
  };

  if (_mergeDismissalsLoadPromise) {
    _mergeDismissalsLoadPromise.then(proceed);
  } else {
    proceed();
  }
}

function filterMergePairs() {
  if (!_mergeHasScanned) return;
  renderMergeResults();
}

function renderMergeResults() {
  const wrap = document.getElementById('mergeResultsWrap');
  if (!wrap) return;
  const searchEl = document.getElementById('mergeSearchInput');
  const search = searchEl ? searchEl.value.trim().toLowerCase() : '';

  // Empty search → default behavior (pairs ≥ 0.45).
  // Non-empty search → show ANY pair where either name contains the text, regardless of score.
  // Dismissed pairs are always hidden.
  let pairs;
  if (search) {
    pairs = _mergeAllPairs.filter(p =>
      _mergeDecisions[p.key] !== 'dismissed' &&
      (p.a.name.toLowerCase().includes(search) || p.b.name.toLowerCase().includes(search))
    );
  } else {
    pairs = _mergeAllPairs.filter(p =>
      _mergeDecisions[p.key] !== 'dismissed' &&
      p.score >= _MERGE_THRESHOLD
    );
  }

  if (pairs.length === 0) {
    if (search) {
      wrap.innerHTML = `<div style="text-align:center;padding:48px;color:var(--muted)"><div style="font-size:32px;margin-bottom:12px">🔍</div><div>No client pairs match "${search}".</div></div>`;
    } else {
      wrap.innerHTML = '<div style="text-align:center;padding:48px;color:var(--muted)"><div style="font-size:32px;margin-bottom:12px">✅</div><div>No duplicate candidates found.</div></div>';
    }
    return;
  }

  const headerText = search
    ? `${pairs.length} match${pairs.length!==1?'es':''} for "${search}" — showing all scores`
    : `${pairs.length} potential duplicate pair${pairs.length!==1?'s':''} found — review and merge or dismiss each one.`;

  wrap.innerHTML = `
    <div id="mergeHeaderText" style="font-size:13px;color:var(--muted);margin-bottom:18px">${headerText}</div>
    ${pairs.map(p => renderMergePair(p)).join('')}`;
}

// Recomputes the live pair count and updates just the header text in place.
// Called after dismiss/merge so the "X potential duplicate pairs found" number
// reflects what's actually left on screen — no full re-render, fade animations preserved.
function updateMergeHeaderCount() {
  const headerEl = document.getElementById('mergeHeaderText');
  if (!headerEl) return;
  const searchEl = document.getElementById('mergeSearchInput');
  const search = searchEl ? searchEl.value.trim().toLowerCase() : '';

  let liveCount;
  if (search) {
    liveCount = _mergeAllPairs.filter(p =>
      _mergeDecisions[p.key] !== 'dismissed' &&
      (p.a.name.toLowerCase().includes(search) || p.b.name.toLowerCase().includes(search))
    ).length;
  } else {
    liveCount = _mergeAllPairs.filter(p =>
      _mergeDecisions[p.key] !== 'dismissed' &&
      p.score >= _MERGE_THRESHOLD
    ).length;
  }

  // If we've dismissed/merged everything, re-render to show the empty-state screen
  if (liveCount === 0) { renderMergeResults(); return; }

  headerEl.textContent = search
    ? `${liveCount} match${liveCount!==1?'es':''} for "${search}" — showing all scores`
    : `${liveCount} potential duplicate pair${liveCount!==1?'s':''} found — review and merge or dismiss each one.`;
}

function renderMergePair(p, forceKeeperId) {
  const { a, b, score, key } = p;
  const aContacts = contactStore.filter(c => c.clientId === a.id);
  const bContacts = contactStore.filter(c => c.clientId === b.id);
  const aJobs = Object.values(projectInfo).filter(i => i.clientId === a.id).length;
  const bJobs = Object.values(projectInfo).filter(i => i.clientId === b.id).length;
  const pct = Math.round(score * 100);
  const barColor = pct >= 80 ? 'var(--red)' : pct >= 60 ? 'var(--amber)' : 'var(--blue)';

  // Build a Set of normalized contact names that appear on BOTH sides — these are strong
  // dup signals (same person at both companies = almost certainly the same company).
  const fullName = c => ((c.firstName||'') + ' ' + (c.lastName||'')).trim();
  const normName = n => (n||'').toLowerCase().trim().replace(/\s+/g,' ');
  const aNames = new Set(aContacts.map(c => normName(fullName(c))).filter(Boolean));
  const bNames = new Set(bContacts.map(c => normName(fullName(c))).filter(Boolean));
  const sharedNames = [...aNames].filter(n => bNames.has(n));
  const hasSharedContact = sharedNames.length > 0;

  // Render contact list inline: up to 3 names, bold+amber if the name appears on the other side
  const renderContacts = (contacts, otherNamesSet) => {
    if (!contacts.length) return '<span style="color:var(--muted)">no contacts</span>';
    const rendered = contacts.slice(0, 3).map(c => {
      const display = fullName(c) || '(unnamed)';
      const isShared = otherNamesSet.has(normName(fullName(c)));
      return isShared
        ? `<span style="color:var(--amber);font-weight:700">${display}</span>`
        : `<span>${display}</span>`;
    }).join(', ');
    const more = contacts.length > 3 ? `<span style="color:var(--muted)"> +${contacts.length-3} more</span>` : '';
    return rendered + more;
  };

  const clientCard = (c, contacts, jobs, isKeeper, otherNamesSet) => `
    <div style="flex:1;background:var(--surface2);border:1.5px solid ${isKeeper?'var(--amber-dim)':'var(--border)'};border-radius:10px;padding:16px 18px">
      ${isKeeper ? '<div style="font-size:10px;font-weight:700;letter-spacing:.8px;text-transform:uppercase;color:var(--amber);margin-bottom:8px">⭐ Keep</div>' : '<div style="font-size:10px;font-weight:700;letter-spacing:.8px;text-transform:uppercase;color:var(--muted);margin-bottom:8px">Remove</div>'}
      <div style="font-size:14px;font-weight:700;color:var(--text);margin-bottom:8px">${c.name}</div>
      <div style="display:flex;gap:12px;font-size:11px;color:var(--muted)">
        <span>📁 ${jobs} job${jobs!==1?'s':''}</span>
        ${c.city||c.state ? `<span>📍 ${[c.city,c.state].filter(Boolean).join(', ')}</span>` : ''}
      </div>
      <div style="font-size:11px;color:var(--muted);margin-top:6px;line-height:1.5">👤 ${renderContacts(contacts, otherNamesSet)}</div>
    </div>`;

  // Determine keeper: forceKeeperId (from swap button) takes priority; otherwise newer = keeper.
  let keeper, loser;
  if (forceKeeperId) {
    keeper = a.id === forceKeeperId ? a : b;
    loser  = a.id === forceKeeperId ? b : a;
  } else {
    const aIdx = clientStore.indexOf(a);
    const bIdx = clientStore.indexOf(b);
    keeper = aIdx > bIdx ? a : b;
    loser  = aIdx > bIdx ? b : a;
  }
  const kContacts = keeper === a ? aContacts : bContacts;
  const lContacts = keeper === b ? aContacts : bContacts;
  const kJobs = keeper === a ? aJobs : bJobs;
  const lJobs = keeper === b ? aJobs : bJobs;
  const kOtherNames = keeper === a ? bNames : aNames;
  const lOtherNames = keeper === a ? aNames : bNames;

  // Shared-contact banner: impossible to miss when two clients share a person
  const sharedBanner = hasSharedContact
    ? `<div style="background:rgba(192,122,26,0.12);border:1px solid var(--amber-dim);border-radius:8px;padding:8px 12px;margin-bottom:12px;font-size:12px;color:var(--amber)">
         ⚠ Shared contact${sharedNames.length>1?'s':''}: <strong>${sharedNames.map(n => n.replace(/\b\w/g, ch => ch.toUpperCase())).join(', ')}</strong> — likely the same company
       </div>`
    : '';

  return `<div id="merge-pair-${key.replace(/[^a-z0-9]/gi,'-')}" style="background:var(--surface);border:1px solid var(--border);border-radius:12px;padding:20px;margin-bottom:14px">
    <div style="display:flex;align-items:center;gap:10px;margin-bottom:14px">
      <div style="flex:1;height:6px;background:var(--surface2);border-radius:3px;overflow:hidden">
        <div style="width:${pct}%;height:100%;background:${barColor};border-radius:3px"></div>
      </div>
      <div style="font-size:11px;font-family:'JetBrains Mono',monospace;color:var(--muted);white-space:nowrap">${pct}% match</div>
    </div>
    ${sharedBanner}
    <div style="display:flex;gap:14px;margin-bottom:16px;align-items:stretch">
      ${clientCard(keeper, kContacts, kJobs, true, kOtherNames)}
      <div style="display:flex;align-items:center;font-size:18px;color:var(--muted);flex-shrink:0">⟵</div>
      ${clientCard(loser, lContacts, lJobs, false, lOtherNames)}
    </div>
    <div style="display:flex;gap:8px;justify-content:flex-end">
      <button class="btn btn-ghost" style="font-size:12px" onclick="dismissMergePair('${key}')">Dismiss</button>
      <button class="btn" style="font-size:12px;background:rgba(192,122,26,0.15);color:var(--amber);border:1px solid var(--amber-dim)"
        onclick="swapMergeKeeper('${key}','${keeper.id}','${loser.id}')">⇄ Swap</button>
      <button class="btn btn-primary" style="font-size:12px"
        onclick="confirmMerge('${key}','${keeper.id}','${loser.id}')">Merge →</button>
    </div>
  </div>`;
}

function swapMergeKeeper(key, keeperId, loserId) {
  // Re-render this pair with loser forced as the new keeper.
  const a = clientStore.find(c => c.id === keeperId);
  const b = clientStore.find(c => c.id === loserId);
  if (!a || !b) return;
  const score = mergeSimScore(a.name, b.name);
  const pairEl = document.getElementById('merge-pair-' + key.replace(/[^a-z0-9]/gi,'-'));
  if (!pairEl) return;
  // Delegate to renderMergePair with loserId forced as keeper — single source of truth.
  const replacement = renderMergePair({ a, b, score, key }, loserId);
  pairEl.outerHTML = replacement;
}

function dismissMergePair(key) {
  _mergeDecisions[key] = 'dismissed';
  const el = document.getElementById('merge-pair-' + key.replace(/[^a-z0-9]/gi,'-'));
  if (el) el.style.opacity = '0.3';
  setTimeout(() => { if (el) el.remove(); }, 400);
  updateMergeHeaderCount();
  // Persist so the dismissal survives reload (work the list down to zero over time)
  if (sb) {
    const empId = (typeof currentEmployee !== 'undefined' && currentEmployee) ? currentEmployee.id : null;
    sb.from('merge_dismissals')
      .upsert({ pair_key: key, dismissed_by: empId }, { onConflict: 'pair_key' })
      .then(({ error }) => {
        if (error) console.warn('Could not persist dismissal:', error.message);
      });
  }
}

function confirmMerge(key, keeperId, loserId) {
  const keeper = clientStore.find(c => c.id === keeperId);
  const loser  = clientStore.find(c => c.id === loserId);
  if (!keeper || !loser) return;
  showConfirmModal(
    `Merge "${loser.name}" into "${keeper.name}"?\n\nAll contacts and job history from "${loser.name}" will move to "${keeper.name}", then "${loser.name}" will be deleted. This cannot be undone.`,
    () => executeMerge(key, keeperId, loserId)
  );
}

async function executeMerge(key, keeperId, loserId) {
  const keeper = clientStore.find(c => c.id === keeperId);
  const loser  = clientStore.find(c => c.id === loserId);
  if (!keeper || !loser) return;

  // ── Snapshot state so we can roll back if the DB write fails ────────
  const affectedContactIds = contactStore.filter(c => c.clientId === loserId).map(c => c.id);
  const affectedProjIds    = Object.keys(projectInfo).filter(pid => projectInfo[pid].clientId === loserId);
  const affectedArticleIds = articleStore.filter(a => a.clientId === loserId).map(a => a._id);
  const removedPairs       = _mergeAllPairs.filter(p => p.a.id === loserId || p.b.id === loserId);

  // ── Optimistic: update in-memory stores immediately so Russ can move on ──
  contactStore.forEach(c => { if (c.clientId === loserId) c.clientId = keeperId; });
  Object.values(projectInfo).forEach(info => { if (info.clientId === loserId) info.clientId = keeperId; });
  articleStore.forEach(a => { if (a.clientId === loserId) a.clientId = keeperId; });
  clientStore = clientStore.filter(c => c.id !== loserId);
  _mergeAllPairs = _mergeAllPairs.filter(p => p.a.id !== loserId && p.b.id !== loserId);
  _mergeDecisions[key] = 'dismissed';

  // ── Remove the pair card from the DOM immediately (tiny fade only) ──
  const el = document.getElementById('merge-pair-' + key.replace(/[^a-z0-9]/gi,'-'));
  if (el) {
    el.style.transition = 'opacity .15s';
    el.style.opacity = '0';
    setTimeout(() => el.remove(), 150);
  }
  // Also remove any OTHER visible pair cards that referenced the now-deleted loser
  // (cluster merging: if 3 dups of Acme existed as 3 pairs AB/AC/BC, merging B into A
  // should also remove the BC card since B no longer exists).
  document.querySelectorAll('[id^="merge-pair-"]').forEach(card => {
    const cardKey = card.id.replace('merge-pair-', '');
    const stillValid = _mergeAllPairs.some(p => p.key.replace(/[^a-z0-9]/gi,'-') === cardKey);
    if (!stillValid) {
      card.style.transition = 'opacity .15s';
      card.style.opacity = '0';
      setTimeout(() => card.remove(), 150);
    }
  });
  updateMergeHeaderCount();

  if (!sb) { toast(`✓ Merged into "${keeper.name}"`); return; }

  // ── Fire DB writes in the background ────────────────────────────────
  // UPDATEs run in parallel (independent); DELETE waits until all finish
  // (the clients row can't be deleted while FKs still reference it).
  try {
    const [contactsRes, projInfoRes, articlesRes] = await Promise.all([
      sb.from('contacts').update({ client_id: keeperId }).eq('client_id', loserId),
      sb.from('project_info').update({ client_id: keeperId }).eq('client_id', loserId),
      sb.from('test_articles').update({ client_id: keeperId }).eq('client_id', loserId),
    ]);
    if (contactsRes.error) throw contactsRes.error;
    if (projInfoRes.error) throw projInfoRes.error;
    if (articlesRes.error) throw articlesRes.error;
    const delRes = await sb.from('clients').delete().eq('id', loserId);
    if (delRes.error) throw delRes.error;
    toast(`✓ Merged into "${keeper.name}"`);
  } catch(e) {
    // Roll back the optimistic changes
    clientStore.push(loser);
    affectedContactIds.forEach(cid => {
      const c = contactStore.find(x => x.id === cid);
      if (c) c.clientId = loserId;
    });
    affectedProjIds.forEach(pid => { if (projectInfo[pid]) projectInfo[pid].clientId = loserId; });
    affectedArticleIds.forEach(aid => {
      const a = articleStore.find(x => x._id === aid);
      if (a) a.clientId = loserId;
    });
    _mergeAllPairs.push(...removedPairs);
    _mergeAllPairs.sort((x, y) => y.score - x.score);
    delete _mergeDecisions[key];
    toast('⚠ Merge failed: ' + e.message + ' — reverted');
    renderMergeResults();
  }
}

// Builds the SF import panel DOM if it hasn't been added to index.html yet.
// Safe to call multiple times — only creates the panel once.
function ensureSfImportPanel() {
  if (document.getElementById('panel-sf-import')) return;
  const anchor = document.getElementById('panel-clients');
  if (!anchor || !anchor.parentElement) return;
  const panel = document.createElement('div');
  panel.id = 'panel-sf-import';
  panel.className = 'view-panel';
  panel.innerHTML = `
    <div style="max-width:1100px;margin:0 auto;padding:20px 28px">
      <div style="margin-bottom:20px">
        <div style="font-family:'DM Serif Display',serif;font-size:26px;color:var(--text)">📥 Import from Salesforce</div>
        <div style="font-size:12px;color:var(--muted);margin-top:4px">
          Drop a Salesforce CSV export to create new clients + contacts, or backfill addresses on existing clients.
          The importer auto-detects both <em>Mailing ___</em> (contacts export) and <em>Billing ___</em> (accounts-only export) column formats.
        </div>
      </div>

      <div id="sfDropZone"
           style="border:2px dashed var(--border);border-radius:12px;padding:48px 24px;text-align:center;cursor:pointer;transition:all .15s;background:var(--surface)"
           onclick="document.getElementById('sfCsvInput').click()"
           ondragover="event.preventDefault();this.style.borderColor='var(--amber)';this.style.background='var(--amber-glow)'"
           ondragleave="this.style.borderColor='var(--border)';this.style.background='var(--surface)'"
           ondrop="event.preventDefault();this.style.borderColor='var(--border)';this.style.background='var(--surface)';handleSfCsvDrop(event)">
        <div style="font-size:42px;margin-bottom:10px">📄</div>
        <div style="font-size:15px;color:var(--text);font-weight:600;margin-bottom:6px">Drop a CSV file here</div>
        <div style="font-size:12px;color:var(--muted)">…or click to browse. Expects Salesforce export columns (Account Name required).</div>
        <input id="sfCsvInput" type="file" accept=".csv,text/csv" style="display:none"
               onchange="handleSfCsvFile(this.files[0])" />
      </div>

      <div id="sfImportPreview" style="display:none;margin-top:20px">
        <div style="display:flex;align-items:flex-end;justify-content:space-between;margin-bottom:14px;gap:12px;flex-wrap:wrap">
          <div>
            <div id="sfPreviewTitle" style="font-family:'DM Serif Display',serif;font-size:20px;color:var(--text)"></div>
            <div id="sfPreviewSub"   style="font-size:12px;color:var(--muted);margin-top:3px"></div>
          </div>
          <div style="display:flex;gap:8px">
            <button class="btn" onclick="resetSfImport()"
              style="background:var(--surface2);border:1.5px solid var(--border);color:var(--text);border-radius:8px;font-size:12px;font-weight:600;padding:7px 14px;cursor:pointer;font-family:'DM Sans',sans-serif">Cancel</button>
            <button id="sfImportBtn" class="btn btn-primary" onclick="runSfImport()">Import Selected</button>
          </div>
        </div>
        <div style="background:var(--surface);border:1px solid var(--border);border-radius:12px;overflow:hidden">
          <table style="width:100%;border-collapse:collapse">
            <thead>
              <tr style="border-bottom:2px solid var(--border);background:var(--surface2)">
                <th style="padding:9px 14px;text-align:left;font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;color:var(--muted)">Status</th>
                <th style="padding:9px 14px;text-align:left;font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;color:var(--muted)">Account</th>
                <th style="padding:9px 14px;text-align:left;font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;color:var(--muted)">Contacts</th>
                <th style="padding:9px 14px;text-align:left;font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;color:var(--muted)">Location</th>
                <th style="padding:9px 14px;text-align:left;font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;color:var(--muted)">Match</th>
              </tr>
            </thead>
            <tbody id="sfPreviewBody"></tbody>
          </table>
        </div>
      </div>

      <div id="sfImportLog" style="display:none;margin-top:18px;background:var(--surface);border:1px solid var(--border);border-radius:10px;padding:14px 16px;font-family:'JetBrains Mono',monospace;font-size:12px;max-height:360px;overflow-y:auto;line-height:1.6"></div>
    </div>
  `;
  anchor.parentElement.appendChild(panel);
}

function openSfImportPanel(el) {
  ensureSfImportPanel();
  document.querySelectorAll('.nav-item').forEach(n => n.classList.remove('active'));
  if (el) el.classList.add('active');
  activeProjectId = null;
  document.getElementById('topbarName').textContent = 'Import from Salesforce';
  document.querySelectorAll('.view-panel').forEach(p => p.classList.remove('active'));
  document.getElementById('panel-sf-import').classList.add('active');
  resetSfImport();
}

function resetSfImport() {
  _sfParsed = [];
  document.getElementById('sfImportPreview').style.display = 'none';
  document.getElementById('sfImportLog').style.display = 'none';
  document.getElementById('sfDropZone').style.display = '';
  document.getElementById('sfCsvInput').value = '';
  document.getElementById('sfImportBtn').disabled = false;
  document.getElementById('sfImportBtn').textContent = 'Import Selected';
}

function handleSfCsvDrop(e) {
  const file = e.dataTransfer.files[0];
  if (file) handleSfCsvFile(file);
}

function handleSfCsvFile(file) {
  if (!file) return;
  const reader = new FileReader();
  reader.onload = e => parseSfCsv(e.target.result);
  reader.readAsText(file);
}

// Full US state name → 2-letter code (includes DC + PR). Used to normalize
// address data coming in from Salesforce exports (which may contain either
// "Massachusetts" or "MA" in the state column).
const US_STATE_MAP = {
  'alabama':'AL','alaska':'AK','arizona':'AZ','arkansas':'AR','california':'CA',
  'colorado':'CO','connecticut':'CT','delaware':'DE','florida':'FL','georgia':'GA',
  'hawaii':'HI','idaho':'ID','illinois':'IL','indiana':'IN','iowa':'IA',
  'kansas':'KS','kentucky':'KY','louisiana':'LA','maine':'ME','maryland':'MD',
  'massachusetts':'MA','michigan':'MI','minnesota':'MN','mississippi':'MS','missouri':'MO',
  'montana':'MT','nebraska':'NE','nevada':'NV','new hampshire':'NH','new jersey':'NJ',
  'new mexico':'NM','new york':'NY','north carolina':'NC','north dakota':'ND','ohio':'OH',
  'oklahoma':'OK','oregon':'OR','pennsylvania':'PA','rhode island':'RI','south carolina':'SC',
  'south dakota':'SD','tennessee':'TN','texas':'TX','utah':'UT','vermont':'VT',
  'virginia':'VA','washington':'WA','west virginia':'WV','wisconsin':'WI','wyoming':'WY',
  'district of columbia':'DC','puerto rico':'PR',
};
function normalizeState(s) {
  if (!s) return '';
  const trimmed = s.trim();
  if (!trimmed) return '';
  if (/^[A-Za-z]{2}$/.test(trimmed)) return trimmed.toUpperCase();
  return US_STATE_MAP[trimmed.toLowerCase()] || trimmed;
}

// Corporate suffixes stripped when fuzzy-matching account names. Order matters —
// longer phrases listed first so they match before shorter ones (e.g. "incorporated"
// before "inc"). Periods are optional in the regex below.
const COMPANY_SUFFIXES = [
  'incorporated', 'corporation', 'limited liability company',
  'company', 'limited', 'inc', 'corp', 'llc', 'l l c',
  'ltd', 'co', 'l p', 'lp', 'l l p', 'llp',
  'p l l c', 'pllc', 'plc', 'p c', 'pc', 'p a', 'pa',
];

// Normalize a company name for fuzzy matching: lowercase, strip punctuation,
// collapse whitespace, then strip trailing corporate suffixes (stacked OK,
// e.g. "Acme Co., LLC" → "acme").
function normalizeCompanyName(name) {
  if (!name) return '';
  let s = name.toLowerCase().trim();
  s = s.replace(/[.,'"()&/\\\-]+/g, ' ').replace(/\s+/g, ' ').trim();
  let changed = true;
  while (changed) {
    changed = false;
    for (const suf of COMPANY_SUFFIXES) {
      const re = new RegExp('(^|\\s)' + suf.replace(/ /g, '\\s+') + '$');
      if (re.test(s)) { s = s.replace(re, '').trim(); changed = true; break; }
    }
  }
  return s;
}

// Look up a Salesforce account in clientStore. Returns { client, mode } where
// mode is 'exact' (case-insensitive trimmed) or 'fuzzy' (normalized — only
// tried when _sfFuzzyMode is on). Returns null if nothing matches.
let _sfFuzzyMode = false;
function sfFindMatchMode(accountName) {
  const exact = sfFindExisting(accountName);
  if (exact) return { client: exact, mode: 'exact' };
  if (!_sfFuzzyMode) return null;
  const normed = normalizeCompanyName(accountName);
  if (!normed) return null;
  const fuzzy = clientStore.find(c => normalizeCompanyName(c.name) === normed);
  if (fuzzy) return { client: fuzzy, mode: 'fuzzy' };
  return null;
}

function parseSfCsv(text) {
  // Parse CSV respecting quoted fields with embedded newlines
  const rows = [];
  let cur = [], field = '', inQ = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') {
      if (inQ && text[i+1] === '"') { field += '"'; i++; }
      else inQ = !inQ;
    } else if (ch === ',' && !inQ) {
      cur.push(field.trim()); field = '';
    } else if ((ch === '\n' || ch === '\r') && !inQ) {
      if (ch === '\r' && text[i+1] === '\n') i++;
      if (cur.length > 0 || field) { cur.push(field.trim()); rows.push(cur); cur = []; field = ''; }
    } else {
      field += ch;
    }
  }
  if (field || cur.length) { cur.push(field.trim()); rows.push(cur); }

  if (rows.length < 2) { toast('⚠ Could not parse CSV — check file format'); return; }

  // Map headers. Accept both "Mailing ___" (contacts export) and "Billing ___"
  // (accounts-only export used for address backfill).
  const headers = rows[0].map(h => h.replace(/["\r\n]/g,'').trim().toLowerCase());
  const col     = name => headers.indexOf(name);
  const colAny  = (...names) => { for (const n of names) { const i = col(n); if (i !== -1) return i; } return -1; };
  const iAcctName  = col('account name');
  const iFirst     = col('first name');
  const iLast      = col('last name');
  const iTitle     = col('title');
  const iEmail     = col('email');
  const iPhone     = col('phone');
  const iMobile    = col('mobile');
  const iStreet    = colAny('mailing street', 'billing street');
  const iCity      = colAny('mailing city', 'billing city');
  const iState     = colAny('mailing state/province (text only)', 'mailing state/province', 'billing state/province', 'billing state');
  const iZip       = colAny('mailing zip/postal code', 'billing zip/postal code');
  const iWebsite   = col('website');

  if (iAcctName === -1) { toast('⚠ "Account Name" column not found'); return; }

  // Group contacts by account name
  const accounts = {};
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    if (r.length < 2) continue;
    const acct = (r[iAcctName]||'').trim();
    if (!acct) continue;
    if (!accounts[acct]) {
      accounts[acct] = {
        accountName: acct,
        address: iStreet > -1 ? (r[iStreet]||'').replace(/\n/g,' ').trim() : '',
        city:    iCity    > -1 ? (r[iCity]||'').trim()    : '',
        state:   iState   > -1 ? normalizeState(r[iState]||'') : '',
        zip:     iZip     > -1 ? (r[iZip]||'').trim()     : '',
        website: iWebsite > -1 ? (r[iWebsite]||'').trim() : '',
        phone:   iPhone   > -1 ? (r[iPhone]||'').trim()   : '',
        contacts: [],
      };
    }
    const firstName = iFirst > -1 ? (r[iFirst]||'').trim() : '';
    const lastName  = iLast  > -1 ? (r[iLast]||'').trim()  : '';
    const email     = iEmail > -1 ? (r[iEmail]||'').trim()  : '';
    const phone     = iPhone > -1 ? (r[iPhone]||'').trim()  : '';
    const mobile    = iMobile > -1 ? (r[iMobile]||'').trim() : '';
    const title     = iTitle > -1 ? (r[iTitle]||'').trim()  : '';
    if (firstName || lastName || email) {
      accounts[acct].contacts.push({ firstName, lastName, email, phone: phone||mobile, title });
    }
  }

  _sfParsed = Object.values(accounts).sort((a,b) => a.accountName.localeCompare(b.accountName));
  renderSfPreview();
}

function sfFindExisting(accountName) {
  const norm = s => s.trim().toLowerCase();
  return clientStore.find(c => norm(c.name) === norm(accountName));
}

function renderSfPreview() {
  // Look up each row's match result (exact first, then fuzzy if enabled).
  const matches = _sfParsed.map(a => sfFindMatchMode(a.accountName));
  const newCount      = matches.filter(m => !m).length;
  const existingCount = _sfParsed.length - newCount;
  const contactCount  = _sfParsed.reduce((s,a) => s + a.contacts.length, 0);
  const fuzzyCount    = matches.filter(m => m && m.mode === 'fuzzy').length;

  // "Backfill mode" = the CSV has zero contacts across all rows (e.g. a Salesforce
  // Accounts-only export with billing addresses). In this mode we skip unmatched
  // rows by default and only fill blank address fields on matched clients.
  const backfillMode  = contactCount === 0 && _sfParsed.length > 0;

  // Pre-compute what each matched row would actually fill, for accurate preview copy.
  const fillPlan = _sfParsed.map((a, i) => {
    const existing = matches[i]?.client;
    if (!existing) return null;
    const blanks = {};
    if (!existing.address && a.address) blanks.address = a.address;
    if (!existing.city    && a.city)    blanks.city    = a.city;
    if (!existing.state   && a.state)   blanks.state   = a.state;
    if (!existing.zip     && a.zip)     blanks.zip     = a.zip;
    return blanks;
  });
  const willFillCount = fillPlan.filter(p => p && Object.keys(p).length > 0).length;

  document.getElementById('sfDropZone').style.display = 'none';
  document.getElementById('sfImportPreview').style.display = '';

  if (backfillMode) {
    const fuzzyNote = fuzzyCount > 0 ? ` (incl. ${fuzzyCount} fuzzy)` : '';
    document.getElementById('sfPreviewTitle').textContent = `${_sfParsed.length} accounts · address backfill`;
    document.getElementById('sfPreviewSub').textContent   = `${willFillCount} will fill blanks${fuzzyNote} · ${existingCount - willFillCount} matched but nothing to fill · ${newCount} unmatched (will skip)`;
  } else {
    document.getElementById('sfPreviewTitle').textContent = `${_sfParsed.length} accounts · ${contactCount} contacts`;
    document.getElementById('sfPreviewSub').textContent   = `${existingCount} matches found · ${newCount} need review — use the Match column to link or create new`;
  }

  // Fuzzy-match toggle bar (injected above the preview table).
  let toggleBar = document.getElementById('sfFuzzyBar');
  if (!toggleBar) {
    toggleBar = document.createElement('div');
    toggleBar.id = 'sfFuzzyBar';
    toggleBar.style.cssText = 'background:var(--surface2);border:1px solid var(--border);border-radius:10px;padding:10px 14px;margin-bottom:12px;display:flex;align-items:center;gap:10px;font-size:12px';
    const previewDiv = document.getElementById('sfImportPreview');
    const table = previewDiv.querySelector('table')?.parentElement;
    if (table) previewDiv.insertBefore(toggleBar, table);
  }
  toggleBar.innerHTML = `
    <label style="display:flex;align-items:center;gap:8px;cursor:pointer;user-select:none">
      <input type="checkbox" id="sfFuzzyChk" ${_sfFuzzyMode ? 'checked' : ''}
             onchange="_sfFuzzyMode=this.checked;renderSfPreview()"
             style="accent-color:var(--amber);width:15px;height:15px;cursor:pointer" />
      <span style="font-weight:600;color:var(--text)">🔍 Fuzzy matching</span>
    </label>
    <span style="color:var(--muted);font-size:11.5px">Strips Inc./LLC/Corp/punctuation before comparing — catches "Acme Inc." ↔ "Acme, Inc"</span>
    ${_sfFuzzyMode && fuzzyCount > 0 ? `<span style="margin-left:auto;font-size:11px;color:var(--amber);font-weight:700">${fuzzyCount} new fuzzy match${fuzzyCount!==1?'es':''}</span>` : ''}
  `;

  // Build sorted client list for dropdowns
  const clientOpts = clientStore
    .slice().sort((a,b) => a.name.localeCompare(b.name))
    .map(c => `<option value="${c.id}">${c.name}</option>`).join('');

  const tbody = document.getElementById('sfPreviewBody');
  tbody.innerHTML = _sfParsed.map((a, i) => {
    const match    = matches[i];
    const existing = match?.client;
    const isFuzzy  = match?.mode === 'fuzzy';
    const location = [a.city, a.state].filter(Boolean).join(', ') || '—';
    const existingContactCount = existing ? contactStore.filter(c => c.clientId === existing.id).length : 0;

    let matchCell;
    if (existing) {
      const blanks = fillPlan[i] || {};
      const blankKeys = Object.keys(blanks);
      const matchLabel = isFuzzy ? `✓ Fuzzy match: <strong>${existing.name}</strong>` : `✓ Exact match`;
      const matchColor = isFuzzy ? 'var(--amber)' : '#2e9e62';
      if (backfillMode) {
        if (blankKeys.length > 0) {
          matchCell = `<span style="font-size:11px;color:${matchColor};font-weight:600">${matchLabel}</span>
             <div style="font-size:10px;color:var(--muted);margin-top:2px">Will fill: ${blankKeys.join(', ')}</div>`;
        } else {
          matchCell = `<span style="font-size:11px;color:${matchColor};font-weight:600">${matchLabel}</span>
             <div style="font-size:10px;color:var(--muted);margin-top:2px">Already has address data — no change</div>`;
        }
      } else {
        matchCell = `<span style="font-size:11px;color:${matchColor};font-weight:600">${matchLabel}</span>
           <div style="font-size:10px;color:var(--muted);margin-top:2px">${existingContactCount} contacts in system</div>`;
      }
    } else {
      // Unmatched — dropdown. In backfill mode, default to Skip.
      const newSel  = backfillMode ? '' : ' selected';
      const skipSel = backfillMode ? ' selected' : '';
      matchCell = `<select class="sf-match-sel" data-idx="${i}"
           style="background:var(--surface2);border:1.5px solid var(--border);border-radius:6px;font-family:'DM Sans',sans-serif;font-size:11px;padding:4px 6px;color:var(--text);outline:none;width:100%;max-width:220px;cursor:pointer"
           onchange="sfMatchChanged(${i},this)">
           <option value="__new__"${newSel}>➕ Create New Client</option>
           <option value="__skip__"${skipSel}>⊘ Skip</option>
           <optgroup label="── Match to Existing ──">${clientOpts}</optgroup>
         </select>`;
    }

    let statusBadge;
    if (existing) {
      if (backfillMode) {
        const blankKeys = Object.keys(fillPlan[i] || {});
        if (blankKeys.length > 0) {
          statusBadge = isFuzzy
            ? `<span style="font-size:10px;font-weight:700;padding:2px 8px;border-radius:10px;background:rgba(232,162,52,0.15);color:var(--amber);border:1px solid rgba(232,162,52,0.3)">🔍 Fuzzy Fill</span>`
            : `<span style="font-size:10px;font-weight:700;padding:2px 8px;border-radius:10px;background:rgba(46,158,98,0.15);color:#2e9e62;border:1px solid rgba(46,158,98,0.3)">Will Fill</span>`;
        } else {
          statusBadge = `<span style="font-size:10px;font-weight:600;padding:2px 8px;border-radius:10px;background:var(--surface2);color:var(--muted);border:1px solid var(--border)">No Change</span>`;
        }
      } else {
        statusBadge = isFuzzy
          ? `<span style="font-size:10px;font-weight:700;padding:2px 8px;border-radius:10px;background:rgba(232,162,52,0.15);color:var(--amber);border:1px solid rgba(232,162,52,0.3)">🔍 Fuzzy Match</span>`
          : `<span style="font-size:10px;font-weight:700;padding:2px 8px;border-radius:10px;background:rgba(46,158,98,0.15);color:#2e9e62;border:1px solid rgba(46,158,98,0.3)">Exact Match</span>`;
      }
    } else {
      const label = backfillMode ? 'Skip' : 'New';
      const style = backfillMode
        ? 'font-size:10px;font-weight:600;padding:2px 8px;border-radius:10px;background:var(--surface2);color:var(--muted);border:1px solid var(--border)'
        : 'font-size:10px;font-weight:600;padding:2px 8px;border-radius:10px;background:rgba(232,162,52,0.15);color:var(--amber);border:1px solid rgba(232,162,52,0.3)';
      statusBadge = `<span style="${style}" id="sf-badge-${i}">${label}</span>`;
    }

    return `<tr style="border-bottom:1px solid var(--border)" id="sf-row-${i}" onmouseover="this.style.background='var(--surface2)'" onmouseout="this.style.background=''">
      <td style="padding:9px 14px">${statusBadge}</td>
      <td style="padding:9px 14px;font-size:13px;font-weight:500;color:var(--text)">${a.accountName}</td>
      <td style="padding:9px 14px;font-size:12px;color:var(--muted);font-family:'JetBrains Mono',monospace">${a.contacts.length} contact${a.contacts.length!==1?'s':''}</td>
      <td style="padding:9px 14px;font-size:12px;color:var(--muted)">${location}</td>
      <td style="padding:9px 14px">${matchCell}</td>
    </tr>`;
  }).join('');
}

function sfMatchChanged(idx, sel) {
  const val = sel.value;
  const badge = document.getElementById('sf-badge-'+idx);
  if (!badge) return;
  if (val === '__new__')  { badge.textContent = 'New';  badge.style.cssText = 'font-size:10px;font-weight:600;padding:2px 8px;border-radius:10px;background:rgba(232,162,52,0.15);color:var(--amber);border:1px solid rgba(232,162,52,0.3)'; }
  else if (val === '__skip__') { badge.textContent = 'Skip'; badge.style.cssText = 'font-size:10px;font-weight:600;padding:2px 8px;border-radius:10px;background:var(--surface2);color:var(--muted);border:1px solid var(--border)'; }
  else { const c = clientStore.find(x => x.id === val); badge.textContent = 'Contacts → ' + (c ? c.name : ''); badge.style.cssText = 'font-size:10px;font-weight:600;padding:2px 8px;border-radius:10px;background:rgba(58,127,212,0.15);color:var(--blue);border:1px solid rgba(58,127,212,0.3)'; }
}

function sfToggleAll(checked) {
  document.querySelectorAll('.sf-row-chk').forEach(chk => chk.checked = checked);
}

async function runSfImport() {
  const logEl = document.getElementById('sfImportLog');
  logEl.style.display = ''; logEl.innerHTML = '';
  const btn = document.getElementById('sfImportBtn');
  btn.disabled = true; btn.textContent = '⏳ Importing…';

  let clientsAdded = 0, contactsAdded = 0, skipped = 0, errors = 0, addressesFilled = 0;

  for (let i = 0; i < _sfParsed.length; i++) {
    const a = _sfParsed[i];
    const match = sfFindMatchMode(a.accountName);
    const existing = match?.client;
    const isFuzzy  = match?.mode === 'fuzzy';

    // Determine mode: exact or fuzzy match → contacts_only, dropdown selection otherwise
    let mode, clientId;
    if (existing) {
      mode = 'contacts_only';
      clientId = existing.id;
    } else {
      const sel = document.querySelector(`.sf-match-sel[data-idx="${i}"]`);
      const val = sel ? sel.value : '__new__';
      if (val === '__skip__') { skipped++; logEl.innerHTML += `<div style="color:var(--muted)">⊘ Skipped: ${a.accountName}</div>`; continue; }
      else if (val === '__new__') { mode = 'full'; }
      else { mode = 'contacts_only'; clientId = val; }
    }

    try {
      if (mode === 'full') {
        const payload = { name: a.accountName, address: a.address||null, city: a.city||null, state: a.state||null, zip: a.zip||null, website: a.website||null, phone: a.phone||null };
        if (sb) {
          const { data, error } = await sb.from('clients').insert(payload).select().single();
          if (error) throw error;
          clientId = data.id;
          clientStore.push({ id: data.id, name: a.accountName, address: a.address||'', city: a.city||'', state: a.state||'', zip: a.zip||'', website: a.website||'', phone: a.phone||'', notes: '' });
        } else {
          clientId = 'local-' + Date.now() + Math.random();
          clientStore.push({ id: clientId, name: a.accountName, address: a.address||'', city: a.city||'', state: a.state||'', zip: a.zip||'', website: a.website||'', phone: a.phone||'', notes: '' });
        }
        clientsAdded++;
        logEl.innerHTML += `<div style="color:var(--green)">✓ Created: ${a.accountName} (${a.contacts.length} contacts)</div>`;
      } else {
        // contacts_only — matched to an existing client. Backfill address fields
        // that are currently blank on the existing record (never overwrites).
        const matched = clientStore.find(c => c.id === clientId);
        if (matched) {
          const addrUpdate = {};
          if (!matched.address && a.address) addrUpdate.address = a.address;
          if (!matched.city    && a.city)    addrUpdate.city    = a.city;
          if (!matched.state   && a.state)   addrUpdate.state   = a.state;
          if (!matched.zip     && a.zip)     addrUpdate.zip     = a.zip;
          const filledKeys = Object.keys(addrUpdate);
          if (filledKeys.length > 0) {
            if (sb) await dbUpdate('clients', clientId, addrUpdate);
            Object.assign(matched, addrUpdate);
            addressesFilled++;
            const prefix = isFuzzy ? '🔍 Fuzzy backfill' : '✓ Address backfilled';
            logEl.innerHTML += `<div style="color:${isFuzzy ? 'var(--amber)' : 'var(--green)'}">${prefix}: ${a.accountName} → ${matched.name} (${filledKeys.join(', ')})</div>`;
          } else if (a.contacts.length > 0) {
            logEl.innerHTML += `<div style="color:var(--blue)">→ Contacts only: ${a.accountName} → ${matched.name}</div>`;
          } else {
            logEl.innerHTML += `<div style="color:var(--muted)">— No change: ${a.accountName} (address already filled)</div>`;
          }
        }
      }

      for (const ct of a.contacts) {
        if (!ct.firstName && !ct.lastName) continue;
        const ctPayload = { client_id: clientId, first_name: ct.firstName, last_name: ct.lastName, email: ct.email||null, phone: ct.phone||null, title: ct.title||null };
        if (sb) {
          const { data: ctData } = await sb.from('contacts').insert(ctPayload).select().single();
          if (ctData) contactStore.push({ id: ctData.id, clientId, firstName: ct.firstName, lastName: ct.lastName, email: ct.email||'', phone: ct.phone||'', title: ct.title||'' });
        } else {
          contactStore.push({ id: 'local-ct-'+Date.now()+Math.random(), clientId, firstName: ct.firstName, lastName: ct.lastName, email: ct.email||'', phone: ct.phone||'', title: ct.title||'' });
        }
        contactsAdded++;
      }
    } catch(e) {
      errors++;
      logEl.innerHTML += `<div style="color:var(--red)">✗ ${a.accountName}: ${e.message}</div>`;
    }
    logEl.scrollTop = logEl.scrollHeight;
  }

  const tallyParts = [];
  if (clientsAdded)    tallyParts.push(`${clientsAdded} clients created`);
  if (contactsAdded)   tallyParts.push(`${contactsAdded} contacts imported`);
  if (addressesFilled) tallyParts.push(`${addressesFilled} addresses backfilled`);
  if (skipped)         tallyParts.push(`${skipped} skipped`);
  if (errors)          tallyParts.push(`${errors} errors`);
  logEl.innerHTML += `<div style="margin-top:8px;color:var(--amber);font-weight:700">Done — ${tallyParts.join(' · ') || 'no changes'}.</div>`;
  btn.textContent = '✓ Import Complete';

  // Refresh the clients panel so the new city/state shows up on cards immediately
  renderClientsPanel('');

  const toastParts = [];
  if (clientsAdded)    toastParts.push(`${clientsAdded} clients`);
  if (contactsAdded)   toastParts.push(`${contactsAdded} contacts`);
  if (addressesFilled) toastParts.push(`${addressesFilled} addresses`);
  toast(`✅ ${toastParts.join(' · ') || 'done'}`);
}

