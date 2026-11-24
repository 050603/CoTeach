import type { DocumentCollaborationIntent } from './document-policy';

/** An explicit destination can turn feedback or a checklist into an edit. */
export function requestsLocatedDocumentDelivery(request: string): boolean {
  return request.split(/[，。；！？,:;!?\n]/u).some(part => {
    const clause = part.replace(/\s+/g, '');
    if (/(?:怎么|怎样|如何|为什么|是否|要不要|该不该|可不可以|能不能|能否|可以吗|合适吗|吗$|不要|无需|不需要|不用|别|禁止|先不|暂不|不必|我(?:们)?自己)/u.test(clause)) return false;
    if (/(?:已经|刚刚|我(?:们)?(?:刚|会|准备|打算)|如果|假如)/u.test(clause)) return false;
    return /(?:插入|插到|插在|接入|接到|并入|放到|放入|放进|放在|添加到|加到|写到|写进|写入|追加到).{0,50}?(?:附录|正文|报告|文稿|文档|教案|讲稿|草稿|方案中|表格|表中|段落|这段|原段|第.{1,4}段|段.{0,2}[前后]|[节章标题].{0,8}[前后]|原文.{0,16}[前后]|[”」』].{0,3}[前后])/u.test(clause)
      || /(?:在|紧接|跟在).{0,40}(?:段落|标题|段|节|章|文末|附录|[”」』]).{0,8}(?:插入|加入|加上|添加|追加|放上|写上)/u.test(clause)
      || /(?:把|将).{1,30}(?:应用|用|加|放|补|填|接)(?:进去|上去|上)(?:吧)?$|(?:接上|接着|续接)(?:上|原|现有|这[张个]?)表.{0,16}(?:继续写|续写|续填)|(?:直接|帮我|动手)(?:改|修改)(?:文件|正文|文稿|文档|教案|报告)/u.test(clause)
      || /^(?:(?:请|麻烦)?(?:你|帮我)?(?:直接|先|再)?)?(?:替换(?:为|成|掉)|删去|删掉|删除|按(?:照)?(?:这个|刚才的|上述)(?:条目|要求|方案|思路)?(?:来)?(?:修改|改)(?:吧|一下)?$)/u.test(clause);
  });
}

