import { beforeAll, beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("@/composables/useAnalytics", () => ({
  useAnalytics: () => ({
    trackEvent: vi.fn(),
  }),
}));

import { createApp, h, reactive, unref } from "vue";
import { Dialog, Quasar } from "quasar";
import { store } from "@/store";
import { audioStore } from "@/store/audio";
import { commandHistory } from "@/store/command";
import type {
  AudioItem,
  EditorAudioQuery,
  FetchAudioResult,
  State,
} from "@/store/type";
import { cloneWithUnwrapProxy } from "@/helpers/cloneWithUnwrapProxy";
import { resetMockMode, uuid4 } from "@/helpers/random";
import {
  AudioKey,
  EngineId,
  EngineInfo,
  PresetKey,
  SpeakerId,
  StyleId,
} from "@/type/preload";
import { useElectronMenuBarData } from "@/backend/electron/renderer/menuBarData";

const initialState = cloneWithUnwrapProxy(store.state);

// ストアのアクションが表示するダイアログを実際に描画するため、Quasar の Dialog プラグインを入れたアプリを用意する
// (Dialog.create はプラグインのインストール時に代入されるので、これがないとダイアログの表示で例外になる)
beforeAll(() => {
  const el = document.createElement("div");
  document.body.appendChild(el);
  createApp({ render: () => h("div") })
    .use(Quasar, { plugins: { Dialog } })
    .mount(el);
});

beforeEach(() => {
  store.replaceState(cloneWithUnwrapProxy(initialState));
  commandHistory.undoCommands.talk.splice(0);
  commandHistory.redoCommands.talk.splice(0);
  resetMockMode();
});

/**
 * 表示中のダイアログのタイトルを検証してから「閉じる」を押し、ダイアログが消えるまで待つ。
 * @param title 表示されているはずのダイアログのタイトル
 */
async function closeDialog(title: string): Promise<void> {
  await vi.waitFor(() => expect(document.body.textContent).toContain(title));
  const closeButton = [...document.body.querySelectorAll("button")].find(
    (button) => button.textContent?.includes("閉じる"),
  );
  if (closeButton == undefined) throw new Error("閉じるボタンがありません");
  closeButton.click();
  await vi.waitFor(() =>
    expect(document.body.textContent).not.toContain(title),
  );
}

describe("Sentryで見つかった状態不整合の回帰テスト", () => {
  test("空セルの voice が古い Engine を指していてもデフォルトスタイルを更新できる", () => {
    const audioKey = AudioKey(uuid4());
    const oldEngineId = EngineId("old-engine");
    const newEngineId = EngineId("new-engine");
    const speakerId = SpeakerId("speaker-id");
    const defaultStyleId = StyleId(1);

    store.replaceState({
      ...cloneWithUnwrapProxy(initialState),
      audioKeys: [audioKey],
      audioItems: {
        [audioKey]: {
          text: "",
          voice: {
            engineId: oldEngineId,
            speakerId,
            styleId: StyleId(999),
          },
        },
      },
      audioStates: {
        [audioKey]: {
          nowGenerating: false,
        },
      },
      characterInfos: {},
    });

    store.commit("SET_DEFAULT_STYLE_IDS", {
      defaultStyleIds: [
        {
          engineId: newEngineId,
          speakerUuid: speakerId,
          defaultStyleId,
        },
      ],
    });

    expect(store.state.audioItems[audioKey].voice).toEqual({
      engineId: newEngineId,
      speakerId,
      styleId: defaultStyleId,
    });
  });

  test("フォルダのない同梱の AivisSpeech Engine には「フォルダを開く」を表示しない", () => {
    // 同梱の AivisSpeech Engine は .env.production に path がないため undefined になる
    const defaultEngineInfo: EngineInfo = {
      uuid: EngineId("1b4a5014-d9fd-11ee-b97d-83c170a68ed3"),
      protocol: "http:",
      hostname: "127.0.0.1",
      defaultPort: "10101",
      pathname: "",
      name: "AivisSpeech Engine",
      executionEnabled: true,
      executionFilePath: "run.exe",
      executionArgs: [],
      type: "path",
      isDefault: true,
    };
    const vvppEngineInfo: EngineInfo = {
      ...defaultEngineInfo,
      uuid: EngineId("e7e1f4c2-0d6e-4d2a-9b0b-3c1b2f6a9d01"),
      defaultPort: "10102",
      name: "VVPP Engine",
      path: "/vvpp-engines/vvpp-engine",
      type: "vvpp",
      isDefault: false,
    };
    store.replaceState({
      ...cloneWithUnwrapProxy(initialState),
      engineIds: [defaultEngineInfo.uuid, vvppEngineInfo.uuid],
      engineInfos: {
        [defaultEngineInfo.uuid]: defaultEngineInfo,
        [vvppEngineInfo.uuid]: vvppEngineInfo,
      },
    });

    const engineMenu = unref(unref(useElectronMenuBarData(store)).engine);
    const subMenuLabels = Object.fromEntries(
      (engineMenu?.singleEngine ?? []).map((item): [string, string[]] => [
        item.type === "root" ? (item.label ?? "") : "",
        item.type === "root"
          ? item.subMenu.map((subItem) =>
            subItem.type === "button" ? (subItem.label ?? "") : "",
          )
          : [],
      ]),
    );

    expect(subMenuLabels).toEqual({
      "AivisSpeech Engine": ["再起動"],
      "VVPP Engine": ["フォルダを開く", "再起動"],
    });
  });

  test("話者一覧を読み込めていない状態でテキストを読み込むと、例外にせず案内のダイアログを表示する", async () => {
    const file = new File(["こんにちは"], "serif.txt", { type: "text/plain" });

    const result = store.dispatch("COMMAND_IMPORT_FROM_FILE", {
      type: "file",
      file,
    });
    await closeDialog("テキストを読み込めませんでした");

    await expect(result).resolves.toBeUndefined();
    expect(store.state.audioKeys).toEqual([]);
  });

  test("話者一覧を読み込めていない状態でテキストを書き出すと、例外にせず案内のダイアログを表示する", async () => {
    const result = store.dispatch("CONNECT_AND_EXPORT_TEXT", {
      filePath: "serif.txt",
    });
    await closeDialog("テキストを書き出せませんでした");

    await expect(result).resolves.toEqual({ result: "CANCELED", path: "" });
  });

  test("行数の多いテキストを読み込んでもセルを挿入できる", () => {
    const voice = {
      engineId: EngineId("engine"),
      speakerId: SpeakerId("speaker"),
      styleId: StyleId(0),
    };
    const existingAudioKeys = [AudioKey(uuid4()), AudioKey(uuid4())];
    // テキストの読み込み (COMMAND_IMPORT_FROM_FILE) と同じく、immer の下書き相当の素の state に適用する
    // (Vue のリアクティブな state に十数万件を入れるとテストが数分かかるため)
    const state = {
      ...cloneWithUnwrapProxy(initialState),
      audioKeys: existingAudioKeys,
    };
    // 関数の引数として展開すると RangeError になる件数 (Node 22 では 12 万件前後が上限)
    const audioItem = { text: "こんにちは", voice };
    const audioKeyItemPairs = Array.from({ length: 130000 }, (_, index) => ({
      audioKey: AudioKey(`00000000-0000-0000-0000-${index.toString().padStart(12, "0")}`),
      audioItem,
    }));

    audioStore.mutations.INSERT_AUDIO_ITEMS(state, {
      audioKeyItemPairs,
      prevAudioKey: existingAudioKeys[0],
    });

    expect(state.audioKeys).toHaveLength(130002);
    expect(state.audioKeys[0]).toBe(existingAudioKeys[0]);
    expect(state.audioKeys[1]).toBe(audioKeyItemPairs[0].audioKey);
    expect(state.audioKeys[130001]).toBe(existingAudioKeys[1]);
  });

  test("Engine manifest が消えているときはモーフィング候補の取得を行わない", async () => {
    const engineId = EngineId("missing-engine");

    await expect(
      store.dispatch("LOAD_MORPHABLE_TARGETS", {
        engineId,
        baseStyleId: StyleId(1),
      }),
    ).resolves.toBeUndefined();
  });

  test("エンジン未起動で query が未生成でもプリセット付き音声アイテム生成が例外にならない", async () => {
    const engineId = EngineId("not-ready-engine");
    const speakerId = SpeakerId("speaker-id");
    const styleId = StyleId(1);
    const presetKey = PresetKey("preset-1");

    store.replaceState({
      ...cloneWithUnwrapProxy(initialState),
      engineIds: [engineId],
      engineStates: { [engineId]: "STARTING" },
      characterInfos: {
        [engineId]: [
          {
            portraitPath: "",
            metas: {
              speakerName: "テスト話者",
              speakerUuid: speakerId,
              styles: [
                {
                  styleName: "ノーマル",
                  styleId,
                  engineId,
                  iconPath: "",
                  portraitPath: "",
                  voiceSamplePaths: [],
                  styleType: "talk",
                },
              ],
              policy: "",
            },
          },
        ],
      },
      defaultStyleIds: [
        {
          engineId,
          speakerUuid: speakerId,
          defaultStyleId: styleId,
        },
      ],
      presetItems: {
        [presetKey]: {
          name: "テストプリセット",
          speedScale: 1.2,
          pitchScale: 0,
          intonationScale: 1,
          tempoDynamicsScale: 1,
          volumeScale: 1,
          prePhonemeLength: 0.1,
          postPhonemeLength: 0.1,
          pauseLengthScale: 1,
        },
      },
      presetKeys: [presetKey],
      defaultPresetKeys: {
        [`${engineId}:${speakerId}:${styleId}`]: presetKey,
      },
    });

    const generated = await store.dispatch("GENERATE_AUDIO_ITEM", {
      text: "テスト",
      voice: { engineId, speakerId, styleId },
    });

    expect(generated.query).toBeUndefined();
    expect(generated.presetKey).toBe(presetKey);
  });

  test("削除済みの audioKey に対する SET_AUDIO_QUERY と GET_AUDIO_PLAY_OFFSETS が例外にならない", async () => {
    const deletedAudioKey = AudioKey(uuid4());
    const dummyQuery = {
      accentPhrases: [],
      speedScale: 1,
      pitchScale: 0,
      intonationScale: 1,
      tempoDynamicsScale: 1,
      volumeScale: 1,
      prePhonemeLength: 0.1,
      postPhonemeLength: 0.1,
      pauseLength: null,
      pauseLengthScale: 1,
      outputSamplingRate: 44100,
      outputStereo: false,
      kana: "",
    };

    expect(() =>
      store.commit("SET_AUDIO_QUERY", {
        audioKey: deletedAudioKey,
        audioQuery: dummyQuery,
      }),
    ).not.toThrow();

    const offsets = await store.dispatch("GET_AUDIO_PLAY_OFFSETS", {
      audioKey: deletedAudioKey,
    });
    expect(offsets).toEqual([]);
  });

  test("話者情報が欠損した音声アイテムでも DEFAULT_AUDIO_FILE_NAME が例外にならずファイル名を返す", () => {
    const audioKey = AudioKey(uuid4());

    store.replaceState({
      ...cloneWithUnwrapProxy(initialState),
      audioKeys: [audioKey],
      audioItems: {
        [audioKey]: {
          text: "こんにちは",
          voice: {
            engineId: EngineId("missing-engine"),
            speakerId: SpeakerId("missing-speaker"),
            styleId: StyleId(999),
          },
        },
      },
      characterInfos: {},
    });

    const fileName = store.getters.DEFAULT_AUDIO_FILE_NAME(audioKey);
    expect(fileName).toContain("不明な話者");
    expect(fileName.endsWith(".wav")).toBe(true);
  });

  test("削除済みの audioKey に対する SET_AUDIO_NOW_GENERATING が例外にならない", () => {
    const deletedAudioKey = AudioKey(uuid4());

    expect(() =>
      store.commit("SET_AUDIO_NOW_GENERATING", {
        audioKey: deletedAudioKey,
        nowGenerating: false,
      }),
    ).not.toThrow();
  });

  test("FETCH_AUDIO の待機中にセルが削除された場合はプロパティ参照の TypeError ではなく AudioItem not found になる", async () => {
    vi.useFakeTimers();
    try {
      const audioKey = AudioKey(uuid4());
      const state: State = {
        ...cloneWithUnwrapProxy(initialState),
        audioKeys: [audioKey],
        audioItems: {
          [audioKey]: {
            text: "",
            voice: {
              engineId: EngineId("engine-1"),
              speakerId: SpeakerId("speaker-1"),
              styleId: StyleId(0),
            },
          },
        },
      };
      const dispatch = vi.fn();
      const commit = vi.fn();
      const fetchAudioAction = audioStore.actions.FETCH_AUDIO as unknown as (
        context: unknown,
        payload: { audioKey: AudioKey; cacheOnly?: boolean },
      ) => Promise<FetchAudioResult>;
      const context = {
        state,
        getters: { IS_ENGINE_READY: vi.fn(() => true) },
        dispatch,
        commit,
      };

      const promise = fetchAudioAction(context, { audioKey });
      // 0.2 秒待機中にセルが削除された状況を再現する
      delete state.audioItems[audioKey];
      await Promise.all([
        expect(promise).rejects.toThrow(
          `AudioItem not found for key: ${audioKey}`,
        ),
        vi.advanceTimersByTimeAsync(200),
      ]);
      expect(dispatch).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  test("AudioQuery が未生成のセルでもエンジン起動済みなら FETCH_AUDIO がクエリ補完とプリセット適用を行う", async () => {
    vi.useFakeTimers();
    try {
      const audioKey = AudioKey(uuid4());
      const engineId = EngineId("engine-1");
      const speakerId = SpeakerId("speaker-1");
      const styleId = StyleId(1);
      const presetKey = PresetKey("preset-1");
      const fetchedQuery: EditorAudioQuery = {
        accentPhrases: [],
        speedScale: 1,
        pitchScale: 0,
        intonationScale: 1,
        tempoDynamicsScale: 1,
        volumeScale: 1,
        prePhonemeLength: 0.1,
        postPhonemeLength: 0.1,
        pauseLength: null,
        pauseLengthScale: 1,
        outputSamplingRate: 44100,
        outputStereo: false,
        kana: "テスト",
      };
      const fetchAudioResult: FetchAudioResult = {
        audioQuery: fetchedQuery,
        blob: new Blob(),
      };
      const state: State = {
        ...cloneWithUnwrapProxy(initialState),
        enablePreset: true,
        audioKeys: [audioKey],
        audioItems: {
          [audioKey]: {
            text: "テスト",
            voice: { engineId, speakerId, styleId },
            presetKey,
          },
        },
        presetItems: {
          [presetKey]: {
            name: "高速プリセット",
            speedScale: 1.5,
            pitchScale: 0.1,
            intonationScale: 1.2,
            tempoDynamicsScale: 1.1,
            volumeScale: 0.9,
            prePhonemeLength: 0.2,
            postPhonemeLength: 0.3,
            pauseLengthScale: 1.3,
            morphingInfo: {
              rate: 0.5,
              targetEngineId: engineId,
              targetSpeakerId: speakerId,
              targetStyleId: StyleId(2),
            },
          },
        },
      };
      const commit = vi.fn((type: string, payload: unknown) => {
        if (type === "SET_AUDIO_QUERY") {
          const { audioKey: targetKey, audioQuery } = payload as {
            audioKey: AudioKey;
            audioQuery: EditorAudioQuery;
          };
          state.audioItems[targetKey].query = audioQuery;
        } else if (type === "SET_MORPHING_INFO") {
          const { audioKey: targetKey, morphingInfo } = payload as {
            audioKey: AudioKey;
            morphingInfo: AudioItem["morphingInfo"];
          };
          state.audioItems[targetKey].morphingInfo = morphingInfo;
        }
      });
      let dispatchedAudioItemPayload:
        | { audioItem: AudioItem; audioKey?: AudioKey }
        | undefined;
      const dispatch = vi.fn(async (type: string, payload?: unknown) => {
        if (type === "FETCH_AUDIO_QUERY") {
          return { ...fetchedQuery };
        }
        if (type === "FETCH_AUDIO_FROM_AUDIO_ITEM") {
          dispatchedAudioItemPayload = payload as {
            audioItem: AudioItem;
            audioKey?: AudioKey;
          };
          return fetchAudioResult;
        }
        throw new Error(`Unexpected action: ${type}`);
      });
      const fetchAudioAction = audioStore.actions.FETCH_AUDIO as unknown as (
        context: unknown,
        payload: { audioKey: AudioKey; cacheOnly?: boolean },
      ) => Promise<FetchAudioResult>;
      const context = {
        state,
        getters: { IS_ENGINE_READY: vi.fn(() => true) },
        commit,
        dispatch,
      };

      const promise = fetchAudioAction(context, { audioKey });
      await vi.advanceTimersByTimeAsync(200);
      await expect(promise).resolves.toBe(fetchAudioResult);

      expect(dispatch).toHaveBeenCalledWith("FETCH_AUDIO_QUERY", {
        text: "テスト",
        engineId,
        styleId,
      });
      expect(commit).toHaveBeenCalledWith(
        "SET_AUDIO_QUERY",
        expect.objectContaining({ audioKey }),
      );
      expect(commit).toHaveBeenCalledWith(
        "SET_MORPHING_INFO",
        expect.objectContaining({ audioKey }),
      );
      expect(state.audioItems[audioKey].query?.speedScale).toBe(1.5);
      expect(state.audioItems[audioKey].morphingInfo?.rate).toBe(0.5);
      expect(dispatchedAudioItemPayload?.audioKey).toBe(audioKey);
      expect(dispatchedAudioItemPayload?.audioItem.query?.speedScale).toBe(1.5);
      expect(dispatchedAudioItemPayload?.audioItem.morphingInfo?.rate).toBe(0.5);
    } finally {
      vi.useRealTimers();
    }
  });

  test("プリセット機能が無効のときは presetKey が残っている未生成セルへプリセット値を適用しない", async () => {
    vi.useFakeTimers();
    try {
      const audioKey = AudioKey(uuid4());
      const engineId = EngineId("engine-1");
      const speakerId = SpeakerId("speaker-1");
      const styleId = StyleId(1);
      const presetKey = PresetKey("preset-1");
      const fetchedQuery: EditorAudioQuery = {
        accentPhrases: [],
        speedScale: 1,
        pitchScale: 0,
        intonationScale: 1,
        tempoDynamicsScale: 1,
        volumeScale: 1,
        prePhonemeLength: 0.1,
        postPhonemeLength: 0.1,
        pauseLength: null,
        pauseLengthScale: 1,
        outputSamplingRate: 44100,
        outputStereo: false,
        kana: "テスト",
      };
      const fetchAudioResult: FetchAudioResult = {
        audioQuery: fetchedQuery,
        blob: new Blob(),
      };
      const state: State = {
        ...cloneWithUnwrapProxy(initialState),
        enablePreset: false,
        audioKeys: [audioKey],
        audioItems: {
          [audioKey]: {
            text: "テスト",
            voice: { engineId, speakerId, styleId },
            presetKey,
          },
        },
        presetItems: {
          [presetKey]: {
            name: "高速プリセット",
            speedScale: 1.5,
            pitchScale: 0.1,
            intonationScale: 1.2,
            tempoDynamicsScale: 1.1,
            volumeScale: 0.9,
            prePhonemeLength: 0.2,
            postPhonemeLength: 0.3,
            pauseLengthScale: 1.3,
          },
        },
      };
      const commit = vi.fn();
      let dispatchedAudioItemPayload:
        | { audioItem: AudioItem; audioKey?: AudioKey }
        | undefined;
      const dispatch = vi.fn(async (type: string, payload?: unknown) => {
        if (type === "FETCH_AUDIO_QUERY") {
          return { ...fetchedQuery };
        }
        if (type === "FETCH_AUDIO_FROM_AUDIO_ITEM") {
          dispatchedAudioItemPayload = payload as {
            audioItem: AudioItem;
            audioKey?: AudioKey;
          };
          return fetchAudioResult;
        }
        throw new Error(`Unexpected action: ${type}`);
      });
      const fetchAudioAction = audioStore.actions.FETCH_AUDIO as unknown as (
        context: unknown,
        payload: { audioKey: AudioKey; cacheOnly?: boolean },
      ) => Promise<FetchAudioResult>;

      const promise = fetchAudioAction(
        {
          state,
          getters: { IS_ENGINE_READY: vi.fn(() => true) },
          commit,
          dispatch,
        },
        { audioKey },
      );
      await vi.advanceTimersByTimeAsync(200);
      await expect(promise).resolves.toBe(fetchAudioResult);

      expect(dispatchedAudioItemPayload?.audioItem.query?.speedScale).toBe(1);
      expect(commit).not.toHaveBeenCalledWith(
        "SET_MORPHING_INFO",
        expect.anything(),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  test("text のみの Undo 履歴がある未生成セルでは FETCH_AUDIO がストアへ query を書き戻さない", async () => {
    vi.useFakeTimers();
    try {
      const audioKey = AudioKey(uuid4());
      const engineId = EngineId("engine-1");
      const speakerId = SpeakerId("speaker-1");
      const styleId = StyleId(1);
      const fetchedQuery: EditorAudioQuery = {
        accentPhrases: [],
        speedScale: 1,
        pitchScale: 0,
        intonationScale: 1,
        tempoDynamicsScale: 1,
        volumeScale: 1,
        prePhonemeLength: 0.1,
        postPhonemeLength: 0.1,
        pauseLength: null,
        pauseLengthScale: 1,
        outputSamplingRate: 44100,
        outputStereo: false,
        kana: "ヘンコウゴ",
      };
      const fetchAudioResult: FetchAudioResult = {
        audioQuery: fetchedQuery,
        blob: new Blob(),
      };
      const state: State = {
        ...cloneWithUnwrapProxy(initialState),
        audioKeys: [audioKey],
        audioItems: {
          [audioKey]: {
            text: "変更後",
            voice: { engineId, speakerId, styleId },
          },
        },
      };
      commandHistory.undoCommands.talk.push({
        id: "cmd-1" as never,
        redoPatches: [
          { op: "replace", path: ["audioItems", audioKey, "text"], value: "変更後" },
        ],
        undoPatches: [
          { op: "replace", path: ["audioItems", audioKey, "text"], value: "変更前" },
        ],
      });
      const commit = vi.fn();
      let dispatchedAudioItemPayload:
        | { audioItem: AudioItem; audioKey?: AudioKey }
        | undefined;
      const dispatch = vi.fn(async (type: string, payload?: unknown) => {
        if (type === "FETCH_AUDIO_QUERY") {
          return { ...fetchedQuery };
        }
        if (type === "FETCH_AUDIO_FROM_AUDIO_ITEM") {
          dispatchedAudioItemPayload = payload as {
            audioItem: AudioItem;
            audioKey?: AudioKey;
          };
          return fetchAudioResult;
        }
        throw new Error(`Unexpected action: ${type}`);
      });
      const fetchAudioAction = audioStore.actions.FETCH_AUDIO as unknown as (
        context: unknown,
        payload: { audioKey: AudioKey; cacheOnly?: boolean },
      ) => Promise<FetchAudioResult>;

      const promise = fetchAudioAction(
        {
          state,
          getters: { IS_ENGINE_READY: vi.fn(() => true) },
          commit,
          dispatch,
        },
        { audioKey },
      );
      await vi.advanceTimersByTimeAsync(200);
      await expect(promise).resolves.toBe(fetchAudioResult);

      expect(commit).not.toHaveBeenCalled();
      expect(dispatchedAudioItemPayload?.audioKey).toBeUndefined();
      expect(dispatchedAudioItemPayload?.audioItem.query?.kana).toBe("ヘンコウゴ");
    } finally {
      vi.useRealTimers();
    }
  });

  test("text のみの Redo 履歴がある未生成セルでも FETCH_AUDIO がストアへ query を書き戻さない", async () => {
    vi.useFakeTimers();
    try {
      const audioKey = AudioKey(uuid4());
      const engineId = EngineId("engine-1");
      const speakerId = SpeakerId("speaker-1");
      const styleId = StyleId(1);
      const fetchedQuery: EditorAudioQuery = {
        accentPhrases: [],
        speedScale: 1,
        pitchScale: 0,
        intonationScale: 1,
        tempoDynamicsScale: 1,
        volumeScale: 1,
        prePhonemeLength: 0.1,
        postPhonemeLength: 0.1,
        pauseLength: null,
        pauseLengthScale: 1,
        outputSamplingRate: 44100,
        outputStereo: false,
        kana: "ア",
      };
      const fetchAudioResult: FetchAudioResult = {
        audioQuery: fetchedQuery,
        blob: new Blob(),
      };
      const state: State = {
        ...cloneWithUnwrapProxy(initialState),
        audioKeys: [audioKey],
        audioItems: {
          [audioKey]: {
            text: "ア",
            voice: { engineId, speakerId, styleId },
          },
        },
      };
      commandHistory.redoCommands.talk.push({
        id: "cmd-redo-1" as never,
        redoPatches: [
          { op: "replace", path: ["audioItems", audioKey, "text"], value: "イ" },
        ],
        undoPatches: [
          { op: "replace", path: ["audioItems", audioKey, "text"], value: "ア" },
        ],
      });
      const commit = vi.fn();
      let dispatchedAudioItemPayload:
        | { audioItem: AudioItem; audioKey?: AudioKey }
        | undefined;
      const dispatch = vi.fn(async (type: string, payload?: unknown) => {
        if (type === "FETCH_AUDIO_QUERY") {
          return { ...fetchedQuery };
        }
        if (type === "FETCH_AUDIO_FROM_AUDIO_ITEM") {
          dispatchedAudioItemPayload = payload as {
            audioItem: AudioItem;
            audioKey?: AudioKey;
          };
          return fetchAudioResult;
        }
        throw new Error(`Unexpected action: ${type}`);
      });
      const fetchAudioAction = audioStore.actions.FETCH_AUDIO as unknown as (
        context: unknown,
        payload: { audioKey: AudioKey; cacheOnly?: boolean },
      ) => Promise<FetchAudioResult>;

      const promise = fetchAudioAction(
        {
          state,
          getters: { IS_ENGINE_READY: vi.fn(() => true) },
          commit,
          dispatch,
        },
        { audioKey },
      );
      await vi.advanceTimersByTimeAsync(200);
      await expect(promise).resolves.toBe(fetchAudioResult);

      expect(commit).not.toHaveBeenCalled();
      expect(dispatchedAudioItemPayload?.audioKey).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  test("FETCH_AUDIO_FROM_AUDIO_ITEM は通常編集後に kana が更新されても合成結果の AudioQuery をストアへ書き戻す", async () => {
    const audioKey = AudioKey(uuid4());
    const engineId = EngineId("default-engine");
    const speakerId = SpeakerId("speaker-1");
    const styleId = StyleId(1);
    const oldQuery: EditorAudioQuery = {
      accentPhrases: [],
      speedScale: 1,
      pitchScale: 0,
      intonationScale: 1,
      tempoDynamicsScale: 1,
      volumeScale: 1,
      prePhonemeLength: 0.1,
      postPhonemeLength: 0.1,
      pauseLength: null,
      pauseLengthScale: 1,
      outputSamplingRate: 44100,
      outputStereo: false,
      kana: "ヘンシュウマエ",
    };

    const reactiveState = reactive<State>({
      ...cloneWithUnwrapProxy(initialState),
      engineIds: [engineId],
      engineInfos: {
        [engineId]: {
          uuid: engineId,
          protocol: "http:",
          hostname: "127.0.0.1",
          defaultPort: "10101",
          pathname: "",
          name: "AivisSpeech Engine",
          executionEnabled: true,
          executionFilePath: "run.exe",
          executionArgs: [],
          type: "path",
          isDefault: true,
        },
      },
      engineSettings: {
        [engineId]: {
          useGpu: false,
          outputSamplingRate: "engineDefault",
        },
      },
      engineManifests: {
        [engineId]: {
          manifestVersion: "0.13.1",
          name: "AivisSpeech Engine",
          brandName: "AivisSpeech",
          uuid: engineId,
          url: "",
          icon: "",
          defaultSamplingRate: 44100,
          frameRate: 93.75,
          termsOfService: "",
          updateInfos: [],
          dependencyLicenses: [],
          supportedFeatures: {
            adjustMoraPitch: true,
            adjustPhonemeLength: true,
            adjustSpeedScale: true,
            adjustPitchScale: true,
            adjustIntonationScale: true,
            adjustVolumeScale: true,
            adjustPauseLength: true,
            interrogativeUpspeak: false,
            synthesisMorphing: false,
            sing: false,
            manageLibrary: false,
            returnResourceUrl: false,
            applyKatakanaEnglish: false,
          },
        },
      },
      audioKeys: [audioKey],
      audioItems: {
        [audioKey]: {
          text: "編集後のテキスト",
          voice: { engineId, speakerId, styleId },
          query: oldQuery,
        },
      },
    });

    const commit = vi.fn((type: string, payload: unknown) => {
      if (type === "SET_AUDIO_QUERY") {
        const { audioKey: targetKey, audioQuery } = payload as {
          audioKey: AudioKey;
          audioQuery: EditorAudioQuery;
        };
        reactiveState.audioItems[targetKey].query = audioQuery;
      }
    });
    const dispatch = vi.fn(async (type: string) => {
      if (type === "INSTANTIATE_ENGINE_CONNECTOR") {
        return {
          invoke: (apiName: string) => {
            if (apiName === "synthesis") {
              return async () => new Blob([new Uint8Array(44)]);
            }
            throw new Error(`Unexpected api: ${apiName}`);
          },
        };
      }
      throw new Error(`Unexpected action: ${type}`);
    });
    const fetchAudioFromAudioItemAction = audioStore.actions
      .FETCH_AUDIO_FROM_AUDIO_ITEM as unknown as (
      context: unknown,
      payload: { audioItem: AudioItem; audioKey?: AudioKey; cacheOnly?: boolean },
    ) => Promise<FetchAudioResult>;

    const clonedItem = cloneWithUnwrapProxy(reactiveState.audioItems[audioKey]);
    await fetchAudioFromAudioItemAction(
      {
        state: reactiveState,
        commit,
        dispatch,
      },
      { audioItem: clonedItem, audioKey },
    );

    expect(commit).toHaveBeenCalledWith(
      "SET_AUDIO_QUERY",
      expect.objectContaining({ audioKey }),
    );
    expect(reactiveState.audioItems[audioKey].query?.kana).toBe("編集後のテキスト");
  });

  test("FETCH_AUDIO のクエリ補完中にセルのテキストが変更された場合は古いクエリをストアへ書き戻さない", async () => {
    vi.useFakeTimers();
    try {
      const audioKey = AudioKey(uuid4());
      const engineId = EngineId("engine-1");
      const speakerId = SpeakerId("speaker-1");
      const styleId = StyleId(1);
      const fetchedQuery: EditorAudioQuery = {
        accentPhrases: [],
        speedScale: 1,
        pitchScale: 0,
        intonationScale: 1,
        tempoDynamicsScale: 1,
        volumeScale: 1,
        prePhonemeLength: 0.1,
        postPhonemeLength: 0.1,
        pauseLength: null,
        pauseLengthScale: 1,
        outputSamplingRate: 44100,
        outputStereo: false,
        kana: "テスト",
      };
      const fetchAudioResult: FetchAudioResult = {
        audioQuery: fetchedQuery,
        blob: new Blob(),
      };
      const state: State = {
        ...cloneWithUnwrapProxy(initialState),
        audioKeys: [audioKey],
        audioItems: {
          [audioKey]: {
            text: "変更前のテキスト",
            voice: { engineId, speakerId, styleId },
          },
        },
      };
      const commit = vi.fn();
      let dispatchedAudioItemPayload:
        | { audioItem: AudioItem; audioKey?: AudioKey }
        | undefined;
      const dispatch = vi.fn(async (type: string, payload?: unknown) => {
        if (type === "FETCH_AUDIO_QUERY") {
          // クエリ取得の非同期完了前にセルのテキストが書き換わった状況を再現する
          state.audioItems[audioKey].text = "変更後のテキスト";
          return { ...fetchedQuery };
        }
        if (type === "FETCH_AUDIO_FROM_AUDIO_ITEM") {
          dispatchedAudioItemPayload = payload as {
            audioItem: AudioItem;
            audioKey?: AudioKey;
          };
          return fetchAudioResult;
        }
        throw new Error(`Unexpected action: ${type}`);
      });
      const fetchAudioAction = audioStore.actions.FETCH_AUDIO as unknown as (
        context: unknown,
        payload: { audioKey: AudioKey; cacheOnly?: boolean },
      ) => Promise<FetchAudioResult>;
      const context = {
        state,
        getters: { IS_ENGINE_READY: vi.fn(() => true) },
        commit,
        dispatch,
      };

      const promise = fetchAudioAction(context, { audioKey });
      await vi.advanceTimersByTimeAsync(200);
      await expect(promise).resolves.toBe(fetchAudioResult);

      expect(commit).not.toHaveBeenCalled();
      expect(dispatchedAudioItemPayload?.audioKey).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });
});
