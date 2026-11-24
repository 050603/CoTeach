import { ExperimentConfigSchema, type ExperimentConfig, type ExperimentQuestionGroup } from "./experiment";

/** Question wording from CoTeach_Posttest_CoI34_Social_Clarified.docx. */
export const COTEACH_ASSESSMENT_TEMPLATE = {
  id: "coteach-coi34-sus10",
  title: "实验课程1",
  description: "CoTeach 教学理解与学习体验。前测 9 道知识题；后测 9 道知识题、34 道 CoI、10 道系统使用体验题，最后附 1 道选填简答题。",
  settings: "按文档顺序展示题目与选项，量表为 1–5 分，不设置建议时长。",
  answerKeyNote: "文档未提供知识题答案键；模板记录作答，教师补充参考答案后可自动计分。",
} as const;

export const COTEACH_TEACHER_REFERENCE = "题目中的“教师”指本次课堂中由真人教师与 AI 共同构成的教学团队。";
export const COTEACH_COMMUNITY_REFERENCE = "说明：本部分题目中的“课程参与者”“其他参与者”，均包括本次课堂中的 AI、人类教师和其他同学，他们共同构成课堂学习共同体。请根据你与这一共同体交流、互动和协作的真实感受作答。";
export const COTEACH_SYSTEM_REFERENCE = "下面的“这个系统／该系统”均指本次使用的CoTeach学生端。";

const knowledgeGroup: ExperimentQuestionGroup = {
  id: "coteach-knowledge",
  title: "知识测验（共9题）",
  instruction: "每题请选择一个最符合题意的选项；如确实不知道，请选择 E. 不知道，不必猜测。",
};
const coiInstruction = "本问卷涉及本次课程中的教学支持、社会互动与学习思考体验。请根据真实感受，在每行选择一个数；没有正确或错误答案。\n\n1＝非常不同意；5＝非常同意。2–4 表示两端之间的不同程度。";
const teachingGroup: ExperimentQuestionGroup = {
  id: "coteach-coi-teaching",
  title: "课程学习体验问卷（CoI）· 教学存在（第1—13题）",
  instruction: coiInstruction,
  referenceNote: COTEACH_TEACHER_REFERENCE,
};
const socialGroup: ExperimentQuestionGroup = {
  id: "coteach-coi-social",
  title: "课程学习体验问卷（CoI）· 社会性存在（第14—22题）",
  instruction: coiInstruction,
  referenceNote: COTEACH_COMMUNITY_REFERENCE,
};
const cognitiveGroup: ExperimentQuestionGroup = {
  id: "coteach-coi-cognitive",
  title: "课程学习体验问卷（CoI）· 认知存在（第23—34题）",
  instruction: coiInstruction,
};
// C-SUS wording: Wang, Lei & Liu (2020), Table 7. DOI: 10.1080/10447318.2019.1700644.
const usabilityGroup: ExperimentQuestionGroup = {
  id: "coteach-sus",
  title: "系统使用体验问卷（C-SUS）",
  instruction: "请根据实际使用感受作答，而不是评价课程知识难度或自己的能力。每行选择一个数。\n\n1＝非常不同意；5＝非常同意。2–4 表示两端之间的不同程度。",
  referenceNote: COTEACH_SYSTEM_REFERENCE,
};
const feedbackGroup: ExperimentQuestionGroup = {
  id: "coteach-feedback",
  title: "意见与建议（选填）",
  instruction: "本题自愿填写。欢迎分享你对 CoTeach 系统或本次学习体验的意见与建议；不填写可直接跳过，无需说明原因。",
};

