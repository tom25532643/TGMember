import { useEffect, useMemo, useRef, useState } from "react";
import Ionicons from "@expo/vector-icons/Ionicons";
import {
  ActivityIndicator,
  Alert,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";

import { resolveScreen, Screen } from "../../auth/authMachine";
import {
  getAuthState,
  sendPhone,
  sendCode,
  sendPassword,
  loadSupergroups,
  loadAdminSupergroups,
  getAllMembers,
  sendToSupergroupMembers,
  getFolders,
  sendFolder,
  previewFolderSend,
} from "../../api/tdlib";
import { storage, STORAGE_KEYS } from "../../api/storage";
import {
  syncTelegramMemberExpirations,
  updateTelegramMemberExpiration,
  updateMemberLoginKey,
} from "../../api/crm";

const FOREVER_DATE = "2099-12-31";
const MEMBER_PAGE_SIZE = 50;
const expirationActions = [
  { action: "one-month", label: "+1 個月" },
  { action: "three-months", label: "+3 個月" },
  { action: "forever", label: "永久" },
  { action: "clear", label: "清除" },
] as const;

type Directory = "folder" | "audience" | "memberManagement";
const directories = {
  folder: { label: "盒子", load: getFolders },
  audience: { label: "群組", load: loadSupergroups },
  memberManagement: { label: "可管理群組", load: loadAdminSupergroups },
};
const LIST_TTL = 60_000;
type ListState = "loading" | "ready" | "error";


function groupDescription(group: any) {
  const status = group.my_status?.["@type"] ?? group.my_status;
  const role = status === "chatMemberStatusCreator" || status === "creator" ? "擁有者"
    : status === "chatMemberStatusAdministrator" || status === "admin" ? "管理員" : "";
  return [group.is_channel ? "頻道" : "群組", role, `ID ${group.chat_id ?? group.id}`].filter(Boolean).join(" · ");
}

export default function IndexScreen() {
  const [screen, setScreen] = useState<Screen>("checking");
  const [loginKey, setLoginKey] = useState("");
  const [userId, setUserId] = useState("");
  const [phone, setPhone] = useState("");
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [newLoginKey, setNewLoginKey] = useState("");

  const [groups, setGroups] = useState<any[]>([]);
  const [selectedGroup, setSelectedGroup] = useState<any>(null);
  const [messageText, setMessageText] = useState("");
  const [maxCount, setMaxCount] = useState("1");
  const [logs, setLogs] = useState<string[]>([]);
  const [sending, setSending] = useState(false);

  const [managedGroups, setManagedGroups] = useState<any[]>([]);
  const [selectedManagedGroup, setSelectedManagedGroup] = useState<any>(null);
  const [managedMembers, setManagedMembers] = useState<any[]>([]);
  const [expirationRecords, setExpirationRecords] = useState<Record<string, any>>({});
  const [groupSearch, setGroupSearch] = useState("");
  const [memberFailed, setMemberFailed] = useState(false);
  const [memberSearch, setMemberSearch] = useState("");
  const [memberStatusFilter, setMemberStatusFilter] = useState("all");
  const [memberLogs, setMemberLogs] = useState<string[]>([]);
  const [memberLoading, setMemberLoading] = useState(false);
  const [memberVisibleLimit, setMemberVisibleLimit] = useState(MEMBER_PAGE_SIZE);
  const updatingRef = useRef(new Set<string>());
  const [updating, setUpdating] = useState<Set<string>>(new Set());
  const memberRequestSeq = useRef(0);
  const selectedManagedGroupIdRef = useRef<string | null>(null);

  const [folders, setFolders] = useState<any[]>([]);
  const [selectedFolder, setSelectedFolder] = useState<any>(null);
  const [folderChats, setFolderChats] = useState<any[]>([]);
  const [selectedFolderChatIds, setSelectedFolderChatIds] = useState<
    Record<string, boolean>
  >({});
  const [folderLogs, setFolderLogs] = useState<string[]>([]);
  const [folderSending, setFolderSending] = useState(false);

  const folderRequestSeq = useRef(0);
  const selectedFolderIdRef = useRef<number | null>(null);

  const [folderDraft, setFolderDraft] = useState("");
  const [previewFailed, setPreviewFailed] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const [listState, setListState] = useState<Partial<Record<Directory, ListState>>>({});
  const pending = useRef(new Set<Directory>());
  const refreshed = useRef<Partial<Record<Directory, number>>>({});

  function openDirectory(kind: Directory) {
    setScreen(kind);
    if ((kind === "folder" && (folderSending || previewing)) ||
        (kind === "audience" && sending) ||
        (kind === "memberManagement" && memberLoading)) return;
    const last = refreshed.current[kind];
    if (!last || Date.now() - last >= LIST_TTL) void refreshDirectory(kind);
  }

  async function refreshDirectory(kind: Directory) {
    if (pending.current.has(kind)) return;
    pending.current.add(kind);
    setListState(prev => ({ ...prev, [kind]: "loading" }));
    try {
      const response: any = await directories[kind].load(userId);
      const items = Array.isArray(response) ? response : response?.data ?? response?.result;
      if (!Array.isArray(items)) throw new Error("清單格式錯誤");
      if (kind === "folder") {
        setFolders(items);
        handleSelectFolder(null);
        setFolderLogs([`已載入 ${items.length} 個盒子。`]);
      } else if (kind === "audience") {
        setGroups(items);
        setSelectedGroup(null);
        log(`已載入 ${items.length} 個群組。`);
      } else {
        memberRequestSeq.current += 1;
        selectedManagedGroupIdRef.current = null;
        setMemberLoading(false);
        setMemberVisibleLimit(MEMBER_PAGE_SIZE);
        setManagedGroups(items);
        setSelectedManagedGroup(null);
        setManagedMembers([]);
        setExpirationRecords({});
        setMemberLogs([`已載入 ${items.length} 個可管理群組。`]);
      }
      refreshed.current[kind] = Date.now();
      setListState(prev => ({ ...prev, [kind]: "ready" }));
    } catch {
      delete refreshed.current[kind];
      setListState(prev => ({ ...prev, [kind]: "error" }));
    } finally {
      pending.current.delete(kind);
    }
  }


  const log = (msg: string) => setLogs((current) => [...current, msg]);
  const flog = (msg: string) => setFolderLogs((current) => [...current, msg]);

  const mlog = (msg: string) => setMemberLogs((current) => [...current, msg]);

  function todayDateOnly() {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), now.getDate());
  }

  function dateOnly(value: string) {
    const [year, month, day] = value.split("-").map(Number);
    return new Date(year, month - 1, day);
  }

  function renewalDate(expiration: string | null, months: 1 | 3) {
    const today = todayDateOnly();
    const previous = expiration ? dateOnly(expiration) : today;
    const base = previous > today ? previous : today;
    const year = base.getFullYear();
    const targetMonth = base.getMonth() + months;
    const lastDay = new Date(year, targetMonth + 1, 0).getDate();
    const result = new Date(year, targetMonth, Math.min(base.getDate(), lastDay));
    // Keep the local calendar date; UTC conversion can shift it back one day.
    const month = String(result.getMonth() + 1).padStart(2, "0");
    const day = String(result.getDate()).padStart(2, "0");
    return `${result.getFullYear()}-${month}-${day}`;
  }

  function calendarDay(date: Date) {
    // Compare local calendar dates independently of daylight-saving transitions.
    return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86400000;
  }

  function expirationInfo(record: any, today: number) {
    const expiration = record?.expiration_date;
    if (!expiration) return { status: "unset", days: null };
    if (expiration === FOREVER_DATE) return { status: "forever", days: null };
    const days = calendarDay(dateOnly(expiration)) - today;
    const status = days < 0 ? "expired" : days <= 7 ? "soon" : "active";
    return { status, days };
  }

  function statusLabel(status: string) {
    const labels: Record<string, string> = {
      all: "全部",
      unset: "未設定",
      active: "有效",
      soon: "7 天內到期",
      expired: "已過期",
      forever: "永久",
    };
    return labels[status] || status;
  }


  function statusStyle(status: string) {
    if (status === "soon") return styles.statusSoon;
    if (status === "active") return styles.statusActive;
    if (status === "expired") return styles.statusExpired;
    if (status === "forever") return styles.statusForever;
    return styles.statusUnset;
  }

  const searchIndex = useMemo(() => managedMembers.map(member =>
    [member.display_name, member.username, member.user_id].join(" ").toLowerCase()
  ), [managedMembers]);
  const today = calendarDay(new Date());
  const [, refreshDay] = useState(0);
  useEffect(() => {
    if (screen !== "memberManagement" || !selectedManagedGroup) return;
    const midnight = todayDateOnly();
    midnight.setDate(midnight.getDate() + 1);
    const timer = setTimeout(() => refreshDay(n => n + 1), midnight.getTime() - Date.now() + 100);
    return () => clearTimeout(timer);
  }, [screen, selectedManagedGroup, today]);
  const memberBuckets = useMemo(() => {
    const query = memberSearch.trim().toLowerCase();
    const buckets: Record<string, any[]> = { all: [], unset: [], active: [], soon: [], expired: [], forever: [] };
    const byDay = Array.from({ length: 8 }, (): any[] => []);
    managedMembers.forEach((member, index) => {
      if (query && !searchIndex[index].includes(query)) return;
      const { status, days } = expirationInfo(expirationRecords[String(member.user_id)], today);
      buckets.all.push(member);
      if (status === "soon" && days !== null) byDay[days].push(member);
      else buckets[status].push(member);
      if (status === "forever" || status === "soon") buckets.active.push(member);
    });
    buckets.soon = byDay.flat();
    return buckets;
  }, [managedMembers, searchIndex, memberSearch, expirationRecords, today]);
  const visibleMembers = memberBuckets[memberStatusFilter];

  function handleSelectFolder(folder: any | null) {
    setPreviewFailed(false);
    setPreviewing(false);
    const folderId = folder?.id ?? null;

    folderRequestSeq.current += 1;
    selectedFolderIdRef.current = folderId;
    setSelectedFolder(folder);
    setFolderChats([]);
    setSelectedFolderChatIds({});
    setFolderLogs(
      folder ? [`已選擇盒子：${folder.title || folder.name || folder.id}`] : [],
    );
  }

  function getChatId(chat: any) {
    return chat.chat_id ?? chat.id;
  }

  function selectAllFolderChats(chats: any[]) {
    setSelectedFolderChatIds(
      chats.reduce<Record<string, boolean>>((next, chat) => {
        const chatId = getChatId(chat);

        if (chatId !== undefined && chatId !== null) {
          next[String(chatId)] = true;
        }

        return next;
      }, {}),
    );
  }

  function toggleFolderChat(chatId: string | number) {
    const key = String(chatId);

    setSelectedFolderChatIds((current) => ({
      ...current,
      [key]: !current[key],
    }));
  }

  function setAllFolderChatsSelected(selected: boolean) {
    setSelectedFolderChatIds(
      folderChats.reduce<Record<string, boolean>>((next, chat) => {
        const chatId = getChatId(chat);

        if (chatId !== undefined && chatId !== null) {
          next[String(chatId)] = selected;
        }

        return next;
      }, {}),
    );
  }

  function getExcludedFolderChatIds() {
    return folderChats
      .map(getChatId)
      .filter((chatId) => chatId !== undefined && chatId !== null)
      .filter((chatId) => !selectedFolderChatIds[String(chatId)]);
  }

  function isCurrentFolderRequest(requestId: number, folderId: number) {
    return (
      folderRequestSeq.current === requestId &&
      selectedFolderIdRef.current === folderId
    );
  }

  async function run(
    fn: () => Promise<void>,
    fallbackScreen: Screen = "login",
  ) {
    try {
      await fn();
    } catch (error: any) {
      console.error(error);
      Alert.alert("錯誤", error?.message || "發生錯誤，請稍後再試。");
      setScreen(fallbackScreen);
    }
  }

  async function resolveAndApplyScreen(key: string) {
    const result = await resolveScreen(key);

    setUserId(result.userId);
    setNewLoginKey(result.member?.username || key);
    setScreen(result.screen);

    await storage.setItem(STORAGE_KEYS.USER_ID, result.userId);
    await storage.setItem(STORAGE_KEYS.LOGIN_KEY, key);
  }

  useEffect(() => {
    async function restoreUser() {
      const savedLoginKey = await storage.getItem(STORAGE_KEYS.LOGIN_KEY);

      if (!savedLoginKey) {
        await storage.removeItem(STORAGE_KEYS.USER_ID);
        setUserId("");
        setLoginKey("");
        setScreen("login");
        return;
      }

      setLoginKey(savedLoginKey);

      await run(async () => {
        await resolveAndApplyScreen(savedLoginKey);
      });
    }

    restoreUser();
  }, []);

  async function login() {
    const key = loginKey.trim();

    if (!key) {
      Alert.alert("錯誤", "請輸入登入金鑰。");
      return;
    }

    setScreen("checking");

    await run(async () => {
      await resolveAndApplyScreen(key);
    });
  }

  async function submitPhone() {
    setScreen("checking");

    await run(async () => {
      await sendPhone(userId, phone);
      await resolveAndApplyScreen(loginKey);
    });
  }

  async function submitCode() {
    setScreen("checking");

    await run(async () => {
      await sendCode(userId, code);
      await resolveAndApplyScreen(loginKey);
    });
  }

  async function submitPassword() {
    setScreen("checking");

    await run(async () => {
      await sendPassword(userId, password);
      await resolveAndApplyScreen(loginKey);
    });
  }


  async function handleUpdateLoginKey() {
    const nextLoginKey = newLoginKey.trim();

    if (!nextLoginKey) {
      Alert.alert("錯誤", "請輸入登入金鑰。");
      return;
    }

    await run(async () => {
      const member: any = await updateMemberLoginKey(userId, nextLoginKey);
      const updatedLoginKey = member.username || nextLoginKey;

      setLoginKey(updatedLoginKey);
      setNewLoginKey(updatedLoginKey);
      await storage.setItem(STORAGE_KEYS.LOGIN_KEY, updatedLoginKey);
      Alert.alert("已儲存", "登入金鑰已更新。");
    }, "settings");
  }

  function showGroupPicker() {
    memberRequestSeq.current += 1;
    selectedManagedGroupIdRef.current = null;
    setMemberLoading(false);
    setSelectedManagedGroup(null);
    setManagedMembers([]);
    setExpirationRecords({});
    setMemberSearch("");
    setMemberStatusFilter("all");
    setGroupSearch("");
  }

  async function handleSelectManagedGroup(group: any) {
    if (memberLoading && selectedManagedGroupIdRef.current === String(group.chat_id || group.id)) return;
    selectedManagedGroupIdRef.current = String(group.chat_id || group.id);
    setMemberVisibleLimit(MEMBER_PAGE_SIZE);
    setMemberSearch("");
    setMemberStatusFilter("all");
    setSelectedManagedGroup(group);
    setManagedMembers([]);
    setExpirationRecords({});
    setMemberLogs([`已選擇群組：${group.title || group.chat_id}`]);
    await handleLoadManagedMembers(group);
  }

  async function handleLoadManagedMembers(groupArg?: any) {
    const group = groupArg || selectedManagedGroup;

    if (!group) {
      Alert.alert("錯誤", "請先選擇群組。");
      return;
    }

    const chatId = group.chat_id || group.id;
    const requestId = ++memberRequestSeq.current;
    const isCurrent = () =>
      memberRequestSeq.current === requestId &&
      selectedManagedGroupIdRef.current === String(chatId);
    setMemberFailed(false);
    setMemberLoading(true);

    try {
      const result: any = await getAllMembers(userId, Number(chatId), 10);
      if (!isCurrent()) return;
      const members = result.data?.members || [];
      const syncItems = members.map((member: any) => ({
        telegram_user_id: Number(member.user_id),
        display_name: member.display_name || null,
        username: member.username || null,
      }));
      const records: any = await syncTelegramMemberExpirations(
        userId,
        chatId,
        syncItems,
      );

      if (!isCurrent()) return;
      setManagedMembers(members);
      setExpirationRecords(
        records.reduce((next: Record<string, any>, record: any) => {
          next[String(record.telegram_user_id)] = record;
          return next;
        }, {}),
      );
      mlog(`已同步 ${members.length} 位成員。`);
    } catch (error: any) {
      console.error(error);
      if (!isCurrent()) return;
      setMemberFailed(true);
      mlog(`同步失敗：${error?.message || "未知錯誤"}`);
      Alert.alert("錯誤", error?.message || "成員同步失敗。");
    } finally {
      if (isCurrent()) setMemberLoading(false);
    }
  }

  async function handleUpdateMemberExpiration(
    telegramUserId: string | number,
    action: "one-month" | "three-months" | "forever" | "clear",
  ) {
    const group = selectedManagedGroup;

    if (!group) {
      Alert.alert("錯誤", "請先選擇群組。");
      return;
    }

    const chatId = group.chat_id || group.id;
    const key = `${chatId}:${telegramUserId}`;
    if (memberLoading || memberFailed || updatingRef.current.has(key)) return;
    const previous = expirationRecords[String(telegramUserId)]?.expiration_date;
    if (previous === FOREVER_DATE && action !== "clear") return;

    const expirationDate = action === "clear" ? null
      : action === "forever" ? FOREVER_DATE
      : renewalDate(previous, action === "one-month" ? 1 : 3);
    if (action !== "forever" && expirationDate === FOREVER_DATE) {
      Alert.alert("無法續期", "此日期保留給永久會員。");
      return;
    }

    updatingRef.current.add(key);
    setUpdating(new Set(updatingRef.current));
    try {
      const record: any = await updateTelegramMemberExpiration(
        userId,
        chatId,
        telegramUserId,
        expirationDate,
      );

      if (selectedManagedGroupIdRef.current !== String(chatId)) return;
      setExpirationRecords((current) => ({
        ...current,
        [String(record.telegram_user_id)]: record,
      }));
      mlog(`已更新使用者 ${telegramUserId}。`);
    } catch (error: any) {
      console.error(error);
      Alert.alert("錯誤", error?.message || "效期更新失敗。");
    } finally {
      updatingRef.current.delete(key);
      setUpdating(new Set(updatingRef.current));
    }
  }


  async function handlePreviewFolderSend() {
    const folder = selectedFolder;

    if (!folder) {
      Alert.alert("錯誤", "請先選擇盒子。");
      return;
    }
    if (previewing) return;
    setPreviewFailed(false);
    setPreviewing(true);

    const requestId = ++folderRequestSeq.current;
    const folderId = folder.id;

    setFolderChats([]);
    setSelectedFolderChatIds({});
    setFolderLogs([`正在載入預覽：${folder.title || folder.name || folderId}`]);

    try {
      const res: any = await previewFolderSend(userId, folderId);

      if (!isCurrentFolderRequest(requestId, folderId)) return;

      const preview = res.data || {};
      const list = Array.isArray(preview)
        ? preview
        : Array.isArray(preview.chats)
          ? preview.chats
          : [];

      setFolderChats(list);
      selectAllFolderChats(list);

      flog(`預覽對象：${list.length}`);
      flog(`總數：${preview.total ?? list.length}`);
      flog(`將發送：${preview.included ?? list.length}`);
      flog(`已排除：${preview.excluded ?? 0}`);
    } catch (error: any) {
      console.error("previewFolderSend error:", error);

      if (!isCurrentFolderRequest(requestId, folderId)) return;
      setPreviewFailed(true);
      flog(`預覽失敗：${error?.message || "預覽失敗"}`);
      Alert.alert("錯誤", error?.message || "預覽失敗。");
    } finally {
      if (isCurrentFolderRequest(requestId, folderId)) setPreviewing(false);
    }
  }

  async function handleSendFolder() {
    if (!selectedFolder) {
      Alert.alert("錯誤", "請先選擇盒子。");
      return;
    }

    if (!folderDraft.trim()) {
      Alert.alert("錯誤", "請輸入訊息內容。");
      return;
    }

    const excludeChatIds = getExcludedFolderChatIds();
    const selectedCount = folderChats.length - excludeChatIds.length;

    if (folderChats.length > 0 && selectedCount === 0) {
      Alert.alert("錯誤", "請至少選擇一個聊天室。");
      return;
    }

    setFolderSending(true);
    setFolderLogs([]);

    flog("開始盒子發送...");
    flog(`選取聊天室：${folderChats.length > 0 ? selectedCount : "全部"}`);
    flog(`略過聊天室：${excludeChatIds.length}`);

    try {
      const res: any = await sendFolder(
        userId,
        selectedFolder.id,
        folderDraft,
        excludeChatIds,
      );
      const result = res.data || res;
      const results = result.results || [];

      flog(`總數：${result.total ?? 0}`);
      flog(`成功：${result.success ?? 0}`);
      flog(`失敗：${result.failed ?? 0}`);

      results.forEach((item: any) => {
        const title = item.title || item.chat_id;
        flog(item.ok ? `成功 ${title}` : `失敗 ${title} ${item.error || ""}`);
      });

      Alert.alert(
        "發送完成",
        `成功 ${result.success ?? 0} / 失敗 ${result.failed ?? 0}`,
      );
    } catch (error: any) {
      flog(`錯誤：${error?.message || "盒子發送失敗。"}`);
      Alert.alert("錯誤", error?.message || "盒子發送失敗。");
    } finally {
      setFolderSending(false);
    }
  }

  async function handleSendAudience() {
    if (!selectedGroup) {
      Alert.alert("錯誤", "請先選擇群組。");
      return;
    }

    if (!messageText.trim()) {
      Alert.alert("錯誤", "請輸入訊息內容。");
      return;
    }

    const chatId = selectedGroup.chat_id || selectedGroup.id;
    const requestedMax = Number.parseInt(maxCount, 10);
    const limit = Number.isFinite(requestedMax) && requestedMax > 0 ? requestedMax : 1;

    setSending(true);
    log(`開始名單發送，最多 ${limit} 人。`);

    try {
      const response: any = await sendToSupergroupMembers(
        userId,
        chatId,
        messageText,
        limit,
      );
      const result = response?.data || response;
      const targeted = result?.targeted ?? 0;
      const success = result?.success ?? 0;
      const failed = result?.failed ?? 0;

      log(`完成。目標=${targeted} 成功=${success} 失敗=${failed}`);
      Alert.alert(
        "發送完成",
        `目標 ${targeted} / 成功 ${success} / 失敗 ${failed}`,
      );
    } catch (error: any) {
      console.error(error);
      Alert.alert("錯誤", error?.message || "名單發送失敗。");
    } finally {
      setSending(false);
    }
  }

  if (screen === "checking") {
    return <Center text="檢查中..." />;
  }

  if (screen === "login") {
    return (
      <ScrollView
        style={styles.container}
        contentContainerStyle={styles.loginLayout}
        keyboardShouldPersistTaps="handled"
      >
        <View style={styles.loginCard}>
          <Text style={styles.loginBrand}>TGMember</Text>
          <Text accessibilityRole="header" style={styles.title}>登入</Text>
          <Label>登入金鑰</Label>
          <TextInput
            accessibilityLabel="登入金鑰"
            style={[styles.input, styles.loginInput]}
            value={loginKey}
            onChangeText={setLoginKey}
            autoCapitalize="none"
            autoCorrect={false}
            placeholder="請輸入登入金鑰"
            placeholderTextColor="#64748b"
            returnKeyType="go"
            onSubmitEditing={() => {
              if (loginKey.trim()) void login();
            }}
          />
          <Btn title="登入" disabled={!loginKey.trim()} onPress={login} />
        </View>
      </ScrollView>
    );
  }

  if (screen === "session_missing") {
    return (
      <Page title="找不到 TDLib Session">
        <Text style={styles.info}>
          這個使用者尚未建立 TDLib session，請重新開始登入流程。
        </Text>
        <Btn title="返回" secondary onPress={() => setScreen("login")} />
      </Page>
    );
  }

  if (screen === "phone") {
    return (
      <Page title="手機號碼">
        <Label>手機號碼</Label>
        <TextInput
          style={styles.input}
          value={phone}
          onChangeText={setPhone}
          placeholder="+886..."
        />
        <Btn title="送出手機號碼" onPress={submitPhone} />
      </Page>
    );
  }

  if (screen === "code") {
    return (
      <Page title="驗證碼">
        <Label>驗證碼</Label>
        <TextInput style={styles.input} value={code} onChangeText={setCode} />
        <Btn title="送出驗證碼" onPress={submitCode} />
      </Page>
    );
  }

  if (screen === "password") {
    return (
      <Page title="密碼">
        <Label>密碼</Label>
        <TextInput
          style={styles.input}
          value={password}
          onChangeText={setPassword}
          secureTextEntry
        />
        <Btn title="送出密碼" onPress={submitPassword} />
      </Page>
    );
  }

  if (screen === "home") {
    return (
      <Page title="TGMember">
        <View style={styles.homeIntro}>
          <ConnectionBadge userId={userId} />
          <Text style={styles.muted}>使用者 ID · {userId}</Text>
        </View>
        <Text style={styles.section}>工作區</Text>
        <View style={styles.homeGrid}>
          <HomeCard
            icon="folder-open-outline" tint="#1858bd" surface="#eaf2ff"
            title="盒子發送"
            description="選擇 Telegram 盒子、預覽目標聊天室並發送訊息。"
            actionText="開啟盒子發送"
            onPress={() => openDirectory("folder")}
          />

          <HomeCard
            icon="paper-plane-outline" tint="#6841bb" surface="#f2edff"
            title="名單發送"
            description="選擇 Telegram 群組，並限制人數發送訊息。"
            actionText="開啟名單發送"
            onPress={() => openDirectory("audience")}
          />

          <HomeCard
            icon="people-outline" tint="#087565" surface="#dcf7ee"
            title="私密群組成員"
            description="管理你擔任管理員的 Telegram 群組成員效期。"
            actionText="開啟成員管理"
            onPress={() => openDirectory("memberManagement")}
          />

          <HomeCard
            icon="key-outline" tint="#a14d0c" surface="#fff3df"
            title="登入金鑰設定"
            description="修改你用來登入 TGMember 的登入金鑰。"
            actionText="開啟設定"
            onPress={() => setScreen("settings")}
          />
        </View>
      </Page>
    );
  }


  if (screen === "settings") {
    return (
      <Page title="登入金鑰設定" onBack={() => setScreen("home")} compact>
        <Text style={styles.muted}>使用者 ID · {userId}</Text>
        <Label>登入金鑰</Label>
        <TextInput
          style={styles.input}
          value={newLoginKey}
          onChangeText={setNewLoginKey}
          autoCapitalize="none"
          autoCorrect={false}
          placeholder="新的登入金鑰"
        />
        <Btn title="儲存登入金鑰" disabled={!newLoginKey.trim()} onPress={handleUpdateLoginKey} />
      </Page>
    );
  }
  if (screen === "folder") {
    return (
      <Page title="盒子發送" onBack={() => setScreen("home")}>
        <DirectoryHeader kind="folder" count={folders.length}
          state={listState.folder} busy={folderSending || previewing}
          onRefresh={() => refreshDirectory("folder")} />
        {listState.folder === "ready" && folders.length > 0 && (
          <>

            {folders.map((folder) => {
              const selected = selectedFolder && selectedFolder.id === folder.id;

              return (
                <TouchableOpacity
                  key={folder.id}
                  style={[styles.item, selected && styles.selected]}
                  onPress={() => handleSelectFolder(folder)}
                >
                  <Text style={styles.itemTitle}>{folder.title || folder.name}</Text>
                  <Text style={styles.itemSub}>盒子 ID： {folder.id}</Text>
                </TouchableOpacity>
              );
            })}

            <Btn title={previewing ? "正在預覽…" : "預覽對象"} disabled={!selectedFolder || previewing || folderSending} onPress={handlePreviewFolderSend} />

            {previewing && <Skeleton />}
            {previewFailed && <Text accessibilityRole="alert">預覽失敗，請重新預覽後再發送。</Text>}
            {folderChats.length > 0 && (
              <View style={styles.chatSelectionHeader}>
                <Text style={styles.itemSub}>
                  已選 {folderChats.length - getExcludedFolderChatIds().length} /{" "}
                  {folderChats.length}
                </Text>
                <View style={styles.chatSelectionActions}>
                  <TouchableOpacity
                    style={styles.smallButton}
                    onPress={() => setAllFolderChatsSelected(true)}
                  >
                    <Text style={styles.smallButtonText}>全選</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={styles.smallButton}
                    onPress={() => setAllFolderChatsSelected(false)}
                  >
                    <Text style={styles.smallButtonText}>全不選</Text>
                  </TouchableOpacity>
                </View>
              </View>
            )}

            {folderChats.map((chat) => {
              const chatId = getChatId(chat);
              const checked = selectedFolderChatIds[String(chatId)] !== false;

              return (
                <TouchableOpacity
                  key={String(chatId)}
                  style={styles.chatOption}
                  onPress={() => toggleFolderChat(chatId)}
                >
                  <View style={[styles.checkbox, checked && styles.checkboxChecked]}>
                    {checked ? <Text style={styles.checkboxMark}>✓</Text> : null}
                  </View>
                  <Text style={styles.chatOptionText}>
                    {chat.title} ({chatId})
                  </Text>
                </TouchableOpacity>
              );
            })}

            <Label>訊息內容</Label>
            <TextInput
              style={[styles.input, styles.textarea]}
              multiline
              value={folderDraft}
              onChangeText={setFolderDraft}
              placeholder="請輸入訊息"
            />

            {folderSending ? (
              <View style={styles.progressBox}>
                <Text style={styles.progressTitle}>盒子發送中...</Text>
                <Text style={styles.progressText}>
                  請不要關閉此畫面。
                </Text>
              </View>
            ) : (
              <Btn title="發送盒子" disabled={previewing || previewFailed || !selectedFolder || !folderDraft.trim()} onPress={handleSendFolder} />
            )}

          </>
        )}
        <Text style={styles.section}>盒子發送紀錄</Text>
        {folderLogs.map((entry, index) => (
          <Text key={index} style={styles.log}>
            {entry}
          </Text>
        ))}
      </Page>
    );
  }

  if (screen === "memberManagement") {
    const query = groupSearch.trim().toLowerCase();
    const matches = managedGroups.filter(group =>
      !query || [group.title, group.name, group.chat_id ?? group.id].join(" ").toLowerCase().includes(query)
    );
    const current = selectedManagedGroup;
    return (
      <Page key={current ? "members" : "groups"} title="私密群組成員" onBack={() => setScreen("home")}>
        {!current ? (
          <>
            <DirectoryHeader kind="memberManagement" count={managedGroups.length}
              state={listState.memberManagement} busy={memberLoading}
              onRefresh={() => refreshDirectory("memberManagement")} />
            {listState.memberManagement === "ready" && managedGroups.length > 0 && (
              <>
                <TextInput
                  style={[styles.input, styles.loginInput]}
                  accessibilityLabel="搜尋群組或頻道"
                  placeholder="搜尋群組、頻道名稱或 ID"
                  placeholderTextColor="#64748b"
                  value={groupSearch}
                  onChangeText={setGroupSearch}
                  autoCapitalize="none"
                  autoCorrect={false}
                />
                <Text style={styles.muted}>選擇群組或頻道，查看並同步成員效期。</Text>
                {!matches.length && (
                  <Btn secondary title="找不到相符群組，清除搜尋" onPress={() => setGroupSearch("")} />
                )}
                <View style={styles.homeGrid}>
                  {matches.map(group => {
                    const id = group.chat_id ?? group.id;
                    return (
                      <TouchableOpacity key={String(id)} accessibilityRole="button"
                        style={styles.groupTile} onPress={() => handleSelectManagedGroup(group)}>
                        <View style={styles.groupIcon}>
                          <Ionicons name={group.is_channel ? "megaphone-outline" : "people-outline"} size={20} color="#087565" />
                        </View>
                        <View style={styles.groupText}>
                          <Text style={styles.groupName}>{group.title || group.name || String(id)}</Text>
                          <Text style={styles.groupMeta}>{groupDescription(group)}</Text>
                        </View>
                        <Ionicons name="chevron-forward" color="#64748b" size={18} />
                      </TouchableOpacity>
                    );
                  })}
                </View>
              </>
            )}
          </>
        ) : (
          <>
            <View style={styles.groupSummary}>
              <View style={styles.groupText}>
                <Text style={styles.groupName}>{current.title || current.name || current.chat_id || current.id}</Text>
                <Text style={styles.groupMeta}>{groupDescription(current)}</Text>
              </View>
              <Pressable accessibilityRole="button" style={styles.inline} onPress={showGroupPicker}>
                <Ionicons name="swap-horizontal" size={18} color="#1858bd" />
                <Text style={styles.homeCardAction}>切換群組</Text>
              </Pressable>
            </View>
            <View style={styles.toolbar}>
              <Text style={styles.itemTitle}>{memberLoading ? "同步中…" : memberFailed ? "同步失敗" : `成員 · ${managedMembers.length} 位`}</Text>
              <Pressable accessibilityRole="button" style={styles.inline} disabled={memberLoading || updating.size > 0}
                onPress={() => handleLoadManagedMembers()}>
                <Ionicons name="refresh-outline" size={17} color="#1858bd" />
                <Text style={memberLoading ? styles.muted : styles.homeCardAction}>{memberFailed ? "重試" : "同步成員"}</Text>
              </Pressable>
            </View>
            {memberFailed && <Text accessibilityRole="alert" style={styles.dangerButtonText}>
              {managedMembers.length ? "目前顯示上次同步的資料，請重試。" : "未能取得成員資料，請重試。"}
            </Text>}
            {managedMembers.length > 0 && (
              <>
                <TextInput
                  accessibilityLabel="搜尋成員"
                  style={[styles.input, styles.loginInput]}
                  placeholderTextColor="#64748b"
                  value={memberSearch}
                  onChangeText={(value) => {
                    setMemberSearch(value);
                    setMemberVisibleLimit(MEMBER_PAGE_SIZE);
                  }}
                  autoCapitalize="none"
                  autoCorrect={false}
                  placeholder="搜尋成員姓名、使用者名稱或 ID"
                />

                <View style={styles.filterRow}>
                  {["all", "unset", "active", "soon", "expired", "forever"].map((status) => (
                    <TouchableOpacity
                      key={status}
                      style={[
                        styles.filterChip,
                        memberStatusFilter === status && styles.filterChipActive,
                      ]}
                      accessibilityRole="button"
                      accessibilityState={{ selected: memberStatusFilter === status }}
                      onPress={() => {
                        setMemberStatusFilter(status);
                        setMemberVisibleLimit(MEMBER_PAGE_SIZE);
                      }}
                    >
                      <Text
                        style={[
                          styles.filterChipText,
                          memberStatusFilter === status && styles.filterChipTextActive,
                        ]}
                      >
                        {statusLabel(status)} {memberBuckets[status].length}
                      </Text>
                    </TouchableOpacity>
                  ))}
                </View>
                <Text style={styles.itemSub}>
                  顯示 {Math.min(memberVisibleLimit, visibleMembers.length)} / {visibleMembers.length} 位 · {memberStatusFilter === "soon" ? "含今天至第 7 天，依到期日排序" : "有效包含即將到期及永久會員"}
                </Text>
              </>
            )}
            {!memberLoading && !memberFailed && visibleMembers.length === 0 && (
              <Text style={styles.emptyState}>{managedMembers.length ? "目前沒有符合條件的成員。" : "這個群組目前沒有可顯示的成員。"}</Text>
            )}
            {memberLoading && !managedMembers.length && <Skeleton />}
            {visibleMembers.slice(0, memberVisibleLimit).map((member) => {
              const record = expirationRecords[String(member.user_id)];
              const { status, days } = expirationInfo(record, today);
              const saving = updating.has(`${current.chat_id || current.id}:${member.user_id}`);
              const name = member.display_name || member.username || String(member.user_id);

              return (
                <View key={String(member.user_id)} style={styles.memberCard}>
                  <View style={styles.memberDetails}>
                    <View style={styles.identity}>
                      <Text selectable style={styles.groupName}>{name}</Text>
                      {member.username && <Text selectable style={styles.groupMeta}>@{member.username}</Text>}
                      <Text selectable style={styles.groupMeta}>ID {member.user_id}</Text>
                    </View>
                    <View style={styles.expiryCell}>
                      <Text style={[styles.statusBadge, statusStyle(status)]}>
                        {status === "soon" ? (days === 0 ? "今天到期" : `剩 ${days} 天`) : statusLabel(status)}
                      </Text>
                      {days !== null && (
                        <Text style={styles.groupMeta}>到期日 {record.expiration_date}</Text>
                      )}
                    </View>
                  </View>
                  <View style={styles.quickActions}>
                    {expirationActions.map(({ action, label }) => {
                      const disabled = saving || memberLoading || memberFailed || (status === "forever" && action !== "clear");
                      return (
                        <TouchableOpacity key={action}
                          accessibilityRole="button"
                          disabled={disabled}
                          accessibilityState={{ disabled }}
                          accessibilityLabel={`${name}，${label}效期`}
                          style={[styles.expiryAction, action === "clear" && styles.dangerButton, disabled && styles.disabledButton]}
                          onPress={() => handleUpdateMemberExpiration(member.user_id, action)}
                        >
                          <Text style={[styles.expiryLabel, action === "clear" && styles.dangerButtonText]}>{label}</Text>
                        </TouchableOpacity>
                      );
                    })}
                  </View>
                </View>
              );
            })}

            {visibleMembers.length > memberVisibleLimit && (
              <Btn
                title={`顯示更多（剩餘 ${visibleMembers.length - memberVisibleLimit} 位）`}
                secondary
                onPress={() => setMemberVisibleLimit((current) => current + MEMBER_PAGE_SIZE)}
              />
            )}

            <Text style={styles.section}>成員紀錄</Text>
            {memberLogs.map((entry, index) => (
              <Text key={index} style={styles.log}>{entry}</Text>
            ))}
          </>
        )}
      </Page>
    );
  }

  if (screen === "audience") {
    return (
      <Page title="名單發送" onBack={() => setScreen("home")}>
        <DirectoryHeader kind="audience" count={groups.length}
          state={listState.audience} busy={sending}
          onRefresh={() => refreshDirectory("audience")} />
        {listState.audience === "ready" && groups.length > 0 && (
          <>

            {groups.map((group) => {
              const id = group.chat_id || group.id;
              const selected =
                selectedGroup && (selectedGroup.chat_id || selectedGroup.id) === id;

              return (
                <TouchableOpacity
                  key={String(id)}
                  style={[styles.item, selected && styles.selected]}
                  onPress={() => setSelectedGroup(group)}
                >
                  <Text style={styles.itemTitle}>
                    {group.title || group.name || `群組 ${id}`}
                  </Text>
                  <Text style={styles.itemSub}>群組 ID：{String(id)}</Text>
                </TouchableOpacity>
              );
            })}

            <Label>訊息內容</Label>
            <TextInput
              style={[styles.input, styles.textarea]}
              multiline
              value={messageText}
              onChangeText={setMessageText}
              placeholder="請輸入訊息"
            />

            <Label>最多發送人數</Label>
            <TextInput
              style={styles.input}
              value={maxCount}
              onChangeText={setMaxCount}
              keyboardType="numeric"
            />

            {sending ? (
              <View style={styles.progressBox}>
                <Text style={styles.progressTitle}>發送中...</Text>
                <Text style={styles.progressText}>
                  佇列執行中，請不要關閉此畫面。
                </Text>
              </View>
            ) : (
              <Btn title="開始名單發送" disabled={!selectedGroup || !messageText.trim()} onPress={handleSendAudience} />
            )}

          </>
        )}
        <Text style={styles.section}>紀錄</Text>
        {logs.map((entry, index) => (
          <Text key={index} style={styles.log}>
            {entry}
          </Text>
        ))}
      </Page>
    );
  }

  return <Center text="未知畫面" />;
}

