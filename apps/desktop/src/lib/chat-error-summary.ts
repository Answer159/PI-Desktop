import type { TFunction } from "i18next";

/** Diagnostics may come from an older transcript or an untrusted provider. */
export function chatErrorSummary(t: TFunction, code?: string | null, message = ""): string {
  if (
    /web[ _-]?search|联网搜索|网络搜索|網路搜尋/i.test(message) &&
    /unsupported|not supported|does not support|unknown parameter|unrecognized request argument|不支持|不支援/i.test(message)
  ) {
    return t("chat.modelSearchUnsupported");
  }
  if (code && /^[A-Z][A-Z0-9_]+$/.test(code)) {
    const key = `errors.${code}`;
    const localized = t(key);
    if (localized !== key) return localized;
  }
  return t("chat.responseFailed");
}

/** Keep localized action notices, but never repeat transport or exception dumps. */
export function isTechnicalFailure(text: string): boolean {
  return text.length > 320 ||
    /<(?:!doctype|html|head|title|body|script|h1)\b|https?:\/\/|\b(?:HTTP\s*\d{3}|[45]\d\d\s+(?:bad|internal|gateway|service)|bad gateway|cloudflare|request[_ -]?id|authorization|bearer|api[_ -]?key\s*[:=]|sk-[\w-]+)\b/i.test(text) ||
    /(?:^|\s)(?:\w*Error:|E[A-Z_]{3,}\b)|\n\s*at\s|[A-Za-z]:\\|\/(?:home|root|Users|tmp|var)\/|\{\s*"|\b(?:\d{1,3}\.){3}\d{1,3}\b/.test(text);
}
