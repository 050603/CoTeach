import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TeacherProfilePanel } from "./teacher-profile-panel";
import { ThinkingScenarioPanel } from "./thinking-scenario-panel";

describe("TeacherProfilePanel", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it.each(["teacher", "admin"])("submits a changed display name and keeps the saved value for %s", async (role) => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      if (input === "/api/auth/me") {
        return Response.json({
          user: { role, username: "teacher.li", displayName: "李老师" },
        });
      }
      if (input === "/api/platform/auth/teacher-profile" && init?.method === "PATCH") {
        return Response.json({
          user: { role, username: "teacher.li", displayName: "李明老师" },
        });
      }
      throw new Error(`Unexpected request: ${String(input)}`);
    });

    render(<TeacherProfilePanel />);

    const nameInput = await screen.findByLabelText("显示姓名");
    fireEvent.change(nameInput, { target: { value: " 李明老师 " } });
    fireEvent.click(screen.getByRole("button", { name: "保存个人信息" }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/platform/auth/teacher-profile",
        expect.objectContaining({
          method: "PATCH",
          body: JSON.stringify({ displayName: "李明老师" }),
        }),
      );
    });
    expect(await screen.findByText("个人信息已更新")).toBeInTheDocument();
    expect(nameInput).toHaveValue("李明老师");
  });

  it("uses submit buttons for both account forms", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({
      user: { role: "teacher", username: "teacher.li", displayName: "李老师" },
    }));

    render(<TeacherProfilePanel />);

    expect(await screen.findByRole("button", { name: "保存个人信息" })).toHaveAttribute("type", "submit");
    expect(screen.getByRole("button", { name: "更新登录密码" })).toHaveAttribute("type", "submit");
  });
});

describe("ThinkingScenarioPanel", () => {
  it("exposes every supported Gemini thinking level and preserves the chosen scenario", () => {
    const onChange = vi.fn();
    render(<ThinkingScenarioPanel providerId="google" modelId="gemini-3.6-flash"
      configs={{ "course-planning": "low" }} restoring={false} onChange={onChange} onRestore={vi.fn()} />);
    const planning = screen.getByRole("combobox", { name: /^课程规划/ });
    expect(planning).toBeEnabled();
    expect(planning).toHaveValue("low");
    expect(Array.from(planning.querySelectorAll("option"), (option) => option.value))
      .toEqual(["baseline", "minimal", "low", "medium", "high"]);
    expect(screen.queryByRole("option", { name: "关闭思考" })).not.toBeInTheDocument();
    fireEvent.change(planning, { target: { value: "minimal" } });
    expect(onChange).toHaveBeenCalledWith("course-planning", "minimal");
  });

  it.each([["none", "minimal"], ["max", "medium"]] as const)(
    "shows the effective Gemini level for the retained %s override", (preset, level) => {
      render(<ThinkingScenarioPanel providerId="google" modelId="gemini-3.6-flash"
        configs={{ "course-planning": preset }} restoring={false} onChange={vi.fn()} onRestore={vi.fn()} />);
      expect(screen.getByRole("combobox", { name: /^课程规划/ })).toHaveValue(level);
    },
  );

  it("shows the effective low effort when a retained disabled override is unsupported by Sol", () => {
    render(<ThinkingScenarioPanel providerId="openai" modelId="gpt-6.1-sol"
      configs={{ "course-planning": "none" }} restoring={false} onChange={vi.fn()} onRestore={vi.fn()} />);
    expect(screen.getByRole("combobox", { name: /^课程规划/ })).toHaveValue("low");
  });

  it("exposes the configurable GPT-6.1 Sol depths with a medium baseline", () => {
    const onChange = vi.fn();
    render(
      <ThinkingScenarioPanel
        providerId="openai"
        modelId="gpt-6.1-sol"
        configs={{}}
        restoring={false}
        onChange={onChange}
        onRestore={vi.fn()}
      />,
    );

    const planning = screen.getByRole("combobox", { name: /^课程规划/ });
    expect(planning).toBeEnabled();
    expect(planning).toHaveValue("baseline");
    expect(Array.from(planning.querySelectorAll("option"), (option) => option.value))
      .toEqual(["baseline", "low", "medium", "high", "xhigh", "max"]);
    expect(screen.getAllByRole("option", {
      name: "Baseline（当前默认：中等 / medium）",
    }).length).toBeGreaterThan(0);
    expect(screen.queryByRole("option", { name: "关闭思考" })).not.toBeInTheDocument();
    fireEvent.change(planning, { target: { value: "xhigh" } });
    expect(onChange).toHaveBeenCalledWith("course-planning", "xhigh");
  });

  it("allows GPT-6 Luna thinking to be disabled", () => {
    const onChange = vi.fn();
    render(
      <ThinkingScenarioPanel
        providerId="openai"
        modelId="gpt-6-luna"
        configs={{}}
        restoring={false}
        onChange={onChange}
        onRestore={vi.fn()}
      />,
    );

    const planning = screen.getByRole("combobox", { name: /^课程规划/ });
    expect(planning).toBeEnabled();
    expect(screen.getAllByRole("option", { name: "关闭思考" }).length).toBeGreaterThan(0);
    fireEvent.change(planning, { target: { value: "none" } });
    expect(onChange).toHaveBeenCalledWith("course-planning", "none");
  });

  it("shows baseline by default and exposes DeepSeek V4.1 depth options", () => {
    const onChange = vi.fn();
    render(
      <ThinkingScenarioPanel
        providerId="deepseek"
        modelId="deepseek-v4.1-flash"
        configs={{}}
        restoring={false}
        onChange={onChange}
        onRestore={vi.fn()}
      />,
    );

    const planning = screen.getByRole("combobox", { name: /^课程规划/ });
    expect(planning).toHaveValue("baseline");
    expect(screen.getAllByRole("option", {
      name: "Baseline（当前默认：较高 / high）",
    }).length).toBeGreaterThan(0);
    expect(screen.getByText("模型默认思考深度为较高 / high。未单独设置时，讲授答疑和项目组员优先快速回复，其他任务沿用模型默认值。"))
      .toBeInTheDocument();
    expect(screen.getAllByRole("option", { name: "默认（学生对话优先快速）" })).toHaveLength(2);
    expect(screen.getAllByRole("option", { name: "较低" }).length).toBeGreaterThan(0);
    fireEvent.change(planning, { target: { value: "max" } });
    expect(onChange).toHaveBeenCalledWith("course-planning", "max");
  });

  it("offers one-click baseline restore when overrides exist", () => {
    const onRestore = vi.fn();
    render(
      <ThinkingScenarioPanel
        providerId="deepseek"
        modelId="deepseek-v4.1-flash"
        configs={{ "content-generation": "high" }}
        restoring={false}
        onChange={vi.fn()}
        onRestore={onRestore}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "一键恢复 baseline" }));
    expect(onRestore).toHaveBeenCalledTimes(1);
  });
});
