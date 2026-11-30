/**
 * useNoteExternalUpdate——雙機同篇筆記／日記在線編輯「外部更新非阻斷偵測與四選處理」共用 Hook（第九本第二梯 v1.41 · 2B）。
 *
 * 四處編輯器共用（桌機 NoteContent、桌機 DiaryEntry、手機 MobileNotePage、手機 MobileDiaryEntry）：
 *   1. 以 `lastCommittedRef` ＋ `recentCommitsRef` 精準區分「本機剛送出的存檔回彈」與「外部同步拉進來的實質變更」。
 *   2. 若僅外部 `#荷札`（taggings）變更而內文未變：篇頭荷札小牌自動無感刷新，零干擾。
 *   3. 若未在編輯且無未存本地草稿：直接無感更新本地標題與內文（一併補齊 MobileNotePage 非編輯態不同步缺口）。
 *   4. 若正在聚焦打字或有未送出的本地修改，且遠端標題／內文發生變化：
 *      - 絕不搶走游標或改動正在打字的 `textarea` 內容，並暫停背景自動去抖覆寫遠端 DB；
 *      - 浮現 `<NoteExternalUpdateBar />` 提供「檢視差異 ▾ / 合併兩邊 / 套用新版（附 6 秒 Toast 復原） / 保留這台」；
 *      - 若使用者未點按鈕便直接換頁／離開且本地確有未存修改，自動以 `---` 合併存檔，100% 零掉字。
 */
import { useCallback, useEffect, useRef, useState, type MutableRefObject } from "react";
import {
  isTagOnlyNoteChange,
  mergeExternalNoteTexts,
  normalizeNoteTitle,
  sameNoteSnapshot,
} from "../../domain/syncOutbox";
import { useTagStore } from "../../store/tagStore";
import { useUiStore } from "../../store/uiStore";

export interface NoteTextSnapshot {
  title: string;
  body: string;
}

export interface NoteExternalUpdateState {
  id: string;
  title: string;
  body: string;
  updatedAt: string;
  /** 是否僅有 #荷札 差異、其餘正文一致 */
  tagOnly: boolean;
}

export interface UseNoteExternalUpdateOptions {
  /** 筆記／日記 DB id；新草稿尚未落庫時為 null */
  id: string | null;
  /** Store 目前持有的該篇資料 */
  remote: {
    title: string | null | undefined;
    body: string;
    updatedAt: string | null | undefined;
  } | null;
  /** 編輯器本地 state 目前的即時標題與內文 */
  local: NoteTextSnapshot;
  /** 是否正處於內文編輯態 */
  editing: boolean;
  /** 標題輸入框是否聚焦中 */
  isTitleFocused: () => boolean;
  /** 是否有尚未送出的去抖修改或失敗重試 */
  hasPendingLocalSave: () => boolean;
  /** 偵測到外部衝突時立即取消背景去抖計時器，防止自動覆寫遠端新版 */
  cancelPendingSave: () => void;
  /** 套用文字至編輯器本地 state（含同步更新元件內部 ref） */
  applyLocal: (next: NoteTextSnapshot) => void;
  /** 寫入指定 id 的筆記／日記（供合併兩邊／套用新版／保留這台／復原使用） */
  persistSnapshot: (targetId: string, next: NoteTextSnapshot) => Promise<boolean>;
}

export interface UseNoteExternalUpdateResult {
  externalUpdate: NoteExternalUpdateState | null;
  /** 同步旗標：為 true 期間編輯器暫停背景自動去抖覆寫與失焦洗畫面 */
  hasConflictRef: MutableRefObject<boolean>;
  /** 本機送出存檔時呼叫，登記本機剛提交的快照以識別回彈 */
  recordLocalCommit: (snap: NoteTextSnapshot) => void;
  /** 合併兩邊（以 `---` 將遠端新版溫和附加於本機內文下方並存檔，零掉字） */
  mergeBoth: () => Promise<void>;
  /** 套用另一台的新版（附 6 秒 Toast「復原」還原剛才的本地草稿） */
  applyRemote: () => Promise<void>;
  /** 保留這台目前版本並立即寫入 */
  keepLocal: () => Promise<void>;
  /** 換頁／返回／卸載前的安全收尾：若有未決衝突且本地有未存草稿，自動零掉字合併 */
  resolveOnLeaveIfNeeded: () => Promise<void>;
}

const MAX_RECENT_COMMITS = 16;