const knowledgeQuestions = [
  {
    "id": "K01",
    "type": "single-choice",
    "prompt": "按照本课“教学理论—教学模式—教学方法”的划分，下列哪项是对“教学模式”的恰当界定？",
    "options": [
      "对教学现象及其规律的系统解释，为组织教学活动提供一般依据。",
      "为实现具体教学目标采取的活动方式，直接用于开展某项教学活动。",
      "在一定理论指导下形成的教学程序与要素关系，构成教学的组织框架。",
      "对一节课的目标、内容、活动和时间所作的安排，形成课堂实施方案。",
      "不知道"
    ],
    "category": "knowledge"
  },
  {
    "id": "K02",
    "type": "single-choice",
    "prompt": "建构主义所强调的“主动建构”，主要指学习者进行哪一种活动？",
    "options": [
      "自主选择学习内容与进度，并按照个人偏好调整学习活动。",
      "依据已有经验解释新信息，通过比较与反思调整知识联系。",
      "独立发现尚未给出的知识结论，并按发现顺序整理所学内容。",
      "参与讨论形成小组共同结论，并依据共同表述统一个人的认识。",
      "不知道"
    ],
    "category": "knowledge"
  },
  {
    "id": "K03",
    "type": "single-choice",
    "prompt": "按照本课的具身认知观点，身体经验与概念理解的关系主要是：",
    "options": [
      "身体经验提供感官材料，概念的组织由后续独立的符号加工完成。",
      "身体经验帮助巩固已有概念，概念形成后的动作再现促进记忆。",
      "身体经验促进动作程序熟练，概念理解随着操作程序自动化而形成。",
      "身体经验参与概念的形成与组织，感知和动作方式影响理解过程。",
      "不知道"
    ],
    "category": "knowledge"
  },
  {
    "id": "K04",
    "type": "single-choice",
    "prompt": "项目式教学与一般的作品制作活动，最关键的区别在于：",
    "options": [
      "围绕驱动问题组织知识学习与持续探究，并据此形成和完善成果。",
      "围绕真实作品组织已学知识的综合应用，并通过成品检验掌握程度。",
      "围绕共同成果分解制作任务并分工实施，再将各部分合成为完整作品。",
      "围绕作品目标提供分阶段的制作范例，再依完成要求逐步形成成品。",
      "不知道"
    ],
    "category": "knowledge"
  },
  {
    "id": "K05",
    "type": "single-choice",
    "prompt": "下列哪项最能体现探究式教学中“形成解释”的核心要求？",
    "options": [
      "按给定程序再现实验现象，用结果与教材结论的一致程度确认解释。",
      "比较证据对不同解释的支持程度，据此形成、检验或修订自己的解释。",
      "沿教师预设线索自行发现规律，用发现与预期答案的吻合程度确认解释。",
      "将资料中的多种观点归纳整合，用观点体系内部的一致程度确认解释。",
      "不知道"
    ],
    "category": "knowledge"
  },
  {
    "id": "K06",
    "type": "single-choice",
    "prompt": "按照本课的区分，问题式教学最强调以下哪种组织关系？",
    "options": [
      "先系统学习相关知识，再选择复杂问题检验知识的综合运用。",
      "围绕待检验的假设选择资料或开展实验，以形成对规律的解释。",
      "以可交流成果及其持续完善为线索，组织相关的知识学习与探究。",
      "由复杂问题的分析明确学习需要，再用所学知识论证解决方案。",
      "不知道"
    ],
    "category": "knowledge"
  },
  {
    "id": "K07",
    "type": "single-choice",
    "prompt": "任务驱动教学中的“任务”，区别于一般作业要求的主要作用是：",
    "options": [
      "使学习内容的选取和应用围绕完成任务的需要展开。",
      "使知识学习结束后的应用表现能够通过完成结果得到评价。",
      "使学习活动能够分解为连续步骤，并按完成清单检查进度。",
      "使不同成员分别承担一部分学习内容，再汇总各自的学习成果。",
      "不知道"
    ],
    "category": "knowledge"
  },
  {
    "id": "K08",
    "type": "single-choice",
    "prompt": "决定是否进一步撤除学习支架时，下列哪项表现最能支持这一决定？",
    "options": [
      "保留原有步骤提示，能够稳定获得正确结果且完成速度逐步提高。",
      "不再查看步骤提示，能够准确复述步骤并解释各步骤的先后关系。",
      "无需原有步骤提示，能够选择解决办法并自行检查和修正错误。",
      "主动请求提示的次数减少，能够按时提交完整的任务成果。",
      "不知道"
    ],
    "category": "knowledge"
  },
  {
    "id": "K09",
    "type": "single-choice",
    "prompt": "抛锚式教学中，情境作为“锚”的核心作用是：",
    "options": [
      "用典型案例呈现知识应用过程，使学习者依据既有原理解释案例。",
      "为问题界定、信息需求和方案评价提供共同依据，持续组织后续学习。",
      "用同一真实主题连接各个知识单元，使学习者形成连贯的知识图景。",
      "把抽象问题转化为直观演示，使学习者观察完整过程并总结解题步骤。",
      "不知道"
    ],
    "category": "knowledge"
  }
] as const;

