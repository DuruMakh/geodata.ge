import type { SourceCheckReport } from "./checkSources";

const dayNumber = (date: string) => Date.parse(`${date}T00:00:00Z`) / 86_400_000;

/** The plain-English summary of a check, for the owner: what is new, what needs a look, what waits on their computer. */
export function renderReportMarkdown(report: SourceCheckReport): string {
  const lines = [`# Official sources check — ${report.checked_at}`, ""];
  const section = (heading: string, items: string[]) => {
    if (items.length === 0) return;
    lines.push(`## ${heading}`, "", ...items, "");
  };
  const byStatus = (summary: string, statuses: string[], withDetail: boolean) =>
    report.datasets.filter(d => d.summary === summary).flatMap(d => [
      `- **${d.topic_en}**`,
      ...d.files.filter(f => statuses.includes(f.status)).map(f => `  - ${f.official_filename}${withDetail && f.detail ? ` — ${f.detail}` : ""}`),
    ]);

  section("New data", byStatus("new", ["changed"], false));
  section("Needs attention", byStatus("attention", ["not_listed", "unreachable"], true));
  section("Waiting for the owner's computer", byStatus("waiting_on_device", ["needs_device"], false));
  const today = dayNumber(report.checked_at);
  section("Announced but not seen yet", report.datasets.filter(d => d.summary === "quiet").flatMap(d =>
    d.releases.filter(r => dayNumber(r.date) <= today && today - dayNumber(r.date) <= 14).map(r => `- ${d.topic_en}: ${r.title}, ${r.date}`)));
  lines.push(`${report.datasets.filter(d => d.summary === "quiet").length} datasets quiet.`);
  return `${lines.join("\n")}\n`;
}
