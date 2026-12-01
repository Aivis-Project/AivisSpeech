import { describe, expect, it, vi } from "vitest";
import {
  sendWin32CtrlCWithApi,
  type Win32ConsoleApi,
} from "@/backend/electron/win32ConsoleSignal";

describe("sendWin32CtrlCWithApi", () => {
  it("AttachConsole 成功時に親の CTRL_C を無効化してから送信し、必ず後片付けする", async () => {
    const callOrder: string[] = [];
    const api: Win32ConsoleApi = {
      attachConsole: vi.fn((pid: number) => {
        callOrder.push(`attach:${pid}`);
        return true;
      }),
      setConsoleCtrlHandler: vi.fn((_handler: null, add: boolean) => {
        callOrder.push(`handler:${add}`);
        return true;
      }),
      generateConsoleCtrlEvent: vi.fn((ctrlEvent: number, groupId: number) => {
        callOrder.push(`generate:${ctrlEvent}:${groupId}`);
        return true;
      }),
      freeConsole: vi.fn(() => {
        callOrder.push("free");
        return true;
      }),
    };

    const result = await sendWin32CtrlCWithApi(12345, api, 0);

    expect(result).toBe(true);
    expect(callOrder).toEqual([
      "attach:12345",
      "handler:true",
      "generate:0:0",
      "free",
      "handler:false",
    ]);
  });

  it("AttachConsole に失敗した場合は即座に false を返し、他の API を呼ばない", async () => {
    const api: Win32ConsoleApi = {
      attachConsole: vi.fn(() => false),
      setConsoleCtrlHandler: vi.fn(() => true),
      generateConsoleCtrlEvent: vi.fn(() => true),
      freeConsole: vi.fn(() => true),
    };

    const result = await sendWin32CtrlCWithApi(12345, api, 0);

    expect(result).toBe(false);
    expect(api.setConsoleCtrlHandler).not.toHaveBeenCalled();
    expect(api.generateConsoleCtrlEvent).not.toHaveBeenCalled();
    expect(api.freeConsole).not.toHaveBeenCalled();
  });

  it("GenerateConsoleCtrlEvent が例外を投げても FreeConsole とハンドラ復元を実行する", async () => {
    const api: Win32ConsoleApi = {
      attachConsole: vi.fn(() => true),
      setConsoleCtrlHandler: vi.fn(() => true),
      generateConsoleCtrlEvent: vi.fn(() => {
        throw new Error("win32 failure");
      }),
      freeConsole: vi.fn(() => true),
    };

    await expect(sendWin32CtrlCWithApi(12345, api, 0)).rejects.toThrow(
      "win32 failure",
    );
    expect(api.freeConsole).toHaveBeenCalledTimes(1);
    expect(api.setConsoleCtrlHandler).toHaveBeenNthCalledWith(1, null, true);
    expect(api.setConsoleCtrlHandler).toHaveBeenNthCalledWith(2, null, false);
  });
});
