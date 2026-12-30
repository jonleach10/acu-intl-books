// The IDs the app gives to what it makes in Drive, kept from one try to the next. Drive's search may not show a new
// folder or file at once, and an answer can get lost, so a second try that only looked by name would make a second one.
// Drive makes only one of an ID. The problem reports use it, and the click that files a receipt.

import { IdTakenError } from "./google-errors";
import type { DrivePorts } from "./ports";

interface Named {
  /** What its ID is kept under. */
  key: string;
  name: string;
  parent: string;
}
/** The folder or a file to make. */
interface ToMake extends Named {
  make: (id: string) => Promise<unknown>;
}

/**
 * The Drive ID given to each folder and file that Drive's list hasn't shown yet. The next try gives the same one,
 * so an earlier try that lands late, before this one or after, is the same file or is refused. One that was made keeps
 * its ID here too: Drive's list may not show a new file at once.
 */
export class GivenIds {
  private readonly unseen = new Map<string, { id: string; parent: string }>();

  /**
   * Makes it with its ID, and gives that. When Drive says the ID is taken, an earlier try made it: that counts only while
   * it is still where it was put. In the trash, moved or renamed, the ID is given up, with those of what was put in it,
   * and this try fails; the next has a new one. `goOn` throws when the admin has been answered.
   */
  async make(drive: DrivePorts, goOn: () => void, { key, name, parent, make }: ToMake): Promise<string> {
    const id = this.unseen.get(key)?.id ?? (await drive.generateIds(1))[0]!;
    goOn();
    this.unseen.set(key, { id, parent });
    try {
      await make(id);
    } catch (err) {
      if (!(err instanceof IdTakenError)) throw err;
      if ((await whereIs(drive, id, name, parent)) !== "there") {
        this.giveUp(key, id);
        throw new Error("What an earlier try made isn't where it was put", { cause: err });
      }
    }
    return id;
  }

  /** What an earlier try made, while Drive's list doesn't show it; null when none did, or when it isn't there any more. */
  async made(drive: Pick<DrivePorts, "getFile">, { key, name, parent }: Named): Promise<string | null> {
    const given = this.unseen.get(key);
    if (given === undefined) return null;
    const is = await whereIs(drive, given.id, name, parent);
    if (is === "there") return given.id;
    // One that Drive does not have may still land. One in the trash, moved or renamed never comes back as this.
    if (is === "elsewhere") this.giveUp(key, given.id);
    return null;
  }

  /** The next one gets a new ID, and so does what was put in this one. */
  private giveUp(key: string, id: string): void {
    for (const [other, given] of this.unseen) if (other === key || given.parent === id) this.unseen.delete(other);
  }

  /** Drive's list shows it, so another one, if this is ever removed, gets an ID of its own. */
  seen(what: string): void {
    this.unseen.delete(what);
  }
}

/** Whether it is where it was put, by this name. "gone": Drive does not have it, not yet or not any more. Throws when Drive can't say. */
async function whereIs(
  drive: Pick<DrivePorts, "getFile">,
  id: string,
  name: string,
  parent: string,
): Promise<"there" | "elsewhere" | "gone"> {
  try {
    const file = await drive.getFile(id);
    const isThere = !file.trashed && file.name === name && (file.parents ?? []).includes(parent);
    return isThere ? "there" : "elsewhere";
  } catch (err) {
    if ((err as { status?: unknown } | null)?.status === 404) return "gone";
    throw err;
  }
}
