import { render, screen } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import StudentLoginPage from "./page";

describe("student login recovery entry", () => {
  it("enables login only once the private submit handler is ready", () => {
    const html = new DOMParser().parseFromString(renderToString(<StudentLoginPage />), "text/html");
    expect(html.querySelector("form")?.method).toBe("post");
    expect(html.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(true);
    render(<StudentLoginPage />);
    expect(screen.getByRole("button", { name: "登录" })).toBeEnabled();
  });

  it("links to self-service password reset", () => {
    render(<StudentLoginPage />);
    expect(screen.getByRole("link", { name: "忘记密码？申请重置" })).toHaveAttribute("href", "/student/reset-password");
  });
});
