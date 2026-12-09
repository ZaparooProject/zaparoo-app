/**
 * Unit Tests: TagSelector Component
 *
 * Tests the tag selection modal functionality including:
 * - Loading/error/empty states
 * - Tag grouping by type with priority sorting
 * - Search filtering (debounced)
 * - Tag selection/deselection with screen reader announcements
 * - Selection remains available during indexing
 * - Compact footer with selected count in Apply, plus Clear all
 * - Accordion expand/collapse all
 */

import { describe, it, expect, beforeEach, vi, afterEach } from "vitest";
import { render, screen, waitFor, act } from "../../../test-utils";
import userEvent from "@testing-library/user-event";
import { TagSelector, TagSelectorTrigger } from "@/components/TagSelector";
import { useStatusStore } from "@/lib/store";
import { usePreferencesStore } from "@/lib/preferencesStore";
import {
  mockDeviceRecord,
  seedActiveDevice,
  seedDeviceRegistry,
} from "@/test-utils/deviceRegistry";
import { CoreAPI, MalformedCoreResponseError } from "@/lib/coreApi";
import { TagInfo } from "@/lib/models";

// Mock CoreAPI
vi.mock("@/lib/coreApi", () => ({
  CoreAPI: {
    mediaTags: vi.fn(),
    reset: vi.fn(),
  },
  MalformedCoreResponseError: class MalformedCoreResponseError extends Error {
    constructor(
      public readonly parseMessage: string,
      public readonly requestId: string | null,
      public readonly dataLength: number,
      public readonly dataPreview: string,
    ) {
      super(`Malformed Core JSON response: ${parseMessage}`);
      this.name = "MalformedCoreResponseError";
    }
  },
}));

// Mock useAnnouncer
const mockAnnounce = vi.fn();
vi.mock("@/components/A11yAnnouncer", () => ({
  useAnnouncer: () => ({ announce: mockAnnounce }),
  A11yAnnouncerProvider: ({ children }: { children: React.ReactNode }) =>
    children,
}));

// Mock useVirtualizer to simplify testing
vi.mock("@tanstack/react-virtual", () => ({
  useVirtualizer: vi.fn(({ count }) => ({
    getTotalSize: () => count * 64,
    getVirtualItems: () =>
      Array.from({ length: count }, (_, i) => ({
        index: i,
        key: `item-${i}`,
        size: 64,
        start: i * 64,
      })),
  })),
}));

// Helper to create mock tag data
function createMockTags(): TagInfo[] {
  return [
    { tag: "Action", type: "genre" },
    { tag: "RPG", type: "genre" },
    { tag: "1990", type: "year" },
    { tag: "1995", type: "year" },
    { tag: "Nintendo", type: "publisher" },
    { tag: "Mario", type: "series" },
    { tag: "Adventure", type: "genre" },
    { tag: "Platformer", type: "custom" },
  ];
}

