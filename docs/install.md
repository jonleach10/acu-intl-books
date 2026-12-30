# Installing the app

How ACU Int'l Books gets onto a Mac. The admin's own command comes here with the first release, which waits for the rehearsal below to pass.

## Publish a release

The app has one public repo of its own: its code, its `production` branch, each version's tag and its releases are all there. Nothing can be published until support names that repo in the code (`scripts/release/releases-repo.ts` and `launcher/install.sh`).

`main` takes the PRs. The one with a new version gives `package.json` the version and `CHANGES.md` its notes. Then support, in a checkout of that repo on `production`:

1. Moves `production` to the commit of `main` to publish. Here, the newest:

   ```sh
   git pull --ff-only origin main
   git push origin production
   ```

2. Publishes it:

   ```sh
   npm run release -- --publish
   ```

It builds and checks that commit first. Then it says what goes where, and waits until you type the version: anything else stops it, with nothing new in public. It needs a terminal for that, and no flag skips it. Only then does it put the version's tag on it, and right after that the release, so a build that fails leaves nothing new in public. When a step fails, it says what is public now and gives the commands. After most failures, run the same command again: it builds again and uses the tag that is there. A version that has a release is never published again: the next one needs a new version. So does code that changes once the version's tag is public.

Stopped with Ctrl-C at the question, it removes its build, and nothing new is public. Stopped with Ctrl-C anywhere else, it can't say what is public, and leaves its build in the Mac's temp folder. Run the same command again: it says where things stand, or goes on. Publish from one window at a time.

## Rehearse an install

A rehearsal is the app as the admin will get it, on the demo world: support installs it, updates it, rolls it back and removes it on their own Mac. Nothing is published, and nothing leaves the Mac but the app's own requests to Google as the test account, and the downloads of Node and Chromium that any install makes. Chromium is about 285 MiB: the browser of the Amazon window, and the hidden one that prints emails.

It doesn't replace the run on the test copies that `CLAUDE.md` asks for before a release reaches the admin. A rehearsal opens only the demo world and refuses the test copies, so a release needs both.

It has names of its own, so it sits beside the real app and never touches it:

|                     | The real app                                    | A rehearsal                                               |
| ------------------- | ----------------------------------------------- | --------------------------------------------------------- |
| The app             | `~/Applications/ACU Intl Books.app`             | `~/Applications/ACU Intl Books Rehearsal.app`             |
| Everything it keeps | `~/Library/Application Support/ACU Intl Books/` | `~/Library/Application Support/ACU Intl Books Rehearsal/` |

### Before you start

- The demo world, made with `npm run demo:setup` in the test account's My Drive (`docs/sandbox.md`). You need its folder's name.
- The test account's own Desktop OAuth client, as the JSON file Google Cloud gives. Never one of the program's two, which refuse that account. The build refuses the app's by its file's name, `app-oauth-client.json`, and the command line's by comparing the two, whatever the file is called. It says so when it can't read the command line's to compare.
- A checkout with the version to rehearse committed. A rehearsal is built from `HEAD`, not from the files as they are.
- The real app closed, if this Mac has it: click Quit in its sidebar. In one browser, opening either app signs the other's page out. Opening it again from the Dock signs it back in.

### Build two versions

```sh
npm run release -- --rehearsal --client <file> --my-drive "<folder>"
npm run release -- --rehearsal --client <file> --my-drive "<folder>" --as <next version>
```

The first is the commit's own version. The second is the same app under the next version, with a made-up note, so there is an update to take. Each takes a few minutes and goes in `release-output/rehearsals/<version>/`, which git ignores.

Add `--lists` to check the files against the real-data lists, as a published release is. They are read where publishing reads them, on support's Mac, whichever checkout this runs in. A false hit then shows before the day of the release.

### Install

1. In a Terminal window, offer the first version, and leave it running:

   ```sh
   npm run release -- --serve --latest <first version>
   ```

2. Paste the command it prints in a second window. It ends with Finder showing ACU Intl Books Rehearsal.
3. Open ACU Intl Books Rehearsal. Sign in to Google as the test account, pick the demo world's tool spreadsheet, and choose Later for Amazon: the test account has none.
4. Check that the months show the demo world, then start a run.

### Update

1. Click Quit in the app's sidebar.
2. Press Ctrl-C in the first window, then offer the next version:

   ```sh
   npm run release -- --serve --latest <next version>
   ```

3. Open the app. It says that it is updating, then shows the made-up note. It asks for nothing again: the sign-in and the pick are as they were.

### Roll back

Do the same with the first version as the latest. The app opens at once, with no download, and says that it went back.

To see what a Mac with no connection to the releases does, click Quit in the app's sidebar, press Ctrl-C in the first window, then open the app: it starts as it is. An app that is still running only opens its page again, and doesn't look for a release.

### What it refuses

- A tool spreadsheet that is production's, or the program's test copy's. It says which, and picks nothing.
- To start from any folder but its own, or with a `rehearsal.json` that names no folder.
- A real release. The real app's scripts refuse a rehearsal the same way.
- A port that is in use: give another with `--port`. An installed rehearsal looks for updates at the port it was installed from, so paste the new command after a change.

A version that is installed already isn't downloaded again. To try another build, give it a new version with `--as`.

### Remove it

1. Click Quit in the app's sidebar, and press Ctrl-C in the window that offers it.
2. Remove the app and everything it kept. Check that each path ends in `Rehearsal` or `Rehearsal.app` before you press Return: without that word, they are the real app's.

   ```sh
   rm -rf "$HOME/Applications/ACU Intl Books Rehearsal.app"
   rm -rf "$HOME/Library/Application Support/ACU Intl Books Rehearsal"
   ```

3. Drag its icon out of the Dock, if you put it there.
4. In the checkout, remove the builds, which hold the test account's client:

   ```sh
   rm -rf release-output/rehearsals
   ```

5. To end its access to the test account, sign in to that account, open its [connections](https://myaccount.google.com/connections) and remove the client. This ends every sign-in made with that client.

The demo world stays in the test account's Drive, as the runs left it.
