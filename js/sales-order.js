// ============================================================================
// sales-order.js — TEMPORARY. Prints a job as a Peachtree-style Sales Order.
// (Dec 29, 2026)
//
// Peachtree is going away and the job is now the sales order. Linda still wants a
// page per job for the Control folder: task name, amount, PO # and Quote # (her
// note, Dec 29). Same look as the Peachtree form. It reads the job and prints; it
// saves nothing and has no table, SQL, CSS or permission of its own.
//
// TO REMOVE: delete this file and the two lines marked "sales-order.js":
//   index.html              the <script> tag
//   js/project-detail.js    the button in renderProjStickyHeader
//
// Number = job number. Date = the day the job was created, so a reprint matches.
// Shown to people with Create & Send Invoices.
// ============================================================================

function soEsc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function soNum(n) { return (Number(n) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
function soCan() { return typeof can === 'function' && can('create_invoices'); }

function soButton(projId) {
  return soCan() ? `<button class="info-edit-btn" onclick="soPrint('${projId}')" title="Print this job as a sales order">&#x1F5A8; Sales Order</button>` : '';
}

function soHtml(projId) {
  const proj = projects.find(p => p.id === projId) || {};
  const info = projectInfo[projId] || {};
  const client = (info.clientId && clientStore.find(c => c.id === info.clientId)) || {};
  const tasks = taskStore.filter(t => t.proj === projId && t.status !== 'cancelled')
    .sort((a, b) => (a.taskNum || 0) - (b.taskNum || 0));
  const jobPo = (info.po || '').trim();
  const price = t => t.revenueType === 'nocharge' ? 0 : (t.fixedPrice || 0);
  const total = soNum(tasks.reduce((s, t) => s + price(t), 0));
  const date = proj.createdAt ? new Date(proj.createdAt + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '';
  const cityLine = [client.city, client.state].filter(Boolean).join(', ') + (client.zip ? '  ' + client.zip : '');
  const addr = [client.name || info.client, client.address, cityLine].filter(x => x && x.trim()).map(soEsc).join('<br>').replace(/\n/g, '<br>');
  // A task's own PO / quote wins; otherwise the job's
  const rows = tasks.map(t => `<tr><td>${soEsc(t.name)}</td><td class="c">${soEsc((t.poNumber || '').trim() || jobPo)}</td>
      <td class="c">${soEsc((t.quoteNum || '').trim() || info.quoteNumber)}</td><td class="n">${soNum(price(t))}</td></tr>`).join('');

  return `<!doctype html><html><head><meta charset="utf-8"><title>Sales Order ${soEsc(proj.name)}</title><style>
    /* The margin is part of the page (.pg: side padding, plus top and bottom rows that repeat
       on every sheet), so Chrome's Margins setting can't take it away. */
    @page{size:letter;margin:0}
    .pg>tbody>tr>td{padding:0 0.45in}.pg>thead td,.pg>tfoot td{height:0.45in;padding:0}
    *{box-sizing:border-box;-webkit-print-color-adjust:exact;print-color-adjust:exact}
    body{font-family:Arial,Helvetica,sans-serif;color:#111;margin:0;font-size:12px}
    table{width:100%;border-collapse:collapse}
    .top{display:flex;justify-content:space-between;align-items:flex-start;line-height:1.35}
    .co b{font-size:17px}.co .ph{margin-top:28px}
    .big{font-size:36px;font-weight:900;color:#888;line-height:1;letter-spacing:.5px}
    .meta{width:auto;margin-top:3px}.meta td{padding:1px 14px 1px 0}
    .boxes{margin:26px 0 12px}
    .box{width:45%;border:1px solid #333}.box .h{background:#ccc;border-bottom:1px solid #333;padding:3px 8px;font-weight:700}
    .box .b{padding:6px 8px;height:84px;line-height:1.35}
    .hdr{table-layout:fixed}.hdr th,.hdr td{border:1px solid #333;padding:3px 6px;text-align:center;height:20px}.hdr th,.lines th{background:#ccc}
    .lines{margin-top:10px}.lines th{border:1px solid #333;padding:3px 4px}
    .lines td{border-left:1px solid #333;border-right:1px solid #333;padding:3px 5px;vertical-align:top}
    .lines tr{break-inside:avoid}.lines tr:last-child td{border-bottom:1px solid #333}
    .n{text-align:right;white-space:nowrap}.c{text-align:center;overflow-wrap:anywhere}
    .tot{width:50%;margin:-1px 0 0 auto;break-inside:avoid}.tot td{border:1px solid #333;padding:4px 8px}.tot td.n{width:32%}
    .tot tr:last-child td{background:#ccc;font-weight:700}
  </style></head><body>
  <table class="pg"><thead><tr><td></td></tr></thead><tfoot><tr><td></td></tr></tfoot><tbody><tr><td>
  <div class="top">
    <div class="co"><b>NU LABORATORIES, INC.</b><br>312 Old Allerton Road<br>Annandale, NJ&nbsp; 08801<div class="ph">Voice:&nbsp; (908)713-9300<br>Fax:&nbsp;&nbsp;&nbsp;&nbsp; (908)713-9001</div></div>
    <div><div class="big">SALES ORDER</div><table class="meta">
      <tr><td>Sales Order Number:</td><td>${soEsc(proj.name)}</td></tr>
      <tr><td>Sales Order Date:</td><td>${date}</td></tr></table></div>
  </div>
  <div class="boxes"><div class="box"><div class="h">To:</div><div class="b">${addr}</div></div></div>
  <table class="hdr">
    <tr><th>Customer ID</th><th>PO Number</th><th>Payment Terms</th></tr>
    <tr><td>${soEsc(client.peachtreeCustomerId)}</td><td>${soEsc(jobPo)}</td><td>${soEsc(client.terms)}</td></tr></table>
  <table class="lines"><thead><tr><th>Task</th><th style="width:20%">PO #</th><th style="width:18%">Quote #</th><th style="width:16%">Amount</th></tr></thead>
    <tbody><tr><td>NUL Job #${soEsc(proj.name)}</td><td></td><td></td><td></td></tr>${rows}
    <tr><td style="height:${Math.max(12, 450 - tasks.length * 20)}px"></td><td></td><td></td><td></td></tr></tbody></table>
  <table class="tot"><tr><td>TOTAL ORDER AMOUNT</td><td class="n">${total}</td></tr></table>
  </td></tr></tbody></table></body></html>`;
}

function soPrint(projId) {
  if (!soCan()) return;
  document.getElementById('soPrintFrame')?.remove();
  const frame = document.createElement('iframe');
  frame.id = 'soPrintFrame';
  frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden';
  document.body.appendChild(frame);
  const doc = frame.contentWindow.document;
  doc.open(); doc.write(soHtml(projId)); doc.close();
  setTimeout(() => { frame.contentWindow.focus(); frame.contentWindow.print(); }, 250);
}
