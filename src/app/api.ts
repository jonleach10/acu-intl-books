// What the app's API sends the screens. Types only, so the screens (built by Vite, with the DOM's types) and the
// server (Node's) share them; the files in src/app/api/ import only each other's types. Every amount and date is
// already in the program's format: the screens show these strings as they are and work nothing out.
//
// One type file per feature in src/app/api/, re-exported here, so every import of this file keeps working. A new
// feature adds its file and one line below.

export type * from "./api/months";
export type * from "./api/finished-years";
export type * from "./api/items";
export type * from "./api/cash";
export type * from "./api/cash-waiting";
export type * from "./api/lines";
export type * from "./api/receipts";
export type * from "./api/cash-receipt";
export type * from "./api/forms";
export type * from "./api/runs";
export type * from "./api/amazon";
export type * from "./api/lifetime";
export type * from "./api/setup";
export type * from "./api/problems";
export type * from "./api/log";
export type * from "./api/undo";
export type * from "./api/rules";
export type * from "./api/rule-offer";
export type * from "./api/import-preview";
export type * from "./api/finish-import";
export type * from "./api/claude-state";
export type * from "./api/settings";
