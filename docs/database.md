# CoTeach 数据库设计

系统使用 PostgreSQL 16、pgvector 与 Prisma 6，连接由 `DATABASE_URL` 配置。当前 [Prisma schema](../prisma/schema.prisma) 定义 **76 个业务与基础设施模型**，不含 Prisma 的迁移记录表；实际部署库以已应用的[迁移链](../prisma/migrations)为准。

数据库承载教学班、可复用备课、课堂运行、学生学习记录、教材证据与实验测量。应用中的 `Course` 等类型是读取视图，持久化以本文列出的实体为准。

## 关系主链

```text
CourseOffering → Chapter → Activity
    ↑                         ├─ ActivityProgress / ActivitySubmission ← Enrollment ← User
CourseTeacher ← User          └─ ClassroomInstance ← ClassroomTemplateVersion ← ClassroomTemplate
                                   ├─ ClassroomParticipation ← Enrollment
                                   │    └─ 工作区 / 阶段提交 / 成果 / 反思 / 评价 / AI / 事件
                                   ├─ ExperimentAssessmentAssignment ← Enrollment
                                   │    ├─ ExperimentAssessmentDraft
                                   │    └─ ExperimentAssessmentSubmission
                                   └─ PublicDiscussionSession → PublicDiscussionTurn（历史保留）

ClassroomTemplate → CourseTextbookBinding → TextbookRevision → 章节 / 原文 / 概念 / 案例 / 图片
        └─ CourseEvidenceSnapshot → CourseEvidenceSnapshotBinding
TextbookRetrievalItem → TextbookEmbedding ← EmbeddingProfile
```

`ClassroomInstance` 通过 `Activity → Chapter` 归属教学班，使用指定模板版本；同一课堂活动再次授课产生新的 `runNo`。学生通过教学班选课进入场次，以 `ClassroomParticipation` 关联课堂学习证据。实验前后测以选课与场次关联，前测可以早于首次进入课堂。

## 数据表清单

### 用户与认证（3）

| 表 | 存储内容 |
| --- | --- |
| `User` | 统一账号、学生/教师角色、密码哈希、状态、会话版本和最后登录时间。 |
| `PasswordResetToken` | 令牌哈希、用户、有效期和一次性使用状态。 |
| `StudentPasswordResetRequest` | 学生重置申请、浏览器凭据摘要、教师审批、有效期、取消和一次性使用状态。 |

学生提交申请时，服务端生成随机浏览器凭据，通过 HttpOnly、SameSite=Strict Cookie 绑定申请；数据库仅保存带用途前缀的 SHA-256 摘要。每个账号同时只有一条有效申请，其他浏览器无法替换。教师必须有该学生的教学班权限，并针对具体申请允许或取消；等待 30 分钟，允许后 10 分钟内有效。消费时再次验证教师和选课权限，在同一事务内记录使用、更新密码、递增会话版本并作废历史重置凭据。旧链接和恢复码入口已停用，历史表及字段保留用于兼容迁移。

数据库回归使用一次性 PostgreSQL 容器：`OPENPBL_VERIFY_RECOVERY_ONLY=1 node scripts/verify-research-database.mjs`，覆盖浏览器绑定、教师授权、并发单次重置、取消、过期和旧会话失效。

### 教学班与活动（8）

| 表 | 存储内容 |
| --- | --- |
| `CourseOffering` | 教学班、学期、起止时间、状态、设置、归档时间和版本。 |
| `CourseTeacher` | 用户与教学班的授课关系及角色。 |
| `CourseInvitation` | 课程邀请码、有效期、使用上限、计数和停用状态。 |
| `Enrollment` | 学生与教学班的唯一选课关系、状态和假名研究键 `researchKey`。 |
| `Chapter` | 教学班章节、顺序、开放时间、归档状态和版本。 |
| `Activity` | 章节中的课堂、作业、测验、问卷、独立后测或资料活动及其配置。 |
| `ActivityProgress` | 每条选课对某活动的最新进度、访问与完成时间、最新答案投影。 |
| `ActivitySubmission` | 普通活动的历次提交及独立后测的一次正式提交，保存活动版本、题目配置快照、答案和研究键。 |

