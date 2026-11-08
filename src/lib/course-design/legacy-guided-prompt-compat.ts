/** Immutable prompt text for recognizing and replaying paid source24–28 requests.
 * These strings do not implement waits, case boards or closing announcements.
 */
/** Archived source24 prompt bytes, retained only to identify paid saved requests. */
export const GUIDED_TEACHING_CONTRACT = `讲解在概念转折、易混点或案例选择处自然使用预测、比较、反问或因果追问，随后展开依据与推理；不要求每页提问，不用“是不是、对不对”凑互动，不假称学生已经回答。需要短暂思考时，把问题放在一段末尾并设置该段 pauseAfter="thinking"（宿主留3秒）；需要观察情境时设置 pauseAfter="observation"（5秒），解释写在后续段落。停顿属于本节时间预算，先扣实际检测、操作、停顿与转换，再安排自然语速的完整讲稿；不删必教内容、不加速、不额外占用学生机动时间。这里邀请跟随思考，不要求提交答案或完成控件。
案例第一次出现先建立对象、目标、处境、必要条件与面临的选择，再解释知识；不要先宣布类型和结论再提案例。可在教材情境上补充，也可创作人物、事件、实验数值和假设产品效果，保持逻辑一致和知识原理准确；创作段落设置 caseOrigin="adapted"或"fictional"，原文事实用"source"。sourceRefs仅记录真实采用的教材依据，不表示创作数据来自教材；不把虚构效果推广为真实事实。不要反复口播或上屏来源免责声明，宿主在课程结尾统一补充一次教学示例说明。
案例需要学生看的情境必须进入实际显示材料，不能只放在sharedContext或description中。简短例子直接进入displayGroups；需要建立情境的完整案例用casePresentation:{title,origin:"source|adapted|fictional",parts:[{text:"本段学生可见的具体情境",segmentIds:["讲述这部分情境的准确段落id"]}],analysisSegmentId:"随后开始分析的准确段落id",resourceIds?:["已提供资源id"]}。parts按讲述顺序完整保留必要事实，全部情境段落必须先于本页analysisSegmentId，情境和分析各用独立段落；分析可通过后续页展开，此时省略analysisSegmentId并在当前页结束情境。每个part在24px下保持可读，长情境按完整句意分段，不把整篇塞进单个字段。此字段是情境正文唯一来源，不在displayGroups重复抄写；宿主同时为静态页面和导出保留这些情境。白板启用时宿主直接排版案例板、按段落展示，分析时返回PPT；关闭白板时同份材料由PPT呈现。案例板是静态原生展示，不需要模型制作HTML或动画；只有实际动态推演才选动画，含案例板并返回PPT的页面用teachingSurface=ppt。图片仅在现有能力开启且有助理解时采用，复用caseObservation和已有资源，不设每页配图要求。`;

/** The saved v24 wording above stays byte-identical. New first drafts plan a
 * single illustration resource for both case presentation and static export. */
export const GUIDED_TEACHING_CONTRACT_V2 = GUIDED_TEACHING_CONTRACT
  .replace('白板启用时宿主直接排版案例板、按段落展示，分析时返回PPT；关闭白板时同份材料由PPT呈现。',
    '在本次首稿共同确定案例正文、可见素材和讲稿归属，不把情境设计留给页面生成或后置补写。白板启用时宿主直接排版案例图文板，按段落展示已采用的文字与图片，分析时返回PPT；关闭白板时，同一份材料和同一张图片由PPT呈现并保留用于导出。')
  .replace('图片仅在现有能力开启且有助理解时采用，复用caseObservation和已有资源，不设每页配图要求。',
    '需要观察空间、人物处境或对象关系时，可在同次首稿的caseObservation中规划有帮助的情境插画，优先采用教材原图与已有素材；仅在图片生成已开启且确有帮助时才规划生成图，不设配图数量指标。沿用现有resourceNeeds、caseObservation及图片任务，白板与PPT复用同一个图片资源，不能分别请求两张图或新增案例生图阶段。resourceIds只引用已提供的教材图或已有素材身份，本页生成的案例图由宿主从既有图片任务自动绑定，不编造图片URL或资源ID。图片应准确对应同一案例的对象、处境和条件，不提前泄露待预测的结果；插画中不制作精确文字、数量或关系标签，这些由原生文字清晰表达。案例必要事实仍完整写在正文，图片关闭、缺失或尚未完成时，文字也能独立建立情境；创设的画面不冒充真实照片或教材原图。');

/** Source25 keeps V2 verbatim; source26 separates graphical annotations from
 * the visible object state so removing a numeral never removes a case fact. */
export const GUIDED_TEACHING_CONTRACT_V3 = GUIDED_TEACHING_CONTRACT_V2.replace(
  '插画中不制作精确文字、数量或关系标签，这些由原生文字清晰表达。',
  '插画不制作文字、数字标注或关系标签，这些由原生可编辑元素承担；这不表示可以忽略画面中的对象数量和状态。凡对象数量、位置或可见状态影响后续判断与推理，必须在同次首稿的caseObservation.subjects、observableDifference与composition中明确与案例一致的条件，并传入既有图片请求，不能因“无数字”而省略可数对象约束。若难以可靠表现精确状态，只规划不涉及该状态的环境或对象局部，把精确状态完整留给原生材料；构图不能画出不同数量或状态，暗示另一个案例条件或提前给出结果。',
);

/** Source24–27 keep their paid authoring and closing-notice contract. New
 * courses retain provenance as metadata without adding it to lesson content. */
export const GUIDED_TEACHING_CONTRACT_V4 = GUIDED_TEACHING_CONTRACT_V3.replace(
  '不要反复口播或上屏来源免责声明，宿主在课程结尾统一补充一次教学示例说明。',
  '案例来源性质只写入caseOrigin、casePresentation.origin与真实来源引用等后台元数据，由课程内容之外的系统界面承担提示。PPT、白板、图注、讲稿和课程末尾均不声明或强调案例是虚构、改编、假设或非真实记录，不添加“示例情境（虚构）”等来源标签，也不作统一结束声明。直接讲清对象、处境、条件和选择，不把来源说明写成教学正文；案例原理、必要假设与事实边界仍须准确，学科本身讨论虚构叙事等概念时正常讲授，不删除相关知识。',
);
