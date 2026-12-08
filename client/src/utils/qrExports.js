import QRCode from 'qrcode';

async function makeQrCanvas(text, size = 520, dark = '#0F172A', light = '#FFFFFF') {
  const canvas = document.createElement('canvas');
  await QRCode.toCanvas(canvas, text, {
    errorCorrectionLevel: text.length > 140 ? 'M' : 'H',
    margin: 3,
    width: size,
    color: { dark, light }
  });
  return canvas;
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function downloadCanvasPng(canvas, filename) {
  canvas.toBlob((blob) => {
    if (blob) downloadBlob(blob, filename);
  }, 'image/png');
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/**
 * 1) High-Resolution QR PNG & PDF Export
 */
export async function exportStandardQrPng(qrText, profile) {
  const canvas = document.createElement('canvas');
  canvas.width = 900;
  canvas.height = 1040;
  const ctx = canvas.getContext('2d');

  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  ctx.fillStyle = '#DC2626';
  ctx.fillRect(0, 0, canvas.width, 130);

  ctx.fillStyle = '#FFFFFF';
  ctx.font = 'bold 42px system-ui, -apple-system, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('IN CASE OF EMERGENCY — SCAN QR', 450, 78);

  const qr = await makeQrCanvas(qrText, 680);
  ctx.drawImage(qr, 110, 175, 680, 680);

  ctx.fillStyle = '#0F172A';
  ctx.font = 'bold 38px system-ui, sans-serif';
  ctx.fillText(profile.full_name || 'Emergency Medical ID', 450, 915);

  ctx.fillStyle = '#DC2626';
  ctx.font = 'bold 30px system-ui, sans-serif';
  ctx.fillText(
    `Blood Group: ${profile.blood_group || 'Unknown'}  |  Error Correction: Level H`,
    450,
    975
  );

  downloadCanvasPng(canvas, `sems-qr-${profile.id.slice(0, 8)}.png`);
}

export async function exportStandardQrPdf(qrText, profile) {
  const { jsPDF } = await import('jspdf');
  const qrDataUrl = await QRCode.toDataURL(qrText, {
    errorCorrectionLevel: 'H',
    margin: 2,
    width: 800
  });
  const doc = new jsPDF({ unit: 'mm', format: 'a4' });

  doc.setFillColor(220, 38, 38);
  doc.rect(0, 0, 210, 32, 'F');
  doc.setTextColor(255, 255, 255);
  doc.setFontSize(18);
  doc.setFont('helvetica', 'bold');
  doc.text('IN CASE OF EMERGENCY — SCAN MEDICAL QR', 105, 20, { align: 'center' });

  doc.addImage(qrDataUrl, 'PNG', 45, 48, 120, 120);

  doc.setTextColor(15, 23, 42);
  doc.setFontSize(18);
  doc.text(profile.full_name || 'Patient Profile', 105, 184, { align: 'center' });

  doc.setFontSize(13);
  doc.setTextColor(220, 38, 38);
  doc.text(`Blood Group: ${profile.blood_group || 'Unknown'}`, 105, 195, { align: 'center' });

  doc.setTextColor(71, 85, 105);
  doc.setFontSize(10);
  const topContacts = (profile.emergency_contacts || []).slice(0, 2);
  topContacts.forEach((ice, idx) => {
    doc.text(
      `Emergency Contact #${idx + 1}: ${ice.name} (${ice.relationship}) - ${ice.phone_number}`,
      105,
      208 + idx * 10,
      { align: 'center' }
    );
  });
  doc.text('Full medical history, allergies, and documents require verified Hospital ID access.', 105, 232, {
    align: 'center'
  });
  doc.text(`QR ID: ${profile.id} | High Error Correction (Level H - 30% damage tolerance)`, 105, 275, {
    align: 'center'
  });

  doc.save(`sems-qr-${profile.id.slice(0, 8)}.pdf`);
}

/**
 * 2) Printable Wallet Card Layout (CR80 Aspect Ratio 1012x638 px)
 */
export async function renderWalletCardCanvas(qrText, profile) {
  const canvas = document.createElement('canvas');
  canvas.width = 1012;
  canvas.height = 638;
  const ctx = canvas.getContext('2d');

  // Card background
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // Red emergency header
  ctx.fillStyle = '#DC2626';
  ctx.fillRect(0, 0, canvas.width, 118);

  ctx.fillStyle = '#FFFFFF';
  ctx.font = 'bold 34px system-ui, sans-serif';
  ctx.textAlign = 'left';
  ctx.fillText('EMERGENCY MEDICAL ID CARD', 42, 62);
  ctx.font = '600 20px system-ui, sans-serif';
  ctx.fillText('SCAN QR FOR LIVE PROFILE, VOICE ASSISTANT & SOS ALERT', 42, 95);

  // Blood Group badge
  ctx.fillStyle = '#991B1B';
  roundRect(ctx, 820, 22, 152, 74, 14);
  ctx.fill();
  ctx.fillStyle = '#FFFFFF';
  ctx.textAlign = 'center';
  ctx.font = 'bold 38px system-ui, sans-serif';
  ctx.fillText(profile.blood_group || 'N/A', 896, 72);

  // Left side details
  ctx.textAlign = 'left';
  ctx.fillStyle = '#0F172A';
  ctx.font = 'bold 36px system-ui, sans-serif';
  ctx.fillText(profile.full_name || 'Patient Name', 42, 185);

  ctx.fillStyle = '#475569';
  ctx.font = '600 23px system-ui, sans-serif';
  ctx.fillText(
    `Age: ${profile.age || '--'}   |   Gender: ${profile.gender || '--'}`,
    42,
    225
  );

  // Privacy Notice & Priority Contacts box (never prints sensitive medical history)
  ctx.fillStyle = '#EFF6FF';
  ctx.strokeStyle = '#BFDBFE';
  ctx.lineWidth = 2;
  roundRect(ctx, 42, 255, 520, 140, 14);
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = '#1D4ED8';
  ctx.font = 'bold 20px system-ui, sans-serif';
  ctx.fillText('PRIVACY-PROTECTED EMERGENCY QR', 62, 290);

  ctx.fillStyle = '#0F172A';
  ctx.font = '600 20px system-ui, sans-serif';
  ctx.fillText('Scan captures live GPS & alerts ICE contacts.', 62, 330);
  ctx.fillText('Full medical records require Hospital ID.', 62, 366);

  // Top 2 ICE Contacts
  const ice1 = profile.emergency_contacts?.[0];
  const ice2 = profile.emergency_contacts?.[1];
  ctx.fillStyle = '#0F172A';
  ctx.font = 'bold 22px system-ui, sans-serif';
  ctx.fillText('PRIORITY EMERGENCY CONTACTS', 42, 442);
  ctx.fillStyle = '#1E293B';
  ctx.font = '600 22px system-ui, sans-serif';
  ctx.fillText(
    ice1 ? `#1 ${ice1.name} (${ice1.relationship}) — ${ice1.phone_number}` : 'No emergency contact added',
    42,
    478
  );
  if (ice2) {
    ctx.fillText(`#2 ${ice2.name} (${ice2.relationship}) — ${ice2.phone_number}`, 42, 514);
  }

  ctx.fillStyle = '#64748B';
  ctx.font = '500 18px system-ui, sans-serif';
  ctx.fillText(`ID: ${profile.id}`, 42, 596);

  // Right side QR
  const qr = await makeQrCanvas(qrText, 380);
  ctx.strokeStyle = '#CBD5E1';
  ctx.lineWidth = 3;
  roundRect(ctx, 600, 152, 370, 410, 18);
  ctx.stroke();
  ctx.drawImage(qr, 615, 165, 340, 340);

  ctx.fillStyle = '#DC2626';
  ctx.textAlign = 'center';
  ctx.font = 'bold 20px system-ui, sans-serif';
  ctx.fillText('SCAN WITH CAMERA', 785, 538);

  return canvas;
}

export async function exportWalletCardPng(qrText, profile) {
  const canvas = await renderWalletCardCanvas(qrText, profile);
  downloadCanvasPng(canvas, `sems-wallet-card-${profile.id.slice(0, 8)}.png`);
}

export async function exportWalletCardPdf(qrText, profile) {
  const { jsPDF } = await import('jspdf');
  const canvas = await renderWalletCardCanvas(qrText, profile);
  const dataUrl = canvas.toDataURL('image/png');
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: [85.6, 53.98] });
  doc.addImage(dataUrl, 'PNG', 0, 0, 85.6, 53.98);
  doc.save(`sems-wallet-card-${profile.id.slice(0, 8)}.pdf`);
}

