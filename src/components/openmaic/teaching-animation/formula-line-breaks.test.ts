import katex from 'katex';
import { expect, it } from 'vitest';
import { allowFormulaLineBreaks } from './formula-line-breaks';

function typeset(latex: string) {
  const element = document.createElement('div');
  katex.render(latex, element, { displayMode: true, strict: 'ignore' });
  return element;
}

it('offers visual breaks between whole function arguments and keeps source, indices and nested pairs intact', () => {
  const latex = String.raw`y_2=f\bigl(\text{第一次实际观测},(x_1,z_1),\text{当前输入}\bigr)`;
  const formula = typeset(latex);
  const mathml = formula.querySelector('math')!.outerHTML;
  const visible = formula.querySelector('.katex-html')!.textContent;
  allowFormulaLineBreaks(formula);
  expect(formula.querySelector('math')!.outerHTML).toBe(mathml);
  expect(formula.querySelector('annotation')!.textContent).toBe(latex);
  expect(formula.querySelector('.katex-html')!.textContent).toBe(visible);
  expect(formula.querySelectorAll('.katex-html > wbr')).toHaveLength(2);
  const runs = [...formula.querySelectorAll('.katex-html > .katex-base')];
  expect(runs.find(run => run.textContent?.includes('z'))?.textContent).toContain('x');
  expect(formula.querySelectorAll('.animation-math-text-run')).toHaveLength(2);
});

it('keeps fractions, matrices and authored tagged-display layout inside their original typesetting runs', () => {
  for (const latex of [String.raw`\frac{a_{i,j}}{b}`, String.raw`\begin{pmatrix}1&2\\3&4\end{pmatrix}`]) {
    const formula = typeset(latex), body = formula.querySelector('.katex-html')!.outerHTML;
    allowFormulaLineBreaks(formula);
    expect(formula.querySelector('.katex-html')!.outerHTML).toBe(body);
  }
  const tagged = typeset(String.raw`f(x,y)=z\tag{A}`), before = tagged.innerHTML;
  allowFormulaLineBreaks(tagged);
  expect(tagged.innerHTML).toBe(before);
  expect(tagged.hasAttribute('data-animation-wrap-math')).toBe(false);
});
