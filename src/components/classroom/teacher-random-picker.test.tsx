import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TeacherRandomPicker } from "./teacher-random-picker";

const students = [
  { id: "a", name: "张同学" },
  { id: "b", name: "李同学" },
  { id: "c", name: "王同学" },
];
const defaults = { open: true, onOpenChange: vi.fn(), students, onlineStudentIds: new Set(["b"]), description: "项目启动 · 测试课堂" };

afterEach(() => vi.restoreAllMocks());

describe("teacher random picker", () => {
  it("draws the requested number without duplicates or mutating the roster, and can redraw", () => {
    vi.spyOn(Math, "random").mockReturnValue(0);
    render(<TeacherRandomPicker {...defaults} />);
    fireEvent.change(screen.getByRole("spinbutton", { name: "抽取人数" }), { target: { value: "2" } });
    fireEvent.click(screen.getByRole("button", { name: "开始抽取" }));
    const result = screen.getByRole("region", { name: "抽取结果" });
    expect(within(result).getAllByRole("listitem").map(item => item.textContent)).toEqual(["张同学", "李同学"]);
    expect(students.map(student => student.id)).toEqual(["a", "b", "c"]);
    fireEvent.change(screen.getByRole("spinbutton", { name: "抽取人数" }), { target: { value: "3" } });
    fireEvent.click(screen.getByRole("button", { name: "重新抽取" }));
    expect(within(result).getAllByRole("listitem")).toHaveLength(3);
  });

  it.each(["", "0", "-1", "1.5", "4"])("rejects an invalid count: %s", value => {
    render(<TeacherRandomPicker {...defaults} />);
    fireEvent.change(screen.getByRole("spinbutton", { name: "抽取人数" }), { target: { value } });
    expect(screen.getByRole("button", { name: "开始抽取" })).toBeDisabled();
    expect(screen.getByRole("alert")).toHaveTextContent("请输入 1 到 3 之间的整数");
    expect(screen.queryByRole("region", { name: "抽取结果" })).toBeNull();
  });

  it("uses live online membership and keeps the actual result when candidates change", () => {
    const { rerender } = render(<TeacherRandomPicker {...defaults} />);
    fireEvent.change(screen.getByRole("combobox", { name: "抽取范围" }), { target: { value: "online" } });
    fireEvent.click(screen.getByRole("button", { name: "开始抽取" }));
    expect(within(screen.getByRole("region", { name: "抽取结果" })).getByText("李同学")).toBeVisible();
    rerender(<TeacherRandomPicker {...defaults} onlineStudentIds={new Set(["c"])} />);
    fireEvent.click(screen.getByRole("button", { name: "重新抽取" }));
    expect(within(screen.getByRole("region", { name: "抽取结果" })).getByText("王同学")).toBeVisible();
    rerender(<TeacherRandomPicker {...defaults} onlineStudentIds={new Set()} />);
    expect(screen.getByRole("button", { name: "重新抽取" })).toBeDisabled();
    expect(screen.getByRole("status")).toHaveTextContent("当前没有在线学生");
    expect(within(screen.getByRole("region", { name: "抽取结果" })).getByText("王同学")).toBeVisible();
  });

  it("revalidates the requested count when the scope shrinks", () => {
    render(<TeacherRandomPicker {...defaults} />);
    fireEvent.change(screen.getByRole("spinbutton", { name: "抽取人数" }), { target: { value: "2" } });
    fireEvent.change(screen.getByRole("combobox", { name: "抽取范围" }), { target: { value: "online" } });
    expect(screen.getByRole("button", { name: "开始抽取" })).toBeDisabled();
    expect(screen.getByRole("alert")).toHaveTextContent("请输入 1 到 1 之间的整数");
  });

  it("shows an empty state and becomes available when students enter", () => {
    const { rerender } = render(<TeacherRandomPicker {...defaults} students={[]} />);
    expect(screen.getByRole("status")).toHaveTextContent("暂无学生进入本场课堂");
    expect(screen.getByRole("button", { name: "开始抽取" })).toBeDisabled();
    rerender(<TeacherRandomPicker {...defaults} />);
    expect(screen.getByRole("button", { name: "开始抽取" })).toBeEnabled();
  });

  it("retains settings and results across closing and reopening the tool", () => {
    const { rerender } = render(<TeacherRandomPicker {...defaults} />);
    fireEvent.change(screen.getByRole("spinbutton", { name: "抽取人数" }), { target: { value: "2" } });
    fireEvent.click(screen.getByRole("button", { name: "开始抽取" }));
    const names = within(screen.getByRole("region", { name: "抽取结果" })).getAllByRole("listitem").map(item => item.textContent);
    rerender(<TeacherRandomPicker {...defaults} open={false} />);
    expect(screen.queryByRole("dialog")).toBeNull();
    rerender(<TeacherRandomPicker {...defaults} />);
    expect(screen.getByRole("spinbutton", { name: "抽取人数" })).toHaveValue(2);
    expect(within(screen.getByRole("region", { name: "抽取结果" })).getAllByRole("listitem").map(item => item.textContent)).toEqual(names);
  });

  it("deduplicates identities while allowing different students with the same name", () => {
    render(<TeacherRandomPicker {...defaults} students={[students[0], students[0], { id: "d", name: students[0].name }]} />);
    fireEvent.change(screen.getByRole("spinbutton", { name: "抽取人数" }), { target: { value: "2" } });
    fireEvent.click(screen.getByRole("button", { name: "开始抽取" }));
    expect(within(screen.getByRole("region", { name: "抽取结果" })).getAllByRole("listitem")).toHaveLength(2);
    expect(screen.getByRole("option", { name: "本场已进入（2 人）" })).toBeInTheDocument();
  });
});
