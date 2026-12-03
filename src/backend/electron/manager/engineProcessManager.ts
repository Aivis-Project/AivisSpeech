import { spawn, ChildProcess } from "child_process";
import path from "path";
import treeKill from "tree-kill";

import { app, dialog } from "electron"; // FIXME: ここでelectronをimportするのは良くない

import {
  findAltPort,
  getPidFromPort,
  getProcessNameFromPid,
  type HostInfo,
  isAssignablePort,
} from "../portHelper";
import {
  sendWin32CtrlC,
  waitForWin32CtrlCIdle,
} from "../win32ConsoleSignal";

import { getConfigManager } from "../electronConfig";
import { getEngineInfoManager } from "./engineInfoManager";
import { EngineId, EngineInfo } from "@/type/preload";
import { createLogger } from "@/helpers/log";

const log = createLogger("EngineProcessManager");

// Windows で CTRL_C_EVENT を送信した後に強制終了へフォールバックするまでの待機時間 (ms)
const WIN32_GRACEFUL_SHUTDOWN_TIMEOUT_MS = 4000;

// 同一プロセスへ CTRL_C_EVENT を 2 回送信すると Uvicorn が強制終了へ切り替わり
// Shutdown 処理が省略されるため、最初の送信 Promise をプロセス単位で共有して重複送信を防ぐ
const ctrlCSignalPromises = new WeakMap<ChildProcess, Promise<boolean>>();

function sendWin32CtrlCOnce(
  engineProcess: ChildProcess,
  enginePid: number,
): { promise: Promise<boolean>; isDuplicate: boolean } {
  const existing = ctrlCSignalPromises.get(engineProcess);
  if (existing != undefined) {
    return { promise: existing, isDuplicate: true };
  }
  const promise = sendWin32CtrlC(enginePid);
  ctrlCSignalPromises.set(engineProcess, promise);
  return { promise, isDuplicate: false };
}

type EngineProcessContainer = {
  willQuitEngine: boolean;
  engineProcess?: ChildProcess;
};

/** エンジンプロセスを管理するクラス */
export class EngineProcessManager {
  onEngineProcessError: (engineInfo: EngineInfo, error: Error) => void;

  defaultEngineInfos: EngineInfo[] = [];
  additionalEngineInfos: EngineInfo[] = [];
  engineProcessContainers: Record<EngineId, EngineProcessContainer> = {};
  restartingEnginePromises: Partial<Record<EngineId, Promise<void>>> = {};
  // AivisSpeech: 起動途中で終了や再起動の停止要求が入った際に、後続のエンジンプロセス生成を中断するための世代番号
  private launchGeneration = 0;

  constructor(payload: {
    onEngineProcessError: (engineInfo: EngineInfo, error: Error) => void;
  }) {
    this.onEngineProcessError = payload.onEngineProcessError;
  }

  private get configManager() {
    return getConfigManager();
  }
  private get engineInfoManager() {
    return getEngineInfoManager();
  }

  /**
   * 全てのエンジンを起動する。
   */
  async runEngineAll() {
    const generation = ++this.launchGeneration;
    const engineInfos = this.engineInfoManager.fetchEngineInfos();
    log.info(`Starting ${engineInfos.length} engine/s...`);

    for (const engineInfo of engineInfos) {
      if (this.launchGeneration !== generation) {
        log.info("Aborted launching remaining engines due to shutdown or reset");
        return;
      }
      log.info(`ENGINE ${engineInfo.uuid}: Start launching`);
      await this.runEngine(engineInfo.uuid, generation);
    }
  }

