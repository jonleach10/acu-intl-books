// Which years' inboxes a run reads (#402): the asked-for year alone, or the rule's. Synthetic data only.
import { describe, expect, it, vi } from "vitest";
import { fakePorts } from "../src/sandbox/fakes/ports";
import { findInboxYears } from "../src/tools/receipts-inbox/inboxes";
import { DEMO_PROGRAM } from "./helpers/log-rows";

const pathOf = (year: number) => [`${year} Demo Finances`, "Receipts inbox"];
const today = { year: 2027, month: 1, day: 4 };

describe("findInboxYears", () => {
  it("gives the year asked for alone, without looking for a folder, and the rule's years when none is", async () => {
    const { drive } = fakePorts(DEMO_PROGRAM, { now: new Date("2027-01-04T12:00:00") });
    drive.addPath(pathOf(2026));
    drive.addPath(pathOf(2027));
    const find = vi.spyOn(drive, "findFolder");

    expect(await findInboxYears(drive, pathOf, today, 2026)).toEqual([2026]);
    expect(find).not.toHaveBeenCalled();
    expect(await findInboxYears(drive, pathOf, today)).toEqual([2027, 2026]);
  });
});