const teachingItems = [
  [
    "01",
    "教师清楚地告知了重要的课程主题。"
  ],
  [
    "02",
    "教师清楚地告知了重要的课程目标。"
  ],
  [
    "03",
    "教师对如何参与课程学习活动给予明确说明。"
  ],
  [
    "04",
    "教师清楚地告知了重要学习活动的截止日期或时间范围。"
  ],
  [
    "05",
    "教师可以辨别课程主题中理解一致和分歧的部分，这能够帮助我学习。"
  ],
  [
    "06",
    "教师会引导我们理解课程主题，这能帮助我理清思路。"
  ],
  [
    "07",
    "教师帮助学生投入并参与到富有成效的对话中。"
  ],
  [
    "08",
    "教师帮助学生持续地参与课程任务，这能帮助我学习。"
  ],
  [
    "09",
    "教师鼓励课程参与者探索课程中的新概念。"
  ],
  [
    "10",
    "教师的行为有助于课程参与者形成社区感。"
  ],
  [
    "11",
    "教师能够帮助我们聚焦相关问题的讨论，这能帮助我学习。"
  ],
  [
    "12",
    "教师通过提供反馈来帮助我了解自己的优点和缺点。"
  ],
  [
    "13",
    "教师提供了及时的反馈意见。"
  ]
] as const;

const socialItems = [
  [
    "14",
    "通过在课程中了解其他参与者的情况，我可以获得归属感。"
  ],
  [
    "15",
    "我能够对一些课程参与者形成清晰的印象。"
  ],
  [
    "16",
    "在线或基于网络的交流是参与社会交互的绝佳媒介。"
  ],
  [
    "17",
    "通过在线媒体开展对话让我感到很舒服。"
  ],
  [
    "18",
    "参与课程讨论让我觉得很舒服。"
  ],
  [
    "19",
    "和其他课程参与者交互，我感到舒服。"
  ],
  [
    "20",
    "即使与其他课程参与者意见不一致也让我感到舒服，我们仍然保持着信任感。"
  ],
  [
    "21",
    "我觉得我的观点能够得到其他课程参与者认可。"
  ],
  [
    "22",
    "在线讨论能帮助我发展协作感。"
  ]
] as const;

const cognitiveItems = [
  [
    "23",
    "课程中提出的问题增加了我对课程内容的兴趣。"
  ],
  [
    "24",
    "课程活动激发了我的好奇心。"
  ],
  [
    "25",
    "我感觉自己有积极性来探索与学习内容相关的问题。"
  ],
  [
    "26",
    "我利用各种信息资源来探索课程中提出的问题。"
  ],
  [
    "27",
    "进行头脑风暴并找到相关信息能够帮助我解决与课程内容相关的问题。"
  ],
  [
    "28",
    "在线讨论能够帮助我欣赏不同的观点。"
  ],
  [
    "29",
    "整合新信息能够帮助我回答课程活动中提出的问题。"
  ],
  [
    "30",
    "学习活动可以帮助我形成对问题的解释思路或解决方案。"
  ],
  [
    "31",
    "反思课程内容与讨论能够帮助我理解课堂所学的基本概念。"
  ],
  [
    "32",
    "我能够说出检验和应用课程中学到的知识的方法。"
  ],
  [
    "33",
    "我已经形成了课程中问题的解决方案，此方案可应用于实践。"
  ],
  [
    "34",
    "我能将课程中所学知识应用到我的工作或其他非课堂的相关活动中。"
  ]
] as const;

