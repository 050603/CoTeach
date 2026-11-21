/** Drop the typesetting command, including a balanced tag argument. TeX
 * row separators and numbers inside the actual mathematics stay intact. */
export function withoutEquationTags(latex: string): string {
  const commands = /\\(?:\\|tag\*?\s*\{)/gu;
  const parts: string[] = [];
  let retainedFrom = 0;
  for (let match = commands.exec(latex); match; match = commands.exec(latex)) {
    if (match[0] === '\\\\') continue;
    let depth = 1;
    let end = commands.lastIndex;
    while (end < latex.length && depth) {
      const char = latex[end++];
      if (char === '\\') end++;
      else if (char === '{') depth++;
      else if (char === '}') depth--;
    }
    if (depth) break; // Leave incomplete input to the existing TeX renderer.
    parts.push(latex.slice(retainedFrom, match.index));
    retainedFrom = end;
    commands.lastIndex = end;
  }
  return parts.length ? parts.join('') + latex.slice(retainedFrom) : latex;
}
