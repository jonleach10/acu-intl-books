// npm run guard -- <command>
//
// The real-data checks; the commands are main in cli.ts, the real ports and paths in real-ports.ts.

import { main } from "./cli";
import { realPaths, realPorts } from "./real-ports";

try {
  const result = await main(process.argv.slice(2), realPorts, realPaths());
  process.stdout.write(result.output);
  process.exitCode = result.exitCode;
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 2;
}