function ConnectionBadge({ userId }: { userId: string }) {
  const [status, setStatus] = useState("Telegram 已授權");
  const [checking, setChecking] = useState(false);
  const request = useRef(false);
  async function check() {
    if (request.current) return;
    request.current = true;
    setChecking(true);
    try {
      const res: any = await getAuthState(userId);
      const data = res.data ?? res;
      const auth = data.auth_state || data.auth_state_raw?.["@type"];
      const connection = data.connection_state?.["@type"] ?? data.connection_state;
      if (!(data.is_ready || data.is_authorized || auth === "authorizationStateReady")) {
        setStatus("Telegram 尚未授權");
      } else if (connection === "connectionStateReady") {
        setStatus("Telegram 已連線");
      } else if (connection === "connectionStateWaitingForNetwork") {
        setStatus("等待網路連線");
      } else if (connection === "connectionStateConnecting" || connection === "connectionStateUpdating") {
        setStatus("Telegram 連線中");
      } else {
        setStatus("Telegram 已授權");
      }
    } catch {
      setStatus("無法確認連線");
    } finally {
      request.current = false;
      setChecking(false);
    }
  }
  const color = status === "Telegram 已連線" ? "#087565" :
    status === "Telegram 已授權" ? "#1858bd" : "#994409";
  return (
    <Pressable style={styles.inline} accessibilityRole="button" disabled={checking}
      accessibilityLabel={status + "，重新檢查狀態"} onPress={check}>
      {checking ? <ActivityIndicator size="small" /> : <Ionicons name="ellipse" color={color} size={9} />}
      <Text style={{ color, fontWeight: "600" }}>{checking ? "檢查中…" : status}</Text>
      <Ionicons name="refresh-outline" size={16} color={color} />
    </Pressable>
  );
}

