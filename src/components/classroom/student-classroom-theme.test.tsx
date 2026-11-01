import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { StudentClassroomThemeProvider, StudentClassroomThemeToggle } from "./student-classroom-theme";

afterEach(() => {
  cleanup();
  localStorage.clear();
  document.documentElement.classList.remove("dark");
});

it("remembers the classroom preference and releases the page theme on exit", () => {
  localStorage.setItem("theme", "light");
  const classroom = render(<StudentClassroomThemeProvider><StudentClassroomThemeToggle /></StudentClassroomThemeProvider>);
  fireEvent.click(screen.getByRole("button", { name: "切换到深色模式" }));
  expect(screen.getByRole("button", { name: "切换到浅色模式" })).toHaveAttribute("aria-pressed", "true");
  expect(document.documentElement).toHaveAttribute("data-student-classroom-theme", "dark");
  expect(localStorage.getItem("theme")).toBe("dark");
  classroom.unmount();
  expect(document.documentElement).not.toHaveClass("dark");
  expect(document.documentElement).not.toHaveAttribute("data-student-classroom-theme");
  render(<StudentClassroomThemeProvider><StudentClassroomThemeToggle /></StudentClassroomThemeProvider>);
  expect(screen.getByRole("button", { name: "切换到浅色模式" })).toHaveAttribute("aria-pressed", "true");
  fireEvent.click(screen.getByRole("button", { name: "切换到浅色模式" }));
  expect(document.documentElement).toHaveAttribute("data-student-classroom-theme", "light");
});

it("does not expose classroom controls outside a classroom theme", () => {
  render(<StudentClassroomThemeToggle />);
  expect(screen.queryByRole("button")).not.toBeInTheDocument();
});
