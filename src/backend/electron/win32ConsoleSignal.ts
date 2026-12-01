import { createLogger } from "@/helpers/log";

const log = createLogger("Win32ConsoleSignal");

// Win32 GenerateConsoleCtrlEvent の CTRL_C_EVENT 定数
const CTRL_C_EVENT = 0;

// GenerateConsoleCtrlEvent はコンソールサブシステムへ非同期に配送されるため、
// FreeConsole / ハンドラ復元より前に親プロセス側で無視状態を維持する待機時間 (ms)
const CTRL_C_DELIVERY_WAIT_MS = 100;

export type Win32ConsoleApi = {
  attachConsole: (processId: number) => boolean;
  freeConsole: () => boolean;
  setConsoleCtrlHandler: (handler: null, add: boolean) => boolean;
  generateConsoleCtrlEvent: (
    ctrlEvent: number,
    processGroupId: number,
  ) => boolean;
};

let cachedWin32ConsoleApi: Win32ConsoleApi | undefined;
let win32CtrlCQueue: Promise<void> = Promise.resolve();

/**
 * Windows の kernel32.dll からコンソール制御 API をロードして返す。
 */
async function loadWin32ConsoleApi(): Promise<Win32ConsoleApi> {
  if (cachedWin32ConsoleApi != undefined) {
    return cachedWin32ConsoleApi;
  }

  const koffi = (await import("koffi")).default;
  const kernel32 = koffi.load("kernel32.dll");

  // Win32 の BOOL は 32 ビット符号付き整数 (int32) のため、C の 1 バイト bool ではなく int32 で宣言する
  const rawAttachConsole = kernel32.func(
    "int32 __stdcall AttachConsole(uint32 dwProcessId)",
  );
  const rawFreeConsole = kernel32.func("int32 __stdcall FreeConsole()");
  const rawSetConsoleCtrlHandler = kernel32.func(
    "int32 __stdcall SetConsoleCtrlHandler(void *HandlerRoutine, int32 Add)",
  );
  const rawGenerateConsoleCtrlEvent = kernel32.func(
    "int32 __stdcall GenerateConsoleCtrlEvent(uint32 dwCtrlEvent, uint32 dwProcessGroupId)",
  );

  cachedWin32ConsoleApi = {
    attachConsole: (processId: number) => rawAttachConsole(processId) !== 0,
    freeConsole: () => rawFreeConsole() !== 0,
    setConsoleCtrlHandler: (handler: null, add: boolean) =>
      rawSetConsoleCtrlHandler(handler, add ? 1 : 0) !== 0,
    generateConsoleCtrlEvent: (ctrlEvent: number, processGroupId: number) =>
      rawGenerateConsoleCtrlEvent(ctrlEvent, processGroupId) !== 0,
  };
  return cachedWin32ConsoleApi;
}

/**
 * 進行中の Win32 CTRL_C_EVENT 送信 (および自プロセスの Ctrl+C 無視設定の復元) が完了するまで待機する。
 * 新しい子プロセスを spawn する直前に呼ぶことで、親の一時的な Ctrl+C 無視設定の継承を防ぐ。
 */
export async function waitForWin32CtrlCIdle(): Promise<void> {
  if (process.platform !== "win32") {
    return;
  }

  let pending = win32CtrlCQueue;
  while (true) {
    await pending;
    if (pending === win32CtrlCQueue) {
      return;
    }
    pending = win32CtrlCQueue;
  }
}

/**
 * 指定された Win32 コンソール API を使って対象プロセスへ CTRL_C_EVENT を送信する。
 */
export async function sendWin32CtrlCWithApi(
  pid: number,
  api: Win32ConsoleApi,
  waitMs: number = CTRL_C_DELIVERY_WAIT_MS,
): Promise<boolean> {
  if (!api.attachConsole(pid)) {
    return false;
  }

  // 共有コンソールへ CTRL_C_EVENT を送ると自プロセスへも配送されるため、一時的に自プロセスのハンドラを無効化する
  const handlerDisabled = api.setConsoleCtrlHandler(null, true);
  try {
    if (!handlerDisabled) {
      return false;
    }
    const sent = api.generateConsoleCtrlEvent(CTRL_C_EVENT, 0);
    if (sent && waitMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    }
    return sent;
  } finally {
    api.freeConsole();
    if (handlerDisabled) {
      api.setConsoleCtrlHandler(null, false);
    }
  }
}

/**
 * Windows の子プロセス (コンソールアプリ) へ Win32 API 経由で CTRL_C_EVENT を送信する。
 * 1 プロセスが同時にアタッチできるコンソールは 1 つに限られるため、並列呼び出しは内部で直列化する。
 * Windows 以外の環境、またはコンソールへのアタッチや送信に失敗した場合は false を返す。
 */
export async function sendWin32CtrlC(pid: number): Promise<boolean> {
  if (process.platform !== "win32") {
    return false;
  }

  // 複数エンジンを同時終了する際の AttachConsole 競合を防ぐため、送信処理を直列化する
  const previous = win32CtrlCQueue;
  let releaseQueue: () => void = () => {};
  win32CtrlCQueue = new Promise<void>((resolve) => {
    releaseQueue = resolve;
  });

  await previous;
  try {
    const api = await loadWin32ConsoleApi();
    return await sendWin32CtrlCWithApi(pid, api);
  } catch (error) {
    log.warn(`Failed to send Win32 CTRL_C_EVENT (PID=${pid}):`, error);
    return false;
  } finally {
    releaseQueue();
  }
}
