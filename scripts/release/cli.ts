// npm run release's modes, over ports: --dry-run builds and checks, --publish publishes (publish.ts), --rehearsal
// builds a rehearsal (rehearse.ts) and --serve offers the built ones on this Mac (serve.ts). One of them must be asked
// for, so the command alone never publishes, and a rehearsal is never published. Returns the exit code.

import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import type { BuildOptions, BuiltRelease } from "./archive";
import type { RehearsalRequest } from "./rehearse";
import { SERVE_PORT, type ServeRequest } from "./serve";

export interface ReleaseCli {
  root: string;
  /** The app's public repo, or null while none is named (releases-repo.ts). */
  repo: string | null;
  build(opts: BuildOptions): BuiltRelease;
  publish(repo: string | null): Promise<void>;
  rehearse(request: RehearsalRequest): Promise<void>;
  /** Resolves once it listens; it goes on until the process ends. */
  serve(request: Omit<ServeRequest, "log">): Promise<void>;
  log(line: string): void;
  error(line: string): void;
}

const USAGE = [
  "Say which:",
  "  npm run release -- --dry-run [--out <dir>]",
  "  npm run release -- --rehearsal --client <file> --my-drive <folder> [--as <version>] [--lists] [--out <dir>]",
  "  npm run release -- --serve [--latest <version>] [--port <n>] [--from <dir>]",
  "  npm run release -- --publish",
].join("\n");

const MODES = ["dry-run", "publish", "rehearsal", "serve"] as const;
type Mode = (typeof MODES)[number];

/** The other flags each mode takes. */
const TAKES: Readonly<Record<Mode, readonly string[]>> = {
  "dry-run": ["out"],
  publish: [],
  rehearsal: ["client", "my-drive", "as", "lists", "out"],
  serve: ["latest", "port", "from"],
};

export async function main(argv: readonly string[], cli: ReleaseCli): Promise<number> {
  try {
    const { values: args } = parseArgs({
      args: [...argv],
      options: {
        "dry-run": { type: "boolean" },
        publish: { type: "boolean" },
        rehearsal: { type: "boolean" },
        serve: { type: "boolean" },
        client: { type: "string" },
        "my-drive": { type: "string" },
        as: { type: "string" },
        lists: { type: "boolean" },
        out: { type: "string" },
        latest: { type: "string" },
        port: { type: "string" },
        from: { type: "string" },
      },
    });
    const given = Object.keys(args);
    if (args.publish && (args.rehearsal || args.serve)) throw new Error("A rehearsal is never published.");
    const mode = MODES.filter((m) => given.includes(m));
    if (mode.length !== 1 || given.some((flag) => flag !== mode[0] && !TAKES[mode[0]!].includes(flag)))
      throw new Error(USAGE);
    // Kept in a folder of their own, which git ignores, apart from a dry run's.
    const rehearsals = resolve(args.out ?? args.from ?? join("release-output", "rehearsals"));
    switch (mode[0]!) {
      case "dry-run":
        dryRun(resolve(args.out ?? "release-output"), cli);
        break;
      case "publish":
        await cli.publish(cli.repo);
        break;
      case "rehearsal":
        if (args.client === undefined || args["my-drive"] === undefined)
          throw new Error("A rehearsal needs --client, the test account's own, and --my-drive, the demo folder.");
        await cli.rehearse({
          client: resolve(args.client),
          myDriveFolderName: args["my-drive"],
          as: args.as ?? null,
          lists: args.lists === true,
          out: rehearsals,
        });
        break;
      case "serve":
        await cli.serve({ from: rehearsals, latest: args.latest ?? null, port: portOf(args.port) });
        break;
    }
    return 0;
  } catch (err) {
    cli.error(err instanceof Error ? err.message : String(err));
    return 1;
  }
}

function portOf(text: string | undefined): number {
  const port = text === undefined ? SERVE_PORT : /^\d+$/.test(text) ? Number(text) : NaN;
  if (!(port >= 1024 && port <= 65535)) throw new Error("--port must be a whole number from 1024 to 65535.");
  return port;
}

function dryRun(out: string, cli: ReleaseCli): void {
  const built = cli.build({ root: cli.root, commit: "HEAD", out, log: cli.log });
  cli.log("");
  cli.log(`Release ${built.version} (dry run), Node ${built.node}`);
  cli.log(`  ${built.archive}`);
  cli.log(`  ${built.files} files, ${(built.bytes / 1024 / 1024).toFixed(1)} MB, sha256 ${built.sha256}`);
  cli.log(`  ${built.releaseJson}`);
  cli.log("Checks passed. Nothing was published.");
}
