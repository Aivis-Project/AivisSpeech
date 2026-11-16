import { ActionContext } from "../type";
import { showErrorDialog } from "@/components/Dialog/Dialog";
import { getAppInfos } from "@/domain/appInfo";
import { LatestProjectType } from "@/domain/project/schema";
import { DisplayableError } from "@/helpers/errorHelper";
import path from "@/helpers/path";
import { generateUniqueFilePath } from "@/sing/fileUtils";
import { ResultError } from "@/type/result";

export async function promptProjectSaveFilePath(
  context: ActionContext,
): Promise<string | undefined> {
  let defaultPath = `${context.getters.DEFAULT_PROJECT_FILE_BASE_NAME}.aisp`;

  // AivisSpeech: 保存ダイアログを最後に使ったプロジェクトファイルのフォルダで開き、同名のファイルがあれば連番を付ける
  // テキストから生成したファイル名が以前のプロジェクトと同じになると、新規プロジェクトの保存で以前のプロジェクトを上書きしやすいため
  // ブラウザ版のプロジェクトファイルのパスは絶対パスではないため、従来どおりファイル名だけを渡す
  const [latestProjectFilePath] =
    await context.actions.GET_RECENTLY_USED_PROJECTS();
  if (
    latestProjectFilePath != undefined &&
    path.isAbsolute(latestProjectFilePath)
  ) {
    defaultPath = await generateUniqueFilePath(
      path.join(
        path.dirname(latestProjectFilePath),
        context.getters.DEFAULT_PROJECT_FILE_BASE_NAME,
      ),
      "aisp",
    );
  }

  return await window.backend.showSaveFileDialog({
    title: "プロジェクトファイルの保存",
    name: "AivisSpeech Project file",
    extensions: ["aisp"],
    defaultPath,
  });
}

/**
 * @throws ファイルの保存に失敗した場合
 */
export async function writeProjectFile(
  context: ActionContext,
  filePath: string,
) {
  const appVersion = getAppInfos().version;
  const {
    audioItems,
    audioKeys,
    tpqn,
    tempos,
    timeSignatures,
    tracks,
    trackOrder,
  } = context.state;
  const projectData: LatestProjectType = {
    appVersion,
    talk: {
      audioKeys,
      audioItems,
    },
    song: {
      tpqn,
      tempos,
      timeSignatures,
      tracks: Object.fromEntries(tracks),
      trackOrder,
    },
  };

  const buf = new TextEncoder().encode(JSON.stringify(projectData)).buffer;
  const result = await window.backend.writeFile({
    filePath,
    buffer: new Uint8Array(buf),
  });
  if (!result.ok) {
    throw new DisplayableError("ファイルの保存に失敗しました。", {
      cause: new ResultError(result),
    });
  }
}

export async function executeWritePromiseOrDialog(
  savePromise: Promise<void>,
): Promise<boolean> {
  try {
    await savePromise;
    return true;
  } catch (e) {
    window.backend.logError(e);
    await showErrorDialog("プロジェクトファイルの保存に失敗しました", e);
    return false;
  }
}

export async function markCurrentProjectAsSaved(
  context: ActionContext,
  filePath: string,
) {
  await context.actions.APPEND_RECENTLY_USED_PROJECT({
    filePath,
  });
  context.mutations.SET_SAVED_LAST_COMMAND_IDS(
    context.getters.LAST_COMMAND_IDS,
  );
}
