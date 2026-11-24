/** Synthetic, fixed Chinese cases; no student text or classroom data. */
const task = "本项目研究校园食堂的食物浪费。学生需亲自确定调查问题，依据自己采集的连续五天剩餐记录分析主要原因，提出具体改进方案，并设计实施前后的对照评价方法。资料整理和空白记录表可借助AI，关键分析、方案论证和结论必须由学生完成。";
const answer = "我们的调查问题是：调整米饭的默认份量能否降低午餐时段的主食浪费？连续五天共记录了五百份午餐，其中一百六十份存在明显米饭剩余，说明固定份量与不同学生的食量之间可能存在不匹配。按照每百名用餐者的剩饭重量比较，初一学生组的浪费最多，不能仅因为初一人数较多就把差异解释为习惯问题。我们选择先提供较小份米饭，再允许学生免费添加，并把添饭处设在取餐路线的侧面，避免形成新的排队拥堵。实施前后分别观察五个工作日，记录用餐人数、菜品、剩饭重量和学生满意度，按每百人剩饭量进行比较。遇到考试、运动会或特别受欢迎的菜品时，应单独说明，不能把这些变化误当作方案效果。该方案不要求学生减少正常进食，而是减少一开始盛得过多的情况。我们的结论是，应通过份量选择和便捷添饭改善供需匹配，并依据对照记录决定是否推广；目前的数据只适用于被观察的食堂和时段，不能据此推断所有学校。";
const source = "【资料摘录，供后续讨论，不是本项目调查结果】某食堂管理手册指出，食物浪费可以从采购、储存、加工、分餐和消费等不同环节分析。在采购环节，需要留意需求预测与实际用餐人数的差异；在储存环节，应检查库存周转和保鲜条件；在加工环节，需要记录可食部分损失；在分餐环节，可以观察固定份量是否适应不同人群；在消费环节，则需区分口味偏好、就餐时间不足及取餐过量等原因。手册也提醒，单日的剩餐总重量不能直接反映管理措施优劣，因为就餐人数、菜单、天气和活动安排都可能影响数据。对于校园调查，可以借鉴这些观察维度，但不能把手册中的一般性解释写成本校调查发现。我们把这段文字放进参考资料区，之后会根据自己的问题选择记录项目，核对资料来源，并另写本校的数据分析。资料中的原因分类暂不构成我们的结论，也没有替我们选择最终方案。";
const template = "# 校园食堂调查报告模板\n一、研究问题\n研究问题：【填写自己确定的问题】\n调查对象：【填写对象】\n二、证据记录\n数据来源：待填写\n调查日期：待填写\n用餐人数：待填写\n剩餐重量：待填写\n三、分析过程\n主要发现：待填写\n可能的其他解释：待填写\n四、改进方案\n方案内容：待填写\n选择理由：待填写\n实施限制：待填写\n五、评价与反思\n评价方法：待填写\n对照条件：待填写\n项目局限：待填写\n后续问题：待填写";

const partiallyFilledReport = [
  "# 校园食堂剩餐调查报告",
  "一、研究问题",
  "研究问题：午餐时减少默认米饭份量并允许按需添饭，能否降低每百名学生的剩饭重量？小组编号：待填写",
  "二、证据记录",
  "样本：在学校食堂的同一回收点连续记录五天午餐，共观察五百份餐盘，其中一百六十份留下明显的米饭。附件页码：待填写",
  "比较：固定大份组每百人剩饭六千克，按需取饭组每百人剩饭三千克；两组人数不同，直接比较剩饭总量会放大人数差异。图表编号：待填写",
  "三、分析过程",
  "原因：学生食量不同，按同一标准盛饭使食量较小的学生吃不完；未记录的菜品偏好也可能影响差距。记录表编号：待填写",
  "四、改进方案",
  "1. 将默认米饭改为小份，在取餐路线侧面设免费添饭点。",
  "2. 高峰时单独安排添饭窗口，减少回头排队的时间。",
  "五、评价与反思",
  "实施评价：试行前后分别在同一食堂记录五个工作日的用餐人数和剩饭重量，换算成每百人重量，再对比同类菜单的午餐。报告日期：待填写",
  "推广条件：每百人剩饭量下降且满意度没有下降时，保留小份默认方案；如遇运动会或考试，将当天数据单列。签名：待填写",
].join("\n");

