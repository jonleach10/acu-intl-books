// Google when it can't be reached, as its real client says so: an error as long as the real one, whose text holds the
// whole address asked for, the spreadsheet's ID included. A test holds it beside the real client's
// (tests/google-down.test.ts), so what a scene or a test shows with it is what the admin would see.

/** What the client was asking for, and the network's own error under it. */
export function googleDown(spreadsheetId: string, code = "ENOTFOUND"): Error {
  const url =
    `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}?ranges=%27%282%29%20February%202026%27` +
    "&includeGridData=true&fields=sheets.data%28rowData.values%28formattedValue%2Chyperlink%2CuserEnteredValue" +
    "%28formulaValue%2CnumberValue%29%2CtextFormatRuns.format.link.uri%2CchipRuns.chip.richLinkProperties.uri%29%29";
  const message = `request to ${url} failed, reason: getaddrinfo ${code} sheets.googleapis.com`;
  const cause = Object.assign(new Error(message), { name: "FetchError", type: "system", code, errno: code });
  return Object.assign(new Error(message, { cause }), { code, config: { url }, response: undefined });
}
