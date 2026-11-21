/**
 * KaTeX's ordinary display math uses one non-wrapping run per relation or
 * binary operation. A function can consequently put all of its arguments in
 * a single run. Add visual break opportunities between complete arguments;
 * keep each nested expression, the original TeX and accessible MathML intact.
 */
export function allowFormulaLineBreaks(formula: HTMLElement) {
  const html = formula.querySelector('.katex-display > .katex > .katex-html');
  if (!html || html.querySelector(':scope > .katex-tag, .nobreak')) return;
  const bases = Array.from(html.children).filter(element => element.classList.contains('katex-base'));
  if (!bases.length) return;
  formula.setAttribute('data-animation-wrap-math', '');
  for (const base of bases) {
    const children = Array.from(base.children);
    const strut = children.shift();
    if (!strut?.classList.contains('katex-strut')) continue;
    let depth = 0;
    const separators = new Map<Element, number>();
    for (const atom of children) {
      if (atom.classList.contains('mopen')) depth++;
      if (atom.classList.contains('mclose')) depth--;
      if (atom.classList.contains('mpunct') && /^[,;，；]$/u.test(atom.textContent ?? '')) separators.set(atom, depth);
    }
    const outerDepth = Math.min(...separators.values());
    if (!separators.size) {
      if (children.some(atom => atom.matches('.mord.text'))) base.classList.add('animation-math-text-run');
      continue;
    }
    const runs: Element[][] = [[]];
    for (const atom of children) {
      runs.at(-1)!.push(atom);
      if (separators.get(atom) === outerDepth) runs.push([]);
    }
    const parts = document.createDocumentFragment();
    for (const atoms of runs.filter(run => run.length)) {
      const run = base.cloneNode(false) as HTMLElement;
      if (atoms.some(atom => atom.matches('.mord.text'))) run.classList.add('animation-math-text-run');
      run.append(strut.cloneNode(true), ...atoms);
      if (parts.childNodes.length) parts.append(document.createElement('wbr'));
      parts.append(run);
    }
    base.replaceWith(parts);
  }
}
