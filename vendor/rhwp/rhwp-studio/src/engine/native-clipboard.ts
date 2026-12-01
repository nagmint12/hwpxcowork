// [hwpx-cowork] Read Windows Hwp Native bytes through the local clipboard API for WASM paste.
import { clipboardBytes } from './portable-clipboard';

export function isHancomNativeFragment(bytes: Uint8Array): boolean {
  return [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1].every((byte, i) => bytes[i] === byte);
}

// A paste event authorizes reading this clipboard only. Check its text against
// the OS snapshot to avoid importing a newer, unrelated clipboard selection.
export async function readHancomNativeClipboard(text: string, model?: string | null): Promise<Uint8Array | null> {
  if (!['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)) return null;
  let auth: string | null;
  try { auth = localStorage.getItem('hwpx.token'); } catch { return null; }
  if (!auth) return null;
  const normalized = text.replace(/\r\n?/g, '\n').trim();
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(normalized));
  const textHash = [...new Uint8Array(digest)].map(n => n.toString(16).padStart(2, '0')).join('');
  const modelDigest = model ? await crypto.subtle.digest('SHA-256', new TextEncoder().encode(model)) : null;
  const modelHash = modelDigest ? [...new Uint8Array(modelDigest)].map(n => n.toString(16).padStart(2, '0')).join('') : undefined;
  const response = await fetch('/api/clipboard/read-native', {
    method: 'POST', headers: { Authorization: `Bearer ${auth}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ textHash, modelHash }),
  });
  if (!response.ok) return null;
  const result = await response.json();
  return result.ok && typeof result.native === 'string' ? clipboardBytes(result.native) : null;
}
