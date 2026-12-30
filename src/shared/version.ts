// The tool's version, from package.json: the log's `Version` column.

import pkg from "../../package.json";

export const VERSION: string = pkg.version;