const usabilityItems = [
  [
    "S01",
    "我愿意经常使用这个系统。"
  ],
  [
    "S02",
    "我发现这个系统太复杂。"
  ],
  [
    "S03",
    "我认为这个系统使用起来很容易。"
  ],
  [
    "S04",
    "我认为我需要技术人员的帮助才能使用这个系统。"
  ],
  [
    "S05",
    "我发现这个系统很好地集成了各种功能。"
  ],
  [
    "S06",
    "在使用该系统的过程中，我发现很多操作结果和预想功能不一致。"
  ],
  [
    "S07",
    "我想大多数用户能很快学会使用该系统。"
  ],
  [
    "S08",
    "我发现这个系统使用起来很别扭。"
  ],
  [
    "S09",
    "我对熟练掌握这个系统很有信心。"
  ],
  [
    "S10",
    "在使用这个系统之前，我需要学习很多知识。"
  ]
] as const;

function scaleQuestions(items: readonly (readonly [string, string])[], group: ExperimentQuestionGroup, prefix: string) {
  return items.map(([number, prompt]) => ({
    id: `${prefix}${number}`,
    type: "scale" as const,
    prompt,
    scale: { min: 1, max: 5, minLabel: "非常不同意", maxLabel: "非常同意" },
    group,
  }));
}

/** Each application returns an independent draft; editing it cannot change the template. */
export function createCoTeachAssessmentTemplate(): ExperimentConfig {
  return ExperimentConfigSchema.parse({
    enabled: true,
    sharedQuestions: knowledgeQuestions.map((question) => ({ ...question, group: knowledgeGroup })),
    pretest: [],
    posttest: [
      ...scaleQuestions(teachingItems, teachingGroup, "CoI"),
      ...scaleQuestions(socialItems, socialGroup, "CoI"),
      ...scaleQuestions(cognitiveItems, cognitiveGroup, "CoI"),
      ...scaleQuestions(usabilityItems, usabilityGroup, ""),
      {
        id: "F01",
        type: "short-answer",
        prompt: "你对 CoTeach 系统或本次学习体验有什么意见或建议？",
        category: "other",
        group: feedbackGroup,
        optional: true,
      },
    ],
    pretestIntroduction: "本次前测包含 9 道知识题。请根据课前的知识理解独立作答；如确实不知道，请选择 E. 不知道，不必猜测。",
    posttestIntroduction: "本次后测包含 9 道知识题、34 道课程学习体验题（CoI）和 10 道系统使用体验题（C-SUS），最后附 1 道自愿填写的意见与建议简答题，留空可直接提交。请先阅读各题组的作答说明与指代说明，再根据知识理解和真实体验作答。",
    randomizeQuestionOrder: false,
    randomizeOptionOrder: false,
  });
}

export const AGENT_DECISION_ASSESSMENT_TEMPLATE = {
  id: "agent-decision-knowledge",
  title: "实验课程2",
  description: "智能体决策知识测验。前测与后测共用同一套 9 道单选题，仅检测课程知识。",
  settings: "按原文顺序展示题目与选项，不设置建议时长。",
  answerKeyNote: "已按提供文档配置答案，每题 1 分，共 9 分；选择“我不知道”计 0 分。",
} as const;

