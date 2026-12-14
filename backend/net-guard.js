/**
 * Penjaga host untuk fetch keluar (anti-SSRF).
 * Dipakai route yang membuka URL dari user (mis. link Google Maps).
 *
 * Aturan: hostname yang menunjuk ke loopback, jaringan privat, link-local,
 * CGNAT, atau nama internal harus ditolak, termasuk kalau muncul sebagai
 * tujuan redirect. Modul murni supaya bisa diuji tanpa jaringan.
 */

function parseIpv4(host) {
  const match = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!match) return null;
  const octets = match.slice(1).map(Number);
  if (octets.some((n) => n > 255)) return null;
  return octets;
}

export function isBlockedHost(hostname) {
  let host = String(hostname || '').trim().toLowerCase();
  if (!host) return true;
  // Buang bracket IPv6 dan titik di ujung (FQDN absolut).
  host = host.replace(/^\[/, '').replace(/\]$/, '').replace(/\.$/, '');
  if (!host) return true;

  if (host === 'localhost' || host.endsWith('.localhost')) return true;
  if (host.endsWith('.local') || host.endsWith('.internal') || host.endsWith('.home.arpa')) return true;
  if (host === 'metadata.google.internal' || host === 'instance-data') return true;

  const v4 = parseIpv4(host);
  if (v4) {
    const [a, b] = v4;
    if (a === 0 || a === 10 || a === 127) return true; // 0/8, 10/8, loopback
    if (a === 169 && b === 254) return true; // link-local
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16/12
    if (a === 192 && b === 168) return true; // 192.168/16
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64/10
    if (a >= 224) return true; // multicast + reserved
    return false;
  }

  if (host.includes(':')) {
    if (host === '::' || host === '::1') return true;
    if (host.startsWith('fe80') || host.startsWith('fe8') || host.startsWith('fe9') || host.startsWith('fea') || host.startsWith('feb')) return true; // link-local fe80::/10
    if (host.startsWith('fc') || host.startsWith('fd')) return true; // unique local fc00::/7
    if (host.startsWith('::ffff:')) {
      const mapped = host.slice('::ffff:'.length);
      const v4mapped = parseIpv4(mapped);
      if (v4mapped) return isBlockedHost(mapped);
    }
    return false;
  }

  return false;
}
