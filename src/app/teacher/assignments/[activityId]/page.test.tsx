import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AssignmentBoard, AssignmentRow } from "@/lib/assignments/contract";
import { readBoard, updateBoard } from "@/lib/assignments/client";
import AssignmentBoardPage from "./page";
import AssignmentGradingPage from "./grading/page";
import AssignmentPresentationPage from "./present/page";

vi.mock("next/navigation",()=>({useParams:()=>({activityId:"a"})}));
vi.mock("@/lib/assignments/client",()=>({readBoard:vi.fn(),updateBoard:vi.fn()}));
vi.mock("@/components/platform/teacher-shell",()=>({
  TeacherPlatformPage:({children}:{children:React.ReactNode})=><main>{children}</main>,
  TeacherPlatformHeader:({backHref}:{backHref:string})=><a href={backHref}>返回</a>,
}));

function row(id:string, name:string):AssignmentRow {
  return {enrollmentId:id, name, username:"202601" + id, dueAt:null, extended:false,
    attempts:[{id:"submitted-"+id, submittedAt:"2026-09-15T12:10:00.000Z",sequence:1,answers:{answer:name + "的作品"},files:[],grade:null}]};
}
function fixture():AssignmentBoard {
  return {activity:{id:"a", title:"案例设计", description:"", offeringId:"class", offeringName:"教学班",chapterId:"chapter",chapterTitle:"第一章",
    version:4, isOpen:true, opensAt:null, readOnly:false, locked:true, files:[],
    config:{schemaVersion:2,fields:[{id:"answer",type:"long",required:true,label:"设计思路"}],dueAt:"2026-12-15T08:00:00Z",materials:[],maxScore:100}},
    students:[row("1","李明"),row("2","张华"),{...row("3","王丽"),attempts:[]}]};
}
beforeEach(()=>{vi.mocked(readBoard).mockResolvedValue(fixture());});
afterEach(()=>{vi.clearAllMocks();});

it("reports a closed chapter even when the assignment itself is published", async () => {
  const board = fixture();
  board.activity.collectionBlockedBy = "chapter";
  vi.mocked(readBoard).mockResolvedValue(board);
  render(<AssignmentBoardPage/>);
  expect(await screen.findByText("章节未开放")).toBeVisible();
});

it("counts once per student, filters missing work and extends only the checked enrolment",async()=>{
  const board = fixture();
  board.students[0].attempts.push({...board.students[0].attempts[0],id:"previous",answers:{answer:"原来提交的作品"}});
  vi.mocked(readBoard).mockResolvedValue(board);
  vi.mocked(updateBoard).mockResolvedValue(board);
  render(<AssignmentBoardPage/>);
  expect(await screen.findByText("李明的作品")).toBeVisible();
  const summary = screen.getByRole("group",{name:"收交情况"});
  expect(within(summary).getByRole("button",{name:/已交/})).toHaveTextContent("已交2");
  expect(within(summary).getByRole("progressbar",{name:"收交进度"})).toHaveProperty("value",2);
  expect(within(summary).getByRole("progressbar",{name:"收交进度"})).toHaveProperty("max",3);
  fireEvent.change(screen.getByLabelText("提交版本"),{target:{value:"previous"}});
  expect(screen.getByText("原来提交的作品")).toBeVisible();
  fireEvent.click(within(summary).getByRole("button",{name:/未交/}));
  expect(screen.queryByText("李明")).toBeNull();
  fireEvent.click(screen.getByLabelText("选择王丽延期"));
  fireEvent.click(screen.getByRole("button",{name:/为 1 人延期/}));
  fireEvent.change(screen.getByLabelText("截止时间（北京时间）"),{target:{value:"2026-12-20T18:30"}});
  fireEvent.click(screen.getByRole("button",{name:"保存"}));
  await waitFor(()=>expect(updateBoard).toHaveBeenCalledWith("a",{action:"extend",enrollmentIds:["3"], dueAt:"2026-12-20T10:30:00.000Z"}));
  await screen.findByText("截止时间已更新。");
});

it("keeps the current draft on failure, saves zero and publishes only the saved version",async()=>{
  const saved=fixture();
  saved.students[0].attempts[0].grade={score:0,comment:"补足论据",version:1,publishedAt:null};
  vi.mocked(updateBoard).mockRejectedValueOnce(new Error("评分版本冲突")).mockResolvedValue(saved);
  render(<AssignmentGradingPage/>);
  const score = await screen.findByRole("spinbutton",{name:/分数/});
  fireEvent.change(score,{target:{value:"0"}});
  fireEvent.change(screen.getByRole("textbox",{name:/评语/}),{target:{value:"补足论据"}});
  fireEvent.click(screen.getByRole("button",{name:"保存并下一位"}));
  expect(await screen.findByRole("alert")).toHaveTextContent("评分版本冲突");
  expect(score).toHaveValue(0);
  expect(screen.getByText("李明的作品")).toBeVisible();
  fireEvent.click(screen.getByRole("button",{name:"保存并下一位"}));
  expect(await screen.findByText("张华的作品")).toBeVisible();
  expect(screen.getByRole("progressbar",{name:"已批阅"})).toHaveProperty("value",1);
  expect(updateBoard).toHaveBeenLastCalledWith("a",{action:"grade",submissionId:"submitted-1",score:0,comment:"补足论据",version:0});
  fireEvent.click(screen.getByRole("button",{name:/批量发布成绩/}));
  fireEvent.click(screen.getByRole("button",{name:"确认发布"}));
  await waitFor(()=>expect(updateBoard).toHaveBeenLastCalledWith("a",{action:"publish",grades:[{submissionId:"submitted-1",version:1}]}));
});

it("presents only submitted works without grading controls or student numbers, keeps positions and uses the dedicated read",async()=>{
  const board=fixture();
  board.students[0].attempts[0].grade={score:85,comment:"私密评语",version:1,publishedAt:null};
  vi.mocked(readBoard).mockResolvedValue(board);
  render(<AssignmentPresentationPage/>);
  const text=await screen.findByText("李明的作品");
  expect(readBoard).toHaveBeenCalledWith("a",true);
  expect(screen.queryByText(/202601|私密评语|王丽|作业批阅|批量发布|未提交/)).toBeNull();
  expect(screen.queryByRole("spinbutton")).toBeNull();
  const body=text.parentElement!.parentElement!;
  body.scrollTop=160;
  fireEvent.scroll(body);
  fireEvent.click(screen.getByRole("button",{name:"下一位"}));
  expect(screen.getByText("张华的作品")).toBeVisible();
  fireEvent.click(screen.getByRole("button",{name:"上一位"}));
  expect(screen.getByText("李明的作品").parentElement!.parentElement!.scrollTop).toBe(160);
  expect(updateBoard).not.toHaveBeenCalled();
});

it("uses only the material type and stable class order when searching during a presentation", async () => {
  const board=fixture();
  board.students[0].attempts[0].files = [{id:"asset",name:"202601-李明.pptx",size:200,mimeType:"application/octet-stream",status:"pending"}];
  vi.mocked(readBoard).mockResolvedValue(board);
  render(<AssignmentPresentationPage/>);
  expect(await screen.findByRole("option",{name:"附件 1 · PPTX"})).toBeVisible();
  expect(screen.queryByText(/202601/)).toBeNull();
  fireEvent.change(screen.getByRole("searchbox"),{target:{value:"张华"}});
  fireEvent.click(screen.getByRole("button",{name:"张华"}));
  expect(screen.getByText("2 / 2")).toBeVisible();
  expect(screen.getByText("张华的作品")).toBeVisible();
});
