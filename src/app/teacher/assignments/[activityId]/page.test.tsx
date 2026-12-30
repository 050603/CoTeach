import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AssignmentBoard, AssignmentRow } from "@/lib/assignments/contract";
import { readAssignmentHistory, readBoard, updateBoard } from "@/lib/assignments/client";
import AssignmentBoardPage from "./board";
import AssignmentGradingPage from "./grading/grading";
import AssignmentPresentationPage from "./present/presentation";

const push = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));
vi.mock("@/lib/assignments/client",()=>({readAssignmentHistory:vi.fn(),readBoard:vi.fn(),updateBoard:vi.fn()}));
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
afterEach(()=>{vi.useRealTimers(); vi.clearAllMocks();});

it("uses the server time through hydration and refreshes a seeded board only on the next poll", async () => {
  vi.useFakeTimers();
  const board = fixture();
  vi.setSystemTime(new Date("2026-12-15T08:00:02Z"));
  render(<AssignmentBoardPage id="a" initial={board} initialNow={Date.parse("2026-12-15T07:59:58Z")} />);
  expect(screen.getByText("收集中")).toBeVisible();
  expect(screen.getByText("李明的作品")).toBeVisible();
  expect(readBoard).not.toHaveBeenCalled();
  await act(() => vi.advanceTimersByTimeAsync(12_000));
  expect(readBoard).toHaveBeenCalledTimes(1);
  expect(screen.getByText("已截止")).toBeVisible();
});

it("loads history only for the selected row and ignores late replies when switching students", async () => {
  vi.useFakeTimers();
  const board = fixture();
  const [first, second] = board.students.map(entry => entry.attempts);
  for (const student of board.students.slice(0, 2)) {
    const { id, submittedAt, sequence } = student.attempts[0];
    student.latest = { id, submittedAt, sequence, fileCount: 1, grade: null };
    student.attempts = [];
  }
  vi.mocked(readBoard).mockResolvedValue(board);
  let release!: (result: typeof first) => void;
  vi.mocked(readAssignmentHistory).mockImplementationOnce(() => new Promise(resolve => { release = resolve; })).mockResolvedValueOnce(second);
  render(<AssignmentBoardPage id="a" initial={board} />);
  expect(readAssignmentHistory).toHaveBeenCalledWith("a", "1", expect.any(AbortSignal));
  expect(screen.getByRole("link", { name: "导出全班文件" })).toBeVisible();
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: /张华/ })); });
  expect(vi.mocked(readAssignmentHistory).mock.calls[0][2].aborted).toBe(true);
  await act(async () => release(first));
  await act(() => vi.advanceTimersByTimeAsync(12_000));
  expect(readAssignmentHistory).toHaveBeenCalledTimes(2);
  expect(screen.getByText("张华的作品")).toBeVisible();
  expect(screen.queryByText("李明的作品")).toBeNull();
});

it("commits a slow first read even after a poll would have started", async () => {
  vi.useFakeTimers();
  vi.mocked(readBoard).mockImplementationOnce(() => new Promise(resolve => {
    setTimeout(() => resolve(fixture()), 13_000);
  }));
  render(<AssignmentBoardPage id="a" />);
  await act(() => vi.advanceTimersByTimeAsync(13_100));
  expect(readBoard).toHaveBeenCalledTimes(1);
  expect(screen.getByText("李明的作品")).toBeVisible();
});

it("cancels a stalled read, offers retry and ignores a late response", async () => {
  vi.useFakeTimers();
  let resolve!: (value: AssignmentBoard) => void;
  vi.mocked(readBoard).mockImplementationOnce(() => new Promise(done => { resolve = done; }));
  render(<AssignmentGradingPage id="a" />);
  await act(() => vi.advanceTimersByTimeAsync(20_001));
  expect(vi.mocked(readBoard).mock.calls[0][2].aborted).toBe(true);
  expect(screen.getByRole("alert")).toHaveTextContent("读取作业超时");
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "重新加载" })); });
  await act(async () => { resolve({ ...fixture(), students: [] }); });
  expect(readBoard).toHaveBeenCalledTimes(2);
  expect(screen.getByText("李明的作品")).toBeVisible();
});

it.each([AssignmentGradingPage, AssignmentPresentationPage])("does not refetch the seeded review", async Page => {
  render(<Page id="a" initial={fixture()} />);
  await act(async () => {});
  expect(screen.getByText("李明的作品")).toBeVisible();
  expect(readBoard).not.toHaveBeenCalled();
});

it("reports a closed chapter even when the assignment itself is published", async () => {
  const board = fixture();
  board.activity.collectionBlockedBy = "chapter";
  vi.mocked(readBoard).mockResolvedValue(board);
  render(<AssignmentBoardPage id="a"/>);
  expect(await screen.findByText("章节未开放")).toBeVisible();
});

