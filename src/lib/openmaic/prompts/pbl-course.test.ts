import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { outlineInteractionPlanningVariables } from '@/lib/openmaic/generation/interaction-mode-policy';
import { describe, expect, it } from "vitest";
import { DEFAULT_PBL_COURSE_CONFIG, formatPblCourseConfigForPrompt } from "@/lib/pbl-course-config";
import { formatPblStageDefinitionsForPrompt } from "@/lib/openmaic/pbl/course-template";
import { buildPrompt, PROMPT_IDS } from "./index";

describe("PBL course prompt", () => {
  it('keeps published PBL and task-engine templates byte-identical for saved requests', () => {
    const hashes = {
      'pbl-course/system.md': 'e4c4cf810619f2863111abf3cb45f5b59a901f49b567651d59db7057b6a22c84',
      'pbl-course/user.md': 'f777b3e034a50dd9b6520b9a85a8a58842ad15d4b8454c92f3451f530a17c767',
      'task-engine-outlines/system.md': '9024feb6c97b976e4384916ba112b68f16bf4c3384d04923a5803401c4eb129c',
      'task-engine-outlines/user.md': '0a1db1973ef2ada66e06f40eaf56e087fb792c32dcf23696ed512348f6629810',
    };
    for (const [file, sha256] of Object.entries(hashes)) {
      expect(createHash('sha256').update(readFileSync(`src/lib/openmaic/prompts/templates/${file}`)).digest('hex')).toBe(sha256);
    }
  });

  it('selects the lecture schema and teaching duties while retaining phase routing and full cases', () => {
    const mode = outlineInteractionPlanningVariables({ generationMode: 'standard' });
    const prompt = buildPrompt(PROMPT_IDS.PBL_COURSE_CAPABILITIES, { ...mode,
      standardMode: false, deepInteractionMode: false, requirement: '按六阶段讲清能源转换',
      pblProfile: '', pblStages: '', ttsTimingContext: '', teacherContext: '', researchContext: '', requiredTeacherResourceStages: 'launch' });
    const combined = `${prompt?.system}\n${prompt?.user}`;
    expect(combined).toContain('"type": "slide | quiz"');
    expect(combined).toContain('original case context');
    expect(combined).toContain('parentActivityId');
    expect(combined).toContain('exactly six phases');
    for (const field of ['"widgetType"', '"widgetOutline"', 'MUST use `type: "interactive"`', 'Standard mode strategy']) expect(combined).not.toContain(field);
    expect(combined).not.toMatch(/\{\{(?:#if|\/if)/);
  });

  it('keeps vocational deep planning optional and unquotaed under the new capability', () => {
    const prompt = buildPrompt(PROMPT_IDS.TASK_ENGINE_CAPABILITIES, { ...outlineInteractionPlanningVariables({ generationMode: 'deep-interaction' }) });
    expect(prompt?.system).toContain('a lecture-only sequence is valid');
    expect(prompt?.system).toContain('full demonstrations on lecture pages');
    expect(prompt?.system).not.toContain('at least 10 scenes');
    expect(prompt?.system).not.toContain('5-7 procedural-skill');
    expect(prompt?.system).not.toContain('Use at most 1 diagram');
  });

  it("loads the six-stage contract and structured teacher configuration", () => {
    const prompt = buildPrompt(PROMPT_IDS.PBL_COURSE, {
      requirement: "课程：校园节能设计；驱动问题：如何减少浪费？",
      pblProfile: formatPblCourseConfigForPrompt({
        ...DEFAULT_PBL_COURSE_CONFIG,
        outcome: {
          artifact: "节能方案",
          presentation: "个人答辩",
          reflection: "成长反思",
        },
      }),
      pblStages: formatPblStageDefinitionsForPrompt(),
      requiredTeacherResourceStages: "launch, showcase",
      teacherContext: "教师负责线下校准与成果评价。",
      researchContext: "None",
    });

    expect(prompt).not.toBeNull();
    expect(prompt?.system).toContain("exactly six phases");
    expect(prompt?.system).toContain("personal-project classroom");
    expect(prompt?.system).toContain("stageKey");
    expect(prompt?.system).toContain("audience");
    expect(prompt?.system).toContain("parentActivityId");
    expect(prompt?.system).toContain("targetDurationSec");
    expect(prompt?.system).toContain("one semantic PPT page");
    expect(prompt?.system).toContain("Instructional Slide Title Contract");
    expect(prompt?.system).toContain("Name a case, practice, comparison, or recap page by its actual subject and purpose");
    expect(prompt?.system).not.toContain("{{snippet:slide-title-guidelines}}");
    expect(prompt?.system).toContain("fixed seconds-per-page rule");
    expect(prompt?.system).toContain("companionStagePolicies[stageKey]");
    expect(prompt?.system).toContain("reflection");
    expect(prompt?.system).toContain("exactly one concise `quiz`");
    expect(prompt?.user).toContain("节能方案");
    expect(prompt?.user).toContain("companionStagePolicies");
    expect(prompt?.user).toContain("launch, showcase");
    expect(prompt?.user).toContain("one coherent PPT page");
    expect(prompt?.user).toContain("fixed seconds-per-page threshold");
    expect(prompt?.user).toContain("教师负责线下校准与成果评价");
    expect(prompt?.user).toContain("End every completed knowledge section");
    expect(prompt?.user).toContain("at least one brief objective question for every taught knowledge point");
    expect(prompt?.user).toContain("constructed-response mode");
    expect(prompt?.user).toContain("knowledgePointIds");
  });

  it("injects distinct dynamic strategies for standard and deep-interaction modes", () => {
    const common = {
      requirement: "课程：校园节能设计",
      pblProfile: formatPblCourseConfigForPrompt(DEFAULT_PBL_COURSE_CONFIG),
      pblStages: formatPblStageDefinitionsForPrompt(),
      requiredTeacherResourceStages: "launch, proposal, make, showcase, reflection",
      teacherContext: "",
      researchContext: "None",
    };

    const normal = buildPrompt(PROMPT_IDS.PBL_COURSE, {
      ...common,
      standardMode: true,
      deepInteractionMode: false,
    });
    const interactive = buildPrompt(PROMPT_IDS.PBL_COURSE, {
      ...common,
      standardMode: false,
      deepInteractionMode: true,
    });

    expect(normal?.user).toContain("Standard mode strategy");
    expect(normal?.user).toContain("A coherent slide-and-quiz sequence is valid");
    expect(normal?.user).not.toContain("Deep-interaction mode strategy");
    expect(interactive?.user).toContain("Deep-interaction mode strategy");
    expect(interactive?.user).toContain("There are no widget-type quotas");
    expect(interactive?.user).not.toContain("Standard mode strategy");
    expect(interactive?.user).toContain("its concept, a concrete example");
    expect(interactive?.user).toContain("Interactions are ungraded exploration or operation spaces");
    expect(interactive?.user).toContain("matching, sorting, ordering, drag-to-answer");
    expect(interactive?.user).toContain("PPT/script-only");
    expect(interactive?.user).toContain("Decorative clicking");
    expect(interactive?.user).toContain("do not force a fixed number of pages");
  });
});
