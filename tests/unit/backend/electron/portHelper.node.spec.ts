import { describe, expect, test } from "vitest";
import { getProcessNameFromPid } from "@/backend/electron/portHelper";

describe("getProcessNameFromPid", () => {
  // Windows の tasklist は存在しない PID でも正常終了するので、コマンドが失敗する経路は ps でしか再現できない
  test.skipIf(process.platform === "win32")(
    "プロセス名を取得するコマンドが失敗しても例外にせず undefined を返す",
    async () => {
      // 存在しない PID を渡すと ps は終了コード 1 で失敗する
      await expect(
        getProcessNameFromPid({ protocol: "http:", hostname: "127.0.0.1", port: 10101 }, 999999),
      ).resolves.toBeUndefined();
    },
  );
});
