import { beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("@/composables/useAnalytics", () => ({
  useAnalytics: () => ({
    trackEvent: vi.fn(),
  }),
}));

import { unref } from "vue";
import { store } from "@/store";
import { cloneWithUnwrapProxy } from "@/helpers/cloneWithUnwrapProxy";
import { resetMockMode, uuid4 } from "@/helpers/random";
import {
  AudioKey,
  EngineId,
  EngineInfo,
  SpeakerId,
  StyleId,
} from "@/type/preload";
import { useElectronMenuBarData } from "@/backend/electron/renderer/menuBarData";

const initialState = cloneWithUnwrapProxy(store.state);

beforeEach(() => {
  store.replaceState(cloneWithUnwrapProxy(initialState));
  resetMockMode();
});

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

  test("Engine manifest が消えているときはモーフィング候補の取得を行わない", async () => {
    const engineId = EngineId("missing-engine");

    await expect(
      store.dispatch("LOAD_MORPHABLE_TARGETS", {
        engineId,
        baseStyleId: StyleId(1),
      }),
    ).resolves.toBeUndefined();
  });
});
