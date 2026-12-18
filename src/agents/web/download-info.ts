import type { APIRequestContext } from "playwright";

/*
 * Round 11 (Lucky A2): a link that downloads a file was reported as "Page failed to load". The file is
 * a download, not a broken page: say what it is (type and size, from the server's headers, read with
 * HEAD and, when HEAD says nothing, a 1-byte range GET). The file itself is not downloaded.
 */

export interface DownloadInfo {
  type: string;
  bytes?: number;
  name?: string;
  status: number;
}

const KINDS: [RegExp, string][] = [
  [/pdf/i, "PDF"],
  [/zip|x-7z|x-rar|gzip|x-tar/i, "archive"],
  [/wordprocessingml|msword/i, "Word document"],
  [/spreadsheetml|ms-excel|csv/i, "spreadsheet"],
  [/presentationml|ms-powerpoint/i, "slides"],
  [/^image\//i, "image"],
  [/^video\//i, "video"],
  [/^audio\//i, "audio"],
  [/json/i, "JSON file"],
  [/android\.package|apk/i, "Android app (APK)"],
  [/octet-stream/i, "file"],
  [/^text\//i, "text file"],
];

/** A plain name for a content type ("PDF", "Word document"). Pure. */
export function fileKind(contentType: string, name = ""): string {
  for (const [re, word] of KINDS) if (re.test(contentType)) return word === "file" && /\.[a-z0-9]{2,5}$/i.test(name) ? `${name.split(".").pop()!.toUpperCase()} file` : word;
  const ext = /\.([a-z0-9]{2,5})$/i.exec(name)?.[1];
  return ext ? `${ext.toUpperCase()} file` : "file";
}

/** "1.2 MB", "340 KB". Pure. */
export function sizeText(bytes: number | undefined): string {
  if (bytes === undefined || !Number.isFinite(bytes)) return "size not given by the server";
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} bytes`;
}

/** Type, size and file name of a download, from its headers only. */
export async function downloadInfo(request: APIRequestContext, url: string): Promise<DownloadInfo | undefined> {
  const read = (h: Record<string, string>, status: number): DownloadInfo => {
    const type = (h["content-type"] ?? "").split(";")[0].trim();
    const len = Number(h["content-length"]);
    const range = /\/(\d+)\s*$/.exec(h["content-range"] ?? "")?.[1];
    const name = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(h["content-disposition"] ?? "")?.[1] ?? decodeURIComponent(new URL(url).pathname.split("/").pop() ?? "");
    return { type, bytes: range ? Number(range) : Number.isFinite(len) && len > 0 ? len : undefined, name: name || undefined, status };
  };
  try {
    const head = await request.head(url, { timeout: 15_000, failOnStatusCode: false, maxRedirects: 5 });
    const info = read(head.headers(), head.status());
    if (head.status() < 400 && info.bytes !== undefined && info.type) return info;
    const get = await request.get(url, { timeout: 15_000, failOnStatusCode: false, maxRedirects: 5, headers: { Range: "bytes=0-0" } });
    const more = read(get.headers(), get.status());
    await get.dispose().catch(() => {});
    return { ...info, ...Object.fromEntries(Object.entries(more).filter(([, v]) => v !== undefined && v !== "")), status: Math.min(info.status || 999, more.status) } as DownloadInfo;
  } catch {
    return undefined;
  }
}

/** One line for the report: "PDF, 1.2 MB (report.pdf)". Pure. */
export function downloadLine(d: DownloadInfo | undefined): string {
  if (!d) return "type and size could not be read";
  return `${fileKind(d.type, d.name)}, ${sizeText(d.bytes)}${d.name ? ` (${d.name})` : ""}`;
}