export function useNoteExternalUpdate({
  id,
  remote,
  local,
  editing,
  isTitleFocused,
  hasPendingLocalSave,
  cancelPendingSave,
  applyLocal,
  persistSnapshot,
}: UseNoteExternalUpdateOptions): UseNoteExternalUpdateResult {
  const [externalUpdate, setExternalUpdate] = useState<NoteExternalUpdateState | null>(null);

  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const trackedIdRef = useRef<string | null>(null);
  const lastCommittedRef = useRef<NoteTextSnapshot>({
    title: normalizeNoteTitle(remote?.title ?? local.title),
    body: remote?.body ?? local.body,
  });
  const recentCommitsRef = useRef<NoteTextSnapshot[]>([lastCommittedRef.current]);
  const hasConflictRef = useRef(false);
  const conflictRef = useRef<NoteExternalUpdateState | null>(null);

  // 最新閉包參照（讓非同步動作與 unmount 收尾永遠拿到最新值）
  const latestLocalRef = useRef<NoteTextSnapshot>(local);
  latestLocalRef.current = local;
  const editingRef = useRef(editing);
  editingRef.current = editing;
  const callbacksRef = useRef({
    isTitleFocused,
    hasPendingLocalSave,
    cancelPendingSave,
    applyLocal,
    persistSnapshot,
  });
  callbacksRef.current = {
    isTitleFocused,
    hasPendingLocalSave,
    cancelPendingSave,
    applyLocal,
    persistSnapshot,
  };

  const pushRecentCommit = useCallback((snap: NoteTextSnapshot) => {
    const norm: NoteTextSnapshot = {
      title: normalizeNoteTitle(snap.title),
      body: snap.body,
    };
    const list = recentCommitsRef.current;
    if (!list.some((x) => sameNoteSnapshot(x, norm))) {
      list.push(norm);
      if (list.length > MAX_RECENT_COMMITS) list.shift();
    }
    // 新建草稿首次存檔時 store 會裁掉尾端空白，一併記入回彈白名單避免誤判為外部修改
    const trimmedBody = snap.body.replace(/\s+$/, "");
    if (trimmedBody !== snap.body) {
      const trimmedSnap = { title: norm.title, body: trimmedBody };
      if (!list.some((x) => sameNoteSnapshot(x, trimmedSnap))) {
        list.push(trimmedSnap);
        if (list.length > MAX_RECENT_COMMITS) list.shift();
      }
    }
  }, []);

  const recordLocalCommit = useCallback(
    (snap: NoteTextSnapshot) => {
      const norm: NoteTextSnapshot = {
        title: normalizeNoteTitle(snap.title),
        body: snap.body,
      };
      lastCommittedRef.current = norm;
      pushRecentCommit(norm);
    },
    [pushRecentCommit],
  );

  const clearConflict = useCallback(() => {
    hasConflictRef.current = false;
    conflictRef.current = null;
    if (mountedRef.current) setExternalUpdate(null);
  }, []);

  // 切換筆記 id（或新草稿首次落庫取得 id）時對齊基準快照
  if (trackedIdRef.current !== id) {
    const wasDraft = trackedIdRef.current === null && id !== null;
    trackedIdRef.current = id;
    const base: NoteTextSnapshot = wasDraft
      ? {
          title: normalizeNoteTitle(local.title),
          body: local.body,
        }
      : {
          title: normalizeNoteTitle(remote?.title ?? local.title),
          body: remote?.body ?? local.body,
        };
    lastCommittedRef.current = base;
    recentCommitsRef.current = [base];
    if (wasDraft && remote) {
      pushRecentCommit({ title: remote.title ?? "", body: remote.body });
    }
    hasConflictRef.current = false;
    conflictRef.current = null;
    if (externalUpdate !== null) {
      setExternalUpdate(null);
    }
  }

  const remoteTitle = remote?.title ?? "";
  const remoteBody = remote?.body ?? "";
  const remoteUpdatedAt = remote?.updatedAt ?? "";
  const hasRemote = remote !== null && id !== null;

  useEffect(() => {
    if (!hasRemote || !id || trackedIdRef.current !== id) return;
    const incoming: NoteTextSnapshot = {
      title: remoteTitle,
      body: remoteBody,
    };

    // 1. 本機剛送出的存檔回彈 ⇒ 更新基準後直接忽略
    if (
      sameNoteSnapshot(incoming, lastCommittedRef.current) ||
      recentCommitsRef.current.some((c) => sameNoteSnapshot(incoming, c))
    ) {
      lastCommittedRef.current = {
        title: normalizeNoteTitle(incoming.title),
        body: incoming.body,
      };
      return;
    }

    // 若遠端內容已與目前本地畫面完全相同 ⇒ 對齊基準並收起提示條
    if (sameNoteSnapshot(incoming, latestLocalRef.current)) {
      recordLocalCommit(incoming);
      if (hasConflictRef.current) clearConflict();
      return;
    }

    // 確保荷札索引同步跟上（若外部改了荷札，篇頭荷札小牌可即時無感刷新）
    void useTagStore.getState().loadIndex();

    const { isTitleFocused: checkTitleFocus, hasPendingLocalSave: checkPending, cancelPendingSave: stopTimer, applyLocal: setLocal } =
      callbacksRef.current;

    const dirty = checkPending() || !sameNoteSnapshot(latestLocalRef.current, lastCommittedRef.current);
    const activeFocus = editingRef.current || checkTitleFocus();

    // 2. 未在編輯且無未存本地草稿（且目前無未決衝突）⇒ 無感更新本地標題與內文
    if (!activeFocus && !dirty && !hasConflictRef.current) {
      recordLocalCommit(incoming);
      setLocal(incoming);
      return;
    }

    // 3. 正在聚焦打字或有未存本地草稿 ⇒ 暫停背景去抖自動覆寫，溫和浮現非阻斷提示條（絕不動 textarea 與游標）
    stopTimer();
    hasConflictRef.current = true;
    const nextState: NoteExternalUpdateState = {
      id,
      title: incoming.title,
      body: incoming.body,
      updatedAt: remoteUpdatedAt,
      tagOnly: isTagOnlyNoteChange(latestLocalRef.current, incoming),
    };
    conflictRef.current = nextState;
    setExternalUpdate(nextState);
  }, [hasRemote, id, remoteTitle, remoteBody, remoteUpdatedAt, recordLocalCommit, clearConflict]);

  const mergeBoth = useCallback(async () => {
    const cur = conflictRef.current;
    if (!cur) return;
    const targetId = cur.id;
    const merged = mergeExternalNoteTexts(latestLocalRef.current, {
      title: cur.title,
      body: cur.body,
    });
    callbacksRef.current.cancelPendingSave();
    clearConflict();
    recordLocalCommit(merged);
    callbacksRef.current.applyLocal(merged);
    const ok = await callbacksRef.current.persistSnapshot(targetId, merged);
    if (ok) {
      await useTagStore.getState().syncNoteTags(targetId, merged.body);
      useUiStore.getState().showToast({ message: "已合併兩邊內容並存檔" });
    }
  }, [clearConflict, recordLocalCommit]);

  const applyRemote = useCallback(async () => {
    const cur = conflictRef.current;
    if (!cur) return;
    const targetId = cur.id;
    const prevLocal: NoteTextSnapshot = { ...latestLocalRef.current };
    const nextRemote: NoteTextSnapshot = { title: cur.title, body: cur.body };
    const hadDiff = !sameNoteSnapshot(prevLocal, nextRemote);

    callbacksRef.current.cancelPendingSave();
    clearConflict();
    recordLocalCommit(nextRemote);
    callbacksRef.current.applyLocal(nextRemote);
    await callbacksRef.current.persistSnapshot(targetId, nextRemote);
    await useTagStore.getState().syncNoteTags(targetId, nextRemote.body);

    useUiStore.getState().showToast(
      {
        message: "已套用另一台的新版內容",
        ...(hadDiff
          ? {
              actionLabel: "復原",
              onAction: () => {
                if (mountedRef.current && trackedIdRef.current === targetId) {
                  recordLocalCommit(prevLocal);
                  callbacksRef.current.applyLocal(prevLocal);
                }
                void callbacksRef.current.persistSnapshot(targetId, prevLocal).then((ok) => {
                  if (ok) void useTagStore.getState().syncNoteTags(targetId, prevLocal.body);
                });
              },
            }
          : {}),
      },
      6_000,
    );
  }, [clearConflict, recordLocalCommit]);

  const keepLocal = useCallback(async () => {
    const cur = conflictRef.current;
    if (!cur) return;
    const targetId = cur.id;
    const curLocal: NoteTextSnapshot = { ...latestLocalRef.current };
    callbacksRef.current.cancelPendingSave();
    clearConflict();
    recordLocalCommit(curLocal);
    const ok = await callbacksRef.current.persistSnapshot(targetId, curLocal);
    if (ok) {
      await useTagStore.getState().syncNoteTags(targetId, curLocal.body);
      useUiStore.getState().showToast({ message: "已保留這台裝置的版本並存檔" });
    }
  }, [clearConflict, recordLocalCommit]);

  const resolveOnLeaveIfNeeded = useCallback(async () => {
    const cur = conflictRef.current;
    if (!hasConflictRef.current || !cur) return;
    const targetId = cur.id;
    const curLocal: NoteTextSnapshot = { ...latestLocalRef.current };
    const committed = lastCommittedRef.current;

    callbacksRef.current.cancelPendingSave();
    hasConflictRef.current = false;
    conflictRef.current = null;

    // 若本地其實沒有未送出的修改（只是剛聚焦在打字框），保留遠端新版即可
    if (sameNoteSnapshot(curLocal, committed) || sameNoteSnapshot(curLocal, cur)) {
      return;
    }

    // 本地確有未送出的修改且尚未點選處理便離開 ⇒ 自動以 `---` 合併存檔，確保 100% 零掉字
    const merged = mergeExternalNoteTexts(curLocal, { title: cur.title, body: cur.body });
    recordLocalCommit(merged);
    if (mountedRef.current && trackedIdRef.current === targetId) {
      callbacksRef.current.applyLocal(merged);
    }
    const ok = await callbacksRef.current.persistSnapshot(targetId, merged);
    if (ok) {
      await useTagStore.getState().syncNoteTags(targetId, merged.body);
      useUiStore.getState().showToast({ message: "已自動合併這台與另一台的修改，避免內容遺失" });
    }
  }, [recordLocalCommit]);

  return {
    externalUpdate,
    hasConflictRef,
    recordLocalCommit,
    mergeBoth,
    applyRemote,
    keepLocal,
    resolveOnLeaveIfNeeded,
  };
}
