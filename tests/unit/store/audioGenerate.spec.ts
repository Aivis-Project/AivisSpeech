import { describe, expect, test, vi } from "vitest";

vi.mock("@/composables/useAnalytics", () => ({
  useAnalytics: () => ({
    trackEvent: vi.fn(),
  }),
}));

import { store } from "@/store";
import { generateUniqueIdAndQuery } from "@/store/audioGenerate";
import { AudioItem, SettingStoreState } from "@/store/type";
import { cloneWithUnwrapProxy } from "@/helpers/cloneWithUnwrapProxy";
import { EngineId, SpeakerId, StyleId } from "@/type/preload";

const engineId = EngineId("engine-id");

function createState({
  enableMemoNotation,
  enableRubyNotation,
}: {
  enableMemoNotation: boolean;
  enableRubyNotation: boolean;
}): SettingStoreState {
  const state = cloneWithUnwrapProxy(store.state);
  return {
    ...state,
    enableMemoNotation,
    enableRubyNotation,
    engineSettings: {
      ...state.engineSettings,
      [engineId]: { useGpu: false, outputSamplingRate: "engineDefault" },
    },
  };
}

function createAudioItem(text: string): AudioItem {
  return {
    text,
    voice: {
      engineId,
      speakerId: SpeakerId("speaker-id"),
      styleId: StyleId(0),
    },
    query: {
      accentPhrases: [],
      intonationScale: 1,
      tempoDynamicsScale: 1,
      speedScale: 1,
      pitchScale: 0,
      volumeScale: 1,
      pauseLengthScale: 1,
      prePhonemeLength: 0.1,
      postPhonemeLength: 0.1,
      outputSamplingRate: 44100,
      outputStereo: false,
    },
  };
}

describe("generateUniqueIdAndQuery", () => {
  test("メモ記法が有効なとき、AudioQuery.kana にはメモを除いたテキストを指定する", async () => {
    const [, audioQuery] = await generateUniqueIdAndQuery(
      createState({ enableMemoNotation: true, enableRubyNotation: false }),
      createAudioItem("子供[child]と地球[_チキュウ']"),
    );
    expect(audioQuery?.kana).toBe("子供と地球");
  });

  test("ルビ記法が有効なとき、AudioQuery.kana にはルビの読みに置き換えたテキストを指定する", async () => {
    const [, audioQuery] = await generateUniqueIdAndQuery(
      createState({ enableMemoNotation: false, enableRubyNotation: true }),
      createAudioItem("{明日|あした}は晴れ"),
    );
    expect(audioQuery?.kana).toBe("あしたは晴れ");
  });

  test("メモ記法が無効なとき、AudioQuery.kana には角括弧を含むテキストをそのまま指定する", async () => {
    const [, audioQuery] = await generateUniqueIdAndQuery(
      createState({ enableMemoNotation: false, enableRubyNotation: false }),
      createAudioItem("車[クルマ]"),
    );
    expect(audioQuery?.kana).toBe("車[クルマ]");
  });
});
