// Two Macs over one Drive, loading, deciding and moving in turn as drawn, with replaced files and older loads that are still
// open. Whatever a Mac decided is on the file once it moved, or the move was refused because the other Mac changed it. It is
// read off the files themselves: a scan with a note is no excuse. Synthetic data only.

import { isDeepStrictEqual } from "node:util";
import { expect, it } from "vitest";
import { ScansChangedError } from "../src/tools/receipts-inbox/drive-scans";
import { type Manifest, type ManifestEntry, validateManifest } from "../src/tools/receipts-inbox/manifest";
import type { LoadedScans } from "../src/tools/receipts-inbox/scans";
import { readStored } from "../src/tools/receipts-inbox/stored-scan";
import { forAllAsync, type Gen } from "./helpers/property";
import {
  decide,
  entryOf,
  md5Of,
  moveTo,
  OCTOBER,
  PATHS,
  READING,
  storeWorld,
  type StoreWorld,
} from "./helpers/scan-store-world";

const FILES = 4;
const NAMES = Array.from({ length: FILES }, (_, i) => `Scan ${i}.pdf`);
const FOLDERS = [PATHS.inbox, PATHS.personal, PATHS.notBusiness, PATHS.duplicates];

type Mac = 0 | 1;
type Values = Partial<Record<keyof ManifestEntry, unknown>>;
type Step =
  /** `keep`: the load before stays open beside it, and the steps after go on with that one. */
  | { do: "load"; mac: Mac; keep: boolean }
  | { do: "decide"; mac: Mac; file: number; value: Values }
  | { do: "move"; mac: Mac; file: number; to: number }
  | { do: "replace"; file: number; content: string };

/** One decision at a time: a new one takes the place of the one before, as on a page. */
function drawValue(g: Gen, file: number): Values {
  const none = { discarded: undefined, personalCard: undefined, onSheet: undefined, duplicateOf: undefined };
  const others = [1, 2, 3].map((n) => NAMES[(file + n) % FILES]!);
  return g.pick<Values>([
    none,
    { ...none, discarded: g.pick(["Private", "A newsletter"]) },
    { ...none, personalCard: g.pick(["0007", "0042"]) },
    { ...none, onSheet: { tab: OCTOBER, row: g.int(2, 6) } },
    { ...none, duplicateOf: g.pick(others) },
    { target: { tab: OCTOBER, row: g.int(2, 6) } },
    { read: { ...READING, amount: `€${g.int(1, 9)}.00` } },
    { read: null },
  ]);
}

const drawSteps = (g: Gen): Step[] =>
  g.array(10, 24, (h): Step => {
    const mac = h.pick([0, 1] as const);
    const file = h.int(0, FILES - 1);
    const what = h.int(0, 99);
    if (what < 15) return { do: "load", mac, keep: h.bool(0.3) };
    if (what < 60) return { do: "decide", mac, file, value: drawValue(h, file) };
    if (what < 95) return { do: "move", mac, file, to: h.int(0, FOLDERS.length - 1) };
    return { do: "replace", file, content: `content ${h.int(0, 3)}` };
  });

/** The cents and the place among equal lines of each October row a decision may name. */
const LINES: Record<number, [number, number]> = { 2: [1400, 1], 3: [2000, 1], 4: [3000, 1], 5: [300, 1], 6: [300, 2] };

/** What each file is to store of what a manifest says, by file ID. */
function wantedOf(manifest: Manifest): Map<string, Record<string, unknown>> {
  const idOf = new Map(manifest.entries.map((e) => [e.driveName, e.fileId]));
  return new Map(
    manifest.entries.map((e) => [
      e.fileId,
      {
        read: e.read,
        discarded: e.discarded,
        personalCard: e.personalCard,
        duplicateOf: e.duplicateOf && idOf.get(e.duplicateOf),
        onSheet: e.onSheet && LINES[e.onSheet.row],
        target: e.target && LINES[e.target.row],
      },
    ]),
  );
}

