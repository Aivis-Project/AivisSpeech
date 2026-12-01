import { afterEach, describe, expect, test, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { Quasar } from "quasar";
import ModelManageDialog from "@/components/Dialog/ModelManageDialog.vue";
import { AivmInfo } from "@/openapi";

// 音声合成モデルの作者が AIVMX ファイルのマニフェストに書いた説明文
// URL・改行・記号に加えて、HTML として解釈されるとスクリプトが実行されるタグを含めている
const description =
  "検証用の説明文です。\n" +
  "詳しくは https://aivis-project.com/ をご覧ください&よろしく\n" +
  "<img src=x onerror=\"document.body.dataset.xss='executed'\">";

const aivmInfo = {
  isLoaded: false,
  isUpdateAvailable: false,
  isPrivateModel: true,
  isDefaultModel: false,
  latestVersion: "1.0.0",
  filePath: "",
  fileSize: 0,
  speakers: [],
  manifest: {
    manifestVersion: "1.0",
    name: "検証用モデル",
    description,
    creators: [
      "安全制作者 <safe@example.com> (https://example.com/)",
      "空白入り制作者 < spaced@example.com > ( https://spaced.example.com/ )",
      "括弧付き制作者 (CV)",
      "括弧とURL制作者 (CV) (https://example.com/cv)",
      "(https://only-url.example.com/)",
      "<only-mail@example.com>",
      "危険制作者 (javascript:void+0)",
      "FTP制作者 (ftp://example.com/)",
      "不正URL制作者 (http://:80)",
      "山括弧制作者 <CV>",
      "パラメータ付きメール <a@example.com?subject=hi>",
    ],
    modelArchitecture: "Style-Bert-VITS2 (JP-Extra)",
    modelFormat: "ONNX",
    uuid: "00000000-0000-4000-8000-00000000c0de",
    version: "1.0.0",
    speakers: [
      {
        name: "検証用モデル",
        icon: "",
        supportedLanguages: ["ja"],
        uuid: "00000000-0000-4000-8000-00000000c0df",
        localId: 0,
        styles: [{ name: "ノーマル", icon: null, localId: 0, voiceSamples: [] }],
      },
    ],
  },
} as unknown as AivmInfo;

const installModelMock = vi.fn<(payload?: unknown) => Promise<undefined>>(
  async () => undefined,
);

// ダイアログが音声合成エンジンからインストール済みモデルの一覧を取得する経路だけを差し替える
vi.mock("@/store", () => ({
  useStore: () => ({
    getters: { DEFAULT_ENGINE_ID: "engine" },
    actions: {
      INSTANTIATE_ENGINE_CONNECTOR: async () => ({
        invoke: (name: string) => async (payload?: unknown) => {
          if (name === "getInstalledAivmInfos") {
            return { [aivmInfo.manifest.uuid]: aivmInfo };
          }
          if (name === "installModel") {
            return installModelMock(payload);
          }
          throw new Error(`unexpected API call: ${name}`);
        },
      }),
      LOAD_CHARACTER: vi.fn(async () => undefined),
      LOAD_DEFAULT_STYLE_IDS: vi.fn(async () => undefined),
      POST_FETCH_CHARACTER_INFOS: vi.fn(async () => undefined),
      SHOW_MESSAGE_DIALOG: vi.fn(async () => undefined),
      SHOW_ALERT_DIALOG: vi.fn(async () => undefined),
    },
    state: {
      characterInfos: {},
    },
  }),
}));
vi.mock("@/components/Dialog/Dialog", () => ({
  showLoadingScreen: vi.fn(),
  hideAllLoadingScreen: vi.fn(),
}));

afterEach(() => {
  installModelMock.mockClear();
  document.body.innerHTML = "";
  delete document.body.dataset.xss;
});

describe("ModelManageDialog.vue", () => {
  test("説明文に含まれる HTML タグを実行せず、書かれたとおりの文字列として表示する", async () => {
    const wrapper = mount(ModelManageDialog, {
      global: { plugins: [Quasar] },
      props: { dialogOpened: false },
      attachTo: document.body,
    });
    await wrapper.setProps({ dialogOpened: true });
    await flushPromises();

    // URL だけがリンクになり、外部ブラウザで開くための target が付く
    const link = document.body.querySelector<HTMLAnchorElement>(
      'a[href="https://aivis-project.com/"]',
    );
    expect(link).not.toBeNull();
    expect(link?.textContent).toBe("https://aivis-project.com/");
    expect(link?.getAttribute("target")).toBe("_blank");

    // 改行と記号を含む説明文全体が、そのままの文字列として表示される
    expect(link?.parentElement?.textContent).toBe(description);

    // タグは要素として生成されず、イベントハンドラも実行されない
    expect(document.body.querySelector('img[src="x"]')).toBeNull();
    expect(document.body.dataset.xss).toBeUndefined();

    // 制作者リンクは有効な http/https とメールアドレスだけを許可し、通常の括弧書きや非許可表記はテキストのまま残す
    const safeCreatorLink = document.body.querySelector<HTMLAnchorElement>(
      'a[href="https://example.com/"]',
    );
    expect(safeCreatorLink).not.toBeNull();
    expect(safeCreatorLink?.textContent?.trim()).toBe("安全制作者");
    expect(
      document.body.querySelector('a[href="mailto:safe@example.com"]'),
    ).not.toBeNull();

    const spacedCreatorLink = document.body.querySelector<HTMLAnchorElement>(
      'a[href="https://spaced.example.com/"]',
    );
    expect(spacedCreatorLink).not.toBeNull();
    expect(spacedCreatorLink?.textContent?.trim()).toBe("空白入り制作者");
    expect(
      document.body.querySelector('a[href="mailto:spaced@example.com"]'),
    ).not.toBeNull();

    const cvWithUrlLink = document.body.querySelector<HTMLAnchorElement>(
      'a[href="https://example.com/cv"]',
    );
    expect(cvWithUrlLink).not.toBeNull();
    expect(cvWithUrlLink?.textContent?.trim()).toBe("括弧とURL制作者 (CV)");

    expect(
      document.body.querySelector('a[href="https://only-url.example.com/"]'),
    ).not.toBeNull();
    expect(
      document.body.querySelector('a[href="mailto:only-mail@example.com"]'),
    ).not.toBeNull();

    expect(document.body.querySelector('a[href^="javascript:"]')).toBeNull();
    expect(document.body.querySelector('a[href^="ftp:"]')).toBeNull();
    expect(document.body.querySelector('a[href="http://:80"]')).toBeNull();
    expect(document.body.querySelector('a[href="CV"]')).toBeNull();
    expect(document.body.querySelector('a[href="mailto:CV"]')).toBeNull();
    expect(
      document.body.querySelector('a[href^="mailto:a@example.com?"]'),
    ).toBeNull();

    const creatorsText =
      document.body.querySelector(".details-creators")?.textContent ?? "";
    expect(creatorsText).toContain("括弧付き制作者 (CV)");
    expect(creatorsText).toContain("危険制作者 (javascript:void+0)");
    expect(creatorsText).toContain("FTP制作者 (ftp://example.com/)");
    expect(creatorsText).toContain("不正URL制作者 (http://:80)");
    expect(creatorsText).toContain("山括弧制作者 <CV>");
    expect(creatorsText).toContain(
      "パラメータ付きメール <a@example.com?subject=hi>",
    );

    wrapper.unmount();
  });

  test("URL インストールでは前後の空白を除去して送信し、途中に制御文字や空白を含む URL は拒否する", async () => {
    const wrapper = mount(ModelManageDialog, {
      global: { plugins: [Quasar] },
      props: { dialogOpened: false },
      attachTo: document.body,
    });
    await wrapper.setProps({ dialogOpened: true });
    await flushPromises();

    // インストール画面へ遷移して「URL を指定してインストール」を選ぶ
    const openInstallButton = [...document.body.querySelectorAll("button")].find(
      (button) => button.textContent?.includes("インストール / 更新"),
    );
    expect(openInstallButton).toBeDefined();
    openInstallButton!.click();
    await flushPromises();

    const urlToggleButton = [...document.body.querySelectorAll("button")].find(
      (button) => button.textContent?.includes("URL からインストール"),
    );
    expect(urlToggleButton).toBeDefined();
    urlToggleButton!.click();
    await flushPromises();

    const urlInput = document.body.querySelector<HTMLInputElement>("input");
    expect(urlInput).not.toBeNull();

    const submitButton = [...document.body.querySelectorAll("button")]
      .reverse()
      .find((button) => button.textContent?.includes("インストール / 更新"));
    expect(submitButton).toBeDefined();

    // 途中に空白やタブを含む不正な URL ではインストールボタンが無効のまま
    urlInput!.value =
      "https://api.aivis-project.com/v1/aivm-models/f13c2ec8-1069-403f-a23e-503b3a270c57\t/download";
    urlInput!.dispatchEvent(new Event("input"));
    await flushPromises();
    expect(submitButton!.hasAttribute("disabled")).toBe(true);

    // 前後に空白を含む正当な URL はトリムされた値で API へ送信される
    urlInput!.value =
      "  https://hub.aivis-project.com/aivm-models/00000000-0000-4000-8000-00000000c0de  ";
    urlInput!.dispatchEvent(new Event("input"));
    await flushPromises();
    expect(submitButton!.hasAttribute("disabled")).toBe(false);

    submitButton!.click();
    await flushPromises();

    expect(installModelMock).toHaveBeenCalledTimes(1);
    expect(installModelMock).toHaveBeenCalledWith({
      url: "https://hub.aivis-project.com/aivm-models/00000000-0000-4000-8000-00000000c0de",
    });

    wrapper.unmount();
  });
});
