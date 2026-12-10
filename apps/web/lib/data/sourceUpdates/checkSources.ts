import { createHash } from "node:crypto";
import type { ValidatedSourceManifestRow } from "../../methodology/sourceManifest";
import { geostatMediaId, listGeostatFiles, normalizeFileName, releasesNear, type CalendarEntry } from "./geostat";
import type { UpdateRegisterRow } from "./register";

/** The network, behind a function so tests run on fixtures. Shaped like the parts of `fetch` the checker uses. */
export type Fetcher = (
  url: string,
  init?: { method?: "GET" | "HEAD"; headers?: Record<string, string> },
) => Promise<{ status: number; headers: Headers; bytes(): Promise<Uint8Array> }>;

export type FileStatus = "unchanged" | "changed" | "not_listed" | "unreachable" | "needs_device" | "not_checked";

export type FileCheck = {
  dataset_id: string;
  source_id: string;
  official_filename: string;
  archived_url: string;
  current_url: string | null;
  status: FileStatus;
  detail: string;
  new_sha256?: string;
  new_byte_size?: number;
};

export type DatasetSummary = "new" | "quiet" | "attention" | "waiting_on_device";

export type SourceCheckReport = {
  checked_at: string;
  /** `latest_retrieved_at`: the newest archive date of the dataset's files, so a release already archived is not reported as unseen. */
  datasets: { dataset_id: string; topic_en: string; summary: DatasetSummary; files: FileCheck[]; releases: CalendarEntry[]; latest_retrieved_at?: string }[];
};

export const USER_AGENT = "fiscal.ge-source-checker/1.0 (+https://fiscal.ge/about)";
/** Sites that refuse cloud requests; their files are fetched through the owner's computer instead. */
const DEVICE_ONLY_HOSTS = ["ssa.moh.gov.ge", "moh.gov.ge"];
/** Archived copies and legal texts, not files a publisher updates in place. */
const NOT_CHECKED_HOSTS = ["web.archive.org", "matsne.gov.ge"];

const hostOf = (url: string) => {
  try {
    return new URL(url).host.toLowerCase();
  } catch {
    return null;
  }
};
const isGeostatMedia = (url: string) => /(^|\.)geostat\.ge$/.test(hostOf(url) ?? "") && geostatMediaId(url) !== null;
const isHtml = (bytes: Uint8Array) => /^\s*<(!doctype html|html)\b/i.test(new TextDecoder().decode(bytes.subarray(0, 64)));
const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/** Why a source is not checked at all, or null when it should be. */
function notCheckedReason(url: string, filename: string): string | null {
  const host = hostOf(url);
  if (!url || !host || !/^https?:/.test(url)) return "no downloadable official URL";
  if (NOT_CHECKED_HOSTS.some(h => host === h || host.endsWith(`.${h}`))) return `archived copy on ${host}`;
  if (/\.html?$/i.test(filename) || /\.html?$/i.test(new URL(url).pathname)) return "archived web page";
  if (hostOf(url)?.endsWith("geostat.ge") && !isGeostatMedia(url)) return "archived web page";
  return null;
}

/** Counts consecutive network failures per host, so a site that is down costs two timeouts, not one per file. */
type HostHealth = Map<string, number>;
const FAILURES_BEFORE_SKIP = 2;

async function download(fetcher: Fetcher, url: string, archivedBytes: number, health: HostHealth): Promise<{ bytes: Uint8Array } | { error: string }> {
  const host = hostOf(url) ?? "";
  if ((health.get(host) ?? 0) >= FAILURES_BEFORE_SKIP) return { error: `${host} is not answering; skipped after ${FAILURES_BEFORE_SKIP} failures in a row` };
  let response: Awaited<ReturnType<Fetcher>>;
  let bytes: Uint8Array;
  try {
    response = await fetcher(url, { headers: { "User-Agent": USER_AGENT } });
    bytes = await response.bytes();
    health.set(host, 0);
  } catch (error) {
    health.set(host, (health.get(host) ?? 0) + 1);
    return { error: error instanceof Error ? error.message : String(error) };
  }
  if (response.status < 200 || response.status > 299) return { error: `HTTP ${response.status}` };
  if (/^text\/html\b/i.test(response.headers.get("content-type") ?? "") || isHtml(bytes)) return { error: "the site answered with a web page instead of the file" };
  // A failed API call or an empty export, not a revision (NBG's JSON endpoints answer "[]" when they fail).
  if (bytes.length < 100 && archivedBytes > 1_000) return { error: `suspiciously small answer (${bytes.length} bytes for a ${archivedBytes}-byte file)` };
  return { bytes };
}

