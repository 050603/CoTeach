/** Acorn is already vendored by the pinned Next runtime. Keep this limited to
 * the parser API used by static generated-interaction contract inspection. */
declare module 'next/dist/compiled/acorn/acorn.js' {
  const acorn: { parse(source: string, options: { ecmaVersion: 'latest'; sourceType: 'script' | 'module'; allowReturnOutsideFunction?: boolean }): unknown };
  export default acorn;
}
