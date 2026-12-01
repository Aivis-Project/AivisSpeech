import { beforeAll, beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("@/composables/useAnalytics", () => ({
  useAnalytics: () => ({
    trackEvent: vi.fn(),
  }),
}));

import { createApp, h, unref } from "vue";
import { Dialog, Quasar } from "quasar";
import { store } from "@/store";
import { audioStore } from "@/store/audio";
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
          pauseLength: null,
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
});
