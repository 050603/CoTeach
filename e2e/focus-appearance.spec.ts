import { expect, test, type Locator, type Page } from '@playwright/test';

async function expectSoftFocus(control: Locator) {
  await expect(control).toHaveCSS('outline-style', 'none');
  await expect(control).toHaveCSS('box-shadow', /inset/);
  await expect(control).toHaveCSS('box-shadow', /0px (5px 14px|6px 18px)/);
}

test.use({ reducedMotion: 'reduce' });

for (const role of ['student', 'teacher']) {
  test(`${role} login keeps one input boundary and visible keyboard focus`, async ({ page }) => {
    await page.goto(`/${role}/login`);
    const input = page.getByRole('textbox').first();
    const password = page.locator('input[type="password"]');
    const button = page.getByRole('button', { name: role === 'student' ? '显示密码' : '登录', exact: true });
    const radius = await input.evaluate(element => getComputedStyle(element).borderRadius);
    const buttonRadius = await button.evaluate(element => getComputedStyle(element).borderRadius);
    const idleBorder = await input.evaluate(element => getComputedStyle(element).borderColor);

    await input.click();
    await expect(input).toBeFocused();
    await expect(input).toHaveCSS('outline-style', 'none');
    await expectSoftFocus(input);
    await expect(input).toHaveCSS('border-radius', radius);
    await expect(input).not.toHaveCSS('border-color', idleBorder);
    await input.press('Tab');
    await expect(password).toBeFocused();
    await expect(password).toHaveCSS('outline-style', 'none');
    await expectSoftFocus(password);
    await password.press('Tab');
    await expect(button).toBeFocused();
    await expectSoftFocus(button);
    await expect(button).toHaveCSS('border-radius', buttonRadius);

    if (role === 'student') {
      await password.click();
      await button.click();
      const hidePassword = page.getByRole('button', { name: '隐藏密码', exact: true });
      await expect(hidePassword).toBeFocused();
      await expect(hidePassword).toHaveCSS('outline-style', 'none');
    }
  });
}

// Exercise the global cascade in a real route, including legacy styles loaded
// after globals and controls portalled outside the page's theme container.
// These isolated DOM controls never submit or modify classroom data.
async function focusMatrix(page: Page) {
  await page.goto('/teacher/login');
  await page.addStyleTag({ content: `
    #focus-matrix { position: fixed; inset: 20px; z-index: 9999; overflow: auto;
      padding: 24px; background: white; display: grid; gap: 16px; align-content: start; }
    #focus-matrix :is(input,textarea,select,button,a,label) {
      min-height: 44px; border: 1px solid #d6d3d1; border-radius: 12px; padding: 8px; }
    #focus-matrix :is(input,textarea,select,button,a):focus-visible,
    #focus-matrix [data-pbl-focus-surface]:focus-within {
      outline: 3px solid blue; box-shadow: 0 0 0 4px blue; border-color: blue; }
    #focus-matrix .centred { --tw-translate-x: -50%; translate: -50% 0px;
      position: relative; left: 50%; width: 100px; }
    #focus-matrix .monaco-editor textarea.inputarea { outline: none; box-shadow: none; }
  ` });
  await page.evaluate(() => {
    const fixture = document.createElement('section');
    fixture.id = 'focus-matrix';
    fixture.innerHTML = `
      <input aria-label="普通输入" value="保留原值">
      <textarea aria-label="多行输入">草稿内容</textarea>
      <select aria-label="原生选择"><option>第一项</option><option>第二项</option></select>
      <button class="centred">居中按钮</button>
      <a href="#focus-matrix">键盘链接</a>
      <label data-pbl-focus-surface><input aria-label="组合搜索" type="search"></label>
      <label data-pbl-focus-surface><input aria-label="隐藏单选" type="radio" class="sr-only">选项</label>
      <input aria-label="错误输入" aria-invalid="true" style="border-color: rgb(185,28,28)">
      <input aria-label="禁用输入" disabled>
      <div class="pbl-document-editor" contenteditable="true" aria-label="文档编辑器">正文</div>
      <div class="monaco-editor"><textarea class="inputarea" aria-label="代码输入"></textarea></div>
      <button class="pbl-selected-surface" aria-pressed="true">已选项目</button>`;
    document.body.append(fixture);
  });
  return page.locator('#focus-matrix');
}

