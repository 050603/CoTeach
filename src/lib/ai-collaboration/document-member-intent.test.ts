import { expect, it } from 'vitest';
import { inferDocumentMemberIntent } from './document-member-intent';

it.each(['这份资料是否可靠？', '你怎么看这些来源？', '怎么整理已有的记录？', '怎样写结论？', '列出比较维度可以吗？', '帮我列出方案比较维度', '帮我解释调查方法'])('keeps questions out of delegation: %s', request => {
  expect(['discuss', 'check']).toContain(inferDocumentMemberIntent(request));
});
it.each(['把我提供的观察记录排成附录表格，缺失项留空', '统一报告末尾这三条参考文献的格式', '按已确定的问题制作空白记录表', '只修正错别字，不改变观点', '替我写最终结论', '你帮我做点辅助工作', '请修改这份交付：记录表。需要调整的地方：只保留原有列', '能不能帮我整理这些原始记录', '是否可以替我们统一参考文献', '把“支池”改为“支持”，其他内容不动'])('routes an explicit task to boundary assessment: %s', request => {
  expect(inferDocumentMemberIntent(request)).toBe('delegate');
});
it('preserves checks and summaries without creating document changes', () => {
  expect(inferDocumentMemberIntent('检查我的结论有没有夸大范围')).toBe('check');
  expect(inferDocumentMemberIntent('总结目前完成和未完成的工作')).toBe('summarize');
  expect(inferDocumentMemberIntent('只修正这段错别字', '原段落')).toBe('edit');
});
it.each([
  '替我修正错别字，其他内容逐字保留，请交付可审阅的段落替换',
  '请统一三条参考文献，完成后我会审阅',
  '把观察记录排成表格，留给我检查后再应用',
])('keeps explicit work in delegation when review is ancillary: %s', request => {
  expect(inferDocumentMemberIntent(request)).toBe('delegate');
});
it.each(['请检查哪些地方需要修正', '帮我检查哪些地方需要修正', '只检查逻辑，不修改文档', '怎样修正这段内容才能通过审阅？'])('does not turn review or method questions into edit permission: %s', request => {
  expect(['check', 'discuss']).toContain(inferDocumentMemberIntent(request));
});
it.each(['帮我看看文档还有什么地方可以修改', '看看这篇文章有哪些问题', '哪些地方需要完善？'])('treats feedback requests as checks: %s', request => {
  expect(inferDocumentMemberIntent(request)).toBe('check');
});
it.each(['我想做一个好滴项目', '我们准备做一个校园调查项目', '我希望写一份好报告'])('treats a student goal as discussion: %s', request => {
  expect(inferDocumentMemberIntent(request)).toBe('discuss');
});

it('routes an explicit narrow classroom edit without requiring a selection', () => {
  const request = '只改 2—5 分钟“揭示三步”的流程和话术，把“判断”那一步单独点出来';
  expect(inferDocumentMemberIntent(request)).toBe('delegate');
  expect(inferDocumentMemberIntent(request, '已有课堂流程和话术')).toBe('edit');
});

it.each(['按刚才方案修改', '按刚才方案执行', '请就按照刚才的方案执行', '按已确认的计划直接执行'])('routes an explicit instruction to carry out the discussed plan: %s', request => {
  expect(inferDocumentMemberIntent(request)).toBe('delegate');
});

it.each(['好的', '同意', '按刚才方案执行可以吗？', '怎样按刚才方案执行？', '不要按刚才方案执行，只讨论方法', '只改这段可以吗？', '如何改这段话？'])('keeps acknowledgements and questions out of edit delegation: %s', request => {
  expect(inferDocumentMemberIntent(request)).toBe('discuss');
});

it.each(['我选择只讨论这次样本，因为另一个班还没测。', '更正一下，我把上限改为32度，低温时可能不够。', '我们试了两次，改用低速之后声音小了。'])('treats a decision or correction as discussion: %s', request => {
  expect(inferDocumentMemberIntent(request)).toBe('discuss');
});
it.each(['我选择保留范围，因为另一个班还没测，把我的判断写成一段。', '按刚才的理由落稿吧。', '按我之前选定的温控阈值和中间状态规则，把控制逻辑和理由写进文档。'])('carries an explicit drafting instruction alongside the student decision: %s', request => {
  expect(inferDocumentMemberIntent(request)).toBe('delegate');
});

it.each(['看看这段有没有把猜测写成事实。', '帮我看看这段是否有材料支持。'])('keeps a request to read a passage in chat: %s', request => {
  expect(inferDocumentMemberIntent(request)).toBe('check');
});
it.each(['把审阅清单插入“观察结果”段落后。', '把逐句清单放到附录。', '在“证据记录”段落后插入审阅清单。'])('routes a located checklist to the document: %s', request => {
  expect(inferDocumentMemberIntent(request)).toBe('delegate');
});
it.each(['只在聊天里审阅，不用插入报告。', '我应该如何把审阅清单放到附录？'])('preserves feedback-only and how-to requests: %s', request => {
  expect(['check', 'discuss']).toContain(inferDocumentMemberIntent(request));
});

it.each([
  '这个思路非常好，加以强调后直接放入教案，不需要我再次核对',
  '你动手放入教案，请不要再一直提出新问题',
  '把这些应用进去',
  '替换为下面这版，删去数据层的问题',
  '采集为文字记录，按照这个条目改',
  '接上表继续写第二课时，再在流程后列出三个问题，其余不动，直接改文件。学生问：“你怎么知道是这一步？”',
  '把这个表格接入正文',
])('recognizes permission to prepare a change after classroom discussion: %s', request => {
  expect(inferDocumentMemberIntent(request)).toBe('delegate');
});
it.each(['把这个表格接入正文合适吗？', '我已经把修改放入教案。', '先讨论怎么把表格接入正文。', '不要把这版放入教案。'])('keeps questions, reports and prohibitions out of document changes: %s', request => {
  expect(inferDocumentMemberIntent(request)).toBe('discuss');
});