function storedOn(w: StoreWorld, id: string): Record<string, unknown> {
  const { reading, decisions: d } = readStored(w.file(id).properties!).stored;
  return {
    read: reading?.read ?? null,
    discarded: d.discarded,
    personalCard: d.personalCard,
    duplicateOf: d.duplicateOf,
    onSheet: d.onSheet && [d.onSheet.cents, d.onSheet.place],
    target: d.target && [d.target.cents, d.target.place],
  };
}

interface Open {
  scans: LoadedScans;
  /** What the manifest said of each file when it last agreed with Drive: what differs since is this Mac's decision. */
  agreed: Map<string, Record<string, unknown>>;
  /** Each file as this load last left it. In any other state the other Mac changed it. */
  own: Map<string, string>;
}

it("loses no decision without a refusal, whatever the two do in turn", { timeout: 30_000 }, async () => {
  const seen = { moved: 0, carried: 0, refused: 0, older: 0, replaced: 0 };
  await forAllAsync({ seed: 581, runs: 200 }, drawSteps, async (steps) => {
    const w = await storeWorld();
    const ids = NAMES.map((name) => w.put(PATHS.inbox, name));
    const stores = [await w.store(), await w.store()];
    const stateOf = (id: string) =>
      JSON.stringify([w.file(id).md5Checksum, w.file(id).parents, Object.entries(w.file(id).properties!).sort()]);
    const load = async (mac: number): Promise<Open> => {
      const scans = await stores[mac]!.load();
      return { scans, agreed: wantedOf(scans.manifest), own: new Map(ids.map((id) => [id, stateOf(id)])) };
    };
    const open = [await load(0), await load(1)];
    const by = new Map(ids.map((id) => [id, "admin" as const]));

    for (const step of steps) {
      if (step.do === "load") {
        const next = await load(step.mac);
        if (step.keep) seen.older++;
        else open[step.mac] = next;
        continue;
      }
      const id = ids[step.file]!;
      if (step.do === "replace") {
        w.file(id).md5Checksum = md5Of(step.content);
        seen.replaced++;
        continue;
      }
      const { scans, agreed, own } = open[step.mac]!;
      if (entryOf(scans, id) === undefined) continue;
      if (step.do === "decide") {
        // A copy of a copy, and the like: no screen would take such a decision.
        const tried = { manifest: structuredClone(scans.manifest) };
        decide(tried, { [id]: step.value });
        try {
          validateManifest(tried.manifest);
        } catch {
          continue;
        }
        decide(scans, { [id]: step.value });
        continue;
      }

      const to = FOLDERS[step.to]!;
      if (w.file(id).parents![0] === w.fakes.drive.addPath(to)) continue;
      const [wanted, before] = [wantedOf(scans.manifest).get(id)!, agreed.get(id)];
      const decided = Object.keys(wanted).filter((key) => !isDeepStrictEqual(wanted[key], before?.[key]));
      const isOthers = (one: string): boolean => own.get(one) !== stateOf(one);
      const kept = decided.includes("duplicateOf") ? (wanted.duplicateOf as string | undefined) : undefined;
      const isChanged = isOthers(id) || (kept !== undefined && isOthers(kept));
      let carried: Record<string, string>;
      try {
        carried = await scans.propertiesOf(id, to, by);
      } catch (err) {
        expect(err).toBeInstanceOf(ScansChangedError);
        expect(isChanged).toBe(true);
        seen.refused++;
        continue;
      }
      expect(isChanged).toBe(false);
      await moveTo(w, id, to, carried);
      const stored = storedOn(w, id);
      for (const key of decided) expect([id, key, stored[key]]).toEqual([id, key, wanted[key]]);
      agreed.set(id, wanted);
      own.set(id, stateOf(id));
      seen.moved++;
      if (decided.length > 0) seen.carried++;
    }
  });
  // The worlds reach every outcome, or the property says little.
  for (const [what, times] of Object.entries(seen)) expect([what, times > 10]).toEqual([what, true]);
});