it("counts once per student, filters missing work and extends only the checked enrolment",async()=>{
  const board = fixture();
  board.students[0].attempts.push({...board.students[0].attempts[0],id:"previous",answers:{answer:"原来提交的作品"}});
  vi.mocked(readBoard).mockResolvedValue(board);
  vi.mocked(updateBoard).mockResolvedValue(board);
  render(<AssignmentBoardPage id="a"/>);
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

it("intercepts immediate exit, preserves a failed grade and resumes only after a successful retry", async () => {
  const saved = fixture();
  saved.students[0].attempts[0].grade = { score: 90, comment: "", version: 1, publishedAt: null };
  vi.mocked(updateBoard).mockRejectedValueOnce(new Error("尚未保存")).mockResolvedValueOnce(saved);
  render(<AssignmentGradingPage id="a" initial={fixture()} />);
  const score = screen.getByRole("spinbutton");
  fireEvent.change(score, { target: { value: "90" } });
  fireEvent.click(screen.getByRole("link", { name: "返回" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("尚未保存");
  expect(push).not.toHaveBeenCalled();
  expect(score).toHaveValue(90);
  fireEvent.click(screen.getByRole("link", { name: "返回" }));
  await waitFor(() => expect(push).toHaveBeenCalledWith("/teacher/assignments/a"));
  expect(updateBoard).toHaveBeenCalledTimes(2);
});

it("waits for the newest edit made during a slow autosave before leaving", async () => {
  vi.useFakeTimers();
  const saved = fixture();
  saved.students[0].attempts[0].grade = { score: 80, comment: "", version: 1, publishedAt: null };
  const final = structuredClone(saved);
  final.students[0].attempts[0].grade = { score: 81, comment: "", version: 2, publishedAt: null };
  let finish!: (result: AssignmentBoard) => void;
  vi.mocked(updateBoard).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; })).mockResolvedValueOnce(final);
  render(<AssignmentGradingPage id="a" initial={fixture()} />);
  const score = screen.getByRole("spinbutton");
  fireEvent.change(score, { target: { value: "80" } });
  await act(() => vi.advanceTimersByTimeAsync(1000));
  fireEvent.change(score, { target: { value: "81" } });
  fireEvent.click(screen.getByRole("link", { name: "返回" }));
  expect(push).not.toHaveBeenCalled();
  await act(async () => finish(saved));
  expect(updateBoard).toHaveBeenLastCalledWith("a", expect.objectContaining({ score: 81, version: 1 }));
  expect(push).toHaveBeenCalledOnce();
});

it("keeps the current draft on failure, saves zero and publishes only the saved version",async()=>{
  const saved=fixture();
  saved.students[0].attempts[0].grade={score:0,comment:"补足论据",version:1,publishedAt:null};
  vi.mocked(updateBoard).mockRejectedValueOnce(new Error("评分版本冲突")).mockResolvedValue(saved);
  render(<AssignmentGradingPage id="a"/>);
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
  render(<AssignmentPresentationPage id="a"/>);
  const text=await screen.findByText("李明的作品");
  expect(readBoard).toHaveBeenCalledWith("a", "present", expect.any(AbortSignal));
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

it("keeps the displayed work while changing the presentation order and navigates in the new order", () => {
  const board = fixture();
  board.students[0].rosterOrder = 1;
  board.students[1].rosterOrder = 0;
  board.students[1].attempts[0].submittedAt = "2026-09-16T12:10:00.000Z";
  render(<AssignmentPresentationPage id="a" initial={board}/>);
  const sort = screen.getByRole("combobox",{name:"讲评顺序"});
  expect(sort).toHaveDisplayValue("学号升序");
  for (const value of ["reverse","name","time","roster","number"]) {
    fireEvent.change(sort,{target:{value}});
    expect(screen.getByText("李明的作品")).toBeVisible();
    expect(screen.getByText(value === "number" || value === "name" ? "1 / 2" : "2 / 2")).toBeVisible();
  }
  fireEvent.change(sort,{target:{value:"reverse"}});
  fireEvent.click(screen.getByRole("button",{name:"上一位"}));
  expect(screen.getByText("张华的作品")).toBeVisible();
  fireEvent.click(screen.getByRole("button",{name:"下一位"}));
  expect(screen.getByText("李明的作品")).toBeVisible();
  expect(readBoard).not.toHaveBeenCalled();
  expect(updateBoard).not.toHaveBeenCalled();
});

it("uses only the material type and stable class order when searching during a presentation", async () => {
  const board=fixture();
  board.students[0].attempts[0].files = [{id:"asset",name:"202601-李明.pptx",size:200,mimeType:"application/octet-stream",status:"pending"}];
  vi.mocked(readBoard).mockResolvedValue(board);
  render(<AssignmentPresentationPage id="a"/>);
  expect(await screen.findByRole("option",{name:"附件 1 · PPTX"})).toBeVisible();
  expect(screen.queryByText(/202601/)).toBeNull();
  fireEvent.change(screen.getByRole("searchbox"),{target:{value:"张华"}});
  fireEvent.click(screen.getByRole("button",{name:"张华"}));
  expect(screen.getByText("2 / 2")).toBeVisible();
  expect(screen.getByText("张华的作品")).toBeVisible();
});
