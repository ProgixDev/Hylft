import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import NetInfo from "@react-native-community/netinfo";
import { Image } from "expo-image";
import {
  exerciseGifSource,
  prefetchExerciseGifs,
  resetPrefetchedGifs,
  routineGifUrls,
} from "../exerciseMedia";
import { reportOffline, reportOnline } from "../network";

jest.mock("@react-native-community/netinfo", () => ({
  __esModule: true,
  default: {
    addEventListener: jest.fn(() => jest.fn()),
    fetch: jest.fn(),
  },
}));
jest.mock("expo-image", () => ({ Image: { prefetch: jest.fn() } }));

const prefetch = Image.prefetch as jest.MockedFunction<typeof Image.prefetch>;
const netInfoFetch = NetInfo.fetch as jest.MockedFunction<typeof NetInfo.fetch>;
const url = (n: number) => `https://static.exercisedb.dev/media/${n}.gif`;
const onNetwork = (type: string) =>
  netInfoFetch.mockResolvedValue({ type } as Awaited<ReturnType<typeof NetInfo.fetch>>);

beforeEach(() => {
  resetPrefetchedGifs();
  jest.clearAllMocks();
  prefetch.mockResolvedValue(true);
  onNetwork("wifi");
  reportOnline();
});

afterEach(() => reportOnline());

describe("exerciseGifSource", () => {
  it("always sends the user agent the image host requires", () => {
    expect(exerciseGifSource(url(1))).toEqual({
      uri: url(1),
      headers: { "User-Agent": "Mozilla/5.0" },
    });
  });
});

describe("prefetchExerciseGifs", () => {
  it("stores GIFs in the disk cache, with the same headers as the display", async () => {
    await prefetchExerciseGifs([url(1), url(2)]);
    expect(prefetch).toHaveBeenCalledWith([url(1), url(2)], {
      cachePolicy: "disk",
      headers: { "User-Agent": "Mozilla/5.0" },
    });
  });

  it("ignores empty values and duplicates, and asks for each GIF once per session", async () => {
    await prefetchExerciseGifs([url(1), null, undefined, "", url(1)]);
    await prefetchExerciseGifs([url(1), url(2)]);
    expect(prefetch).toHaveBeenCalledTimes(2);
    expect(prefetch.mock.calls[0][0]).toEqual([url(1)]);
    expect(prefetch.mock.calls[1][0]).toEqual([url(2)]);
  });

  it("works in small batches", async () => {
    await prefetchExerciseGifs(Array.from({ length: 14 }, (_, n) => url(n)));
    expect(prefetch.mock.calls.map((c) => (c[0] as string[]).length)).toEqual([6, 6, 2]);
  });

  it("does nothing while offline", async () => {
    reportOffline();
    await prefetchExerciseGifs([url(1)]);
    expect(prefetch).not.toHaveBeenCalled();
  });

  it("skips Wi-Fi-only sets on mobile data, and tries again later on Wi-Fi", async () => {
    onNetwork("cellular");
    await prefetchExerciseGifs([url(1)], { wifiOnly: true });
    expect(prefetch).not.toHaveBeenCalled();

    onNetwork("wifi");
    await prefetchExerciseGifs([url(1)], { wifiOnly: true });
    expect(prefetch).toHaveBeenCalledTimes(1);
  });

  it("downloads on mobile data when the set is not Wi-Fi-only", async () => {
    onNetwork("cellular");
    await prefetchExerciseGifs([url(1)]);
    expect(prefetch).toHaveBeenCalledTimes(1);
  });

  it("retries a failed batch later, and never throws", async () => {
    prefetch.mockResolvedValueOnce(false);
    await prefetchExerciseGifs([url(1)]);
    await prefetchExerciseGifs([url(1)]);
    expect(prefetch).toHaveBeenCalledTimes(2);

    prefetch.mockRejectedValueOnce(new Error("native failure"));
    await expect(prefetchExerciseGifs([url(9)])).resolves.toBeUndefined();
  });
});

describe("routineGifUrls", () => {
  it("reads both field spellings and drops exercises without a GIF", () => {
    expect(
      routineGifUrls([{ gifUrl: url(1) }, { gif_url: url(2) }, {}, { gifUrl: null }]),
    ).toEqual([url(1), url(2)]);
    expect(routineGifUrls(null)).toEqual([]);
  });
});
