import { AudioLines, Compass, Presentation } from "lucide-react";
import { CosmicReveal } from "./cosmic-reveal";
import styles from "./home.module.css";

const roles = [
  { name: "教师", key: "teacher", icon: Presentation, identity: "教学主导", description: "设计课程与学习任务，组织课堂节奏，观察并评价学习过程。", abilities: ["课程设计", "课堂引导", "学习评价"] },
  { name: "学生", key: "student", icon: Compass, identity: "学习主体", description: "主动探究、参与互动，在实践与交流中形成自己的理解和成果。", abilities: ["主动学习", "协作实践", "成果表达"] },
  { name: "AI", key: "ai", icon: AudioLines, identity: "共同教学者", description: "参与知识讲授与互动答疑，根据学习进展提供反馈，并与师生协作。", abilities: ["知识讲授", "互动答疑", "协作反馈"] },
] as const;

export function BrandOriginStory() {
  return <section id="community" className={`${styles.section} ${styles.community}`} aria-labelledby="brand-origin-title">
    <div className={styles.container}>
      <CosmicReveal className={styles.centerHeading}>
        <p className={styles.kicker}>三种角色，一起向前</p>
        <h2 id="brand-origin-title">每一种智慧，都在课堂中相遇</h2>
        <p>教师引导、学生探索、AI 讲授，共同推动学习发生。</p>
      </CosmicReveal>
      <div className={styles.roles} aria-label="CoTeach 课堂参与角色">
        {roles.map(({ name, key, icon: Icon, identity, description, abilities }, index) => <CosmicReveal key={key} delay={index * 80}>
          <article className={styles.role} data-role={key}>
            <div className={styles.roleIdentity}><span className={styles.roleIcon}><Icon size={29} strokeWidth={1.4} aria-hidden="true" /></span><span>{identity}</span></div>
            <h3>{name}<span className={styles.roleLine} /></h3><p>{description}</p>
            <ul aria-label={`${name}的参与方式`}>{abilities.map(ability => <li key={ability}>{ability}</li>)}</ul>
          </article>
        </CosmicReveal>)}
      </div>
    </div>
  </section>;
}