/** Questions about material are discussion, not permission to author material. */
export function inferDocumentMemberIntent(request: string, selectedText?: string): DocumentCollaborationIntent {
  const value = request.replace(/\s+/g, '');
  // A student reporting their choice or correcting an earlier result is part
  // of the dialogue. A separate instruction can still authorize drafting.
  const clauses = value.split(/[，。；！？,:;!?]/u).filter(Boolean);
  if (requestsLocatedDocumentDelivery(request)) return selectedText ? 'edit' : 'delegate';
  if (clauses.length && clauses.every(clause => /^(?:我(?:们)?(?:已经|刚刚|刚才)|已(?:经)?(?:把|将))/u.test(clause))) return 'discuss';
  const feedbackQuestion = /(?:看看|看下|看一下|检查|审阅|核对).{0,28}(?:有没有|是否|会不会|哪里)/u;
  const draftInstruction = /(?:请|帮我|帮我们|按(?:照)?(?:这个|刚才|上面|我们)|把|将|直接).{0,32}(?:写进|写入|落稿|成稿|起草|写成|形成初稿|整理成)|^(?:落稿|成稿|起草|写进|写入|整理成)(?:吧|文稿|一段|初稿|草稿)/u;
  const prohibitsDraft = /(?:不要|不用|无需|不必|别|先不|暂不).{0,6}(?:写|改|落稿|成稿|起草|整理)/u;
  if (clauses.some(clause => draftInstruction.test(clause) && !feedbackQuestion.test(clause) && !prohibitsDraft.test(clause))
    && !/(?:怎么|怎样|如何|可以吗|是否合适)/u.test(value)) return 'delegate';
  if (clauses.some(clause => prohibitsDraft.test(clause))
    && clauses.every(clause => prohibitsDraft.test(clause) || /^(?:请|先|只|暂时|我们|我)*(?:讨论|检查|审阅|核对|选|认为|更正)/u.test(clause))) {
    return /检查|审阅|核对/u.test(value) ? 'check' : 'discuss';
  }
  if (clauses.some(clause => /^(?:我|我们|更正|纠正一下|刚才.{0,4}说错)/u.test(clause))
    && /(?:选择|决定|选用|改用|改为|改成|原先|说错|纠正|更正|试了|测得|测到|测了)/u.test(value)
    && !clauses.some(clause => /(?:帮我|替我|帮我们|替我们|麻烦|请|你来|交给你)|^(?:把|将|直接|先|再)?(?:写|改|整理|检查|对照|评价|解释|总结|讨论|落稿|起草)/u.test(clause)
      && !/^改(?:用|为|成).+(?:之后|以后|时|后).+/u.test(clause))
    && !/[？?]/u.test(request)) return 'discuss';
  if (/(?:怎么|怎样|如何|教我).{0,16}(?:检查|看看|看下).{0,16}(?:并|然后|顺便)(?:直接)?(?:修改|修正|纠正|润色)/.test(value)) return 'discuss';
  if (/(?:检查|看看|看下).{0,16}(?:并|然后|顺便)(?:直接)?(?:修改|修正|纠正|润色)/.test(value)
    && !/(?:不要|不用|不必|别)(?:直接)?(?:修改|修正|纠正|润色)/.test(value)) return selectedText ? 'edit' : 'delegate';
  if (clauses.length === 1 && feedbackQuestion.test(value)) return 'check';
  if (selectedText && /(?:修正|改|润色|校对|重写|精简|扩写|调整表达|格式|纠正|统一|排版)/.test(value)
    && !/(?:怎么|怎样|如何|为什么|什么意思|是否|能不能)/.test(value)) return 'edit';
  // A request for a reviewable delivery still delegates work. Inspect the
  // positive instruction itself before ancillary words such as “审阅”; a
  // question about how to modify something is not an instruction to modify it.
  const explicitWork = value.split(/[，。；！？,:;!?]/).some(clause =>
    /^(?:(?:请)?(?:帮我|替我|帮我们|替我们|你来)|请(?:直接)?|直接|只|仅|先|再)?(?:整理|归纳|查找|检索|补充|制作|生成|写出|统一|修正|修改|改为|改成|改(?!变|善|进)|调整|补齐|校对|润色|重写|纠正|排成|分组|排版|选定|评定|补成)/.test(clause)
    || /^(?:请)?(?:就)?按(?:照)?(?:刚才|刚刚|上面|上述|之前|已确认).{0,8}(?:方案|计划|建议)(?:直接)?(?:修改|执行)/.test(clause)
    || /^(?:请)?(?:(?:帮我|替我|帮我们|替我们)(?:把|将)|把|将).{0,32}(?:排成|改为|改成|修正|统一|制作)/.test(clause));
  if (explicitWork && !/(?:怎么|怎样|如何|为什么|什么意思|能否|是否|能不能|可以吗)/.test(value)) return 'delegate';
  if (/(?:检查|审阅|(?:看看|看下|看一下).{0,24}(?:有没有|是否|会不会|哪里)|哪里.{0,5}问题|哪里不|是否完整|是否可靠|是否一致|有没有.{0,5}(?:问题|夸大)|哪里有问题|(?:看看|看下|看一下).{0,30}(?:修改|改进|完善|问题)|(?:什么|哪些|哪里).{0,8}(?:可以|需要|能).{0,4}(?:修改|改进|完善))/.test(value)) return 'check';
  if (/(?:解释|讨论).{0,12}(?:概念|方法|思路)|(?:列出|提供|梳理).{0,10}(?:比较|分析|评价).{0,4}(?:维度|方法|步骤)/.test(value)) return 'discuss';
  const politeTask = /(?:能不能|能否|是否可以|可不可以|可以)(?:请)?(?:帮我|替我|帮我们|替我们)/.test(value);
  if (/(?:怎么|怎样|如何|为什么|什么意思|能否|是否|能不能|可以吗|可靠吗)/.test(value)
    && !politeTask && !/(?:请直接|直接替我|替我完成)/.test(value)) return 'discuss';
  if (/(?:总结|梳理进展|概括|完成和未完成|已完成和待完成)/.test(value)) return 'summarize';
  if (/^(?:我|我们)(?:想|希望|打算|准备)(?:要)?(?:做|写|制作|生成)/.test(value)
    && !/(?:帮我|替我|帮我们|替我们|请|你来|交给你)/.test(value)) return 'discuss';
  if (/(?:整理|归纳|查找|检索|补充|添加|插入|追加|列出|制作|生成|写|做|统一|修正|修改|改为|改成|改通顺|调整|补齐|校对|润色|精简|完善|重写|纠正|排成|分组|排版|选定|选择|评定|补成|补.{0,8}(?:份|数据|记录))/.test(value)
    || /(?:你来|交给你|辅助工作|帮我弄)/.test(value)) return 'delegate';
  return 'discuss';
}
