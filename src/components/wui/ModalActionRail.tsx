import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";

interface ModalActionRailProps {
  actions: ReactNode;
  primaryAction?: ReactNode;
  /** Contextual status remains outside the horizontally scrolling captions. */
  status?: ReactNode;
  /** Reserve paint clearance for an in-place reader action in every state. */
  readerAction?: boolean;
  "aria-label": string;
}

export function ModalActionRail({
  actions,
  primaryAction,
  status,
  readerAction = false,
  "aria-label": ariaLabel,
}: ModalActionRailProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ left: false, right: false });

  const updateEdges = useCallback(() => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    const left = scroller.scrollLeft > 2;
    const right =
      scroller.scrollWidth - scroller.clientWidth - scroller.scrollLeft > 2;
    setEdges((previous) =>
      previous.left === left && previous.right === right
        ? previous
        : { left, right },
    );
  }, []);

  useEffect(() => {
    const scroller = scrollRef.current;
    const content = contentRef.current;
    if (!scroller || !content) return;

    updateEdges();
    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", updateEdges);
      return () => window.removeEventListener("resize", updateEdges);
    }
    const observer = new ResizeObserver(updateEdges);
    observer.observe(scroller);
    observer.observe(content);
    return () => observer.disconnect();
  }, [updateEdges]);

  const maskImage =
    edges.left && edges.right
      ? "linear-gradient(to right, transparent, black 20px, black calc(100% - 20px), transparent)"
      : edges.left
        ? "linear-gradient(to right, transparent, black 20px)"
        : edges.right
          ? "linear-gradient(to left, transparent, black 20px)"
          : undefined;

  return (
    <div
      className={
        primaryAction
          ? "wui-modal-action-rail wui-modal-action-rail-primary gap-2"
          : "wui-modal-action-rail gap-2"
      }
    >
      <div className="relative min-w-0 overflow-hidden">
        <div
          ref={scrollRef}
          role="group"
          aria-label={ariaLabel}
          onScroll={updateEdges}
          className={
            readerAction
              ? "scroll-px-2 overflow-x-auto overscroll-x-contain"
              : "overflow-x-auto overscroll-x-contain py-1"
          }
          style={{ maskImage, WebkitMaskImage: maskImage }}
        >
          <div
            ref={contentRef}
            // Stacked items (below 640px and from 760px) are 56px tall; only the
            // inline 640-759px sheet layout uses 48px.
            // Captions are single-line sentence case. Each action is as wide as
            // its caption plus padding, shares spare width evenly, and the
            // rail scrolls when they don't all fit.
            className={`grid min-w-full grid-flow-col gap-1 [&>*]:min-h-14 [&>*]:w-full [&>*]:max-w-none [&>*]:px-3 [&>*]:text-[13px] [&>*]:font-semibold [&>*]:tracking-normal [&>*]:whitespace-nowrap [&>*]:normal-case min-[760px]:[&>*]:min-h-14 sm:[&>*]:min-h-12 ${
              // Intrinsic content width includes both gutters in the scroll range;
              // the bottom gutter also clears the latched face's 2px travel.
              readerAction
                ? "w-max auto-cols-auto p-2 pb-2.5"
                : "auto-cols-[minmax(max-content,1fr)] sm:min-w-0"
            }`}
          >
            {actions}
          </div>
        </div>
        {edges.left && (
          <ChevronLeftIcon
            size={14}
            aria-hidden="true"
            data-testid="rail-scroll-left"
            className="text-muted-foreground pointer-events-none absolute top-1/2 left-0 -translate-y-1/2"
          />
        )}
        {edges.right && (
          <ChevronRightIcon
            size={14}
            aria-hidden="true"
            data-testid="rail-scroll-right"
            className="text-muted-foreground pointer-events-none absolute top-1/2 right-0 -translate-y-1/2"
          />
        )}
      </div>
      {/* Between the rail and the primary action, under the reader action it
          explains; the two-column sheet layout moves it below both. */}
      {status && (
        <div className="min-[760px]:order-none sm:order-last sm:col-span-2">
          {status}
        </div>
      )}
      {primaryAction && (
        <div className="min-w-0 [&>*]:min-h-12 [&>*]:w-full md:[&>*]:mx-auto md:[&>*]:max-w-[20rem]">
          {primaryAction}
        </div>
      )}
    </div>
  );
}
