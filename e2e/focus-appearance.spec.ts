import { expect, test, type Locator, type Page } from '@playwright/test';

async function expectFocusOutline(control: Locator) {
  await expect(control).toHaveCSS('outline-style', 'solid');
  await expect(control).toHaveCSS('outline-width', '2px');
  await expect(control).toHaveCSS('box-shadow', 'none');
}

test.use({ reducedMotion: 'reduce' });

for (const role of ['student', 'teacher']) {
  test(`${role} login keeps one input boundary and visible keyboard focus`, async ({ page }) => {
    await page.goto(`/${role}/login`);
    const input = page.getByRole('textbox').first();
    const password = page.locator('input[type="password"]');
    const button = page.getByRole('button', { name: '显示密码', exact: true });
    const radius = await input.evaluate(element => getComputedStyle(element).borderRadius);

    await input.click();
    await expect(input).toBeFocused();
    await expectFocusOutline(input);
    await expect(input).toHaveCSS('border-radius', radius);
    await input.press('Tab');
    await expect(password).toBeFocused();
    await expectFocusOutline(password);
    await password.press('Tab');
    await expect(button).toBeFocused();
    await expectFocusOutline(button);

    if (role === 'student') {
      await password.click();
      await button.click();
      const hidePassword = page.getByRole('button', { name: '隐藏密码', exact: true });
      await expect(hidePassword).toBeFocused();
      await expect(hidePassword).toHaveCSS('outline-style', 'none');
    }
  });
}

// Use the real global CSS with later route styles and controls outside the theme shell.
async function focusMatrix(page: Page) {
  await page.goto('/teacher/login');
  await page.addStyleTag({ content: `
    #focus-matrix { position: fixed; inset: 20px; z-index: 9999; overflow: auto;
      padding: 24px; background: white; display: grid; gap: 16px; align-content: start; }
    #focus-matrix :where(input,textarea,select,button,a,label) {
      min-height: 44px; border: 1px solid #d6d3d1; border-radius: 12px; padding: 8px; }
    #focus-matrix :is(input,textarea,select,button,a):focus-visible,
    #focus-matrix [data-pbl-focus-surface]:focus-within {
      outline: 3px solid blue; }
    #focus-matrix .centred { translate: -50% 0px; position: relative; left: 50%; width: 100px; }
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
      <label class="pbl-choice" data-pbl-focus-surface><input aria-label="隐藏单选" type="radio" class="sr-only">选项</label>
      <input aria-label="错误输入" aria-invalid="true" style="border-color: rgb(185,28,28)">
      <input aria-label="禁用输入" disabled>
      <div class="pbl-document-editor" contenteditable="true" aria-label="文档编辑器">正文</div>
      <div class="monaco-editor"><textarea class="inputarea" aria-label="代码输入"></textarea></div>
      <button class="pbl-choice" aria-pressed="true">已选项目</button>
      <button class="pbl-choice" aria-pressed="false">其他项目</button>`;
    document.body.append(fixture);
  });
  return page.locator('#focus-matrix');
}

test('focus preserves control dimensions and the geometry of centered controls', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const matrix = await focusMatrix(page);
  for (const name of ['普通输入', '多行输入', '原生选择', '居中按钮']) {
    const control = matrix.getByLabel(name).or(matrix.getByRole('button', { name, exact: true }));
    const idle = await control.boundingBox();
    await control.focus();
    await expectFocusOutline(control);
    expect(await control.boundingBox()).toEqual(idle);
  }
  await expect(matrix.getByLabel('普通输入')).toHaveValue('保留原值');
  await expect(matrix.getByLabel('多行输入')).toHaveValue('草稿内容');
  await matrix.getByRole('combobox').selectOption({ label: '第二项' });
  await expect(matrix.getByRole('combobox')).toHaveValue('第二项');
  await matrix.getByRole('button', { name: '居中按钮' }).focus();
  await page.keyboard.press('Tab');
  await expect(matrix.getByRole('link')).toBeFocused();
  await expectFocusOutline(matrix.getByRole('link'));
});

