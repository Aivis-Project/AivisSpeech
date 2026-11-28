import { Plugin, inject, InjectionKey } from "vue";
import MarkdownIt from "markdown-it";
import MarkdownItGitHubAlerts from "markdown-it-github-alerts";
import { UnreachableError } from "@/type/utility";
import "markdown-it-github-alerts/styles/github-base.css";

const markdownItKey: InjectionKey<MarkdownIt> = Symbol("_markdownIt_");
const markdownItWithoutHtmlKey: InjectionKey<MarkdownIt> = Symbol(
  "_markdownItWithoutHtml_",
);

/**
 * MarkdownIt インスタンスを生成する
 * 全てのリンクに target="_blank" を付与し、GitHub Alerts 記法を有効にする
 */
export const createMarkdownIt = (options: { html: boolean }): MarkdownIt => {
  const md = new MarkdownIt({
    html: options.html,
    linkify: true,
  });
  // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
  md.use(MarkdownItGitHubAlerts);

  // html: false のときは markdown-it-github-alerts のカスタム見出しも生 HTML として出力しない
  if (!options.html) {
    const defaultAlertOpen = md.renderer.rules.alert_open;
    if (defaultAlertOpen) {
      md.renderer.rules.alert_open = function (
        tokens,
        idx,
        renderOptions,
        env,
        self,
      ) {
        const token = tokens[idx];
        const meta = token.meta as
          | { title?: unknown; type?: unknown; icon?: unknown }
          | undefined;
        if (meta && typeof meta.title === "string") {
          const escapedToken = Object.assign(
            Object.create(
              Object.getPrototypeOf(token) as object | null,
            ) as typeof token,
            token,
            {
              meta: {
                ...meta,
                title: md.utils.escapeHtml(meta.title),
              },
            },
          );
          const nextTokens = tokens.slice();
          nextTokens[idx] = escapedToken;
          return defaultAlertOpen(nextTokens, idx, renderOptions, env, self);
        }
        return defaultAlertOpen(tokens, idx, renderOptions, env, self);
      };
    }
  }

  // 全てのリンクに_blankを付ける
  // https://github.com/markdown-it/markdown-it/blob/master/docs/architecture.md#renderer
  const defaultRender =
    md.renderer.rules.link_open ??
    function (tokens, idx, renderOptions, _, self) {
      return self.renderToken(tokens, idx, renderOptions);
    };
  md.renderer.rules.link_open = function (
    tokens,
    idx,
    renderOptions,
    env,
    self,
  ) {
    const aIdx = tokens[idx].attrIndex("target");

    if (aIdx < 0) {
      tokens[idx].attrPush(["target", "_blank"]);
    } else {
      const attrs = tokens[idx].attrs;
      if (attrs) attrs[aIdx][1] = "_blank";
      tokens[idx].attrs = attrs;
    }

    return defaultRender(tokens, idx, renderOptions, env, self);
  };

  return md;
};

export const useMarkdownIt = (): MarkdownIt => {
  const maybeMarkdownIt = inject(markdownItKey);
  if (!maybeMarkdownIt) {
    throw new UnreachableError("markdownItKey is not provided");
  }
  return maybeMarkdownIt;
};

/**
 * 生 HTML タグを無効化した MarkdownIt インスタンスを取得する
 * 外部の音声合成モデルや外部エンジンに由来するテキストの描画に使用する
 */
export const useMarkdownItWithoutHtml = (): MarkdownIt => {
  const maybeMarkdownIt = inject(markdownItWithoutHtmlKey);
  if (!maybeMarkdownIt) {
    throw new UnreachableError("markdownItWithoutHtmlKey is not provided");
  }
  return maybeMarkdownIt;
};

export const markdownItPlugin: Plugin = {
  install(app) {
    app.provide(markdownItKey, createMarkdownIt({ html: true }));
    app.provide(markdownItWithoutHtmlKey, createMarkdownIt({ html: false }));
  },
};
