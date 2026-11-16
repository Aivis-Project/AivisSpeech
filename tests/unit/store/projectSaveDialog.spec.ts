import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("@/composables/useAnalytics", () => ({
  useAnalytics: () => ({
    trackEvent: vi.fn(),
  }),
}));

import { store } from "@/store";
import { cloneWithUnwrapProxy } from "@/helpers/cloneWithUnwrapProxy";
import path from "@/helpers/path";
import { resetMockMode, uuid4 } from "@/helpers/random";
import { AudioKey, EngineId, SpeakerId, StyleId } from "@/type/preload";

const initialState = cloneWithUnwrapProxy(store.state);

/** 1行目と最後の行のテキストが同じプロジェクトを新規作成した状態にする */
function setNewProjectWithText(text: string) {
  const audioKey = AudioKey(uuid4());
  store.replaceState({
    ...cloneWithUnwrapProxy(initialState),
    projectFilePath: undefined,
    audioKeys: [audioKey],
    audioItems: {
      [audioKey]: {
        text,
        voice: {
          engineId: EngineId("engine-id"),
          speakerId: SpeakerId("speaker-id"),
          styleId: StyleId(0),
        },
      },
    },
  });
}

/** 保存ダイアログに渡された初期パスを記録し、ダイアログはキャンセルされたものとして扱う */
function stubBackend(params: {
  recentlyUsedProjects: string[];
  existingFilePaths: string[];
}) {
  const showSaveFileDialog = vi.fn(async () => undefined);
  vi.stubGlobal("backend", {
    getSetting: vi.fn(async (key: string) => {
      if (key === "recentlyUsedProjects") return params.recentlyUsedProjects;
      throw new Error(`Unexpected setting key: ${key}`);
    }),
    checkFileExists: vi.fn(async (filePath: string) =>
      params.existingFilePaths.includes(filePath),
    ),
    showSaveFileDialog,
  });
  return { showSaveFileDialog };
}

beforeEach(() => {
  store.replaceState(cloneWithUnwrapProxy(initialState));
  resetMockMode();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("プロジェクトファイルの保存ダイアログの初期パス", () => {
  test("新規プロジェクトの自動生成のファイル名が直前のプロジェクトと同じ場合は、上書きしないよう連番を付ける", async () => {
    const projectDir = path.join(path.SEPARATOR, "projects", "series");
    const previousProjectFilePath = path.join(projectDir, "こんにちは.aisp");
    const { showSaveFileDialog } = stubBackend({
      recentlyUsedProjects: [previousProjectFilePath],
      existingFilePaths: [previousProjectFilePath],
    });
    setNewProjectWithText("こんにちは");

    await store.dispatch("SAVE_PROJECT_FILE_AS");

    expect(showSaveFileDialog).toHaveBeenCalledTimes(1);
    expect(showSaveFileDialog).toHaveBeenCalledWith(
      expect.objectContaining({
        defaultPath: path.join(projectDir, "こんにちは[1].aisp"),
      }),
    );
  });

  test("同名のファイルがない場合は、直前のプロジェクトのフォルダに自動生成のファイル名で保存する", async () => {
    const projectDir = path.join(path.SEPARATOR, "projects", "series");
    const { showSaveFileDialog } = stubBackend({
      recentlyUsedProjects: [path.join(projectDir, "第1話.aisp")],
      existingFilePaths: [path.join(projectDir, "第1話.aisp")],
    });
    setNewProjectWithText("こんにちは");

    await store.dispatch("SAVE_PROJECT_FILE_AS");

    expect(showSaveFileDialog).toHaveBeenCalledWith(
      expect.objectContaining({
        defaultPath: path.join(projectDir, "こんにちは.aisp"),
      }),
    );
  });

  test("最近使ったプロジェクトがない場合は、従来どおりファイル名だけを渡す", async () => {
    const { showSaveFileDialog } = stubBackend({
      recentlyUsedProjects: [],
      existingFilePaths: [],
    });
    setNewProjectWithText("こんにちは");

    await store.dispatch("SAVE_PROJECT_FILE_AS");

    expect(showSaveFileDialog).toHaveBeenCalledWith(
      expect.objectContaining({ defaultPath: "こんにちは.aisp" }),
    );
  });
});
