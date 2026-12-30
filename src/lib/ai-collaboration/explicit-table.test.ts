import { expect, it } from "vitest";
import type { Course } from "@/lib/session/types";
import { explicitBlankTable } from "./explicit-table";

const course = { name: "观察课", stages: [{ key: "make" }], content: {} } as Course;
const request = "请制作空白记录表，表头为日期、地点、人数";
it("only renders explicitly supplied fields and preserves units", () => {
  expect(explicitBlankTable("生成空白实验表，列名：时间、温度（摄氏度）、备注", course, "s", "make"))
    .toContain("| 时间 | 温度（摄氏度） | 备注 |");
});
it.each(["独立制表", "学习表格设计", "AI 只可答疑", "不得用 AI 代做"])("respects assessed tasks and teacher restrictions: %s", objective => {
  expect(explicitBlankTable(request, { ...course, learningObjectives: [objective] }, "s", "make")).toBeUndefined();
});
it.each([request + "，并写入文稿", request + "。再帮我写结论", "生成空白表格", "创建空白表，列名：时间、时间",
  "做一个空表，表头是地点、<b>时间</b>"])("leaves ambiguous and mixed instructions to the contextual path: %s", message => {
  expect(explicitBlankTable(message, course, "s", "make")).toBeUndefined();
});
