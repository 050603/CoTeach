// Only an argument-free change handler that immediately reads its own
// editor and clears a different field of the same state object. Handlers
// that can already inspect change metadata keep ownership of their logic.
export function invalidatingEditor(call: string): string | undefined {
  const handler = /^([A-Za-z_]\w*)\.on\(\s*(['"])change\2\s*,\s*function\s*\(\s*\)\s*\{\s*/.exec(call);
  if (!handler || /\b(?:arguments|__maicSync)\b/.test(call)) return;
  const write = /^([A-Za-z_]\w*)\.(\w+)\s*=\s*([A-Za-z_]\w*)\.getValue\(\)(?:\.slice\(\s*0\s*,\s*\d+\s*\))?\s*;\s*\1\.(\w+)\s*=\s*null\s*;/.exec(call.slice(handler[0].length));
  if (write && write[3] === handler[1] && write[2] !== write[4]) return handler[1];
}
