/** Minimal synthetic export covering the upstream layout; no classroom/student data. */
export function skillPackageFixture(includeUnsupported = false) {
  const knowledge = `# 认识知识表示

## 一、符号表示

用离散符号描述知识。

### 1.1 三元组

由头实体、关系、尾实体组成。

### 1.2 知识推理

根据已有事实推导新事实。

## 二、向量表示

用连续向量表示意义。

### 2.1 语义相似度

比较向量的相似程度。
`;
  const lesson = `---
name: classroom-lesson-plan
description: "认识知识表示"
---

# 认识知识表示

## 教学基本信息

| 项目 | 内容 |
| --- | --- |
| 课程名称 | 人工智能教育导论 |
| 授课主题 | 认识知识表示 |
| 授课对象 | 本科一年级 |
| 教材依据 | 第2章.md |
| 教学时长 | 3课时，每课时45分钟，共135分钟 |
| 教学范围 | 符号表示；向量表示 |
| AI定位 | AI承担知识讲授，教师观察进度 |

## 学情分析

学生已有基础，尚需理解两种表示的差异。

## 教学目标

- 能解释知识三元组。
- 能对比符号与向量。

## 教学内容与重难点

两种表示的关系。教学重点为两种表示的区别。教学难点为知识推理的条件。

## 教学过程设计

| 教学安排（时段与活动） | 教师活动 | 学生活动 | AI活动 | 资源支持 | 设计意图 |
| --- | --- | --- | --- | --- | --- |
| 第0—15分钟：整体知识框架梳理 | 介绍安排 | 了解路线 | 本阶段AI不参与 | 教师PPT<br>知识点 | 明确方向 |
| 第15—75分钟：跟随AI讲师学习本课知识 | 观察学习进度 | 完成即时练习 | 完整讲授全部知识 | 知识点 | 建立理解 |
${includeUnsupported ? '| 第75—90分钟：教师总结与重难点讲解 | 总结难点 | 提出疑问 | 本阶段AI不参与 | 无 | 巩固学习 |\n' : ''}| 第${includeUnsupported ? 90 : 75}—135分钟：学生课堂实践 | 组织实践 | 运用知识完成任务 | 本阶段AI不参与 | 无 | 应用知识 |

## 配套文件

- [知识点](references/知识点.md)
- [教师PPT](assets/教师PPT.pdf)
`;
  return { knowledge, lesson };
}

/** Plain Markdown export with tabular emphasis and five original teaching periods. */
export function plainMarkdownSkillPackageFixture() {
  const fixture = skillPackageFixture();
  const lesson = fixture.lesson.replace(/^---\n[\s\S]*?\n---\n/, "")
    .replace(/## 教学内容与重难点[\s\S]*?## 教学过程设计/, `## 教学重点与难点分析

| 项目 | 内容 |
| --- | --- |
| 教学重点 | 两种表示的区别；三元组的完整结构。 |
| 教学难点 | 知识推理的条件；区分表示与推理。 |

## 教学过程设计`)
    .replace(/\| 第0—15分钟[\s\S]*?\n\n## 配套文件[\s\S]*/, `| 第0—10分钟：教师导入 | 介绍安排 | 了解路线 | AI在本阶段不承担活动。 | 教师PPT | 明确方向 |
| 第10—80分钟：AI知识讲授 | 观察学习进度 | 完成即时练习 | 完整讲授全部知识 | 知识点 | 建立理解 |
| 第80—90分钟：教师归纳 | 总结难点 | 提出疑问 | AI在本阶段不承担活动。 | 教师PPT | 巩固学习 |
| 第90—120分钟：学生实践 | 组织实践 | 设计微型教学片段 | AI在本阶段不承担活动。 | 其他资源：无 | 应用知识 |
| 第120—135分钟：成果展示与评价 | 点评与总结改进 | 展示成果并参与互评 | AI在本阶段不承担活动。 | 其他资源：无 | 交流改进 |
`);
  return { knowledge: fixture.knowledge, lesson };
}

/** A lecture split across two named topics, with the original stage and clock columns. */
export function splitLectureSkillPackageFixture() {
  const fixture = skillPackageFixture();
  const lesson = fixture.lesson
    .replace("3课时，每课时45分钟，共135分钟", "100分钟")
    .replace(/\| 教学安排（时段与活动）[\s\S]*?\n\n## 配套文件/u,
      `| 教学阶段 | 讲授主题 | 时段 | 时长 | 教师活动 | 学生活动 | AI活动 |
| --- | --- | --- | --- | --- | --- | --- |
| 知识讲授 | 符号表示 | 第0分钟至第60分钟 | 60分钟 | 核对进度 | 梳理三元组 | 讲解符号表示 |
| 知识讲授 | 向量表示 | 第60分钟至第90分钟 | 30分钟 | 核对进度 | 比较表示方法 | 讲解向量表示 |
| 项目实践 | 比较表示方法 | 第90分钟至第100分钟 | 10分钟 | 组织实践 | 整理比较记录 | 不参与 |

## 配套文件`);
  return { knowledge: fixture.knowledge, lesson };
}
