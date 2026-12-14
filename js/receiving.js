// ===== RECEIVING — multi-item receipts =====
// One delivery / drop-off = one receipt (table `receipts`, migration
// 2026-12-01_receipts.sql). Each item is still its own test_articles row
// (receipt_id), so items ship back separately, sit on packing lists one by one
// and keep per-item GFE tracking.
//
// Where it opens:
//   * Project → Shipping tab → "+ Log Article": job + client come from the project.
//   * Shipping & Receiving → "+ Log Article": only with the capability
//     log_articles_shipping (Scott). For drop-offs before the job exists —
//     client only; the job is set later with Edit receipt.
//   * An item's Edit window → "Edit receipt" (or "Add items" on an older,
//     single-item record, which makes it a receipt).
//
// The receipt's job, client and inbound details are copied down onto every item
// (the existing received_* columns), so the log, reports and other screens read
// them as before. When a receipt first gets a job, the items' packing lists pick
// it up too (packing.js plFillJobForArticles).
//
// Design: claude/shipping-receiving-redesign.md (signed off Dec 1, 2026).

let _rc = null;   // { receiptId, legacyId, lockedProjId, origProjId, lines:[{id, desc, status}] }

function rcEsc(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
function rcFmt(d) {
  return d ? new Date(d + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '';
}
function rcMe() { return (typeof currentEmployee !== 'undefined' && currentEmployee && currentEmployee.name) || null; }
function rcToday() { const d = new Date(); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().split('T')[0]; }
function rcProj(id) { return id ? projects.find(p => p.id === id) : null; }

// ---------- open ----------
// opts: { projId }            new receipt from a project (job locked)
//       {}                    new receipt from Shipping & Receiving (no job yet allowed)
//       { receiptId }         edit a receipt
//       { articleId }         older single-item record → becomes a receipt
async function openReceiptModal(opts) {
  opts = opts || {};
  let hdr = null, lines = [];
  if (opts.receiptId) {
    const { data, error } = await sb.from('receipts').select('*').eq('id', opts.receiptId).maybeSingle();
    if (error || !data) { toast('⚠ Could not load the receipt' + (error ? ': ' + error.message : '')); return; }
    hdr = data;
    lines = articleStore.filter(a => a.receiptId === opts.receiptId);
  } else if (opts.articleId) {
    const a = articleStore.find(x => x._id === opts.articleId);
    if (!a) return;
    if (a.receiptId) return openReceiptModal({ receiptId: a.receiptId });
    hdr = { project_id: a.projId, client_id: a.clientId, client_name: a.clientName, received_date: a.receivedDate,
            received_by: a.receivedBy, received_carrier: a.receivedCarrier, received_notes: a.receivedNotes };
    lines = [a];
  }
  if (!hdr && !opts.projId && !(typeof can === 'function' && can('log_articles_shipping'))) {
    toast('Log articles from the project\'s Shipping tab'); return;
  }
  const editing = !!hdr;
  if (!hdr) {
    const info = opts.projId ? (projectInfo[opts.projId] || {}) : {};
    const cli = info.clientId ? clientStore.find(c => c.id === info.clientId) : null;
    hdr = { project_id: opts.projId || null, client_id: info.clientId || null, client_name: cli ? cli.name : (info.client || ''),
            received_date: rcToday(), received_by: rcMe(), received_carrier: '', received_notes: '' };
  }
  _rc = {
    receiptId: opts.receiptId || null,
    legacyId: opts.articleId || null,
    lockedProjId: !editing && opts.projId ? opts.projId : null,
    origProjId: hdr.project_id || null,
    lines: lines.length ? lines.map(a => ({ id: a._id, desc: a.desc, status: a.status || 'in_house', owner: a.owner || 'client' }))
                        : [{ id: null, desc: '', status: 'in_house', owner: 'client' }],
    pending: [],     // files picked before the receipt exists; uploaded to the receipt on Save
  };
  if (typeof closeArticleModal === 'function') closeArticleModal();
  rcRender(hdr, editing);
}

function rcEnsureModal() {
  let m = document.getElementById('rcModal');
  if (m) return m;
  m = document.createElement('div');
  m.className = 'modal-backdrop'; m.id = 'rcModal';
  m.onclick = e => { if (e.target === m) closeReceiptModal(); };
  m.innerHTML = `<div class="modal" style="width:620px">
    <div class="modal-header"><div class="modal-title" id="rcTitle">Receive Test Articles</div>
      <button class="modal-close" onclick="closeReceiptModal()">&#x2715;</button></div>
    <div class="modal-body" id="rcBody"></div>
    <div class="modal-footer" id="rcFooter"></div></div>`;
  document.body.appendChild(m);
  return m;
}
function closeReceiptModal() { document.getElementById('rcModal')?.classList.remove('open'); _rc = null; }

function rcRender(h, editing) {
  const m = rcEnsureModal();
  const lockedProj = rcProj(_rc.lockedProjId);
  const openProjects = projects.filter(p => (projectInfo[p.id] || {}).status !== 'closed' || p.id === h.project_id)
    .sort((a, b) => a.name.localeCompare(b.name));
  const carriers = typeof plCarrierOptions === 'function' ? plCarrierOptions()
    : ['UPS', 'FedEx', 'USPS', 'Customer Delivered', 'Customer Pickup', 'Hand Delivered'];
  const canPl = typeof plFromArticle === 'function' && typeof can === 'function' && can('create_packing_lists');
  const label = (t, extra) => `<label class="field-label">${t}${extra || ''}</label>`;

  document.getElementById('rcTitle').textContent = editing ? 'Edit Receipt' : 'Receive Test Articles';
  document.getElementById('rcBody').innerHTML = `
    ${lockedProj
      ? `<div class="field">${label('Job')}<div class="f-input" style="background:transparent;border-style:dashed">${rcEsc((lockedProj.emoji || '') + ' ' + lockedProj.name)}</div></div>`
      : `<div class="field">${label('Job', ' <span style="font-weight:400;text-transform:none;letter-spacing:0;color:var(--muted)">· leave blank if the job isn\'t opened yet</span>')}
          <select class="f-input" id="rcProj" style="cursor:pointer" onchange="rcProjChanged()">
            <option value="">— No job yet —</option>
            ${openProjects.map(p => `<option value="${p.id}" ${p.id === h.project_id ? 'selected' : ''}>${rcEsc((p.emoji || '') + ' ' + p.name)}${(projectInfo[p.id] || {}).status === 'closed' ? ' (closed)' : ''}</option>`).join('')}
          </select></div>`}
    <div class="field">${label('Client')}
      <div style="position:relative">
        <input class="f-input" id="rcClientSearch" type="text" placeholder="Search clients…" autocomplete="off"
          value="${rcEsc(h.client_name || '')}" oninput="rcClientFilter(this.value)"
          onblur="setTimeout(()=>{const d=document.getElementById('rcClientDrop');if(d)d.style.display='none'},200)" />
        <input type="hidden" id="rcClientId" value="${rcEsc(h.client_id || '')}" />
        <div id="rcClientDrop" style="display:none;position:absolute;top:100%;left:0;right:0;background:var(--surface2);border:1.5px solid var(--border);border-radius:8px;z-index:100;max-height:180px;overflow-y:auto;margin-top:2px;box-shadow:0 4px 16px rgba(0,0,0,0.3)"></div>
      </div></div>

    <div class="modal-div" style="margin:16px 0"></div>
    <div style="font-size:11px;font-weight:700;letter-spacing:1px;text-transform:uppercase;color:var(--muted);margin-bottom:12px">Inbound
      <span style="font-weight:400;letter-spacing:0;text-transform:none">${h.received_by ? '· received by ' + rcEsc(h.received_by) : ''}</span></div>
    <div class="field-row">
      <div class="field">${label('Date Received')}<input class="f-input" id="rcDate" type="date" style="color-scheme:dark" value="${rcEsc(h.received_date || '')}" /></div>
      <div class="field">${label('Carrier')}<input class="f-input" id="rcCarrier" list="rcCarrierList" placeholder="Pick or type…" autocomplete="off" value="${rcEsc(h.received_carrier || '')}" />
        <datalist id="rcCarrierList">${carriers.map(c => `<option value="${rcEsc(c)}">`).join('')}</datalist></div>
    </div>
    <div class="field">${label('Notes')}<input class="f-input" id="rcNotes" type="text" placeholder="Optional inbound notes…" autocomplete="off" value="${rcEsc(h.received_notes || '')}" /></div>

    <div class="modal-div" style="margin:16px 0"></div>
    <div style="font-size:11px;font-weight:700;letter-spacing:1px;text-transform:uppercase;color:var(--muted);margin-bottom:10px">Items <span style="font-weight:400;letter-spacing:0;text-transform:none">· one line per piece, so each can ship back on its own · tick <strong>Ours</strong> for NU Labs property (our stand, fixtures)</span></div>
    <div id="rcLines"></div>
    <button class="btn btn-ghost" style="margin-top:6px;border:1.5px dashed var(--border)" onclick="rcAddLine()">+ Add item</button>

    <div class="modal-div" style="margin:16px 0"></div>
    <div style="font-size:11px;font-weight:700;letter-spacing:1px;text-transform:uppercase;color:var(--muted);margin-bottom:10px">Delivery paperwork <span style="font-weight:400;letter-spacing:0;text-transform:none">· bill of lading, packing slip — attach once for every item above</span></div>
    ${_rc.receiptId
      ? '<div id="rcAttachments"></div>'
      : `<label class="att-add"><input type="file" multiple accept="application/pdf,image/*" onchange="rcQueueFiles(this)" />&#x1F4CE; Attach file <span class="att-hint">PDF or photo · up to 25 MB · saved with the receipt</span></label><div id="rcQueued" style="margin-top:8px"></div>`}

    ${!editing && canPl ? `<label style="display:flex;align-items:flex-start;gap:8px;margin-top:16px;padding:9px 12px;border:1.5px dashed var(--border);border-radius:8px;font-size:12.5px;color:var(--text);cursor:pointer;background:var(--surface2)">
      <input type="checkbox" id="rcNoPl" style="accent-color:var(--amber);margin-top:2px;cursor:pointer" />
      <span><strong>No packing list came with it</strong> — create an incoming packing list when I save
        <span style="display:block;font-size:11px;color:var(--muted);margin-top:2px">For customer property staying more than a day. Every item above goes on it; print it for signatures.</span></span>
    </label>` : ''}`;
  document.getElementById('rcFooter').innerHTML = `
    <button class="btn btn-ghost" onclick="closeReceiptModal()">Cancel</button>
    <button class="btn btn-primary" id="rcSaveBtn" onclick="saveReceipt()">Save</button>`;
  rcRenderLines();
  m.classList.add('open');
  if (_rc.receiptId && typeof attMount === 'function') attMount('receipt', _rc.receiptId, 'rcAttachments', { canAdd: true });
  setTimeout(() => { const i = document.querySelector('#rcLines .rc-desc'); if (i && !i.value) i.focus(); }, 80);
}

function rcRenderLines() {
  const el = document.getElementById('rcLines');
  if (!el) return;
  const stored = id => articleStore.find(a => a._id === id);
  el.innerHTML = _rc.lines.map((l, i) => {
    const st = l.id ? stored(l.id) : null;
    const shipped = !!(st && !artIsHere(st));   // shipped or retained — closed
    return `<div style="display:flex;gap:8px;align-items:center;margin-bottom:8px">
      <span style="width:18px;text-align:right;font-size:11px;color:var(--muted)">${i + 1}</span>
      <input class="f-input rc-desc" type="text" placeholder="e.g. Valve Assembly, Unit ${i + 1}" autocomplete="off" style="flex:1"
        value="${rcEsc(l.desc)}" oninput="_rc.lines[${i}].desc=this.value" />
      ${shipped
        ? `<span style="width:130px;font-size:12px;color:var(--muted)">${st.status === 'retained' ? '&#x1F3F7; Retained' : '&#x1F69A; Shipped'}</span>`
        : `<select class="f-input" style="width:130px;cursor:pointer" onchange="_rc.lines[${i}].status=this.value">
            <option value="in_house" ${l.status === 'in_house' ? 'selected' : ''}>&#x1F4E6; In House</option>
            <option value="in_storage" ${l.status === 'in_storage' ? 'selected' : ''}>&#x1F5C3; In Storage</option>
          </select>`}
      <label title="NU Labs property — ours, travels with the job but stays here (e.g. our test stand)" style="display:flex;align-items:center;gap:4px;font-size:11.5px;color:var(--muted);white-space:nowrap;cursor:pointer">
        <input type="checkbox" style="accent-color:var(--amber);cursor:pointer" ${l.owner === 'nu_labs' ? 'checked' : ''} ${shipped ? 'disabled' : ''}
          onchange="_rc.lines[${i}].owner=this.checked?'nu_labs':'client'" />Ours</label>
      ${l.id
        ? `<button class="client-action-btn" title="Open this item (outbound, attachments, packing lists)" onclick="rcOpenItem('${l.id}')">&#x270E;</button>`
        : `<button class="client-action-btn" title="Remove line" onclick="rcRemoveLine(${i})" ${_rc.lines.length < 2 ? 'disabled' : ''}>&#x2715;</button>`}
    </div>`;
  }).join('');
}
function rcAddLine() {
  _rc.lines.push({ id: null, desc: '', status: 'in_house', owner: 'client' });
  rcRenderLines();
  const all = document.querySelectorAll('#rcLines .rc-desc'); all[all.length - 1]?.focus();
}
function rcRemoveLine(i) {
  if (_rc.lines[i]?.id || _rc.lines.length < 2) return;
  _rc.lines.splice(i, 1);
  rcRenderLines();
}
function rcOpenItem(id) {
  const a = articleStore.find(x => x._id === id);
  closeReceiptModal();
  if (a) openArticleModal(a._id, a.projId);
}

// Picking a job fills the client when it's still blank.
function rcProjChanged() {
  const id = document.getElementById('rcProj')?.value;
  const cs = document.getElementById('rcClientSearch'), ci = document.getElementById('rcClientId');
  if (!id || !cs || cs.value.trim()) return;
  const info = projectInfo[id] || {};
  const cli = info.clientId ? clientStore.find(c => c.id === info.clientId) : null;
  cs.value = cli ? cli.name : (info.client || '');
  ci.value = info.clientId || '';
}
function rcClientFilter(q) {
  const drop = document.getElementById('rcClientDrop');
  document.getElementById('rcClientId').value = '';     // typed text no longer matches a picked client
  if (!drop) return;
  const matches = clientStore.filter(c => !q || c.name.toLowerCase().includes(q.toLowerCase())).slice(0, 8);
  if (!matches.length) { drop.style.display = 'none'; return; }
  drop.innerHTML = matches.map(c => `<div style="padding:8px 12px;cursor:pointer;font-size:13px;color:var(--text);border-bottom:1px solid var(--border)"
    onmousedown="rcPickClient('${c.id}')" onmouseover="this.style.background='var(--surface2)'" onmouseout="this.style.background=''">${rcEsc(c.name)}</div>`).join('');
  drop.style.display = '';
}
function rcPickClient(id) {
  const c = clientStore.find(x => x.id === id);
  document.getElementById('rcClientId').value = id;
  document.getElementById('rcClientSearch').value = c ? c.name : '';
  document.getElementById('rcClientDrop').style.display = 'none';
}

// ---------- delivery paperwork picked before the receipt is saved ----------
function rcQueueFiles(input) {
  const max = typeof ATT_MAX_BYTES !== 'undefined' ? ATT_MAX_BYTES : 25 * 1024 * 1024;
  const ok = [];
  [...(input.files || [])].forEach(f => {
    const t = (f.type || '').toLowerCase();
    if (f.size > max) { toast('⚠ ' + f.name + ' is over 25 MB — skipped'); return; }
    if (t && t !== 'application/pdf' && !t.startsWith('image/')) { toast('⚠ ' + f.name + ': only PDFs and images'); return; }
    ok.push(f);
  });
  input.value = '';
  if (_rc && ok.length) { _rc.pending.push(...ok); rcRenderQueued(); }
}
function rcRenderQueued() {
  const el = document.getElementById('rcQueued');
  if (!el || !_rc) return;
  el.innerHTML = _rc.pending.map((f, i) => `<div class="att-row" style="margin-bottom:4px">
    <span class="att-ico">${(f.type || '').toLowerCase() === 'application/pdf' ? '&#x1F4C4;' : '&#x1F5BC;'}</span>
    <span class="att-name" style="cursor:default">${rcEsc(f.name)}</span>
    <span class="att-meta">waiting to save</span>
    <button type="button" class="att-del" title="Remove" onclick="rcUnqueue(${i})">&#x2715;</button></div>`).join('');
}
function rcUnqueue(i) { if (_rc) { _rc.pending.splice(i, 1); rcRenderQueued(); } }

// Upload queued files to the receipt through the normal attachments box code.
async function rcUploadPending(receiptId, files) {
  if (!files.length || typeof attMount !== 'function' || typeof attUploadFiles !== 'function') return;
  const host = document.createElement('div');
  host.id = 'rcAttTmp' + Date.now(); host.style.display = 'none';
  document.body.appendChild(host);
  try { await attMount('receipt', receiptId, host.id, { canAdd: true }); await attUploadFiles(files, host.id); }
  finally { host.remove(); }
}

// ---------- save ----------
async function saveReceipt() {
  if (!_rc) return;
  const btn = document.getElementById('rcSaveBtn');
  const projId = _rc.lockedProjId || document.getElementById('rcProj')?.value || null;
  const clientId = document.getElementById('rcClientId').value || null;
  const typedClient = document.getElementById('rcClientSearch').value.trim();
  const cli = clientId ? clientStore.find(c => c.id === clientId) : null;
  const lines = _rc.lines.map(l => ({ ...l, desc: (l.desc || '').trim() }));
  const keep = lines.filter(l => l.id || l.desc);
  if (!keep.length || keep.some(l => !l.desc)) { toast('⚠ Every item needs a description'); return; }
  if (!projId && !clientId && !typedClient) { toast('⚠ Pick a job or a client'); return; }

  const hdr = {
    project_id: projId,
    client_id: clientId,
    client_name: cli ? cli.name : (typedClient || null),
    received_date: document.getElementById('rcDate').value || null,
    received_carrier: document.getElementById('rcCarrier').value.trim() || null,
    received_notes: document.getElementById('rcNotes').value.trim() || null,
  };
  const wantPl = !!document.getElementById('rcNoPl')?.checked;
  if (btn) btn.disabled = true;
  try {
    // 1. receipt row
    let receiptId = _rc.receiptId, receivedBy;
    if (receiptId) {
      const { data, error } = await sb.from('receipts').update(hdr).eq('id', receiptId).select().single();
      if (error) throw error;
      receivedBy = data.received_by;
    } else {
      // A new receipt — or an older single-item record keeping its original receiver.
      const legacy = _rc.legacyId ? articleStore.find(a => a._id === _rc.legacyId) : null;
      receivedBy = legacy ? (legacy.receivedBy || null) : rcMe();
      const { data, error } = await sb.from('receipts').insert({ ...hdr, received_by: receivedBy }).select().single();
      if (error) throw error;
      receiptId = data.id;
    }
    const down = { ...hdr, received_by: receivedBy, receipt_id: receiptId };   // copied onto every item

    // 2. existing items: receipt fields + their own description/status (shipped items keep their status)
    const existing = keep.filter(l => l.id);
    for (const l of existing) {
      const a = articleStore.find(x => x._id === l.id);
      const upd = { ...down, description: l.desc };
      if (a && artIsHere(a)) { upd.status = l.status; upd.owner = l.owner === 'nu_labs' ? 'nu_labs' : 'client'; }
      const { error } = await sb.from('test_articles').update(upd).eq('id', l.id);
      if (error) throw error;
      const i = articleStore.findIndex(x => x._id === l.id);
      if (i > -1) {
        const o = articleStore[i];
        articleStore[i] = { ...o, projId: down.project_id, receiptId, clientId: down.client_id, clientName: down.client_name || '',
          receivedDate: down.received_date || '', receivedBy: down.received_by || '', receivedCarrier: down.received_carrier || '',
          receivedNotes: down.received_notes || '', desc: l.desc, status: upd.status || o.status, owner: upd.owner || o.owner };
      }
    }

    // 3. new items
    const fresh = keep.filter(l => !l.id);
    let newIds = [];
    if (fresh.length) {
      const rows = fresh.map(l => ({ ...down, description: l.desc, status: l.status, owner: l.owner === 'nu_labs' ? 'nu_labs' : 'client', shipped_date: null, carrier: null, notes: null }));
      const { data, error } = await sb.from('test_articles').insert(rows).select();
      if (error) throw error;
      const projLabel = rcProj(projId)?.name || down.client_name || 'Receipt';
      (data || []).forEach(r => {
        articleStore.push(mapArticle(r)); newIds.push(r.id);
        if (typeof logActivity === 'function') logActivity('shipping', r.id, projLabel,
          `📥 Received: ${r.description}${receivedBy ? ' — received by ' + receivedBy : ''}`);
      });
    }

    // 4. job set for the first time → the items' packing lists pick it up
    if (projId && !_rc.origProjId && existing.length && typeof plFillJobForArticles === 'function') {
      await plFillJobForArticles(existing.map(l => l.id), projId);
    }

    const allIds = [...existing.map(l => l.id), ...newIds];
    // Bill of lading etc.: ONE copy on the receipt, seen by every item on it.
    if (_rc && _rc.pending.length) {
      try { await rcUploadPending(receiptId, _rc.pending); }
      catch (e) { console.error('[receiving] paperwork upload', e); toast('⚠ Receipt saved, but the paperwork did not upload — attach it from the receipt'); }
    }
    closeReceiptModal();
    toast(existing.length ? '✓ Receipt saved' : `📦 ${newIds.length} item${newIds.length !== 1 ? 's' : ''} logged`);
    rcRefresh(projId);

    // 5. no paperwork → incoming packing list with every item on it
    if (wantPl && newIds.length && typeof plFromArticle === 'function') {
      plFromArticle(newIds[0], 'incoming', { date: down.received_date, via: down.received_carrier }, allIds);
    }
  } catch (e) {
    console.error('[receiving] save', e);
    toast('⚠ Save error: ' + (e.message || e));
    if (btn) btn.disabled = false;
  }
}

function rcRefresh(projId) {
  if (document.getElementById('panel-shipping')?.classList.contains('active') && typeof renderShippingGlobal === 'function') renderShippingGlobal();
  const pid = (typeof activeProjectId !== 'undefined' && activeProjectId) || projId;
  if (pid && document.getElementById('shippingProjWrap') && typeof renderShippingProjTab === 'function') renderShippingProjTab(pid);
  if (pid && typeof renderInfoSheet === 'function') renderInfoSheet(pid);
}

// ---------- the item's Edit window (clients.js openArticleModal) ----------
// Summary of the receipt the item came in on, with Edit receipt / Add items.
function rcArticleSummary(a) {
  const box = 'margin-bottom:14px;padding:10px 12px;border:1.5px solid var(--border);border-radius:8px;background:var(--surface2);font-size:12.5px;color:var(--text)';
  const link = 'color:var(--amber);cursor:pointer;font-weight:600;white-space:nowrap';
  if (!a.receiptId) {
    return `<div style="${box};display:flex;justify-content:space-between;gap:10px;align-items:center">
      <span style="color:var(--muted)">Received on its own.</span>
      <a style="${link}" onclick="openReceiptModal({articleId:'${a._id}'})">+ Add items from the same delivery</a></div>`;
  }
  const n = articleStore.filter(x => x.receiptId === a.receiptId).length;
  const proj = rcProj(a.projId);
  return `<div style="${box}">
    <div style="display:flex;justify-content:space-between;gap:10px;align-items:center;margin-bottom:4px">
      <strong>Receipt · ${n} item${n !== 1 ? 's' : ''}</strong>
      <a style="${link}" onclick="openReceiptModal({receiptId:'${a.receiptId}'})">&#x270E; Edit receipt</a></div>
    <div style="color:var(--muted);line-height:1.6">
      Job: ${proj ? rcEsc((proj.emoji || '') + ' ' + proj.name) : '<em>not set yet</em>'} · Client: ${rcEsc(a.clientName || '—')}<br>
      Received ${rcFmt(a.receivedDate) || '—'}${a.receivedBy ? ' by ' + rcEsc(a.receivedBy) : ''}${a.receivedCarrier ? ' via ' + rcEsc(a.receivedCarrier) : ''}${a.receivedNotes ? ' · ' + rcEsc(a.receivedNotes) : ''}
    </div>
    <div style="margin-top:10px;padding-top:9px;border-top:1px solid var(--border)">
      <div style="font-size:10.5px;font-weight:700;letter-spacing:.8px;text-transform:uppercase;color:var(--muted);margin-bottom:6px">Delivery paperwork <span style="font-weight:400;letter-spacing:0;text-transform:none">· ${n > 1 ? 'shared by all ' + n + ' items' : 'bill of lading, packing slip'}</span></div>
      <div id="rcItemAtt"></div>
    </div></div>`;
}

document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && document.getElementById('rcModal')?.classList.contains('open')) closeReceiptModal();
});

window.openReceiptModal = openReceiptModal;
window.closeReceiptModal = closeReceiptModal;
window.saveReceipt = saveReceipt;
window.rcArticleSummary = rcArticleSummary;
window.rcQueueFiles = rcQueueFiles;
window.rcUnqueue = rcUnqueue;
