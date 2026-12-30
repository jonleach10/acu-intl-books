/**
 * Does `work` for every item, up to `lanes` at a time, and gives the results in the items' order, whichever ends first.
 * When one throws, no other starts; the ones under way end first, so nothing of theirs is left open, and then it throws.
 */
export async function sideBySide<T, R>(
  items: readonly T[],
  lanes: number,
  work: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = [];
  let next = 0;
  const lane = async () => {
    while (next < items.length) {
      const at = next++;
      try {
        results[at] = await work(items[at]!);
      } catch (err) {
        next = items.length;
        throw err;
      }
    }
  };
  const ended = await Promise.allSettled(Array.from({ length: lanes }, lane));
  for (const one of ended) if (one.status === "rejected") throw one.reason;
  return results;
}
