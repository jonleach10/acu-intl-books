// The demo data as files, by path relative to a folder: what a run can write out to look at, and what
// "the same seed gives the same bytes" is checked on. Pure: it names and encodes, it writes nothing.

import type { DemoData } from "./types";

export function demoFiles(data: DemoData): Record<string, Uint8Array> {
  const files: Record<string, Uint8Array> = {};
  const text = (path: string, body: string): void => {
    files[path] = new TextEncoder().encode(body);
  };
  const json = (path: string, body: unknown): void => text(path, `${JSON.stringify(body, null, 2)}\n`);

  json("demo-config.json", { profile: data.profile, seed: data.seed, ...data.config });
  text(`bank/${data.bank.fileName}`, data.bank.text);
  json("aliases.json", data.aliases);
  json("sheet.json", data.sheet);
  for (const scan of data.scans) files[`scans/${scan.folder}/${scan.name}`] = scan.bytes;
  for (const record of data.records) {
    files[`records/${record.name}`] = record.bytes;
    json(`records/${record.name.replace(/\.pdf$/, "")}.spec.json`, record.spec);
  }
  json("gmail/messages.json", {
    label: data.gmail.label,
    messages: data.gmail.messages.map((m) => ({
      id: m.id,
      payload: m.payload,
      attachments: Object.fromEntries(Object.keys(m.attachments).map((id) => [id, `attachments/${m.id}/${id}.pdf`])),
    })),
  });
  for (const m of data.gmail.messages) {
    for (const [id, bytes] of Object.entries(m.attachments)) files[`gmail/attachments/${m.id}/${id}.pdf`] = bytes;
  }
  for (const [path, bytes] of Object.entries(data.amazon.files)) files[`amazon-recording/${path}`] = bytes;
  json("documents.json", data.documents);
  json("planted.json", data.planted);
  return files;
}