test('selected cards and checked inputs retain their state after focus moves', async ({ page }) => {
  const matrix = await focusMatrix(page);
  const active = matrix.getByRole('button', { name: '已选项目' });
  const inactive = matrix.getByRole('button', { name: '其他项目' });
  const activeBackground = await active.evaluate(element => getComputedStyle(element).backgroundColor);
  const inactiveBackground = await inactive.evaluate(element => getComputedStyle(element).backgroundColor);
  expect(activeBackground).not.toBe(inactiveBackground);
  await active.focus();
  await expectFocusOutline(active);
  await expect(active).toHaveCSS('background-color', activeBackground);

  const search = matrix.getByLabel('组合搜索');
  await search.focus();
  await expectFocusOutline(search.locator('..'));
  await expect(search).toHaveCSS('outline-style', 'none');
  await expect(active).toHaveCSS('outline-style', 'none');
  await expect(active).toHaveCSS('box-shadow', 'none');
  await expect(active).toHaveCSS('background-color', activeBackground);

  const choice = matrix.getByLabel('隐藏单选');
  const label = choice.locator('..');
  const uncheckedBackground = await label.evaluate(element => getComputedStyle(element).backgroundColor);
  await page.keyboard.press('Tab');
  await expect(choice).toBeFocused();
  await expectFocusOutline(label);
  await expect(choice).toHaveCSS('outline-style', 'none');
  await choice.press('Space');
  await search.focus();
  await expect(choice).toBeChecked();
  await expect(label).toHaveCSS('outline-style', 'none');
  await expect(label).toHaveCSS('box-shadow', 'none');
  await expect(label).not.toHaveCSS('background-color', uncheckedBackground);
});

test('error and editor focus retain their own meaning', async ({ page }) => {
  const matrix = await focusMatrix(page);
  const error = matrix.getByLabel('错误输入');
  await error.focus();
  await expectFocusOutline(error);
  await expect(error).toHaveCSS('outline-color', 'rgb(185, 28, 28)');
  const disabled = matrix.getByLabel('禁用输入');
  await disabled.focus();
  await expect(disabled).not.toBeFocused();
  for (const name of ['文档编辑器', '代码输入']) {
    const editor = matrix.getByLabel(name);
    await editor.focus();
    await expect(editor).toHaveCSS('box-shadow', 'none');
    await expect(editor).toHaveCSS('outline-style', 'none');
  }
});

test('forced colors retain a keyboard indicator', async ({ page }) => {
  await page.emulateMedia({ forcedColors: 'active' });
  const matrix = await focusMatrix(page);
  const control = matrix.getByLabel('普通输入');
  await control.focus();
  await expectFocusOutline(control);
  const search = matrix.getByLabel('组合搜索');
  await search.focus();
  await expectFocusOutline(search.locator('..'));
  await expect(search).toHaveCSS('outline-style', 'none');
});

test('invitation focus appears on the active visible cell', async ({ page }) => {
  await page.goto('/student/register');
  const input = page.getByLabel('课程邀请码', { exact: true });
  await input.focus();
  await expect(input).toHaveCSS('box-shadow', 'none');
  const activeCell = page.locator('.pbl-student-code-cell[data-active="true"]');
  await expect(activeCell).toHaveCount(1);
  await expectFocusOutline(activeCell);
  await input.fill('ABC');
  await expect(input).toHaveValue('ABC');
  await expectFocusOutline(activeCell);
});

test('teacher registration switches flat tabs on phones and desktop', async ({ page }) => {
  await page.route('**/api/platform/auth/teacher-register', route => route.fulfill({ json: { available: true, organizations: [] } }));
  for (const width of [320, 1366]) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto('/teacher/register');
    const register = page.getByRole('tab', { name: '申请注册' });
    const status = page.getByRole('tab', { name: '查看审核状态' });
    const tabBounds = () => status.evaluate(element => {
      const { x, y, width, height } = element.getBoundingClientRect();
      const list = element.closest('[role="tablist"]')!.getBoundingClientRect();
      return { x: x - list.x, y: y - list.y, width, height };
    });
    const before = await tabBounds();
    await expect(register).toHaveCSS('box-shadow', 'none');
    await status.click();
    await expect(status).toHaveAttribute('aria-selected', 'true');
    await expect(register).toHaveAttribute('aria-selected', 'false');
    await expect(status).toHaveCSS('box-shadow', 'none');
    expect(await tabBounds()).toEqual(before);
  }
});