  /**
   * エンジンを起動する。
   */
  async runEngine(engineId: EngineId, expectedGeneration?: number) {
    const engineInfos = this.engineInfoManager.fetchEngineInfos();
    const engineInfo = engineInfos.find(
      (engineInfo) => engineInfo.uuid === engineId,
    );

    if (!engineInfo)
      throw new Error(`No such engineInfo registered: engineId == ${engineId}`);

    if (!engineInfo.executionEnabled) {
      log.info(`ENGINE ${engineId}: Skipped engineInfo execution: disabled`);
      return;
    }

    if (!engineInfo.executionFilePath) {
      log.info(
        `ENGINE ${engineId}: Skipped engineInfo execution: empty executionFilePath`,
      );
      return;
    }

    // { hostname (localhost), port (10101) } <- url (http://localhost:10101)
    const engineHostInfo: HostInfo = {
      protocol: engineInfo.protocol,
      hostname: engineInfo.hostname,
      port: Number(engineInfo.defaultPort),
    };

    // ポートが塞がっていれば代替ポートを探す
    let port = engineHostInfo.port;
    log.info(
      `ENGINE ${engineId}: Checking whether port ${port} is assignable...`,
    );

    if (!(await isAssignablePort(port, engineHostInfo.hostname))) {
      // ポートを既に割り当てているプロセスidの取得
      const pid = await getPidFromPort(engineHostInfo);
      if (pid != undefined) {
        const processName = await getProcessNameFromPid(engineHostInfo, pid);
        log.warn(
          `ENGINE ${engineId}: Port ${port} has already been assigned by ${processName ?? "(not found)"} (pid=${pid})`,
        );
      } else {
        // ポートは使用不可能だがプロセスidは見つからなかった
        log.warn(`ENGINE ${engineId}: Port ${port} was unavailable`);
      }

      // 代替ポートの検索
      const altPort = await findAltPort(port, engineHostInfo.hostname);

      // 代替ポートが見つからないとき
      if (altPort == undefined) {
        if (
          expectedGeneration != undefined &&
          this.launchGeneration !== expectedGeneration
        ) {
          log.info(
            `ENGINE ${engineId}: Aborted launch before port error dialog due to shutdown or reset`,
          );
          return;
        }
        log.error(`ENGINE ${engineId}: No Alternative Port Found`);
        dialog.showErrorBox(
          `${engineInfo.name} の起動に失敗しました`,
          `${port} 番ポートの代わりに利用可能なポートが見つかりませんでした。PC を再起動してください。`,
        );
        app.exit(1);
        throw new Error("No Alternative Port Found");
      }

      // 代替ポート情報を更新
      this.engineInfoManager.updateAltPort(engineId, altPort);
      log.warn(
        `ENGINE ${engineId}: Applied Alternative Port: ${port} -> ${altPort}`,
      );

      port = altPort;
    }

    log.info(`ENGINE ${engineId}: Starting process`);

    if (!(engineId in this.engineProcessContainers)) {
      this.engineProcessContainers[engineId] = {
        willQuitEngine: false,
      };
    }

    const engineProcessContainer = this.engineProcessContainers[engineId];
    engineProcessContainer.willQuitEngine = false;

    const engineSetting = this.configManager.get("engineSettings")[engineId];
    if (engineSetting == undefined)
      throw new Error(`No such engineSetting: engineId == ${engineId}`);

    const useGpu = engineSetting.useGpu;
    log.info(`ENGINE ${engineId} mode: ${useGpu ? "GPU" : "CPU"}`);

    // エンジンプロセスの起動
    const enginePath = engineInfo.executionFilePath;
    const args = engineInfo.executionArgs.concat(useGpu ? ["--use_gpu"] : [], [
      "--host",
      engineHostInfo.hostname,
      "--port",
      port.toString(),
    ]);

    log.info(`ENGINE ${engineId} path: ${enginePath}`);
    log.info(`ENGINE ${engineId} args: ${JSON.stringify(args)}`);

    // Windows で他エンジンの CTRL_C_EVENT 送信中に spawn すると親の一時的な Ctrl+C 無視設定が継承されるため、送信完了まで待つ
    await waitForWin32CtrlCIdle();

    if (
      expectedGeneration != undefined &&
      this.launchGeneration !== expectedGeneration
    ) {
      log.info(
        `ENGINE ${engineId}: Aborted spawn because engine launch was cancelled`,
      );
      return;
    }

    const engineProcess = spawn(enginePath, args, {
      cwd: path.dirname(enginePath),
      env: {
        ...process.env,
        VV_OUTPUT_LOG_UTF8: "1",
        AIVISSPEECH_EDITOR_VERSION: app.getVersion(),
      },
      windowsHide: true,
    });
    engineProcessContainer.engineProcess = engineProcess;

    engineProcess.stdout?.on("data", (data: Buffer) => {
      log.info(`ENGINE ${engineId} STDOUT: ${data.toString("utf-8")}`);
    });

    engineProcess.stderr?.on("data", (data: Buffer) => {
      log.error(`ENGINE ${engineId} STDERR: ${data.toString("utf-8")}`);
    });

    // onEngineProcessErrorを一度だけ呼ぶためのフラグ。"error"と"close"がどちらも呼ばれることがある。
    // 詳細 https://github.com/VOICEVOX/voicevox/pull/1053/files#r1051436950
    let errorNotified = false;

    engineProcess.on("error", (err) => {
      log.error(`ENGINE ${engineId} ERROR:`, err);
      if (!errorNotified) {
        errorNotified = true;
        this.onEngineProcessError(engineInfo, err);
      }
    });

    engineProcess.on("close", (code, signal) => {
      log.info(
        `ENGINE ${engineId}: Process terminated due to receipt of signal ${signal}`,
      );
      log.info(`ENGINE ${engineId}: Process exited with code ${code}`);

      if (!engineProcessContainer.willQuitEngine) {
        const errorMessage =
          engineInfos.length === 1
            ? "音声合成エンジンが異常終了しました。音声合成エンジンを再起動してください。"
            : `${engineInfo.name} が異常終了しました。音声合成エンジンを再起動してください。`;
        if (!errorNotified) {
          errorNotified = true;
          this.onEngineProcessError(engineInfo, new Error(errorMessage));
        }
      }
    });
  }