function compare(base: Omit<FileCheck, "status" | "detail">, archived: ValidatedSourceManifestRow, bytes: Uint8Array, renamed: boolean): FileCheck {
  const hash = sha256(bytes);
  if (hash === archived.sha256) return { ...base, status: "unchanged", detail: renamed ? "re-uploaded, same bytes" : "same bytes" };
  return { ...base, status: "changed", detail: renamed ? "new upload with different content" : "content changed", new_sha256: hash, new_byte_size: bytes.length };
}

async function checkFile(
  row: UpdateRegisterRow,
  archived: ValidatedSourceManifestRow,
  fetcher: Fetcher,
  pageFiles: () => Promise<Map<string, string[]>[] | { error: string }>,
  health: HostHealth,
): Promise<FileCheck> {
  const url = archived.official_url_or_archive_url;
  const base = { dataset_id: row.dataset_id, source_id: archived.source_id, official_filename: archived.official_filename, archived_url: url, current_url: null as string | null };
  if (row.discovery === "manual") return { ...base, status: "not_checked", detail: "manual dataset: watched by hand" };
  // An edition the publisher has replaced, archived under a superseded/ folder as history: its current edition has its own row.
  if (archived.repository_source_path?.split("/").includes("superseded")) return { ...base, status: "not_checked", detail: "superseded edition kept as history" };
  const host = hostOf(url);
  if (host && DEVICE_ONLY_HOSTS.some(h => host === h || host.endsWith(`.${h}`))) return { ...base, status: "needs_device", detail: `${host} blocks cloud requests` };
  const reason = notCheckedReason(url, archived.official_filename);
  if (reason) return { ...base, status: "not_checked", detail: reason };
  // A table extracted from a zip has the zip's URL but the table's hash; the zip's own row checks the download.
  const urlName = normalizeFileName(url);
  if (urlName.endsWith(".zip") && !normalizeFileName(archived.official_filename).endsWith(".zip")) {
    return { ...base, status: "not_checked", detail: `inside ${decodeURIComponent(url.split("/").at(-1) ?? "")}; checked through the zip itself` };
  }

  if (!isGeostatMedia(url)) {
    const result = await download(fetcher, url, archived.byte_size, health);
    if ("error" in result) return { ...base, current_url: url, status: "unreachable", detail: result.error };
    return compare({ ...base, current_url: url }, archived, result.bytes, false);
  }

  const pages = await pageFiles();
  if ("error" in pages) return { ...base, status: "unreachable", detail: `category page: ${pages.error}` };
  const archivedId = geostatMediaId(url);
  const lookup = (files: Map<string, string[]>) => files.get(normalizeFileName(archived.official_filename)) ?? files.get(normalizeFileName(url)) ?? [];
  // Yearly tables can share one file name across year pages: look only at the page(s) still listing the archived
  // upload, when there is one. Media ids only grow, so a larger id there is a newer upload of the same table.
  const ownPages = pages.filter(files => lookup(files).some(candidate => geostatMediaId(candidate) === archivedId));
  const candidates = [...new Set((ownPages.length ? ownPages : pages).flatMap(lookup))];
  const newer = ownPages.length ? candidates.filter(candidate => (geostatMediaId(candidate) ?? 0) > (archivedId ?? 0)) : candidates;
  const ids = [...new Set(newer.map(geostatMediaId))];
  if (ownPages.length && ids.length === 0) {
    return { ...base, current_url: candidates.find(c => geostatMediaId(c) === archivedId) ?? null, status: "unchanged", detail: "same upload" };
  }
  if (ids.length === 0) {
    // Press releases and publications are PDFs Geostat posts once, outside the topic's table list.
    if (/\.pdf$/i.test(archived.official_filename)) return { ...base, status: "not_checked", detail: "one-off publication (PDF), not on the topic page" };
    return { ...base, status: "not_listed", detail: "file name no longer on the category page" };
  }
  if (ids.length > 1) return { ...base, status: "not_listed", detail: `ambiguous: ${ids.join(", ")}` };
  const current = newer[0];
  const result = await download(fetcher, current, archived.byte_size, health);
  if ("error" in result) return { ...base, current_url: current, status: "unreachable", detail: result.error };
  return compare({ ...base, current_url: current }, archived, result.bytes, true);
}

