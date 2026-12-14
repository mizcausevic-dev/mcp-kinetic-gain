// Bound decoded tool arguments before schema validation or handler traversal.
// Transport-level frame limits must still be enforced by the host.
export function withinInputBudget(args: unknown): boolean {
  const maxBytes = 1_048_576;
  const pending = [{ value: args, depth: 0 }];
  let nodes = 1;
  let bytes = 0;
  while (pending.length) {
    const { value, depth } = pending.pop()!;
    if (depth > 32) return false;
    if (typeof value === "object" && value !== null) {
      for (const key in value) {
        if (!Object.hasOwn(value, key)) continue;
        if (++nodes > 16_384 || key.length > 256) return false;
        bytes += Buffer.byteLength(key);
        pending.push({ value: (value as Record<string, unknown>)[key], depth: depth + 1 });
      }
    } else if (typeof value === "string") {
      if (value.length > maxBytes) return false;
      bytes += Buffer.byteLength(value);
    }
    if (bytes > maxBytes) return false;
  }
  return Buffer.byteLength(JSON.stringify(args)) <= maxBytes;
}
