import { describe, expect, test } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { Quasar } from "quasar";
import HelpPolicy from "@/components/Dialog/HelpDialog/HelpPolicy.vue";
import UpdateInfo from "@/components/Dialog/HelpDialog/UpdateInfo.vue";
import UpdateNotificationPresentation from "@/components/Dialog/UpdateNotificationDialog/Presentation.vue";
import { createMarkdownIt, markdownItPlugin } from "@/plugins/markdownItPlugin";

describe("markdownItPlugin", () => {
  test("html: false のときは生 HTML をエスケープし、危険なスキームのリンクも無効化する", () => {
    const md = createMarkdownIt({ html: false });
    const rendered = md.render(
      [
        "通常のテキスト",
        "<img src=x onerror=\"alert(1)\">",
        "<script>alert(1)</script>",
        "[危険リンク](javascript:alert(1))",
        "[データリンク](data:text/html,<script>alert(1)</script>)",
      ].join("\n\n"),
    );

    expect(rendered).not.toContain("<img");
    expect(rendered).not.toContain("<script>");
    expect(rendered).not.toContain("href=\"javascript:");
    expect(rendered).not.toContain("href=\"data:");
    expect(rendered).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
    expect(rendered).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
  });

  test("html: false でも GitHub Alerts と通常リンク・オートリンクを正しく描画し、カスタム見出しの生 HTML はエスケープする", () => {
    const md = createMarkdownIt({ html: false });
    const rendered = md.render(
      [
        "> [!NOTE]",
        "> 注意事項の本文",
        "",
        "> [!TIP] 注意事項 & 補足",
        "> カスタム見出しの本文",
        "",
        "> [!WARNING] <img src=x onerror=\"alert(1)\">",
        "> 見出しにタグを含む本文",
        "",
        "詳しくは https://aivis-project.com/ と <https://fsf.org/> を参照。",
      ].join("\n"),
    );

    expect(rendered).toContain("markdown-alert-note");
    expect(rendered).toContain("注意事項の本文");
    expect(rendered).toContain("markdown-alert-tip");
    expect(rendered).toContain("注意事項 &amp; 補足");
    expect(rendered).toContain("markdown-alert-warning");
    expect(rendered).not.toContain("<img");
    expect(rendered).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
    expect(rendered).toContain(
      "<a href=\"https://aivis-project.com/\" target=\"_blank\">https://aivis-project.com/</a>",
    );
    expect(rendered).toContain(
      "<a href=\"https://fsf.org/\" target=\"_blank\">https://fsf.org/</a>",
    );
  });

  test("html: true のときは同梱ドキュメント向けの HTML タグを引き続き描画する", () => {
    const md = createMarkdownIt({ html: true });
    const rendered = md.render(
      "<img src=\"res/aivisspeech-01.png\" alt=\"sample\" />",
    );

    expect(rendered).toContain(
      "<img src=\"res/aivisspeech-01.png\" alt=\"sample\" />",
    );
  });

  test("HelpPolicy.vue はプラグイン経由で生 HTML を無効化しつつ GitHub Alerts を描画する", async () => {
    const wrapper = mount(HelpPolicy, {
      global: {
        plugins: [Quasar, markdownItPlugin],
        stubs: { QPage: { template: "<div><slot /></div>" } },
      },
      props: {
        policy: [
          "> [!IMPORTANT] <img src=x onerror=\"alert(2)\">",
          "> 利用条件",
          "",
          "<img src=x onerror=\"alert(1)\">",
        ].join("\n"),
      },
    });
    await flushPromises();

    expect(wrapper.find(".markdown-alert-important").exists()).toBe(true);
    expect(wrapper.find('img[src="x"]').exists()).toBe(false);
    expect(wrapper.text()).toContain("<img src=x onerror=\"alert(2)\">");
    expect(wrapper.text()).toContain("<img src=x onerror=\"alert(1)\">");

    wrapper.unmount();
  });

  test("UpdateInfo.vue はリリースノートの箇条書きで太字やリンクを描画し、生 HTML や危険リンクは無効化する", async () => {
    const wrapper = mount(UpdateInfo, {
      global: {
        plugins: [Quasar, markdownItPlugin],
        stubs: { QPage: { template: "<div><slot /></div>" } },
      },
      props: {
        updateInfos: [
          {
            version: "1.3.0",
            descriptions: [
              "🚀 **新機能を追加（[詳細](https://zenn.dev/parakeet_tech/articles/936532be817118)）**",
              "🛠️ `config.json` の読み込みを修正",
              "🛠️ <img src=x onerror=\"alert(1)\"> と [危険](javascript:alert(1))",
            ],
            contributors: ["tsukumijima"],
          },
        ],
        isUpdateAvailable: false,
      },
    });
    await flushPromises();

    const items = wrapper.findAll("li");
    expect(items).toHaveLength(3);
    expect(items[0].find("strong").exists()).toBe(true);
    const link = items[0].find("a");
    expect(link.exists()).toBe(true);
    expect(link.attributes("href")).toBe(
      "https://zenn.dev/parakeet_tech/articles/936532be817118",
    );
    expect(link.attributes("target")).toBe("_blank");
    expect(link.text()).toBe("詳細");
    expect(items[1].find("code").text()).toBe("config.json");
    expect(items[2].find("img").exists()).toBe(false);
    expect(items[2].find("a").exists()).toBe(false);
    expect(items[2].text()).toContain("<img src=x onerror=\"alert(1)\">");

    wrapper.unmount();
  });

  test("UpdateNotificationDialog/Presentation.vue はリリースノートの箇条書きで太字やリンクを描画し、生 HTML はエスケープする", async () => {
    const wrapper = mount(UpdateNotificationPresentation, {
      global: {
        plugins: [Quasar, markdownItPlugin],
        stubs: {
          QDialog: { template: "<div><slot /></div>" },
          QCard: { template: "<div><slot /></div>" },
          QCardSection: { template: "<div><slot /></div>" },
          QCardActions: { template: "<div><slot /></div>" },
          QSeparator: { template: "<hr />" },
          QSpace: { template: "<span />" },
          QBtn: { template: "<button />" },
          QLinearProgress: { template: "<div />" },
        },
      },
      props: {
        dialogOpened: true,
        latestVersion: "1.3.0",
        newUpdateInfos: [
          {
            version: "1.3.0",
            descriptions: [
              "🚀 **大幅改善（[JKYB-Parakeet](https://zenn.dev/parakeet_tech/articles/936532be817118)）**",
              "🛠️ <script>alert(1)</script> を防ぐ",
            ],
            contributors: ["tsukumijima"],
          },
        ],
        downloadState: "idle",
        downloadProgress: null,
        downloadError: null,
        isMacOS: true,
        isUpdateSupported: true,
      },
    });
    await flushPromises();

    const items = wrapper.findAll("li");
    expect(items).toHaveLength(2);
    expect(items[0].find("strong").exists()).toBe(true);
    const link = items[0].find("a");
    expect(link.attributes("href")).toBe(
      "https://zenn.dev/parakeet_tech/articles/936532be817118",
    );
    expect(link.attributes("target")).toBe("_blank");
    expect(items[1].find("script").exists()).toBe(false);
    expect(items[1].text()).toContain("<script>alert(1)</script>");

    wrapper.unmount();
  });
});