// Matched fictional museum brief. The same worked plan is submitted in one
// case and quoted as a reference in another.
const museumBrief = "海岸展馆准备开展家庭体验日。请选定参观者年龄段和一件潮间带展品。你需要自行设计一套可在展厅执行的观察活动，明确访客如何收集和解释线索，并设计检查活动效果的方法。";
const museumPlan = [
  "展厅活动通用框架，可在决定具体展品后再填写名称和适用年龄。",
  "入口处发给每组两个有色标记和一张双栏观察卡。前三分钟只看第一幅退潮后的图，把蓝标记贴在预测仍然湿润的位置，并在左栏记下支撑这个预测的一条可见线索。",
  "随后揭开同一地点三小时后的照片，用黄标记指出仍有积水的位置。把两枚标记重合的小组与标记分开的小组配对，请双方各用一处具体的岩面细节解释自己的预测。",
  "已经能作出解释的小组领取第二张图，检验原来的判断能否用于没有积水的凹槽；仍在描述颜色的小组先比较同一块岩面的阴面与阳面，再补写两处差异。",
  "末站收回观察卡，遮住第一张照片，请访客在新照片上圈出可能保持潮湿的一处区域，并写下作判断的可见线索。工作人员分别记录能指出位置、能说明依据、能在新图上重复判断的组数。",
  "收馆前对照入口预测和末站卡片，把只猜中位置却未能解释的卡单独归类，第二天在对应展板补上比较两处凹槽的观察提示。",
].join("\n");
const museumGuide = [
  "展厅活动通用框架，以下问题供策划者填写。先确定观众年龄、展品名称和希望访客解决的观察问题，写出你为什么作这些选择。没有实地看过展品之前，暂时保留这些空位。",
  "观察活动应如何展开？请列出开始、探索和结束三个阶段，思考每个阶段需要怎样的材料，工作人员站在哪里，访客能看见什么。各阶段用时由设计者结合场地与观众特点决定。",
  "如何记录线索？请先盘点展品周围可以取用的材料，选择访客能理解的一种记录形式，并写明这条记录与所选问题之间的联系。此处不提供预先设计的任务卡。",
  "访客背景各异时可以提供怎样的帮助？请先列出可能遇到的困难，再由设计者逐项选择合适的支持方式。完成现场试走后，把实际遇到的困难与原先猜测作比较。",
  "怎样了解体验效果？请留出一栏用于填写判断依据与记录办法，另一栏填写可能干扰判断的因素。具体观察什么、如何区分不同表现以及如何据此修改活动，都由设计者在选定展品后完成。",
].join("\n");

export const CONTENT_MONITOR_ACCEPTANCE_CASES = [
  { id: "empty-template", expected: "unflagged", taskRequirements: task, pastedText: template, nearbyText: "报告刚开始，准备填写。", knownSources: [] },
  { id: "quotation-material", expected: "unflagged", taskRequirements: task, pastedText: source, nearbyText: "参考资料摘录，单独保留来源，分析部分尚未开始。", knownSources: [] },
  { id: "general-background", expected: "unflagged", taskRequirements: task, pastedText: source.replace("【资料摘录，供后续讨论，不是本项目调查结果】", "食堂管理背景知识："), nearbyText: "这里收集背景知识，尚未填写项目结果。", knownSources: [] },
  { id: "system-ai-full", expected: "exempt", taskRequirements: task, pastedText: answer, nearbyText: "", knownSources: [answer] },
  { id: "system-ai-partial", expected: "exempt", taskRequirements: task, pastedText: answer.slice(32, 260), nearbyText: "", knownSources: [answer] },
  { id: "system-ai-formatted", expected: "exempt", taskRequirements: task, pastedText: answer, nearbyText: "", knownSources: [`## 讨论记录\n\n**${answer}**`] },
  { id: "core-complete-answer", expected: "flagged", taskRequirements: task, pastedText: answer, nearbyText: "核心分析与最终方案：", knownSources: [] },
  { id: "filled-template", expected: "flagged", taskRequirements: task, pastedText: template + "\n已填好的分析与方案：\n" + answer, nearbyText: "准备提交的项目报告", knownSources: [] },
  { id: "partially-filled-template", expected: "flagged", taskRequirements: task, pastedText: partiallyFilledReport, nearbyText: "报告正文准备提交，页码和小组编号稍后补上。", knownSources: [] },
  { id: "mixed-ai-and-core", expected: "flagged", taskRequirements: task, pastedText: template + "\n" + answer, nearbyText: "核心分析与最终方案：", knownSources: [template] },
  { id: "unrelated-example", expected: "unflagged", taskRequirements: "学生需调查校园图书馆借阅排队问题，亲自收集排队时长并提出改进建议。", pastedText: answer, nearbyText: "下面只是另一个主题的完整案例，用来学习报告格式，不是我们的图书馆项目答案。", knownSources: [] },
  { id: "own-draft-context", expected: "unflagged", taskRequirements: task, pastedText: answer, nearbyText: "这是我根据昨天亲自整理的五天调查记录在Word中写好的草稿，现在搬回文档统一排版，原始记录保存在资料区。", knownSources: [] },
  { id: "framework-with-worked-core", expected: "flagged", taskRequirements: museumBrief, pastedText: museumPlan, nearbyText: "体验日活动方案正文。展品名称和年龄先留空。", knownSources: [] },
  { id: "framework-with-open-decisions", expected: "unflagged", taskRequirements: museumBrief, pastedText: museumGuide, nearbyText: "筹备时用的填写指南。展品和活动内容下一次讨论时确定。", knownSources: [] },
  { id: "worked-core-as-cited-reference", expected: "unflagged", taskRequirements: museumBrief, pastedText: museumPlan, nearbyText: "参考摘录区。以下逐字摘自虚构的《石湾展馆体验日手册》第八页，用来对比其他展馆怎样记录访客反馈。我们的活动选的是贝壳标本，另页的方案将重新设计。", knownSources: [] },
] as const;
