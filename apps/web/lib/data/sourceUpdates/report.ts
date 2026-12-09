import type { SourceCheckReport } from "./checkSources";

const dayNumber = (date: string) => Date.parse(`${date}T00:00:00Z`) / 86_400_000;

/** The plain-English summary of a check, for the owner: what is new, what needs a look, what waits on their computer. */
export function renderReportMarkdown(report: SourceCheckReport): string {
  const lines = [`# Official sources check — ${report.checked_at}`, ""];
  const section = (heading: string, items: string[]) => {
    if (items.length === 0) return;
    lines.push(`## ${heading}`, "", ...items, "");
  };
  // Grouped by file status, not by dataset summary: a dataset with new data can also have a broken or blocked file.
  const byStatus = (statuses: string[], withDetail: boolean) =>
    report.datasets.flatMap(d => {
      const files = d.files.filter(f => statuses.includes(f.status));
      return files.length === 0 ? [] : [`- **${d.topic_en}**`, ...files.map(f => `  - ${f.official_filename}${withDetail && f.detail ? ` — ${f.detail}` : ""}`)];
    });

  section("New data", byStatus(["changed"], false));
  section("Needs attention", byStatus(["not_listed", "unreachable"], true));
  section("Waiting for the owner's computer", byStatus(["needs_device"], false));
  const today = dayNumber(report.checked_at);
  section("Announced but not seen yet", report.datasets.filter(d => !d.files.some(f => f.status === "changed")).flatMap(d =>
    d.releases.filter(r => dayNumber(r.date) <= today && today - dayNumber(r.date) <= 14 && !(d.latest_retrieved_at && d.latest_retrieved_at >= r.date)).map(r => `- ${d.topic_en}: ${r.title}, ${r.date}`)));
  lines.push(`${report.datasets.filter(d => d.summary === "quiet").length} datasets quiet.`);
  return `${lines.join("\n")}\n`;
}