目录中的独立后测使用 `Activity.type=POSTTEST`。草稿存于 `ActivityProgress.progressData.posttestDraft`，正式提交存于 `ActivitySubmission`，不创建课堂场次或 `ExperimentAssessment*` 记录；正式提交后删除草稿并锁定本次答案。具体写入规则见[独立后测服务](../src/lib/platform/posttest-service.ts)。

### 课堂内容、运行与生成（7）

| 表 | 存储内容 |
| --- | --- |
| `ClassroomTemplate` | 教师课堂内容库中的可复用备课及状态。 |
| `ClassroomTemplateVersion` | 模板版本号、发布状态、设计快照和媒体引用；已发布设计受写入服务保护。 |
| `ClassroomInstance` | 活动的一次授课场次、绑定模板版本、运行配置和起止时间。 |
| `ClassroomParticipation` | 一条选课在某场次的参与、进入/完成时间和阶段进度。 |
| `StudentProjectWorkspace` | 某次课堂参与的项目状态、AI 成员及版本。 |
| `GenerationJob` | 备课、页面、教材等生成任务的请求、结果、质量诊断、进度、重试与心跳。 |
| `GenerationCheckpoint` | 任务按步骤保存的恢复状态；同一 `jobId + step` 的检查点可更新。 |

### 实验前后测（3）

| 表 | 存储内容 |
| --- | --- |
| `ExperimentAssessmentAssignment` | 某场次某条选课的测量分配、A/B 次序及固定的前后测题目。 |
| `ExperimentAssessmentSubmission` | 每个测量阶段的一次正式提交、题目和答案快照、客观分数及研究键。 |
| `ExperimentAssessmentDraft` | 已分配测量的答案草稿、页码、开始时间及乐观锁版本。 |

新场次以 `runtimeConfig.evaluationContractVersion=2` 分流，`posttestAccess` 保存独立后测的 `status`、`version` 及开放/关闭时间。历史场次未标记时保留原开放标记和配对数据。课堂实验后测读取、保存和提交统一要求场次 `FINISHED`，且学生本场 `ClassroomParticipation` 同时有入场时间与 `completedAt`，并已提交前测；上课期间的开放标记不能绕过此条件。

### 项目评价

`Evaluation.pblKey` 唯一定位每名学生的自评、教师评价、每份互评及发布快照。`result` 保存来源、量规、版本、草稿/提交/退回状态与修订历史；`PBL_PUBLICATION` 另存固定的教师评价、收到的互评和过程报告。`PeerReviewAssignment` 绑定同一场次的评价双方与 `ArtifactVersion`，已提交评价的任务不被重新分配覆盖。后台过程分析复用 `AiTask` 和 `AiSupportRecord`，不建立与实验分数的混合评分字段。

### 已下线公开讨论的历史记录（2）

| 表 | 存储内容 |
| --- | --- |
| `PublicDiscussionSession` | 历史课堂知识点讨论、教师与发言学生、讨论状态/版本、推荐证据、语音播放租约和总结。 |
| `PublicDiscussionTurn` | 历史讨论中的有序发言、角色、正文、输入来源及去重请求键。 |

公开讨论功能已下线，师生界面与业务服务不再创建或读取公开对话，旧端点统一返回 `410 Gone`。这两张表与学生私聊分开存储，为历史研究数据、既有导出及备份恢复继续保留；本次不迁移、清空或删除历史讨论记录。

### 教材库、证据与检索（18）

| 表 | 存储内容 |
| --- | --- |
| `Textbook` | 教材目录、维护者、当前修订和归档状态。 |
| `TextbookRevision` | 修订号、源文件、内容哈希、解析/提取版本、处理状态和错误。 |
| `TextbookSection` | 修订内的章节树、标题路径、层级和顺序。 |
| `TextbookSourceBlock` | 章节原文块、类型、顺序、原始与规范化文本。 |
| `TextbookConcept` | 概念、别名、解释、章节和来源类别。 |
| `TextbookConceptEvidence` | 概念与原文块的引用区间。 |
| `TextbookConceptRelation` | 概念间的真实关系、来源和证据。 |
| `TextbookExample` | 教材案例、正文与原文关联。 |
| `TextbookConceptExample` | 概念与案例的多对多关系。 |
| `TextbookFigure` | 教材图片、源块、文件、图注、尺寸和可用状态。 |
| `TextbookConceptFigure` | 概念与图片的多对多关系。 |
| `TextbookRetrievalItem` | 原文、概念、案例的检索项、内容指纹与全文检索字段。 |
| `EmbeddingProfile` | 向量供应商、模型、凭据引用、1024 维配置和处理版本指纹。 |
| `TextbookEmbedding` | 检索项在特定配置和内容指纹下的向量、处理状态、重试与错误。 |
| `CourseTextbookBinding` | 模板与教材修订的绑定及主教材标记。 |
| `CourseTextbookSection` | 绑定实际采用的教材章节范围。 |
| `CourseEvidenceSnapshot` | 模板采用的证据快照、版本、状态、当前标记及指纹。 |
| `CourseEvidenceSnapshotBinding` | 证据快照对应的教材绑定。 |

