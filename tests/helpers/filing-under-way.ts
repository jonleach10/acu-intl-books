// The whole app with one receipt's filing on its way, for the tests of what the admin can do on the other pages meanwhile.
// Made-up data only.

import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import type { ReactElement } from "react";
import { scan, waits } from "./receipts-pile";

export const FILING = "/api/scans/Bakery/file";
export const STILL_SAVING = "1 receipt is still being saved. Try again once it is.";

/** Files it on the Receipts page and goes to another one, by its link's name. `filed` answers the filing. */
export async function filingUnderWay(
  app: ReactElement,
  answers: Record<string, (body: never) => Response | Promise<Response>>,
  page: RegExp,
): Promise<{ user: UserEvent; filed: () => Promise<void> }> {
  let answer!: (res: Response) => void;
  answers["GET /api/scans"] = () => Response.json({ receipts: [waits("Bakery")], waiting: 0, missing: null });
  answers["GET /api/scans/Bakery"] = () => Response.json(scan("Bakery"));
  answers[`POST ${FILING}`] = () => new Promise((resolve) => (answer = resolve));
  const user = userEvent.setup();
  render(app);
  await user.click(await screen.findByRole("link", { name: /^Receipts/ }));
  fireEvent.load(await screen.findByAltText("The receipt"));
  const yes = await screen.findByRole("button", { name: "Yes, File It" });
  // A click does nothing until the receipt can be filed.
  await waitFor(async () => {
    await user.click(yes);
    screen.getByRole("button", { name: "1 receipt is still being saved" });
  });
  await user.click(screen.getByRole("link", { name: page }));
  return { user, filed: () => act(async () => answer(Response.json({ change: "c1" }))) };
}
