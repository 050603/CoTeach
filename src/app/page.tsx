import Link from "next/link";
import {
  ArrowDown, ArrowRight, AudioLines, BookOpen, Check, ClipboardCheck,
  Flag, GraduationCap, Layers, PenTool, Presentation, Sparkles, UsersRound,
} from "lucide-react";
import { CoTeachLogo } from "@/components/brand/coteach-logo";
import { BrandScene } from "@/components/brand/brand-scene";
import { BrandOriginStory } from "@/components/home/brand-origin-story";
import { CampusEntry } from "@/components/home/campus-entry";
import { CosmicReveal } from "@/components/home/cosmic-reveal";
import { ProductFilm } from "@/components/home/product-film";
import styles from "@/components/home/home.module.css";
import { appVersion } from "@/lib/runtime/app-version";

const STAGES = [
  { label: "项目启动", icon: Flag, desc: "教师明确学习主题、目标与任务" },
  { label: "知识讲授", icon: BookOpen, desc: "教师与 AI 参与讲授，结合小测开展讲解与答疑" },
  { label: "项目实践", icon: PenTool, desc: "学生运用所学开展创作，与 AI 协作完成学习任务" },
  { label: "成果汇报", icon: Presentation, desc: "展示学习成果，开展交流与评价" },
  { label: "项目评价", icon: ClipboardCheck, desc: "依据作品与过程证据开展自评、互评和教师评价" },
] as const;
const FEATURES = [
  { icon: Layers, title: "协同备课", desc: "教师与 AI 共同编排课程大纲、课件与教学活动。", kind: "prepare" },
  { icon: BookOpen, title: "AI 授课", desc: "AI 讲授课程知识，结合小测开展讲解与答疑。", kind: "teach" },
  { icon: GraduationCap, title: "课堂协作", desc: "教师组织课堂，学生与 AI 开展学习互动和实践创作。", kind: "collaborate" },
  { icon: ClipboardCheck, title: "学习记录与评价", desc: "查看学习成果、过程记录与评价反馈。", kind: "review" },
] as const;

function LearningLink({ compact = false }: { compact?: boolean }) {
  return <Link href="/student/login" className={`${styles.primary} ${compact ? styles.compact : ""}`}>
    <UsersRound size={compact ? 15 : 18} aria-hidden="true" />开始学习<ArrowRight size={16} aria-hidden="true" />
  </Link>;
}

