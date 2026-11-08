import type { KnowledgePoint } from '@/lib/session/types';

/** Archived blueprint page semantics inside the existing joint section call. */
export const PPT_PAGE_PLANNING_VERSION = 'joint-native-pages-4615-v1';
export const PPT_PAGE_PLANNING_CONTRACT = {
  planningVersion: PPT_PAGE_PLANNING_VERSION,
  referenceCommit: '4615a98d',
  authority: 'pages.description/keyPoints/visualRelationship',
  groupingRule: '知识点、讲授单元和 PPT 页面不是一一对应关系。先按定义—关系—机制—应用等真实知识联系，把可以共享解释主线、视觉关系或案例的多个知识点共同组织，也可以让一个页面组合多个紧密相关单元；只有认知任务或视觉焦点发生实质变化时才拆页。不得为了凑覆盖率机械制作“一个知识点一页”，也不得用一个概括名称吞掉各知识点应有的具体解释责任。',
  focusRule: '每页应有一个学生能说清的主要认知任务；同一页中可以有多个紧密相关的解释点，但应能共享一条解释主线、一个视觉关系或一个明确观察目标。紧密相关且能共用一个视觉焦点的定义与关系可同页；需要独立分析的例子、反例、操作或练习应拆页。独立分析任务才构成另页理由，辅助例子或素材种类变化不自动要求翻页。',
  displayRule: 'keyPoints 是本页实际展示的核心信息，不是讲稿摘要投影、栏目名称或写作任务。写清必要概念、条件、关系、判断依据和完整流程标签；案例故事、推理与口头过渡由连续讲稿承担。description 写本页实际展开的认识及前后进展，teachingObjective 写本页新增理解或技能；这三个字段各有职责，不互相复制全文。',
  visualRule: '按学生需要看清的关系选择文字、表格、图表、原生图示、观察图片或组合，不规定全课模板和比例。比较按共同维度组织；流程保持全部真实节点、分支、循环和独立流程各自顺序，不把并列内容强串成流程。素材是为了帮助理解，不能为装饰填空，也不能为减少页数取消必要观察图。',
  timingRule: 'teachingBudgetSec 是本节共享讲授预算。suggestedPageRange 是旧版按预算与内容工作量给出的规划参考，不是强制配额；每页应有足够时间完成实质解释。不得按术语或自然段数量机械分页，也不得凑指定页数、加速、漏讲或重复讲解凑时长。',
  ownershipRule: '严格沿用已确认的小节边界、知识归属和教学顺序。先独立组织本节页面，再在同一响应中直接依据原文写连续讲稿，将完整段落通过 segmentIds 归属到这些页面；一个页面可以承载多个连续段落。页面不是讲稿的事实来源，两者独立受实际采用原文约束。',
} as const;

export const PPT_PAGE_PLANNING_GUIDANCE = [
  PPT_PAGE_PLANNING_CONTRACT.groupingRule, PPT_PAGE_PLANNING_CONTRACT.focusRule,
  PPT_PAGE_PLANNING_CONTRACT.displayRule, PPT_PAGE_PLANNING_CONTRACT.visualRule,
  PPT_PAGE_PLANNING_CONTRACT.timingRule, PPT_PAGE_PLANNING_CONTRACT.ownershipRule,
].join('\n');

/** New joint first drafts select the teaching representation before adopting
 * visible text. Historical requests continue using the contract above. */