`TextbookRetrievalItem.searchVector` 为 PostgreSQL 生成的全文检索列，`TextbookEmbedding.embedding` 使用 `vector(1024)`。扩展、部分唯一索引与额外约束由迁移 SQL 管理，不能只根据 Prisma 字段推断全部数据库约束。教材使用和生成证据的规则见[课程生成契约](course-generation.md)。

### 学习成果与评价（6）

| 表 | 存储内容 |
| --- | --- |
| `ClassroomSubmission` | 每次参与每个阶段的当前提交、状态和内容。 |
| `Artifact` | 某次参与的报告、课件、代码、网页等成果实体，可关联小组。 |
| `ArtifactVersion` | 成果版本、HTML/文件引用、MIME、哈希、大小和提交状态。 |
| `ShowcasePresentation` | 展示申请、审核、排期和展示内容。 |
| `Reflection` | 反思正文、活动/参与关联和分析元数据。 |
| `Evaluation` | 教师、同伴、AI 等评价的对象、评分、量规和结果。 |

### 协作与课程内容（10）

| 表 | 存储内容 |
| --- | --- |
| `ProjectGroup` | 教学班项目小组及状态。 |
| `GroupMember` | 小组成员、课堂参与关联、角色和加入/退出时间。 |
| `WorkPlanItem` | 工作计划、负责人、活动、截止时间与完成状态。 |
| `GroupBoard` | 小组白板 JSON 快照与版本。 |
| `Announcement` | 教学班、课堂或小组公告。 |
| `AnnouncementReply` | 公告回复、作者与时间。 |
| `Todo` | 教学班/小组/活动待办、创建者、截止时间与状态。 |
| `TodoCompletion` | 用户完成待办的唯一记录。 |
| `Resource` | 课程资源、类型、活动和文件关联。 |
| `FileAsset` | 存储键、文件名、MIME、大小、哈希、上传者、源文件关系与备份/再生策略。 |

### AI 与教学支持（9）

| 表 | 存储内容 |
| --- | --- |
| `AiConversation` | 用户的 AI 对话及教学班/课堂参与上下文。 |
| `AiMessage` | 对话中的用户、助手或系统消息及元数据。 |
| `AiTask` | AI 后台任务的输入、输出、状态、错误与时间。 |
| `AiTaskRequestAlias` | 课堂参与和客户端请求编号到后台任务的持久映射，保存原请求正文及摘要，用于重放与同编号异体冲突校验。 |
| `AiActionConfirmation` | AI 操作确认、请求者、决策者和决策状态。 |
| `AiSupportRecord` | AI 诊断、教学支持和动态支架记录。 |
| `LearningSignal` | 学习困难、风险或异常信号。 |
| `Intervention` | 教师干预的对象、渠道、内容与实际发生时间。 |
| `TeacherAgentDirective` | 教师给 AI 的教学策略指令、状态和有效期。 |

### 学习与业务事实（3）

| 表 | 存储内容 |
| --- | --- |
| `LearningEvent` | 学生学习事实、上下文、研究键快照、客户端发生时间与服务器接收时间。 |
| `AiInteractionEvent` | AI 请求、响应、建议、采纳/拒绝等事实、角色与研究键快照。 |
| `DomainEvent` | 教师、学生与系统的业务操作事实、上下文及研究键快照。 |

### 配置、运维与共享讲解（4）