  /**
   * 全てのエンジンに対し、各エンジンを終了するPromiseを返す。
   */
  killEngineAll(): Record<EngineId, Promise<void>> {
    this.launchGeneration++;
    const killingProcessPromises: Record<EngineId, Promise<void>> = {};

    // FIXME: engineProcessContainersをMapにする
    for (const engineIdStr of Object.keys(this.engineProcessContainers)) {
      const engineId = EngineId(engineIdStr);
      const promise = this.killEngine(engineId);
      if (promise == undefined) continue;

      killingProcessPromises[engineId] = promise;
    }

    return killingProcessPromises;
  }

  /**
   * エンジンを終了するPromiseを返す。
   * @returns
   * Promise<void> | undefined
   * Promise.resolve: エンジンプロセスのキルに成功した（非同期）
   * Promise.reject: エンジンプロセスのキルに失敗した（非同期）
   * undefined: エンジンプロセスのキルが開始されなかった＝エンジンプロセスがすでに停止している（同期）
   */
  killEngine(engineId: EngineId): Promise<void> | undefined {
    const engineProcessContainer = this.engineProcessContainers[engineId];
    if (!engineProcessContainer) {
      log.error(`No such engineProcessContainer: engineId == ${engineId}`);

      return undefined;
    }

    const engineProcess = engineProcessContainer.engineProcess;
    if (engineProcess == undefined) {
      // nop if no process started (already killed or not started yet)
      log.info(`ENGINE ${engineId}: Process not started`);

      return undefined;
    }

    const engineNotExited = engineProcess.exitCode == undefined;
    const engineNotKilled = engineProcess.signalCode == undefined;

    log.info(
      `ENGINE ${engineId}: last exit code: ${engineProcess.exitCode}, signal: ${engineProcess.signalCode}`,
    );

    const isAlive = engineNotExited && engineNotKilled;
    if (!isAlive) {
      log.info(`ENGINE ${engineId}: Process already closed`);

      return undefined;
    }

    const enginePid = engineProcess.pid;
    if (enginePid == undefined) {
      // エンジン起動済みの場合来ないはず
      // 万が一の場合はエンジン停止済みとみなす
      log.error(
        `ENGINE ${engineId}: Process PID is undefined, assuming closed`,
      );
      return undefined;
    }
    return new Promise<void>((resolve, reject) => {
      log.info(`ENGINE ${engineId}: Killing process (PID=${enginePid})`);

      // エラーダイアログを抑制
      engineProcessContainer.willQuitEngine = true;

      let settled = false;
      let fallbackTimer: ReturnType<typeof setTimeout> | undefined;

      const finish = () => {
        if (settled) return;
        settled = true;
        if (fallbackTimer != undefined) {
          clearTimeout(fallbackTimer);
          fallbackTimer = undefined;
        }
        log.info(`ENGINE ${engineId}: Process closed`);
        resolve();
      };

      // プロセス終了時のイベントハンドラ
      engineProcess.once("close", finish);

      const isProcessAlreadyExited = () =>
        engineProcess.exitCode != undefined ||
        engineProcess.signalCode != undefined;

      const fallbackToTreeKill = () => {
        if (settled) return;
        if (isProcessAlreadyExited()) {
          log.info(
            `ENGINE ${engineId}: Process already exited, waiting for close event (PID=${enginePid})`,
          );
          return;
        }
        treeKill(enginePid, (error) => {
          if (error != undefined && !settled) {
            if (isProcessAlreadyExited()) {
              log.info(
                `ENGINE ${engineId}: Process exited during treeKill, waiting for close event (PID=${enginePid})`,
              );
              return;
            }
            settled = true;
            engineProcess.removeListener("close", finish);
            log.error(`ENGINE ${engineId}: Error during killing process`);
            reject(error);
          }
        });
      };

      if (process.platform === "win32") {
        // Windows の tree-kill は taskkill /F で強制終了するため、まず Win32 CTRL_C_EVENT でグレースフル終了を試みる
        const { promise: ctrlCPromise, isDuplicate } = sendWin32CtrlCOnce(
          engineProcess,
          enginePid,
        );
        void ctrlCPromise.then((sent) => {
          if (settled) return;
          if (!sent) {
            log.info(
              `ENGINE ${engineId}: CTRL_C_EVENT unavailable, falling back to treeKill (PID=${enginePid})`,
            );
            fallbackToTreeKill();
            return;
          }
          if (!isDuplicate) {
            log.info(
              `ENGINE ${engineId}: Sent CTRL_C_EVENT for graceful shutdown (PID=${enginePid})`,
            );
          }
          fallbackTimer = setTimeout(() => {
            if (settled) return;
            log.warn(
              `ENGINE ${engineId}: Graceful shutdown timed out after ${WIN32_GRACEFUL_SHUTDOWN_TIMEOUT_MS} ms, falling back to treeKill (PID=${enginePid})`,
            );
            fallbackToTreeKill();
          }, WIN32_GRACEFUL_SHUTDOWN_TIMEOUT_MS);
        });
        return;
      }

      fallbackToTreeKill();
    });
  }

