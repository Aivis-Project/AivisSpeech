import fs from "fs";
import { uuid4 } from "@/helpers/random";
import { createLogger } from "@/helpers/log";

const log = createLogger("fileHelper");

/**
 * 書き込みに失敗したときにファイルが消えないように、
 * tmpファイル書き込み後、保存先ファイルに上書きする
 */
export function writeFileSafely(
  path: string,
  data: string | NodeJS.ArrayBufferView,
) {
  const tmpPath = `${path}-${uuid4()}.tmp`;

  try {
    fs.writeFileSync(tmpPath, data, { flag: "wx" });
    try {
      fs.renameSync(tmpPath, path);
    } catch (error) {
      // AivisSpeech: 同じフォルダ内の rename が EXDEV で失敗し、設定ファイルを一切保存できなくなる Windows 環境があるため、
      // コピーで上書きしてから tmp ファイルを削除する
      // Windows の rename (MoveFileEx) が EXDEV (ERROR_NOT_SAME_DEVICE) を返すのは、移動元と移動先が別のボリュームにあるときだけ
      // フォルダごと RAM ディスクや別のドライブに置いただけなら両方が同じボリュームになるので、この失敗は起きない
      // 新しく作ったファイルの書き込みだけを別のボリュームへ振り向けるソフト (SSD の延命や RAM ディスク系のソフト、
      // サンドボックスや再起動で元の状態に戻す書き込みの仮想化ソフトなど) が入っており、作ったばかりの tmp ファイルだけが
      // 別のボリュームに置かれた環境と推定している (Sentry の報告は1台だけで、どのソフトかは特定できていない)
      if ((error as NodeJS.ErrnoException).code !== "EXDEV") {
        throw error;
      }
      fs.copyFileSync(tmpPath, path);
      fs.unlinkSync(tmpPath);
    }
  } catch (error) {
    if (fs.existsSync(tmpPath)) {
      void fs.promises.unlink(tmpPath).catch((reason) => {
        log.warn("Failed to remove %s\n  %o", tmpPath, reason);
      });
    }
    throw error;
  }
}
