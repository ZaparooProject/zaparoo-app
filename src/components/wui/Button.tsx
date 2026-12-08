import classNames from "classnames";
import {
  ReactElement,
  memo,
  forwardRef,
  type MouseEvent,
  type PointerEvent,
} from "react";
import { useTactilePress } from "@/hooks/useTactilePress";

export type ButtonLayout = "inline" | "stacked" | "responsive";
export type ButtonDisabledAppearance = "unavailable" | "busy";
export type ButtonReaderState = "waiting" | "attention" | "error";

export interface ButtonProps {
  onClick?: () => void;
  label?: string;
  /** Reserve caption width for other states without exposing hidden labels. */
  labelAlternatives?: string[];
  variant?: "fill" | "secondary" | "outline" | "ghost" | "text";
  /** Square icon controls align with fields; standalone controls stay round. */
  shape?: "round" | "square";
  size?: "default" | "sm" | "lg";
  layout?: ButtonLayout;
  /** Semantic intent controls haptics and visible destructive/pro treatment. */
  intent?: "default" | "primary" | "destructive" | "pro";
  icon?: ReactElement;
  disabled?: boolean;
  /**
   * unavailable: recessed control whose prerequisite is absent.
   * busy: temporarily locked control that retains its normal material, faded.
   */
  disabledAppearance?: ButtonDisabledAppearance;
  /** Illuminated latched state for an active physical reader interaction. */
  readerState?: ButtonReaderState;
  /** Visual reader status; the reader control owns accessible announcements. */
  readerStatus?: string;
  className?: string;
  /** Accessible label for screen readers (required for icon-only buttons) */
  "aria-label"?: string;
  /** Mark as decorative (removes from tab order and accessibility tree) */
  decorative?: boolean;
  /** Indicates whether the button represents an active toggle state */
  "aria-pressed"?: boolean;
  /** Indicates whether the controlled element is expanded */
  "aria-expanded"?: boolean;
  /** Indicates that the action is waiting on an asynchronous interaction. */
  "aria-busy"?: boolean;
  /** ID of the element controlled by this button */
  "aria-controls"?: string;
  /** Keeps the depressed look while a hold-to-repeat control is held down. */
  held?: boolean;
  /** Pointer hooks for hold-to-repeat controls; the click still fires. */
  onPointerDown?: (event: PointerEvent<HTMLButtonElement>) => void;
  onPointerUp?: (event: PointerEvent<HTMLButtonElement>) => void;
  onPointerCancel?: (event: PointerEvent<HTMLButtonElement>) => void;
  onLostPointerCapture?: (event: PointerEvent<HTMLButtonElement>) => void;
  onContextMenu?: (event: MouseEvent<HTMLButtonElement>) => void;
  /** Sees every click, including ones the tactile press suppresses. */
  onClickCapture?: (event: MouseEvent<HTMLButtonElement>) => void;
}

export const Button = memo(
  forwardRef<HTMLButtonElement, ButtonProps>(function Button(props, ref) {
    const variant = props.variant || "fill";
    const size = props.size || "default";
    const layout = props.layout || "inline";
    const { pressed, shouldFireClick, handlers } = useTactilePress({
      intent: props.intent,
      disabled: props.disabled,
      decorative: props.decorative,
      hasOnClick: props.onClick !== undefined,
    });

    const content = (
      <>
        {props.icon && (
          <span
            className="wui-button-icon flex shrink-0 items-center"
            aria-hidden="true"
          >
            {props.icon}
          </span>
        )}
        {props.labelAlternatives ? (
          <span className="inline-grid">
            <span className="col-start-1 row-start-1">{props.label}</span>
            {props.labelAlternatives
              .filter((label) => label !== props.label)
              .map((label) => (
                <span
                  key={label}
                  aria-hidden="true"
                  className="invisible col-start-1 row-start-1"
                >
                  {label}
                </span>
              ))}
          </span>
        ) : (
          props.label
        )}
      </>
    );

    return (
      <button
        ref={ref}
        data-variant={variant}
        data-intent={props.intent ?? "default"}
        data-size={size}
        data-icon-only={!props.label && !!props.icon}
        data-shape={props.shape ?? "round"}
        data-disabled-appearance={props.disabledAppearance ?? "unavailable"}
        data-reader-state={props.readerState}
        data-pressed={pressed || (props.held === true && !props.disabled)}
        aria-label={
          props.decorative ? undefined : props["aria-label"] || props.label
        }
        aria-hidden={props.decorative || undefined}
        aria-pressed={props["aria-pressed"]}
        aria-expanded={props["aria-expanded"]}
        aria-busy={props["aria-busy"]}
        aria-controls={props["aria-controls"]}
        tabIndex={props.decorative ? -1 : undefined}
        className={classNames(
          "wui-button flex min-h-12 min-w-12 shrink-0 touch-manipulation items-center justify-center",
          {
            "flex-row gap-2": !props.readerStatus && layout === "inline",
            "flex-col gap-1": !!props.readerStatus || layout === "stacked",
            "wui-button-responsive":
              !props.readerStatus && layout === "responsive",
            "cursor-pointer": !props.disabled && !props.decorative,
            "px-4 py-2": props.label && size === "sm" && layout === "inline",
            "px-5 py-3":
              props.label && size === "default" && layout === "inline",
            "px-7 py-3.5 text-base":
              props.label && size === "lg" && layout === "inline",
            "px-2 py-2": props.label && layout !== "inline",
            "size-12 p-2": !props.label && size !== "lg",
            "size-14 p-3": !props.label && size === "lg",
          },
          props.className,
        )}
        disabled={props.disabled}
        onClick={() => {
          if (shouldFireClick() && props.onClick) {
            props.onClick();
          }
        }}
        {...handlers}
        onPointerDown={props.onPointerDown}
        onPointerUp={(event) => {
          handlers.onPointerUp(event);
          props.onPointerUp?.(event);
        }}
        onPointerCancel={props.onPointerCancel}
        onLostPointerCapture={props.onLostPointerCapture}
        onContextMenu={props.onContextMenu}
        onClickCapture={props.onClickCapture}
      >
        {props.readerStatus ? (
          <>
            <span
              className={classNames(
                "flex max-w-full min-w-0 items-center justify-center",
                {
                  "flex-row gap-2": layout === "inline",
                  "flex-col gap-1": layout === "stacked",
                  "wui-button-responsive": layout === "responsive",
                },
              )}
            >
              {content}
            </span>
            <span
              className="max-w-full text-xs leading-5 font-normal tracking-normal normal-case"
              aria-hidden="true"
            >
              {props.readerStatus}
            </span>
          </>
        ) : (
          content
        )}
      </button>
    );
  }),
);