function summarize(files: readonly FileCheck[]): DatasetSummary {
  if (files.some(f => f.status === "changed")) return "new";
  if (files.some(f => f.status === "not_listed" || f.status === "unreachable")) return "attention";
  if (files.some(f => f.status === "needs_device")) return "waiting_on_device";
  return "quiet";
}

/** Classifies every archived source against what its publisher serves now. Read-only: it only downloads. */
export async function checkSources(input: {
  register: readonly UpdateRegisterRow[];
  archives: ReadonlyMap<string, readonly ValidatedSourceManifestRow[]>;
  calendar: readonly CalendarEntry[];
  fetcher: Fetcher;
  today: string;
}): Promise<SourceCheckReport> {
  const datasets: SourceCheckReport["datasets"] = [];
  const health: HostHealth = new Map();
  for (const row of input.register) {
    let pages: Promise<Map<string, string[]>[] | { error: string }> | undefined;
    // Each category page is fetched once per dataset, and only if a Geostat file needs it.
    const pageFiles = () => (pages ??= (async () => {
      const perPage: Map<string, string[]>[] = [];
      for (const pageUrl of row.category_pages) {
        try {
          const response = await input.fetcher(pageUrl, { headers: { "User-Agent": USER_AGENT } });
          if (response.status !== 200) return { error: `HTTP ${response.status} for ${pageUrl}` };
          const html = new TextDecoder().decode(await response.bytes());
          perPage.push(listGeostatFiles(html, pageUrl));
        } catch (error) {
          return { error: `${pageUrl}: ${error instanceof Error ? error.message : String(error)}` };
        }
      }
      return perPage;
    })());
    const files: FileCheck[] = [];
    const archives = input.archives.get(row.dataset_id) ?? [];
    for (const archived of archives) files.push(await checkFile(row, archived, input.fetcher, pageFiles, health));
    datasets.push({
      dataset_id: row.dataset_id,
      topic_en: row.topic_en,
      summary: summarize(files),
      files,
      releases: releasesNear(input.calendar, row.calendar_match, input.today, 14, 30),
      latest_retrieved_at: archives.map(archived => archived.retrieved_at).filter(Boolean).sort().at(-1),
    });
  }
  return { checked_at: input.today, datasets };
}

/** `fetch` made polite: one request at a time per host, `minGapMs` between their starts, a timeout, one retry. */
export function politeFetcher(base: typeof fetch, options: { minGapMs: number; timeoutMs: number }): Fetcher {
  const queues = new Map<string, Promise<unknown>>();
  const lastStart = new Map<string, number>();
  const attempt = async (url: string, init?: Parameters<Fetcher>[1]) => {
    const response = await base(url, { method: init?.method ?? "GET", headers: init?.headers, signal: AbortSignal.timeout(options.timeoutMs), redirect: "follow" });
    const bytes = new Uint8Array(await response.arrayBuffer());
    return { status: response.status, headers: response.headers, bytes: async () => bytes };
  };
  return (url, init) => {
    const host = new URL(url).host;
    const run = async () => {
      // Timers round to whole milliseconds and can fire a fraction early, so wait until the gap has really passed.
      const due = (lastStart.get(host) ?? -Infinity) + options.minGapMs;
      while (performance.now() < due) await new Promise(resolve => setTimeout(resolve, Math.ceil(due - performance.now())));
      lastStart.set(host, performance.now());
      try {
        const first = await attempt(url, init);
        if (first.status < 500) return first;
      } catch {
        // One retry below.
      }
      await new Promise(resolve => setTimeout(resolve, options.minGapMs));
      lastStart.set(host, performance.now());
      return attempt(url, init);
    };
    const result = (queues.get(host) ?? Promise.resolve()).then(run, run);
    queues.set(host, result.catch(() => undefined));
    return result;
  };
}
