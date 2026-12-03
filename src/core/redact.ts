const SECRET_HEADERS = new Set(['authorization', 'proxy-authorization', 'cookie', 'set-cookie']);

/** Aranx token formats: personal keys, OAuth access and refresh tokens, DCR client secrets. */
const TOKEN_PATTERN = /\baranx_(user|oat|ort|[a-z]+)_[A-Za-z0-9_-]{6,}/g;

/** Masks Aranx tokens in any text. */
export function redactText(text: string): string {
  return text.replace(TOKEN_PATTERN, (_match, kind: string) => `aranx_${kind}_[redacted]`);
}

/** Returns headers safe to print: credentials replaced by their scheme only. */
export function redactHeaders(headers: Headers | Record<string, string>): Record<string, string> {
  const entries = headers instanceof Headers ? [...headers.entries()] : Object.entries(headers);
  const out: Record<string, string> = {};
  for (const [name, value] of entries) {
    const lower = name.toLowerCase();
    if (SECRET_HEADERS.has(lower)) {
      const scheme = value.split(/\s+/, 1)[0];
      out[lower] =
        lower.includes('authorization') && scheme ? `${scheme} [redacted]` : '[redacted]';
    } else {
      out[lower] = redactText(value);
    }
  }
  return out;
}

/** Masks token-like query parameters in a URL (code, state, token, refresh_token). */
export function redactUrl(url: string): string {
  try {
    const parsed = new URL(url);
    for (const key of [...parsed.searchParams.keys()]) {
      if (/^(code|token|refresh_token|access_token|code_verifier)$/i.test(key)) {
        parsed.searchParams.set(key, '[redacted]');
      }
    }
    return redactText(parsed.toString());
  } catch {
    return redactText(url);
  }
}