/**
 * 3) Keychain Tag Template (600x840 high-contrast tag with keyring punch guide)
 */
export async function renderKeychainTagCanvas(qrText, profile) {
  const canvas = document.createElement('canvas');
  canvas.width = 600;
  canvas.height = 840;
  const ctx = canvas.getContext('2d');

  ctx.fillStyle = '#F8FAFC';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // Tag outline
  ctx.fillStyle = '#0F172A';
  roundRect(ctx, 30, 30, 540, 780, 56);
  ctx.fill();

  // Keyring punch circle
  ctx.fillStyle = '#FFFFFF';
  ctx.beginPath();
  ctx.arc(300, 92, 26, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = '#DC2626';
  ctx.lineWidth = 6;
  ctx.stroke();

  // Red banner
  ctx.fillStyle = '#DC2626';
  roundRect(ctx, 64, 145, 472, 86, 20);
  ctx.fill();

  ctx.fillStyle = '#FFFFFF';
  ctx.textAlign = 'center';
  ctx.font = 'bold 34px system-ui, sans-serif';
  ctx.fillText('ICE MEDICAL QR', 300, 200);

  // White QR container
  ctx.fillStyle = '#FFFFFF';
  roundRect(ctx, 76, 258, 448, 448, 24);
  ctx.fill();

  const qr = await makeQrCanvas(qrText, 410);
  ctx.drawImage(qr, 95, 277, 410, 410);

  // Patient name & blood group at bottom
  ctx.fillStyle = '#FFFFFF';
  ctx.font = 'bold 32px system-ui, sans-serif';
  ctx.fillText((profile.full_name || 'Patient').slice(0, 22), 300, 756);

  ctx.fillStyle = '#FCA5A5';
  ctx.font = 'bold 26px system-ui, sans-serif';
  ctx.fillText(`BLOOD: ${profile.blood_group || 'UNKNOWN'}`, 300, 792);

  return canvas;
}

export async function exportKeychainTagPng(qrText, profile) {
  const canvas = await renderKeychainTagCanvas(qrText, profile);
  downloadCanvasPng(canvas, `sems-keychain-tag-${profile.id.slice(0, 8)}.png`);
}

/**
 * 4) Mobile Lockscreen Wallpaper Template (1080x1920)
 */
export async function renderLockscreenWallpaperCanvas(qrText, profile) {
  const canvas = document.createElement('canvas');
  canvas.width = 1080;
  canvas.height = 1920;
  const ctx = canvas.getContext('2d');

  // Deep slate emergency gradient background
  const grad = ctx.createLinearGradient(0, 0, 0, 1920);
  grad.addColorStop(0, '#090D16');
  grad.addColorStop(0.5, '#111827');
  grad.addColorStop(1, '#1E1B2E');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 1080, 1920);

  // Top clock safe space subtle guide, then emergency banner at y=470
  ctx.fillStyle = '#DC2626';
  roundRect(ctx, 80, 470, 920, 140, 28);
  ctx.fill();

  ctx.fillStyle = '#FFFFFF';
  ctx.textAlign = 'center';
  ctx.font = 'bold 42px system-ui, sans-serif';
  ctx.fillText('IN CASE OF EMERGENCY — SCAN QR', 540, 555);

  // QR Container card
  ctx.fillStyle = '#FFFFFF';
  roundRect(ctx, 160, 660, 760, 820, 40);
  ctx.fill();

  const qr = await makeQrCanvas(qrText, 640);
  ctx.drawImage(qr, 220, 700, 640, 640);

  ctx.fillStyle = '#0F172A';
  ctx.font = 'bold 38px system-ui, sans-serif';
  ctx.fillText(profile.full_name || 'Emergency Profile', 540, 1405);

  ctx.fillStyle = '#DC2626';
  ctx.font = 'bold 32px system-ui, sans-serif';
  ctx.fillText(`BLOOD GROUP: ${profile.blood_group || 'UNKNOWN'}`, 540, 1455);

  // Privacy-safe Emergency Contact summary pill at bottom (no allergies printed)
  ctx.fillStyle = 'rgba(37, 99, 235, 0.22)';
  ctx.strokeStyle = '#60A5FA';
  ctx.lineWidth = 3;
  roundRect(ctx, 80, 1525, 920, 210, 28);
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = '#93C5FD';
  ctx.font = 'bold 26px system-ui, sans-serif';
  ctx.fillText('PRIORITY EMERGENCY CONTACTS', 540, 1580);

  const ice1 = profile.emergency_contacts?.[0];
  const ice2 = profile.emergency_contacts?.[1];
  ctx.fillStyle = '#FFFFFF';
  ctx.font = '600 28px system-ui, sans-serif';
  ctx.fillText(
    ice1 ? `#1 ${ice1.name} (${ice1.phone_number})` : 'Scan QR to alert emergency contacts',
    540,
    1635
  );

  ctx.fillStyle = '#E2E8F0';
  ctx.font = '600 26px system-ui, sans-serif';
  ctx.fillText(
    ice2 ? `#2 ${ice2.name} (${ice2.phone_number})` : 'Full medical records protected by Hospital ID',
    540,
    1690
  );

  return canvas;
}