| 表 | 存储内容 |
| --- | --- |
| `ProviderCredential` | 模型服务配置、加密凭据、状态、归属和轮换时间。 |
| `LoadTestRun` | 压测配置、结果、状态和执行时间。 |
| `KnowledgeExplanation` | 按题目、答案、教材证据和模型配置缓存的共享知识讲解，以及任务租约、错误与重试时间。 |
| `KnowledgeExplanationWarmup` | 随发布保存的讲解预热任务，包含输入、状态、次数、租约和重试时间。 |

共享讲解的键和提示词不包含学生身份或个人对话历史；学生后续私聊仍使用独立对话记录。

## 版本、事务与留存

关键唯一约束覆盖用户名、邀请码、选课、章节/活动顺序、模板版本、场次编号、课堂参与、活动进度、实验分配与阶段提交。发布后的模板设计、活动提交历史、实验正式提交和成果版本通过对应写入服务保留快照；当前进度、阶段提交、测量草稿、生成检查点与任务状态可更新，不能将其当成完整操作历史。

`LearningEvent`、`AiInteractionEvent`、`DomainEvent` 以追加事实使用，并通过 `Restrict` 外键保护关联记录。事实留存不意味着所有业务表均禁止删除，也不构成数据库级 UPDATE/DELETE 禁令。跨教学班、选课、参与和小组的语义一致性仍需经过应用写入服务。完整约束与数据含义见[研究留存合同](database/research-integrity.md)，导出见[研究数据导出](database/research-export.md)。

文件元数据与实际文件字节需要一起恢复。`FileAsset` 区分必须保留的源文件和可通过源文件、再生配方重建的衍生产物；备份操作遵循[部署与恢复说明](../deploy/README.md)，不能以数据库备份代替文件备份。

## 迁移与验证

常规检查和已确认环境的增量部署使用仓库封装命令：

```bash
pnpm db:status
pnpm db:migrate:prod
```

执行前核对目标数据库、待执行迁移和可恢复备份。部署要求 pgvector；仓库 [PostgreSQL 镜像](../deploy/postgres/Dockerfile)固定 PostgreSQL 16 与 pgvector 0.8.6。未经扩展准备的普通 PostgreSQL 镜像不能完成教材库迁移。

历史迁移 `20260908090000_v2_database_rebuild` 会删除 `public` 下除 `_prisma_migrations` 外的所有表及数据。它不是日常升级或数据恢复命令；在有数据的环境不得把完整迁移链重放视为常规操作，切换 URL 的 schema 也不能隔离这段 SQL。保留迁移文件以支持新库构建和隔离验证，生产迁移与恢复按部署说明执行。

数据库验证入口与浏览器复跑要求见[研究留存合同的验证章节](database/research-integrity.md#验证入口)。本文描述当前源码合同，不提供某次测试或部署已通过的结论。

### 教师注册审核回归

`TeacherApplication` 将新教师申请与教学会话分离，`TeacherApplicationReview` 按申请版本保留人工审核人、决定、原因和资料快照。新申请用户为 `PENDING`，批准后为 `ACTIVE`，拒绝后为 `REJECTED`；重新提交增加申请版本。组织密钥验证成功时，在注册事务内创建 `ACTIVE` 用户和 `APPROVED` 申请。既有用户无需补历史申请。审核与重提均使用事务内的状态及版本比较更新。

注册第一步检查组织与密钥，第二步按登录规则查询 `User.usernameKey` 是否可用；两项检查均为只读。最终提交时，在同一事务内重新检查组织当前密钥、写入账号和申请。即使两个请求同时通过可用性检查，`User.usernameKey` 的全站唯一索引也只允许其中一个提交成功。

`Organization` 保存组织名称、加入密钥摘要和版本化更新的 AI 配置。管理员手工设置的加入密钥保存为 Argon2id 摘要，已有的 SHA-256 摘要在更换前仍可验证。`User.organizationId` 保存可空的教师归属，`User.organizationSpeech` 保存与固定服务商和模型绑定的个人语音偏好。组织供应商密钥沿用现有提供方加密密钥，留在组织所在的账号库。组织导入会一次性按版本保存预览中的服务连接。

运行 `node scripts/verify-teacher-registration.mjs` 使用本机已有的 `pgvector/pgvector:0.8.6-pg16` 镜像建立一次性数据库，执行完整迁移链及教师注册审核、账号查重与并发提交、注册期间的组织密钥轮换、模型连接隔离、语音授权和教师归属回归。结束后删除容器。回归使用合成资料和密钥。