test('native, composite and portalled controls replace late bright outlines without changing values or geometry', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const matrix = await focusMatrix(page);
  for (const name of ['普通输入', '多行输入', '原生选择']) {
    const control = matrix.getByLabel(name);
    const idle = await control.boundingBox();
    await control.focus();
    await expectSoftFocus(control);
    await expect(control).toHaveCSS('translate', '0px -1px');
    const focused = await control.boundingBox();
    expect(focused!.width).toBe(idle!.width);
    expect(focused!.height).toBe(idle!.height);
    expect(focused!.y).toBeCloseTo(idle!.y - 1, 0);
  }
  await expect(matrix.getByLabel('普通输入')).toHaveValue('保留原值');
  await expect(matrix.getByLabel('多行输入')).toHaveValue('草稿内容');
  await matrix.getByRole('combobox').selectOption({ label: '第二项' });
  await expect(matrix.getByRole('combobox')).toHaveValue('第二项');

  const button = matrix.getByRole('button', { name: '居中按钮' });
  const before = await button.boundingBox();
  await button.focus();
  await expectSoftFocus(button);
  await expect(button).toHaveCSS('translate', '-50% -1px');
  await expect(button).toHaveCSS('border-color', 'rgb(164, 174, 187)');
  expect((await button.boundingBox())!.x).toBe(before!.x);
  await button.press('Tab');
  await expect(matrix.getByRole('link')).toBeFocused();
  await expectSoftFocus(matrix.getByRole('link'));

  for (const name of ['组合搜索', '隐藏单选']) {
    const inner = matrix.getByLabel(name);
    await inner.focus();
    await expectSoftFocus(inner.locator('..'));
    await expect(inner).toHaveCSS('box-shadow', 'none');
    await expect(inner).toHaveCSS('outline-style', 'none');
    await expect(inner).toHaveCSS('translate', 'none');
  }
  const choice = matrix.getByLabel('隐藏单选');
  await choice.locator('..').click();
  await matrix.getByLabel('普通输入').focus();
  await expect(choice).toBeChecked();
  await expectSoftFocus(choice.locator('..'));
  await expect(choice.locator('..')).toHaveCSS('border-color', 'rgb(164, 174, 187)');
  await expectSoftFocus(matrix.getByRole('button', { name: '已选项目' }));
});

test('error and disabled states, editor caret surfaces and reduced motion keep their meaning', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const matrix = await focusMatrix(page);
  const error = matrix.getByLabel('错误输入');
  await error.focus();
  await expectSoftFocus(error);
  await expect(error).toHaveCSS('border-color', 'rgb(185, 28, 28)');
  await expect(error).toHaveCSS('box-shadow', /rgb\(185, 28, 28\).*inset/);
  await expect(error).toHaveCSS('translate', '0px');
  const disabled = matrix.getByLabel('禁用输入');
  await disabled.focus();
  await expect(disabled).not.toBeFocused();
  await expect(disabled).toHaveCSS('box-shadow', 'none');
  for (const name of ['文档编辑器', '代码输入']) {
    const editor = matrix.getByLabel(name);
    await editor.focus();
    await expect(editor).toHaveCSS('box-shadow', 'none');
    await expect(editor).toHaveCSS('outline-style', 'none');
    await expect(editor).toHaveCSS('translate', 'none');
  }
  await matrix.evaluate(element => element.classList.add('dark'));
  await matrix.getByLabel('普通输入').focus();
  await expectSoftFocus(matrix.getByLabel('普通输入'));
  await expect(matrix.getByLabel('普通输入')).toHaveCSS('box-shadow', /rgb\(161, 173, 190\)/);
});

test('forced colors retain a visible keyboard indicator when shadows are unavailable', async ({ page }) => {
  await page.emulateMedia({ forcedColors: 'active' });
  const matrix = await focusMatrix(page);
  const control = matrix.getByLabel('普通输入');
  await control.focus();
  await expect(control).toHaveCSS('outline-style', 'solid');
  await expect(control).toHaveCSS('outline-width', '2px');
  const search = matrix.getByLabel('组合搜索');
  await search.focus();
  await expect(search.locator('..')).toHaveCSS('outline-style', 'solid');
  await expect(search).toHaveCSS('outline-style', 'none');
});

test('invitation focus appears on the active visible cell', async ({ page }) => {
  await page.goto('/student/register');
  const input = page.getByLabel('课程邀请码', { exact: true });
  await input.focus();
  await expect(input).toHaveCSS('box-shadow', 'none');
  const activeCell = page.locator('.pbl-student-code-cell[data-active="true"]');
  await expect(activeCell).toHaveCount(1);
  await expectSoftFocus(activeCell);
  await input.fill('ABC');
  await expect(input).toHaveValue('ABC');
  await expectSoftFocus(page.locator('.pbl-student-code-cell[data-active="true"]'));
});