describe("TagSelector", () => {
  const defaultProps = {
    isOpen: true,
    onClose: vi.fn(),
    onSelect: vi.fn(),
    selectedTags: [] as string[],
  };

  beforeEach(async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    // Reset stores
    usePreferencesStore.setState({ accessibleLists: false });
    await seedActiveDevice({ recordId: "device-a" });
    useStatusStore.setState({
      ...useStatusStore.getState(),
      gamesIndex: {
        exists: true,
        indexing: false,
        totalSteps: 100,
        currentStep: 100,
        currentStepDisplay: "",
        totalFiles: 100,
      },
    });
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  describe("loading state", () => {
    it("should render loading state while fetching tags", async () => {
      // Arrange
      vi.mocked(CoreAPI.mediaTags).mockImplementation(
        () =>
          new Promise(() => {
            /* never resolves */
          }),
      );

      // Act
      render(<TagSelector {...defaultProps} />);

      // Assert
      expect(await screen.findByText("loading")).toBeInTheDocument();
    });
  });

  describe("error state", () => {
    it("should render error state when tags API fails", async () => {
      // Arrange
      vi.mocked(CoreAPI.mediaTags).mockRejectedValue(new Error("API Error"));

      // Act
      render(<TagSelector {...defaultProps} />);

      // Assert
      await waitFor(() => {
        expect(screen.getByText("tagSelector.unavailable")).toBeInTheDocument();
      });
    });

    it("should retry loading tags from the error state", async () => {
      // Arrange
      const user = userEvent.setup();
      vi.mocked(CoreAPI.mediaTags).mockRejectedValueOnce(
        new Error("API Error"),
      );
      vi.mocked(CoreAPI.mediaTags).mockResolvedValueOnce({
        tags: [{ type: "genre", tag: "action" }],
      });

      // Act
      render(<TagSelector {...defaultProps} />);
      await user.click(
        await screen.findByRole("button", { name: "library.tryAgain" }),
      );

      // Assert
      expect(
        await screen.findByText(/tagSelector.type.genre/),
      ).toBeInTheDocument();
      expect(CoreAPI.mediaTags).toHaveBeenCalledTimes(2);
    });

    it("should render error state when tags response is malformed", async () => {
      // Arrange
      vi.mocked(CoreAPI.mediaTags).mockRejectedValue(
        new MalformedCoreResponseError(
          "Unexpected end of JSON input",
          null,
          42,
          "{",
        ),
      );

      // Act
      render(<TagSelector {...defaultProps} />);

      // Assert
      await waitFor(() => {
        expect(screen.getByText("tagSelector.unavailable")).toBeInTheDocument();
      });
    });
  });

  describe("empty state", () => {
    it("should render empty state when no tags available", async () => {
      // Arrange
      vi.mocked(CoreAPI.mediaTags).mockResolvedValue({ tags: [] });

      // Act
      render(<TagSelector {...defaultProps} />);

      // Assert
      await waitFor(() => {
        expect(screen.getByText("tagSelector.noTags")).toBeInTheDocument();
      });
    });
  });

  describe("cache freshness", () => {
    it("should refresh tags when target device changes", async () => {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      vi.mocked(CoreAPI.mediaTags)
        .mockResolvedValueOnce({ tags: [{ tag: "Action", type: "genre" }] })
        .mockResolvedValueOnce({ tags: [{ tag: "Puzzle", type: "genre" }] });

      render(<TagSelector {...defaultProps} />);
      await user.click(
        await screen.findByRole("button", {
          name: /tagSelector\.type\.genre/i,
        }),
      );
      expect(
        await screen.findByRole("checkbox", { name: /action/i }),
      ).toBeInTheDocument();

      await act(async () => {
        await seedDeviceRegistry([mockDeviceRecord({ recordId: "device-b" })]);
      });

      expect(
        await screen.findByRole("checkbox", { name: /puzzle/i }),
      ).toBeInTheDocument();
      expect(
        screen.queryByRole("checkbox", { name: /action/i }),
      ).not.toBeInTheDocument();
    });
  });

  describe("tag grouping", () => {
    it("should render grouped tags in accordion by type", async () => {
      // Arrange
      vi.mocked(CoreAPI.mediaTags).mockResolvedValue({
        tags: createMockTags(),
      });

      // Act
      render(<TagSelector {...defaultProps} />);

      // Assert - priority types should appear first
      await waitFor(() => {
        // Check that type headers are present (accordion triggers)
        expect(
          screen.getByRole("button", {
            name: /tagSelector\.type\.genre.*\(3\)/i,
          }),
        ).toBeInTheDocument();
        expect(
          screen.getByRole("button", {
            name: /tagSelector\.type\.year.*\(2\)/i,
          }),
        ).toBeInTheDocument();
        expect(
          screen.getByRole("button", {
            name: /tagSelector\.type\.publisher.*\(1\)/i,
          }),
        ).toBeInTheDocument();
      });
    });

    it("should hide internal scraper bookkeeping tags", async () => {
      vi.mocked(CoreAPI.mediaTags).mockResolvedValue({
        tags: [
          { tag: "Action", type: "genre" },
          { tag: "scraped", type: "scraper.gamelist.xml" },
          { tag: "run-1", type: "scraper-run.gamelist.xml" },
        ],
      });

      render(<TagSelector {...defaultProps} />);

      expect(
        await screen.findByRole("button", {
          name: /tagSelector\.type\.genre/i,
        }),
      ).toBeInTheDocument();
      expect(screen.queryByText("scraped")).not.toBeInTheDocument();
      expect(screen.queryByText("run-1")).not.toBeInTheDocument();
      expect(
        screen.queryByRole("button", { name: /scraper/i }),
      ).not.toBeInTheDocument();
    });

    it("should sort multiple non-priority types alphabetically after priority ones", async () => {
      // Arrange - two non-priority types ("zone" > "arcade" alphabetically)
      vi.mocked(CoreAPI.mediaTags).mockResolvedValue({
        tags: [
          { tag: "Action", type: "genre" },
          { tag: "1990", type: "year" },
          { tag: "Zebra Tag", type: "zone" },
          { tag: "Alpha Tag", type: "arcade" },
        ],
      });

      // Act
      render(<TagSelector {...defaultProps} />);

      await waitFor(() => {
        expect(
          screen.getByRole("button", { name: /tagSelector\.type\.genre/i }),
        ).toBeInTheDocument();
      });

      // Assert - "arcade" should appear before "zone" (alphabetical among non-priority types)
      const triggers = screen.getAllByRole("button", {
        name: /tagSelector\.type\./i,
      });
      const typeNames = triggers.map((t) => t.textContent ?? "");
      const arcadeIndex = typeNames.findIndex((n) => n.includes("arcade"));
      const zoneIndex = typeNames.findIndex((n) => n.includes("zone"));

      expect(arcadeIndex).toBeGreaterThan(-1);
      expect(zoneIndex).toBeGreaterThan(-1);
      expect(arcadeIndex).toBeLessThan(zoneIndex); // "arcade" < "zone" alphabetically
    });

    it("should sort types with priority (genre, year, series, publisher first)", async () => {
      // Arrange
      vi.mocked(CoreAPI.mediaTags).mockResolvedValue({
        tags: createMockTags(),
      });

      // Act
      render(<TagSelector {...defaultProps} />);

      await waitFor(() => {
        expect(
          screen.getByRole("button", { name: /tagSelector\.type\.genre/i }),
        ).toBeInTheDocument();
      });

      // Assert - find all accordion triggers and check order
      const triggers = screen.getAllByRole("button", {
        name: /tagSelector\.type\./i,
      });
      const typeNames = triggers.map((t) => t.textContent);

      // Genre should come before custom (priority type before non-priority)
      const genreIndex = typeNames.findIndex((n) => n?.includes("genre"));
      const customIndex = typeNames.findIndex((n) => n?.includes("custom"));
      expect(genreIndex).toBeLessThan(customIndex);
    });
  });

  describe("search filtering", () => {
    it("should filter tags by search query (debounced)", async () => {
      // Arrange
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      vi.mocked(CoreAPI.mediaTags).mockResolvedValue({
        tags: createMockTags(),
      });

      render(<TagSelector {...defaultProps} />);

      await waitFor(() => {
        expect(
          screen.getByPlaceholderText("tagSelector.searchPlaceholder"),
        ).toBeInTheDocument();
      });

      // Act - type in search
      const searchInput = screen.getByPlaceholderText(
        "tagSelector.searchPlaceholder",
      );
      await user.type(searchInput, "Action");

      // Advance timers for debounce
      await act(async () => {
        vi.advanceTimersByTime(350);
      });

      // Assert - should show filtered results (virtualized list mode)
      await waitFor(() => {
        // Known values show their display name.
        expect(
          screen.getByText("library.tagValues.genre.action"),
        ).toBeInTheDocument();
        // Non-matching tags should not be visible in the virtualized list
        // Since we're mocking useVirtualizer, it will show all items
      });
    });

    it("should find a tag by the name it shows, not only its stored value", async () => {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      vi.mocked(CoreAPI.mediaTags).mockResolvedValue({
        tags: [
          { tag: "jp", type: "region" },
          { tag: "us", type: "region" },
        ],
      });

      render(<TagSelector {...defaultProps} />);
      const searchInput = await screen.findByPlaceholderText(
        "tagSelector.searchPlaceholder",
      );
      await user.type(searchInput, "tagValues.region.jp");
      await act(async () => {
        vi.advanceTimersByTime(350);
      });

      await waitFor(() => {
        expect(
          screen.getByRole("checkbox", { name: /tagValues\.region\.jp/ }),
        ).toBeInTheDocument();
      });
      expect(
        screen.queryByRole("checkbox", { name: /tagValues\.region\.us/ }),
      ).not.toBeInTheDocument();
    });

    it("should virtualize search results against the modal's own scroller", async () => {
      const { useVirtualizer } = await import("@tanstack/react-virtual");
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      vi.mocked(CoreAPI.mediaTags).mockResolvedValue({
        tags: createMockTags(),
      });

      render(<TagSelector {...defaultProps} />);
      const searchbox = await screen.findByRole("searchbox", {
        name: "tagSelector.searchTags",
      });
      await user.type(searchbox, "199");
      await act(async () => {
        vi.advanceTimersByTime(350);
      });
      await waitFor(() => {
        expect(screen.getAllByRole("listitem")).toHaveLength(2);
      });

      // The scroller holds the search controls as well as the list: one
      // scrolling body, not a nested list viewport that never scrolls.
      const options = vi.mocked(useVirtualizer).mock.lastCall![0];
      const scroller = options.getScrollElement() as HTMLElement;
      expect(scroller).toContainElement(searchbox);
      expect(scroller).toContainElement(screen.getByRole("list"));
    });

    it("should render all matching tags in normal flow for accessible lists", async () => {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      usePreferencesStore.setState({ accessibleLists: true });
      vi.mocked(CoreAPI.mediaTags).mockResolvedValue({
        tags: createMockTags(),
      });

      render(<TagSelector {...defaultProps} />);
      await user.type(
        await screen.findByRole("searchbox", {
          name: "tagSelector.searchTags",
        }),
        "199",
      );
      await act(async () => {
        vi.advanceTimersByTime(350);
      });

      await waitFor(() => {
        expect(screen.getAllByRole("listitem")).toHaveLength(2);
      });
      expect(
        screen.getByText("1990").closest('[role="listitem"]'),
      ).not.toHaveStyle({ position: "absolute" });
    });

    it("should show no-results title and hint when search has no matches", async () => {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      vi.mocked(CoreAPI.mediaTags).mockResolvedValue({
        tags: createMockTags(),
      });

      render(<TagSelector {...defaultProps} />);

      const searchInput = await screen.findByPlaceholderText(
        "tagSelector.searchPlaceholder",
      );
      await user.type(searchInput, "NoMatchingTag");

      await act(async () => {
        vi.advanceTimersByTime(350);
      });

      await waitFor(() => {
        expect(screen.getByText("tagSelector.noResults")).toBeInTheDocument();
        expect(
          screen.getByText("tagSelector.noResultsHint"),
        ).toBeInTheDocument();
      });
    });
  });

  describe("tag selection", () => {
    it("should toggle tag selection on click", async () => {
      // Arrange
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      const onSelect = vi.fn();
      vi.mocked(CoreAPI.mediaTags).mockResolvedValue({
        tags: [{ tag: "Action", type: "genre" }],
      });

      render(<TagSelector {...defaultProps} onSelect={onSelect} />);

      await waitFor(() => {
        expect(
          screen.getByRole("button", { name: /tagSelector\.type\.genre/i }),
        ).toBeInTheDocument();
      });

      // Expand the accordion
      await user.click(
        screen.getByRole("button", { name: /tagSelector\.type\.genre/i }),
      );

      // Act - click on tag to select
      const tagButton = await screen.findByRole("checkbox", {
        name: /action/i,
      });
      await user.click(tagButton);

      // Assert
      expect(onSelect).toHaveBeenCalledWith(["genre:Action"]);
    });

    it("should deselect tag when already selected", async () => {
      // Arrange
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      const onSelect = vi.fn();
      vi.mocked(CoreAPI.mediaTags).mockResolvedValue({
        tags: [{ tag: "Action", type: "genre" }],
      });

      render(
        <TagSelector
          {...defaultProps}
          onSelect={onSelect}
          selectedTags={["genre:Action"]}
        />,
      );

      await waitFor(() => {
        expect(
          screen.getByRole("button", { name: /tagSelector\.type\.genre/i }),
        ).toBeInTheDocument();
      });

      // Expand the accordion
      await user.click(
        screen.getByRole("button", { name: /tagSelector\.type\.genre/i }),
      );

      // Act - click on selected tag to deselect
      const tagButton = await screen.findByRole("checkbox", {
        name: /action/i,
      });
      await user.click(tagButton);

      // Assert
      expect(onSelect).toHaveBeenCalledWith([]);
    });

    it("should announce selection changes for screen readers", async () => {
      // Arrange
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      vi.mocked(CoreAPI.mediaTags).mockResolvedValue({
        tags: [{ tag: "Action", type: "genre" }],
      });

      render(<TagSelector {...defaultProps} />);

      await waitFor(() => {
        expect(
          screen.getByRole("button", { name: /tagSelector\.type\.genre/i }),
        ).toBeInTheDocument();
      });

      // Expand the accordion
      await user.click(
        screen.getByRole("button", { name: /tagSelector\.type\.genre/i }),
      );

      // Act - click on tag to select
      const tagButton = await screen.findByRole("checkbox", {
        name: /action/i,
      });
      await user.click(tagButton);

      // Assert
      expect(mockAnnounce).toHaveBeenCalled();
    });
  });

  describe("indexing state", () => {
    it("should keep selection controls enabled during indexing", async () => {
      // Arrange
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      const onSelect = vi.fn();
      vi.mocked(CoreAPI.mediaTags).mockResolvedValue({
        tags: [{ tag: "Action", type: "genre" }],
      });

      // Set indexing state
      useStatusStore.setState({
        gamesIndex: {
          exists: true,
          indexing: true,
          totalSteps: 100,
          currentStep: 50,
          currentStepDisplay: "Scanning...",
          totalFiles: 100,
        },
      });

      render(
        <TagSelector
          {...defaultProps}
          onSelect={onSelect}
          selectedTags={["genre:RPG"]}
        />,
      );

      await waitFor(() => {
        expect(
          screen.getByRole("button", { name: /tagSelector\.type\.genre/i }),
        ).toBeInTheDocument();
      });

      // Expand the accordion
      await user.click(
        screen.getByRole("button", { name: /tagSelector\.type\.genre/i }),
      );

      // Act
      const tagButton = await screen.findByRole("checkbox", {
        name: /action/i,
      });
      expect(tagButton).toBeEnabled();
      await user.click(tagButton);

      // Assert
      expect(onSelect).toHaveBeenCalledWith(["genre:RPG", "genre:Action"]);
      expect(
        screen.getByRole("button", { name: /tagSelector\.clearAll/i }),
      ).toBeEnabled();
      expect(
        screen.getByRole("button", { name: /tagSelector\.apply/i }),
      ).toBeEnabled();
    });
  });

  describe("footer", () => {
    it("should show selected count in the Apply action", async () => {
      // Arrange
      vi.mocked(CoreAPI.mediaTags).mockResolvedValue({
        tags: createMockTags(),
      });

      render(
        <TagSelector
          {...defaultProps}
          selectedTags={["genre:Action", "genre:RPG"]}
        />,
      );

      // Assert
      await waitFor(() => {
        expect(
          screen.getByRole("button", { name: /tagSelector\.applyCount/i }),
        ).toBeInTheDocument();
      });
    });

    it("should clear all selections when clear button clicked", async () => {
      // Arrange
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      const onSelect = vi.fn();
      vi.mocked(CoreAPI.mediaTags).mockResolvedValue({
        tags: createMockTags(),
      });

      render(
        <TagSelector
          {...defaultProps}
          onSelect={onSelect}
          selectedTags={["genre:Action", "genre:RPG"]}
        />,
      );

      await waitFor(() => {
        expect(
          screen.getByRole("button", { name: /tagSelector\.clearAll/i }),
        ).toBeInTheDocument();
      });

      // Act
      await user.click(
        screen.getByRole("button", { name: /tagSelector\.clearAll/i }),
      );

      // Assert
      expect(onSelect).toHaveBeenCalledWith([]);
    });

    it("should keep clear all mounted and disabled without a selection", async () => {
      vi.mocked(CoreAPI.mediaTags).mockResolvedValue({
        tags: createMockTags(),
      });

      render(<TagSelector {...defaultProps} selectedTags={[]} />);

      const clearButton = await screen.findByRole("button", {
        name: /tagSelector\.clearAll/i,
      });
      expect(clearButton).toBeDisabled();
      expect(clearButton).toHaveTextContent("tagSelector.clearAll");
    });

    it("should close modal when apply clicked", async () => {
      // Arrange
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      const onClose = vi.fn();
      vi.mocked(CoreAPI.mediaTags).mockResolvedValue({
        tags: createMockTags(),
      });

      render(<TagSelector {...defaultProps} onClose={onClose} />);

      await waitFor(() => {
        expect(
          screen.getByRole("button", { name: /tagSelector\.apply/i }),
        ).toBeInTheDocument();
      });

      // Act
      await user.click(
        screen.getByRole("button", { name: /tagSelector\.apply/i }),
      );

      // Assert
      expect(onClose).toHaveBeenCalled();
    });
  });

  describe("accordion controls", () => {
    it("should expand all sections when expand all clicked", async () => {
      // Arrange
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      vi.mocked(CoreAPI.mediaTags).mockResolvedValue({
        tags: createMockTags(),
      });

      render(<TagSelector {...defaultProps} />);

      await waitFor(() => {
        expect(
          screen.getByRole("button", { name: /tagSelector\.expandAll/i }),
        ).toBeInTheDocument();
      });

      // Act - expand all
      await user.click(
        screen.getByRole("button", { name: /tagSelector\.expandAll/i }),
      );

      // Assert - button should now show collapse all
      await waitFor(() => {
        expect(
          screen.getByRole("button", { name: /tagSelector\.collapseAll/i }),
        ).toBeInTheDocument();
      });
    });

    it("should collapse all sections when collapse all clicked", async () => {
      // Arrange
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      vi.mocked(CoreAPI.mediaTags).mockResolvedValue({
        tags: createMockTags(),
      });

      render(<TagSelector {...defaultProps} />);

      await waitFor(() => {
        expect(
          screen.getByRole("button", { name: /tagSelector\.expandAll/i }),
        ).toBeInTheDocument();
      });

      // Expand all first
      await user.click(
        screen.getByRole("button", { name: /tagSelector\.expandAll/i }),
      );

      await waitFor(() => {
        expect(
          screen.getByRole("button", { name: /tagSelector\.collapseAll/i }),
        ).toBeInTheDocument();
      });

      // Act - collapse all
      await user.click(
        screen.getByRole("button", { name: /tagSelector\.collapseAll/i }),
      );

      // Assert - button should show expand all again
      await waitFor(() => {
        expect(
          screen.getByRole("button", { name: /tagSelector\.expandAll/i }),
        ).toBeInTheDocument();
      });
    });
  });
});

describe("TagSelectorTrigger", () => {
  const defaultProps = {
    selectedTags: [] as string[],
    onClick: vi.fn(),
  };

  beforeEach(() => {
    useStatusStore.setState({
      ...useStatusStore.getState(),
      gamesIndex: {
        exists: true,
        indexing: false,
        totalSteps: 100,
        currentStep: 100,
        currentStepDisplay: "",
        totalFiles: 100,
      },
    });
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("should display placeholder when no tags selected", () => {
    // Act
    render(
      <TagSelectorTrigger {...defaultProps} placeholder="Select tags..." />,
    );

    // Assert
    expect(screen.getByText("Select tags...")).toBeInTheDocument();
  });

  it("should display tag names when 1-3 tags selected", () => {
    // Act
    render(
      <TagSelectorTrigger
        {...defaultProps}
        selectedTags={["genre:Action", "year:1990"]}
      />,
    );

    // Assert
    expect(screen.getByText("genre:Action, year:1990")).toBeInTheDocument();
  });

  it("should display count when more than 3 tags selected", () => {
    // Act
    render(
      <TagSelectorTrigger
        {...defaultProps}
        selectedTags={[
          "genre:Action",
          "genre:RPG",
          "year:1990",
          "publisher:Nintendo",
        ]}
      />,
    );

    // Assert
    expect(
      screen.getByText(/tagSelector\.multipleSelected/i),
    ).toBeInTheDocument();
  });

  it("should stay enabled during indexing", async () => {
    // Arrange
    const onClick = vi.fn();
    useStatusStore.setState({
      gamesIndex: {
        exists: true,
        indexing: true,
        totalSteps: 100,
        currentStep: 50,
        currentStepDisplay: "Scanning...",
        totalFiles: 100,
      },
    });

    // Act
    render(<TagSelectorTrigger {...defaultProps} onClick={onClick} />);

    // Assert
    const button = screen.getByRole("button");
    expect(button).toBeEnabled();
    await userEvent.click(button);
    expect(onClick).toHaveBeenCalled();
  });

  it("should use an associated visible label", () => {
    render(
      <div>
        <span id="tags-label">Tags</span>
        <TagSelectorTrigger {...defaultProps} aria-labelledby="tags-label" />
      </div>,
    );

    expect(screen.getByRole("button", { name: "Tags" })).toBeInTheDocument();
  });

  it("should call onClick when enabled", async () => {
    // Arrange
    const onClick = vi.fn();

    // Act
    render(<TagSelectorTrigger {...defaultProps} onClick={onClick} />);
    await userEvent.click(screen.getByRole("button"));

    // Assert
    expect(onClick).toHaveBeenCalled();
  });
});
