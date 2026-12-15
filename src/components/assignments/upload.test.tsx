import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AssignmentUpload } from "./upload";

const requests: Transfer[] = [];
class Transfer {
  url = "";
  status = 200;
  response: unknown;
  upload: { onprogress: (event: Partial<ProgressEvent>) => void } = { onprogress: () => {} };
  onload = () => {};
  onabort = () => {};
  open(method: string, url: string) { expect(method).toBe("POST"); this.url = url; }
  send(file: File) { expect(file).toBeInstanceOf(File); requests.push(this); }
  abort() { this.onabort(); }
  finish(name: string) {
    this.response = { file: { id: name, name, size: 5, status: "ready", mimeType: "application/pdf" } };
    this.onload();
  }
}
afterEach(() => { cleanup(); vi.unstubAllGlobals(); requests.length = 0; });

describe("作业附件上传", () => {
  it("checks dropped files against the same limits and prevents overlapping uploads", async () => {
    vi.stubGlobal("XMLHttpRequest", Transfer);
    const onFiles = vi.fn();
    const { rerender } = render(<AssignmentUpload label="选择文件" dropHint="PDF" scope={{ role: "student", activityId: "task", fieldId: "report" }}
      extensions={["pdf"]} count={1} maxMiB={1} onFiles={onFiles} onPending={vi.fn()} />);
    const button = screen.getByRole("button", { name: "选择文件" });
    const file = new File(["pdf"], "观察记录.pdf");
    fireEvent.dragOver(button, { dataTransfer: { types: ["Files"], dropEffect: "" } });
    expect(button).toHaveTextContent("松开以上传文件");
    fireEvent.drop(button, { dataTransfer: { files: [file, file] } });
    expect(screen.getByRole("alert")).toHaveTextContent("最多可上传 1 个文件");
    expect(requests).toHaveLength(0);
    fireEvent.drop(button, { dataTransfer: { files: [file] } });
    fireEvent.drop(screen.getByRole("status"), { dataTransfer: { files: [file] } });
    expect(requests).toHaveLength(1);
    await act(async () => requests[0].finish(file.name));
    expect(onFiles.mock.calls[0][0]).toMatchObject([{ name: file.name }]);
    rerender(<AssignmentUpload label="选择文件" dropHint="PDF" disabled scope={{ role: "student", activityId: "task", fieldId: "report" }}
      extensions={["pdf"]} count={1} maxMiB={1} onFiles={onFiles} onPending={vi.fn()} />);
    fireEvent.drop(screen.getByRole("button", { name: "选择文件" }), { dataTransfer: { files: [file] } });
    expect(requests).toHaveLength(1);
  });

  it("tracks upload progress, keeps successful files and retries only the failed part of a student batch", async () => {
    vi.stubGlobal("XMLHttpRequest", Transfer);
    const onFiles = vi.fn();
    const onPending = vi.fn();
    const { container } = render(<AssignmentUpload label="选择文件" scope={{ role: "student", activityId: "task", fieldId: "slides" }}
      extensions={["pdf"]} count={2} maxMiB={50} onFiles={onFiles} onPending={onPending} />);
    const files = [new File(["first"], "课堂 A.pdf"), new File(["second"], "课堂 B.pdf")];
    fireEvent.change(container.querySelector("input")!, { target: { files } });
    expect(requests).toHaveLength(1);
    expect(Object.fromEntries(new URL(requests[0].url, "http://localhost").searchParams)).toEqual({
      role: "student", activityId: "task", fieldId: "slides", name: "课堂 A.pdf",
    });
    act(() => requests[0].upload.onprogress({ lengthComputable: true, loaded: 1, total: 2 }));
    expect(screen.getByRole("status")).toHaveTextContent("上传中 50%");
    await act(async () => requests[0].finish(files[0].name));
    expect(requests).toHaveLength(2);
    await act(async () => {
      requests[1].status = 503;
      requests[1].response = { message: "上传服务忙" };
      requests[1].onload();
    });
    expect(onFiles.mock.calls[0][0]).toMatchObject([{ name: "课堂 A.pdf" }]);
    expect(screen.getByRole("alert")).toHaveTextContent("上传服务忙");
    fireEvent.click(screen.getByRole("button", { name: "重试上传" }));
    expect(requests[2].url).toBe(requests[1].url);
    await act(async () => requests[2].finish(files[1].name));
    expect(onFiles.mock.calls[1][0]).toMatchObject([{ name: "课堂 B.pdf" }]);
    expect(onPending.mock.calls).toEqual([[true], [false], [true], [false]]);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("does not attach an invalid or cancelled file to a teacher assignment", async () => {
    vi.stubGlobal("XMLHttpRequest", Transfer);
    const onFiles = vi.fn();
    const onPending = vi.fn();
    const { container } = render(<AssignmentUpload label="上传材料" scope={{ role: "teacher", offeringId: "class" }}
      extensions={["pdf"]} count={1} maxMiB={50} onFiles={onFiles} onPending={onPending} />);
    const input = container.querySelector("input")!;
    fireEvent.change(input, { target: { files: [new File(["text"], "example.txt")] } });
    expect(requests).toHaveLength(0);
    fireEvent.change(input, { target: { files: [new File(["pdf"], "材料.pdf")] } });
    expect(Object.fromEntries(new URL(requests[0].url, "http://localhost").searchParams)).toEqual({ role: "teacher", offeringId: "class", name: "材料.pdf" });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "取消上传" })); });
    expect(onFiles).not.toHaveBeenCalled();
    expect(onPending).toHaveBeenLastCalledWith(false);
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
