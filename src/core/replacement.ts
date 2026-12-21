export type Replacement = { tag: string; attributes: Map<string, string> };

/** Fold only enumerated controls, never custom data, names or IDs. */
export function selectorValue(tag: string, attribute: string, value: string) {
  return attribute === 'role' || (attribute === 'type' && (tag === 'input' || tag === 'button'))
    ? value.replace(/[A-Z]/g, (c) => c.toLowerCase())
    : value;
}

/** A native JSX tag plus zero or more literal attribute tests. */
export function parseReplacement(selector: string): Replacement | undefined {
  const tag = /^[a-z][\w-]*/.exec(selector)?.[0];
  if (!tag) return;

  const attributes = new Map<string, string>();
  const attribute = /\[([a-zA-Z_][\w:-]*)=(?:"([^"]*)"|'([^']*)'|([\w.:-]+))\]/y;
  attribute.lastIndex = tag.length;
  while (attribute.lastIndex < selector.length) {
    const match = attribute.exec(selector);
    if (!match?.[1] || attributes.has(match[1])) return;
    attributes.set(match[1], selectorValue(tag, match[1], match[2] ?? match[3] ?? match[4]!));
  }
  return { tag, attributes };
}
