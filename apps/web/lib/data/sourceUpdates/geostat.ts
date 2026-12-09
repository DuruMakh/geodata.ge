/**
 * Reading Geostat's own pages: the category pages that link the current version of each table (every re-upload gets
 * a new /media/<id>/ URL and the old one stops working) and the yearly release calendar.
 */

const ORIGIN = "https://www.geostat.ge";
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** The last path segment, URL-decoded and lower-cased, so archived names and page links compare equal. */
export function normalizeFileName(urlOrName: string): string {
  const segment = urlOrName.split(/[?#]/)[0].split("/").at(-1) ?? "";
  let decoded = segment;
  try {
    decoded = decodeURIComponent(segment);
  } catch {
    // A stray "%" that is not an escape: compare the raw text.
  }
  return decoded.toLowerCase();
}

export function geostatMediaId(url: string): number | null {
  const match = /\/media\/(\d+)\//.exec(url);
  return match ? Number(match[1]) : null;
}

const unescapeHtml = (text: string) =>
  text.replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&nbsp;/g, " ");

/** Normalized file name → every linked media URL on the page, in page order, rewritten to https://www.geostat.ge. */
export function listGeostatFiles(html: string, pageUrl: string): Map<string, string[]> {
  const files = new Map<string, string[]>();
  for (const [, href] of html.matchAll(/href=["']([^"']*\/?media\/\d+\/[^"']+)["']/g)) {
    const absolute = new URL(unescapeHtml(href), pageUrl);
    const url = `${ORIGIN}${absolute.pathname}`;
    const name = normalizeFileName(url);
    const urls = files.get(name) ?? [];
    if (!urls.includes(url)) urls.push(url);
    files.set(name, urls);
  }
  return files;
}

export type CalendarEntry = { date: string; title: string };


/** Every release on https://www.geostat.ge/en/calendar for `year`: month headings, then rows of day and title. */
export function parseGeostatCalendar(html: string, year: number): CalendarEntry[] {
  const entries: CalendarEntry[] = [];
  let month = 0;
  const pattern = /<h4[^>]*>\s*([A-Za-z]+)\s*<\/h4>|<td id=['"]date['"][^>]*>\s*(\d{1,2})\s*<\/td>\s*<td[^>]*>([^<]*)<\/td>/g;
  for (const [, monthName, day, title] of html.matchAll(pattern)) {
    if (monthName) {
      month = MONTHS.indexOf(monthName) + 1;
      continue;
    }
    if (month === 0) continue;
    entries.push({ date: `${year}-${String(month).padStart(2, "0")}-${day.padStart(2, "0")}`, title: unescapeHtml(title).replace(/\s+/g, " ").trim() });
  }
  return entries;
}

const dayNumber = (date: string) => Date.parse(`${date}T00:00:00Z`) / 86_400_000;

/** Releases whose title starts with one of `prefixes` (case-insensitive) dated from `daysBack` before to `daysAhead` after `today`. */
export function releasesNear(entries: readonly CalendarEntry[], prefixes: readonly string[], today: string, daysBack: number, daysAhead: number): CalendarEntry[] {
  const wanted = prefixes.map(prefix => prefix.toLowerCase());
  const now = dayNumber(today);
  return entries.filter(entry => {
    const offset = dayNumber(entry.date) - now;
    return offset >= -daysBack && offset <= daysAhead && wanted.some(prefix => entry.title.toLowerCase().startsWith(prefix));
  });
}