function Skeleton() {
  return (
    <View accessibilityLabel="載入中" accessibilityRole="progressbar" style={{ gap: 10 }}>
      {[0, 1, 2].map(i => (
        <View key={i} style={styles.item}>
          <View style={{ height: 13, width: i === 1 ? "40%" : "60%", borderRadius: 6, backgroundColor: "#e2e8f0" }} />
          <View style={{ height: 9, width: "25%", borderRadius: 5, backgroundColor: "#edf2f7", marginTop: 10 }} />
        </View>
      ))}
    </View>
  );
}

function DirectoryHeader({ kind, count, state, busy, onRefresh }: {
  kind: Directory; count: number; state?: ListState; busy: boolean; onRefresh: () => void;
}) {
  const label = directories[kind].label;
  const loading = !state || state === "loading";
  return (
    <View>
      <View style={styles.toolbar}>
        <Text style={styles.itemTitle}>{label}{state === "ready" ? " · " + count : ""}</Text>
        <Pressable accessibilityRole="button" style={styles.inline} disabled={loading || busy} onPress={onRefresh}>
          <Ionicons name="refresh-outline" size={17} color="#1858bd" />
          <Text style={busy || loading ? styles.muted : styles.homeCardAction}>
            {loading ? "載入中…" : state === "error" ? "重試" : "重新整理"}
          </Text>
        </Pressable>
      </View>
      {loading && <Skeleton />}
      {state === "error" && <Text accessibilityRole="alert" style={styles.emptyState}>無法載入{label}，請重試。</Text>}
      {state === "ready" && !count && <Text style={styles.emptyState}>目前沒有{label}。</Text>}
    </View>
  );
}

