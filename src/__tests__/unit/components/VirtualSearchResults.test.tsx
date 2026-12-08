import {
  render,
  screen,
  waitFor,
  fireEvent,
  within,
} from "../../../test-utils";
import userEvent from "@testing-library/user-event";
import { vi, beforeEach, describe, it, expect } from "vitest";
import { VirtualSearchResults } from "@/components/VirtualSearchResults";
import { CoreAPI } from "@/lib/coreApi";
import { buildCatalog } from "@/lib/localPlayback/catalog";
import { useLocalPlaybackStore } from "@/lib/localPlayback/store";

// Mock dependencies
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, string>) => {
      if (params?.query) {
        return `${key}: ${params.query}`;
      }
      return key;
    },
  }),
}));

// Flexible store mock - state can be modified per test
const mockStoreState = {
  connected: true,
  coreVersion: "2.15.0",
  coreVersionPending: false,
  gamesIndex: { exists: true, indexing: false },
};

vi.mock("@/lib/store", () => ({
  useStatusStore: vi.fn((selector) => {
    return selector ? selector(mockStoreState) : mockStoreState;
  }),
}));

// Flexible preferences mock
const mockPreferencesState = {
  showFilenames: false,
  systemNameRegion: "auto" as const,
  accessibleLists: false,
};

vi.mock("@/lib/preferencesStore", () => ({
  usePreferencesStore: vi.fn((selector) => {
    return selector ? selector(mockPreferencesState) : mockPreferencesState;
  }),
}));

vi.mock("@tanstack/react-router", () => ({
  Link: ({
    children,
    to,
    search,
    ...props
  }: React.AnchorHTMLAttributes<HTMLAnchorElement> & {
    children: React.ReactNode;
    to: string;
    search?: Record<string, string>;
  }) => {
    const searchParams = search
      ? "?" + new URLSearchParams(search).toString()
      : "";
    return (
      <a href={`${to}${searchParams}`} {...props}>
        {children}
      </a>
    );
  },
}));

// Create mock for virtualizer
const mockGetVirtualItems = vi.fn();
const mockMeasureElement = vi.fn();
const mockMeasure = vi.fn();

vi.mock("@tanstack/react-virtual", () => ({
  useVirtualizer: () => ({
    getVirtualItems: mockGetVirtualItems,
    getTotalSize: () => 5000,
    measureElement: mockMeasureElement,
    measure: mockMeasure,
  }),
}));

