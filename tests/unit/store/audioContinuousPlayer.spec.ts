import { describe, expect, test } from "vitest";
import { ContinuousPlayer } from "@/store/audioContinuousPlayer";
import { AudioKey } from "@/type/preload";

const audioKey1 = AudioKey("00000000-0000-0000-0000-000000000001");
const audioKey2 = AudioKey("00000000-0000-0000-0000-000000000002");

// 修正前は失敗時に playUntilComplete() が永久に解決しなかったため、短いタイムアウトで検出する
const TEST_TIMEOUT_MS = 1000;

describe("ContinuousPlayer", () => {
  test(
    "すべての音声を生成できたときは順番に再生して完了する",
    async () => {
      const playedAudioKeys: AudioKey[] = [];
      const player = new ContinuousPlayer([audioKey1, audioKey2], {
        generateAudio: async () => new Blob(),
        playAudioBlob: async ({ audioKey }) => {
          playedAudioKeys.push(audioKey);
          return true;
        },
      });

      await expect(player.playUntilComplete()).resolves.toBeUndefined();
      expect(playedAudioKeys).toEqual([audioKey1, audioKey2]);
    },
    TEST_TIMEOUT_MS,
  );

  test(
    "再生中に後続の音声の生成に失敗したら、再生中の音声を流し終えてから例外を返す",
    async () => {
      const generationError = new Error("Response returned an error code");
      const playedAudioKeys: AudioKey[] = [];
      const player = new ContinuousPlayer([audioKey1, audioKey2], {
        generateAudio: async ({ audioKey }) => {
          if (audioKey === audioKey2) throw generationError;
          return new Blob();
        },
        playAudioBlob: async ({ audioKey }) => {
          playedAudioKeys.push(audioKey);
          return true;
        },
      });

      await expect(player.playUntilComplete()).rejects.toBe(generationError);
      expect(playedAudioKeys).toEqual([audioKey1]);
    },
    TEST_TIMEOUT_MS,
  );

  test(
    "最初の音声の生成に失敗したら、生成待ちを終えてから例外を返す",
    async () => {
      const generationError = new Error("audioQuery is not defined for audioItem");
      const player = new ContinuousPlayer([audioKey1, audioKey2], {
        generateAudio: async () => {
          throw generationError;
        },
        playAudioBlob: async () => true,
      });
      const waitEndedAudioKeys: AudioKey[] = [];
      player.addEventListener("waitend", (e) => {
        waitEndedAudioKeys.push(e.audioKey);
      });

      await expect(player.playUntilComplete()).rejects.toBe(generationError);
      // 生成待ちの表示 (プログレスと生成中の目印) が残らないように waitend を発行する
      expect(waitEndedAudioKeys).toEqual([audioKey1]);
    },
    TEST_TIMEOUT_MS,
  );

  test(
    "再生に失敗したら例外を返す",
    async () => {
      const playError = new Error("accentPhraseOffsets.length === 0");
      const player = new ContinuousPlayer([audioKey1], {
        generateAudio: async () => new Blob(),
        playAudioBlob: async () => {
          throw playError;
        },
      });

      await expect(player.playUntilComplete()).rejects.toBe(playError);
    },
    TEST_TIMEOUT_MS,
  );
});