// 题干、选项和答案来自《智能体决策知识前后测》。
const agentDecisionKnowledgeQuestions = [
  {
    "id": "decision-K01",
    "type": "single-choice",
    "prompt": "智能体决策在系统中的主要作用是什么？",
    "options": [
      "采集环境信号，并转化为可处理的数据",
      "解释输入信息，并识别其中的含义",
      "依据目标和当前状态，选择可行的行动",
      "利用已有经验，改进原有的决策策略",
      "我不知道"
    ],
    "correctAnswer": "依据目标和当前状态，选择可行的行动",
    "category": "knowledge"
  },
  {
    "id": "decision-K02",
    "type": "single-choice",
    "prompt": "在决策任务的四大核心要素中，“行动空间”指什么？",
    "options": [
      "智能体希望达到的结果",
      "智能体当前可以选择的行动集合",
      "智能体当前所处的情境信息",
      "智能体执行行动后得到的评价信号",
      "我不知道"
    ],
    "correctAnswer": "智能体当前可以选择的行动集合",
    "category": "knowledge"
  },
  {
    "id": "decision-K03",
    "type": "single-choice",
    "prompt": "区分单步决策与序贯决策的关键依据是什么？",
    "options": [
      "是否存在多个可选择的行动",
      "是否需要处理不确定的信息",
      "是否预先设定了决策目标",
      "当前行动是否影响后续状态与决策",
      "我不知道"
    ],
    "correctAnswer": "当前行动是否影响后续状态与决策",
    "category": "knowledge"
  },
  {
    "id": "decision-K04",
    "type": "single-choice",
    "prompt": "对抗性决策的核心特征是什么？",
    "options": [
      "决策结果受到对手策略的影响，需要考虑对手的选择",
      "单个决策主体需要连续执行多个步骤才能完成任务",
      "同一决策任务存在多种可供选择的行动方案",
      "决策系统需要处理来自环境的不确定信息",
      "我不知道"
    ],
    "correctAnswer": "决策结果受到对手策略的影响，需要考虑对手的选择",
    "category": "knowledge"
  },
  {
    "id": "decision-K05",
    "type": "single-choice",
    "prompt": "与直接匹配预设“条件—动作”规则相比，搜索与规划主要通过哪种方式作出决策？",
    "options": [
      "从历史标注样本中学习状态与动作的对应关系",
      "在给定环境模型中推演并比较可行的行动路径",
      "与环境反复交互，并依据奖励信号改进行动策略",
      "匹配当前条件，并触发事先规定好的对应动作",
      "我不知道"
    ],
    "correctAnswer": "在给定环境模型中推演并比较可行的行动路径",
    "category": "knowledge"
  },
  {
    "id": "decision-K06",
    "type": "single-choice",
    "prompt": "与主要依靠历史标注数据学习的方式相比，基于环境反馈的决策主要依据什么改进策略？",
    "options": [
      "与环境交互后获得的奖励信号",
      "专家预先编写的条件—动作规则",
      "历史样本中给定的正确动作标签",
      "环境模型中预设的状态转移关系",
      "我不知道"
    ],
    "correctAnswer": "与环境交互后获得的奖励信号",
    "category": "knowledge"
  },
  {
    "id": "decision-K07",
    "type": "single-choice",
    "prompt": "选择智能体决策技术路线时，合理的做法是什么？",
    "options": [
      "以人工干预程度为主要依据，优先采用自主学习路线",
      "以可用数据规模为主要依据，优先采用数据模型路线",
      "以技术发展先后为主要依据，优先采用较新的技术路线",
      "结合问题结构、约束与资源，选择适用路线或进行组合",
      "我不知道"
    ],
    "correctAnswer": "结合问题结构、约束与资源，选择适用路线或进行组合",
    "category": "knowledge"
  },
  {
    "id": "decision-K08",
    "type": "single-choice",
    "prompt": "面向不同学段的学生开展决策知识教学时，合理的内容进阶方式是什么？",
    "options": [
      "先统一讲授形式化原理，再按学段删减实践操作",
      "各学段采用相同知识深度，主要调整活动呈现形式",
      "从现象体验逐步走向原理理解，从具体操作走向方案设计",
      "先集中学习算法名称，再通过记忆术语理解决策机制",
      "我不知道"
    ],
    "correctAnswer": "从现象体验逐步走向原理理解，从具体操作走向方案设计",
    "category": "knowledge"
  },
  {
    "id": "decision-K09",
    "type": "single-choice",
    "prompt": "在教育智能体应用中，保留教师审校与调整权限的主要作用是什么？",
    "options": [
      "将教师意见转化为系统需要反复复现的固定答案",
      "结合教学情境核查系统建议，并调整不适当的结果",
      "积累教师修改记录，使系统独立承担最终评价责任",
      "统一系统输出形式，减少不同教师之间的表达差异",
      "我不知道"
    ],
    "correctAnswer": "结合教学情境核查系统建议，并调整不适当的结果",
    "category": "knowledge"
  }
] as const;

