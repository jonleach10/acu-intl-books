// The app's one public repo, as "owner/name": its code, its production branch, its tags and its releases. Naming it,
// or another one, is a one-way door (CLAUDE.md, door 9): from then on support can publish there. While it is null
// `npm run release -- --publish` refuses before it asks anything. launcher/install.sh names the same repo, and the
// checkout's origin is that repo; publishing refuses when either isn't.

export const RELEASES_REPO: string | null = "jonleach10/acu-intl-books";
