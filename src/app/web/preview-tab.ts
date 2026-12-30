// The new tab a form's preview opens in. The PDF is the answer to a POST, so no address of the app's shows it: the tab gets
// an address the browser makes for the file itself, in this page's memory alone, which is freed afterwards.

/** How long the address stays, once the tab has it: the file comes from memory, so that is long enough to open it. */
export const ADDRESS_MS = 60_000;

export interface PreviewTab {
  show: (pdf: Blob) => void;
  close: () => void;
}

/**
 * Opens the tab with `words` in it until the PDF is there. Only in the click itself, before anything is waited for: later
 * the browser takes it for a pop-up. Null when the browser doesn't open one.
 */
export function openPreviewTab(words: string): PreviewTab | null {
  const tab = window.open("", "_blank");
  if (tab === null) return null;
  tab.document.title = words;
  tab.document.body.textContent = words;
  return {
    show: (pdf) => {
      if (tab.closed) return;
      const address = URL.createObjectURL(pdf);
      tab.location.replace(address);
      setTimeout(() => URL.revokeObjectURL(address), ADDRESS_MS);
    },
    close: () => tab.close(),
  };
}