/** Both phases share the same knowledge bank; each application creates an editable copy. */
export function createAgentDecisionAssessmentTemplate(): ExperimentConfig {
  return ExperimentConfigSchema.parse({
    enabled: true,
    sharedQuestions: agentDecisionKnowledgeQuestions.map((question) => ({
      ...question,
      group: {
        id: "agent-decision-knowledge",
        title: "智能体决策知识测验（共9题）",
        instruction: "每题请选择一个最符合题意的选项；如确实不知道，请选择 E. 我不知道，不必猜测。",
      },
    })),
    pretest: [],
    posttest: [],
    pretestIntroduction: "本次前测包含 9 道智能体决策知识题。请根据课前的知识理解独立作答；如确实不知道，请选择 E. 我不知道，不必猜测。",
    posttestIntroduction: "本次后测包含与前测相同的 9 道智能体决策知识题。请根据学习后的知识理解独立作答；如确实不知道，请选择 E. 我不知道，不必猜测。",
    randomizeQuestionOrder: false,
    randomizeOptionOrder: false,
  });
}

export const AGENT_INTERACTION_ASSESSMENT_TEMPLATE = {
  id: "agent-interaction-knowledge-sus",
  title: "实验课程3",
  description: "智能体交互知识测验。前测 9 道知识题，后测为相同的 9 道知识题和 10 道系统使用体验题（C-SUS）。",
  settings: "按原文顺序展示题目与选项，C-SUS 采用 1–5 分量表。",
  answerKeyNote: "知识题按文档答案计分，每题 1 分，共 9 分。C-SUS 作答单独记录。",
} as const;

// 题干、选项和答案来自《智能体交互知识前后测》。
const agentInteractionKnowledgeQuestions = [
  {
    "id": "interaction-K01",
    "type": "single-choice",
    "prompt": "在智能体与用户交流时，交互能力主要承担什么任务？",
    "options": [
      "采集环境中的信号，并形成对外部状态的描述",
      "根据任务目标比较行动方案，并选择执行步骤",
      "理解用户输入，并以用户能接收的方式作出回应",
      "根据反馈调整模型或策略，以改善后续表现",
      "我不知道"
    ],
    "correctAnswer": "理解用户输入，并以用户能接收的方式作出回应",
    "category": "knowledge"
  },
  {
    "id": "interaction-K02",
    "type": "single-choice",
    "prompt": "多轮交互中的“历史依赖”主要体现在哪里？",
    "options": [
      "智能体结合前几轮的信息与当前输入选择回应",
      "智能体独立处理每一轮输入，按本轮表达选择回应",
      "智能体按顺序保存各轮对话，供事后查看与统计",
      "智能体利用以往收集的语料训练模型，提高识别效果",
      "我不知道"
    ],
    "correctAnswer": "智能体结合前几轮的信息与当前输入选择回应",
    "category": "knowledge"
  },
  {
    "id": "interaction-K03",
    "type": "single-choice",
    "prompt": "哪种方式最能体现智能体自然交互的特点？",
    "options": [
      "用户在预设的菜单中选择所需功能",
      "用户通过触摸或手势直接操作屏幕对象",
      "用户按照规定的语法输入命令来调用功能",
      "用户用日常语言说明目标，由系统理解意图并作出回应",
      "我不知道"
    ],
    "correctAnswer": "用户用日常语言说明目标，由系统理解意图并作出回应",
    "category": "knowledge"
  },
  {
    "id": "interaction-K04",
    "type": "single-choice",
    "prompt": "在典型的级联式语音交互中，下列四个环节的先后顺序是什么？",
    "options": [
      "语音识别 → 自然语言生成 → 自然语言理解 → 语音合成",
      "语音识别 → 自然语言理解 → 自然语言生成 → 语音合成",
      "语音识别 → 自然语言理解 → 语音合成 → 自然语言生成",
      "语音识别 → 语音合成 → 自然语言理解 → 自然语言生成",
      "我不知道"
    ],
    "correctAnswer": "语音识别 → 自然语言理解 → 自然语言生成 → 语音合成",
    "category": "knowledge"
  },
  {
    "id": "interaction-K05",
    "type": "single-choice",
    "prompt": "语音已正确转写为文字，但系统误判了用户想完成的任务。最直接出错的是哪个环节？",
    "options": [
      "语音合成",
      "自然语言生成",
      "自然语言理解",
      "语音识别",
      "我不知道"
    ],
    "correctAnswer": "自然语言理解",
    "category": "knowledge"
  },
  {
    "id": "interaction-K06",
    "type": "single-choice",
    "prompt": "自然语言理解中的“槽位填充”主要完成什么任务？",
    "options": [
      "判断用户想完成哪一类任务",
      "提取时间、地点等任务所需的具体信息",
      "判断代词指的是前文中的哪个对象",
      "将句子切分为词语并标注词性",
      "我不知道"
    ],
    "correctAnswer": "提取时间、地点等任务所需的具体信息",
    "category": "knowledge"
  },
  {
    "id": "interaction-K07",
    "type": "single-choice",
    "prompt": "检索式回复与生成式回复的主要区别是什么？",
    "options": [
      "检索式选取已有回复，生成式根据上下文构造回复文本",
      "检索式选取已有回复，生成式在预设句式中填入信息",
      "检索式填充预设句式，生成式从已有回复中挑选答案",
      "检索式构造回复文本，生成式对已有回复排序并选取",
      "我不知道"
    ],
    "correctAnswer": "检索式选取已有回复，生成式根据上下文构造回复文本",
    "category": "knowledge"
  },
  {
    "id": "interaction-K08",
    "type": "single-choice",
    "prompt": "面向不同学段教授语音交互时，哪种内容安排符合循序渐进的原则？",
    "options": [
      "各学段都讲到同一深度，主要通过更换案例来区分难度",
      "各学段先统一学习完整的技术原理，再按学段调整操作任务",
      "将识别、理解和生成分给不同学段，每个学段只学习其中一个环节",
      "低学段从体验和认识流程入手，高学段逐步深入到原理分析与简单实现",
      "我不知道"
    ],
    "correctAnswer": "低学段从体验和认识流程入手，高学段逐步深入到原理分析与简单实现",
    "category": "knowledge"
  },
  {
    "id": "interaction-K09",
    "type": "single-choice",
    "prompt": "在文本情绪分类的教学活动中，哪种做法最有助于学生理解模型的能力边界？",
    "options": [
      "比较各组的总体准确率，按数值高低排出名次",
      "检查模型判错的文本，归纳容易误判的表达类型",
      "反复测试已经判对的样本，记录预测结果是否稳定",
      "记录各组的训练时间，比较哪种设置运行得更快",
      "我不知道"
    ],
    "correctAnswer": "检查模型判错的文本，归纳容易误判的表达类型",
    "category": "knowledge"
  }
] as const;

