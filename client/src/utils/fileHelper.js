/**
 * Fetches an AES-256-GCM encrypted medical file from a protected patient or hospital endpoint
 * using Bearer authentication and opens/downloads it via an in-memory Blob URL.
 */
export async function openProtectedMedicalFile(url, token, fileName) {
  const resp = await fetch(url, {
    headers: { Authorization: `Bearer ${token}` }
  });
  if (!resp.ok) {
    let message = 'Failed to open medical file';
    try {
      const err = await resp.json();
      if (err?.error) message = err.error;
    } catch {
      // ignore non-json error body
    }
    throw new Error(message);
  }
  const blob = await resp.blob();
  const objectUrl = URL.createObjectURL(blob);
  const win = window.open(objectUrl, '_blank', 'noopener');
  if (!win) {
    const a = document.createElement('a');
    a.href = objectUrl;
    a.download = fileName || 'medical-record';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  }
  setTimeout(() => URL.revokeObjectURL(objectUrl), 60000);
}

export function formatBytes(bytes) {
  const n = Number(bytes || 0);
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}
