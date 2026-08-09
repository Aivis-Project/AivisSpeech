import { execSync, spawn, spawnSync, ChildProcess } from "child_process";
import path from "path";
import fs from "fs";
import os from "os";
import treeKill from "tree-kill";

import { app, dialog } from "electron"; // FIXME: ここでelectronをimportするのは良くない

import {
  findAltPort,
  getPidFromPort,
  getProcessNameFromPid,
  type HostInfo,
  isAssignablePort,
} from "../portHelper";

import { getConfigManager } from "../electronConfig";
import { getEngineInfoManager } from "./engineInfoManager";
import { EngineId, EngineInfo } from "@/type/preload";
import { createLogger } from "@/helpers/log";

const log = createLogger("EngineProcessManager");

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
    const engineInfos = this.engineInfoManager.fetchEngineInfos();
    log.info(`Starting ${engineInfos.length} engine/s...`);

    for (const engineInfo of engineInfos) {
      log.info(`ENGINE ${engineInfo.uuid}: Start launching`);
      await this.runEngine(engineInfo.uuid);
    }
  }

  /**
   * エンジンを起動する。
   */
  async runEngine(engineId: EngineId): Promise<void> {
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

    if (!(engineId in this.engineProcessContainers)) {
      this.engineProcessContainers[engineId] = { willQuitEngine: false };
    }
    const engineProcessContainer = this.engineProcessContainers[engineId];
    engineProcessContainer.willQuitEngine = false;

    const engineSetting = this.configManager.get("engineSettings")[engineId];
    if (engineSetting == undefined)
      throw new Error(`No such engineSetting: engineId == ${engineId}`);

    const useGpu = engineSetting.useGpu;
    log.info(`ENGINE ${engineId} mode: ${useGpu ? "GPU" : "CPU"}`);

    // [Linux Fork] LinuxではDocker経由の公式Engineに固定ポート10101で接続するため、
    // 本家のポート探索ロジックを経由せず専用の起動処理に分岐する
    if (process.platform === "linux") {
      return this.runLinuxDockerEngine(engineId, engineInfo, useGpu, engineProcessContainer);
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
      const pid = await getPidFromPort(engineHostInfo);
      if (pid != undefined) {
        const processName = await getProcessNameFromPid(engineHostInfo, pid);
        log.warn(
          `ENGINE ${engineId}: Port ${port} has already been assigned by ${processName ?? "(not found)"} (pid=${pid})`,
        );
      } else {
        log.warn(`ENGINE ${engineId}: Port ${port} was unavailable`);
      }

      const altPort = await findAltPort(port, engineHostInfo.hostname);

      if (altPort == undefined) {
        log.error(`ENGINE ${engineId}: No Alternative Port Found`);
        dialog.showErrorBox(
          `${engineInfo.name} の起動に失敗しました`,
          `${port} 番ポートの代わりに利用可能なポートが見つかりませんでした。PC を再起動してください。`,
        );
        app.exit(1);
        throw new Error("No Alternative Port Found");
      }

      this.engineInfoManager.updateAltPort(engineId, altPort);
      log.warn(
        `ENGINE ${engineId}: Applied Alternative Port: ${port} -> ${altPort}`,
      );

      port = altPort;
    }

    log.info(`ENGINE ${engineId}: Starting process`);

    const enginePath = engineInfo.executionFilePath;
    const args = engineInfo.executionArgs.concat(useGpu ? ["--use_gpu"] : [], [
      "--host",
      engineHostInfo.hostname,
      "--port",
      port.toString(),
    ]);

    log.info(`ENGINE ${engineId} path: ${enginePath}`);
    log.info(`ENGINE ${engineId} args: ${JSON.stringify(args)}`);

    const engineProcess = spawn(enginePath, args, {
      cwd: path.dirname(enginePath),
      env: { ...process.env, VV_OUTPUT_LOG_UTF8: "1" },
    });
    engineProcessContainer.engineProcess = engineProcess;

    engineProcess.stdout?.on("data", (data: Buffer) => {
      log.info(`ENGINE ${engineId} STDOUT: ${data.toString("utf-8")}`);
    });

    engineProcess.stderr?.on("data", (data: Buffer) => {
      log.error(`ENGINE ${engineId} STDERR: ${data.toString("utf-8")}`);
    });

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
  * [Linux Fork] Linux環境：Docker経由でAivisSpeech Engineを起動する。
  * AivisSpeech-Engine は Linux では Docker 配布のみが公式サポート対象であり、
  * ポートは 10101 に固定（README記載の公式手順に準拠）。
  */
  private async runLinuxDockerEngine(
    engineId: EngineId,
    engineInfo: EngineInfo,
    useGpu: boolean,
    container: EngineProcessContainer,
  ): Promise<void> {
    // 設定を一度だけ取得（以降、modelsParentPath・ポート決定の両方で使う）
    const linuxEngineSetting = this.configManager.get("linuxEngineSettings");

    // ポート決定
    const internalPort = 10101; // コンテナ内部は常に固定
    const hostPort = linuxEngineSetting.externalPort ?? internalPort;

    // [Linux Fork] ホスト側ポートをデフォルトから変更している場合、
    // altPort機構に登録してエディタ側の接続先をhostPortへ向ける
    if (linuxEngineSetting.externalPort != undefined) {
      this.engineInfoManager.updateAltPort(engineId, linuxEngineSetting.externalPort);
      log.info(`ENGINE ${engineId}: Using custom external port: ${hostPort}`);
    }

    // modelsParentPath 解決（既存コード）
    let modelsParentPath = linuxEngineSetting.modelsParentPath;
    if (!modelsParentPath || modelsParentPath.trim() === "") {
      modelsParentPath = path.join(os.homedir(), ".local", "share", "AivisSpeech-Engine");
      this.configManager.set("linuxEngineSettings", {
        ...linuxEngineSetting,
        modelsParentPath,
      });
      log.info(`ENGINE ${engineId}: modelsParentPath was unset. Resolved to default: ${modelsParentPath}`);
    }

    if (!fs.existsSync(modelsParentPath)) {
      fs.mkdirSync(modelsParentPath, { recursive: true });
    }

    const cpuNumThreads =
      linuxEngineSetting.cpuNumThreads ??
      Math.max(1, Math.floor(os.cpus().length / 2));

    const loadAllModels = linuxEngineSetting.loadAllModels;
    const autoUpdate = linuxEngineSetting.autoUpdate;

    const containerName = `aivisspeech-engine-${engineId}`;

    // 前回異常終了したコンテナが残っていれば削除しておく
    const rmResult = spawnSync("docker", ["rm", "-f", containerName]);
    if (rmResult.error) {
      log.warn(`ENGINE ${engineId}: Failed to remove stale container: ${rmResult.error.message}`);
    }

    const targetImage = useGpu
      ? "ghcr.io/aivis-project/aivisspeech-engine:nvidia-latest"
      : "ghcr.io/aivis-project/aivisspeech-engine:cpu-latest";
    const opponentImage = useGpu
      ? "ghcr.io/aivis-project/aivisspeech-engine:cpu-latest"
      : "ghcr.io/aivis-project/aivisspeech-engine:nvidia-latest";

    // [Linux Fork] GPU/CPUは頻繁に切り替えない前提のため、使わない方のイメージ（数GB規模）を
    // ディスク容量削減のためバックグラウンドで削除する。アプリの起動速度には影響させない。
    const rmiProcess = spawn("docker", ["rmi", opponentImage]);
    rmiProcess.stderr?.on("data", (data: Buffer) => {
      // 未ダウンロード（そもそも存在しない）場合もここに来るが、実害はないためinfoログに留める
      log.info(`ENGINE ${engineId}: docker rmi ${opponentImage}: ${data.toString("utf-8").trim()}`);
    });
    rmiProcess.on("error", (err) => {
      log.warn(`ENGINE ${engineId}: Failed to spawn docker rmi: ${err.message}`);
    });

    const dockerArgs = [
      "run", "--rm",
      "--name", containerName,
      "-p", `${hostPort}:${internalPort}`,
      "-v", `${modelsParentPath}:/home/user/.local/share/AivisSpeech-Engine-Dev`,
      "-e", "VV_OUTPUT_LOG_UTF8=1",
      "-e", `VV_HOST=0.0.0.0`,
      "-e", `VV_PORT=${internalPort}`,
      "-e", `VV_CPU_NUM_THREADS=${cpuNumThreads}`,
      "--pull", autoUpdate ? "always" : "never",
    ];

    if (useGpu) {
      dockerArgs.push("--gpus", "all");
    }

    dockerArgs.push(targetImage);
    // [Linux Fork] 公式イメージのentrypoint.shは、docker run に引数を1つでも追加すると
    // デフォルトCMD(内部のgosu/poetry起動コマンド)を丸ごと上書きしてしまう仕様になっている
    // （検証済み: "--load_all_models" だけを渡すと `exec: --: invalid option` で失敗する）。
    // そのため、引数を渡す場合は起動コマンド全体を明示的に組み立てる必要がある。
    const engineCommand = [
      "gosu", "user", "/opt/python/bin/poetry", "run", "python", "./run.py",
      "--host", "0.0.0.0",
      "--port", String(internalPort),
    ];
    if (loadAllModels) {
      engineCommand.push("--load_all_models");
    }
    dockerArgs.push(...engineCommand);

    const engineProcess = spawn("docker", dockerArgs, { env: { ...process.env } });
    container.engineProcess = engineProcess;

    // [Linux Fork] 起動処理中にkillEngine()が呼ばれていた場合、即座に停止する
    if (container.willQuitEngine) {
      log.info(`ENGINE ${engineId}: Quit was requested during startup. Stopping immediately.`);
      spawnSync("docker", ["stop", containerName]);
      return;
    }

    let isDockerClosedImmediately = false;
    let dockerExitCode: number | null = null;
    let errorNotified = false;

    engineProcess.stdout?.on("data", (data: Buffer) => {
      log.info(`ENGINE ${engineId} DOCKER_STDOUT: ${data.toString("utf-8")}`);
    });
    engineProcess.stderr?.on("data", (data: Buffer) => {
      log.error(`ENGINE ${engineId} DOCKER_STDERR: ${data.toString("utf-8")}`);
    });
    engineProcess.on("close", (code, signal) => {
      log.info(`ENGINE ${engineId}: Docker container terminated. code=${code}, signal=${signal}`);
      isDockerClosedImmediately = true;
      dockerExitCode = code;

      const stopResult = spawnSync("docker", ["stop", containerName]);
      if (stopResult.error) {
        log.warn(`ENGINE ${engineId}: Failed to stop container: ${stopResult.error.message}`);
      }

      if (!container.willQuitEngine) {
        const errorMessage = "音声合成エンジンが異常終了しました。音声合成エンジンを再起動してください。";
        if (!errorNotified) {
          errorNotified = true;
          this.onEngineProcessError(engineInfo, new Error(errorMessage));
        }
      }
    });

    return new Promise<void>((resolve, reject) => {
      setTimeout(() => {
        if (isDockerClosedImmediately) {
          log.error(`ENGINE ${engineId}: Docker container failed to launch.`);
          dialog.showErrorBox(
            "音声合成エンジンの起動に失敗しました",
            `指定されたポート (${hostPort}番) にてエンジンが起動できませんでした。\n他アプリや別のDockerコンテナが同じポートを使用していないか確認してください。`,
          );
          reject(new Error(`Docker container exited immediately with code ${dockerExitCode}`));
        } else {
          log.info(`ENGINE ${engineId}: Docker container stable after 3 seconds.`);
          resolve();
        }
      }, 3000);
    });
  }

  /**
   * Windows/macOS用：外部設定ファイル連動型・ローカルプロセス起動処理
   */
  private async runWindowsMacLocalEngine(
    engineId: EngineId,
    engineInfo: EngineInfo,
    port: number,
    useGpu: boolean,
    modelsParentPath: string,
    cpuNumThreads: number,
    loadAllModels: boolean,
    container: EngineProcessContainer
  ): Promise<void> {
    log.info(`ENGINE ${engineId}: Starting local process for Windows/macOS`);

    // Windows/Macのローカルビルド版Engineは、その親階層の直下のフォルダ等に実行ファイル（AivisSpeech-Engine.exeなど）が
    // 配置されるため、JSON指定がある場合はその親階層をベースに解決し、空文字なら公式のデフォルト位置（executionFilePath）を使用します。
    let enginePath = engineInfo.executionFilePath;
    if (modelsParentPath && modelsParentPath.trim() !== "") {
      const exeFileName = path.basename(engineInfo.executionFilePath);
      enginePath = path.join(modelsParentPath, exeFileName);
    }
    const args = engineInfo.executionArgs.concat(useGpu ? ["--use_gpu"] : [], [
      "--host",
      engineInfo.hostname,
      "--port",
      port.toString(),
      "--cpu_num_threads",
      cpuNumThreads.toString()
    ]);

    // JSONがtrue（先行ロード有効）の場合のみ、公式の起動引数にフラグを追加
    if (loadAllModels) {
      args.push("--load_all_models");
      log.info(`[Fork-Patch] ENGINE ${engineId}: Pre-loading all voice models activated for Windows/macOS.`);
    }

    log.info(`ENGINE ${engineId} path: ${enginePath}`);
    log.info(`ENGINE ${engineId} args: ${JSON.stringify(args)}`);

    const engineProcess = spawn(enginePath, args, {
      cwd: path.dirname(enginePath),
      env: { ...process.env, VV_OUTPUT_LOG_UTF8: "1" },
    });
    container.engineProcess = engineProcess;

    let isProcessClosedImmediately = false;
    let localExitCode: number | null = null;
    let errorNotified = false;
    engineProcess.stdout?.on("data", (data: Buffer) => {
      log.info(`ENGINE ${engineId} STDOUT: ${data.toString("utf-8")}`);
    });
    engineProcess.stderr?.on("data", (data: Buffer) => {
      log.error(`ENGINE ${engineId} STDERR: ${data.toString("utf-8")}`);
    });
    engineProcess.on("error", (err: Error) => {
      log.error(`ENGINE ${engineId} ERROR:`, err);
      if (!errorNotified) {
        errorNotified = true;
        this.onEngineProcessError(engineInfo, err);
      }
    });
    engineProcess.on("close", (code: number | null, signal: string | null) => {
      log.info(`ENGINE ${engineId}: Process terminated due to receipt of signal ${signal}`);
      log.info(`ENGINE ${engineId}: Process exited with code ${code}`);
      isProcessClosedImmediately = true;
      localExitCode = code;
      if (!container.willQuitEngine) {
        const errorMessage = "音声合成エンジンが異常終了しました。音声合成エンジンを再起動してください。";
        if (!errorNotified) {
          errorNotified = true;
          this.onEngineProcessError(engineInfo, new Error(errorMessage));
        }
      }
    });

    // ローカルプロセスが安定起動したかを3秒間見守る
    return new Promise<void>((resolve, reject) => {
      setTimeout(() => {
        if (isProcessClosedImmediately) {
          log.error(`[Fork-Patch] ENGINE ${engineId}: Local process failed to launch immediately.`);
          dialog.showErrorBox(
            "音声合成エンジンの起動に失敗しました",
            `指定されたポート (${port}番) にて内蔵エンジンが起動できませんでした。\n他のアプリケーションが同じポートを既に使用していないか確認してください。`
          );
          reject(new Error(`Local engine process exited immediately with code ${localExitCode}`));
        } else {
          log.info(`[Fork-Patch] ENGINE ${engineId}: Local engine stable after 3 seconds. Connecting...`);
          resolve();
        }
      }, 3000);
    });
  }

  /**
   * 全てのエンジンに対し、各エンジンを終了するPromiseを返す。
   */
  killEngineAll(): Record<EngineId, Promise<void>> {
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
    engineProcessContainer.willQuitEngine = true;

    // [Linux Fork] engineProcessの有無に関わらず、
    // 起動中かもしれないDockerコンテナを念のため強制削除しておく
    const removeLinuxDockerContainerIfNeeded = () => {
      if (process.platform !== "linux") return;
      const containerName = `aivisspeech-engine-${engineId}`;
      const result = spawnSync("docker", ["rm", "-f", containerName]);
      if (result.error) {
        log.warn(`ENGINE ${engineId}: Failed to remove container (may not exist yet): ${result.error.message}`);
      }
    };

    const engineProcess = engineProcessContainer.engineProcess;
    if (engineProcess == undefined) {
      // [Linux Fork] docker run がまだ spawn されていないタイミングでの終了要求。
      // willQuitEngine は既に立てたので runLinuxDockerEngine 側の起動後チェックでも止まるが、
      // 念のためここでも同名コンテナを削除しておく（docker run 実行直後との競合を防ぐ）
      removeLinuxDockerContainerIfNeeded();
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
      log.error(`ENGINE ${engineId}: Process PID is undefined, assuming closed`);
      return undefined;
    }

    return new Promise<void>((resolve, reject) => {
      log.info(`ENGINE ${engineId}: Killing process (PID=${enginePid})`);

      engineProcess.once("close", () => {
        log.info(`ENGINE ${engineId}: Process closed`);
        resolve();
      });

      removeLinuxDockerContainerIfNeeded();

      treeKill(enginePid, (error) => {
        if (error != undefined) {
          log.error(`ENGINE ${engineId}: Error during killing process`);
          reject(error);
        }
      });
    });
  }

  /**
   * エンジンを再起動する。
   */
  async restartEngine(engineId: EngineId) {
    // FIXME: killEngine関数を使い回すようにする
    await new Promise<void>((resolve, reject) => {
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

        void this.runEngine(engineId);
        resolve();
        return;
      }

      // エンジンエラー時のエラーウィンドウ抑制用。
      engineProcessContainer.willQuitEngine = true;

      // 「killに使用するコマンドが終了するタイミング」と「OSがプロセスをkillするタイミング」が違うので単純にtreeKillのコールバック関数でrunEngine()を実行すると失敗します。
      // closeイベントはexitイベントよりも後に発火します。
      const restartEngineOnProcessClosedCallback = () => {
        log.info(`ENGINE ${engineId}: Process killed. Restarting process...`);

        void this.runEngine(engineId);
        resolve();
      };

      if (engineProcess == undefined) throw Error("engineProcess == undefined");
      if (engineProcess.pid == undefined)
        throw Error("engineProcess.pid == undefined");

      engineProcess.once("close", restartEngineOnProcessClosedCallback);

      // treeKillのコールバック関数はコマンドが終了した時に呼ばれます。
      log.info(
        `ENGINE ${engineId}: Killing current process (PID=${engineProcess.pid})...`,
      );
      treeKill(engineProcess.pid, (error) => {
        // error変数の値がundefined以外であればkillコマンドが失敗したことを意味します。
        if (error != undefined) {
          log.error(`ENGINE ${engineId}: Failed to kill process`);
          log.error(error);

          // killに失敗したとき、closeイベントが発生せず、once listenerが消費されない
          // listenerを削除してENGINEの意図しない再起動を防止
          engineProcess.removeListener(
            "close",
            restartEngineOnProcessClosedCallback,
          );

          reject(error);
        }
      });
    });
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