export const VISUAL_PAGE_PLANNING_VERSION = 'relation-led-screen-and-speech-v1';
export const VISUAL_PAGE_PLANNING_GUIDANCE = `先共同确定本节的解释主线、观察任务与时间，再在同一次首稿中选择各页的表达方式并写连续讲稿。先明确本页承担概念建立、机制解释、比较辨析还是具体案例应用，让标题、正文、主图和讲稿保持相同解释层级。标题准确使用学科规范术语并点明本页核心关系或认识，不用模糊口语替代专业概念，也不让辅助案例的名字取代所教概念。页面服务于学生观察、比较和推理，不是讲稿的逐句字幕；不能先采纳一整页文字，再希望下游作者把它换成图。每页用 visualRelationship 的 kind、preferredForm、description 记录真实关系、所选形式和学生需要看清什么，description 仍不是可见正文。
按知识关系选择表达。先区分分类依据、真实过程与教师讲解顺序：多个维度的分类，各维度在 graphGroups 中独立组织其节点与边；不能只在前一维“否”的分支上继续检查下一维，也不能在一个维度得到结果后停止其他维度的判断。“先问什么、再问什么”是教学检查顺序，不自动成为排他性的领域流程。只有同一维度的结果确实互斥时才画互斥分支；可重叠的类别及独立属性不能做成三选一终点。状态变化、因果和机制用资料支持的对象、状态及有含义的有向边：概念机制图保留该概念的一般对象、核心环节及真实作用关系；案例图呈现已交代情境中的具体对象和变化。概念建立页的主图应解释一般机制，辅助例子可以在讲稿或独立应用画面中具化，不把概念主图替换成某个例子的特殊流程，也不把案例中的特殊步骤说成概念的普遍组成。图中对象的范围须与所教概念一致：跨场景概念采用其共通的主体、变量和作用关系，不能拿某种应用特有的对象或过程限制一般原理；概念本身属于特定领域时保留必要领域术语。边两端与标签的主语、对象和作用一致，多个主体共同影响结果不自动意味着互相直接改变对方策略或必须轮流回应。一般机制仍须使用准确术语及有内容的作用关系，不能只写空泛的“输入—过程—输出”。相互影响保留双方作用或反馈；共同维度比较用对齐的短标签与表格，各格只写资料实际支持的性质，未限定或未说明不等于“无”，不为填满对称单元格推测另一对象没有该性质。数量趋势用有真实数据依据的图表；外形、空间或情境观察才采用有帮助的原图或插画。独立事实或严谨定义用简洁文字即可。不要把所有知识画成线性流程，不用连接线装饰卡片，不设图表数量、比例或每页固定套路。
一张图先服务一个明确观察任务。领域中的状态演化、双方作用，与教师事后归因、解释顺序不是同一类连接，不能混画成同一套反馈；分析方法可由图外短提示和完整讲稿说明，确需另一张图时在同次首稿单独组织。完整图指本页所选解释范围内的真实关系完整，不是把本节所有术语和讲稿句子都塞成节点与边。节点用准确对象或状态，边用简明作用或条件标签，详细理由由讲稿展开；复杂到难以看清的两个观察任务在本次规划分开展示，不缩字、不删真实关系。概览先建立观察框架，不提前复制展开页的全部定义和难点；综合比较只保留提供新辨析价值的维度，不再加一行重复其他行的判别提示。
displayGroups 采纳学生当前理解、观察和判断需要直接查看的核心信息。概念的准确含义、机制主图、核心难点和必要判断边界各有认识作用；图文互补不等于只留图和一句难点，也不以字数最少为目标。图中已准确表达的节点、边、方向及条件本身就是可见内容，无需另抄逐节点清单；但概括概念本质的完整短句、说明图中关系为何构成该概念的定义，以及图外的难点、条件和判据，不因出现相似术语就被当作重复删掉。必要定义或核心命题直接可见，按内容选择主次与空间，不强制四个栏目或固定左右栏。多个独立自问、条件或判据各有独立可见落点，图只能承担其真实表达的内容，不能替代未表示的额外判别维度或第三个问题；图外仍必需的限定就近保留。仅当正式图确实独立表达本页完整认识、无额外定义和限定责任时才可给 displayGroups:[]，并提供完整有效的 visualRelationship.diagram；空文字加“此处放图”等描述不能代替实际图。标签简洁而含义完整，不能删除否定、量词、对象边界或准确术语来腾空间。案例需判断的事实仍完整显示，不把必要情境移入口播。
原生图沿用 visualRelationship.diagram 的稳定节点与全部真实边、条件、反馈和出口，不输出坐标。preferredForm 与实际对象一致：diagram 必须有真实完整图，table 必须有 comparison 或已提供的真实表，mixed 只用于不同介质各承担必要信息的情况。静态图足够时不额外规划动画或互动；资源开关分别遵守，原生图不依赖图片生成开关。保留教材原图、全部应教内容、来源与原有时间预算。
概览建立观察框架，展开页解释关系，综合页整合关键差异。综合比较页的新增认识是各类的区别、联系与判别依据；已在展开页解释清楚的属性可以完整留表供回看，不要求再逐格承担一次新教职责。讲稿针对真实易混淆的判断说明依据，调用相关维度并说明其他结论在何种条件下成立，不把整张表再口头展开一次；首次承担的必要解释仍完整讲清。没有新的观察或整合任务时，不在开头和结尾重复同一张完整比较表，也不靠同义要点填满留白。连续讲稿直接依据原文保留完整定义、推理、因果、必要条件和案例，结合概念主图解释各环节为什么这样联系，再用具体情境帮助理解和迁移；案例分析说明具体事实如何满足一般条件，回到所教概念，不用一个例子的叙事代替一般原理。按画面的实际对象带学生思考，讲清关键差异及其依据，不逐格朗读表格。所有“看这条箭头、这个状态、这一列”的指称须在当前页真实可见；展示变化与所讲段落保持一致，不让图文与声音各讲一套。`;

/** Extracted from 4615a98d's section planner without its course regrouping. */
export function archivedPageRange(teachingBudgetSec: number, points: readonly KnowledgePoint[]) {
  const budget = Math.max(1, teachingBudgetSec);
  const min = Math.max(1, Math.ceil(budget / 180));
  const contentPageNeed = Math.ceil(points.reduce((sum, point) => sum + 1.5
    + (point.level === 'core' ? 0.75 : point.level === 'application' ? 0.5 : 0.25)
    + (point.masteryBoundary?.trim() ? 0.5 : 0), 0));
  const max = Math.max(min, Math.min(Math.max(min, contentPageNeed), Math.max(min, Math.floor(budget / 45))));
  return { suggestedPageRange: [min, max], maxPages: Math.max(min, Math.floor(budget / 30)) };
}
