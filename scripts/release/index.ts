// npm run release -- --dry-run [--out <dir>]
// npm run release -- --rehearsal --client <file> --my-drive <folder> [--as <version>] [--lists] [--out <dir>]
// npm run release -- --serve [--latest <version>] [--port <n>] [--from <dir>]
// npm run release -- --publish
//
// --dry-run builds the app's release archive from HEAD and checks it (#78, plan 78 §4.1), into release-output/ by
// default: acu-intl-books-<version>.tar.gz and release.json. It publishes nothing. Commit first: it builds from git, not
// the working tree.
// --rehearsal builds HEAD as a rehearsal on the demo world (rehearse.ts), into release-output/rehearsals/<version>/, and
// --serve offers the built ones on this Mac only (serve.ts), until Ctrl-C. Neither publishes. docs/install.md has the
// steps.
// --publish is support's step, in a checkout on production of the app's one public repo: it builds production's head,
// asks support to type the version, then tags it on origin and uploads the release there (publish.ts). It refuses until
// that repo is named (releases-repo.ts).
// A thin entry point: main (cli.ts) does the work.

import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { buildRelease } from "./archive";
import { main } from "./cli";
import { publishRelease } from "./publish";
import { commandLineClient, realPublishPorts } from "./publish-ports";
import { buildRehearsal } from "./rehearse";
import { RELEASES_REPO } from "./releases-repo";
import { serveRehearsals } from "./serve";

const root = resolve(import.meta.dirname, "../..");
const log = (line: string): void => console.log(line);

process.exitCode = await main(process.argv.slice(2), {
  root,
  repo: RELEASES_REPO,
  build: (opts) => buildRelease(opts),
  publish: (repo) => publishRelease(repo, realPublishPorts(root, log)),
  rehearse: (request) =>
    buildRehearsal(request, {
      root,
      log,
      lists: () => realPublishPorts(root, log).lists(),
      build: (opts) => buildRelease(opts),
      readText: (path) => readFile(path, "utf8").catch(() => null),
      commandLineClient,
    }),
  serve: async (request) => void (await serveRehearsals({ ...request, log })),
  log,
  error: (line) => console.error(line),
});
