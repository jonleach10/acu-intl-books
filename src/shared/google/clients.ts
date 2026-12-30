// The one maker of googleapis clients: Drive v3, Sheets v4 and Gmail v1 for one sign-in. The wrappers (drive.ts,
// sheets.ts, gmail.ts) and every place that calls googleapis itself build their clients here.
//
// With no target, every request goes to Google's hosts. A test gives a target, the loopback address of the Google
// stand-in (tests/google-stand-in/): its rootUrl goes on all three clients, and `upload` carries it to a media upload
// call too, since googleapis takes an upload's address only from the call's own options (googleapis-common 9.3.1,
// apirequest.js). The target comes only from callers' code: never from an environment variable, config.json or a file,
// so nothing outside the code can point the app somewhere else.
//
// Each API is imported by its own path: plain "googleapis" loads every Google API, and the type check then reads
// millions of lines. The paths name a file, with .js, because a release runs on plain Node, which looks for no index.

import { drive, type drive_v3 } from "googleapis/build/src/apis/drive/index.js";
import { gmail, type gmail_v1 } from "googleapis/build/src/apis/gmail/index.js";
import { sheets, type sheets_v4 } from "googleapis/build/src/apis/sheets/index.js";
import type { OAuth2Client } from "google-auth-library";
import { TIME_LIMITS, timeLimit, type TimeLimits } from "./time-limits";

/** Where the clients send their requests instead of Google: the stand-in's loopback address. Tests only. */
export interface GoogleTarget {
  /** The API root, such as `http://127.0.0.1:<port>/`. */
  rootUrl: string;
  /** Where a token refresh goes (getAuthClient's `tokenUrl`); Google's token endpoint when absent. */
  tokenUrl?: string;
  /** Shorter time limits than the app's own (TIME_LIMITS). */
  limits?: TimeLimits;
}

export interface GoogleClients {
  drive: drive_v3.Drive;
  sheets: sheets_v4.Sheets;
  gmail: gmail_v1.Gmail;
  /** The options every media upload call takes as its second argument: the target's rootUrl, or none. */
  upload: { rootUrl?: string };
}

/**
 * The three clients for one sign-in, sending to the target when there is one. Each request has a time limit
 * (time-limits.ts), a media upload's too. Only a GET is ever sent again by the client itself, which does so for a PUT and
 * a DELETE too unless told: any other call may have been carried out though its answer never came.
 */
export function googleClients(auth: OAuth2Client, target?: GoogleTarget): GoogleClients {
  const rootUrl = target === undefined ? undefined : withSlash(target.rootUrl);
  const at = rootUrl === undefined ? {} : { rootUrl };
  const opts = {
    auth,
    adapter: timeLimit(target?.limits ?? TIME_LIMITS),
    retryConfig: { httpMethodsToRetry: ["GET"] },
    ...at,
  };
  return {
    drive: drive({ version: "v3", ...opts }),
    sheets: sheets({ version: "v4", ...opts }),
    gmail: gmail({ version: "v1", ...opts }),
    upload: { ...at },
  };
}

/** googleapis joins paths onto the root, so the root ends in a slash. */
function withSlash(url: string): string {
  return url.endsWith("/") ? url : `${url}/`;
}
