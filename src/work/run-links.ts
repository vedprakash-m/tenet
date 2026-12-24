export function runLink(value: unknown, secretMarker: RegExp): string | undefined {
  if (typeof value !== "string" || !value.length || value.length > 2048 ||
      /[\s\p{Cc}]/u.test(value) || /%(?![0-9a-f]{2})/i.test(value) ||
      /^[a-z][a-z0-9+.-]*:\/\/[^/?#]*@/i.test(value) || secretMarker.test(value)) return undefined;
  let url: URL;
  try { url = new URL(value); } catch { return undefined; }
  if (url.username || url.password) return undefined;
  if (url.protocol !== "https:" && !(url.protocol === "http:" &&
      (url.hostname === "localhost" || url.hostname === "[::1]" || /^127(?:\.\d{1,3}){3}$/.test(url.hostname)))) return undefined;
  function sensitive(text: string): boolean {
    for (let index = 0; index < 4; index++) {
      if (secretMarker.test(text)) return true;
      const decoded = decodeURIComponent(text);
      if (decoded === text) return false;
      text = decoded;
    }
    return false;
  }
  try {
    if (sensitive(url.pathname) || sensitive(url.hash)) return undefined;
    for (const [key, item] of url.searchParams) {
      if (sensitive(key) || sensitive(item)) return undefined;
    }
  } catch { return undefined; }
  return value;
}
