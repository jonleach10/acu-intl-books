// The app's names. What can't import these spells them out, and tests/app-name.test.ts holds each to them: package.json,
// the page's title, the icon, and the launcher's scripts. After the first install, APP_FOLDER and APP_ID can't change: a
// Mac would look for its sign-ins, or for its next update, under the old name.

/** The name a person reads. Its apostrophe ends a quoted text in a shell, and no path or file name has it. */
export const APP_NAME = "ACU Int'l Books";

/** The name on a disk or a Drive: the home in Application Support, the app in Applications. */
export const APP_FOLDER = "ACU Intl Books";

/** The name in one word: package.json's, and the release archive's before its version. */
export const APP_ID = "acu-intl-books";
