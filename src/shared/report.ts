// Small Markdown builder for run reports written to the Claude Reports folder. What it gives out is scrubbed of
// bank identifiers (ADR 0002), whatever the tool put in: a report never holds one.

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { scrubReportText } from "./bank-ids";

export class MarkdownReport {
  private readonly lines: string[] = [];

  heading(level: 1 | 2 | 3, text: string): this {
    this.blank();
    this.lines.push(`${"#".repeat(level)} ${text}`, "");
    return this;
  }

  paragraph(text: string): this {
    this.lines.push(text, "");
    return this;
  }

  bullets(items: readonly string[]): this {
    if (items.length === 0) return this;
    this.lines.push(...items.map((i) => `- ${i}`), "");
    return this;
  }

  table(headers: readonly string[], rows: readonly (readonly (string | number)[])[]): this {
    if (rows.length === 0) return this;
    const cell = (v: string | number) => String(v).replaceAll("|", "\\|").replaceAll("\n", " ");
    this.lines.push(
      `| ${headers.map(cell).join(" | ")} |`,
      `| ${headers.map(() => "---").join(" | ")} |`,
      ...rows.map((r) => `| ${r.map(cell).join(" | ")} |`),
      "",
    );
    return this;
  }

  /** The report's Markdown, scrubbed of bank identifiers (`scrubReportText`). */
  toString(): string {
    return scrubReportText(
      this.lines
        .join("\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim() + "\n",
    );
  }

  /** Writes the report and returns its path. */
  write(dir: string, fileName: string): string {
    mkdirSync(dir, { recursive: true });
    const path = join(dir, fileName);
    writeFileSync(path, this.toString());
    return path;
  }

  private blank(): void {
    if (this.lines.length > 0 && this.lines.at(-1) !== "") this.lines.push("");
  }
}

/** Today as YYYY-MM-DD in local time, for report file names. */
export function todayIso(now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}
