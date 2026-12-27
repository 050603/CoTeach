import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { assignmentFileUrl, type AssignmentFileInfo } from "@/lib/assignments/contract";
import { AdjacentPreviews, AssignmentFileViewer, type ViewerPositions } from "./viewer";

vi.mock("next/dynamic",async()=>{
  const {useEffect} = await import("react");
  return {default:()=>function MockPdf({localControls,displayMode}:{localControls:{page:number;onPageCount:(count:number)=>void};displayMode:string}) {
    const {onPageCount,page}=localControls;
    useEffect(()=>onPageCount(8),[onPageCount]);
    return <div>{displayMode} {page}</div>;
  }};
});

const file:AssignmentFileInfo = {id:"deck",name:"课堂作品.pptx",mimeType:"application/octet-stream",status:"ready",size:152};
afterEach(()=>{vi.unstubAllGlobals();});

it("flips slides using a presenter keyboard, restores page after switching, and leaves inputs alone",()=>{
  const memory:ViewerPositions = new Map();
  const view = (item:AssignmentFileInfo)=><><input aria-label="搜索学生"/><AssignmentFileViewer file={item} role="teacher" presenting positions={memory}/></>;
  const {rerender}=render(view(file));
  fireEvent.keyDown(window,{key:"PageDown"});
  expect(screen.getByText("slides 2")).toBeVisible();
  fireEvent.keyDown(screen.getByLabelText("搜索学生"),{key:"ArrowRight"});
  expect(screen.getByText("slides 2")).toBeVisible();
  const input=screen.getByLabelText("跳转页码");
  fireEvent.change(input,{target:{value:"6"}});
  fireEvent.blur(input);
  expect(screen.getByText("slides 6")).toBeVisible();
  rerender(view({...file,id:"doc",name:"教案.docx"}));
  expect(screen.getByText("continuous 1")).toBeVisible();
  rerender(view(file));
  expect(screen.getByText("slides 6")).toBeVisible();
  fireEvent.click(screen.getByLabelText("下一页"));
  expect(screen.getByText("slides 7")).toBeVisible();
});

it("shares page position and limits with the side arrows only during slide presentation",()=>{
  const {rerender}=render(<AssignmentFileViewer file={file} role="teacher"/>);
  expect(screen.queryByLabelText("右侧下一页")).toBeNull();
  rerender(<AssignmentFileViewer file={file} role="teacher" presenting/>);
  const left=screen.getByLabelText("左侧上一页");
  const right=screen.getByLabelText("右侧下一页");
  expect(left).toBeDisabled();
  fireEvent.click(right);
  expect(screen.getByLabelText("跳转页码")).toHaveValue("2");
  fireEvent.click(left);
  expect(screen.getByText("slides 1")).toBeVisible();
  fireEvent.blur(screen.getByLabelText("跳转页码"),{target:{value:"8"}});
  expect(right).toBeDisabled();
  fireEvent.click(screen.getByRole("button",{name:"连续阅读"}));
  expect(screen.queryByLabelText("左侧上一页")).toBeNull();
  expect(screen.queryByLabelText("右侧下一页")).toBeNull();
});

it("hides conversion writes for teacher material and retains retries for a student's own upload",async()=>{
  const fetcher=vi.fn().mockResolvedValue(Response.json({file}));
  vi.stubGlobal("fetch",fetcher);
  const failed={...file,status:"failed" as const};
  const {rerender}=render(<AssignmentFileViewer file={failed} role="student" canRegenerate={false}/>);
  expect(screen.getByRole("alert")).toHaveTextContent("预览生成失败");
  expect(screen.queryByRole("button",{name:"重新生成预览"})).toBeNull();
  rerender(<AssignmentFileViewer file={failed} role="student"/>);
  fireEvent.click(screen.getByRole("button",{name:"重新生成预览"}));
  await waitFor(()=>expect(fetcher).toHaveBeenCalledWith(assignmentFileUrl(file.id,"student"),{method:"POST"}));
  expect(await screen.findByText("slides 1")).toBeVisible();
});

it("consumes an adjacent preview once and releases the cache on leaving the presentation",async()=>{
  const fetcher=vi.fn(async()=>new Response("test",{headers:{"Content-Length":"4"}}));
  vi.stubGlobal("fetch",fetcher);
  const queue=new AdjacentPreviews();
  const signal=new AbortController().signal;
  const url=assignmentFileUrl(file.id,"teacher");
  queue.prepare([file]);
  expect((await queue.read(url,signal))?.byteLength).toBe(4);
  expect(fetcher).toHaveBeenCalledTimes(1);
  queue.prepare([file]);
  queue.prepare([]);
  expect(await queue.read(url,signal)).toBeNull();
  expect(fetcher).toHaveBeenCalledTimes(2);
});
