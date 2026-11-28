/// <reference types="vitest" />
import { defineWorkspace } from "vitest/config";
// AivisSpeech では画面回帰・Storybook 系のテストを無効化しているため、upstream 追従用にコメントアウトして残す
// import { storybookTest } from "@storybook/experimental-addon-test/vitest-plugin";

const nodeTestPaths = ["../tests/unit/**/*.node.{test,spec}.ts"];
const browserTestPaths = ["../tests/unit/**/*.browser.{test,spec}.ts"];
const normalTestPaths = ["../tests/unit/**/*.{test,spec}.ts"];
const songUnitTestPaths = [
  "../tests/unit/domain/sing/**/*.{test,spec}.ts",
  "../tests/unit/lib/selectPriorPhrase.spec.ts",
  "../tests/unit/lib/splitLyricsByMoras.spec.ts",
  "../tests/unit/lib/utaformatixProject/**/*.{test,spec}.ts",
  "../tests/unit/store/singing.spec.ts",
];
// const songStoryPaths = ["components/Sing/**/*.stories.ts"];

const ignorePaths = (paths: string[]) => paths.map((path) => `!${path}`);

export default defineWorkspace([
  // Node.js環境
  {
    extends: "./vite.config.ts",
    test: {
      include: nodeTestPaths,
      // AivisSpeech ではソングエディタを提供していないので、
      // upstream 追従時のコンフリクト回避のために残しつつも実行しない
      exclude: songUnitTestPaths,
      name: "node",
      environment: "node",
      globals: true,
    },
  },

  // happy-domのエミュレート版ブラウザ環境
  {
    extends: "./vite.config.ts",
    plugins: [],
    test: {
      include: [
        ...normalTestPaths,
        ...ignorePaths(nodeTestPaths),
        ...ignorePaths(browserTestPaths),
        ...ignorePaths(songUnitTestPaths),
      ],
      globals: true,
      name: "unit",
      environment: "happy-dom",
    },
  },

  // AivisSpeech では VOICEVOX の UI を前提としたブラウザ・Storybook 系のテストは維持コストが高いため無効化し、
  // pnpm run test:unit で Node / happy-dom のユニットテスト一式がそのまま通るようにする
  // upstream 追従時のコンフリクト回避のため、定義自体は削除せずコメントアウトして残す
  /*
  // Chromiumブラウザ環境
  {
    extends: "./vite.config.ts",
    test: {
      include: browserTestPaths,
      globals: true,
      name: "browser",
      browser: {
        enabled: true,
        instances: [{ browser: "chromium" }],
        provider: "playwright",
        headless: true,
        api: 7158,
        ui: false,
      },
    },
  },

  // Storybook
  {
    extends: "./vite.config.ts",
    plugins: [
      storybookTest({
        storybookScript: "storybook --ci --port 7160",
        storybookUrl: "http://localhost:7160",
      }),
    ],
    resolve: {
      alias: {
        // NOTE: Storybookで`template:`指定を使うために必要
        vue: "vue/dist/vue.esm-bundler.js",
      },
    },
    test: {
      globals: true,
      name: "storybook",
      // Storybook 自体には残すが、AivisSpeech で封印しているソング画面の対話テストは実行しない
      exclude: songStoryPaths,
      browser: {
        enabled: true,
        instances: [{ browser: "chromium" }],
        provider: "playwright",
        headless: true,
        api: 7159,
        ui: false,
      },
      isolate: false,
      setupFiles: ["./.storybook/vitest.setup.ts"],
    },
  },
  */
]);