function Page({ title, children, onBack, compact }: any) {
  return (
    <ScrollView key={title} style={styles.container} keyboardShouldPersistTaps="handled">
      <View style={[styles.pageContent, compact && { maxWidth: 540 }]}>
        {onBack && (
          <Pressable accessibilityRole="button" style={[styles.inline, { alignSelf: "flex-start" }]} onPress={onBack}>
            <Ionicons name="arrow-back" size={18} color="#1858bd" />
            <Text style={styles.homeCardAction}>返回工作區</Text>
          </Pressable>
        )}
        <Text accessibilityRole="header" style={styles.title}>{title}</Text>
        {onBack ? <View style={styles.panel}>{children}</View> : children}
      </View>
    </ScrollView>
  );
}

function HomeCard({ title, description, actionText, onPress, icon, tint, surface }: any) {
  const [hover, setHover] = useState(false);
  const [focus, setFocus] = useState(false);
  return (
    <Pressable accessibilityRole="button" onPress={onPress}
      onHoverIn={() => setHover(true)} onHoverOut={() => setHover(false)}
      onFocus={() => setFocus(true)} onBlur={() => setFocus(false)}
      style={({ pressed }) => [styles.homeCard, (hover || focus) && styles.raised,
        (hover || focus) && { borderColor: tint }, pressed && { backgroundColor: surface }]}>
      <View style={styles.cardHeading}>
        <View style={[styles.iconBox, { backgroundColor: surface }]}>
          <Ionicons name={icon} color={tint} size={22} />
        </View>
        <Text style={styles.homeCardTitle}>{title}</Text>
      </View>
      <Text style={styles.homeCardDescription}>{description}</Text>
      <View style={styles.cardFooter}>
        <Text style={[styles.homeCardAction, { color: tint }]}>{actionText}</Text>
        <Ionicons name="arrow-forward" color={tint} size={18} />
      </View>
    </Pressable>
  );
}

