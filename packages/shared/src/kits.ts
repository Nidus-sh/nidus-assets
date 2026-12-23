/** One picker per physical asset. A scanned tag may be outside the short list. */
export function kitCart<A extends string, S extends string, L extends string>(
  kit: {
    assets: { label: string; quantity: number; options: { id: A; label: string }[] }[];
    stock: { label: string; stockItemId: S; quantity: number; locations: { id: L; label: string }[] }[];
  },
  picks: Record<number, { id: A; label: string } | undefined>,
  sources: Record<string, L | undefined>,
) {
  const slots = kit.assets.flatMap((line, index) =>
    Array.from({ length: line.quantity }, (_, unit) => ({
      line: index,
      label: line.quantity === 1 ? line.label : `${line.label} (${unit + 1} of ${line.quantity})`,
      options: line.options,
    })),
  );
  const picked = new Set(Object.values(picks).map((pick) => pick?.id));
  const assets = slots.map((slot, i) => {
    const choice = picks[i];
    const options = slot.options.filter((option) => !picked.has(option.id));
    return { ...slot, choice, options: choice ? [choice, ...options] : options };
  });
  const stock = kit.stock.map((line) => {
    const source = sources[line.stockItemId];
    const location = source
      ? line.locations.find((row) => row.id === source)
      : line.locations.length === 1
        ? line.locations[0]
        : undefined;
    return { ...line, location };
  });
  const assetIds = assets.flatMap((row) => (row.choice ? [row.choice.id] : []));
  const issues = stock.flatMap((row) =>
    row.location ? [{ stockItemId: row.stockItemId, quantity: row.quantity, fromLocationId: row.location.id }] : [],
  );
  const ready = new Set(assetIds).size === assets.length && issues.length === stock.length;
  return { assets, stock, checkout: ready ? { assetIds, stock: issues } : null };
}