export default function Home() {
  const campusUrl = URL.parse(process.env.NEXT_PUBLIC_CAMPUS_ENTRY_URL?.trim() ?? "");

  return (
    <div className={styles.page}>
      <a href="#main-content" className={styles.skip}>跳转到主要内容</a>
      <header className={styles.header}>
        <div className={styles.headerInner}>
          <Link href="/" aria-label="CoTeach 首页" className={styles.brand}><CoTeachLogo variant="horizontalSolid" height={32} priority /></Link>
          <nav aria-label="首页导航" className={styles.nav}>
            <a href="#community">共同教学</a><a href="#features">平台能力</a><a href="#workflow">课堂教学</a>
            <Link href="/teacher/login" className={styles.teacherEntry}>教师入口</Link>
            <LearningLink compact />
          </nav>
        </div>
      </header>
      <main id="main-content">
        <section className={styles.hero} aria-labelledby="home-title">
          <div className={styles.heroMesh} aria-hidden="true" />
          <small className={styles.version}>Vision {appVersion}</small>
          <div className={styles.eyebrow}><span />AI 协同教学平台</div>
          <BrandScene />
          <h1 id="home-title" aria-label="共同教、共同学、共同创造" className={styles.heroTitle}>
            <span>共同教 · 共同学</span><span className={styles.titleDot}> · </span><span>共同创造</span>
          </h1>
          <p className={styles.heroIntro}>让教师的引导、学生的探索与 AI 的智慧，在课堂相遇。</p>
          <div className={styles.heroActions}>
            <LearningLink />
            {campusUrl?.protocol === "https:" && <CampusEntry href={campusUrl.href} />}
          </div>
          <a href="#product-film" className={styles.explore}>探索共同教学的可能<ArrowDown size={14} aria-hidden="true" /></a>
        </section>
        <ProductFilm />
        <BrandOriginStory />
        <section id="features" className={`${styles.section} ${styles.features}`} aria-labelledby="features-title">
          <div className={styles.container}>
            <CosmicReveal className={styles.sectionHeading}>
              <div><p className={styles.kicker}>从备课，到学习发生</p><h2 id="features-title">协同教学，自然相连</h2></div>
              <p>把课程设计、课堂互动与学习反馈<br className={styles.desktopBreak} />连成一段完整的教学体验。</p>
            </CosmicReveal>
            <div className={styles.featureGrid}>
              {FEATURES.map(({ icon: Icon, title, desc, kind }, index) => (
                <CosmicReveal key={kind} delay={index * 80} className={styles.feature}>
                  <article className={styles.featureCard} data-kind={kind}>
                    <div className={styles.featureCopy}>
                      <span className={styles.featureIcon}><Icon size={23} strokeWidth={1.6} aria-hidden="true" /></span>
                      <h3>{title}</h3><p>{desc}</p>
                    </div>
                    <CapabilityArt kind={kind} />
                  </article>
                </CosmicReveal>
              ))}
            </div>
          </div>
        </section>
        <section id="workflow" className={`${styles.section} ${styles.workflow}`} aria-labelledby="workflow-title">
          <div className={styles.container}>
            <CosmicReveal className={styles.centerHeading}>
              <p className={styles.kicker}>一堂课，持续生长</p><h2 id="workflow-title">让每个教学环节，都有连接</h2>
              <p>从共同的目标出发，在实践、交流与评价中形成理解。<br />前后测按课程需要独立安排。</p>
            </CosmicReveal>
            <ol className={styles.stages} aria-label="课堂教学环节：从项目启动依次推进至项目评价">
              {STAGES.map(({ label, icon: Icon, desc }, index) => (
                <CosmicReveal as="li" key={label} delay={index * 80} className={styles.stage}>
                  <div className={styles.stageTop}><span className={styles.stageIcon}><Icon size={25} strokeWidth={1.5} aria-hidden="true" /></span><span className={styles.stageNumber}>0{index + 1}</span></div>
                  <h3>{label}</h3><p>{desc}</p>
                  {index < STAGES.length - 1 ? <ArrowRight className={styles.stageArrow} size={18} aria-hidden="true" /> : null}
                </CosmicReveal>
              ))}
            </ol>
          </div>
        </section>
        <section id="entry" className={styles.entry} aria-labelledby="entry-title">
          <CosmicReveal className={styles.entryInner}>
            <div className={styles.entrySpark} aria-hidden="true"><Sparkles size={28} strokeWidth={1.4} /></div>
            <p className={styles.kicker}>下一段学习，由你开启</p>
            <h2 id="entry-title">共同创造，更多可能。</h2>
            <LearningLink />
          </CosmicReveal>
        </section>
      </main>
      <footer className={styles.footer}>
        <div className={styles.footerInner}>
          <Link href="/" aria-label="CoTeach 首页"><CoTeachLogo variant="horizontalSolid" height={28} /></Link>
          <span>共同教 · 共同学 · 共同创造</span>
          <div><Link href="/teacher/login">教师入口<ArrowRight size={14} aria-hidden="true" /></Link><small>© 2026 CoTeach</small></div>
        </div>
      </footer>
    </div>
  );
}

/** Abstract illustrations describe capabilities without inventing classroom results. */
function CapabilityArt({ kind }: { kind: (typeof FEATURES)[number]["kind"] }) {
  return <div className={styles.art} aria-hidden="true" data-art={kind}>
    {kind === "prepare" ? <>
      <div className={styles.paperBack} /><div className={styles.outlinePaper}>
        <div className={styles.paperHeading}><Layers size={16} /><span>课程大纲</span><Sparkles size={14} /></div>
        {["学习目标", "知识讲解", "实践任务"].map((text, index) => <div key={text} className={styles.outlineRow}><span>0{index + 1}</span>{text}<i /></div>)}
      </div><span className={styles.artChip}><Sparkles size={13} />共同编排</span>
    </> : kind === "teach" ? <>
      <div className={styles.lesson}><div className={styles.lessonIcon}><AudioLines size={35} strokeWidth={1.4} /></div><div><strong>知识讲授</strong><div className={styles.wave}>{Array.from({ length: 15 }, (_, i) => <i key={i} />)}</div></div></div>
      <div className={styles.lessonTags}><span>讲解</span><span>提问</span><span>反馈</span></div>
    </> : kind === "collaborate" ? <>
      <div className={styles.document}><div className={styles.paperHeading}><PenTool size={16} /><span>一起，把想法变成作品</span></div><i /><i /><i /><div className={styles.selection} /><span className={styles.cursor}>学生</span><span className={styles.aiCursor}>AI</span></div>
    </> : <>
      <div className={styles.reviewSheet}><div className={styles.paperHeading}><ClipboardCheck size={17} /><span>看见学习的过程</span></div>
        {["学习过程", "学习成果", "评价反馈"].map(text => <div key={text} className={styles.reviewRow}><span><Check size={13} /></span>{text}<i /></div>)}
      </div>
    </>}
  </div>;
}
