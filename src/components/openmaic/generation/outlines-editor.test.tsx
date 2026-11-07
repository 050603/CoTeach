import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '@openmaic/lib/hooks/use-i18n';
import type { SceneOutline } from '@openmaic/lib/types/generation';

import { OutlinesEditor } from './outlines-editor';

const outline: SceneOutline = {
  id: 'scene-1',
  type: 'interactive',
  title: '观察变量之间的关系',
  description: '学生通过调节参数，比较图像变化并记录规律。',
  keyPoints: ['自变量', '变化趋势'],
  order: 1,
  audience: 'student',
  stageKey: 'ai-learning',
  parentActivityId: 'activity-1',
  targetDurationSec: 300,
  widgetType: 'simulation',
  widgetOutline: { concept: '变量关系' },
};

describe('OutlinesEditor lesson script workspace', () => {
  it('removes a reviewed semantic row without leaving an old display group behind', () => {
    const page: SceneOutline = { ...outline, displayGroups: [{ kind: 'labeled-rows', rows: [
      { label: '适用', content: '比较变量影响' }, { label: '边界', content: '保持其他条件相同' },
    ] }], keyPoints: ['适用：比较变量影响', '边界：保持其他条件相同'] };
    const onChange = vi.fn();
    render(<I18nProvider locale="zh-CN"><OutlinesEditor outlines={[page]} onChange={onChange} onConfirm={vi.fn()} onBack={vi.fn()} scriptWorkspace /></I18nProvider>);
    const draft = screen.getByRole('article').querySelector('input[type="text"]')!;
    fireEvent.keyDown(draft, { key: 'Backspace' });
    expect(onChange.mock.lastCall![0][0]).toMatchObject({ keyPoints: ['适用：比较变量影响'],
      displayGroups: [{ kind: 'labeled-rows', rows: [{ label: '适用', content: '比较变量影响' }] }] });
  });

  it('retains an unsubmitted key point while switching sections', async () => {
    const pages = [{ ...outline, id: 'first', title: '第一小节' }, { ...outline, id: 'second', title: '第二小节' }];
    const onChange = vi.fn();
    const editor = (ids: string[]) => <I18nProvider locale="zh-CN"><OutlinesEditor outlines={pages} visibleOutlineIds={ids} onChange={onChange} onConfirm={vi.fn()} onBack={vi.fn()} scriptWorkspace /></I18nProvider>;
    const { rerender } = render(editor(['first']));
    // The draft input uses a placeholder; committed title/description use textareas.
    const draft = screen.getByRole('article', { name: '第 1 页：第一小节' }).querySelector('input[type="text"]')!;
    fireEvent.change(draft, { target: { value: '尚未按回车的要点' } });
    rerender(editor(['second']));
    await waitFor(() => expect(screen.queryByRole('article', { name: '第 1 页：第一小节' })).toBeNull());
    rerender(editor(['first']));
    expect(screen.getByDisplayValue('尚未按回车的要点')).toBeTruthy();
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.keyDown(screen.getByDisplayValue('尚未按回车的要点'), { key: 'Enter' });
    expect(onChange.mock.lastCall?.[0][0].keyPoints).toEqual([...outline.keyPoints!, '尚未按回车的要点']);
  });

  it('keeps keyboard reordering inside the visible section', () => {
    const pages = [
      { ...outline, id: 'hidden', title: '隐藏小节' },
      { ...outline, id: 'first', title: '当前第一页' },
      { ...outline, id: 'second', title: '当前第二页' },
      { ...outline, id: 'last-hidden', title: '后续隐藏小节' },
    ];
    const onChange = vi.fn();
    render(<I18nProvider locale="zh-CN"><OutlinesEditor outlines={pages} visibleOutlineIds={['first', 'second']} onChange={onChange} onConfirm={vi.fn()} onBack={vi.fn()} scriptWorkspace /></I18nProvider>);
    const handles = screen.getAllByRole('button', { name: /拖|Drag/ });
    fireEvent.keyDown(handles[0], { key: 'ArrowUp', ctrlKey: true });
    fireEvent.keyDown(handles[1], { key: 'ArrowDown', ctrlKey: true });
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.keyDown(handles[0], { key: 'ArrowDown', ctrlKey: true });
    expect((onChange.mock.lastCall?.[0] as SceneOutline[]).map((page) => page.id)).toEqual(['hidden', 'second', 'first', 'last-hidden']);
  });

  it.each([
    { lectureSectionId: 'b', activityId: 'activity-b' },
    { lectureSectionId: undefined, parentActivityId: undefined, activityId: 'legacy-b' },
  ])('edits and inserts in a visible section without dropping hidden pages: %j', (ownership) => {
    const hidden = { ...outline, id: 'hidden', title: '其他小节', order: 1, lectureSectionId: 'a' };
    const visible = { ...outline, id: 'visible', title: '当前小节', order: 2, ...ownership };
    const onChange = vi.fn();
    render(<I18nProvider locale="zh-CN"><OutlinesEditor outlines={[hidden, visible]} visibleOutlineIds={['visible']} onChange={onChange} onConfirm={vi.fn()} onBack={vi.fn()} hideFooter hideHeader scriptWorkspace /></I18nProvider>);
    expect(screen.queryByDisplayValue('其他小节')).toBeNull();
    expect(screen.getByRole('article', { name: '第 2 页：当前小节' })).toBeTruthy();
    fireEvent.change(screen.getByDisplayValue('当前小节'), { target: { value: '已修改的小节' } });
    expect(onChange).toHaveBeenLastCalledWith([hidden, { ...visible, title: '已修改的小节' }]);
    fireEvent.click(screen.getAllByRole('button', { name: /Insert a scene here|在此处插入一个场景/ })[1]);
    const inserted = onChange.mock.lastCall?.[0] as SceneOutline[];
    expect(inserted).toHaveLength(3);
    expect(inserted[0]).toEqual(hidden);
    expect(inserted[1]).toEqual(visible);
    expect(inserted[2]).toMatchObject({ ...ownership, order: 3 });
  });

  it('lets the teacher browse saved pages without changing them or starting generation', () => {
    const onChange = vi.fn();
    const onConfirm = vi.fn();
    render(
      <I18nProvider locale="zh-CN">
        <OutlinesEditor outlines={[outline]} onChange={onChange} onConfirm={onConfirm} onBack={vi.fn()} readOnly scriptWorkspace />
      </I18nProvider>,
    );
    expect(screen.getByDisplayValue(outline.title)).toBeDisabled();
    expect(screen.getByDisplayValue(outline.description)).toBeDisabled();
    expect(screen.getByRole('article', { name: '第 1 页：观察变量之间的关系' })).toHaveAttribute('draggable', 'false');
    expect(screen.queryByRole('button', { name: /Insert a scene here|在此处插入一个场景/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /删除|Delete|确认|Confirm/ })).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('labels a flexible quiz as a range and keeps its generation contract when the teacher fixes the count', () => {
    const onChange = vi.fn();
    const quiz: SceneOutline = {
      ...outline, id: 'section-check', type: 'quiz', title: '节末小测',
      quizConfig: {
        questionCount: 2, questionCountRange: { min: 2, max: 4 },
        qualityContract: 'grounded-v1', coveragePolicy: 'section-synthesis',
        difficulty: 'medium', questionTypes: ['single', 'multiple', 'matching'],
        minShortAnswerQuestions: 0, maxShortAnswerQuestions: 0,
      },
    };
    const props = {
      onChange, onConfirm: vi.fn(), onBack: vi.fn(), hideHeader: true,
      hideFooter: true, scriptWorkspace: true,
    };
    const { rerender } = render(
      <I18nProvider locale="zh-CN"><OutlinesEditor {...props} outlines={[quiz]} /></I18nProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: /2–4 道题 · 动态/ }));
    expect(screen.getByText('2–4 道题，生成时确定')).toBeTruthy();
    expect(screen.getByRole('button', { name: '配对题' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByRole('button', { name: '简答' })).toBeNull();
    expect(screen.queryByRole('button', { name: '情境任务' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '改为指定题数' }));
    const changed = (onChange.mock.lastCall?.[0] as SceneOutline[])[0]!;
    expect(changed.quizConfig).toMatchObject({
      questionCount: 2, questionCountRange: { min: 2, max: 2 },
      qualityContract: 'grounded-v1', coveragePolicy: 'section-synthesis',
      questionTypes: ['single', 'multiple', 'matching'],
    });

    rerender(<I18nProvider locale="zh-CN"><OutlinesEditor {...props} outlines={[changed]} /></I18nProvider>);
    fireEvent.click(screen.getByRole('button', { name: 'Increase' }));
    expect((onChange.mock.lastCall?.[0] as SceneOutline[])[0]?.quizConfig).toMatchObject({
      questionCount: 3, questionCountRange: { min: 3, max: 3 },
    });

    rerender(
      <I18nProvider locale="zh-CN"><OutlinesEditor {...props} outlines={[{
        ...quiz, quizConfig: { ...quiz.quizConfig!, questionCount: 3, generatedQuestionCount: 3 },
      }]} /></I18nProvider>,
    );
    expect(screen.getByRole('button', { name: /实际 3 道题/ })).toBeTruthy();
  });

  it('numbers knowledge sections in outline order and uses their topics as headings', () => {
    const page = { type: 'slide' as const, description: '', keyPoints: [], order: 1, stageLabel: '知识讲授' };
    const sectionOutlines = [
      { ...page, id: 'scene-1', title: '认识样本', parentActivityId: 'section-a', lectureSectionId: 'section-a', lectureSectionTitle: '训练数据' },
      { ...page, id: 'scene-2', title: '划分样本', parentActivityId: 'section-a', lectureSectionId: 'section-a', lectureSectionTitle: '训练数据' },
      { ...page, id: 'scene-3', title: '检查指标', parentActivityId: 'section-b', lectureSectionId: 'section-b', lectureSectionTitle: '模型评估' },
    ];
    render(
      <I18nProvider locale="zh-CN">
        <OutlinesEditor
          outlines={sectionOutlines}
          onChange={vi.fn()}
          onConfirm={vi.fn()}
          onBack={vi.fn()}
          hideHeader
          hideFooter
          scriptWorkspace
        />
      </I18nProvider>,
    );

    expect(screen.getAllByText('训练数据')).toHaveLength(1);
    expect(screen.getByText('训练数据').parentElement).toHaveTextContent('01训练数据');
    expect(screen.getByText('模型评估').parentElement).toHaveTextContent('02模型评估');
    expect(screen.queryByText('00')).toBeNull();
  });

  it('renders each detail as a structured page card with a solid settings panel', () => {
    render(
      <I18nProvider locale="zh-CN">
        <OutlinesEditor
          outlines={[outline]}
          onChange={vi.fn()}
          onConfirm={vi.fn()}
          onBack={vi.fn()}
          hideHeader
          hideFooter
          bare
          naturalFlow
          distinguishAudience
          scriptWorkspace
          parentActivities={[{ id: 'activity-1', title: '知识建构' }]}
          knowledgePoints={[{ id: 'point-1', name: '函数关系' }]}
        />
      </I18nProvider>,
    );

    const article = screen.getByRole('article', { name: '第 1 页：观察变量之间的关系' });
    const dragHandle = screen.getByRole('button', { name: /拖动排序|Drag to reorder/ });
    expect(article.getAttribute('draggable')).toBe('true');
    expect(dragHandle.getAttribute('draggable')).toBeNull();
    expect(screen.queryByText('页面内容')).toBeNull();
    expect(screen.queryByText('页面设置')).toBeNull();
    expect(screen.queryByText('学生学习页面')).toBeNull();
    expect(screen.getByText('组件')).toBeTruthy();
    expect(screen.getAllByText('互动').length).toBeGreaterThan(1);
    expect(screen.getByText('内容要点')).toBeTruthy();
    expect(screen.getByText('自变量').parentElement?.className).toContain('min-h-[48px]');
    expect(screen.getByRole('complementary', { name: '第 1 页设置' }).className).toContain('flex-wrap');
    expect(screen.getByRole('complementary', { name: '第 1 页设置' }).className).not.toContain('lg:border-l');
    expect(screen.getByRole('button', { name: '互动' }).className).toContain('bg-[var(--pbl-success-soft)]');

    fireEvent.click(screen.getByRole('button', { name: '仿真模拟' }));
    const popoverTitle = screen.getByText('互动组件设置');
    expect(popoverTitle).toBeTruthy();
    expect(popoverTitle.parentElement?.parentElement?.className).toContain('bg-white');
    expect(screen.queryByText('选择交互形式并说明核心概念')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '添加知识点' }));
    expect(screen.getByText('添加知识点')).toBeTruthy();
    expect(screen.queryByText('选择与当前页面直接相关的核心概念')).toBeNull();
  });

  it('places add-page controls at both ends of a fixed stage and preserves stage ownership', () => {
    const onChange = vi.fn();
    const sectionOutline = { ...outline, lectureSectionId: 'section-1', lectureSectionTitle: '函数关系' };
    render(
      <I18nProvider locale="zh-CN">
        <OutlinesEditor
          outlines={[sectionOutline]}
          onChange={onChange}
          onConfirm={vi.fn()}
          onBack={vi.fn()}
          hideHeader
          hideFooter
          bare
          naturalFlow
          scriptWorkspace
          parentActivities={[{ id: 'activity-1', title: '知识建构' }]}
        />
      </I18nProvider>,
    );

    const addButtons = screen.getAllByRole('button', { name: /Insert a scene here|在此处插入一个场景/ });
    expect(addButtons).toHaveLength(2);
    expect(addButtons[0].querySelector('svg')?.parentElement?.className).toContain('opacity-0');
    expect(addButtons[1].querySelector('svg')?.parentElement?.className).toContain('opacity-0');
    fireEvent.click(addButtons[1]);

    const nextOutlines = onChange.mock.calls[0][0] as SceneOutline[];
    expect(nextOutlines).toHaveLength(2);
    expect(nextOutlines[1]).toMatchObject({
      parentActivityId: outline.parentActivityId,
      lectureSectionId: sectionOutline.lectureSectionId,
      lectureSectionTitle: sectionOutline.lectureSectionTitle,
      stageKey: outline.stageKey,
      audience: outline.audience,
      type: 'slide',
    });
  });

  it('replays the target emphasis animation for a directory selection', () => {
    const cancel = vi.fn();
    const animate = vi.fn(() => ({ cancel }) as unknown as Animation);
    Object.defineProperty(HTMLElement.prototype, 'animate', {
      configurable: true,
      value: animate,
    });

    const { rerender } = render(
      <I18nProvider locale="zh-CN">
        <OutlinesEditor
          outlines={[outline]}
          onChange={vi.fn()}
          onConfirm={vi.fn()}
          onBack={vi.fn()}
          hideHeader
          hideFooter
          bare
          naturalFlow
          scriptWorkspace
          focusRequest={{ id: outline.id, nonce: 1 }}
        />
      </I18nProvider>,
    );

    expect(animate).toHaveBeenCalledTimes(1);
    expect(animate).toHaveBeenLastCalledWith(
      expect.any(Array),
      expect.objectContaining({ duration: 3000 }),
    );

    rerender(
      <I18nProvider locale="zh-CN">
        <OutlinesEditor
          outlines={[outline]}
          onChange={vi.fn()}
          onConfirm={vi.fn()}
          onBack={vi.fn()}
          hideHeader
          hideFooter
          bare
          naturalFlow
          scriptWorkspace
          focusRequest={{ id: outline.id, nonce: 2 }}
        />
      </I18nProvider>,
    );

    expect(animate).toHaveBeenCalledTimes(2);
    delete (HTMLElement.prototype as Partial<HTMLElement>).animate;
  });
});