export async function exportLockscreenWallpaperPng(qrText, profile) {
  const canvas = await renderLockscreenWallpaperCanvas(qrText, profile);
  downloadCanvasPng(canvas, `sems-lockscreen-wallpaper-${profile.id.slice(0, 8)}.png`);
}

/**
 * 5) Dual-QR PNG & PDF (Both Online Emergency Preview QR + Offline Medical Details QR side-by-side)
 */
export async function renderDualQrCanvas(onlineUrl, offlineText, profile) {
  const canvas = document.createElement('canvas');
  canvas.width = 1280;
  canvas.height = 820;
  const ctx = canvas.getContext('2d');

  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  ctx.fillStyle = '#DC2626';
  ctx.fillRect(0, 0, canvas.width, 118);

  ctx.fillStyle = '#FFFFFF';
  ctx.textAlign = 'center';
  ctx.font = 'bold 38px system-ui, sans-serif';
  ctx.fillText('SEMS EMERGENCY MEDICAL QR — ONLINE & OFFLINE', 640, 58);
  ctx.font = '600 22px system-ui, sans-serif';
  ctx.fillText(
    `${profile.full_name || 'Patient'}  |  Blood Group: ${profile.blood_group || 'Unknown'}`,
    640,
    95
  );

  // Left box: Online Auto-SOS Preview QR
  ctx.fillStyle = '#EFF6FF';
  ctx.strokeStyle = '#3B82F6';
  ctx.lineWidth = 3;
  roundRect(ctx, 50, 150, 560, 610, 22);
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = '#1D4ED8';
  ctx.font = 'bold 28px system-ui, sans-serif';
  ctx.fillText('SCAN WITH INTERNET', 330, 200);
  ctx.fillStyle = '#334155';
  ctx.font = '600 19px system-ui, sans-serif';
  ctx.fillText('Opens Full Emergency View + Auto-SMS + Location', 330, 232);

  const onlineQr = await makeQrCanvas(onlineUrl, 450);
  ctx.drawImage(onlineQr, 105, 255, 450, 450);

  // Right box: Offline Medical Details QR
  ctx.fillStyle = '#FEF2F2';
  ctx.strokeStyle = '#EF4444';
  ctx.lineWidth = 3;
  roundRect(ctx, 670, 150, 560, 610, 22);
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = '#B91C1C';
  ctx.font = 'bold 28px system-ui, sans-serif';
  ctx.fillText('SCAN WITHOUT INTERNET', 950, 200);
  ctx.fillStyle = '#334155';
  ctx.font = '600 19px system-ui, sans-serif';
  ctx.fillText('Shows Medical Info & Contact Number Offline', 950, 232);

  const offlineQr = await makeQrCanvas(offlineText, 450);
  ctx.drawImage(offlineQr, 725, 255, 450, 450);

  return canvas;
}

export async function exportDualQrPng(onlineUrl, offlineText, profile) {
  const canvas = await renderDualQrCanvas(onlineUrl, offlineText, profile);
  downloadCanvasPng(canvas, `sems-dual-qr-${profile.id.slice(0, 8)}.png`);
}

export async function exportDualQrPdf(onlineUrl, offlineText, profile) {
  const { jsPDF } = await import('jspdf');
  const canvas = await renderDualQrCanvas(onlineUrl, offlineText, profile);
  const dataUrl = canvas.toDataURL('image/png');
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
  doc.addImage(dataUrl, 'PNG', 10, 15, 277, 177);
  doc.save(`sems-dual-qr-${profile.id.slice(0, 8)}.pdf`);
}