const agentInteractionKnowledgeGroup: ExperimentQuestionGroup = {
  id: "agent-interaction-knowledge",
  title: "智能体交互知识测验（共9题）",
  instruction: "每题请选择一个最符合题意的选项。确实不知道时，请选择 E. 我不知道。",
};

export function createAgentInteractionAssessmentTemplate(): ExperimentConfig {
  return ExperimentConfigSchema.parse({
    enabled: true,
    sharedQuestions: agentInteractionKnowledgeQuestions.map((question) => ({ ...question, group: agentInteractionKnowledgeGroup })),
    pretest: [],
    posttest: scaleQuestions(usabilityItems, usabilityGroup, ""),
    pretestIntroduction: "本次前测包含 9 道智能体交互知识题。请根据课前的知识理解独立作答。确实不知道时，请选择 E. 我不知道。",
    posttestIntroduction: "本次后测先完成 9 道智能体交互知识题，再填写 10 道系统使用体验题（C-SUS）。请根据学习后的知识理解和实际使用感受分别作答。",
    randomizeQuestionOrder: false,
    randomizeOptionOrder: false,
  });
}

export const EXPERIMENT_ASSESSMENT_TEMPLATES = [
  { ...COTEACH_ASSESSMENT_TEMPLATE, createConfig: createCoTeachAssessmentTemplate },
  { ...AGENT_DECISION_ASSESSMENT_TEMPLATE, createConfig: createAgentDecisionAssessmentTemplate },
  { ...AGENT_INTERACTION_ASSESSMENT_TEMPLATE, createConfig: createAgentInteractionAssessmentTemplate },
] as const;