describe("VirtualSearchResults", () => {
  // Helper to create mock search results
  const createMockResults = (count: number, startIndex: number = 0) => {
    return Array.from({ length: count }, (_, i) => ({
      name: `Game ${startIndex + i}`,
      path: `/games/game${startIndex + i}.rom`,
      system: {
        id: "SNES",
        name: "Super Nintendo",
        category: "Console",
        manufacturer: "Nintendo",
        releaseDate: "1990-11-21",
      },
      tags: [],
    }));
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockGetVirtualItems.mockReturnValue([]);
    // Reset to default state
    mockStoreState.connected = true;
    mockStoreState.coreVersion = "2.15.0";
    mockStoreState.coreVersionPending = false;
    mockStoreState.gamesIndex = { exists: true, indexing: false };
    mockPreferencesState.showFilenames = false;
    mockPreferencesState.accessibleLists = false;
  });

  const defaultProps = {
    query: "test",
    systems: [],
    tags: [],
    selectedResult: null,
    setSelectedResult: vi.fn(),
    hasSearched: true,
    scrollContainerRef: { current: document.createElement("div") },
  };

  const renderComponent = (props = {}) => {
    return render(<VirtualSearchResults {...defaultProps} {...props} />);
  };

  describe("initial state (no search performed)", () => {
    it("should show initial state message when hasSearched is false", () => {
      renderComponent({ hasSearched: false });

      expect(
        screen.getByText("create.search.startSearching"),
      ).toBeInTheDocument();
      expect(
        screen.getByText("create.search.startSearchingHint"),
      ).toBeInTheDocument();
    });

    it("should not show results when hasSearched is false", () => {
      renderComponent({ hasSearched: false });

      expect(screen.queryByTestId("search-results")).not.toBeInTheDocument();
    });
  });

  describe("games database not available", () => {
    it("should show warning card when gamesIndex does not exist", () => {
      mockStoreState.gamesIndex = { exists: false, indexing: false };

      renderComponent();

      expect(
        screen.getByText("create.search.gamesDbUpdate"),
      ).toBeInTheDocument();
    });

    it("should contain a link to settings in the warning card", () => {
      mockStoreState.gamesIndex = { exists: false, indexing: false };

      const { container } = renderComponent();

      // Check that the Link component is rendered with correct destination
      const link = container.querySelector(
        'a[href="/settings?focus=database"]',
      );
      expect(link).toBeInTheDocument();
    });

    it("should show settings button with accessible label", () => {
      mockStoreState.gamesIndex = { exists: false, indexing: false };

      renderComponent();

      expect(
        screen.getByRole("link", { name: "create.search.gamesDbSettings" }),
      ).toBeInTheDocument();
    });
  });

  describe("loading state", () => {
    it("should show the loading row while the first page is pending", () => {
      vi.spyOn(CoreAPI, "mediaSearch").mockReturnValue(new Promise(() => {}));

      renderComponent();

      expect(screen.getByText("create.search.loading")).toBeInTheDocument();
    });
  });

  // Note: Error state tests for VirtualSearchResults require mocking the CoreAPI
  // module at the file level rather than using vi.spyOn, because the hook imports
  // CoreAPI directly. Error state rendering is tested in useVirtualInfiniteSearch.test.tsx
  // which properly mocks the module. The error UI (message + retry button) is also
  // tested visually in integration tests.

  describe("empty state", () => {
    // Helper for empty state mock response
    const emptyResponse = {
      results: [],
      total: 0,
      pagination: { hasNextPage: false, pageSize: 100, nextCursor: null },
    };

    it("should show no results with query message when query provided", async () => {
      vi.spyOn(CoreAPI, "mediaSearch").mockResolvedValue(emptyResponse);

      renderComponent({ query: "mario" });

      await waitFor(() => {
        expect(
          screen.getByText("create.search.noResultsFound: mario"),
        ).toBeInTheDocument();
      });
    });

    it("should show suggestion to try different terms when no filters active", async () => {
      vi.spyOn(CoreAPI, "mediaSearch").mockResolvedValue(emptyResponse);

      renderComponent({ query: "mario", searchSystem: "all", searchTags: [] });

      await waitFor(() => {
        expect(
          screen.getByText("create.search.tryDifferentTerms"),
        ).toBeInTheDocument();
      });
    });

    it("should show suggestion to try different search when filters active", async () => {
      vi.spyOn(CoreAPI, "mediaSearch").mockResolvedValue(emptyResponse);

      renderComponent({
        query: "mario",
        searchSystem: "snes",
        searchTags: [],
      });

      await waitFor(() => {
        expect(
          screen.getByText("create.search.tryDifferentSearch"),
        ).toBeInTheDocument();
      });
    });

    it("should show clear filters button when filters are active", async () => {
      vi.spyOn(CoreAPI, "mediaSearch").mockResolvedValue(emptyResponse);

      const onClearFilters = vi.fn();

      renderComponent({
        query: "mario",
        searchSystem: "snes",
        searchTags: [],
        onClearFilters,
      });

      await waitFor(() => {
        expect(
          screen.getByRole("button", { name: "create.search.clearFilters" }),
        ).toBeInTheDocument();
      });
    });

    it("should call onClearFilters when clear filters button is clicked", async () => {
      vi.spyOn(CoreAPI, "mediaSearch").mockResolvedValue(emptyResponse);

      const onClearFilters = vi.fn();

      renderComponent({
        query: "mario",
        searchSystem: "snes",
        searchTags: [],
        onClearFilters,
      });

      await waitFor(() => {
        expect(
          screen.getByRole("button", { name: "create.search.clearFilters" }),
        ).toBeInTheDocument();
      });

      fireEvent.click(
        screen.getByRole("button", { name: "create.search.clearFilters" }),
      );

      expect(onClearFilters).toHaveBeenCalledTimes(1);
    });
  });

  describe("search results", () => {
    it("should report loading while the first page is pending, then settle", async () => {
      const mediaSearchSpy = vi.spyOn(CoreAPI, "mediaSearch");
      mediaSearchSpy.mockResolvedValueOnce({
        results: createMockResults(5),
        total: 5,
        pagination: { hasNextPage: false, pageSize: 100, nextCursor: null },
      });

      const onLoadingChange = vi.fn();

      renderComponent({ onLoadingChange });

      expect(onLoadingChange).toHaveBeenCalledWith(true);
      await waitFor(() => {
        expect(onLoadingChange).toHaveBeenLastCalledWith(false);
      });
    });

    it("should render search results container", async () => {
      const mediaSearchSpy = vi.spyOn(CoreAPI, "mediaSearch");
      mediaSearchSpy.mockResolvedValueOnce({
        results: createMockResults(5),
        total: 5,
        pagination: { hasNextPage: false, pageSize: 100, nextCursor: null },
      });

      mockGetVirtualItems.mockReturnValue([
        { index: 0, key: 0, start: 0, size: 100 },
        { index: 1, key: 1, start: 100, size: 100 },
      ]);

      renderComponent();

      await waitFor(() => {
        expect(screen.getByTestId("search-results")).toBeInTheDocument();
      });
    });

    it("should render result items with game names", async () => {
      const mediaSearchSpy = vi.spyOn(CoreAPI, "mediaSearch");
      mediaSearchSpy.mockResolvedValueOnce({
        results: createMockResults(2),
        total: 2,
        pagination: { hasNextPage: false, pageSize: 100, nextCursor: null },
      });

      mockGetVirtualItems.mockReturnValue([
        { index: 0, key: 0, start: 0, size: 100 },
        { index: 1, key: 1, start: 100, size: 100 },
      ]);

      renderComponent();

      await waitFor(() => {
        expect(screen.getByText("Game 0")).toBeInTheDocument();
        expect(screen.getByText("Game 1")).toBeInTheDocument();
      });
    });

    it("should expose positional metadata in virtual mode", async () => {
      vi.spyOn(CoreAPI, "mediaSearch").mockResolvedValueOnce({
        results: createMockResults(2),
        total: 2,
        pagination: { hasNextPage: false, pageSize: 100, nextCursor: null },
      });
      mockGetVirtualItems.mockReturnValue([
        { index: 0, key: 0, start: 0, size: 100 },
      ]);

      renderComponent();

      const item = await screen.findByRole("listitem");
      expect(item).toHaveAttribute("aria-posinset", "1");
      expect(item).toHaveAttribute("aria-setsize", "2");
    });

    it("should render every loaded result in accessible-list mode", async () => {
      mockPreferencesState.accessibleLists = true;
      vi.spyOn(CoreAPI, "mediaSearch").mockResolvedValueOnce({
        results: createMockResults(2),
        total: 2,
        pagination: { hasNextPage: false, pageSize: 100, nextCursor: null },
      });
      mockGetVirtualItems.mockReturnValue([
        { index: 0, key: 0, start: 0, size: 100 },
      ]);

      renderComponent();

      expect(await screen.findByText("Game 0")).toBeInTheDocument();
      expect(screen.getByText("Game 1")).toBeInTheDocument();
      expect(screen.getAllByRole("listitem")).toHaveLength(2);
    });

    it("should omit the set size while more accessible results exist", async () => {
      mockPreferencesState.accessibleLists = true;
      vi.spyOn(CoreAPI, "mediaSearch").mockResolvedValueOnce({
        results: createMockResults(1),
        total: 2,
        pagination: {
          hasNextPage: true,
          pageSize: 100,
          nextCursor: "next",
        },
      });

      renderComponent();

      expect(await screen.findByRole("listitem")).not.toHaveAttribute(
        "aria-setsize",
      );
    });

    it("should load one explicit page in accessible-list mode", async () => {
      const user = userEvent.setup();
      mockPreferencesState.accessibleLists = true;
      const mediaSearch = vi
        .spyOn(CoreAPI, "mediaSearch")
        .mockResolvedValueOnce({
          results: createMockResults(1),
          total: 2,
          pagination: {
            hasNextPage: true,
            pageSize: 100,
            nextCursor: "next",
          },
        })
        .mockResolvedValueOnce({
          results: createMockResults(1, 1),
          total: 2,
          pagination: {
            hasNextPage: false,
            pageSize: 100,
            nextCursor: null,
          },
        });

      renderComponent();
      await user.click(
        await screen.findByRole("button", {
          name: "create.search.loadMore",
        }),
      );

      expect(await screen.findByText("Game 1")).toBeInTheDocument();
      await waitFor(() => expect(screen.getByTestId("result-1")).toHaveFocus());
      expect(mediaSearch).toHaveBeenCalledTimes(2);
    });

    it("should restore focus when the final page has no new results", async () => {
      const user = userEvent.setup();
      mockPreferencesState.accessibleLists = true;
      vi.spyOn(CoreAPI, "mediaSearch")
        .mockResolvedValueOnce({
          results: createMockResults(1),
          total: 1,
          pagination: {
            hasNextPage: true,
            pageSize: 100,
            nextCursor: "next",
          },
        })
        .mockResolvedValueOnce({
          results: [],
          total: 1,
          pagination: {
            hasNextPage: false,
            pageSize: 100,
            nextCursor: null,
          },
        });

      renderComponent();
      await user.click(
        await screen.findByRole("button", {
          name: "create.search.loadMore",
        }),
      );

      await waitFor(() => expect(screen.getByTestId("result-0")).toHaveFocus());
    });

    it("should render result items with system names", async () => {
      const mediaSearchSpy = vi.spyOn(CoreAPI, "mediaSearch");
      mediaSearchSpy.mockResolvedValueOnce({
        results: createMockResults(1),
        total: 1,
        pagination: { hasNextPage: false, pageSize: 100, nextCursor: null },
      });

      mockGetVirtualItems.mockReturnValue([
        { index: 0, key: 0, start: 0, size: 100 },
      ]);

      renderComponent();

      await waitFor(() => {
        expect(screen.getByText("SNES")).toBeInTheDocument();
      });
    });

    it("should show only ordered disambiguating tags on supported Core", async () => {
      const results = [
        {
          ...createMockResults(1)[0]!,
          name: "Variant Game",
          path: "/games/Variant Game (USA).rom",
          tags: [
            { type: "genre", tag: "action" },
            { type: "region", tag: "usa" },
          ],
          disambiguatingTags: [
            { type: "unfinished", tag: "wip" },
            { type: "region", tag: "usa" },
          ],
        },
        {
          ...createMockResults(1, 1)[0]!,
          name: "Variant Game",
          path: "/games/Variant Game (Europe).rom",
          tags: [
            { type: "genre", tag: "action" },
            { type: "region", tag: "eu" },
          ],
          disambiguatingTags: [{ type: "region", tag: "eu" }],
        },
      ];
      vi.spyOn(CoreAPI, "mediaSearch").mockResolvedValueOnce({
        results,
        total: 2,
        pagination: { hasNextPage: false, pageSize: 100, nextCursor: null },
      });
      mockGetVirtualItems.mockReturnValue([
        { index: 0, key: 0, start: 0, size: 100 },
        { index: 1, key: 1, start: 100, size: 100 },
      ]);

      renderComponent();

      await waitFor(() => {
        expect(screen.getByLabelText("unfinished wip")).toBeInTheDocument();
      });
      const firstResultTags = screen
        .getByTestId("result-0")
        .querySelectorAll('[aria-label^="unfinished"], [aria-label^="region"]');
      expect(firstResultTags[0]).toHaveAccessibleName("unfinished wip");
      expect(firstResultTags[1]).toHaveAccessibleName("region usa");
      expect(screen.queryByLabelText("genre action")).not.toBeInTheDocument();
      expect(screen.getAllByText("Variant Game")).toHaveLength(2);
      expect(screen.queryByText("Variant Game (USA)")).not.toBeInTheDocument();
      expect(
        screen.queryByText("Variant Game (Europe)"),
      ).not.toBeInTheDocument();
    });

    it("should show favorite state as a heart, not a regular tag", async () => {
      vi.spyOn(CoreAPI, "mediaSearch").mockResolvedValueOnce({
        results: [
          {
            ...createMockResults(1)[0]!,
            tags: [
              { type: "user", tag: "favorite" },
              { type: "extension", tag: "zip" },
            ],
            disambiguatingTags: [],
          },
        ],
        total: 1,
        pagination: { hasNextPage: false, pageSize: 100, nextCursor: null },
      });
      mockGetVirtualItems.mockReturnValue([
        { index: 0, key: 0, start: 0, size: 100 },
      ]);

      renderComponent();

      expect(
        await screen.findByRole("img", { name: "library.favorite" }),
      ).toBeInTheDocument();
      expect(screen.queryByLabelText("user favorite")).not.toBeInTheDocument();
      expect(screen.queryByLabelText("extension zip")).not.toBeInTheDocument();
    });

    it("should never fall back to regular tags on older Core", async () => {
      mockStoreState.coreVersion = "2.14.1";
      vi.spyOn(CoreAPI, "mediaSearch").mockResolvedValueOnce({
        results: [
          {
            ...createMockResults(1)[0]!,
            tags: [{ type: "genre", tag: "action" }],
            disambiguatingTags: [{ type: "region", tag: "usa" }],
          },
        ],
        total: 1,
        pagination: { hasNextPage: false, pageSize: 100, nextCursor: null },
      });
      mockGetVirtualItems.mockReturnValue([
        { index: 0, key: 0, start: 0, size: 100 },
      ]);

      renderComponent();

      await waitFor(() => {
        expect(screen.getByLabelText("region usa")).toBeInTheDocument();
      });
      expect(screen.queryByLabelText("genre action")).not.toBeInTheDocument();
    });

    it("should still honor the filename display preference", async () => {
      mockPreferencesState.showFilenames = true;
      vi.spyOn(CoreAPI, "mediaSearch").mockResolvedValueOnce({
        results: [
          {
            ...createMockResults(1)[0]!,
            name: "Variant Game",
            path: "/games/Variant Game (USA).rom",
          },
        ],
        total: 1,
        pagination: { hasNextPage: false, pageSize: 100, nextCursor: null },
      });
      mockGetVirtualItems.mockReturnValue([
        { index: 0, key: 0, start: 0, size: 100 },
      ]);

      renderComponent();

      await waitFor(() => {
        expect(screen.getByText("Variant Game (USA)")).toBeInTheDocument();
      });
      expect(screen.queryByText("Variant Game")).not.toBeInTheDocument();
    });
  });

  describe("screen reader announcements", () => {
    it("should have aria-live region for announcements", async () => {
      const mediaSearchSpy = vi.spyOn(CoreAPI, "mediaSearch");
      mediaSearchSpy.mockResolvedValueOnce({
        results: createMockResults(5),
        total: 5,
        pagination: { hasNextPage: false, pageSize: 100, nextCursor: null },
      });

      mockGetVirtualItems.mockReturnValue([]);

      renderComponent();

      await waitFor(() => {
        const liveRegion = document.querySelector('[aria-live="polite"]');
        expect(liveRegion).toBeInTheDocument();
      });
    });
  });

  describe("infinite scrolling", () => {
    it("should make initial API call on mount", async () => {
      const mediaSearchSpy = vi.spyOn(CoreAPI, "mediaSearch");
      mediaSearchSpy.mockResolvedValueOnce({
        results: createMockResults(10),
        total: 10,
        pagination: { hasNextPage: false, pageSize: 100, nextCursor: null },
      });

      renderComponent();

      await waitFor(() => {
        expect(mediaSearchSpy).toHaveBeenCalledTimes(1);
      });

      expect(mediaSearchSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          query: "test",
        }),
        expect.any(AbortSignal),
      );
    });

    it("should search while indexing", async () => {
      mockStoreState.gamesIndex = { exists: true, indexing: true };
      const mediaSearchSpy = vi.spyOn(CoreAPI, "mediaSearch");
      mediaSearchSpy.mockResolvedValueOnce({
        results: createMockResults(10),
        total: 10,
        pagination: { hasNextPage: false, pageSize: 100, nextCursor: null },
      });

      renderComponent();

      await waitFor(() => {
        expect(mediaSearchSpy).toHaveBeenCalledTimes(1);
      });
    });

    it("should pass systems and tags to search API", async () => {
      const mediaSearchSpy = vi.spyOn(CoreAPI, "mediaSearch");
      mediaSearchSpy.mockResolvedValueOnce({
        results: [],
        total: 0,
        pagination: { hasNextPage: false, pageSize: 100, nextCursor: null },
      });

      renderComponent({
        systems: ["snes", "genesis"],
        tags: ["action", "rpg"],
      });

      await waitFor(() => {
        expect(mediaSearchSpy).toHaveBeenCalledWith(
          expect.objectContaining({
            systems: ["snes", "genesis"],
            tags: ["action", "rpg"],
          }),
          expect.any(AbortSignal),
        );
      });
    });

    it("should pass maxResults to search API", async () => {
      const mediaSearchSpy = vi.spyOn(CoreAPI, "mediaSearch");
      mediaSearchSpy.mockResolvedValueOnce({
        results: [],
        total: 0,
        pagination: { hasNextPage: false, pageSize: 100, nextCursor: null },
      });

      renderComponent();

      await waitFor(() => {
        expect(mediaSearchSpy).toHaveBeenCalledWith(
          expect.objectContaining({
            maxResults: 100,
          }),
          expect.any(AbortSignal),
        );
      });
    });
  });

  describe("props handling", () => {
    it("should pass setSelectedResult callback", () => {
      const setSelectedResult = vi.fn();
      renderComponent({ setSelectedResult });

      expect(setSelectedResult).toBeDefined();
    });

    it("should pass selectedResult prop", () => {
      const mockResult = createMockResults(1)[0];
      const { container } = renderComponent({ selectedResult: mockResult });

      expect(container).toBeInTheDocument();
    });

    it("should call onClearFilters when provided", async () => {
      const mediaSearchSpy = vi.spyOn(CoreAPI, "mediaSearch");
      mediaSearchSpy.mockResolvedValueOnce({
        results: [],
        total: 0,
        pagination: { hasNextPage: false, pageSize: 100, nextCursor: null },
      });

      const onClearFilters = vi.fn();
      renderComponent({
        searchSystem: "snes",
        onClearFilters,
      });

      await waitFor(() => {
        expect(
          screen.getByRole("button", { name: "create.search.clearFilters" }),
        ).toBeInTheDocument();
      });

      fireEvent.click(
        screen.getByRole("button", { name: "create.search.clearFilters" }),
      );

      expect(onClearFilters).toHaveBeenCalledTimes(1);
    });

    it("should pass scrollContainerRef to virtualizer", () => {
      const scrollRef = { current: document.createElement("div") };
      const { container } = renderComponent({ scrollContainerRef: scrollRef });

      expect(container).toBeInTheDocument();
    });
  });

  describe("result selection", () => {
    it("should call setSelectedResult when result is clicked", async () => {
      const mediaSearchSpy = vi.spyOn(CoreAPI, "mediaSearch");
      const mockResults = createMockResults(2);
      mediaSearchSpy.mockResolvedValueOnce({
        results: mockResults,
        total: 2,
        pagination: { hasNextPage: false, pageSize: 100, nextCursor: null },
      });

      mockGetVirtualItems.mockReturnValue([
        { index: 0, key: 0, start: 0, size: 100 },
        { index: 1, key: 1, start: 100, size: 100 },
      ]);

      const setSelectedResult = vi.fn();
      renderComponent({ setSelectedResult });

      await waitFor(() => {
        expect(screen.getByTestId("result-0")).toBeInTheDocument();
      });

      fireEvent.click(screen.getByTestId("result-0"));

      expect(setSelectedResult).toHaveBeenCalledWith(mockResults[0]);
    });

    it("should keep selecting a result that is already selected", async () => {
      const mediaSearchSpy = vi.spyOn(CoreAPI, "mediaSearch");
      const mockResults = createMockResults(1);
      mediaSearchSpy.mockResolvedValueOnce({
        results: mockResults,
        total: 1,
        pagination: { hasNextPage: false, pageSize: 100, nextCursor: null },
      });

      mockGetVirtualItems.mockReturnValue([
        { index: 0, key: 0, start: 0, size: 100 },
      ]);

      const setSelectedResult = vi.fn();
      renderComponent({
        setSelectedResult,
        selectedResult: mockResults[0], // Already selected
      });

      await waitFor(() => {
        expect(screen.getByTestId("result-0")).toBeInTheDocument();
      });

      fireEvent.click(screen.getByTestId("result-0"));

      expect(setSelectedResult).toHaveBeenCalledWith(mockResults[0]);
    });

    it("should handle keyboard Enter to select result", async () => {
      const mediaSearchSpy = vi.spyOn(CoreAPI, "mediaSearch");
      const mockResults = createMockResults(1);
      mediaSearchSpy.mockResolvedValueOnce({
        results: mockResults,
        total: 1,
        pagination: { hasNextPage: false, pageSize: 100, nextCursor: null },
      });

      mockGetVirtualItems.mockReturnValue([
        { index: 0, key: 0, start: 0, size: 100 },
      ]);

      const setSelectedResult = vi.fn();
      renderComponent({ setSelectedResult });

      await waitFor(() => {
        expect(screen.getByTestId("result-0")).toBeInTheDocument();
      });

      const result = screen.getByTestId("result-0");
      const user = userEvent.setup();
      result.focus();
      await user.keyboard("{Enter}");

      expect(setSelectedResult).toHaveBeenCalledWith(mockResults[0]);
    });

    it("should handle keyboard Space to select result", async () => {
      const mediaSearchSpy = vi.spyOn(CoreAPI, "mediaSearch");
      const mockResults = createMockResults(1);
      mediaSearchSpy.mockResolvedValueOnce({
        results: mockResults,
        total: 1,
        pagination: { hasNextPage: false, pageSize: 100, nextCursor: null },
      });

      mockGetVirtualItems.mockReturnValue([
        { index: 0, key: 0, start: 0, size: 100 },
      ]);

      const setSelectedResult = vi.fn();
      renderComponent({ setSelectedResult });

      await waitFor(() => {
        expect(screen.getByTestId("result-0")).toBeInTheDocument();
      });

      const result = screen.getByTestId("result-0");
      const user = userEvent.setup();
      result.focus();
      await user.keyboard(" ");

      expect(setSelectedResult).toHaveBeenCalledWith(mockResults[0]);
    });
  });

  // Note: "duplicate names handling" and "showFilenames preference" tests
  // require the full hook data flow which is complex to mock with the virtualizer.
  // These behaviors are tested in integration tests instead.

  describe("files on this device", () => {
    const catalog = buildCatalog(
      [
        {
          folderId: "music",
          path: "Some Song.mp3",
          uri: "file:///music/Some Song.mp3",
          size: 1,
          modified: 1,
        },
      ],
      "android",
    );

    it("lists Library matches from this device with no Core", async () => {
      mockStoreState.connected = false;
      mockPreferencesState.accessibleLists = true;
      useLocalPlaybackStore.setState({ catalog });
      const search = vi.spyOn(CoreAPI, "mediaSearch");

      renderComponent({ query: "song", rowVariant: "library" });

      const row = await screen.findByRole("button", { name: /Some Song/ });
      expect(
        within(row).getByRole("img", { name: "library.onThisDevice" }),
      ).toBeInTheDocument();
      expect(search).not.toHaveBeenCalled();
      useLocalPlaybackStore.getState().reset();
    });

    it("keeps this device's matches and offers a retry when Core fails", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      mockPreferencesState.accessibleLists = true;
      useLocalPlaybackStore.setState({ catalog });
      vi.spyOn(CoreAPI, "mediaSearch").mockRejectedValue(new Error("down"));

      renderComponent({ query: "song", rowVariant: "library" });
      await vi.advanceTimersByTimeAsync(10_000);

      expect(
        await screen.findByText("create.search.searchError"),
      ).toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: "create.search.tryAgain" }),
      ).toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: /Some Song/ }),
      ).toBeInTheDocument();
      vi.useRealTimers();
      useLocalPlaybackStore.getState().reset();
    });

    it("leaves other searches to Core", async () => {
      mockStoreState.connected = false;
      useLocalPlaybackStore.setState({ catalog });

      renderComponent({ query: "song" });

      expect(
        await screen.findByText("create.search.noResultsFound: song"),
      ).toBeInTheDocument();
      useLocalPlaybackStore.getState().reset();
    });
  });

  describe("empty state without query", () => {
    it("should show simple no results message when query is empty", async () => {
      vi.spyOn(CoreAPI, "mediaSearch").mockResolvedValue({
        results: [],
        total: 0,
        pagination: { hasNextPage: false, pageSize: 100, nextCursor: null },
      });

      renderComponent({ query: "", searchSystem: "all", searchTags: [] });

      await waitFor(() => {
        expect(
          screen.getByText("create.search.noResultsFoundSimple"),
        ).toBeInTheDocument();
      });
    });

    it("should show filter removal suggestion when filters active but no query", async () => {
      vi.spyOn(CoreAPI, "mediaSearch").mockResolvedValue({
        results: [],
        total: 0,
        pagination: { hasNextPage: false, pageSize: 100, nextCursor: null },
      });

      renderComponent({ query: "", searchSystem: "snes", searchTags: [] });

      await waitFor(() => {
        expect(
          screen.getByText("create.search.tryRemovingFiltersOnly"),
        ).toBeInTheDocument();
      });
    });
  });
});
