/**
 * An error whose text the app wrote for the person who reads it, with nothing of another error's in it. A screen may
 * show it. Any other error's text stays off the screens and out of the server's log: Google's client puts the whole
 * address it asked for in its message, a spreadsheet's ID included.
 */
export class PlainError extends Error {}
