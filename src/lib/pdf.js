import { formatINR, formatDateIN } from './format';

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export async function generateCustomerStatementPdf({
  customer,
  transactions,
  intlLocale = 'en-IN',
  returnBase64 = false,
}) {
  const [{ default: jsPDF }, { default: html2canvas }] = await Promise.all([
    import('jspdf'),
    import('html2canvas'),
  ]);

  const rowsHtml = transactions
    .map((tx) => {
      const dateStr = formatDateIN(tx.created_at, intlLocale);
      const typeLabel =
        tx.type === 'bill'
          ? 'Udhar (Given)'
          : tx.reversal
            ? 'Jama (Reversed)'
            : 'Jama (Received)';
      const noteParts = [tx.note, ...(tx.annotations || []).map((a) => a.note)].filter(Boolean);
      if (tx.reversal?.reason) noteParts.push(`Reversed: ${tx.reversal.reason}`);
      const noteText = noteParts.length > 0 ? noteParts.join(' · ') : '-';
      const amtText = formatINR(tx.amount);
      return `
        <tr>
          <td style="padding:8px 10px;border:1px solid #e4e4e7;">${escapeHtml(dateStr)}</td>
          <td style="padding:8px 10px;border:1px solid #e4e4e7;">${escapeHtml(typeLabel)}</td>
          <td style="padding:8px 10px;border:1px solid #e4e4e7;">${escapeHtml(noteText)}</td>
          <td style="padding:8px 10px;border:1px solid #e4e4e7;text-align:right;font-weight:600;">${escapeHtml(amtText)}</td>
        </tr>
      `;
    })
    .join('');

  const container = document.createElement('div');
  container.style.position = 'fixed';
  container.style.left = '-9999px';
  container.style.top = '0';
  container.style.width = '760px';
  container.style.background = '#ffffff';
  container.style.color = '#18181b';
  container.style.padding = '32px';
  container.style.fontFamily = 'system-ui, -apple-system, "Noto Sans Telugu", "Noto Sans Devanagari", "Noto Sans Tamil", sans-serif';
  container.innerHTML = `
    <div style="border-bottom:2px solid #18181b;padding-bottom:14px;margin-bottom:18px;">
      <div style="font-size:22px;font-weight:700;">UdharPe — Khata Statement</div>
      <div style="font-size:13px;color:#52525b;margin-top:4px;">Generated on ${escapeHtml(formatDateIN(new Date().toISOString(), intlLocale))}</div>
    </div>
    <div style="margin-bottom:18px;font-size:14px;line-height:1.6;">
      <div><strong>Party / Customer:</strong> ${escapeHtml(customer.name)}</div>
      ${customer.phone ? `<div><strong>Phone:</strong> ${escapeHtml(customer.phone)}</div>` : ''}
      <div><strong>Total Outstanding:</strong> ${escapeHtml(formatINR(customer.total_outstanding))}</div>
    </div>
    <table style="width:100%;border-collapse:collapse;font-size:13px;">
      <thead>
        <tr style="background:#18181b;color:#ffffff;">
          <th style="padding:8px 10px;text-align:left;border:1px solid #18181b;">Date</th>
          <th style="padding:8px 10px;text-align:left;border:1px solid #18181b;">Entry Type</th>
          <th style="padding:8px 10px;text-align:left;border:1px solid #18181b;">Remarks / Note</th>
          <th style="padding:8px 10px;text-align:right;border:1px solid #18181b;">Amount</th>
        </tr>
      </thead>
      <tbody>${rowsHtml}</tbody>
    </table>
  `;

  document.body.appendChild(container);
  try {
    const canvas = await html2canvas(container, { scale: 2, backgroundColor: '#ffffff' });
    const imgData = canvas.toDataURL('image/png');
    const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
    const pageWidth = doc.internal.pageSize.getWidth();
    const imgHeight = (canvas.height * pageWidth) / canvas.width;
    doc.addImage(imgData, 'PNG', 0, 0, pageWidth, imgHeight);

    if (returnBase64) {
      return doc.output('datauristring').split(',')[1];
    }
    const safeName = (customer.name || 'Customer').replace(/\s+/g, '_');
    doc.save(`${safeName}_Statement.pdf`);
    return null;
  } finally {
    document.body.removeChild(container);
  }
}