function Btn({ title, onPress, disabled = false, secondary = false }: {
  title: string;
  onPress: () => void;
  disabled?: boolean;
  secondary?: boolean;
}) {
  return (
    <TouchableOpacity
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      style={[styles.button, secondary && styles.secondaryButton, disabled && styles.disabledButton]}
      onPress={onPress}
    >
      <Text style={[styles.buttonText, secondary && styles.secondaryButtonText]}>{title}</Text>
    </TouchableOpacity>
  );
}

function Center({ text }: { text: string }) {
  return (
    <View style={styles.center}>
      <ActivityIndicator size="large" color="#1677ff" />
      <Text style={styles.centerText}>{text}</Text>
    </View>
  );
}

function Label({ children }: any) {
  return <Text style={styles.label}>{children}</Text>;
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: "#f5f7fb",
  },
  loginLayout: {
    flexGrow: 1,
    justifyContent: "center",
    alignItems: "center",
    padding: 16,
  },
  loginCard: {
    width: "100%",
    maxWidth: 440,
    padding: 24,
    backgroundColor: "#fff",
    borderWidth: 1,
    borderColor: "#dce4ef",
    borderRadius: 18,
  },
  loginBrand: {
    color: "#1664d9",
    fontWeight: "700",
    fontSize: 16,
    marginBottom: 8,
  },
  loginInput: { fontSize: 16 },
  pageContent: {
    width: "100%",
    maxWidth: 960,
    alignSelf: "center",
    padding: 20,
    paddingBottom: 40,
  },
  center: {
    flex: 1,
    padding: 16,
    backgroundColor: "#f5f7fb",
    justifyContent: "center",
    alignItems: "center",
    gap: 12,
  },
  centerText: { color: "#475569", fontSize: 15 },
  title: {
    fontSize: 28,
    fontWeight: "bold",
    color: "#172554",
    marginBottom: 12,
  },
  subtitle: {
    color: "#555",
    marginBottom: 16,
  },
  label: {
    marginTop: 10,
    fontWeight: "600",
  },
  info: {
    marginBottom: 16,
  },
  section: {
    marginTop: 20,
    fontWeight: "bold",
  },
  input: {
    borderWidth: 1,
    borderColor: "#cbd5e1",
    backgroundColor: "#fff",
    color: "#172554",
    padding: 12,
    minHeight: 44,
    marginVertical: 8,
    borderRadius: 10,
  },
  textarea: {
    height: 110,
    textAlignVertical: "top",
  },
  button: {
    backgroundColor: "#1664d9",
    padding: 13,
    minHeight: 44,
    justifyContent: "center",
    borderRadius: 10,
    marginVertical: 8,
  },
  secondaryButton: { backgroundColor: "#fff", borderWidth: 1, borderColor: "#cbd5e1" },
  secondaryButtonText: { color: "#1e40af" },
  disabledButton: { opacity: 0.55 },
  buttonText: {
    color: "#fff",
    textAlign: "center",
    fontWeight: "600",
  },
  homeIntro: {
    flexDirection: "row", alignItems: "center", justifyContent: "space-between",
    flexWrap: "wrap", paddingHorizontal: 14, paddingVertical: 6,
    backgroundColor: "#e8f0ff", borderRadius: 14,
  },
  toolbar: { flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center" },
  muted: { color: "#475569", fontSize: 14 },
  inline: { flexDirection: "row", alignItems: "center", gap: 7, minHeight: 44 },
  panel: { borderRadius: 16, padding: 16, backgroundColor: "#fff", borderWidth: 1, borderColor: "#dbe3ef" },
  cardHeading: { flexDirection: "row", alignItems: "center", gap: 12, marginBottom: 12 },
  iconBox: { width: 42, height: 42, alignItems: "center", justifyContent: "center", borderRadius: 12 },
  cardFooter: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginTop: "auto" },
  raised: { transform: [{ translateY: -2 }], boxShadow: "0px 8px 20px rgba(30, 58, 100, 0.10)" },
  groupTile: {
    flexBasis: 320, flexGrow: 1, flexShrink: 1, minWidth: 0,
    flexDirection: "row", alignItems: "center", gap: 10,
    padding: 14, borderRadius: 12, borderWidth: 1, borderColor: "#dbe3ef",
    backgroundColor: "#fbfdff",
  },
  groupIcon: {
    width: 36, height: 36, borderRadius: 10, backgroundColor: "#dcf7ee",
    alignItems: "center", justifyContent: "center",
  },
  groupText: { flex: 1, minWidth: 0 },
  groupName: { fontSize: 16, lineHeight: 23, color: "#172554", fontWeight: "700" },
  groupMeta: { fontSize: 13, lineHeight: 19, color: "#475569", marginTop: 4 },
  groupSummary: {
    flexDirection: "row", alignItems: "center", gap: 12, padding: 12,
    backgroundColor: "#eff6ff", borderRadius: 12, marginBottom: 8,
  },
  homeGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 12,
    marginTop: 12,
  },
  homeCard: {
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: 320,
    borderWidth: 1,
    borderColor: "#dbe3ef",
    borderRadius: 14,
    padding: 18,
    backgroundColor: "#fff",
  },
  homeCardTitle: {
    color: "#172554", flexShrink: 1,
    fontSize: 18,
    fontWeight: "700",
  },
  homeCardDescription: {
    color: "#555",
    lineHeight: 20,
    marginBottom: 12,
  },
  homeCardAction: {
    color: "#1858bd",
    fontWeight: "700",
  },
  item: {
    padding: 12,
    borderWidth: 1,
    borderColor: "#dbe3ef",
    backgroundColor: "#fff",
    borderRadius: 10,
    marginVertical: 5,
  },
  selected: {
    borderColor: "#1664d9",
    backgroundColor: "#dbeafe",
  },
  itemTitle: {
    fontWeight: "600",
  },
  itemSub: {
    fontSize: 12,
    color: "#666",
    marginTop: 4,
  },
  chatSelectionHeader: {
    gap: 8,
    marginTop: 4,
    marginBottom: 4,
  },
  chatSelectionActions: {
    flexDirection: "row",
    gap: 8,
  },
  smallButton: {
    borderWidth: 1,
    borderColor: "#1677ff",
    borderRadius: 6,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  smallButtonText: {
    color: "#1677ff",
    fontSize: 12,
    fontWeight: "600",
  },
  chatOption: {
    minHeight: 40,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingVertical: 8,
  },
  checkbox: {
    width: 26,
    height: 22,
    borderWidth: 1,
    borderColor: "#999",
    borderRadius: 4,
    alignItems: "center",
    justifyContent: "center",
  },
  checkboxChecked: {
    backgroundColor: "#1677ff",
    borderColor: "#1677ff",
  },
  checkboxMark: {
    color: "#fff",
    fontSize: 10,
    fontWeight: "700",
    lineHeight: 14,
  },
  chatOptionText: {
    flex: 1,
    fontSize: 12,
  },
  filterRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    marginVertical: 8,
  },
  filterChip: {
    minHeight: 38, justifyContent: "center",
    borderWidth: 1,
    borderColor: "#cfd6df",
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  filterChipActive: {
    backgroundColor: "#1858bd",
    borderColor: "#1677ff",
  },
  filterChipText: {
    color: "#333",
    fontSize: 12,
    fontWeight: "600",
  },
  filterChipTextActive: {
    color: "#fff",
  },
  loadingRow: { flexDirection: "row", alignItems: "center", gap: 8, marginVertical: 10 },
  emptyState: { padding: 16, color: "#475569", backgroundColor: "#fff", borderRadius: 10, marginVertical: 8 },
  memberCard: {
    flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 12,
    borderBottomWidth: 1, borderBottomColor: "#e2e8f0", paddingVertical: 14,
  },
  memberDetails: {
    flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 10,
    flexGrow: 1, flexShrink: 1, flexBasis: 350, minWidth: 0,
  },
  identity: { flexBasis: 132, flexGrow: 1, flexShrink: 1, minWidth: 0 },
  expiryCell: { flexBasis: 146, flexShrink: 1, alignItems: "flex-start" },
  statusBadge: {
    borderRadius: 999,
    overflow: "hidden",
    paddingHorizontal: 8,
    paddingVertical: 4,
    fontSize: 12,
    fontWeight: "700",
  },
  statusUnset: {
    backgroundColor: "#f2f4f7",
    color: "#475467",
  },
  statusSoon: {
    backgroundColor: "#fff1d6",
    color: "#92400e",
  },
  statusActive: {
    backgroundColor: "#dcfce7",
    color: "#166534",
  },
  statusExpired: {
    backgroundColor: "#fee2e2",
    color: "#991b1b",
  },
  statusForever: {
    backgroundColor: "#e0f2fe",
    color: "#075985",
  },
  quickActions: {
    flexDirection: "row", flexWrap: "wrap", gap: 6, maxWidth: "100%",
  },
  expiryAction: {
    minHeight: 40, justifyContent: "center", alignItems: "center",
    paddingHorizontal: 10, borderRadius: 8, borderWidth: 1, borderColor: "#bdd1ec",
  },
  expiryLabel: { fontSize: 14, fontWeight: "600", color: "#1858bd" },
  dangerButton: {
    borderColor: "#be123c",
  },
  dangerButtonText: {
    color: "#be123c",
  },
  log: {
    fontSize: 12,
    marginTop: 4,
  },
  progressBox: {
    padding: 12,
    borderRadius: 6,
    backgroundColor: "#eef6ff",
    marginVertical: 8,
  },
  progressTitle: {
    fontWeight: "700",
    marginBottom: 4,
  },
  progressText: {
    fontSize: 12,
    color: "#555",
  },
});
