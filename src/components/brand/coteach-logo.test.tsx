import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { CoTeachLogo, CoTeachLogoMark } from "./coteach-logo";

describe("CoTeachLogo", () => {
  it("maps the horizontal and solid variants to the supplied brand assets", () => {
    const { rerender } = render(<CoTeachLogo height={60} variant="horizontal" />);
    expect(screen.getByRole("img", { name: "CoTeach" })).toHaveAttribute(
      "src",
      "/brand/coteach/horizontal-color.png",
    );

    rerender(<CoTeachLogo height={60} variant="horizontalSolid" />);
    expect(screen.getByRole("img", { name: "CoTeach" })).toHaveAttribute(
      "src",
      "/brand/coteach/horizontal-solid.png",
    );
  });

  it("sizes the small workspace logo without requesting the full artwork", () => {
    render(<CoTeachLogo height={38} variant="horizontalSolid" priority />);
    const source = new URL(screen.getByRole("img", { name: "CoTeach" }).getAttribute("src")!, "http://localhost");
    expect(source.pathname).toBe("/_next/image");
    expect(source.searchParams.get("url")).toBe("/brand/coteach/horizontal-solid.png");
    expect(source.searchParams.get("w")).toBe("256");
  });

  it("uses the symbol-only artwork for compact brand marks", () => {
    render(<CoTeachLogoMark size={36} />);
    const image = screen.getByRole("img", { name: "CoTeach" });
    const source = new URL(image.getAttribute("src")!, "http://localhost");
    expect(source.pathname).toBe("/_next/image");
    expect(source.searchParams.get("url")).toBe("/brand/coteach/icon-color.png");
    expect(Number(source.searchParams.get("w"))).toBeLessThanOrEqual(128);
    expect(image).toHaveAttribute("width", "36");
    expect(image).toHaveAttribute("height", "36");
  });

  it("preserves the supplied vertical artwork ratio", () => {
    render(<CoTeachLogo height={1402} variant="vertical" />);
    expect(screen.getByRole("img", { name: "CoTeach" })).toHaveAttribute(
      "width",
      "1122",
    );
  });
});