  /**
   * エンジンを再起動する。
   */
  async restartEngine(engineId: EngineId) {
    // すでに同じエンジンの再起動が進行中であれば、多重起動を防ぐため進行中の Promise を共有する
    const existingRestartPromise = this.restartingEnginePromises[engineId];
    if (existingRestartPromise != undefined) {
      log.info(
        `ENGINE ${engineId}: Restart already in progress, waiting for existing restart`,
      );
      await existingRestartPromise;
      return;
    }

    // FIXME: killEngine関数を使い回すようにする
    const generation = this.launchGeneration;
    const restartPromise = new Promise<void>((resolve, reject) => {
      const engineProcessContainer: EngineProcessContainer | undefined =
        this.engineProcessContainers[engineId];
      const engineProcess = engineProcessContainer?.engineProcess;

      log.info(
        `ENGINE ${engineId}: Restarting process (last exit code: ${engineProcess?.exitCode}, signal: ${engineProcess?.signalCode})`,
      );

      // エンジンのプロセスがすでに終了している、またはkillされている場合
      const engineExited = engineProcess?.exitCode != undefined;
      const engineKilled = engineProcess?.signalCode != undefined;

      // engineProcess == undefinedの場合true
      if (engineExited || engineKilled) {
        log.info(
          `ENGINE ${engineId}: Process is not started yet or already killed. Starting process...`,
        );

        void this.runEngine(engineId, generation);
        resolve();
        return;
      }

      // エンジンエラー時のエラーウィンドウ抑制用。
      engineProcessContainer.willQuitEngine = true;

      let settled = false;
      let fallbackTimer: ReturnType<typeof setTimeout> | undefined;

      // 「killに使用するコマンドが終了するタイミング」と「OSがプロセスをkillするタイミング」が違うので単純にtreeKillのコールバック関数でrunEngine()を実行すると失敗します。
      // closeイベントはexitイベントよりも後に発火します。
      const restartEngineOnProcessClosedCallback = () => {
        if (settled) return;
        settled = true;
        if (fallbackTimer != undefined) {
          clearTimeout(fallbackTimer);
          fallbackTimer = undefined;
        }
        if (this.launchGeneration !== generation) {
          log.info(
            `ENGINE ${engineId}: Aborted restart because shutdown or reset occurred`,
          );
          resolve();
          return;
        }
        log.info(`ENGINE ${engineId}: Process killed. Restarting process...`);

        void this.runEngine(engineId, generation);
        resolve();
      };

      if (engineProcess == undefined) throw Error("engineProcess == undefined");
      if (engineProcess.pid == undefined)
        throw Error("engineProcess.pid == undefined");
      const enginePid = engineProcess.pid;

      engineProcess.once("close", restartEngineOnProcessClosedCallback);

      const isProcessAlreadyExited = () =>
        engineProcess.exitCode != undefined ||
        engineProcess.signalCode != undefined;

      const fallbackToTreeKill = () => {
        if (settled) return;
        if (isProcessAlreadyExited()) {
          log.info(
            `ENGINE ${engineId}: Process already exited before restart, waiting for close event (PID=${enginePid})`,
          );
          return;
        }
        // treeKillのコールバック関数はコマンドが終了した時に呼ばれます。
        log.info(
          `ENGINE ${engineId}: Killing current process (PID=${enginePid})...`,
        );
        treeKill(enginePid, (error) => {
          // error変数の値がundefined以外であればkillコマンドが失敗したことを意味します。
          if (error != undefined && !settled) {
            if (isProcessAlreadyExited()) {
              log.info(
                `ENGINE ${engineId}: Process exited during treeKill before restart, waiting for close event (PID=${enginePid})`,
              );
              return;
            }
            settled = true;
            log.error(`ENGINE ${engineId}: Failed to kill process`);
            log.error(error);

            // kill 失敗時は close イベントが発火せず once listener が残るため、
            // listener を削除して ENGINE の意図しない再起動を防止する
            engineProcess.removeListener(
              "close",
              restartEngineOnProcessClosedCallback,
            );

            reject(error);
          }
        });
      };

      if (process.platform === "win32") {
        const { promise: ctrlCPromise, isDuplicate } = sendWin32CtrlCOnce(
          engineProcess,
          enginePid,
        );
        void ctrlCPromise.then((sent) => {
          if (settled) return;
          if (!sent) {
            fallbackToTreeKill();
            return;
          }
          if (!isDuplicate) {
            log.info(
              `ENGINE ${engineId}: Sent CTRL_C_EVENT for graceful restart (PID=${enginePid})`,
            );
          }
          fallbackTimer = setTimeout(() => {
            if (settled) return;
            log.warn(
              `ENGINE ${engineId}: Graceful shutdown timed out before restart after ${WIN32_GRACEFUL_SHUTDOWN_TIMEOUT_MS} ms, falling back to treeKill (PID=${enginePid})`,
            );
            fallbackToTreeKill();
          }, WIN32_GRACEFUL_SHUTDOWN_TIMEOUT_MS);
        });
        return;
      }

      fallbackToTreeKill();
    });

    this.restartingEnginePromises[engineId] = restartPromise;
    try {
      await restartPromise;
    } finally {
      if (this.restartingEnginePromises[engineId] === restartPromise) {
        delete this.restartingEnginePromises[engineId];
      }
    }
  }
}

let manager: EngineProcessManager | undefined;

export function initializeEngineProcessManager(payload: {
  onEngineProcessError: (engineInfo: EngineInfo, error: Error) => void;
}) {
  manager = new EngineProcessManager(payload);
}

export function getEngineProcessManager() {
  if (manager == undefined) {
    throw new Error("EngineProcessManager is not initialized");
  }
  return manager;
}
