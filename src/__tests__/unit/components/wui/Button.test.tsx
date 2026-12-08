import { render, screen, fireEvent, act } from "../../../../test-utils";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { Button } from "@/components/wui/Button";

// Mock touch-only haptic press handling
const mockImpact = vi.fn();
vi.mock("@/hooks/useHapticPress", () => ({
  useHapticPress:
    (style: string, enabled: boolean) => (event: { pointerType: string }) => {
      if (enabled && event.pointerType === "touch") {
        mockImpact(style);
      }
    },
}));

describe("Button", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  describe("rendering", () => {
    it("should render with label", () => {
      render(<Button label="Test button" />);
      const button = screen.getByRole("button", { name: "Test button" });
      expect(button).toBeInTheDocument();
    });

    it("should render with icon", () => {
      render(
        <Button label="With icon" icon={<span data-testid="icon">★</span>} />,
      );

      expect(screen.getByTestId("icon")).toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: "With icon" }),
      ).toBeInTheDocument();
    });

    it("keeps reader status inside the face without changing its accessible name", () => {
      render(
        <Button
          label="Hold tag to reader"
          aria-label="Cancel"
          readerState="waiting"
          readerStatus="Press again to cancel"
        />,
      );

      const button = screen.getByRole("button", { name: "Cancel" });
      expect(button).toContainElement(
        screen.getByText("Press again to cancel"),
      );
      expect(button).toHaveTextContent("Hold tag to reader");
    });

    it("should expose only the current caption when reserving space for state changes", () => {
      const { rerender } = render(
        <Button
          label="Write"
          labelAlternatives={["Write", "Cancel", "Retry"]}
        />,
      );
      const button = screen.getByRole("button", { name: "Write" });
      expect(screen.getByText("Write")).toBeVisible();
      expect(screen.getByText("Cancel")).toHaveAttribute("aria-hidden", "true");
      expect(screen.getByText("Retry")).toHaveAttribute("aria-hidden", "true");

      rerender(
        <Button
          label="Cancel"
          labelAlternatives={["Write", "Cancel", "Retry"]}
        />,
      );
      expect(screen.getByRole("button", { name: "Cancel" })).toBe(button);
      expect(screen.getByText("Cancel")).toBeVisible();
      expect(screen.getByText("Write")).toHaveAttribute("aria-hidden", "true");
      expect(screen.getByText("Retry")).toHaveAttribute("aria-hidden", "true");
    });

    it("should render icon-only button", () => {
      render(
        <Button
          icon={<span data-testid="icon">★</span>}
          aria-label="Icon button"
        />,
      );

      expect(screen.getByTestId("icon")).toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: "Icon button" }),
      ).toBeInTheDocument();
    });

    it("should use unavailable as the default disabled appearance", () => {
      render(<Button label="Unavailable" disabled />);

      expect(screen.getByRole("button")).toHaveAttribute(
        "data-disabled-appearance",
        "unavailable",
      );
    });

    it("should expose a busy disabled appearance", () => {
      render(<Button label="Launching" disabled disabledAppearance="busy" />);

      expect(screen.getByRole("button")).toHaveAttribute(
        "data-disabled-appearance",
        "busy",
      );
    });

    it("should expose the chrome-free ghost variant", () => {
      render(
        <Button variant="ghost" icon={<span>↻</span>} aria-label="Refresh" />,
      );

      expect(screen.getByRole("button")).toHaveAttribute(
        "data-variant",
        "ghost",
      );
    });
  });

  describe("click handling", () => {
    it("should call onClick when clicked", () => {
      const handleClick = vi.fn();
      render(<Button label="Test button" onClick={handleClick} />);

      const button = screen.getByRole("button", { name: "Test button" });
      fireEvent.click(button);

      expect(handleClick).toHaveBeenCalledTimes(1);
    });

    it("should not call onClick when disabled", () => {
      const handleClick = vi.fn();
      render(<Button label="Test button" onClick={handleClick} disabled />);

      const button = screen.getByRole("button", { name: "Test button" });
      fireEvent.click(button);

      expect(handleClick).not.toHaveBeenCalled();
    });

    it("should not call onClick after scroll gesture", () => {
      const handleClick = vi.fn();
      render(<Button label="Test button" onClick={handleClick} />);

      const button = screen.getByRole("button");

      // Simulate touch start
      fireEvent.touchStart(button, {
        touches: [{ clientX: 0, clientY: 0 }],
      });

      // Simulate touch move beyond threshold (>10px)
      fireEvent.touchMove(button, {
        touches: [{ clientX: 0, clientY: 20 }],
      });

      // Simulate touch end
      fireEvent.touchEnd(button);

      // Click after scroll gesture should not trigger onClick
      fireEvent.click(button);

      expect(handleClick).not.toHaveBeenCalled();

      // After timeout, hasMoved should reset
      act(() => {
        vi.advanceTimersByTime(100);
      });

      // Now click should work
      fireEvent.click(button);
      expect(handleClick).toHaveBeenCalledTimes(1);
    });
  });

  describe("haptic feedback", () => {
    it("should trigger light haptic feedback when a default press completes", () => {
      render(<Button label="Test button" onClick={() => {}} />);

      fireEvent.pointerUp(screen.getByRole("button"), { pointerType: "touch" });

      expect(mockImpact).toHaveBeenCalledWith("light");
    });

    it("should trigger medium haptic feedback when a primary press completes", () => {
      render(
        <Button label="Test button" intent="primary" onClick={() => {}} />,
      );

      fireEvent.pointerUp(screen.getByRole("button"), { pointerType: "touch" });

      expect(mockImpact).toHaveBeenCalledWith("medium");
    });

    it("should trigger heavy haptic feedback when a destructive press completes", () => {
      render(
        <Button label="Test button" intent="destructive" onClick={() => {}} />,
      );

      fireEvent.pointerUp(screen.getByRole("button"), { pointerType: "touch" });

      expect(mockImpact).toHaveBeenCalledWith("heavy");
    });

    it("should not trigger haptic feedback when disabled", () => {
      render(
        <Button
          label="Test button"
          intent="primary"
          disabled
          onClick={() => {}}
        />,
      );

      fireEvent.pointerUp(screen.getByRole("button"), { pointerType: "touch" });

      expect(mockImpact).not.toHaveBeenCalled();
    });

    it("should not trigger haptic feedback for decorative buttons", () => {
      render(<Button icon={<span>Icon</span>} decorative />);

      const button = screen.getByText("Icon").closest("button");
      if (!button) throw new Error("Expected decorative button");
      fireEvent.pointerUp(button, { pointerType: "touch" });

      expect(mockImpact).not.toHaveBeenCalled();
    });
  });

  describe("touch interactions", () => {
    it("should set pressed state on touch start", () => {
      render(<Button label="Test button" />);

      const button = screen.getByRole("button");
      fireEvent.touchStart(button, {
        touches: [{ clientX: 0, clientY: 0 }],
      });

      // Press feedback is independent of the chosen material.
      expect(button).toHaveAttribute("data-pressed", "true");
    });

    it("should clear pressed state on touch end", () => {
      render(<Button label="Test button" />);

      const button = screen.getByRole("button");
      fireEvent.touchStart(button, {
        touches: [{ clientX: 0, clientY: 0 }],
      });

      expect(button).toHaveAttribute("data-pressed", "true");

      fireEvent.touchEnd(button);

      expect(button).toHaveAttribute("data-pressed", "false");
    });

    it("should clear pressed state on touch cancel", () => {
      render(<Button label="Test button" />);

      const button = screen.getByRole("button");
      fireEvent.touchStart(button, {
        touches: [{ clientX: 0, clientY: 0 }],
      });

      expect(button).toHaveAttribute("data-pressed", "true");

      fireEvent.touchCancel(button);

      expect(button).toHaveAttribute("data-pressed", "false");
    });

    it("should detect horizontal scroll gesture", () => {
      const handleClick = vi.fn();
      render(<Button label="Test button" onClick={handleClick} />);

      const button = screen.getByRole("button");

      fireEvent.touchStart(button, {
        touches: [{ clientX: 0, clientY: 0 }],
      });

      // Move horizontally more than 10px
      fireEvent.touchMove(button, {
        touches: [{ clientX: 15, clientY: 0 }],
      });

      // Should have cleared pressed state
      expect(button).toHaveAttribute("data-pressed", "false");

      fireEvent.touchEnd(button);
      fireEvent.click(button);

      // Click should be ignored after scroll
      expect(handleClick).not.toHaveBeenCalled();
    });

    it("should detect vertical scroll gesture", () => {
      const handleClick = vi.fn();
      render(<Button label="Test button" onClick={handleClick} />);

      const button = screen.getByRole("button");

      fireEvent.touchStart(button, {
        touches: [{ clientX: 0, clientY: 0 }],
      });

      // Move vertically more than 10px
      fireEvent.touchMove(button, {
        touches: [{ clientX: 0, clientY: 15 }],
      });

      fireEvent.touchEnd(button);
      fireEvent.click(button);

      expect(handleClick).not.toHaveBeenCalled();
    });

    it("should allow click when movement is within threshold", () => {
      const handleClick = vi.fn();
      render(<Button label="Test button" onClick={handleClick} />);

      const button = screen.getByRole("button");

      fireEvent.touchStart(button, {
        touches: [{ clientX: 0, clientY: 0 }],
      });

      // Move less than 10px
      fireEvent.touchMove(button, {
        touches: [{ clientX: 5, clientY: 5 }],
      });

      fireEvent.touchEnd(button);

      // Wait for reset timeout
      act(() => {
        vi.advanceTimersByTime(100);
      });

      fireEvent.click(button);

      expect(handleClick).toHaveBeenCalledTimes(1);
    });

    it("should handle touch start with no touches gracefully", () => {
      render(<Button label="Test button" />);

      const button = screen.getByRole("button");

      // Touch start with empty touches array
      fireEvent.touchStart(button, { touches: [] });

      // Should not throw and button should not be pressed
      expect(button).toHaveAttribute("data-pressed", "false");
    });

    it("should handle touch move with no touches gracefully", () => {
      render(<Button label="Test button" />);

      const button = screen.getByRole("button");

      fireEvent.touchStart(button, {
        touches: [{ clientX: 0, clientY: 0 }],
      });

      // Touch move with empty touches array
      fireEvent.touchMove(button, { touches: [] });

      // Should not throw
      expect(button).toHaveAttribute("data-pressed", "true");
    });

    it("should reset state after touch end timeout", () => {
      render(<Button label="Test button" />);

      const button = screen.getByRole("button");

      fireEvent.touchStart(button, {
        touches: [{ clientX: 0, clientY: 0 }],
      });

      fireEvent.touchEnd(button);

      // Before timeout
      expect(button).toHaveAttribute("data-pressed", "false");

      // After timeout, internal state should be reset
      act(() => {
        vi.advanceTimersByTime(100);
      });

      // Button should still not be pressed (state was reset)
      expect(button).toHaveAttribute("data-pressed", "false");
    });
  });

  describe("mouse interactions", () => {
    it("should set pressed state on mouse down", () => {
      render(<Button label="Test button" />);

      const button = screen.getByRole("button");
      fireEvent.mouseDown(button);

      expect(button).toHaveAttribute("data-pressed", "true");
    });

    it("should clear pressed state on mouse up", () => {
      render(<Button label="Test button" />);

      const button = screen.getByRole("button");
      fireEvent.mouseDown(button);
      fireEvent.mouseUp(button);

      expect(button).toHaveAttribute("data-pressed", "false");
    });

    it("should clear pressed state on mouse leave", () => {
      render(<Button label="Test button" />);

      const button = screen.getByRole("button");
      fireEvent.mouseDown(button);
      fireEvent.mouseLeave(button);

      expect(button).toHaveAttribute("data-pressed", "false");
    });
  });

  describe("accessibility", () => {
    it("should support aria-label for accessibility", () => {
      render(<Button label="X" aria-label="Close dialog" />);

      const button = screen.getByRole("button", { name: "Close dialog" });
      expect(button).toBeInTheDocument();
    });

    it("should use label as aria-label when not provided", () => {
      render(<Button label="Submit" />);

      const button = screen.getByRole("button", { name: "Submit" });
      expect(button).toHaveAttribute("aria-label", "Submit");
    });

    it("should support aria-expanded", () => {
      render(<Button label="Toggle" aria-expanded={true} />);

      const button = screen.getByRole("button");
      expect(button).toHaveAttribute("aria-expanded", "true");
    });

    it("should support aria-controls", () => {
      render(<Button label="Toggle" aria-controls="panel-1" />);

      const button = screen.getByRole("button");
      expect(button).toHaveAttribute("aria-controls", "panel-1");
    });

    it("should be decorative when decorative prop is true", () => {
      render(<Button label="Decorative" decorative />);

      const button = screen.getByText("Decorative").closest("button");
      expect(button).toHaveAttribute("aria-hidden", "true");
      expect(button).toHaveAttribute("tabIndex", "-1");
      expect(button).not.toHaveAttribute("aria-label");
    });
  });

  describe("disabled state", () => {
    it("should be disabled when disabled prop is true", () => {
      render(<Button label="Disabled" disabled />);

      const button = screen.getByRole("button");
      expect(button).toBeDisabled();
    });

    it("should not show pressed state when disabled", () => {
      render(<Button label="Disabled" disabled />);

      const button = screen.getByRole("button");
      fireEvent.touchStart(button, {
        touches: [{ clientX: 0, clientY: 0 }],
      });

      // Pressed state (opacity-80) should not be applied when disabled
      expect(button).toHaveAttribute("data-pressed", "false");
    });
  });

  describe("custom className", () => {
    it("should apply custom className", () => {
      render(<Button label="Custom" className="custom-class" />);

      const button = screen.getByRole("button");
      expect(button).toHaveClass("custom-class");
    });
  });

  describe("ref forwarding", () => {
    it("should forward ref to button element", () => {
      const ref = { current: null as HTMLButtonElement | null };
      render(<Button label="Ref test" ref={ref} />);

      expect(ref.current).toBeInstanceOf(HTMLButtonElement);
      expect(ref.current?.textContent).toBe("Ref test");
    });
  });

  describe("hold-to-repeat props", () => {
    it("should pass pointer events through without losing click or haptics", () => {
      const onClick = vi.fn();
      const onPointerDown = vi.fn();
      const onPointerUp = vi.fn();
      const onPointerCancel = vi.fn();
      const onLostPointerCapture = vi.fn();
      render(
        <Button
          label="Hold"
          onClick={onClick}
          onPointerDown={onPointerDown}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerCancel}
          onLostPointerCapture={onLostPointerCapture}
        />,
      );
      const button = screen.getByRole("button", { name: "Hold" });

      fireEvent.pointerDown(button, { pointerId: 3, pointerType: "touch" });
      fireEvent.pointerUp(button, { pointerId: 3, pointerType: "touch" });
      fireEvent.pointerCancel(button, { pointerId: 4 });
      fireEvent.lostPointerCapture(button, { pointerId: 5 });
      fireEvent.click(button);

      expect(onPointerDown).toHaveBeenCalledTimes(1);
      expect(onPointerUp).toHaveBeenCalledTimes(1);
      expect(onPointerCancel).toHaveBeenCalledTimes(1);
      expect(onLostPointerCapture).toHaveBeenCalledTimes(1);
      expect(mockImpact).toHaveBeenCalledWith("light");
      expect(onClick).toHaveBeenCalledTimes(1);
    });

    it("should show the pressed state while held unless disabled", () => {
      const { rerender } = render(<Button label="Hold" held />);
      const button = screen.getByRole("button", { name: "Hold" });
      expect(button).toHaveAttribute("data-pressed", "true");

      rerender(<Button label="Hold" held disabled />);
      expect(button).toHaveAttribute("data-pressed", "false");
    });
  });
});
