/*
 * Round 8: the plain-words helpers of the bug cards, in a file of their own with no Node imports,
 * so the web app and the "Needs manual check" items can use them too.
 */

/**
 * Plain words only: tool names in brackets, internal ids (<hostCert#1>), long codes, links,
 * "Learn more" lines, the tools' own "How to fix:" and rule numbers, and Set-Cookie strings stay
 * in the technical evidence, not in the client's report.
 */
export function plainText(s: string): string {
  // Round 8 (Lucky): a CSP block's console message and the hash the browser asks for are what the developer needs: kept whole.
  const keepHash = /content[- ]security[- ]policy|asks for:? '?sha|console message:/i.test(s);
  return s
    .replace(/\s*<[^<>]*#\d+>/g, "")
    .replace(/\s*\[?Learn (more|how)[^.()\]]*\]?\s*\(https?:\/\/[^)\s]+\)\.?/gi, "")
    .replace(/\s*\(https?:\/\/[^)\s]+\)/g, "")
    // Round 11 (Lucky C8: "guide for this accessibility rule at It shows..."): a removed link keeps
    // the full stop after it, and the words that pointed to it ("at", "Learn more:") go too.
    .replace(/\s*https?:\/\/\S{40,}/g, (m) => (/[.,;]$/.test(m) ? m.slice(-1) : ""))
    .replace(/(^|[.!?])\s*(?:Learn (?:more|how)|More info|Guide|Details|Docs)\s*:\s*(?=[.,;)]|$)/gim, "$1")
    .replace(/\s+(?:Learn (?:more|how)|More info)\s*$/gim, "")
    .replace(/\s+(?:at|see)(?=[.,;)]|$)/gm, "")
    // Round 11 (Lucky C8: "Raw HTML cut in the middle of a tag"): a tag cut off at the end of a line is dropped.
    .replace(/<\/?[a-zA-Z][^<>\n]*$/gm, "…")
    .replace(/\s*\((CWE-\d+, )?OWASP ZAP rule \d+\)/gi, "")
    .replace(/\s*\(CWE-\d+(\/CWE-\d+)*\)/g, "")
    .replace(/\s*\((testssl\.sh|nuclei|zap|axe|lighthouse|semgrep|trivy|nmap|wapiti|nikto)\)/gi, "")
    .replace(/^(testssl\.sh|nuclei|zap|nikto):\s*/i, "")
    .replace(/\b[\w-]+=[^;\s]{12,};(\s*(path|domain|expires|max-age|samesite|secure|httponly)[^;]*;?)+/gi, "(cookie details in the appendix)")
    // Round 8 (Lucky): the hash the browser asks for in a CSP block is what the developer needs: kept.
    .replace(/(?<!(?:asks for|Add|add):? '?)'?(sha(256|384|512)|nonce)-[A-Za-z0-9+/=]{4,}[.…]*'?/g, (m) => (keepHash ? m : "(a script hash)"))
    // Round 9 (Lucky: "the long raw file hash"): a file's long hex hash is shortened to its first 8 characters.
    .replace(/\b([0-9a-f]{8})[0-9a-f]{16,}\b/gi, (m, head: string) => (/[a-f]/i.test(m) && /\d/.test(m) ? head : m))
    .replace(/(^|[\s(])(?![a-z]+:\/\/)(?!sha(256|384|512)-)[A-Za-z0-9+_-]{48,}={0,2}/g, "$1(a long code, in the appendix)")
    .replace(/\s{2,}/g, " ")
    .trim();
}

/**
 * Raw tool output ("cipherlist_OBSOLETED: offered", "FS_TLS12_sig_algs: ECDSA+SHA256", "DNS_CAArecord: --",
 * a 'sha256-…' hash, a list of 20 links): kept in the appendix, never shown in a card (Lucky, December 2026).
 */
export function isRawTool(s: string): boolean {
  return (
    /\b[A-Za-z0-9]+_[A-Za-z0-9_]+\s*:/.test(s) ||
    (/'?(sha(256|384|512)|nonce)-[A-Za-z0-9+/=]{4,}/.test(s) && !/asks for:? '?sha|^\s*\d*\.?\s*Console message:/i.test(s)) ||
    (s.match(/https?:\/\//g) ?? []).length > 3 ||
    /:\s*--\s*$/.test(s)
  );
}

/** The plain lines of a finding's evidence for a card: no raw tool lines, at most 3 links on a line. */
export function plainLines(evidence: string | undefined, max = 4): string[] {
  if (!evidence) return [];
  return plainText(evidence)
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !isRawTool(l))
    .slice(0, max)
    .map((l) => {
      const links = l.match(/https?:\/\/\S+/g) ?? [];
      return links.length > 3 ? `${links.slice(0, 3).join(", ")} and ${links.length - 3} more (all in the appendix)` : l;
    });
}
