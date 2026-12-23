/** Validate syntax first, then check keys that JSON.parse would silently replace. */
export function parseJsonInput(
  text: string,
  kind: 'manifest' | 'JSON catalog' | 'baseline',
): unknown {
  const value: unknown = JSON.parse(text);
  const objects: Set<string>[] = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '{') objects.push(new Set());
    else if (text[i] === '}') objects.pop();
    else if (text[i] === '"') {
      // In valid JSON only a member name can be followed by a colon.
      const start = i;
      while (text[++i] !== '"') {
        if (text[i] === '\\') i++;
      }
      let next = i + 1;
      while (/\s/.test(text[next] ?? '')) next++;
      if (text[next] !== ':') continue;
      const keys = objects.at(-1)!;
      const name: string = JSON.parse(text.slice(start, i + 1));
      if (keys.has(name)) {
        const lines = text.slice(0, start).split(/\r\n?|\n/);
        throw new Error(
          'Duplicate key in ' +
            kind +
            ' at line ' +
            lines.length +
            ', column ' +
            (lines.at(-1)!.length + 1) +
            '. Keep one definition.',
        );
      }
      keys.add(name);
    }
  }
  return value;
}
